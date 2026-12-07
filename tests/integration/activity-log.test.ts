import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { AuthContext } from "@/lib/auth/context";
import { isPrismaClientGenerated, startAppDatabase, type AppDatabase } from "../helpers/app-database";

/**
 * Reads the audit trail the write paths already produce.
 *
 * Twelve route handlers write `SchoolAuditLog` rows inside the same transaction
 * as the change they record, and the platform status route writes
 * `PlatformAuditLog`. This suite drives the reader that was missing: the service
 * behind `/dashboard/activity` and `/platform/activity`, and the CSV export
 * routes as real handlers, against a migrated PostgreSQL endpoint.
 *
 * What it insists on:
 * - the log is scoped to the caller's own school, and another tenant's rows are
 *   invisible even though they live in the same database;
 * - only leadership may read it, and a refusal writes nothing;
 * - a download is itself recorded, and the file it produces does not claim to
 *   contain its own record;
 * - stored `details` are rendered, not echoed: money as GH₵, dates in Ghana
 *   form, a credential as "Withheld", a long comment truncated.
 *
 * Fixtures are written with the harness's own client rather than by replaying
 * every route, because `write-paths.test.ts` already proves those writes happen;
 * here the interesting object is the log they leave behind. The session is faked
 * for the same reason as in that suite, and row-level security is inert in this
 * harness — see `tests/helpers/app-database.ts` — so isolation below is the
 * application's `schoolId` scoping, which is what the routes actually rely on.
 */

const identity = vi.hoisted(() => ({
  school: null as unknown,
  session: null as unknown,
}));

vi.mock("@/lib/auth/context", () => ({
  getAuthContext: async (): Promise<AuthContext | null> => identity.school as AuthContext | null,
}));

// The platform export route authenticates through `auth()` directly, the way the
// other platform route does, so the session is replaced here too.
vi.mock("@/lib/auth", () => ({
  auth: async () => identity.session as { user?: unknown } | null,
}));

const ORIGIN = "http://localhost:3000";

/** Hours before `now`, so no assertion depends on the wall clock. */
const now = Date.now();
const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000);
const utcDayKey = (value: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(value);

const TEACHER_COMMENT = "A careful pupil who checks her work. ".repeat(12);
const BURSAR_RECEIPT = "RCP-A-0001";
const OTHER_SCHOOL_RECEIPT = "RCP-B-9999";
const STORED_DIGEST = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO7ZBpDLy.NyYf.XuLqQ5tH8sQ6nJ5vWy";

type Json = Record<string, unknown>;
type CallResult = { status: number; text: string; headers: Headers };

function getRequest(pathname: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: "GET", headers: { origin: ORIGIN, ...headers } });
}

async function call(handler: (request: Request) => Promise<Response>, request: Request): Promise<CallResult> {
  const response = await handler(request);
  return { status: response.status, text: await response.text(), headers: response.headers };
}

function occurrences(haystack: string, needle: string) {
  return haystack.split(needle).length - 1;
}

function expectStatus(result: CallResult, expected: number) {
  expect(result.status, `route answered ${result.status} with ${result.text.slice(0, 300)}`).toBe(expected);
}

const runSuite = isPrismaClientGenerated();

describe.skipIf(!runSuite)("the activity log, read back from the database", () => {
  let database: AppDatabase;
  let adminPrisma: PrismaClient;

  let activityService: typeof import("@/server/services/activity-log");
  let schoolExportRoute: typeof import("@/app/api/school/activity/export/route");
  let platformExportRoute: typeof import("@/app/api/platform/activity/export/route");

  const schoolA: Json = {};
  const schoolB: Json = {};
  const schoolC: Json = {};
  const platform: Json = {};

  async function createSchool(name: string, slug: string, staff: Array<{ key: string; fullName: string; email: string; roles: string[] }>) {
    const school = await adminPrisma.school.create({ data: { name, slug, status: "ACTIVE" }, select: { id: true, name: true, slug: true } });
    for (const member of staff) {
      const user = await adminPrisma.user.create({
        data: { fullName: member.fullName, email: member.email, status: "ACTIVE", passwordHash: STORED_DIGEST },
        select: { id: true, fullName: true, email: true },
      });
      const membership = await adminPrisma.schoolMembership.create({
        data: { schoolId: school.id, userId: user.id, status: "ACTIVE" },
        select: { id: true },
      });
      for (const role of member.roles) {
        await adminPrisma.schoolMembershipRole.create({ data: { schoolId: school.id, membershipId: membership.id, role: role as never } });
      }
      (school as Json)[`${member.key}UserId`] = user.id;
      (school as Json)[`${member.key}Name`] = user.fullName;
      (school as Json)[`${member.key}Email`] = user.email;
      (school as Json)[`${member.key}MembershipId`] = membership.id;
    }
    return school as Json;
  }

  function schoolContext(of: Json, person: string, roles: string[]) {
    return {
      kind: "school",
      userId: of[`${person}UserId`],
      schoolId: of.id,
      schoolName: of.name,
      slug: of.slug,
      membershipId: of[`${person}MembershipId`],
      roles,
      isDemo: false,
    } as unknown as AuthContext;
  }

  const filtersFrom = (input: Record<string, string | number | null | undefined>) =>
    activityService.normalizeActivityFilters(input).filters;

  function readLog(schoolId: string, input: Record<string, string | number | null | undefined> = {}) {
    return activityService.getActivityLogWorkspace({ schoolId, filters: filtersFrom(input) });
  }

  beforeAll(async () => {
    database = await startAppDatabase();
    process.env.DATABASE_URL = database.url;

    const { PrismaClient: Client } = await import("@prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    adminPrisma = new Client({ adapter: new PrismaPg({ connectionString: database.url }) });

    activityService = await import("@/server/services/activity-log");
    schoolExportRoute = await import("@/app/api/school/activity/export/route");
    platformExportRoute = await import("@/app/api/platform/activity/export/route");

    Object.assign(
      schoolA,
      await createSchool("Akropong Presbyterian Basic", "akropong-log", [
        { key: "head", fullName: "Mrs Eleanor Addo", email: "eleanor.head@example.com", roles: ["SCHOOL_ADMIN", "HEADTEACHER"] },
        { key: "bursar", fullName: "Kwesi Appiah", email: "kwesi.bursar@example.com", roles: ["BURSAR"] },
        { key: "teacher", fullName: "Akosua Mensah", email: "akosua.teacher@example.com", roles: ["TEACHER"] },
      ]),
    );
    Object.assign(
      schoolB,
      await createSchool("Other Community School", "other-log", [
        { key: "head", fullName: "Yaw Boateng", email: "yaw.head@example.com", roles: ["SCHOOL_ADMIN"] },
      ]),
    );
    Object.assign(schoolC, await createSchool("Paging Test School", "paging-log", []));
    Object.assign(
      platform,
      await adminPrisma.user.create({
        data: { fullName: "Platform Operator", email: "operator@example.com", status: "ACTIVE", passwordHash: STORED_DIGEST },
        select: { id: true, fullName: true, email: true },
      }),
    );
    await adminPrisma.platformRoleAssignment.create({ data: { userId: String(platform.id), role: "SUPER_ADMIN" } });

    // School A: one row per area, an action this build does not recognise, a
    // credential that must not be echoed, and a comment long enough to truncate.
    const rows: Array<{ action: string; entityType: string; actorUserId: string | null; createdAt: Date; entityId?: string; details?: Json }> = [
      { action: "STUDENT_CREATED", entityType: "Student", actorUserId: String(schoolA.headUserId), createdAt: at(240), entityId: randomUUID(), details: { source: "student_management", guardiansLinked: 2 } },
      { action: "LEGACY_IMPORT_RAN", entityType: "Student", actorUserId: null, createdAt: at(216), details: { rowCount: 12 } },
      { action: "ATTENDANCE_MARKS_SAVED", entityType: "AttendanceSession", actorUserId: String(schoolA.teacherUserId), createdAt: at(192), entityId: randomUUID(), details: { attendanceDate: utcDayKey(at(192)), presentCount: 18, absentCount: 2 } },
      { action: "FEE_PAYMENT_RECORDED", entityType: "FeePayment", actorUserId: String(schoolA.bursarUserId), createdAt: at(120), entityId: randomUUID(), details: { amount: 250, method: "CASH", receiptNumber: BURSAR_RECEIPT } },
      { action: "STUDENT_PROFILE_UPDATED", entityType: "Student", actorUserId: String(schoolA.headUserId), createdAt: at(96), entityId: randomUUID(), details: { passwordHash: STORED_DIGEST, noteProvided: true } },
      { action: "FEE_PAYMENT_REVERSED", entityType: "FeePayment", actorUserId: String(schoolA.headUserId), createdAt: at(72), entityId: randomUUID(), details: { amount: 250, reasonLength: 42 } },
      { action: "TERM_RESULT_COMMENTS_SAVED", entityType: "TermResultFinalizationEntry", actorUserId: String(schoolA.headUserId), createdAt: at(48), entityId: randomUUID(), details: { teacherComment: TEACHER_COMMENT } },
      { action: "TERM_RESULTS_PUBLISHED", entityType: "TermResultFinalization", actorUserId: String(schoolA.headUserId), createdAt: at(6), entityId: randomUUID(), details: { studentCount: 24 } },
      { action: "REPORT_CARD_EXPORTED", entityType: "Student", actorUserId: String(schoolA.teacherUserId), createdAt: at(1), entityId: randomUUID(), details: { source: "report_cards" } },
    ];
    for (const row of rows) {
      await adminPrisma.schoolAuditLog.create({
        data: { schoolId: String(schoolA.id), ...row, details: row.details as never },
      });
    }

    // School B: the row that must never appear in school A's log or download.
    await adminPrisma.schoolAuditLog.create({
      data: {
        schoolId: String(schoolB.id),
        actorUserId: String(schoolB.headUserId),
        action: "FEE_PAYMENT_RECORDED",
        entityType: "FeePayment",
        createdAt: at(30),
        details: { amount: 900, receiptNumber: OTHER_SCHOOL_RECEIPT },
      },
    });

    // School C: more entries than one screen holds, newest first.
    await adminPrisma.schoolAuditLog.createMany({
      data: Array.from({ length: 45 }, (_, index) => ({
        schoolId: String(schoolC.id),
        actorUserId: null,
        action: "ATTENDANCE_MARKS_SAVED",
        entityType: "AttendanceSession" as const,
        entityId: `session-${index}`,
        createdAt: new Date(now - index * 60_000),
      })),
    });

    // Platform log: two Super Admin actions about two different schools.
    await adminPrisma.platformAuditLog.create({
      data: {
        actorUserId: String(platform.id),
        action: "SCHOOL_SUSPENDED",
        entityType: "School",
        entityId: String(schoolB.id),
        createdAt: at(20),
        details: { status: "SUSPENDED" },
      },
    });
    await adminPrisma.platformAuditLog.create({
      data: {
        actorUserId: String(platform.id),
        action: "SCHOOL_ACTIVATED",
        entityType: "School",
        entityId: String(schoolA.id),
        createdAt: at(10),
        details: { status: "ACTIVE" },
      },
    });
  }, 240_000);

  beforeEach(() => {
    identity.school = schoolContext(schoolA, "head", ["SCHOOL_ADMIN", "HEADTEACHER"]);
    identity.session = { user: { id: platform.id, email: platform.email, name: platform.fullName, isPlatformAdmin: true, mustChangePassword: false } };
  });

  afterAll(async () => {
    await adminPrisma?.$disconnect();
    await database?.close();
  });

  describe("filter normalisation", () => {
    it("ignores an area it does not know and says so", () => {
      const { filters, message } = activityService.normalizeActivityFilters({ group: "gossip" });
      expect(filters.group).toBeNull();
      expect(message).toMatch(/not a recognised area/i);
    });

    it("swaps a date range that was entered backwards, and says so", () => {
      const { filters, message } = activityService.normalizeActivityFilters({ from: "2026-05-10", to: "2026-05-01" });
      expect(filters.from).toBe("2026-05-01");
      expect(filters.to).toBe("2026-05-10");
      expect(message).toMatch(/swapped/i);
    });

    it("drops values it cannot use instead of passing them to the database", () => {
      const { filters, message } = activityService.normalizeActivityFilters({
        from: "10/05/2026",
        to: "not-a-date",
        actorUserId: "12345",
        entityType: "Student; DROP TABLE",
        page: "-4",
        query: ` ${"x".repeat(180)} `,
      });
      expect(filters.from).toBe("");
      expect(filters.to).toBe("");
      expect(filters.actorUserId).toBe("");
      expect(filters.entityType).toBe("");
      expect(filters.page).toBe(1);
      expect(filters.query).toHaveLength(100);
      expect(message).toMatch(/YYYY-MM-DD/);
      expect(message).toMatch(/could not be identified/i);
    });

    it("takes repeated query-string values as one, and rounds a fractional page down", () => {
      expect(activityService.normalizeActivityFilters({ group: ["fees", "results"] }).filters.group).toBe("fees");
      expect(activityService.normalizeActivityFilters({ page: 3.9 }).filters.page).toBe(3);
      expect(activityService.normalizeActivityFilters({}).filters.page).toBe(1);
    });

    it("describes the filters in one sentence for the file header", () => {
      expect(activityService.describeActivityFilters(filtersFrom({}))).toBe("no filters — the whole log");
      const described = activityService.describeActivityFilters(filtersFrom({ group: "fees", from: "2026-05-01", query: "kwesi" }));
      expect(described).toContain("Fees & payments");
      expect(described).toContain("matching “kwesi”");
      expect(described).toContain("from 2026-05-01 to today");
    });
  });

  describe("the school log on screen", () => {
    it("returns this school's entries, newest first", async () => {
      const data = await readLog(String(schoolA.id));

      expect(data.total).toBe(9);
      expect(data.unfilteredTotal).toBe(9);
      expect(data.entries.map((entry) => entry.action)).toEqual([
        "REPORT_CARD_EXPORTED",
        "TERM_RESULTS_PUBLISHED",
        "TERM_RESULT_COMMENTS_SAVED",
        "FEE_PAYMENT_REVERSED",
        "STUDENT_PROFILE_UPDATED",
        "FEE_PAYMENT_RECORDED",
        "ATTENDANCE_MARKS_SAVED",
        "LEGACY_IMPORT_RAN",
        "STUDENT_CREATED",
      ]);
      expect(data.entries[0]?.actorName).toBe("Akosua Mensah");
      expect(data.entries[0]?.actorEmail).toBe("akosua.teacher@example.com");
      expect(data.entries[0]?.actionLabel).toBe("Report card downloaded");
      expect(data.entries[0]?.groupLabel).toBe("Downloads & exports");
    });

    it("renders stored details rather than echoing them", async () => {
      const data = await readLog(String(schoolA.id));
      const payment = data.entries.find((entry) => entry.action === "FEE_PAYMENT_RECORDED");
      const rendered = Object.fromEntries((payment?.details ?? []).map((detail) => [detail.label, detail.value]));

      expect(rendered["Amount"]).toBe("GH₵250.00");
      expect(rendered["Receipt number"]).toBe(BURSAR_RECEIPT);
      expect(rendered["Method"]).toBe("CASH");

      const register = data.entries.find((entry) => entry.action === "ATTENDANCE_MARKS_SAVED");
      const registerDetails = Object.fromEntries((register?.details ?? []).map((detail) => [detail.label, detail.value]));
      expect(registerDetails["Attendance date"]).toBe(
        new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Accra", day: "2-digit", month: "2-digit", year: "numeric" }).format(at(192)),
      );
    });

    it("withholds a credential a handler should never have written", async () => {
      const data = await readLog(String(schoolA.id));
      const entry = data.entries.find((row) => row.action === "STUDENT_PROFILE_UPDATED");
      const rendered = Object.fromEntries((entry?.details ?? []).map((detail) => [detail.label, detail.value]));

      expect(rendered["Password hash"]).toBe("Withheld");
      expect(rendered["Note provided"]).toBe("Yes");
      expect(JSON.stringify(data.entries)).not.toContain(STORED_DIGEST);
    });

    it("truncates a long comment instead of pushing the list around", async () => {
      const data = await readLog(String(schoolA.id));
      const entry = data.entries.find((row) => row.action === "TERM_RESULT_COMMENTS_SAVED");
      const comment = entry?.details.find((detail) => detail.label === "Teacher comment")?.value ?? "";

      expect(TEACHER_COMMENT.length).toBeGreaterThan(comment.length);
      expect(comment.endsWith("…")).toBe(true);
      expect(TEACHER_COMMENT.startsWith(comment.slice(0, 40))).toBe(true);
    });

    it("shows an action this build does not recognise, and flags it", async () => {
      const data = await readLog(String(schoolA.id));
      const unknown = data.entries.find((entry) => entry.action === "LEGACY_IMPORT_RAN");

      expect(unknown?.known).toBe(false);
      expect(unknown?.group).toBeNull();
      expect(unknown?.groupLabel).toBe("Unclassified");
      expect(unknown?.actionLabel).toBe("Legacy import ran");
      expect(unknown?.actorName).toBeNull();
      expect(data.message).toMatch(/does not recognise/i);
    });

    it("counts the areas and names the staff who made changes", async () => {
      const data = await readLog(String(schoolA.id));

      const counts = Object.fromEntries(data.groups.map((group) => [group.group, group.count]));
      expect(counts).toMatchObject({ students: 2, attendance: 1, fees: 2, results: 2, exports: 1 });
      // Areas with nothing in them are not offered as filters.
      expect(counts["setup"]).toBeUndefined();
      expect(data.actors.map((actor) => actor.label)).toEqual(["Akosua Mensah", "Kwesi Appiah", "Mrs Eleanor Addo"]);
      expect(data.entityTypes.map((entry) => entry.label)).toContain("Payment receipt");
      expect(data.range.oldestAt).not.toBeNull();
      expect(new Date(data.range.newestAt!).getTime()).toBeGreaterThan(new Date(data.range.oldestAt!).getTime());
    });

    it("narrows by area, record type, person and text", async () => {
      const fees = await readLog(String(schoolA.id), { group: "fees" });
      expect(fees.total).toBe(2);
      expect(fees.entries.every((entry) => entry.group === "fees")).toBe(true);

      const receipts = await readLog(String(schoolA.id), { entityType: "FeePayment" });
      expect(receipts.entries.map((entry) => entry.action)).toEqual(["FEE_PAYMENT_REVERSED", "FEE_PAYMENT_RECORDED"]);

      const byHead = await readLog(String(schoolA.id), { actorUserId: String(schoolA.headUserId) });
      expect(byHead.total).toBe(5);
      expect(byHead.entries.every((entry) => entry.actorName === "Mrs Eleanor Addo")).toBe(true);

      const byName = await readLog(String(schoolA.id), { query: "kwesi" });
      expect(byName.total).toBe(1);
      expect(byName.entries[0]?.action).toBe("FEE_PAYMENT_RECORDED");

      const byAction = await readLog(String(schoolA.id), { action: "TERM_RESULTS_PUBLISHED" });
      expect(byAction.total).toBe(1);
    });

    it("treats the end of a date range as part of the range", async () => {
      const range = await readLog(String(schoolA.id), { from: utcDayKey(at(120)), to: utcDayKey(at(72)) });
      expect(range.entries.map((entry) => entry.action)).toEqual([
        "FEE_PAYMENT_REVERSED",
        "STUDENT_PROFILE_UPDATED",
        "FEE_PAYMENT_RECORDED",
      ]);

      const nothing = await readLog(String(schoolA.id), { from: utcDayKey(at(-48)) });
      expect(nothing.total).toBe(0);
      expect(nothing.entries).toEqual([]);
      // Facets still describe the whole log, so the filters can be widened again.
      expect(nothing.unfilteredTotal).toBe(9);
      expect(nothing.actors.length).toBe(3);
    });

    it("never reads another school's log", async () => {
      const theirs = await readLog(String(schoolB.id));
      expect(theirs.total).toBe(1);
      expect(theirs.entries[0]?.actorName).toBe("Yaw Boateng");

      const ours = await readLog(String(schoolA.id), { query: OTHER_SCHOOL_RECEIPT });
      expect(ours.total).toBe(0);
    });

    it("pages through more entries than one screen holds", async () => {
      const first = await readLog(String(schoolC.id));
      expect(first.total).toBe(45);
      expect(first.pageSize).toBe(40);
      expect(first.totalPages).toBe(2);
      expect(first.entries).toHaveLength(40);
      expect(first.entries[0]?.entityId).toBe("session-0");

      const second = await readLog(String(schoolC.id), { page: 2 });
      expect(second.page).toBe(2);
      expect(second.entries).toHaveLength(5);
      expect(second.entries[0]?.entityId).toBe("session-40");
    });
  });

  describe("the CSV download, driven through the route handler", () => {
    it("refuses a cross-origin request", async () => {
      const result = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export", { origin: "https://evil.example" }));
      expectStatus(result, 403);
      expect(result.text).toMatch(/cross-origin/i);
    });

    it("refuses an anonymous request", async () => {
      identity.school = null;
      const result = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export"));
      expectStatus(result, 401);
    });

    it("is for leadership only, and a refusal records nothing", async () => {
      const before = await adminPrisma.schoolAuditLog.count({ where: { schoolId: String(schoolA.id), action: "ACTIVITY_LOG_EXPORTED" } });

      identity.school = schoolContext(schoolA, "teacher", ["TEACHER"]);
      const asTeacher = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export"));
      expectStatus(asTeacher, 403);
      expect(asTeacher.text).toMatch(/leadership/i);

      identity.school = schoolContext(schoolA, "bursar", ["BURSAR"]);
      const asBursar = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export"));
      expectStatus(asBursar, 403);

      const after = await adminPrisma.schoolAuditLog.count({ where: { schoolId: String(schoolA.id), action: "ACTIVITY_LOG_EXPORTED" } });
      expect(after).toBe(before);
    });

    it("serves school leadership a CSV of the filtered log", async () => {
      const result = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export"));
      expectStatus(result, 200);
      expect(result.headers.get("content-type")).toMatch(/text\/csv/);
      expect(result.headers.get("content-disposition")).toMatch(/attachment; filename="schooldesk-activity-log-/);
      expect(result.headers.get("cache-control")).toMatch(/no-store/);

      expect(result.text).toContain("Activity log — Akropong Presbyterian Basic");
      expect(result.text).toContain("When (Ghana time)");
      expect(result.text).toContain("Payment recorded");
      expect(result.text).toContain("GH₵250.00");
      expect(result.text).toContain("Mrs Eleanor Addo");
      expect(result.text).toContain("Withheld");
      expect(result.text).toContain("Legacy import ran");
      expect(result.text).toContain("Rows matching the filters\",\"9");
      // Another tenant's row is in the same database and must not be in this file.
      expect(result.text).not.toContain(OTHER_SCHOOL_RECEIPT);
      expect(result.text).not.toContain("Other Community School");
    });

    it("carries the filters into the file", async () => {
      const fees = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export?group=fees"));
      expectStatus(fees, 200);
      expect(fees.text).toContain("area Fees & payments");
      expect(fees.text).toContain("Payment recorded");
      expect(fees.text).not.toContain("Attendance register saved");

      const empty = await call(schoolExportRoute.GET, getRequest(`/api/school/activity/export?from=${utcDayKey(at(-48))}`));
      expectStatus(empty, 200);
      expect(empty.text).toContain('"Rows in this file","0"');
    });

    it("records the download, and the file does not contain its own record", async () => {
      const first = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export?group=exports"));
      expectStatus(first, 200);
      const downloadsInFirstFile = occurrences(first.text, "Activity log downloaded");
      expect(downloadsInFirstFile).toBeGreaterThan(0);

      // Exactly one more download entry appears in the next file: the one this
      // request wrote after its own contents were assembled. Its own record is
      // therefore in the log, but never in the file it produced.
      const second = await call(schoolExportRoute.GET, getRequest("/api/school/activity/export?group=exports"));
      expectStatus(second, 200);
      expect(occurrences(second.text, "Activity log downloaded")).toBe(downloadsInFirstFile + 1);

      const written = await adminPrisma.schoolAuditLog.findMany({
        where: { schoolId: String(schoolA.id), action: "ACTIVITY_LOG_EXPORTED" },
        select: { entityType: true, actorUserId: true, details: true },
      });
      const thisDownload = written.find((row) => (row.details as Json).recordType === "exports");
      expect(thisDownload, `no export row recorded the area filter: ${JSON.stringify(written)}`).toBeDefined();
      expect(thisDownload?.entityType).toBe("ActivityLog");
      expect(thisDownload?.actorUserId).toBe(schoolA.headUserId);
      expect(thisDownload?.details as Json).toMatchObject({ recordType: "exports", truncated: false, source: "activity_log" });
    });
  });

  describe("the platform log", () => {
    it("names the school each entry is about", async () => {
      const data = await activityService.getPlatformActivityWorkspace({
        userId: String(platform.id),
        filters: filtersFrom({}),
      });

      expect(data.total).toBe(2);
      expect(data.entries[0]?.action).toBe("SCHOOL_ACTIVATED");
      expect(data.entries[0]?.subjectLabel).toBe("Akropong Presbyterian Basic (akropong-log)");
      expect(data.entries[1]?.subjectLabel).toBe("Other Community School (other-log)");
      expect(data.actors.map((actor) => actor.label)).toEqual(["Platform Operator"]);
    });

    it("refuses a school session", async () => {
      identity.session = { user: { id: schoolA.headUserId, email: schoolA.headEmail, isPlatformAdmin: false, mustChangePassword: false } };
      const result = await call(platformExportRoute.GET, getRequest("/api/platform/activity/export"));
      expectStatus(result, 403);
      expect(result.text).toMatch(/platform administrator/i);
    });

    it("serves a Super Admin the platform CSV and records the download", async () => {
      const before = await adminPrisma.platformAuditLog.count({ where: { action: "PLATFORM_ACTIVITY_LOG_EXPORTED" } });
      const result = await call(platformExportRoute.GET, getRequest("/api/platform/activity/export"));
      expectStatus(result, 200);
      expect(result.headers.get("content-type")).toMatch(/text\/csv/);
      expect(result.text).toContain("System activity — SchoolDesk platform");
      expect(result.text).toContain("School access paused");
      expect(result.text).toContain("Other Community School (other-log)");
      expect(result.text).not.toContain("Activity log downloaded");

      const after = await adminPrisma.platformAuditLog.count({ where: { action: "PLATFORM_ACTIVITY_LOG_EXPORTED" } });
      expect(after).toBe(before + 1);

      const second = await call(platformExportRoute.GET, getRequest("/api/platform/activity/export"));
      expect(second.text).toContain("System activity downloaded");
    });

    it("cannot be read by a Super Admin grant that no longer exists", async () => {
      await adminPrisma.platformRoleAssignment.deleteMany({ where: { userId: String(platform.id) } });
      await expect(activityService.getPlatformActivityExport({ userId: String(platform.id), filters: filtersFrom({}) })).rejects.toThrow(
        /Platform administrator access is required/,
      );
      await adminPrisma.platformRoleAssignment.create({ data: { userId: String(platform.id), role: "SUPER_ADMIN" } });
    });
  });
});
