import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { AuthContext } from "@/lib/auth/context";
import type { SchoolRole } from "@/lib/roles";
import { MARKS_IMPORT_COLUMNS, STUDENT_IMPORT_COLUMNS } from "@/server/services/imports";
import { isPrismaClientGenerated, startAppDatabase, type AppDatabase } from "../helpers/app-database";

/**
 * Drives the school's **write paths through the route handlers that ship to
 * production**, against a real PostgreSQL wire endpoint with the real migrations and
 * the real Prisma Client.
 *
 * Everything below the session is genuine: `POST /api/schools/register` runs its own
 * zod schema, Ghana phone normalization, bcrypt hashing and rate limiting; the school
 * routes run their own role checks, same-origin guard, tenant transaction
 * (`set_config('app.current_school_id', …)`), unique constraints, money checks and
 * audit writes. Assertions read the database back through the application's own
 * `withTenantContext`, so a row only counts as written if the code path that should
 * see it can see it.
 *
 * Two things are not what production does, and both are deliberate:
 *
 * 1. **The session is faked.** `getAuthContext()` is replaced, because a real session
 *    needs a cookie jar and a NextAuth request context that do not exist inside a test
 *    runner. This suite therefore covers everything a signed-in member's request does,
 *    not the credential check that admits them. Sign-in is covered by the digest and
 *    membership assertions in `tests/integration/demo-seed.test.ts` and, in the
 *    deployed preview, by a human.
 * 2. **Row-level security is inert.** PGlite authenticates every connection as its
 *    `postgres` superuser and PostgreSQL exempts superusers from RLS, so the policies
 *    cannot fire here — see `tests/helpers/app-database.ts`. Isolation below is
 *    asserted at the level the application controls (every query carries `schoolId`,
 *    and a route rejects an id belonging to another school). The policies themselves
 *    are covered by `tests/integration/rls.test.ts`, and a tripwire test here fails if
 *    that ever stops being true.
 *
 * Skipped — not failed — when `@prisma/client` has not been generated, because route
 * handlers import it at module scope. Run `npm run db:generate` first.
 */

const auth = vi.hoisted(() => ({ context: null as unknown }));

vi.mock("@/lib/auth/context", () => ({
  getAuthContext: async (): Promise<AuthContext | null> => auth.context as AuthContext | null,
}));

const ORIGIN = "http://localhost:3000";
const ADMIN_PASSWORD = "Correct-Horse-99";
const TEACHER_PASSWORD = "Temporary-Pass-99";

/** A UTC `YYYY-MM-DD` key offset from today, so the suite never depends on the calendar. */
function dayKey(offsetDays: number): string {
  const now = new Date();
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays);
  return new Date(day).toISOString().slice(0, 10);
}

type Json = Record<string, unknown>;
type CallResult = { status: number; body: Json & { error?: string } };

function post(pathname: string, payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(payload),
  });
}

function get(pathname: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: "GET", headers: { origin: ORIGIN, ...headers } });
}

async function call(handler: (request: Request) => Promise<Response>, request: Request): Promise<CallResult> {
  const response = await handler(request);
  const text = await response.text();
  let body: Json = {};
  if (text) {
    try {
      body = JSON.parse(text) as Json;
    } catch {
      body = { text };
    }
  }
  return { status: response.status, body };
}

/**
 * Asserts a status code and, when it is wrong, shows what the route actually said.
 * These handlers answer with one generic message per failure class, so the body is
 * the only way to tell a validation rejection from a conflict — which is exactly the
 * distinction a failing test needs.
 */
function expectStatus(result: CallResult, expected: number) {
  expect(result.status, `route answered ${result.status} with ${JSON.stringify(result.body)}`).toBe(expected);
}

const runSuite = isPrismaClientGenerated();

describe.skipIf(!runSuite)("school write paths, driven through the production route handlers", () => {
  let database: AppDatabase;
  /**
   * A second client used only by the harness, for fixtures and global counts that no
   * tenant is allowed to see. The application under test never touches it: it gets
   * `process.env.DATABASE_URL` and builds its own client through `@/lib/db/prisma`.
   */
  let adminPrisma: PrismaClient;
  let withTenantContext: typeof import("@/lib/tenancy/context").withTenantContext;

  let registerRoute: typeof import("@/app/api/schools/register/route");
  let setupRoute: typeof import("@/app/api/school/setup/route");
  let studentsRoute: typeof import("@/app/api/school/students/route");
  let attendanceRoute: typeof import("@/app/api/school/attendance/route");
  let feesRoute: typeof import("@/app/api/school/fees/route");
  let resultsRoute: typeof import("@/app/api/school/results/route");
  let attendanceExportRoute: typeof import("@/app/api/school/attendance/export/route");
  let feesExportRoute: typeof import("@/app/api/school/fees/export/route");
  let importsRoute: typeof import("@/app/api/school/imports/route");
  let importTemplateRoute: typeof import("@/app/api/school/imports/template/route");
  let importJobRoute: typeof import("@/app/api/school/imports/[jobId]/route");
  let staffRoute: typeof import("@/app/api/school/staff/route");
  let calendarRoute: typeof import("@/app/api/school/calendar/route");
  let calendarExportRoute: typeof import("@/app/api/school/calendar/export/route");

  /** Ids discovered as the workspace is built, shared by the steps below in order. */
  const school: Json = {};
  const otherSchool: Json = {};

  /** Reads through the app's own tenant transaction, exactly as a request would. */
  async function inSchool<T>(schoolId: string, read: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return withTenantContext(schoolId, read);
  }

  function signInAs(context: AuthContext | null) {
    auth.context = context;
  }

  function memberContext(of: Json, roles: string[]) {
    return {
      kind: "school",
      userId: of.userId,
      schoolId: of.id,
      schoolName: of.name,
      slug: of.slug,
      membershipId: of.membershipId,
      roles,
      isDemo: false,
    } as unknown as AuthContext;
  }

  const adminContext = () => memberContext(school, ["SCHOOL_ADMIN"]);
  const teacherContext = () => memberContext({ ...school, userId: school.teacherUserId, membershipId: school.teacherMembershipId }, ["TEACHER"]);
  const otherAdminContext = () => memberContext(otherSchool, ["SCHOOL_ADMIN"]);

  beforeAll(async () => {
    database = await startAppDatabase();
    process.env.DATABASE_URL = database.url;

    const { PrismaClient: Client } = await import("@prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    adminPrisma = new Client({ adapter: new PrismaPg({ connectionString: database.url }) });
    ({ withTenantContext } = await import("@/lib/tenancy/context"));

    registerRoute = await import("@/app/api/schools/register/route");
    setupRoute = await import("@/app/api/school/setup/route");
    studentsRoute = await import("@/app/api/school/students/route");
    attendanceRoute = await import("@/app/api/school/attendance/route");
    feesRoute = await import("@/app/api/school/fees/route");
    resultsRoute = await import("@/app/api/school/results/route");
    attendanceExportRoute = await import("@/app/api/school/attendance/export/route");
    feesExportRoute = await import("@/app/api/school/fees/export/route");
    importsRoute = await import("@/app/api/school/imports/route");
    importTemplateRoute = await import("@/app/api/school/imports/template/route");
    importJobRoute = await import("@/app/api/school/imports/[jobId]/route");
    staffRoute = await import("@/app/api/school/staff/route");
    calendarRoute = await import("@/app/api/school/calendar/route");
    calendarExportRoute = await import("@/app/api/school/calendar/export/route");
  }, 240_000);

  /**
   * Each test starts from a known identity, so a failure part-way through one test
   * cannot leak a teacher's session into the next.
   */
  beforeEach(() => {
    signInAs(school.id ? adminContext() : null);
  });

  /**
   * Closing PGlite is not instant: the server drains its sockets and then tears down an
   * in-process database. Ten seconds — vitest's default for a hook — is enough on an idle
   * machine and not enough when another PGlite server is running alongside this one, which
   * is the normal state of a sandbox that also serves the app. The teardown is given the
   * same allowance the setup already has, so a slow close is reported as slow rather than
   * as a failure of tests that all passed.
   */
  afterAll(async () => {
    await adminPrisma?.$disconnect();
    await database?.close();
  }, 240_000);

  it("applies every migration to a clean PostgreSQL server", () => {
    expect(database.migrations.length).toBeGreaterThanOrEqual(10);
    // Filename order is what `migrate deploy` uses, so a migration named out of
    // sequence would apply in the wrong order here too.
    expect(database.migrations).toEqual([...database.migrations].sort());
    expect(database.migrations[database.migrations.length - 1]).toContain("phase20");
  });

  it("records that row-level security cannot fire in this harness", async () => {
    const identity = await inSchool(String(school.id ?? randomUUID()), (tx) =>
      tx.$queryRaw<Array<{ who: string; super: boolean }>>`
        SELECT current_user AS who,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super
      `,
    );

    // If PGlite ever honours the role a client asks for, this fails — and the policy
    // assertions that currently live in tests/integration/rls.test.ts belong here too.
    expect(identity[0]?.super).toBe(true);
    expect(identity[0]?.who).toBe("postgres");
  });

  describe("public registration", () => {
    const validForm = {
      schoolName: "St Marys Demonstration School",
      adminName: "Ama Boateng",
      email: "ama.admin@example.com",
      phone: "0244000111",
      password: ADMIN_PASSWORD,
      privacyAccepted: true,
    };

    it("refuses a cross-origin registration and writes nothing", async () => {
      const result = await call(
        registerRoute.POST,
        post("/api/schools/register", { ...validForm, schoolName: "Forged Origin School" }, { origin: "https://evil.example" }),
      );

      expectStatus(result, 403);
      expect(result.body.error).toMatch(/cross-origin/i);
      // `User` is exempt from row-level security, so this is a genuine global count.
      expect(await adminPrisma.user.count()).toBe(0);
    });

    it("refuses a registration without privacy consent", async () => {
      const result = await call(
        registerRoute.POST,
        post("/api/schools/register", { ...validForm, privacyAccepted: false }, { "x-forwarded-for": "203.0.113.40" }),
      );

      expectStatus(result, 400);
      expect(await adminPrisma.user.count()).toBe(0);
    });

    it("creates a whole workspace from one public form", async () => {
      const result = await call(
        registerRoute.POST,
        post("/api/schools/register", validForm, { "x-forwarded-for": "203.0.113.11" }),
      );

      expectStatus(result, 201);
      const slug = String(result.body.schoolCode ?? "");
      expect(slug.length).toBeGreaterThan(0);

      const created = await adminPrisma.school.findFirst({ where: { slug } });
      expect(created?.id).toBeTruthy();
      school.id = created?.id;
      school.name = created?.name;
      school.slug = created?.slug;

      const rows = await inSchool(String(school.id), async (tx) => ({
        user: await tx.user.findUnique({ where: { email: validForm.email } }),
        memberships: await tx.schoolMembership.findMany({ where: { schoolId: String(school.id) } }),
        roles: await tx.schoolMembershipRole.findMany({ where: { schoolId: String(school.id) } }),
        settings: await tx.schoolSettings.findUnique({ where: { schoolId: String(school.id) } }),
        audit: await tx.schoolAuditLog.findMany({ where: { schoolId: String(school.id) } }),
      }));

      school.userId = rows.user?.id;
      school.membershipId = rows.memberships[0]?.id;

      expect(created?.status).toBe("ACTIVE");
      expect(created?.timezone).toBe("Africa/Accra");
      // A Ghana number typed as `0244000111` is stored in canonical E.164 form.
      expect(rows.user?.phoneE164).toBe("+233244000111");
      expect(rows.user?.passwordHash?.startsWith("$2b$12$")).toBe(true);
      expect(rows.user?.privacyConsentAt).toBeInstanceOf(Date);
      expect(rows.memberships).toHaveLength(1);
      expect(rows.memberships[0]?.status).toBe("ACTIVE");
      expect(rows.roles.map((role) => role.role)).toEqual(["SCHOOL_ADMIN"]);
      expect(rows.settings?.attendanceLockDays).toBe(3);
      expect(rows.settings?.absenceAlertsEnabled).toBe(false);
      expect(rows.audit.map((entry) => entry.action)).toContain("SCHOOL_REGISTERED");
    });

    it("refuses to register the same email twice", async () => {
      const result = await call(
        registerRoute.POST,
        post(
          "/api/schools/register",
          { ...validForm, schoolName: "Duplicate Email School", phone: "0244000112" },
          { "x-forwarded-for": "203.0.113.12" },
        ),
      );

      expectStatus(result, 409);
      expect(await adminPrisma.user.count()).toBe(1);
    });

    it("rejects a phone number that is not Ghanaian", async () => {
      const result = await call(
        registerRoute.POST,
        post(
          "/api/schools/register",
          { ...validForm, schoolName: "Foreign Phone School", email: "foreign@example.com", phone: "+12025550123" },
          { "x-forwarded-for": "203.0.113.13" },
        ),
      );

      expectStatus(result, 400);
      expect(result.body.error).toMatch(/ghana/i);
      expect(await adminPrisma.user.count()).toBe(1);
    });
  });

  describe("school setup", () => {
    it("saves the school profile into the school's settings", async () => {
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "save-profile",
        schoolName: "St Marys Demonstration School",
        address: "Akosua Road, Greater Accra",
        phone: "0302000111",
        motto: "Service and Learning",
        headteacherName: "Grace Owusu",
      }));

      expectStatus(result, 200);
      const settings = await inSchool(String(school.id), (tx) =>
        tx.schoolSettings.findUnique({ where: { schoolId: String(school.id) } }),
      );
      expect(settings?.motto).toBe("Service and Learning");
      expect(settings?.headteacherName).toBe("Grace Owusu");
      expect(settings?.address).toBe("Akosua Road, Greater Accra");
      expect(settings?.phone).toBe("+233302000111");
    });

    it("creates and activates the academic year and the current term", async () => {
      const year = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-year",
        name: "2026/2027",
        startsOn: dayKey(-90),
        endsOn: dayKey(180),
      }));
      expectStatus(year, 200);

      const createdYear = await inSchool(String(school.id), (tx) =>
        tx.academicYear.findFirst({ where: { schoolId: String(school.id) } }),
      );
      school.yearId = createdYear?.id;
      expect(school.yearId).toBeTruthy();

      const term = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-term",
        academicYearId: school.yearId,
        termNumber: 1,
        startsOn: dayKey(-30),
        endsOn: dayKey(60),
      }));
      expectStatus(term, 200);

      const createdTerm = await inSchool(String(school.id), (tx) =>
        tx.term.findFirst({ where: { schoolId: String(school.id) } }),
      );
      school.termId = createdTerm?.id;
      expect(school.termId).toBeTruthy();
      // A newly created term is planned until a member of staff activates it.
      expect(createdTerm?.status).toBe("PLANNED");

      const activate = await call(setupRoute.POST, post("/api/school/setup", {
        action: "activate-term",
        termId: school.termId,
      }));
      expectStatus(activate, 200);

      const rows = await inSchool(String(school.id), async (tx) => ({
        term: await tx.term.findUnique({ where: { id: String(school.termId), schoolId: String(school.id) } }),
        year: await tx.academicYear.findUnique({ where: { id: String(school.yearId), schoolId: String(school.id) } }),
      }));
      expect(rows.term?.status).toBe("ACTIVE");
      expect(rows.year?.status).toBe("ACTIVE");
      // The term window has to contain today or attendance and results refuse to open.
      expect(rows.term?.startsOn.getTime()).toBeLessThanOrEqual(Date.now());
      expect(rows.term?.endsOn.getTime()).toBeGreaterThanOrEqual(Date.now());
    });

    it("refuses a term that ends before it starts", async () => {
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-term",
        academicYearId: school.yearId,
        termNumber: 2,
        startsOn: dayKey(40),
        endsOn: dayKey(10),
      }));

      expectStatus(result, 400);
      expect(result.body.error).toMatch(/end date/i);
      const terms = await inSchool(String(school.id), (tx) => tx.term.count({ where: { schoolId: String(school.id) } }));
      expect(terms).toBe(1);
    });

    it("creates the class, the subject, and turns absence alerts on", async () => {
      const klass = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-class",
        name: "Basic 3 A",
        level: 3,
        stream: "",
      }));
      expectStatus(klass, 200);

      const subject = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-subject",
        name: "Mathematics",
        code: "MATH",
      }));
      expectStatus(subject, 200);

      const alerts = await call(setupRoute.POST, post("/api/school/setup", {
        action: "save-absence-alerts",
        absenceAlertsEnabled: true,
        absenceAlertDays: 2,
      }));
      expectStatus(alerts, 200);

      const rows = await inSchool(String(school.id), async (tx) => ({
        klass: await tx.schoolClass.findFirst({ where: { schoolId: String(school.id), name: "Basic 3 A" } }),
        subject: await tx.subject.findFirst({ where: { schoolId: String(school.id) } }),
        settings: await tx.schoolSettings.findUnique({ where: { schoolId: String(school.id) } }),
      }));
      school.classId = rows.klass?.id;
      school.subjectId = rows.subject?.id;

      expect(rows.klass?.isActive).toBe(true);
      expect(rows.subject?.code).toBe("MATH");
      expect(rows.settings?.absenceAlertsEnabled).toBe(true);
      expect(rows.settings?.absenceAlertDays).toBe(2);
    });

    it("refuses an absence alert threshold outside the allowed range", async () => {
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "save-absence-alerts",
        absenceAlertsEnabled: true,
        absenceAlertDays: 99,
      }));

      expectStatus(result, 400);
      const settings = await inSchool(String(school.id), (tx) =>
        tx.schoolSettings.findUnique({ where: { schoolId: String(school.id) } }),
      );
      expect(settings?.absenceAlertDays).toBe(2);
    });

    it("refuses a duplicate class name", async () => {
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-class",
        name: "Basic 3 A",
        level: 3,
        stream: "",
      }));

      expectStatus(result, 409);
      expect(JSON.stringify(result.body)).not.toMatch(/route\.ts|tx\.|prisma|invocation/i);
    });

    it("creates a teacher account that must change its initial password", async () => {
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-teacher",
        fullName: "Kwame Mensah",
        email: "kwame.teacher@example.com",
        phone: "0244000222",
        staffNumber: "STF-01",
        jobTitle: "Class Teacher",
        initialPassword: TEACHER_PASSWORD,
      }));
      expectStatus(result, 200);

      const rows = await inSchool(String(school.id), async (tx) => {
        const profile = await tx.teacherProfile.findFirst({ where: { schoolId: String(school.id) } });
        const user = await tx.user.findUnique({ where: { email: "kwame.teacher@example.com" } });
        const membership = user
          ? await tx.schoolMembership.findFirst({ where: { schoolId: String(school.id), userId: user.id } })
          : null;
        const roles = membership
          ? await tx.schoolMembershipRole.findMany({ where: { schoolId: String(school.id), membershipId: membership.id } })
          : [];
        return { profile, user, membership, roles };
      });

      school.teacherProfileId = rows.profile?.id;
      school.teacherUserId = rows.user?.id;
      school.teacherMembershipId = rows.membership?.id;

      expect(rows.profile?.id).toBeTruthy();
      expect(rows.user?.mustChangePassword).toBe(true);
      expect(rows.user?.phoneE164).toBe("+233244000222");
      expect(rows.membership?.status).toBe("ACTIVE");
      expect(rows.roles.map((role) => role.role)).toEqual(["TEACHER"]);
    });

    it("assigns the teacher to the class and subject", async () => {
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "assign-teacher",
        classId: school.classId,
        subjectId: school.subjectId,
        teacherProfileId: school.teacherProfileId,
        academicYearId: school.yearId,
      }));
      expectStatus(result, 200);

      const assignment = await inSchool(String(school.id), (tx) =>
        tx.classSubjectAssignment.findFirst({ where: { schoolId: String(school.id) } }),
      );
      expect(assignment?.classId).toBe(school.classId);
      expect(assignment?.subjectId).toBe(school.subjectId);
    });

    it("refuses a teacher who tries to change school setup", async () => {
      signInAs(teacherContext());
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-class",
        name: "Basic 9 Z",
        level: 9,
        stream: "",
      }));

      expectStatus(result, 403);
      const classes = await inSchool(String(school.id), (tx) => tx.schoolClass.count({ where: { schoolId: String(school.id) } }));
      expect(classes).toBe(1);
    });

    it("refuses an anonymous request", async () => {
      signInAs(null);
      const result = await call(setupRoute.POST, post("/api/school/setup", { action: "save-profile", schoolName: "Anonymous" }));
      expectStatus(result, 401);
    });
  });

  describe("student records", () => {
    it("creates a student with two guardians and exactly one primary contact", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "create-student",
        admissionNumber: "adm-2026-001",
        fullName: "Akosua Darko",
        dateOfBirth: "2016-05-04",
        gender: "FEMALE",
        classId: school.classId,
        academicYearId: school.yearId,
        startsOn: dayKey(-20),
        guardians: [
          { fullName: "Yaw Darko", phone: "0244000333", relationship: "Father", isPrimary: true },
          { fullName: "Adjoa Darko", phone: "0244000444", email: "", relationship: "Mother", isPrimary: false },
        ],
      }));

      expectStatus(result, 201);

      const rows = await inSchool(String(school.id), async (tx) => {
        const student = await tx.student.findFirst({
          where: { schoolId: String(school.id), admissionNumber: "ADM-2026-001" },
        });
        if (!student) return { student: null, enrollments: [], guardians: [], parents: [] };
        return {
          student,
          enrollments: await tx.studentEnrollment.findMany({ where: { schoolId: String(school.id), studentId: student.id } }),
          guardians: await tx.studentGuardian.findMany({ where: { schoolId: String(school.id), studentId: student.id } }),
          parents: await tx.parentProfile.findMany({ where: { schoolId: String(school.id) } }),
        };
      });

      school.studentId = rows.student?.id;
      expect(school.studentId).toBeTruthy();

      // The admission number is normalized to upper case by the schema itself.
      expect(rows.student?.admissionNumber).toBe("ADM-2026-001");
      expect(rows.student?.fullName).toBe("Akosua Darko");
      expect(rows.student?.status).toBe("ACTIVE");
      expect(rows.student?.consentCollectedAt).toBeNull();
      expect(rows.enrollments).toHaveLength(1);
      expect(rows.enrollments[0]?.status).toBe("ACTIVE");
      expect(rows.enrollments[0]?.classId).toBe(school.classId);
      expect(rows.guardians).toHaveLength(2);
      expect(rows.guardians.filter((link) => link.isPrimary)).toHaveLength(1);
      // Invited guardian accounts exist but cannot sign in.
      expect(rows.parents.length).toBeGreaterThanOrEqual(2);
      const invited = await inSchool(String(school.id), (tx) =>
        tx.user.findMany({ where: { phoneE164: { in: ["+233244000333", "+233244000444"] } } }),
      );
      expect(invited.every((user) => user.passwordHash === null)).toBe(true);
    });

    it("creates a second student so batches have more than one row", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "create-student",
        admissionNumber: "adm-2026-002",
        fullName: "Kofi Darko",
        dateOfBirth: "2017-02-11",
        gender: "MALE",
        classId: school.classId,
        academicYearId: school.yearId,
        startsOn: dayKey(-20),
        // The same father, already an invited account: the link must be reused.
        guardians: [{ fullName: "Yaw Darko", phone: "0244000333", relationship: "Father", isPrimary: true }],
      }));

      expectStatus(result, 201);
      const student = await inSchool(String(school.id), (tx) =>
        tx.student.findFirst({ where: { schoolId: String(school.id), admissionNumber: "ADM-2026-002" } }),
      );
      school.secondStudentId = student?.id;
      expect(school.secondStudentId).toBeTruthy();

      const parents = await inSchool(String(school.id), (tx) =>
        tx.parentProfile.count({ where: { schoolId: String(school.id) } }),
      );
      expect(parents).toBe(2);
    });

    it("refuses a duplicate admission number", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "create-student",
        admissionNumber: "ADM-2026-001",
        fullName: "Impostor Pupil",
        gender: "UNSPECIFIED",
        classId: school.classId,
        academicYearId: school.yearId,
        startsOn: dayKey(-1),
        guardians: [],
      }));

      expectStatus(result, 409);
      expect(result.body.error).toMatch(/already exists/i);
      // A Prisma 7 message quotes the source lines around the failing call. None of that
      // may reach a browser: it names server files and reproduces the query.
      expect(JSON.stringify(result.body)).not.toMatch(/route\.ts|tx\.|prisma|invocation/i);
      const count = await inSchool(String(school.id), (tx) =>
        tx.student.count({ where: { schoolId: String(school.id), admissionNumber: "ADM-2026-001" } }),
      );
      expect(count).toBe(1);
    });

    it("refuses two primary guardians on one student", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "create-student",
        admissionNumber: "adm-2026-003",
        fullName: "Two Primaries",
        gender: "UNSPECIFIED",
        classId: school.classId,
        academicYearId: school.yearId,
        startsOn: dayKey(-1),
        guardians: [
          { fullName: "First Parent", phone: "0244000555", relationship: "Father", isPrimary: true },
          { fullName: "Second Parent", phone: "0244000666", relationship: "Mother", isPrimary: true },
        ],
      }));

      expectStatus(result, 400);
      expect(result.body.error).toMatch(/exactly one primary/i);
    });

    it("records a guardian consent decision", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "save-consent",
        studentId: school.studentId,
        consentMethod: "SIGNED_FORM",
        consentCollectedAt: dayKey(-5),
        consentReference: "FORM-12",
      }));
      expectStatus(result, 200);

      const student = await inSchool(String(school.id), (tx) =>
        tx.student.findUnique({ where: { id: String(school.studentId), schoolId: String(school.id) } }),
      );
      expect(student?.consentCollectedAt).toBeInstanceOf(Date);
      expect(student?.consentMethod).toBe("SIGNED_FORM");
      expect(student?.consentReference).toBe("FORM-12");
    });

    it("refuses a consent date in the future", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "save-consent",
        studentId: school.secondStudentId,
        consentMethod: "VERBAL",
        consentCollectedAt: dayKey(3),
      }));

      expectStatus(result, 400);
      const student = await inSchool(String(school.id), (tx) =>
        tx.student.findUnique({ where: { id: String(school.secondStudentId), schoolId: String(school.id) } }),
      );
      expect(student?.consentCollectedAt).toBeNull();
    });

    it("adds a third guardian without disturbing the primary contact", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", {
        action: "save-guardian",
        studentId: school.studentId,
        fullName: "Nana Darko",
        phone: "0244000777",
        relationship: "Grandmother",
        isPrimary: false,
      }));
      expectStatus(result, 200);

      const links = await inSchool(String(school.id), (tx) =>
        tx.studentGuardian.findMany({ where: { schoolId: String(school.id), studentId: String(school.studentId) } }),
      );
      expect(links).toHaveLength(3);
      expect(links.filter((link) => link.isPrimary)).toHaveLength(1);
    });

    it("finds a student by search term", async () => {
      const result = await call(studentsRoute.POST, post("/api/school/students", { action: "search-students", query: "akosua" }));
      expectStatus(result, 200);
      expect(JSON.stringify(result.body)).toContain("ADM-2026-001");
      expect(JSON.stringify(result.body)).not.toContain("ADM-2026-002");
    });

    it("refuses a teacher in the student directory", async () => {
      signInAs(teacherContext());
      const result = await call(studentsRoute.POST, post("/api/school/students", { action: "search-students", query: "akosua" }));
      expectStatus(result, 403);
    });
  });

  describe("daily attendance", () => {
    it("saves a register as the assigned teacher", async () => {
      signInAs(teacherContext());
      const result = await call(attendanceRoute.POST, post("/api/school/attendance", {
        action: "save-attendance",
        classId: school.classId,
        attendanceDate: dayKey(0),
        records: [
          { studentId: school.studentId, status: "PRESENT", note: "" },
          { studentId: school.secondStudentId, status: "ABSENT", note: "No message from home" },
        ],
      }));

      expectStatus(result, 200);

      const marks = await inSchool(String(school.id), (tx) =>
        tx.attendanceRecord.findMany({ where: { schoolId: String(school.id), classId: String(school.classId) } }),
      );
      expect(marks).toHaveLength(2);
      expect(marks.map((mark) => mark.status).sort()).toEqual(["ABSENT", "PRESENT"]);
      const absent = marks.find((mark) => mark.status === "ABSENT");
      expect(absent?.note).toBe("No message from home");
      expect(absent?.studentId).toBe(school.secondStudentId);
    });

    it("re-saves the same day instead of duplicating it", async () => {
      const result = await call(attendanceRoute.POST, post("/api/school/attendance", {
        action: "save-attendance",
        classId: school.classId,
        attendanceDate: dayKey(0),
        records: [{ studentId: school.secondStudentId, status: "LATE", note: "" }],
      }));
      expectStatus(result, 200);

      const marks = await inSchool(String(school.id), (tx) =>
        tx.attendanceRecord.findMany({ where: { schoolId: String(school.id), classId: String(school.classId) } }),
      );
      // A partial save leaves the pupil who was not mentioned untouched.
      expect(marks).toHaveLength(2);
      expect(marks.map((mark) => mark.status).sort()).toEqual(["LATE", "PRESENT"]);
    });

    it("refuses a date outside the attendance lock window and writes nothing", async () => {
      const lockedDate = dayKey(-10);
      const result = await call(attendanceRoute.POST, post("/api/school/attendance", {
        action: "save-attendance",
        classId: school.classId,
        attendanceDate: lockedDate,
        records: [{ studentId: school.studentId, status: "PRESENT", note: "" }],
      }));

      expect(result.status, JSON.stringify(result.body)).toBeGreaterThanOrEqual(400);
      expect(result.body.error).toBeTruthy();
      const marks = await inSchool(String(school.id), (tx) =>
        tx.attendanceRecord.count({
          where: { schoolId: String(school.id), attendanceDate: new Date(`${lockedDate}T00:00:00.000Z`) },
        }),
      );
      expect(marks).toBe(0);
    });

    it("refuses a teacher who is not assigned to the class", async () => {
      const otherClass = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-class",
        name: "Basic 4 A",
        level: 4,
        stream: "",
      }));
      expectStatus(otherClass, 200);
      const created = await inSchool(String(school.id), (tx) =>
        tx.schoolClass.findFirst({ where: { schoolId: String(school.id), name: "Basic 4 A" } }),
      );
      expect(created?.id).toBeTruthy();

      signInAs(teacherContext());
      const result = await call(attendanceRoute.POST, post("/api/school/attendance", {
        action: "save-attendance",
        classId: created?.id,
        attendanceDate: dayKey(0),
        records: [{ studentId: school.studentId, status: "PRESENT", note: "" }],
      }));

      expectStatus(result, 403);
    });
  });

  describe("fees, invoices, and receipts", () => {
    it("creates a fee structure whose required items total correctly", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "create-fee-structure",
        classId: school.classId,
        termId: school.termId,
        name: "Michaelmas fees",
        items: [
          { name: "Tuition", amount: "350.00", isOptional: false },
          { name: "PTA Levy", amount: "20.00", isOptional: false },
          { name: "Sports Kit", amount: "45.00", isOptional: true },
        ],
      }));

      expectStatus(result, 201);

      const rows = await inSchool(String(school.id), async (tx) => {
        const structure = await tx.feeStructure.findFirst({ where: { schoolId: String(school.id) } });
        const items = structure
          ? await tx.feeStructureItem.findMany({ where: { schoolId: String(school.id), feeStructureId: structure.id } })
          : [];
        return { structure, items };
      });
      school.structureId = rows.structure?.id;

      expect(rows.items).toHaveLength(3);
      const required = rows.items.filter((item) => !item.isOptional).reduce((total, item) => total + Number(item.amount), 0);
      expect(required).toBe(370);
    });

    it("refuses a structure made only of optional items", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "create-fee-structure",
        classId: school.classId,
        termId: school.termId,
        name: "Optional only",
        items: [{ name: "Club Fee", amount: "10.00", isOptional: true }],
      }));

      expectStatus(result, 400);
      expect(result.body.error).toMatch(/at least one required/i);
      const structures = await inSchool(String(school.id), (tx) => tx.feeStructure.count({ where: { schoolId: String(school.id) } }));
      expect(structures).toBe(1);
    });

    it("generates one invoice per enrolled student, from required items only", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "generate-invoices",
        structureId: school.structureId,
        dueDate: dayKey(30),
      }));
      expectStatus(result, 200);

      const rows = await inSchool(String(school.id), async (tx) => ({
        invoices: await tx.studentInvoice.findMany({ where: { schoolId: String(school.id) }, orderBy: { createdAt: "asc" } }),
        lines: await tx.invoiceLineItem.findMany({ where: { schoolId: String(school.id) } }),
      }));
      school.invoiceId = rows.invoices[0]?.id;
      school.secondInvoiceId = rows.invoices[1]?.id;
      school.invoiceNumber = rows.invoices[0]?.invoiceNumber;

      expect(rows.invoices).toHaveLength(2);
      for (const invoice of rows.invoices) {
        expect(Number(invoice.totalAmount)).toBe(370);
        expect(Number(invoice.amountPaid)).toBe(0);
        expect(invoice.status).toBe("UNPAID");
        expect(invoice.invoiceNumber).toBeTruthy();
      }
      // Two required items per invoice; the optional sports kit is never billed.
      expect(rows.lines).toHaveLength(4);
      expect(rows.lines.filter((line) => line.name === "Sports Kit")).toHaveLength(0);
    });

    it("is idempotent: generating again adds no invoices", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "generate-invoices",
        structureId: school.structureId,
      }));
      expectStatus(result, 200);
      const invoices = await inSchool(String(school.id), (tx) =>
        tx.studentInvoice.count({ where: { schoolId: String(school.id) } }),
      );
      expect(invoices).toBe(2);
    });

    it("records a partial receipt, then settles the invoice", async () => {
      const partial = await call(feesRoute.POST, post("/api/school/fees", {
        action: "record-payment",
        requestId: randomUUID(),
        invoiceId: school.invoiceId,
        amount: "200.00",
        method: "CASH",
      }));
      expectStatus(partial, 200);

      const afterPartial = await inSchool(String(school.id), (tx) =>
        tx.studentInvoice.findUnique({ where: { id: String(school.invoiceId), schoolId: String(school.id) } }),
      );
      expect(afterPartial?.status).toBe("PARTIAL");
      expect(Number(afterPartial?.amountPaid)).toBe(200);

      const rest = await call(feesRoute.POST, post("/api/school/fees", {
        action: "record-payment",
        requestId: randomUUID(),
        invoiceId: school.invoiceId,
        amount: "170.00",
        method: "MOMO",
        provider: "MTN MoMo",
        providerReference: "MOMO-889911",
      }));
      expectStatus(rest, 200);

      const settled = await inSchool(String(school.id), async (tx) => ({
        invoice: await tx.studentInvoice.findUnique({ where: { id: String(school.invoiceId), schoolId: String(school.id) } }),
        payments: await tx.feePayment.findMany({ where: { schoolId: String(school.id) }, orderBy: { createdAt: "asc" } }),
      }));
      school.paymentId = settled.payments[0]?.id;

      expect(settled.invoice?.status).toBe("PAID");
      expect(Number(settled.invoice?.amountPaid)).toBe(370);
      expect(settled.payments).toHaveLength(2);
      expect(settled.payments.every((payment) => payment.status === "RECORDED")).toBe(true);
      expect(settled.payments.every((payment) => payment.receiptNumber.length > 0)).toBe(true);
      expect(new Set(settled.payments.map((payment) => payment.receiptNumber)).size).toBe(2);
    });

    it("refuses a non-cash receipt without a transaction reference", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "record-payment",
        requestId: randomUUID(),
        invoiceId: school.secondInvoiceId,
        amount: "10.00",
        method: "MOMO",
        providerReference: "",
      }));

      expectStatus(result, 400);
      expect(result.body.error).toMatch(/reference/i);
    });

    it("refuses an overpayment", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "record-payment",
        requestId: randomUUID(),
        invoiceId: school.secondInvoiceId,
        amount: "9999.00",
        method: "CASH",
      }));

      expect(result.status, JSON.stringify(result.body)).toBeGreaterThanOrEqual(400);
      const invoice = await inSchool(String(school.id), (tx) =>
        tx.studentInvoice.findUnique({ where: { id: String(school.secondInvoiceId), schoolId: String(school.id) } }),
      );
      expect(invoice?.status).toBe("UNPAID");
      expect(Number(invoice?.amountPaid)).toBe(0);
    });

    it("discounts an invoice and records the reason", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "apply-discount",
        invoiceId: school.secondInvoiceId,
        discountAmount: "70.00",
        discountReason: "Sibling scholarship",
      }));
      expectStatus(result, 200);

      const invoice = await inSchool(String(school.id), (tx) =>
        tx.studentInvoice.findUnique({ where: { id: String(school.secondInvoiceId), schoolId: String(school.id) } }),
      );
      expect(Number(invoice?.discountAmount)).toBe(70);
      expect(invoice?.discountReason).toBe("Sibling scholarship");
      expect(invoice?.status).toBe("UNPAID");
    });

    it("refuses a discount with money attached but no reason", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "apply-discount",
        invoiceId: school.secondInvoiceId,
        discountAmount: "5.00",
        discountReason: "",
      }));
      expectStatus(result, 400);
    });

    it("settles the discounted invoice for what is actually owed", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "record-payment",
        requestId: randomUUID(),
        invoiceId: school.secondInvoiceId,
        amount: "300.00",
        method: "BANK_TRANSFER",
        provider: "GCB Bank",
        providerReference: "GCB-55120",
      }));
      expectStatus(result, 200);

      const invoice = await inSchool(String(school.id), (tx) =>
        tx.studentInvoice.findUnique({ where: { id: String(school.secondInvoiceId), schoolId: String(school.id) } }),
      );
      expect(invoice?.status).toBe("PAID");
      expect(Number(invoice?.amountPaid)).toBe(300);
    });

    it("reverses a receipt and restores the balance", async () => {
      const result = await call(feesRoute.POST, post("/api/school/fees", {
        action: "reverse-payment",
        paymentId: school.paymentId,
        reason: "Recorded against the wrong invoice",
      }));
      expectStatus(result, 200);

      const rows = await inSchool(String(school.id), async (tx) => ({
        payment: await tx.feePayment.findUnique({ where: { id: String(school.paymentId), schoolId: String(school.id) } }),
        invoice: await tx.studentInvoice.findUnique({ where: { id: String(school.invoiceId), schoolId: String(school.id) } }),
      }));
      expect(rows.payment?.status).toBe("REVERSED");
      expect(rows.payment?.reversalReason).toBe("Recorded against the wrong invoice");
      expect(rows.payment?.reversedAt).toBeInstanceOf(Date);
      expect(Number(rows.invoice?.amountPaid)).toBe(170);
      expect(rows.invoice?.status).toBe("PARTIAL");
    });

    it("refuses a teacher in the finance workspace", async () => {
      signInAs(teacherContext());
      const result = await call(feesRoute.POST, post("/api/school/fees", { action: "search-fees", query: "adm" }));
      expectStatus(result, 403);
    });
  });

  describe("assessment scores and grades", () => {
    it("creates an assessment inside the active term", async () => {
      const result = await call(resultsRoute.POST, post("/api/school/results", {
        action: "create-assessment",
        classId: school.classId,
        subjectId: school.subjectId,
        title: "Class Test 1",
        assessmentDate: dayKey(-5),
        maxScore: "100.00",
        weight: "1",
      }));
      expectStatus(result, 200);

      const assessment = await inSchool(String(school.id), (tx) =>
        tx.assessment.findFirst({ where: { schoolId: String(school.id) } }),
      );
      school.assessmentId = assessment?.id;
      expect(assessment?.title).toBe("Class Test 1");
      expect(Number(assessment?.maxScore)).toBe(100);
      expect(assessment?.termId).toBe(school.termId);
    });

    it("refuses an assessment dated outside the active term", async () => {
      const result = await call(resultsRoute.POST, post("/api/school/results", {
        action: "create-assessment",
        classId: school.classId,
        subjectId: school.subjectId,
        title: "Out Of Term Test",
        assessmentDate: dayKey(120),
        maxScore: "100.00",
      }));

      expect(result.status, JSON.stringify(result.body)).toBeGreaterThanOrEqual(400);
      const assessments = await inSchool(String(school.id), (tx) => tx.assessment.count({ where: { schoolId: String(school.id) } }));
      expect(assessments).toBe(1);
    });

    it("records marks and refuses one above the maximum", async () => {
      const saved = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-scores",
        assessmentId: school.assessmentId,
        scores: [
          { studentId: school.studentId, score: "82.50" },
          { studentId: school.secondStudentId, score: "64.00" },
        ],
      }));
      expectStatus(saved, 200);

      const scores = await inSchool(String(school.id), (tx) =>
        tx.assessmentScore.findMany({ where: { schoolId: String(school.id), assessmentId: String(school.assessmentId) } }),
      );
      expect(scores).toHaveLength(2);
      expect(scores.map((score) => Number(score.score)).sort((a, b) => a - b)).toEqual([64, 82.5]);

      const tooHigh = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-scores",
        assessmentId: school.assessmentId,
        scores: [{ studentId: school.studentId, score: "140.00" }],
      }));
      expect(tooHigh.status, JSON.stringify(tooHigh.body)).toBeGreaterThanOrEqual(400);

      const unchanged = await inSchool(String(school.id), (tx) =>
        tx.assessmentScore.findFirst({
          where: {
            schoolId: String(school.id),
            studentId: String(school.studentId),
            assessmentId: String(school.assessmentId),
          },
        }),
      );
      expect(Number(unchanged?.score)).toBe(82.5);
    });

    it("refuses the same student twice in one score save", async () => {
      const result = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-scores",
        assessmentId: school.assessmentId,
        scores: [
          { studentId: school.studentId, score: "70.00" },
          { studentId: school.studentId, score: "71.00" },
        ],
      }));

      expectStatus(result, 400);
      expect(result.body.error).toMatch(/only appear once/i);
    });

    it("configures a grade scale that must start at zero", async () => {
      const withoutZero = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-grade-scale",
        bands: [
          { label: "A", minimumPercent: "80" },
          { label: "B", minimumPercent: "50" },
        ],
      }));
      expectStatus(withoutZero, 400);
      expect(withoutZero.body.error).toMatch(/0%/);

      const saved = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-grade-scale",
        bands: [
          { label: "A", minimumPercent: "80" },
          { label: "B", minimumPercent: "65" },
          { label: "C", minimumPercent: "50" },
          { label: "D", minimumPercent: "0" },
        ],
      }));
      expectStatus(saved, 200);

      const bands = await inSchool(String(school.id), (tx) =>
        tx.gradeBand.findMany({ where: { schoolId: String(school.id) } }),
      );
      expect(bands).toHaveLength(4);
      expect(bands.map((band) => band.label).sort()).toEqual(["A", "B", "C", "D"]);
    });

    it("refuses a teacher saving a grade scale", async () => {
      signInAs(teacherContext());
      const result = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-grade-scale",
        bands: [{ label: "Pass", minimumPercent: "0" }],
      }));
      expectStatus(result, 403);
    });
  });

  describe("exports", () => {
    it("downloads the attendance report for the class and term", async () => {
      const response = await attendanceExportRoute.GET(
        get(`/api/school/attendance/export?classId=${school.classId}&termId=${school.termId}`),
      );
      const csv = await response.text();
      expect(response.status, `export answered ${response.status}: ${csv.slice(0, 300)}`).toBe(200);
      expect(csv).toContain("ADM-2026-001");
      expect(csv).toContain("ADM-2026-002");
      expect(response.headers.get("cache-control")).toMatch(/no-store/);
    });

    it("refuses an export with no class chosen", async () => {
      const response = await attendanceExportRoute.GET(get(`/api/school/attendance/export?termId=${school.termId}`));
      expect(response.status).toBe(400);
    });

    it("downloads the invoice export", async () => {
      const response = await feesExportRoute.GET(get(`/api/school/fees/export?type=invoices&termId=${school.termId}`));
      const csv = await response.text();
      expect(response.status, `export answered ${response.status}: ${csv.slice(0, 300)}`).toBe(200);
      expect(csv).toContain(String(school.invoiceNumber));
      expect(csv).toContain("370.00");
    });

    it("downloads the payment export, reversed receipts included", async () => {
      const response = await feesExportRoute.GET(get("/api/school/fees/export?type=payments"));
      const csv = await response.text();
      expect(response.status, `export answered ${response.status}: ${csv.slice(0, 300)}`).toBe(200);
      expect(csv).toContain("MOMO-889911");
      expect(csv).toContain("GCB-55120");
    });
  });

  describe("tenant scoping", () => {
    it("gives a second school a workspace of its own", async () => {
      const result = await call(registerRoute.POST, post("/api/schools/register", {
        schoolName: "Second Demonstration School",
        adminName: "Kwesi Appiah",
        email: "kwesi.admin@example.com",
        phone: "0244000888",
        password: ADMIN_PASSWORD,
        privacyAccepted: true,
      }, { "x-forwarded-for": "203.0.113.21" }));
      expectStatus(result, 201);

      const created = await adminPrisma.school.findFirst({ where: { slug: String(result.body.schoolCode) } });
      otherSchool.id = created?.id;
      otherSchool.name = created?.name;
      otherSchool.slug = created?.slug;

      const rows = await inSchool(String(otherSchool.id), async (tx) => ({
        user: await tx.user.findUnique({ where: { email: "kwesi.admin@example.com" } }),
        membership: await tx.schoolMembership.findFirst({ where: { schoolId: String(otherSchool.id) } }),
        students: await tx.student.count({ where: { schoolId: String(otherSchool.id) } }),
      }));
      otherSchool.userId = rows.user?.id;
      otherSchool.membershipId = rows.membership?.id;

      expect(otherSchool.id).toBeTruthy();
      expect(otherSchool.id).not.toBe(school.id);
      // A brand new tenant starts empty even though the database holds another school's work.
      expect(rows.students).toBe(0);
    });

    it("shows the second school none of the first school's records", async () => {
      signInAs(otherAdminContext());

      const search = await call(studentsRoute.POST, post("/api/school/students", { action: "search-students", query: "akosua" }));
      expectStatus(search, 200);
      expect(JSON.stringify(search.body)).not.toContain("ADM-2026-001");

      const fees = await call(feesRoute.POST, post("/api/school/fees", { action: "search-fees", query: "adm" }));
      expectStatus(fees, 200);
      expect(JSON.stringify(fees.body)).not.toContain(String(school.invoiceNumber));
    });

    it("refuses the second school's admin writing to the first school's class", async () => {
      signInAs(otherAdminContext());

      const attendance = await call(attendanceRoute.POST, post("/api/school/attendance", {
        action: "save-attendance",
        classId: school.classId,
        attendanceDate: dayKey(0),
        records: [{ studentId: school.studentId, status: "ABSENT", note: "" }],
      }));
      expect(attendance.status, JSON.stringify(attendance.body)).toBeGreaterThanOrEqual(400);

      const payment = await call(feesRoute.POST, post("/api/school/fees", {
        action: "record-payment",
        requestId: randomUUID(),
        invoiceId: school.invoiceId,
        amount: "10.00",
        method: "CASH",
      }));
      expect(payment.status, JSON.stringify(payment.body)).toBeGreaterThanOrEqual(400);

      // The first school's register is exactly as it was left: PRESENT and LATE.
      const marks = await inSchool(String(school.id), (tx) =>
        tx.attendanceRecord.findMany({ where: { schoolId: String(school.id), classId: String(school.classId) } }),
      );
      expect(marks.map((mark) => mark.status).sort()).toEqual(["LATE", "PRESENT"]);

      const invoice = await inSchool(String(school.id), (tx) =>
        tx.studentInvoice.findUnique({ where: { id: String(school.invoiceId), schoolId: String(school.id) } }),
      );
      expect(Number(invoice?.amountPaid)).toBe(170);
    });

    it("refuses the second school's admin changing the first school's setup", async () => {
      signInAs(otherAdminContext());
      const result = await call(setupRoute.POST, post("/api/school/setup", {
        action: "save-absence-alerts",
        absenceAlertsEnabled: false,
        absenceAlertDays: 20,
      }));

      // The request is scoped to the caller's own school, so it succeeds there and
      // leaves the first school's setting alone — which is the point.
      expectStatus(result, 200);
      const settings = await inSchool(String(school.id), (tx) =>
        tx.schoolSettings.findUnique({ where: { schoolId: String(school.id) } }),
      );
      expect(settings?.absenceAlertsEnabled).toBe(true);
      expect(settings?.absenceAlertDays).toBe(2);
    });
  });

  /**
   * A register arrives as a spreadsheet, and a school will not type it in twice. These
   * tests drive the upload through its route, so the file cap, the role gate, the
   * preview/commit pair and the durable job record are all under test together.
   *
   * They run last on purpose: an import adds pupils, and the fees, attendance and export
   * assertions above count the pupils the earlier steps created.
   */
  describe("bulk pupil import", () => {
    const header = STUDENT_IMPORT_COLUMNS.join(",");
    const fileOf = (...rows: string[]) => [header, ...rows].join("\n");

    /** The two pupils the student-records steps created, plus whatever imports add. */
    async function pupilCount() {
      return inSchool(String(school.id), (tx) => tx.student.count({ where: { schoolId: String(school.id) } }));
    }

    async function upload(payload: Json, request?: Request) {
      return call(importsRoute.POST, request ?? post("/api/school/imports", payload));
    }

    async function callJobRoute(jobId: string, request: Request): Promise<CallResult> {
      const response = await importJobRoute.GET(request, { params: Promise.resolve({ jobId }) });
      const text = await response.text();
      return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
    }

    it("downloads a template that holds a header row and no pupil", async () => {
      const result = await call(importTemplateRoute.GET, get("/api/school/imports/template"));
      expectStatus(result, 200);

      const text = String(result.body.text ?? "");
      expect(text).toContain("Admission Number");
      expect(text).toContain("Guardian 1 Phone");
      // A template that ships with a sample pupil gets uploaded with the sample still in
      // it, and then a school has a child called "Example" on its register.
      expect(text.trim().split(/\r?\n/)).toHaveLength(1);
    });

    it("refuses an anonymous upload", async () => {
      signInAs(null);
      const result = await upload({ action: "run-student-import", fileName: "basic-3.csv", fileText: fileOf(), classId: school.classId, startsOn: dayKey(0) });
      expectStatus(result, 401);
    });

    it("refuses a cross-origin upload", async () => {
      const result = await upload(
        { action: "run-student-import", fileName: "basic-3.csv", fileText: fileOf(), classId: school.classId, startsOn: dayKey(0) },
        post("/api/school/imports", { action: "run-student-import", fileName: "basic-3.csv", fileText: fileOf(), classId: school.classId, startsOn: dayKey(0) }, { origin: "https://evil.example" }),
      );
      expectStatus(result, 403);
      expect(result.body.error).toMatch(/cross-origin/i);
    });

    it("refuses a teacher, who does not own the pupil list", async () => {
      signInAs(teacherContext());
      const result = await upload({ action: "run-student-import", fileName: "basic-3.csv", fileText: fileOf(), classId: school.classId, startsOn: dayKey(0) });
      expectStatus(result, 403);
      expect(result.body.error).toMatch(/administrator or headteacher/i);
    });

    it("refuses a file it cannot read, and keeps the refusal on record", async () => {
      const before = await call(importsRoute.GET, get("/api/school/imports"));
      expectStatus(before, 200);
      const pupilsBefore = await pupilCount();

      const result = await upload({
        action: "run-student-import",
        fileName: "register.csv",
        fileText: "Pupil,Contact\nAma Mensah,0244000111\n",
        classId: school.classId,
        startsOn: dayKey(0),
      });

      expectStatus(result, 400);
      expect(String(result.body.error)).toMatch(/Admission Number/);
      expect(await pupilCount()).toBe(pupilsBefore);

      const after = await call(importsRoute.GET, get("/api/school/imports"));
      expectStatus(after, 200);
      const jobs = after.body.jobs as Json[];
      expect(jobs.length).toBe((before.body.jobs as Json[]).length + 1);
      expect(jobs[0]).toMatchObject({ status: "FAILED", fileName: "register.csv", rowCount: 0, createdCount: 0 });
      expect(String(jobs[0]?.error)).toMatch(/Admission Number/);
    });

    it("previews a file without writing a pupil or a job", async () => {
      const pupilsBefore = await pupilCount();
      const jobsBefore = await call(importsRoute.GET, get("/api/school/imports"));

      const result = await upload({
        action: "preview-student-import",
        fileName: "basic-3-intake.csv",
        fileText: fileOf(
          "IMP-001,Ama Import,Female,04/05/2016,,Yaw Import,Father,0244111000,,Adjoa Import,Mother,0244111001",
          "imp-002,Kofi Import,Male,2016-11-02,,Esi Import,Mother,0244111002",
          "IMP-002,Duplicate Import,,,,,Yaw Import,Father,0244111003",
        ),
        classId: school.classId,
        startsOn: dayKey(-5),
      });

      expectStatus(result, 200);
      expect(result.body.message).toBe("Preview: 3 rows read \u2014 2 would be added, 1 could not be added.");
      expect(result.body.jobId).toBeNull();
      const outcomes = result.body.outcomes as Json[];
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["CREATED", "CREATED", "FAILED"]);
      expect(String(outcomes[2]?.message)).toMatch(/already on line 3/);

      // Nothing was written: the preview rolls its transaction back.
      expect(await pupilCount()).toBe(pupilsBefore);
      const jobsAfter = await call(importsRoute.GET, get("/api/school/imports"));
      expect((jobsAfter.body.jobs as Json[]).length).toBe((jobsBefore.body.jobs as Json[]).length);
    });

    it("imports pupils and their guardians, and records what it did", async () => {
      const pupilsBefore = await pupilCount();
      const text = fileOf(
        "IMP-001,Ama Import,Female,04/05/2016,Basic 3 A,Yaw Import,Father,0244111000,yaw.import@example.com,Adjoa Import,Mother,0244111001",
        "IMP-002,Kofi Import,Male,2016-11-02,,Esi Import,Mother,0244111002",
      );

      const result = await upload({
        action: "run-student-import",
        fileName: "basic-3-intake.csv",
        fileText: text,
        classId: school.classId,
        startsOn: dayKey(-5),
      });

      expectStatus(result, 201);
      expect(result.body.message).toBe("Import finished: 2 rows read \u2014 2 added.");
      expect(String(result.body.jobId).length).toBeGreaterThan(0);
      school.importJobId = result.body.jobId;

      expect(await pupilCount()).toBe(pupilsBefore + 2);

      const rows = await inSchool(String(school.id), async (tx) => {
        const pupils = await tx.student.findMany({
          where: { schoolId: String(school.id), admissionNumber: { in: ["IMP-001", "IMP-002"] } },
          include: {
            enrollments: { where: { schoolId: String(school.id) } },
            guardians: { include: { parentProfile: { include: { membership: { include: { user: true, roles: true } } } } } },
          },
        });
        const job = await tx.importJob.findFirst({ where: { schoolId: String(school.id), status: "COMPLETED" }, include: { rows: true } });
        const audit = await tx.schoolAuditLog.findMany({ where: { schoolId: String(school.id), action: "STUDENT_IMPORT_APPLIED" } });
        return { pupils, job, audit };
      });

      const ama = rows.pupils.find((pupil) => pupil.admissionNumber === "IMP-001");
      const kofi = rows.pupils.find((pupil) => pupil.admissionNumber === "IMP-002");
      expect(ama?.fullName).toBe("Ama Import");
      expect(ama?.gender).toBe("FEMALE");
      // dd/mm/yyyy, the way a Ghanaian register writes it: 4 May, not 5 April.
      expect(ama?.dateOfBirth?.toISOString().slice(0, 10)).toBe("2016-05-04");
      expect(kofi?.dateOfBirth?.toISOString().slice(0, 10)).toBe("2016-11-02");

      // The Class column named the same class the form chose, so both routes to a
      // placement agree; the enrolment is current and inside the active year.
      expect(ama?.enrollments).toHaveLength(1);
      expect(ama?.enrollments[0]?.classId).toBe(school.classId);
      expect(ama?.enrollments[0]?.academicYearId).toBe(school.yearId);
      expect(ama?.enrollments[0]?.isCurrent).toBe(true);
      expect(ama?.enrollments[0]?.startsOn.toISOString().slice(0, 10)).toBe(dayKey(-5));

      // Guardian 1 is the primary contact, exactly as the single-pupil form requires.
      expect(ama?.guardians).toHaveLength(2);
      expect(ama?.guardians.filter((link) => link.isPrimary)).toHaveLength(1);
      expect(ama?.guardians.find((link) => link.isPrimary)?.relationship).toBe("Father");
      expect(kofi?.guardians).toHaveLength(1);
      expect(kofi?.guardians[0]?.isPrimary).toBe(true);

      // Guardians are invited accounts: they exist, they have a parent role, and they
      // cannot sign in until they set a password.
      const invited = (ama?.guardians ?? []).map((link) => link.parentProfile.membership.user);
      expect(invited.map((user) => user.phoneE164).sort()).toEqual(["+233244111000", "+233244111001"]);
      expect(invited.every((user) => user.passwordHash === null)).toBe(true);
      expect(invited.every((user) => user.status === "ACTIVE")).toBe(true);
      expect(ama?.guardians.every((link) => link.parentProfile.membership.roles.some((role) => role.role === "PARENT"))).toBe(true);

      // The job and its rows are the durable record of the upload.
      expect(rows.job?.fileName).toBe("basic-3-intake.csv");
      expect(rows.job?.rowCount).toBe(2);
      expect(rows.job?.createdCount).toBe(2);
      expect(rows.job?.skippedCount).toBe(0);
      expect(rows.job?.failedCount).toBe(0);
      expect(rows.job?.rows).toHaveLength(2);
      expect(rows.job?.rows.every((row) => row.status === "CREATED")).toBe(true);
      expect(String(rows.job?.rows[0]?.message)).toMatch(/Added to Basic 3 A with 2 guardians/);
      expect(rows.audit).toHaveLength(1);
      expect(rows.audit[0]?.entityId).toBe(rows.job?.id);
    });

    it("reads a past import back, row by row", async () => {
      const result = await callJobRoute(String(school.importJobId), get(`/api/school/imports/${String(school.importJobId)}`));
      expectStatus(result, 200);

      const job = result.body.job as Json;
      expect(job).toMatchObject({ status: "COMPLETED", rowCount: 2, createdCount: 2, failedCount: 0 });
      expect(String(job.startedBy).length).toBeGreaterThan(0);
      const rows = job.rows as Json[];
      expect(rows.map((row) => row.status)).toEqual(["CREATED", "CREATED"]);
      expect(rows.map((row) => row.label)).toEqual(["Ama Import", "Kofi Import"]);
    });

    it("skips a row whose admission number is already enrolled", async () => {
      const pupilsBefore = await pupilCount();
      const result = await upload({
        action: "run-student-import",
        fileName: "basic-3-intake-again.csv",
        fileText: fileOf(
          "IMP-001,Ama Import,Female,04/05/2016,,Yaw Import,Father,0244111000",
          "IMP-003,Yaa Import,Female,,,Esi Import,Mother,0244111004",
        ),
        classId: school.classId,
        startsOn: dayKey(-5),
      });

      expectStatus(result, 201);
      expect(result.body.message).toBe("Import finished: 2 rows read \u2014 1 added, 1 skipped.");
      // Re-uploading a register is a normal thing to do; it must not fail on the second
      // pass, and it must not duplicate a pupil.
      expect(await pupilCount()).toBe(pupilsBefore + 1);
      const outcomes = result.body.outcomes as Json[];
      expect(outcomes[0]?.status).toBe("SKIPPED");
      expect(String(outcomes[0]?.message)).toMatch(/already enrolled as Ama Import/);
      expect(outcomes[0]?.studentId).toBeTruthy();
    });

    it("carries on past rows it cannot write", async () => {
      const pupilsBefore = await pupilCount();
      const result = await upload({
        action: "run-student-import",
        fileName: "basic-3-mixed.csv",
        // Row 1 is fine. Row 2 has no name in the file, so it is refused before any
        // write. Row 3 names the class teacher's phone as a guardian: that account has a
        // password and a staff role, so it can never be re-pointed at a pupil. Row 4
        // names a class that does not exist.
        fileText: fileOf(
          "IMP-010,Kwesi Good,Male,,,Kojo Good,Father,0244111010",
          "IMP-011,,,,,Kojo Good,Father,0244111011",
          "IMP-012,Afua Conflict,Female,,,Kwame Mensah,Class Teacher,0244000222",
          "IMP-013,Ako Wrongclass,Male,,Basic 9 Z,Kojo Good,Father,0244111013",
        ),
        classId: school.classId,
        startsOn: dayKey(-5),
      });

      expectStatus(result, 201);
      expect(result.body).toMatchObject({ rowCount: 4, created: 1, skipped: 0, failed: 3 });
      expect(await pupilCount()).toBe(pupilsBefore + 1);

      const outcomes = result.body.outcomes as Json[];
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["CREATED", "FAILED", "FAILED", "FAILED"]);
      expect(String(outcomes[1]?.message)).toMatch(/Full name is missing/);
      expect(String(outcomes[2]?.message)).toMatch(/guardian on this row could not be linked/i);
      expect(String(outcomes[3]?.message)).toMatch(/No active class called "Basic 9 Z"/);

      // A partial import still finished: the job says how much of it landed.
      const job = await inSchool(String(school.id), (tx) =>
        tx.importJob.findFirst({ where: { schoolId: String(school.id), fileName: "basic-3-mixed.csv" }, include: { rows: true } }),
      );
      expect(job?.status).toBe("COMPLETED");
      expect(job?.createdCount).toBe(1);
      expect(job?.failedCount).toBe(3);
      expect(job?.rows).toHaveLength(4);
      expect(job?.rows.every((row) => row.message !== null)).toBe(true);

      // The refused rows wrote nothing at all: no half-created pupil, no orphan account.
      const leftovers = await inSchool(String(school.id), async (tx) => ({
        pupils: await tx.student.count({ where: { schoolId: String(school.id), admissionNumber: { in: ["IMP-011", "IMP-012", "IMP-013"] } } }),
        accounts: await tx.user.count({ where: { phoneE164: { in: ["+233244111011", "+233244111013"] } } }),
        teacher: await tx.user.findUnique({ where: { email: "kwame.teacher@example.com" }, select: { fullName: true, passwordHash: true } }),
      }));
      expect(leftovers.pupils).toBe(0);
      expect(leftovers.accounts).toBe(0);
      expect(leftovers.teacher?.fullName).toBe("Kwame Mensah");
      expect(String(leftovers.teacher?.passwordHash).startsWith("$2")).toBe(true);
    });

    it("refuses an enrolment date outside the active academic year", async () => {
      const pupilsBefore = await pupilCount();
      const result = await upload({
        action: "run-student-import",
        fileName: "basic-3-late.csv",
        fileText: fileOf("IMP-020,Ama Late,Female"),
        classId: school.classId,
        // The year created in setup runs from 90 days ago to 180 days from now.
        startsOn: dayKey(400),
      });

      expectStatus(result, 400);
      expect(String(result.body.error)).toMatch(/enrolment date must fall inside/i);
      expect(await pupilCount()).toBe(pupilsBefore);
    });

    it("refuses a class from another school", async () => {
      const result = await upload({
        action: "run-student-import",
        fileName: "basic-3-elsewhere.csv",
        fileText: fileOf("IMP-021,Ama Elsewhere,Female"),
        classId: randomUUID(),
        startsOn: dayKey(-5),
      });
      expectStatus(result, 404);
      expect(String(result.body.error)).toMatch(/active class/i);
    });

    it("shows one school none of another school's imports", async () => {
      signInAs(otherAdminContext());

      const history = await call(importsRoute.GET, get("/api/school/imports"));
      expectStatus(history, 200);
      expect(history.body.jobs as Json[]).toHaveLength(0);

      const detail = await callJobRoute(String(school.importJobId), get(`/api/school/imports/${String(school.importJobId)}`));
      expectStatus(detail, 404);
    });
  });

  describe("bulk marks import", () => {
    const marksHeader = MARKS_IMPORT_COLUMNS.join(",");
    const marksFileOf = (...rows: string[]) => [marksHeader, ...rows].join("\n");

    async function uploadMarks(payload: Json, request?: Request) {
      return call(importsRoute.POST, request ?? post("/api/school/imports", payload));
    }

    /** The job route reads its id from the route context, not from the URL. */
    async function callMarksJobRoute(jobId: string): Promise<CallResult> {
      const response = await importJobRoute.GET(get(`/api/school/imports/${jobId}`), { params: Promise.resolve({ jobId }) });
      const text = await response.text();
      return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
    }

    /** The mark one pupil holds for the assessment under test, or null when there is none. */
    async function markOf(admissionNumber: string, assessmentId?: unknown) {
      return inSchool(String(school.id), async (tx) => {
        const student = await tx.student.findFirst({
          where: { schoolId: String(school.id), admissionNumber },
          select: { id: true },
        });
        if (!student) return null;
        const score = await tx.assessmentScore.findFirst({
          where: {
            schoolId: String(school.id),
            studentId: student.id,
            assessmentId: String(assessmentId ?? school.marksAssessmentId),
          },
        });
        return score ? Number(score.score) : null;
      });
    }

    /**
     * Who sat this assessment, counted the way the application counts it. Asserting
     * against this rather than a hardcoded four keeps the test honest if an earlier step
     * ever enrols another pupil, and still proves the import agreed with the roster.
     */
    async function rosterOn(date: string, classId?: unknown) {
      const on = new Date(`${date}T00:00:00.000Z`);
      return inSchool(String(school.id), (tx) =>
        tx.studentEnrollment.findMany({
          where: {
            schoolId: String(school.id),
            classId: String(classId ?? school.classId),
            status: "ACTIVE",
            isCurrent: true,
            startsOn: { lte: on },
            OR: [{ endsOn: null }, { endsOn: { gte: on } }],
            student: { status: "ACTIVE" },
          },
          select: { student: { select: { admissionNumber: true } } },
        }),
      );
    }

    it("creates the assessment a marks file will fill", async () => {
      const result = await call(resultsRoute.POST, post("/api/school/results", {
        action: "create-assessment",
        classId: school.classId,
        subjectId: school.subjectId,
        title: "Class Test 2",
        assessmentDate: dayKey(-1),
        maxScore: "40.00",
        weight: "1",
      }));
      expectStatus(result, 200);

      const assessment = await inSchool(String(school.id), (tx) =>
        tx.assessment.findFirst({ where: { schoolId: String(school.id), title: "Class Test 2" } }),
      );
      school.marksAssessmentId = assessment?.id;
      school.marksAssessmentDate = dayKey(-1);
      expect(assessment?.id).toBeTruthy();
      expect(Number(assessment?.maxScore)).toBe(40);
    });

    it("downloads a marks template, and still downloads the pupil one by default", async () => {
      const marks = await call(importTemplateRoute.GET, get("/api/school/imports/template?kind=marks"));
      expectStatus(marks, 200);
      const marksText = String(marks.body.text ?? "");
      expect(marksText).toContain("Admission Number");
      expect(marksText).toContain("Score");
      // No sample pupil: a template that ships with one gets uploaded with it still in.
      expect(marksText.trim().split(/\r?\n/)).toHaveLength(1);
      expect(marksText).not.toContain("Guardian");

      const pupils = await call(importTemplateRoute.GET, get("/api/school/imports/template"));
      expectStatus(pupils, 200);
      expect(String(pupils.body.text ?? "")).toContain("Guardian 1 Phone");
    });

    it("refuses an anonymous marks upload", async () => {
      signInAs(null);
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "marks.csv",
        fileText: marksFileOf("ADM-2026-001,Akosua Darko,30"),
        assessmentId: school.marksAssessmentId,
      });
      expectStatus(result, 401);
    });

    it("refuses another school's administrator, whose assessment this is not", async () => {
      signInAs(otherAdminContext());
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "marks.csv",
        fileText: marksFileOf("ADM-2026-001,Akosua Darko,30"),
        assessmentId: school.marksAssessmentId,
      });
      expectStatus(result, 404);
      expect(String(result.body.error)).toMatch(/does not exist in this school/i);
    });

    it("previews a marks file without writing a mark or a job", async () => {
      const jobsBefore = await call(importsRoute.GET, get("/api/school/imports?kind=marks"));
      expectStatus(jobsBefore, 200);
      const roster = await rosterOn(String(school.marksAssessmentDate));

      const result = await uploadMarks({
        action: "preview-marks-import",
        fileName: "class-test-2.csv",
        fileText: marksFileOf(
          "ADM-2026-001,Akosua Darko,34.5",
          "adm-2026-002,Kofi Darko,",
          "IMP-001,Ama Import,41",
          "IMP-002,Kofi Import,30",
        ),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 200);
      expect(result.body.jobId).toBeNull();
      const outcomes = result.body.outcomes as Json[];
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["CREATED", "SKIPPED", "FAILED", "CREATED"]);
      // Line numbers are the spreadsheet's, so a refusal can be found in the file.
      expect(outcomes.map((outcome) => outcome.rowNumber)).toEqual([2, 3, 4, 5]);
      expect(String(outcomes[2]?.message)).toMatch(/above the maximum of 40.00/);
      expect(String(outcomes[1]?.message)).toMatch(/No mark on this row/);
      // The file names four pupils. However many sat the assessment, the ones it does not
      // name are counted, because that count is what a teacher has to act on.
      const unlisted = roster.length - 4;
      expect(result.body.unlisted).toBe(unlisted);
      expect(result.body.message).toBe(
        `Preview: 4 rows read — 2 would be saved, 1 left as they were, 1 could not be saved.${
          unlisted > 0 ? ` ${unlisted} pupil${unlisted === 1 ? "" : "s"} in this assessment had no row in the file.` : ""
        }`,
      );

      // Nothing was written: the preview is the real run, rolled back.
      expect(await markOf("ADM-2026-001")).toBe(null);
      const jobsAfter = await call(importsRoute.GET, get("/api/school/imports?kind=marks"));
      expect((jobsAfter.body.jobs as Json[]).length).toBe((jobsBefore.body.jobs as Json[]).length);
    });

    it("saves marks, refuses one above the maximum, and leaves a blank cell alone", async () => {
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2.csv",
        fileText: marksFileOf(
          "ADM-2026-001,Akosua Darko,34.5",
          "adm-2026-002,Kofi Darko,",
          "IMP-001,Ama Import,41",
          "IMP-002,Kofi Import,30",
        ),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 201);
      school.marksJobId = result.body.jobId;
      expect(result.body.created).toBe(2);
      expect(result.body.skipped).toBe(1);
      expect(result.body.failed).toBe(1);
      expect(result.body.assessment).toMatchObject({ title: "Class Test 2", maxScore: "40.00", classLabel: "Basic 3 A", subjectName: "Mathematics" });

      const roster = await rosterOn(String(school.marksAssessmentDate));
      expect(result.body.assessment).toMatchObject({ rosterCount: roster.length });
      const admitted = roster.map((row) => row.student.admissionNumber);
      // Earlier steps in this suite enrol pupils of their own, so the four this file names
      // are asserted to be in the roster rather than to be the whole of it.
      for (const named of ["ADM-2026-001", "ADM-2026-002", "IMP-001", "IMP-002"]) {
        expect(admitted, `the roster holds ${admitted.join(", ")}`).toContain(named);
      }

      // Two of the four rows saved a mark; the pupils the file did not name are counted.
      expect(result.body.unlisted).toBe(roster.length - 4);
      expect(result.body.stillBlank).toBe(roster.length - 2);

      expect(await markOf("ADM-2026-001")).toBe(34.5);
      expect(await markOf("IMP-002")).toBe(30);
      // Refused and blank rows wrote nothing at all.
      expect(await markOf("IMP-001")).toBe(null);
      expect(await markOf("ADM-2026-002")).toBe(null);
    });

    it("leaves a mark already recorded alone and says what it changed", async () => {
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2-corrections.csv",
        fileText: marksFileOf(
          // The same mark as the file wrote, in a different spelling: 34.5 is 34.50.
          "ADM-2026-001,Akosua Darko,34.50",
          "IMP-002,Kofi Import,31",
        ),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 201);
      const outcomes = result.body.outcomes as Json[];
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["SKIPPED", "CREATED"]);
      expect(String(outcomes[0]?.message)).toMatch(/already recorded as 34.50/);
      expect(String(outcomes[1]?.message)).toMatch(/Changed from 30.00 to 31.00 out of 40.00/);
      const roster = await rosterOn(String(school.marksAssessmentDate));
      expect(result.body.unlisted).toBe(roster.length - 2);
      expect(await markOf("IMP-002")).toBe(31);
      expect(await markOf("ADM-2026-001")).toBe(34.5);
    });

    it("refuses a row whose name is not the pupil that admission number belongs to", async () => {
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2-wrong-name.csv",
        fileText: marksFileOf("ADM-2026-001,Somebody Else,20"),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 201);
      const outcomes = result.body.outcomes as Json[];
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["FAILED"]);
      expect(String(outcomes[0]?.message)).toMatch(/is not ADM-2026-001 on the register \(Akosua Darko\)/);
      // The mark that was already there is untouched, and the refused row points at nobody.
      expect(await markOf("ADM-2026-001")).toBe(34.5);
      expect(outcomes[0]?.studentId).toBe(null);
    });

    it("refuses a row for a pupil who was not in the class on the assessment date", async () => {
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2-stranger.csv",
        fileText: marksFileOf("ADM-9999,Nobody Here,20"),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 201);
      const outcomes = result.body.outcomes as Json[];
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["FAILED"]);
      expect(String(outcomes[0]?.message)).toMatch(/was not in Basic 3 A on/);
      const roster = await rosterOn(String(school.marksAssessmentDate));
      expect(result.body.unlisted).toBe(roster.length);
    });

    it("lets the assigned teacher import marks for their own class", async () => {
      signInAs(teacherContext());
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2-teacher.csv",
        fileText: marksFileOf("ADM-2026-002,Kofi Darko,28"),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 201);
      expect(result.body.created).toBe(1);
      expect(await markOf("ADM-2026-002")).toBe(28);
    });

    it("refuses a teacher marks for a subject another teacher owns", async () => {
      const subject = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-subject",
        name: "Science",
        code: "SCI",
      }));
      expectStatus(subject, 200);
      const science = await inSchool(String(school.id), (tx) =>
        tx.subject.findFirst({ where: { schoolId: String(school.id), name: "Science" } }),
      );
      expect(science?.id).toBeTruthy();

      // Somebody has to own Science before an assessment can exist for it, and the point
      // of this test is that the gate is per teacher rather than per school: a second
      // teacher owns it, so the first one may not pour marks into it.
      const second = await call(setupRoute.POST, post("/api/school/setup", {
        action: "create-teacher",
        fullName: "Ama Second",
        email: "ama.second@example.com",
        phone: "0244000999",
        staffNumber: "STF-02",
        jobTitle: "Science Teacher",
        initialPassword: TEACHER_PASSWORD,
      }));
      expectStatus(second, 200);
      const secondProfile = await inSchool(String(school.id), (tx) =>
        tx.teacherProfile.findFirst({ where: { schoolId: String(school.id), staffNumber: "STF-02" } }),
      );
      expect(secondProfile?.id).toBeTruthy();
      const assigned = await call(setupRoute.POST, post("/api/school/setup", {
        action: "assign-teacher",
        classId: school.classId,
        subjectId: science?.id,
        teacherProfileId: secondProfile?.id,
        academicYearId: school.yearId,
      }));
      expectStatus(assigned, 200);

      const created = await call(resultsRoute.POST, post("/api/school/results", {
        action: "create-assessment",
        classId: school.classId,
        subjectId: science?.id,
        title: "Science Test 1",
        assessmentDate: dayKey(-1),
        maxScore: "50.00",
      }));
      expectStatus(created, 200);
      const scienceAssessment = await inSchool(String(school.id), (tx) =>
        tx.assessment.findFirst({ where: { schoolId: String(school.id), title: "Science Test 1" } }),
      );

      signInAs(teacherContext());
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "science.csv",
        fileText: marksFileOf("ADM-2026-001,Akosua Darko,30"),
        assessmentId: scienceAssessment?.id,
      });

      expectStatus(result, 403);
      expect(String(result.body.error)).toMatch(/not assigned to Science/i);
      expect(await markOf("ADM-2026-001", scienceAssessment?.id)).toBe(null);
    });

    it("keeps a pupil file off a teacher's history, and its rows out of reach", async () => {
      signInAs(teacherContext());

      const history = await call(importsRoute.GET, get("/api/school/imports"));
      expectStatus(history, 200);
      const jobs = history.body.jobs as Json[];
      // The teacher's own marks files are there; the pupil register is not.
      expect(jobs.length).toBeGreaterThan(0);
      expect(jobs.every((job) => job.kind === "MARKS")).toBe(true);
      expect(jobs.every((job) => typeof job.assessmentLabel === "string")).toBe(true);

      const asked = await call(importsRoute.GET, get("/api/school/imports?kind=students"));
      expectStatus(asked, 200);
      expect(asked.body.jobs as Json[]).toHaveLength(0);

      // The same answer as a job that does not exist, so the route confirms nothing.
      const pupilJob = await callMarksJobRoute(String(school.importJobId));
      expectStatus(pupilJob, 404);
    });

    it("records which assessment a marks file went into, and reads it back row by row", async () => {
      const history = await call(importsRoute.GET, get("/api/school/imports?kind=marks"));
      expectStatus(history, 200);
      const jobs = history.body.jobs as Json[];
      // Newest first, and a file refused before it reached a single pupil is still listed:
      // the headteacher has to be able to see that it was turned away and why.
      expect(jobs[0]).toMatchObject({
        kind: "MARKS",
        status: "FAILED",
        fileName: "science.csv",
        assessmentLabel: "Science Test 1 — Basic 3 A Science",
      });

      const saved = jobs.find((job) => job.fileName === "class-test-2-teacher.csv");
      expect(saved, JSON.stringify(jobs.map((job) => job.fileName))).toMatchObject({
        kind: "MARKS",
        status: "COMPLETED",
        assessmentLabel: "Class Test 2 — Basic 3 A Mathematics",
      });

      const detail = await callMarksJobRoute(String(school.marksJobId));
      expectStatus(detail, 200);
      const job = detail.body.job as Json;
      expect(job).toMatchObject({
        kind: "MARKS",
        rowCount: 4,
        createdCount: 2,
        skippedCount: 1,
        failedCount: 1,
        assessmentLabel: "Class Test 2 — Basic 3 A Mathematics",
      });
      const rows = job.rows as Json[];
      expect(rows.map((row) => row.rowNumber)).toEqual([2, 3, 4, 5]);
      expect(rows.map((row) => row.status)).toEqual(["CREATED", "SKIPPED", "FAILED", "CREATED"]);
      // A row that was saved names the pupil it was saved for; a row that was refused does not.
      expect(rows[0]?.label).toBe("Akosua Darko");
      expect(rows[2]?.label).toBe(null);
    });

    it("refuses a file with no Score column, and records the refusal against the assessment", async () => {
      const before = await call(importsRoute.GET, get("/api/school/imports?kind=marks"));
      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "grades-not-marks.csv",
        fileText: "Admission Number,Student Name,Grade\nADM-2026-001,Akosua Darko,A1\n",
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 400);
      expect(String(result.body.error)).toMatch(/no Score column/);
      expect(await markOf("ADM-2026-001")).toBe(34.5);

      const after = await call(importsRoute.GET, get("/api/school/imports?kind=marks"));
      expectStatus(after, 200);
      const jobs = after.body.jobs as Json[];
      expect(jobs.length).toBe((before.body.jobs as Json[]).length + 1);
      // A refused marks file still says which assessment it was aimed at, which is the
      // only reason the column exists.
      expect(jobs[0]).toMatchObject({
        kind: "MARKS",
        status: "FAILED",
        fileName: "grades-not-marks.csv",
        rowCount: 0,
        assessmentLabel: "Class Test 2 — Basic 3 A Mathematics",
      });
      expect(String(jobs[0]?.error)).toMatch(/no Score column/);
    });

    it("freezes the term results, and a marks file obeys the freeze", async () => {
      const finalized = await call(resultsRoute.POST, post("/api/school/results", {
        action: "finalize-results",
        classId: school.classId,
        subjectId: school.subjectId,
      }));
      expectStatus(finalized, 200);

      const roster = await rosterOn(String(school.marksAssessmentDate));
      const snapshot = await inSchool(String(school.id), async (tx) => ({
        finalization: await tx.termResultFinalization.findFirst({
          where: { schoolId: String(school.id), classId: String(school.classId), subjectId: String(school.subjectId) },
        }),
        entries: await tx.termResultFinalizationEntry.findMany({
          where: { schoolId: String(school.id) },
          orderBy: { admissionNumber: "asc" },
        }),
      }));
      expect(snapshot.finalization?.status).toBe("FINALIZED");
      expect(snapshot.finalization?.termId).toBe(school.termId);
      // One frozen row per pupil who sat any assessment in this course. This insert used
      // to name `createdAt` in its column list while its value tuple stopped at `status`,
      // and PostgreSQL refused the statement (42601) — so finalizing results had never
      // worked, and nothing in the suite called it until a marks import needed it locked.
      expect(snapshot.entries.length).toBeGreaterThanOrEqual(roster.length);
      expect(snapshot.entries.every((entry) => entry.finalizationId === snapshot.finalization?.id)).toBe(true);
      expect(snapshot.entries.every((entry) => entry.createdAt instanceof Date)).toBe(true);
      const akosua = snapshot.entries.find((entry) => entry.admissionNumber === "ADM-2026-001");
      // Class Test 1 and Class Test 2, both marked: a complete frozen result.
      expect(akosua?.assessmentCount).toBe(2);
      expect(akosua?.completedCount).toBe(2);
      expect(akosua?.missingCount).toBe(0);
      expect(akosua?.status).toBe("COMPLETE");

      const refused = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2-too-late.csv",
        fileText: marksFileOf("ADM-2026-001,Akosua Darko,35"),
        assessmentId: school.marksAssessmentId,
      });
      expectStatus(refused, 409);
      expect(String(refused.body.error)).toMatch(/finalized/i);
      expect(String(refused.body.error)).toMatch(/reopen/i);
      expect(await markOf("ADM-2026-001")).toBe(34.5);

      // The single-entry door is held by the same lock, which is the only reason a
      // spreadsheet cannot be used to get round a frozen result.
      const typed = await call(resultsRoute.POST, post("/api/school/results", {
        action: "save-scores",
        assessmentId: school.marksAssessmentId,
        scores: [{ studentId: school.studentId, score: "36.00" }],
      }));
      expectStatus(typed, 409);
    });

    it("reopens the results so a marks file can correct them", async () => {
      const reopened = await call(resultsRoute.POST, post("/api/school/results", {
        action: "reopen-results",
        classId: school.classId,
        subjectId: school.subjectId,
      }));
      expectStatus(reopened, 200);

      const result = await uploadMarks({
        action: "run-marks-import",
        fileName: "class-test-2-after-reopen.csv",
        fileText: marksFileOf("ADM-2026-001,Akosua Darko,36"),
        assessmentId: school.marksAssessmentId,
      });

      expectStatus(result, 201);
      expect(String((result.body.outcomes as Json[])[0]?.message)).toMatch(/Changed from 34.50 to 36.00/);
      expect(await markOf("ADM-2026-001")).toBe(36);
    });
  });

  describe("staff and classes", () => {
    /**
     * Ids this block acts on, read from the database rather than remembered: the marks
     * block hired a second teacher to own Science and kept her id to itself, and a
     * fixture captured in one block and reused in another goes stale the moment somebody
     * reorders the suite.
     */
    async function staffIds() {
      return inSchool(String(school.id), async (tx) => {
        const ama = await tx.teacherProfile.findFirst({
          where: { schoolId: String(school.id), staffNumber: "STF-02" },
          select: { id: true, membershipId: true },
        });
        const science = await tx.subject.findFirst({ where: { schoolId: String(school.id), name: "Science" }, select: { id: true } });
        // Looked up by subject, not by who holds it: this block moves it between teachers
        // and then removes it, and a filter on the owner would find nothing half-way
        // through and report that as a missing fixture.
        const assignment = science
          ? await tx.classSubjectAssignment.findFirst({ where: { schoolId: String(school.id), subjectId: science.id }, select: { id: true } })
          : null;
        const memberships = await tx.schoolMembership.findMany({
          where: { schoolId: String(school.id) },
          select: { id: true, roles: { select: { role: true } } },
        });
        const guardian = memberships.find((member) => member.roles.length > 0 && member.roles.every((role) => role.role === "PARENT"));
        return {
          amaProfileId: ama?.id ?? null,
          amaMembershipId: ama?.membershipId ?? null,
          amaUserId: ama ? (await tx.schoolMembership.findUniqueOrThrow({ where: { id: ama.membershipId }, select: { userId: true } })).userId : null,
          scienceSubjectId: science?.id ?? null,
          scienceAssignmentId: assignment?.id ?? null,
          guardianMembershipId: guardian?.id ?? null,
        };
      });
    }

    async function membershipOf(membershipId: unknown) {
      return inSchool(String(school.id), (tx) =>
        tx.schoolMembership.findFirst({
          where: { schoolId: String(school.id), id: String(membershipId) },
          include: {
            roles: { select: { role: true } },
            user: { select: { id: true, fullName: true, passwordHash: true, mustChangePassword: true, status: true } },
          },
        }),
      );
    }

    /**
     * Runs `body` with a second leadership account in the school, then takes the grant
     * away again.
     *
     * No API promotes anybody to headteacher — that is the platform operator's job — so
     * the grant is written directly. The guards being tested exist to protect a state the
     * workspace can reach, and this is how a test reaches it.
     */
    async function withSecondLeader(body: (second: { profileId: string; membershipId: string; userId: string }) => Promise<void>) {
      const ids = await staffIds();
      expect(ids.amaMembershipId, "the marks block hires a second teacher to own Science").toBeTruthy();
      const second = { profileId: String(ids.amaProfileId), membershipId: String(ids.amaMembershipId), userId: String(ids.amaUserId) };
      const granted = await inSchool(String(school.id), (tx) =>
        tx.schoolMembershipRole.create({
          data: { schoolId: String(school.id), membershipId: second.membershipId, role: "HEADTEACHER" },
        }),
      );
      try {
        await body(second);
      } finally {
        await inSchool(String(school.id), (tx) =>
          tx.schoolMembershipRole.deleteMany({ where: { schoolId: String(school.id), id: granted.id } }),
        );
        signInAs(adminContext());
      }
    }

    it("lists the staff a school employs, and withholds contact details from a teacher", async () => {
      const asLeader = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(asLeader, 200);
      expect(asLeader.body.canManage).toBe(true);
      expect(asLeader.body.showsContactDetails).toBe(true);

      const names = (asLeader.body.staff as Json[]).map((member) => String(member.fullName)).sort();
      expect(names).toContain("Ama Boateng");
      expect(names).toContain("Kwame Mensah");
      expect(names).toContain("Ama Second");
      expect((asLeader.body.counts as Json).staff).toBeGreaterThanOrEqual(3);

      // The person who registered the school is a member of staff too, and is marked as
      // the caller so the screen can refuse to offer them a pause button for themselves.
      const self = (asLeader.body.staff as Json[]).find((member) => member.isSelf === true);
      expect(String(self?.fullName)).toBe("Ama Boateng");
      expect(self?.canPause).toBe(false);
      expect(self?.canResetPassword).toBe(false);
      expect(String(self?.blockedReason)).toMatch(/your own account/i);

      const kwame = (asLeader.body.staff as Json[]).find((member) => member.fullName === "Kwame Mensah");
      expect(kwame?.email).toBe("kwame.teacher@example.com");
      expect(kwame?.phone).toBe("+233244000222");
      expect(kwame?.canSignIn).toBe(true);
      expect(kwame?.canPause).toBe(true);
      expect((kwame?.courses as Json[]).length).toBeGreaterThan(0);
      expect((kwame?.courses as Json[])[0]).toMatchObject({ className: "Basic 3 A", subjectName: "Mathematics" });

      signInAs(teacherContext());
      const asTeacher = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(asTeacher, 200);
      expect(asTeacher.body.canManage).toBe(false);
      // Omitted by the API rather than hidden by the component: a teacher's browser never
      // holds a colleague's email address or phone number to read back out of it.
      expect((asTeacher.body.staff as Json[]).every((member) => member.email === null && member.phone === null)).toBe(true);
      expect((asTeacher.body.staff as Json[]).every((member) => member.canPause === false && member.canResetPassword === false)).toBe(true);
      // Who teaches what is not a secret, so the directory itself is still whole.
      expect((asTeacher.body.staff as Json[]).map((member) => String(member.fullName))).toContain("Ama Second");
    });

    it("refuses to change your own account from the directory", async () => {
      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: school.membershipId,
        status: "SUSPENDED",
        reason: "Stepping down at the end of term.",
      }));

      expectStatus(result, 400);
      expect(String(result.body.error)).toMatch(/your own account/i);
      expect((await membershipOf(school.membershipId))?.status).toBe("ACTIVE");
    });

    it("refuses to pause a parent or guardian from the staff directory", async () => {
      const ids = await staffIds();
      expect(ids.guardianMembershipId, "the pupil records invited guardians as members").toBeTruthy();

      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: ids.guardianMembershipId,
        status: "SUSPENDED",
        reason: "No longer wanted on the directory.",
      }));

      expectStatus(result, 400);
      expect(String(result.body.error)).toMatch(/parent or guardian/i);
      expect((await membershipOf(ids.guardianMembershipId))?.status).not.toBe("SUSPENDED");

      // And they are not listed as staff either, which is the same decision made twice:
      // a guardian is reached from the pupil's record, never from here.
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(directory, 200);
      expect((directory.body.staff as Json[]).map((member) => member.membershipId)).not.toContain(ids.guardianMembershipId);
    });

    it("pauses a teacher who left, keeps what they wrote, and names the courses now uncovered", async () => {
      const before = await membershipOf(school.teacherMembershipId);
      expect(before?.statusChangedAt ?? null).toBe(null);
      const writtenByThem = await inSchool(String(school.id), (tx) =>
        tx.schoolAuditLog.count({ where: { schoolId: String(school.id), actorUserId: String(school.teacherUserId) } }),
      );
      expect(writtenByThem, "the teacher saved a register earlier in this suite").toBeGreaterThan(0);

      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: school.teacherMembershipId,
        status: "SUSPENDED",
        reason: "Left the school at the end of the Michaelmas term.",
      }));
      expectStatus(result, 200);
      expect(String(result.body.message)).toMatch(/can no longer sign in/i);
      expect(String(result.body.message)).toMatch(/records and history are kept/i);

      const after = await membershipOf(school.teacherMembershipId);
      expect(after?.status).toBe("SUSPENDED");
      expect(after?.statusReason).toBe("Left the school at the end of the Michaelmas term.");
      expect(after?.statusChangedAt).toBeInstanceOf(Date);

      // Everything they wrote is kept, and still names them.
      expect(await inSchool(String(school.id), (tx) =>
        tx.schoolAuditLog.count({ where: { schoolId: String(school.id), actorUserId: String(school.teacherUserId) } }),
      )).toBe(writtenByThem);

      // And the screen says what the pause cost: their courses still look covered and are
      // not, which is the gap a headteacher has to see before the end of term.
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(directory, 200);
      expect((directory.body.orphanedCourses as Json[]).map((course) => String(course.teacherName))).toContain("Kwame Mensah");
      expect((directory.body.counts as Json).orphanedCourses).toBeGreaterThanOrEqual(1);
      const paused = (directory.body.staff as Json[]).find((member) => member.fullName === "Kwame Mensah");
      expect(paused?.canSignIn).toBe(false);
      expect(String(paused?.statusChangedOn)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(String(paused?.statusReason)).toMatch(/Michaelmas/);
      expect((directory.body.counts as Json).paused).toBeGreaterThanOrEqual(1);
    });

    it("refuses to pause an account that is already paused", async () => {
      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: school.teacherMembershipId,
        status: "SUSPENDED",
        reason: "Left the school, said twice.",
      }));

      expectStatus(result, 409);
      expect(String(result.body.error)).toMatch(/already paused/i);
    });

    it("refuses to pause an account without a reason long enough to read back", async () => {
      const ids = await staffIds();
      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: ids.amaMembershipId,
        status: "SUSPENDED",
        reason: "no",
      }));

      expectStatus(result, 400);
      expect(String(result.body.error)).toMatch(/at least 3 characters/i);
      expect((await membershipOf(ids.amaMembershipId))?.status).toBe("ACTIVE");
      expect((await membershipOf(ids.amaMembershipId))?.statusReason ?? null).toBe(null);
    });

    it("brings a paused teacher back and keeps the reason on record", async () => {
      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: school.teacherMembershipId,
        status: "ACTIVE",
      }));
      expectStatus(result, 200);
      expect(String(result.body.message)).toMatch(/can sign in to this school again/i);

      const after = await membershipOf(school.teacherMembershipId);
      expect(after?.status).toBe("ACTIVE");
      // Reactivating is not an erasure. The record still says the account was paused,
      // when, and why, which is the answer to "why was Mrs Mensah off the system".
      expect(after?.statusReason).toBe("Left the school at the end of the Michaelmas term.");
      expect(after?.statusChangedAt).toBeInstanceOf(Date);

      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expect((directory.body.orphanedCourses as Json[]).map((course) => String(course.teacherName))).not.toContain("Kwame Mensah");
      const back = (directory.body.staff as Json[]).find((member) => member.fullName === "Kwame Mensah");
      expect(back?.canSignIn).toBe(true);
    });

    it("resets a teacher's password, forces a change, and revokes a recovery link already issued", async () => {
      const before = await membershipOf(school.teacherMembershipId);
      expect(before?.user.passwordHash).toBeTruthy();
      // A link this teacher asked for an hour ago and has not used. Written directly
      // because the recovery route needs a delivery seam this suite does not exercise,
      // and the point here is what a reset does to a link that is already out there.
      const token = await inSchool(String(school.id), (tx) =>
        tx.passwordResetToken.create({
          data: {
            userId: String(school.teacherUserId),
            tokenHash: `${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`,
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        }),
      );

      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "reset-staff-password",
        membershipId: school.teacherMembershipId,
        initialPassword: "Temporary-Pass-100",
      }));
      expectStatus(result, 200);
      expect(String(result.body.message)).toMatch(/must change this password at first sign-in/i);
      expect(String(result.body.message)).toMatch(/SchoolDesk does not send it/i);
      // The password is never echoed back, and neither is its hash: this response is read
      // by a browser and may be logged by a proxy on the way.
      expect(JSON.stringify(result.body)).not.toContain("Temporary-Pass-100");

      const after = await membershipOf(school.teacherMembershipId);
      expect(after?.user.mustChangePassword).toBe(true);
      expect(after?.user.passwordHash).not.toBe(before?.user.passwordHash);
      // The account is still usable: waiting to change a password is not being paused.
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      const kwame = (directory.body.staff as Json[]).find((member) => member.fullName === "Kwame Mensah");
      expect(kwame?.mustChangePassword).toBe(true);
      expect(kwame?.canSignIn).toBe(true);
      expect((directory.body.counts as Json).awaitingFirstSignIn).toBeGreaterThanOrEqual(1);

      const revoked = await inSchool(String(school.id), (tx) => tx.passwordResetToken.findUnique({ where: { id: token.id } }));
      expect(revoked?.revokedAt).toBeInstanceOf(Date);
      expect(revoked?.consumedAt).toBe(null);
    });

    it("refuses to let one administrator reset another's password", async () => {
      await withSecondLeader(async (second) => {
        const before = await membershipOf(second.membershipId);
        expect(before?.user.passwordHash).toBeTruthy();

        const result = await call(staffRoute.POST, post("/api/school/staff", {
          action: "reset-staff-password",
          membershipId: second.membershipId,
          initialPassword: "Taken-Over-2026",
        }));

        expectStatus(result, 403);
        expect(String(result.body.error)).toMatch(/platform operator/i);
        expect(String(result.body.error)).toMatch(/not by a colleague/i);
        const untouched = await membershipOf(second.membershipId);
        // A created teacher already has to change its initial password, so the hash is the
        // only thing that can show the refusal changed nothing.
        expect(untouched?.user.passwordHash).toBe(before?.user.passwordHash);

        // The directory said so before the click, which is why the button was not there:
        // pausing a colleague who leads is allowed, taking over their account is not.
        const directory = await call(staffRoute.GET, get("/api/school/staff"));
        const ama = (directory.body.staff as Json[]).find((member) => member.fullName === "Ama Second");
        expect(ama?.canPause).toBe(true);
        expect(ama?.canResetPassword).toBe(false);
        expect(String(ama?.blockedReason)).toMatch(/platform operator/i);
      });
    });

    it("corrects a staff number, and refuses one another teacher already uses", async () => {
      const corrected = await call(staffRoute.POST, post("/api/school/staff", {
        action: "update-staff-profile",
        teacherProfileId: school.teacherProfileId,
        staffNumber: "STF-01A",
        jobTitle: "Class Teacher, Basic 3",
      }));
      expectStatus(corrected, 200);
      expect(String(corrected.body.message)).toMatch(/Kwame Mensah's details were updated/);
      expect(String(corrected.body.message)).toMatch(/STF-01 → STF-01A/);

      const profile = await inSchool(String(school.id), (tx) =>
        tx.teacherProfile.findFirst({ where: { schoolId: String(school.id), id: String(school.teacherProfileId) } }),
      );
      expect(profile?.staffNumber).toBe("STF-01A");
      expect(profile?.jobTitle).toBe("Class Teacher, Basic 3");

      const ids = await staffIds();
      const taken = await call(staffRoute.POST, post("/api/school/staff", {
        action: "update-staff-profile",
        teacherProfileId: school.teacherProfileId,
        staffNumber: "STF-02",
      }));
      expectStatus(taken, 409);
      expect(String(taken.body.error)).toMatch(/already uses that staff number/i);
      expect(JSON.stringify(taken.body)).not.toMatch(/route\.ts|tx\.|prisma|invocation/i);
      expect(ids.amaProfileId).toBeTruthy();

      const unchanged = await call(staffRoute.POST, post("/api/school/staff", {
        action: "update-staff-profile",
        teacherProfileId: school.teacherProfileId,
        staffNumber: "STF-01A",
        jobTitle: "Class Teacher, Basic 3",
      }));
      expectStatus(unchanged, 409);
      expect(String(unchanged.body.error)).toMatch(/Nothing to save/i);

      const blank = await call(staffRoute.POST, post("/api/school/staff", {
        action: "update-staff-profile",
        teacherProfileId: school.teacherProfileId,
        jobTitle: "   ",
      }));
      expectStatus(blank, 400);
      expect(String(blank.body.error)).toMatch(/job title cannot be blank/i);
    });

    it("moves a course from one teacher to another and the marks go with it", async () => {
      const ids = await staffIds();
      expect(ids.scienceAssignmentId, "the marks block assigned Science to the second teacher").toBeTruthy();
      const assessmentBefore = await inSchool(String(school.id), (tx) =>
        tx.assessment.findFirst({ where: { schoolId: String(school.id), subjectId: String(ids.scienceSubjectId) }, select: { id: true, title: true } }),
      );

      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "reassign-course",
        assignmentId: ids.scienceAssignmentId,
        teacherProfileId: school.teacherProfileId,
      }));
      expectStatus(result, 200);
      expect(String(result.body.message)).toMatch(/Basic 3 A Science was moved from Ama Second to Kwame Mensah/);

      const assignment = await inSchool(String(school.id), (tx) =>
        tx.classSubjectAssignment.findFirst({ where: { schoolId: String(school.id), id: String(ids.scienceAssignmentId) } }),
      );
      expect(assignment?.teacherProfileId).toBe(school.teacherProfileId);

      // The course keeps its assessments and every mark already saved. Who may add to
      // them changed; what was recorded did not.
      const assessmentAfter = await inSchool(String(school.id), (tx) =>
        tx.assessment.findFirst({ where: { schoolId: String(school.id), subjectId: String(ids.scienceSubjectId) }, select: { id: true, title: true } }),
      );
      expect(assessmentAfter).toEqual(assessmentBefore);

      // The new owner can now reach it, and the old one cannot.
      signInAs(teacherContext());
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(directory, 200);
      const kwame = (directory.body.staff as Json[]).find((member) => member.fullName === "Kwame Mensah");
      expect((kwame?.courses as Json[]).map((course) => String(course.subjectName))).toContain("Science");
      const ama = (directory.body.staff as Json[]).find((member) => member.fullName === "Ama Second");
      expect((ama?.courses as Json[]).map((course) => String(course.subjectName))).not.toContain("Science");
      signInAs(adminContext());

      const same = await call(staffRoute.POST, post("/api/school/staff", {
        action: "reassign-course",
        assignmentId: ids.scienceAssignmentId,
        teacherProfileId: school.teacherProfileId,
      }));
      expectStatus(same, 409);
      expect(String(same.body.error)).toMatch(/already teaches/i);
    });

    it("refuses to hand a course to a teacher who cannot sign in", async () => {
      const ids = await staffIds();
      const paused = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: ids.amaMembershipId,
        status: "SUSPENDED",
        reason: "On unpaid leave until the new term.",
      }));
      expectStatus(paused, 200);

      try {
        const result = await call(staffRoute.POST, post("/api/school/staff", {
          action: "reassign-course",
          assignmentId: ids.scienceAssignmentId,
          teacherProfileId: ids.amaProfileId,
        }));
        expectStatus(result, 409);
        expect(String(result.body.error)).toMatch(/cannot sign in to this school/i);

        const assignment = await inSchool(String(school.id), (tx) =>
          tx.classSubjectAssignment.findFirst({ where: { schoolId: String(school.id), id: String(ids.scienceAssignmentId) } }),
        );
        expect(assignment?.teacherProfileId).toBe(school.teacherProfileId);
      } finally {
        const restored = await call(staffRoute.POST, post("/api/school/staff", {
          action: "set-staff-status",
          membershipId: ids.amaMembershipId,
          status: "ACTIVE",
        }));
        expectStatus(restored, 200);
      }
    });

    it("removes an assignment, and the course stops being teachable", async () => {
      const ids = await staffIds();
      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "remove-assignment",
        assignmentId: ids.scienceAssignmentId,
      }));
      expectStatus(result, 200);
      expect(String(result.body.message)).toMatch(/Kwame Mensah no longer teaches Basic 3 A Science/);
      expect(String(result.body.message)).toMatch(/Marks already saved are kept/i);

      expect(await inSchool(String(school.id), (tx) =>
        tx.classSubjectAssignment.count({ where: { schoolId: String(school.id), id: String(ids.scienceAssignmentId) } }),
      )).toBe(0);
      // The assessments and the marks survive the removal.
      expect(await inSchool(String(school.id), (tx) =>
        tx.assessment.count({ where: { schoolId: String(school.id), subjectId: String(ids.scienceSubjectId) } }),
      )).toBeGreaterThan(0);

      // And the gate the results route enforces now refuses the course outright, which is
      // the point of removing an assignment instead of leaving it pointing at somebody
      // who no longer teaches it.
      const refused = await call(resultsRoute.POST, post("/api/school/results", {
        action: "create-assessment",
        classId: school.classId,
        subjectId: ids.scienceSubjectId,
        title: "Science Test 2",
        assessmentDate: dayKey(-1),
        maxScore: "50.00",
      }));
      expectStatus(refused, 403);

      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      const kwame = (directory.body.staff as Json[]).find((member) => member.fullName === "Kwame Mensah");
      expect((kwame?.courses as Json[]).map((course) => String(course.subjectName))).not.toContain("Science");
      // Mathematics stays his: removing one course is not removing the teacher.
      expect((kwame?.courses as Json[]).map((course) => String(course.subjectName))).toContain("Mathematics");
    });

    it("refuses to pause the last leadership account that can sign in", async () => {
      await withSecondLeader(async (second) => {
        // Two leadership accounts can sign in, so pausing one of them is allowed.
        const first = await call(staffRoute.POST, post("/api/school/staff", {
          action: "set-staff-status",
          membershipId: second.membershipId,
          status: "SUSPENDED",
          reason: "Handing over for the vacation.",
        }));
        expectStatus(first, 200);

        // One can now, and it is the caller's own. The count is read inside the
        // transaction rather than trusted from the page that offered the button, so the
        // click that was allowed a moment ago is refused now.
        //
        // The caller here is the account that was just paused, which a real session could
        // not be: `requireActiveSchoolContext` refuses it at the door. This harness fakes
        // the session, so the assertion is about the guard itself — defence in depth that
        // has to hold even if that door were ever relaxed, and the rule that stops two
        // administrators in two tabs from pausing each other down to nobody.
        signInAs(memberContext({ ...school, userId: second.userId, membershipId: second.membershipId }, ["HEADTEACHER"]));
        const last = await call(staffRoute.POST, post("/api/school/staff", {
          action: "set-staff-status",
          membershipId: school.membershipId,
          status: "SUSPENDED",
          reason: "And now nobody can administer the school.",
        }));
        expectStatus(last, 409);
        expect(String(last.body.error)).toMatch(/last leadership account/i);
        expect((await membershipOf(school.membershipId))?.status).toBe("ACTIVE");

        // Bringing the paused leader back is always allowed, including by the leader who
        // is now the only one standing: the guard must never be the reason a stranded
        // school cannot be recovered.
        signInAs(adminContext());
        const restored = await call(staffRoute.POST, post("/api/school/staff", {
          action: "set-staff-status",
          membershipId: second.membershipId,
          status: "ACTIVE",
        }));
        expectStatus(restored, 200);
        expect((await membershipOf(second.membershipId))?.status).toBe("ACTIVE");
      });
    });

    it("refuses a teacher to change anything at all", async () => {
      const ids = await staffIds();
      signInAs(teacherContext());

      const refused = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: ids.amaMembershipId,
        status: "SUSPENDED",
        reason: "A colleague who does not run the school.",
      }));
      expectStatus(refused, 403);
      expect((await membershipOf(ids.amaMembershipId))?.status).toBe("ACTIVE");
    });

    it("refuses another school's member of staff, and says nothing about them", async () => {
      signInAs(otherAdminContext());
      const result = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: school.teacherMembershipId,
        status: "SUSPENDED",
        reason: "An administrator from a different school.",
      }));

      expectStatus(result, 404);
      expect(String(result.body.error)).toMatch(/does not belong to this school/i);
      expect(String(result.body.error)).not.toMatch(/Kwame/);
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(directory, 200);
      expect((directory.body.staff as Json[]).map((member) => String(member.fullName))).not.toContain("Kwame Mensah");
      signInAs(adminContext());
      expect((await membershipOf(school.teacherMembershipId))?.status).toBe("ACTIVE");
    });

    it("records every staff change in the school's activity log", async () => {
      const entries = await inSchool(String(school.id), (tx) =>
        tx.schoolAuditLog.findMany({
          where: {
            schoolId: String(school.id),
            action: {
              in: [
                "STAFF_MEMBERSHIP_PAUSED",
                "STAFF_MEMBERSHIP_REACTIVATED",
                "STAFF_PROFILE_UPDATED",
                "TEACHER_ASSIGNMENT_REMOVED",
                "TEACHER_ASSIGNMENT_REASSIGNED",
                "STAFF_PASSWORD_RESET",
              ],
            },
          },
          select: { action: true, actorUserId: true, details: true },
        }),
      );
      const actions = entries.map((entry) => entry.action).sort();
      expect(actions).toContain("STAFF_MEMBERSHIP_PAUSED");
      expect(actions).toContain("STAFF_MEMBERSHIP_REACTIVATED");
      expect(actions).toContain("STAFF_PROFILE_UPDATED");
      expect(actions).toContain("TEACHER_ASSIGNMENT_REMOVED");
      expect(actions).toContain("TEACHER_ASSIGNMENT_REASSIGNED");
      expect(actions).toContain("STAFF_PASSWORD_RESET");
      // Attributed to the administrator who clicked, not to the person being changed.
      expect(entries.every((entry) => entry.actorUserId === school.userId || entry.actorUserId === school.teacherUserId)).toBe(true);

      // The reset is recorded and the password is not: the log is rendered on screen and
      // downloaded as CSV by anybody with leadership.
      const reset = entries.find((entry) => entry.action === "STAFF_PASSWORD_RESET");
      const rendered = JSON.stringify(reset?.details ?? {});
      expect(rendered).toMatch(/Kwame Mensah/);
      expect(rendered).not.toMatch(/Temporary-Pass-100/);
      expect(rendered).not.toMatch(/\$2[aby]\$/);

      const reassignment = entries.find((entry) => entry.action === "TEACHER_ASSIGNMENT_REASSIGNED");
      expect(JSON.stringify(reassignment?.details ?? {})).toMatch(/Ama Second/);
    });
  });

  describe("school calendar", () => {
    /**
     * Ids this block acts on, read from the database rather than remembered: earlier
     * blocks built the school, its class and its running term, and a fixture captured in
     * one block goes stale the moment somebody reorders the suite.
     */
    async function eventsIn(schoolId = String(school.id)) {
      return inSchool(schoolId, (tx) =>
        tx.calendarEvent.findMany({ where: { schoolId }, orderBy: [{ startsAt: "asc" }, { title: "asc" }] }),
      );
    }

    async function auditFor(action: string) {
      return inSchool(String(school.id), (tx) =>
        tx.schoolAuditLog.findMany({ where: { schoolId: String(school.id), action }, orderBy: { createdAt: "desc" } }),
      );
    }

    /** The closure days the running term reports, so a test says what it means. */
    async function closureDaysListed() {
      const listed = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(listed, 200);
      const running = (listed.body.terms as Json[]).find((term) => term.isActive === true);
      expect(running, "the setup block activates a term that is still running").toBeTruthy();
      return { listed, closureDays: running?.closureDays as string[], counts: listed.body.counts as Json };
    }

    it("shows a school with nothing on its calendar yet, and says who may fill it in", async () => {
      const asLeader = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(asLeader, 200);
      expect(asLeader.body.canManage).toBe(true);
      expect(asLeader.body.events).toEqual([]);
      expect(asLeader.body.months).toEqual([]);
      expect(asLeader.body.nextUp).toEqual([]);
      expect(asLeader.body.counts).toMatchObject({ inWindow: 0, upcoming: 0, holidaysAhead: 0, closureDaysInActiveTerm: 0 });
      // The screen offers a window rather than the whole table: a month behind today, a
      // year ahead.
      expect(asLeader.body.range).toMatchObject({ from: expect.any(String), to: expect.any(String) });
      expect((asLeader.body.categories as Json[]).map((row) => row.value)).toContain("HOLIDAY");
      expect((asLeader.body.classes as Json[]).map((row) => row.name)).toContain("Basic 3 A");
      // The running term is read from School setup, so an event can be labelled with it
      // and the days marked closed can be counted against it.
      expect(asLeader.body.activeTerm).toBeTruthy();
      const running = (asLeader.body.terms as Json[]).filter((term) => term.isActive === true);
      expect(running).toHaveLength(1);
      expect(String((asLeader.body.activeTerm as Json).name)).toBe(String(running[0]?.name));

      signInAs(teacherContext());
      const asTeacher = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(asTeacher, 200);
      expect(asTeacher.body.canManage).toBe(false);

      // A guardian is reached through the pupil's record and never through this page.
      signInAs(memberContext(school, ["PARENT"]));
      const asParent = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(asParent, 403);
      expect(String(asParent.body.error)).toMatch(/this school's staff/i);
      signInAs(adminContext());
    });

    it("adds a public holiday the school closes for, and counts the day inside the running term", async () => {
      const created = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event",
        title: "Farmers' Day",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(5),
        description: "School closed. No register expected.",
      }));
      expectStatus(created, 201);
      expect(String(created.body.eventId)).toMatch(/^[0-9a-f-]{36}$/);
      expect(String(created.body.message)).toMatch(/Farmers' Day/);
      expect(String(created.body.message)).toMatch(/whole school/i);

      const rows = await eventsIn();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ title: "Farmers' Day", category: "HOLIDAY", allDay: true, classId: null });
      // A whole day is stored at midnight with no invented clock time, and a single day
      // has no end: the screen reads both from those two facts.
      expect(rows[0]?.startsAt.toISOString()).toBe(`${dayKey(5)}T00:00:00.000Z`);
      expect(rows[0]?.endsAt).toBe(null);
      expect(rows[0]?.description).toBe("School closed. No register expected.");

      const listed = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(listed, 200);
      const event = (listed.body.events as Json[])[0];
      expect(event).toMatchObject({
        title: "Farmers' Day",
        category: "HOLIDAY",
        categoryLabel: "Public holiday",
        allDay: true,
        startDate: dayKey(5),
        endDate: null,
        startTime: null,
        endTime: null,
        dayCount: 1,
        audienceLabel: "Whole school",
        classId: null,
        isUpcoming: true,
        isPast: false,
      });
      expect(String(event?.datesLabel)).toMatch(/^\w{3}, \d{2} \w{3} \d{4}$/);
      // Labelled with the term that contains it, which is the answer to "is this in term
      // time or in the vacation".
      expect(String(event?.termName)).toBe(String((listed.body.activeTerm as Json).name));
      expect(String(event?.academicYearName)).toBe("2026/2027");
      expect(listed.body.counts).toMatchObject({ inWindow: 1, upcoming: 1, holidaysAhead: 1, closureDaysInActiveTerm: 1 });
      expect(listed.body.months).toHaveLength(1);
      expect((listed.body.nextUp as Json[]).map((row) => row.title)).toEqual(["Farmers' Day"]);

      const { closureDays } = await closureDaysListed();
      expect(closureDays).toEqual([dayKey(5)]);

      const entries = await auditFor("CALENDAR_EVENT_CREATED");
      expect(entries).toHaveLength(1);
      expect(entries[0]?.entityId).toBe(rows[0]?.id);
      expect(entries[0]?.entityType).toBe("CalendarEvent");
      expect(entries[0]?.actorUserId).toBe(String(school.userId));
      expect(JSON.stringify(entries[0]?.details)).toMatch(/Farmers' Day/);
    });

    it("adds a run of days and counts every one of them", async () => {
      const created = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event",
        title: "Mid-term break",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(10),
        endDate: dayKey(12),
      }));
      expectStatus(created, 201);

      const listed = await call(calendarRoute.GET, get("/api/school/calendar"));
      const event = (listed.body.events as Json[]).find((row) => row.title === "Mid-term break");
      // The last day is included: a break from Monday to Wednesday is three days off, and
      // a register is not expected on the Wednesday.
      expect(event).toMatchObject({ startDate: dayKey(10), endDate: dayKey(12), dayCount: 3, allDay: true });
      expect(String(event?.datesLabel)).toMatch(/\(3 days\)/);

      const { closureDays, counts } = await closureDaysListed();
      expect(closureDays).toEqual([dayKey(5), dayKey(10), dayKey(11), dayKey(12)]);
      expect(counts.closureDaysInActiveTerm).toBe(4);
    });

    it("counts a day two holidays cover only once", async () => {
      const created = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event",
        title: "Eid al-Fitr",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(11),
        endDate: dayKey(13),
      }));
      expectStatus(created, 201);

      const { closureDays, counts } = await closureDaysListed();
      // Overlapping holidays are still one day off each, not seven.
      expect(closureDays).toEqual([dayKey(5), dayKey(10), dayKey(11), dayKey(12), dayKey(13)]);
      expect(counts.closureDaysInActiveTerm).toBe(5);
      expect(counts.inWindow).toBe(3);
    });

    it("adds a class meeting with a clock time, and does not count it as a day closed", async () => {
      const created = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event",
        title: "Basic 3 parents' meeting",
        category: "MEETING",
        allDay: false,
        startDate: dayKey(6),
        startTime: "15:00",
        endTime: "17:00",
        classId: school.classId,
        description: "In the assembly hall.",
      }));
      expectStatus(created, 201);
      expect(String(created.body.message)).toMatch(/Basic 3 A/);

      const listed = await call(calendarRoute.GET, get("/api/school/calendar"));
      const event = (listed.body.events as Json[]).find((row) => row.title === "Basic 3 parents' meeting");
      expect(event).toMatchObject({
        allDay: false,
        startTime: "15:00",
        endTime: "17:00",
        endDate: dayKey(6),
        classId: school.classId,
        className: "Basic 3 A",
        classStream: "",
        audienceLabel: "Basic 3 A",
        category: "MEETING",
        categoryLabel: "Meeting",
      });
      expect(String(event?.datesLabel)).toMatch(/15:00 – 17:00/);

      // A meeting closes nothing, and one class's business is not the school's.
      const { closureDays, counts } = await closureDaysListed();
      expect(closureDays).toEqual([dayKey(5), dayKey(10), dayKey(11), dayKey(12), dayKey(13)]);
      expect(counts.closureDaysInActiveTerm).toBe(5);

      const onlyThatClass = await call(calendarRoute.GET, get(`/api/school/calendar?classId=${school.classId}`));
      expectStatus(onlyThatClass, 200);
      expect((onlyThatClass.body.events as Json[]).map((row) => row.title)).toEqual(["Basic 3 parents' meeting"]);

      const wholeSchoolOnly = await call(calendarRoute.GET, get("/api/school/calendar?classId=whole-school"));
      expectStatus(wholeSchoolOnly, 200);
      const titles = (wholeSchoolOnly.body.events as Json[]).map((row) => row.title);
      expect(titles).toContain("Farmers' Day");
      expect(titles).not.toContain("Basic 3 parents' meeting");
      expect((wholeSchoolOnly.body.events as Json[]).every((row) => row.classId === null)).toBe(true);

      expectStatus(await call(calendarRoute.GET, get("/api/school/calendar?classId=bogus")), 400);
      // A class id from nowhere is not an error: it is a window with nothing in it, which
      // is a different answer from another school's events leaking through.
      const nobody = await call(calendarRoute.GET, get(`/api/school/calendar?classId=${randomUUID()}`));
      expectStatus(nobody, 200);
      expect(nobody.body.events).toEqual([]);
    });

    it("narrows to one kind of day, and refuses a kind this calendar does not hold", async () => {
      const holidays = await call(calendarRoute.GET, get("/api/school/calendar?category=HOLIDAY"));
      expectStatus(holidays, 200);
      const titles = (holidays.body.events as Json[]).map((row) => row.title);
      expect(titles).toEqual(["Farmers' Day", "Mid-term break", "Eid al-Fitr"]);
      expect((holidays.body.events as Json[]).every((row) => row.category === "HOLIDAY")).toBe(true);
      expect((holidays.body.counts as Json).inWindow).toBe(3);

      expectStatus(await call(calendarRoute.GET, get("/api/school/calendar?category=PARTY")), 400);
      expectStatus(await call(calendarRoute.GET, get("/api/school/calendar?from=not-a-date")), 400);
      expectStatus(await call(calendarRoute.GET, get("/api/school/calendar?to=yesterday")), 400);
      // A window years out is not an error either, just a window with nothing in it.
      const farOut = await call(calendarRoute.GET, get(`/api/school/calendar?from=${dayKey(2000)}&to=${dayKey(2010)}`));
      expectStatus(farOut, 200);
      expect(farOut.body.events).toEqual([]);
    });

    it("reads the window it is asked for, including an event that only partly falls in it", async () => {
      const narrow = await call(calendarRoute.GET, get(`/api/school/calendar?from=${dayKey(11)}&to=${dayKey(20)}`));
      expectStatus(narrow, 200);
      expect(narrow.body.range).toEqual({ from: dayKey(11), to: dayKey(20) });
      const titles = (narrow.body.events as Json[]).map((row) => row.title);
      // Mid-term break starts before the window and ends inside it: a calendar that
      // dropped it would be a list of anniversaries rather than a calendar.
      expect(titles).toContain("Mid-term break");
      expect(titles).toContain("Eid al-Fitr");
      expect(titles).not.toContain("Farmers' Day");
      expect(titles).not.toContain("Basic 3 parents' meeting");
      expect((narrow.body.months as Json[]).flatMap((month) => (month.events as Json[]).map((row) => String(row.title)))).toEqual(titles);
    });

    it("refuses an event that cannot be a day anybody means", async () => {
      const tooLong = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "The whole year", category: "HOLIDAY", allDay: true, startDate: dayKey(1), endDate: dayKey(400),
      }));
      expectStatus(tooLong, 400);
      expect(String(tooLong.body.error)).toMatch(/may not span more than 120 days/);

      const backwards = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Backwards week", category: "HOLIDAY", allDay: true, startDate: dayKey(9), endDate: dayKey(8),
      }));
      expectStatus(backwards, 400);
      expect(String(backwards.body.error)).toMatch(/cannot be before the first/);

      const noClock = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Assembly", category: "MEETING", allDay: false, startDate: dayKey(7),
      }));
      expectStatus(noClock, 400);
      expect(String(noClock.body.error)).toMatch(/24-hour/);

      const endsFirst = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Assembly", category: "MEETING", allDay: false, startDate: dayKey(7), startTime: "15:00", endTime: "14:30",
      }));
      expectStatus(endsFirst, 400);
      expect(String(endsFirst.body.error)).toMatch(/cannot end before it starts/);

      const notADay = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Impossible day", category: "HOLIDAY", allDay: true, startDate: "2027-02-30",
      }));
      expectStatus(notADay, 400);

      const blank = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "   ", category: "HOLIDAY", allDay: true, startDate: dayKey(7),
      }));
      expectStatus(blank, 400);
      expect(String(blank.body.error)).toMatch(/title/i);

      const tooMuch = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Long note", category: "OTHER", allDay: true, startDate: dayKey(7), description: "x".repeat(601),
      }));
      expectStatus(tooMuch, 400);
      expect(String(tooMuch.body.error)).toMatch(/under 600 characters/);

      const unknownKind = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Party", category: "PARTY", allDay: true, startDate: dayKey(7),
      }));
      expectStatus(unknownKind, 400);
      expect(String(unknownKind.body.error)).toMatch(/kind of day/i);

      // None of them wrote a row.
      expect(await eventsIn()).toHaveLength(4);
    });

    it("refuses the same event twice on the same day, and names the one already there", async () => {
      const again = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "farmers' day", category: "OTHER", allDay: true, startDate: dayKey(5),
      }));
      expectStatus(again, 409);
      expect(String(again.body.error)).toMatch(/Farmers' Day/);
      expect(String(again.body.error)).toMatch(/already on the calendar/);
      expect(await eventsIn()).toHaveLength(4);
      expect(await auditFor("CALENDAR_EVENT_CREATED")).toHaveLength(4);
    });

    it("refuses a teacher's attempt to change the calendar, and leaves it as it was", async () => {
      signInAs(teacherContext());
      const refused = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Extra preparation day", category: "INSET", allDay: true, startDate: dayKey(20),
      }));
      expectStatus(refused, 403);
      expect(String(refused.body.error)).toMatch(/administrator or headteacher/i);
      expect(await eventsIn()).toHaveLength(4);
      // Reading it is the point of the page for a teacher, so that still works.
      const readable = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(readable, 200);
      expect(readable.body.canManage).toBe(false);
      expectStatus(await call(calendarExportRoute.GET, get("/api/school/calendar/export")), 200);
      signInAs(adminContext());
    });

    it("keeps one school's calendar out of another's", async () => {
      signInAs(otherAdminContext());
      const theirs = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Their speech day", category: "OTHER", allDay: true, startDate: dayKey(5),
      }));
      expectStatus(theirs, 201);
      const theirEventId = String(theirs.body.eventId);

      signInAs(adminContext());
      const listed = await call(calendarRoute.GET, get("/api/school/calendar"));
      expect((listed.body.events as Json[]).map((row) => row.title)).not.toContain("Their speech day");
      expect((listed.body.counts as Json).inWindow).toBe(4);

      // Holding the id is not holding the event: both changes are refused as missing
      // rather than as forbidden, so the answer does not confirm what another school has.
      const change = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "update-event", eventId: theirEventId, title: "Taken over", category: "OTHER", allDay: true, startDate: dayKey(5),
      }));
      expectStatus(change, 404);
      expect(String(change.body.error)).toMatch(/not on this school's calendar/);
      const remove = await call(calendarRoute.POST, post("/api/school/calendar", { action: "delete-event", eventId: theirEventId }));
      expectStatus(remove, 404);

      const theirsNow = await eventsIn(String(otherSchool.id));
      expect(theirsNow).toHaveLength(1);
      expect(theirsNow[0]?.title).toBe("Their speech day");

      // Nor can this school's event be pointed at a class that belongs to somebody else.
      const foreignClass = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Whose class", category: "OTHER", allDay: true, startDate: dayKey(21), classId: randomUUID(),
      }));
      expectStatus(foreignClass, 404);
      expect(String(foreignClass.body.error)).toMatch(/class from this school/i);
    });

    it("changes an event and says exactly what moved", async () => {
      const farmers = (await eventsIn()).find((row) => row.title === "Farmers' Day");
      expect(farmers, "the first holiday this block added").toBeTruthy();

      const changed = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "update-event",
        eventId: farmers?.id,
        title: "Farmers' Day observance",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(5),
        endDate: dayKey(6),
        description: "Two days this year.",
      }));
      expectStatus(changed, 200);
      expect(String(changed.body.message)).toMatch(/title “Farmers' Day” → “Farmers' Day observance”/);
      expect(String(changed.body.message)).toMatch(/details/);
      expect(String(changed.body.message)).toMatch(/dates/);

      const updated = (await eventsIn()).find((row) => row.id === farmers?.id);
      expect(updated?.title).toBe("Farmers' Day observance");
      expect(updated?.description).toBe("Two days this year.");
      expect(updated?.endsAt?.toISOString()).toBe(`${dayKey(6)}T00:00:00.000Z`);

      // The closure count follows the edit rather than the row that was there before it.
      const { closureDays, counts } = await closureDaysListed();
      expect(closureDays).toEqual([dayKey(5), dayKey(6), dayKey(10), dayKey(11), dayKey(12), dayKey(13)]);
      expect(counts.closureDaysInActiveTerm).toBe(6);

      const entries = await auditFor("CALENDAR_EVENT_UPDATED");
      expect(entries).toHaveLength(1);
      expect(entries[0]?.entityId).toBe(farmers?.id);
      const details = JSON.stringify(entries[0]?.details);
      expect(details).toMatch(/Farmers' Day observance/);
      expect(details).toMatch(/changes/);
      // The date it used to be is recorded too: that is the half of the story a headteacher
      // is asked about in March.
      expect(details).toMatch(/previousDates/);
    });

    it("refuses an edit that changes nothing", async () => {
      const eid = (await eventsIn()).find((row) => row.title === "Eid al-Fitr");
      const same = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "update-event",
        eventId: eid?.id,
        title: "Eid al-Fitr",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(11),
        endDate: dayKey(13),
      }));
      expectStatus(same, 409);
      expect(String(same.body.error)).toMatch(/nothing to save/i);
      expect(await auditFor("CALENDAR_EVENT_UPDATED")).toHaveLength(1);
    });

    it("refuses to move an event onto a day that already holds it", async () => {
      const eid = (await eventsIn()).find((row) => row.title === "Eid al-Fitr");
      const clash = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "update-event",
        eventId: eid?.id,
        title: "Mid-term break",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(10),
        endDate: dayKey(12),
      }));
      expectStatus(clash, 409);
      expect(String(clash.body.error)).toMatch(/already on the calendar/);
      expect(String(clash.body.error)).toMatch(/Mid-term break/);
      // Eid al-Fitr is still where it was.
      expect((await eventsIn()).find((row) => row.title === "Eid al-Fitr")?.startsAt.toISOString()).toBe(`${dayKey(11)}T00:00:00.000Z`);
    });

    it("refuses to point an event at a class that no longer runs", async () => {
      const archived = await inSchool(String(school.id), async (tx) => {
        const created = await tx.schoolClass.create({
          data: { schoolId: String(school.id), name: "Basic 9", level: 9, stream: "B", isActive: false },
        });
        return created.id;
      });

      const refused = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event", title: "Excursion", category: "OTHER", allDay: true, startDate: dayKey(22), classId: archived,
      }));
      expectStatus(refused, 409);
      expect(String(refused.body.error)).toMatch(/archived/i);
      // And it is not offered as an audience on the screen either.
      const listed = await call(calendarRoute.GET, get("/api/school/calendar"));
      expect((listed.body.classes as Json[]).map((row) => row.name)).not.toContain("Basic 9");
    });

    it("takes an event off the calendar and records what it said", async () => {
      const meeting = (await eventsIn()).find((row) => row.title === "Basic 3 parents' meeting");
      expect(meeting, "the class meeting this block added").toBeTruthy();

      const removed = await call(calendarRoute.POST, post("/api/school/calendar", { action: "delete-event", eventId: meeting?.id }));
      expectStatus(removed, 200);
      expect(String(removed.body.message)).toMatch(/taken off the calendar/);
      expect((await eventsIn()).map((row) => row.title)).not.toContain("Basic 3 parents' meeting");

      const entries = await auditFor("CALENDAR_EVENT_DELETED");
      expect(entries).toHaveLength(1);
      expect(entries[0]?.entityId).toBe(meeting?.id);
      expect(entries[0]?.actorUserId).toBe(String(school.userId));
      const details = JSON.stringify(entries[0]?.details);
      // Recorded with the dates and the class it named: a date that disappears from a
      // calendar still has a trace of having been there and of who took it away.
      expect(details).toMatch(/Basic 3 parents' meeting/);
      expect(details).toMatch(/15:00 – 17:00/);
      expect(details).toMatch(/Basic 3 A/);

      const notThere = await call(calendarRoute.POST, post("/api/school/calendar", { action: "delete-event", eventId: randomUUID() }));
      expectStatus(notThere, 404);
      expect(await auditFor("CALENDAR_EVENT_DELETED")).toHaveLength(1);
    });


    it("counts the days a term is closed from the whole calendar, not from the window being read", async () => {
      // A holiday early in the term, and then a window that starts after it. The count is
      // a fact about the term, so narrowing the window — or filtering to meetings — must
      // not make a day the school closed stop counting.
      const early = await call(calendarRoute.POST, post("/api/school/calendar", {
        action: "create-event",
        title: "Founders' Day",
        category: "HOLIDAY",
        allDay: true,
        startDate: dayKey(-25),
      }));
      expectStatus(early, 201);

      const wide = await call(calendarRoute.GET, get("/api/school/calendar"));
      expectStatus(wide, 200);
      const wideCount = (wide.body.counts as Json).closureDaysInActiveTerm;
      expect(Number(wideCount)).toBeGreaterThanOrEqual(7);

      const narrow = await call(calendarRoute.GET, get(`/api/school/calendar?from=${dayKey(0)}&to=${dayKey(30)}`));
      expectStatus(narrow, 200);
      expect((narrow.body.events as Json[]).some((row) => row.title === "Founders' Day")).toBe(false);
      expect((narrow.body.counts as Json).closureDaysInActiveTerm).toBe(wideCount);

      const meetings = await call(calendarRoute.GET, get("/api/school/calendar?category=MEETING"));
      expectStatus(meetings, 200);
      expect((meetings.body.events as Json[]).every((row) => row.category === "MEETING")).toBe(true);
      expect((meetings.body.counts as Json).closureDaysInActiveTerm).toBe(wideCount);

      const oneClass = await call(calendarRoute.GET, get(`/api/school/calendar?classId=${school.classId}`));
      expect((oneClass.body.counts as Json).closureDaysInActiveTerm).toBe(wideCount);

      expectStatus(await call(calendarRoute.POST, post("/api/school/calendar", { action: "delete-event", eventId: (early.body as Json).eventId })), 200);
    });

    it("downloads the calendar as CSV, with the rows the screen lists", async () => {
      const response = await calendarExportRoute.GET(get("/api/school/calendar/export"));
      const csv = await response.text();
      expect(response.status, `export answered ${response.status}: ${csv.slice(0, 300)}`).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/text\/csv/);
      expect(response.headers.get("content-disposition")).toMatch(/attachment; filename="schooldesk-calendar-/);
      expect(response.headers.get("cache-control")).toMatch(/no-store/);
      expect(csv).toContain('"Start date","End date","Start time","End time","Days","Event","Kind","Audience","Term","Academic year","Details"');
      expect(csv).toContain("Farmers' Day observance");
      expect(csv).toContain('"Public holiday"');
      // Nothing is sent to anybody from here, and the file says so.
      expect(csv).toContain("SchoolDesk does not send SMS, WhatsApp, or email");

      const dataRows = csv.split("\r\n").filter((line) => line.startsWith(`"${dayKey(5)}"`) || line.startsWith(`"${dayKey(10)}"`) || line.startsWith(`"${dayKey(11)}"`));
      expect(dataRows).toHaveLength(3);

      // Two by now: a teacher downloaded one in the read-only check above. Newest first,
      // so entries[0] is this download and not that one.
      const entries = await auditFor("CALENDAR_EXPORTED");
      expect(entries).toHaveLength(2);
      expect(entries[0]?.entityType).toBe("School");
      expect(entries[0]?.entityId).toBe(String(school.id));
      expect(JSON.stringify(entries[0]?.details)).toMatch(/"rowCount":3/);
    });

    it("exports only the window and filter it was asked for, and refuses a filter it cannot read", async () => {
      const narrow = await calendarExportRoute.GET(get(`/api/school/calendar/export?category=HOLIDAY&from=${dayKey(10)}&to=${dayKey(13)}`));
      const csv = await narrow.text();
      expect(narrow.status, `export answered ${narrow.status}: ${csv.slice(0, 300)}`).toBe(200);
      expect(csv).toContain("Mid-term break");
      expect(csv).toContain("Eid al-Fitr");
      expect(csv).not.toContain("Farmers' Day observance");
      expect(narrow.headers.get("content-disposition")).toContain(`${dayKey(10)}-to-${dayKey(13)}`);

      expect((await calendarExportRoute.GET(get("/api/school/calendar/export?category=PARTY"))).status).toBe(400);
      expect((await calendarExportRoute.GET(get("/api/school/calendar/export?from=yesterday"))).status).toBe(400);

      signInAs(memberContext(school, ["PARENT"]));
      expect((await calendarExportRoute.GET(get("/api/school/calendar/export"))).status).toBe(403);
      signInAs(adminContext());
    });
  });

  /**
   * The plan's staff-seat limit, at the two places a seat is taken.
   *
   * Pinned here rather than in the ledger suite because this is a school's own write path:
   * the limit has to stop the write inside the school's transaction, arrive as a 409 with a
   * sentence a headteacher can act on, and leave nothing half-created behind it. A count
   * displayed on the ledger is not a limit; this is what makes it one.
   */
  describe("staff seats a plan allows", () => {
    const seatSchool: Json = {};

    /**
     * This suite's `beforeEach` signs in as the *first* school's administrator, so every step
     * here has to say whose workspace it is acting in — a seat limit is a school's own, and a
     * check run as somebody else would be measuring the wrong school.
     */
    const asSeatAdmin = () => signInAs(memberContext(seatSchool, ["SCHOOL_ADMIN"]));

    /** A teacher account, created through the setup route as the seat school's own admin. */
    function createTeacher(fullName: string, email: string, phone: string) {
      return call(setupRoute.POST, post("/api/school/setup", {
        action: "create-teacher",
        fullName,
        email,
        phone,
        staffNumber: "",
        jobTitle: "Teacher",
        initialPassword: TEACHER_PASSWORD,
      }));
    }

    it("lets a school with no subscription hire without asking the platform", async () => {
      const result = await call(registerRoute.POST, post("/api/schools/register", {
        schoolName: "Seat Limit Demonstration School",
        adminName: "Efua Danquah",
        email: "efua.admin@example.com",
        phone: "0244000321",
        password: ADMIN_PASSWORD,
        privacyAccepted: true,
      }, { "x-forwarded-for": "203.0.113.31" }));
      expectStatus(result, 201);

      const created = await adminPrisma.school.findFirstOrThrow({ where: { slug: String(result.body.schoolCode) } });
      const rows = await inSchool(created.id, async (tx) => ({
        user: await tx.user.findUnique({ where: { email: "efua.admin@example.com" } }),
        membership: await tx.schoolMembership.findFirst({ where: { schoolId: created.id } }),
        subscriptions: await tx.schoolSubscription.count({ where: { schoolId: created.id } }),
      }));
      Object.assign(seatSchool, {
        id: created.id,
        name: created.name,
        slug: created.slug,
        userId: rows.user?.id,
        membershipId: rows.membership?.id,
      });
      // No plan on record at registration, so no subscription — and no limit either. A school
      // must not be locked out of hiring because an operator has not got round to the ledger.
      expect(rows.subscriptions).toBe(0);
      signInAs(memberContext(seatSchool, ["SCHOOL_ADMIN"]));

      const first = await createTeacher("Yaw Boateng", "yaw.teacher@example.com", "0244000322");
      expectStatus(first, 200);
      const second = await createTeacher("Abena Osei", "abena.teacher@example.com", "0244000323");
      expectStatus(second, 200);

      const members = await adminPrisma.schoolMembership.count({ where: { schoolId: String(seatSchool.id), status: "ACTIVE" } });
      expect(members).toBe(3);
    });

    it("refuses a third teacher once the plan's seats are full, and writes nothing", async () => {
      asSeatAdmin();
      // Put the school on a plan that allows exactly the three seats the school has filled —
      // the shape a school is in when the platform moves it down a tier, or hires its fourth
      // teacher on a plan bought for three.
      const plan = await adminPrisma.subscriptionPlan.create({
        data: { code: "THREE-SEAT", name: "Three Seat", monthlyAmount: "120.00", pupilLimit: 50, staffSeatLimit: 3, trialDays: 30, sortOrder: 9 },
      });
      await adminPrisma.schoolSubscription.create({
        data: {
          schoolId: String(seatSchool.id),
          planId: plan.id,
          status: "ACTIVE",
          startedAt: new Date(`${dayKey(-10)}T00:00:00.000Z`),
          currentPeriodEndsAt: new Date(`${dayKey(20)}T00:00:00.000Z`),
        },
      });

      const refused = await createTeacher("Kojo Antwi", "kojo.teacher@example.com", "0244000324");
      expectStatus(refused, 409);
      expect(refused.body.error).toBe(
        "The Three Seat plan allows 3 staff seats and this school already has 3 of them filled, " +
          "so there is no room for one more member of staff. Ask the platform team to move the school to a larger plan, " +
          "or pause the accounts of the staff who have left.",
      );
      // Refused before anything was written: no half-created account for anybody to clean up.
      expect(await adminPrisma.user.count({ where: { email: "kojo.teacher@example.com" } })).toBe(0);
      expect(await inSchool(String(seatSchool.id), (tx) => tx.schoolMembership.count({ where: { schoolId: String(seatSchool.id) } }))).toBe(3);
      expect(JSON.stringify(refused.body)).not.toMatch(/route\.ts|tx\.|prisma|invocation/i);
    });

    it("frees a seat by pausing an account, and then fills it", async () => {
      asSeatAdmin();
      const paused = await inSchool(String(seatSchool.id), (tx) =>
        tx.schoolMembership.findFirst({ where: { schoolId: String(seatSchool.id), user: { email: "abena.teacher@example.com" } } }),
      );
      const pause = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: paused?.id,
        status: "SUSPENDED",
        reason: "Left the school at the end of the term.",
      }));
      expectStatus(pause, 200);

      const nowAllowed = await createTeacher("Kojo Antwi", "kojo.teacher@example.com", "0244000324");
      expectStatus(nowAllowed, 200);
      // The seat Abena's pause freed is the one Kojo's account now fills: still three, and
      // the plan still allows three.
      expect(await inSchool(String(seatSchool.id), (tx) => tx.schoolMembership.count({ where: { schoolId: String(seatSchool.id), status: "ACTIVE" } }))).toBe(3);
    });

    it("refuses to bring a paused account back past the limit, and leaves it paused", async () => {
      asSeatAdmin();
      // The hole a count-only check would leave: pause somebody, hire a replacement, then
      // bring the first one back. Both seats are taken again, so this is refused too.
      const paused = await inSchool(String(seatSchool.id), (tx) =>
        tx.schoolMembership.findFirst({ where: { schoolId: String(seatSchool.id), user: { email: "abena.teacher@example.com" } } }),
      );
      const refused = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: paused?.id,
        status: "ACTIVE",
      }));
      expectStatus(refused, 409);
      expect(refused.body.error).toMatch(/^The Three Seat plan allows 3 staff seats/);
      expect(refused.body.error).toMatch(/pause the accounts of the staff who have left\.$/);

      const unchanged = await inSchool(String(seatSchool.id), (tx) =>
        tx.schoolMembership.findFirst({ where: { id: String(paused?.id) }, select: { status: true } }),
      );
      expect(unchanged?.status).toBe("SUSPENDED");
    });
  });

  /**
   * What somebody at the school is, and taking them out of it.
   *
   * Both were gaps that ended in database surgery. Promoting a teacher to headteacher had no
   * API at all — the user guide said to ask the platform operator, who had no screen for it
   * either — and a membership was never deleted, so an account created by mistake stayed in
   * the directory forever with a pause on it and a seat taken.
   *
   * The removals here are mostly refusals, and that is the shape of the feature: a member of
   * staff who has done anything at all cannot be removed, because everything they wrote points
   * back at their membership with `ON DELETE RESTRICT` and the records are worth more than the
   * tidy directory. What is left is the honest case — an account that never did anything.
   */
  describe("the rest of the staff lifecycle", () => {
    const lifeSchool: Json = {};
    /** Keyed by the name the fixture gave them, so a step can say who it means. */
    const staff: Record<string, Json> = {};

    const asLifeAdmin = () => signInAs(memberContext(lifeSchool, ["SCHOOL_ADMIN"]));

    function changeRoles(membershipId: unknown, roles: unknown) {
      return call(staffRoute.POST, post("/api/school/staff", { action: "set-staff-roles", membershipId, roles }));
    }

    function removeStaff(membershipId: unknown, reason: string) {
      return call(staffRoute.POST, post("/api/school/staff", { action: "remove-staff", membershipId, reason }));
    }

    /** The roles a member holds now, read back through the app's own tenant transaction. */
    function rolesOf(name: string) {
      return inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembershipRole.findMany({
          where: { schoolId: String(lifeSchool.id), membershipId: String(staff[name]?.membershipId) },
          select: { role: true },
          orderBy: { role: "asc" },
        }),
      );
    }

    /** This block's own audit rows, oldest first, for one action. */
    function auditOf(action: string) {
      return inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolAuditLog.findMany({ where: { schoolId: String(lifeSchool.id), action }, orderBy: { createdAt: "asc" } }),
      );
    }

    it("builds a school whose staff this block then changes", async () => {
      const registered = await call(registerRoute.POST, post("/api/schools/register", {
        schoolName: "Staff Lifecycle Demonstration School",
        adminName: "Akosua Boateng",
        email: "akosua.admin@example.com",
        phone: "0244000401",
        password: ADMIN_PASSWORD,
        privacyAccepted: true,
      }, { "x-forwarded-for": "203.0.113.41" }));
      expectStatus(registered, 201);

      const created = await adminPrisma.school.findFirstOrThrow({ where: { slug: String(registered.body.schoolCode) } });
      const rows = await inSchool(created.id, async (tx) => ({
        user: await tx.user.findUnique({ where: { email: "akosua.admin@example.com" } }),
        membership: await tx.schoolMembership.findFirst({ where: { schoolId: created.id } }),
      }));
      Object.assign(lifeSchool, {
        id: created.id,
        name: created.name,
        slug: created.slug,
        userId: rows.user?.id,
        membershipId: rows.membership?.id,
      });
      Object.assign(staff, {
        admin: { fullName: "Akosua Boateng", userId: rows.user?.id, membershipId: rows.membership?.id, teacherProfileId: null },
      });
      asLifeAdmin();

      /**
       * Registration put this school on a trial of the plan the seat block left in the
       * catalogue, which allows three staff seats — and this block needs six members before it
       * has done anything. So the school is moved to a plan that fits it first, by hand, which
       * is exactly what the platform's ledger does: a plan too small for the school on it is
       * the platform's to put right, and a test that quietly hired around the limit would be
       * testing a school that cannot exist.
       */
      const roomy = await adminPrisma.subscriptionPlan.create({
        data: {
          code: "LIFECYCLE-ROOMY",
          name: "Lifecycle Roomy",
          monthlyAmount: "10.00",
          pupilLimit: 500,
          staffSeatLimit: 50,
          trialDays: 30,
          sortOrder: 40,
        },
      });
      await adminPrisma.schoolSubscription.update({ where: { schoolId: created.id }, data: { planId: roomy.id } });

      // Three teachers, hired through the setup route as the school's own administrator would:
      // one to promote, one to hold a course, one to remove.
      for (const [name, fullName, email, phone] of [
        ["promoted", "Kofi Mensah", "kofi.lifecycle@example.com", "0244000402"],
        ["courseHolder", "Ama Darko", "ama.lifecycle@example.com", "0244000403"],
        ["mistake", "Yaw Owusu", "yaw.lifecycle@example.com", "0244000404"],
      ] as Array<[string, string, string, string]>) {
        const hired = await call(setupRoute.POST, post("/api/school/setup", {
          action: "create-teacher",
          fullName,
          email,
          phone,
          staffNumber: "",
          jobTitle: "Teacher",
          initialPassword: TEACHER_PASSWORD,
        }));
        expectStatus(hired, 200);
        const member = await inSchool(created.id, (tx) =>
          tx.schoolMembership.findFirst({
            where: { schoolId: created.id, user: { email } },
            select: { id: true, userId: true, teacherProfile: { select: { id: true } } },
          }),
        );
        Object.assign(staff, {
          [name]: { fullName, userId: member?.userId, membershipId: member?.id, teacherProfileId: member?.teacherProfile?.id ?? null },
        });
      }

      // A teacher who is also a pupil's guardian, and a guardian who is not a member of staff
      // at all. Both hold a membership in the same table, and only one of them is somebody the
      // school employs — which is the distinction a role editor has to get right.
      for (const [name, fullName, email, roles] of [
        ["teacherGuardian", "Abena Osei", "abena.lifecycle@example.com", ["TEACHER", "PARENT"]],
        ["guardian", "Kwesi Appiah", "kwesi.lifecycle@example.com", ["PARENT"]],
      ] as Array<[string, string, string, SchoolRole[]]>) {
        const user = await adminPrisma.user.create({ data: { fullName, email, status: "ACTIVE" } });
        const membership = await inSchool(created.id, async (tx) => {
          const made = await tx.schoolMembership.create({ data: { schoolId: created.id, userId: user.id, status: "ACTIVE" } });
          for (const role of roles) await tx.schoolMembershipRole.create({ data: { schoolId: created.id, membershipId: made.id, role } });
          return made;
        });
        Object.assign(staff, { [name]: { fullName, userId: user.id, membershipId: membership.id, teacherProfileId: null } });
      }

      expect(Object.values(staff).every((member) => member.membershipId)).toBe(true);
    });

    it("promotes a teacher to headteacher, which no API could do before", async () => {
      asLifeAdmin();
      const result = await changeRoles(staff.promoted.membershipId, ["HEADTEACHER", "TEACHER"]);
      expectStatus(result, 200);
      expect(result.body.message).toBe("Kofi Mensah now holds Headteacher and Teacher. Added: Headteacher.");
      expect(result.body.roles).toEqual(["HEADTEACHER", "TEACHER"]);

      expect((await rolesOf("promoted")).map((row) => row.role)).toEqual(["HEADTEACHER", "TEACHER"]);

      const audit = await auditOf("STAFF_ROLES_CHANGED");
      expect(audit).toHaveLength(1);
      expect(audit[0]?.actorUserId).toBe(lifeSchool.userId);
      expect(audit[0]?.entityType).toBe("SchoolMembershipRole");
      expect(audit[0]?.entityId).toBe(staff.promoted.membershipId);
      expect(audit[0]?.details as Json).toMatchObject({
        source: "staff_directory",
        staffName: "Kofi Mensah",
        previousRoles: "Teacher",
        roles: "Headteacher and Teacher",
        added: "Headteacher",
      });
      // A change the school made for itself says nothing about the platform, and a log that
      // claimed otherwise would be the log lying about who did what.
      expect(audit[0]?.details as Json).not.toHaveProperty("changedByPlatform");

      // And the directory reads it back, because that is where the school looks next.
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(directory, 200);
      const kofi = (directory.body.staff as Json[]).find((member) => member.fullName === "Kofi Mensah");
      expect(kofi?.roles).toEqual(["HEADTEACHER", "TEACHER"]);
    });

    it("refuses to take the last leadership role away, or to remove the last leader", async () => {
      asLifeAdmin();
      // Kofi is a headteacher from the step above, so two leadership accounts can sign in and
      // neither is the last one. Pausing Kofi is what makes Akosua the last — and it is done
      // through the API, because that is how a school actually gets into this state.
      const paused = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: staff.promoted.membershipId,
        status: "SUSPENDED",
        reason: "Away on leave while the school is reorganised.",
      }));
      expectStatus(paused, 200);

      /**
       * The caller here is the account that was just paused, which a real session could not
       * be: `requireActiveSchoolContext` refuses it at the door. This harness fakes the
       * session, so the assertion is about the guard itself — defence in depth that has to
       * hold even if that door were ever relaxed, and the only way to reach a caller who is a
       * leader the count does not include. From inside a session that can sign in, the last
       * leader is always the caller, and the self-change refusal below answers first.
       */
      signInAs(memberContext({ ...lifeSchool, userId: staff.promoted.userId, membershipId: staff.promoted.membershipId }, ["HEADTEACHER"]));

      const demotion = await changeRoles(staff.admin.membershipId, ["BURSAR"]);
      expectStatus(demotion, 409);
      expect(demotion.body.error).toBe(
        "This is the last leadership account that can sign in, and those roles are what make it one. " +
          "Give somebody else School administrator or Headteacher first, or ask the platform operator to do it.",
      );
      expect((await rolesOf("admin")).map((row) => row.role)).toEqual(["SCHOOL_ADMIN"]);

      const removal = await removeStaff(staff.admin.membershipId, "Nobody is left to run the school.");
      expectStatus(removal, 409);
      expect(removal.body.error).toBe(
        "This is the last leadership account that can sign in. Removing it would leave the workspace with nobody able to administer it. " +
          "Bring somebody else up first, or ask the platform operator.",
      );
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), id: String(staff.admin.membershipId) } }))).toBe(1);

      // Giving the last leader another role is allowed, from the same session that was just
      // refused twice: the guard is about taking the leadership away, not about touching the
      // account that holds it. This is why the directory's flag opens the role editor on the
      // last leader rather than hiding it — only the roles being saved can say whether a
      // change strands the school.
      const giving = await changeRoles(staff.admin.membershipId, ["SCHOOL_ADMIN", "HEADTEACHER"]);
      expectStatus(giving, 200);
      expect(giving.body.message).toBe("Akosua Boateng now holds School administrator and Headteacher. Added: Headteacher.");
      // PostgreSQL orders an enum by the order it was declared in, not alphabetically, so the
      // stored pair reads back as the schema lists it. The sentence above is the one that has
      // to be in the product's own order, and `roleSentenceOf` is what puts it there.
      expect((await rolesOf("admin")).map((row) => row.role)).toEqual(["SCHOOL_ADMIN", "HEADTEACHER"]);

      // Bringing the paused leader back is always allowed, including by the leader who is now
      // the only one standing: the guard must never be the reason a stranded school cannot be
      // recovered.
      asLifeAdmin();
      const restored = await call(staffRoute.POST, post("/api/school/staff", {
        action: "set-staff-status",
        membershipId: staff.promoted.membershipId,
        status: "ACTIVE",
      }));
      expectStatus(restored, 200);
    });

    it("refuses to let an administrator change their own roles from here", async () => {
      asLifeAdmin();
      // Kofi holds Headteacher and Teacher from the steps above and can sign in again, so the
      // refusal below is about changing your own account and not about being the last leader —
      // two different rules with two different sentences, and this test is about the first.
      expect((await rolesOf("promoted")).map((row) => row.role)).toEqual(["HEADTEACHER", "TEACHER"]);

      signInAs(memberContext({ ...lifeSchool, userId: staff.promoted.userId, membershipId: staff.promoted.membershipId }, ["HEADTEACHER"]));
      const self = await changeRoles(staff.promoted.membershipId, ["BURSAR"]);
      expectStatus(self, 400);
      expect(self.body.error).toBe("You cannot change your own account from here. Ask another administrator, or ask the platform operator.");
      expect((await rolesOf("promoted")).map((row) => row.role)).toEqual(["HEADTEACHER", "TEACHER"]);

      // And the same refusal on the removal, which is the more expensive of the two to get
      // wrong: it would leave the caller signed in to a workspace with no membership to sign
      // in through.
      const selfRemoval = await removeStaff(staff.promoted.membershipId, "I have left the school.");
      expectStatus(selfRemoval, 400);
      expect(selfRemoval.body.error).toBe("You cannot remove your own account from here. Ask another administrator, or ask the platform operator.");
      asLifeAdmin();
    });

    it("keeps a guardian's access that the role form did not mention", async () => {
      asLifeAdmin();
      const result = await changeRoles(staff.teacherGuardian.membershipId, ["BURSAR"]);
      expectStatus(result, 200);
      expect(result.body.message).toBe(
        "Abena Osei now holds Bursar / accountant. Added: Bursar / accountant. No longer: Teacher. " +
          "Their access as a parent or guardian is untouched, because it belongs to the pupil's record.",
      );
      // The reply carries the set as it is stored, guardian's role included.
      expect(result.body.roles).toEqual(["BURSAR", "PARENT"]);
      expect((await rolesOf("teacherGuardian")).map((row) => row.role)).toEqual(["BURSAR", "PARENT"]);
    });

    it("refuses a role a school does not employ, an empty set, and a guardian", async () => {
      asLifeAdmin();
      const invented = await changeRoles(staff.courseHolder.membershipId, ["SUPERUSER"]);
      expectStatus(invented, 400);
      expect(invented.body.error).toBe(
        "Choose from the roles a school employs: School administrator, Headteacher, Bursar / accountant and Teacher.",
      );

      // `PARENT` is a role, so this is the same refusal rather than the empty one: the sender
      // chose a role, and the sentence that names the roles a school employs is the useful one.
      const guardianRole = await changeRoles(staff.courseHolder.membershipId, ["PARENT"]);
      expectStatus(guardianRole, 400);
      expect(guardianRole.body.error).toMatch(/^Choose from the roles a school employs/);

      const none = await changeRoles(staff.courseHolder.membershipId, []);
      expectStatus(none, 400);
      expect(none.body.error).toBe("Choose at least one role. An account with no roles can sign in and see nothing, which helps nobody.");

      const guardian = await changeRoles(staff.guardian.membershipId, ["TEACHER"]);
      expectStatus(guardian, 400);
      expect(guardian.body.error).toBe("That account is a parent or guardian, not a member of staff. Manage it from the pupil's record.");

      expect((await rolesOf("courseHolder")).map((row) => row.role)).toEqual(["TEACHER"]);
      expect((await rolesOf("guardian")).map((row) => row.role)).toEqual(["PARENT"]);
    });

    it("refuses to remove an account that holds a course, and names the course", async () => {
      asLifeAdmin();
      // Give Ama something to teach, through the setup route rather than by hand: a course is
      // the ordinary thing a member of staff holds, and the refusal has to be about the real
      // row rather than a fixture that only a test could produce.
      // A registration creates no year and no classes, so this block makes the three rows a
      // course is: the year it belongs to, the class, the subject — and then the assignment
      // that ties them to Ama's teacher record, which is what a removal would cascade away.
      const [year, madeClass, subject] = await inSchool(String(lifeSchool.id), async (tx) => {
        const madeYear = await tx.academicYear.create({
          data: {
            schoolId: String(lifeSchool.id),
            name: "2026/2027",
            startsOn: new Date(`${dayKey(-60)}T00:00:00.000Z`),
            endsOn: new Date(`${dayKey(300)}T00:00:00.000Z`),
            status: "ACTIVE",
          },
        });
        const madeClass = await tx.schoolClass.create({ data: { schoolId: String(lifeSchool.id), name: "Basic 1", stream: "A" } });
        const subject = await tx.subject.create({ data: { schoolId: String(lifeSchool.id), name: "Mathematics", code: "MATH" } });
        return [madeYear, madeClass, subject] as const;
      });
      await inSchool(String(lifeSchool.id), (tx) =>
        tx.classSubjectAssignment.create({
          data: {
            schoolId: String(lifeSchool.id),
            academicYearId: year.id,
            classId: madeClass.id,
            subjectId: subject.id,
            teacherProfileId: String(staff.courseHolder.teacherProfileId),
          },
        }),
      );

      const refused = await removeStaff(staff.courseHolder.membershipId, "Left the school.");
      expectStatus(refused, 409);
      expect(refused.body.error).toMatch(/^Ama Darko cannot be removed from this school: 1 course they hold\./);
      expect(refused.body.error).toMatch(/Move each course to another teacher or remove it first/);
      expect(refused.body.error).toMatch(/Pause the account instead/);
      // Nothing was deleted to make the removal possible — the course is still hers.
      const still = await inSchool(String(lifeSchool.id), (tx) =>
        tx.classSubjectAssignment.count({ where: { schoolId: String(lifeSchool.id), teacherProfileId: String(staff.courseHolder.teacherProfileId) } }),
      );
      expect(still).toBe(1);
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), id: String(staff.courseHolder.membershipId) } }))).toBe(1);
    });

    it("refuses to remove an account that recorded a pupil's consent, and counts it", async () => {
      asLifeAdmin();
      // The cheapest record that still names its writer: a pupil whose consent this member of
      // staff recorded. Every "who did it" column in the schema is a composite key back to the
      // membership with `ON DELETE RESTRICT`, so the database would refuse this deletion too —
      // the count is read first so the refusal can say what would be lost rather than
      // translating a foreign-key error into a sentence.
      const pupil = await inSchool(String(lifeSchool.id), (tx) =>
        tx.student.create({
          data: {
            schoolId: String(lifeSchool.id),
            admissionNumber: "LIFE-0001",
            fullName: "Adwoa Mensah",
            status: "ACTIVE",
            consentMethod: "SIGNED_FORM",
            consentCollectedAt: new Date(),
            consentByMembershipId: String(staff.promoted.membershipId),
          },
        }),
      );

      const refused = await removeStaff(staff.promoted.membershipId, "No longer works here.");
      expectStatus(refused, 409);
      expect(refused.body.error).toMatch(/^Kofi Mensah cannot be removed from this school: 1 pupil consent they recorded\./);
      expect(refused.body.error).toMatch(/What they wrote here is kept and still names them/);
      expect(refused.body.error).not.toMatch(/Move each course/);
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.student.count({ where: { schoolId: String(lifeSchool.id), id: pupil.id } }))).toBe(1);
    });

    it("refuses to remove a guardian, whose link to a pupil would go with them", async () => {
      asLifeAdmin();
      // A `PARENT` role on its own is not a blocker: it is a profile linked to a pupil that
      // would be cascaded away, taking the pupil's contact with it. So the link is made first,
      // the way the pupil importer makes it, and the refusal is about the real row.
      await inSchool(String(lifeSchool.id), async (tx) => {
        const profile = await tx.parentProfile.create({
          data: { schoolId: String(lifeSchool.id), membershipId: String(staff.teacherGuardian.membershipId) },
        });
        const pupil = await tx.student.create({
          data: { schoolId: String(lifeSchool.id), admissionNumber: "LIFE-0002", fullName: "Yaa Osei", status: "ACTIVE" },
        });
        await tx.studentGuardian.create({
          data: {
            schoolId: String(lifeSchool.id),
            studentId: pupil.id,
            parentProfileId: profile.id,
            relationship: "Mother",
            isPrimary: true,
          },
        });
      });

      const refused = await removeStaff(staff.teacherGuardian.membershipId, "Left the school.");
      expectStatus(refused, 409);
      expect(refused.body.error).toBe(
        "Abena Osei is also a parent or guardian of a pupil at this school, and removing the account would take the pupil's contact with it. " +
          "Remove them from the pupil's record first, or pause the account instead.",
      );
      // Still here, and still linked: nothing was unlinked to make the removal possible.
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.parentProfile.count({ where: { schoolId: String(lifeSchool.id), membershipId: String(staff.teacherGuardian.membershipId) } }))).toBe(1);
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), id: String(staff.teacherGuardian.membershipId) } }))).toBe(1);
    });

    it("refuses a reason too short to be the record, because it will be the only one", async () => {
      asLifeAdmin();
      const refused = await removeStaff(staff.mistake.membershipId, "No");
      expectStatus(refused, 400);
      // The removal's own sentence rather than the pause one: a pause is written onto a row
      // that stays in the directory, while a removal takes the row with it.
      expect(refused.body.error).toBe(
        "Say why this account is being removed, in at least 3 characters. There will be no membership row left to hold it, so the reason is the record.",
      );
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), id: String(staff.mistake.membershipId) } }))).toBe(1);
    });

    it("removes an account that never did anything, keeps the person, and frees the seat", async () => {
      asLifeAdmin();
      const seatsBefore = await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), status: "ACTIVE" } }),
      );

      const result = await removeStaff(staff.mistake.membershipId, "Created in error: this person never worked here.");
      expectStatus(result, 200);
      expect(result.body.message).toBe(
        "Yaw Owusu was removed from this school and can no longer sign in to it. They held Teacher. " +
          "Their account is kept — the audit log still names them, and they may be a member of another school.",
      );

      // The membership is gone, and with it the sign-in and the teacher record that went with
      // it — but the person is not: the account stays, because the log names it and they may
      // belong to another school.
      expect(await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), id: String(staff.mistake.membershipId) } }))).toBe(0);
      expect(await adminPrisma.user.count({ where: { email: "yaw.lifecycle@example.com" } })).toBe(1);
      const seatsAfter = await inSchool(String(lifeSchool.id), (tx) =>
        tx.schoolMembership.count({ where: { schoolId: String(lifeSchool.id), status: "ACTIVE" } }),
      );
      expect(seatsAfter).toBe(seatsBefore - 1);

      // The reason is in the log, because there is no membership row left to hold it.
      const audit = await auditOf("STAFF_MEMBERSHIP_REMOVED");
      expect(audit).toHaveLength(1);
      expect(audit[0]?.actorUserId).toBe(lifeSchool.userId);
      expect(audit[0]?.entityType).toBe("SchoolMembership");
      expect(audit[0]?.entityId).toBe(staff.mistake.membershipId);
      expect(audit[0]?.details as Json).toMatchObject({
        source: "staff_directory",
        staffName: "Yaw Owusu",
        previousRoles: "Teacher",
        reason: "Created in error: this person never worked here.",
      });

      // And the directory no longer lists them.
      const directory = await call(staffRoute.GET, get("/api/school/staff"));
      expectStatus(directory, 200);
      expect((directory.body.staff as Json[]).some((member) => member.fullName === "Yaw Owusu")).toBe(false);
    });

    it("refuses a teacher to change anybody's roles or remove anybody", async () => {
      signInAs(memberContext(
        { ...lifeSchool, userId: staff.courseHolder.userId, membershipId: staff.courseHolder.membershipId },
        ["TEACHER"],
      ));
      const roles = await changeRoles(staff.promoted.membershipId, ["BURSAR"]);
      expectStatus(roles, 403);
      expect(roles.body.error).toBe("Only a school administrator or headteacher can change staff and classes.");

      const removal = await removeStaff(staff.guardian.membershipId, "A colleague who does not run the school.");
      expectStatus(removal, 403);
      expect((await rolesOf("promoted")).map((row) => row.role).sort()).toEqual(["HEADTEACHER", "TEACHER"]);
    });

    it("refuses a membership belonging to another school", async () => {
      asLifeAdmin();
      // Built here rather than borrowed from an earlier block: an id captured in one describe
      // and used in another goes stale the moment somebody runs this one on its own.
      const elsewhere = await adminPrisma.school.create({ data: { name: "Another School Entirely", slug: "another-entirely" } });
      const stranger = await adminPrisma.user.create({ data: { fullName: "Stranger", email: "stranger@another.test", status: "ACTIVE" } });
      const foreign = await adminPrisma.schoolMembership.create({
        data: { schoolId: elsewhere.id, userId: stranger.id, status: "ACTIVE" },
      });

      const roles = await changeRoles(foreign.id, ["BURSAR"]);
      expectStatus(roles, 404);
      expect(roles.body.error).toBe("That member of staff does not belong to this school.");

      const removal = await removeStaff(foreign.id, "Not one of ours.");
      expectStatus(removal, 404);
      expect(removal.body.error).toBe("That member of staff does not belong to this school.");
    });
  });
});
