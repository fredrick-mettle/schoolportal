import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { compare, hash } from "bcryptjs";
import type { PrismaClient } from "@prisma/client";
import { MAX_SOURCE_ATTEMPTS } from "@/lib/auth/rate-limit";
import { isPrismaClientGenerated, startAppDatabase, type AppDatabase } from "../helpers/app-database";

/**
 * One hook into bcrypt, so a test can move a stored password *while* the service
 * is hashing a new one. `vi.spyOn` cannot do this — bcryptjs is a real ES module
 * and its exports are not configurable — so the module is wrapped instead, and
 * everything but `hash` stays exactly as shipped. The hook is only ever set by
 * the test that needs the race.
 */
const bcryptHook = vi.hoisted(() => ({ beforeHash: null as null | (() => Promise<void>) }));

vi.mock("bcryptjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bcryptjs")>();
  return {
    ...actual,
    hash: (async (password: string, salt: string | number) => {
      await bcryptHook.beforeHash?.();
      return actual.hash(password, salt);
    }) as typeof actual.hash,
  };
});

/**
 * Password recovery, driven end to end against a migrated PostgreSQL endpoint.
 *
 * Before this there was no way back into an account whose password was unknown:
 * `POST /api/account/password` changes a password you already know, and
 * `mustChangePassword` only forces that change at first sign-in. This suite
 * covers what recovery has to get right, in the order an operator meets it:
 *
 * - asking for a link writes a single-use token, records the message in the
 *   outbox, and *never* returns the token to the caller;
 * - an address that does not exist, is disabled, or never had a password is
 *   indistinguishable from one that does, in the response, in the database, and
 *   in the log;
 * - issuing a second link cancels the first, because the schema allows one
 *   outstanding token per person;
 * - confirming changes the password, clears the first-login flag, consumes the
 *   token, lifts the sign-in throttle, and records the event in every workspace
 *   the person belongs to (or in the platform log when they belong to none);
 * - a used, expired, revoked, or foreign token cannot be used again, and a
 *   password that changed underneath the link refuses to be overwritten;
 * - the HTTP routes answer a weak password without consuming the link, refuse
 *   cross-origin callers, and throttle a guessing attacker.
 *
 * Row-level security is inert in this harness (see
 * `tests/helpers/app-database.ts`): the endpoint is a superuser, and neither
 * `PasswordResetToken` nor `NotificationOutbox` is tenant-scoped, since an
 * account's recovery is not a school's business. What is asserted here is the
 * application's own behaviour.
 */

const ORIGIN = "http://localhost:3000";
const FIXTURE_PASSWORD = "Old-Password-2025";
const NEW_PASSWORD = "New-Password-2026";
const OTHER_PASSWORD = "Another-Password-1";

type Json = Record<string, unknown>;

/** The reveal route authenticates through `auth()`, so the session is replaced here. */
const identity = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("@/lib/auth", () => ({
  auth: async (): Promise<{ user?: unknown } | null> => identity.session as { user?: unknown } | null,
}));

const runSuite = isPrismaClientGenerated();

describe.skipIf(!runSuite)("password recovery, end to end", () => {
  let database: AppDatabase;
  let adminPrisma: PrismaClient;

  let service: typeof import("@/server/services/password-reset");
  let tokens: typeof import("@/lib/auth/reset-token");
  let requestRoute: typeof import("@/app/api/auth/password-reset/request/route");
  let confirmRoute: typeof import("@/app/api/auth/password-reset/confirm/route");
  let outbox: typeof import("@/server/services/notification-outbox");
  let revealRoute: typeof import("@/app/api/platform/notifications/[notificationId]/link/route");

  const schoolA: Json = {};
  const schoolB: Json = {};
  const people: Record<string, { id: string; email: string; fullName: string }> = {};

  /** Everything the routes and services write to stdout/stderr during a test. */
  let logs: string[] = [];

  function captureLogs() {
    logs = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((value) => (value instanceof Error ? value.message : String(value))).join(" "));
      });
    }
  }

  async function createPerson(key: string, fullName: string, email: string, options: { status?: "ACTIVE" | "DISABLED"; passwordHash?: string | null } = {}) {
    const user = await adminPrisma.user.create({
      data: {
        fullName,
        email,
        status: options.status ?? "ACTIVE",
        passwordHash: options.passwordHash === undefined ? fixtureHash : options.passwordHash,
      },
      select: { id: true, email: true, fullName: true },
    });
    people[key] = { ...user, email: user.email ?? email };
    return people[key];
  }

  async function addMembership(school: Json, userId: string, roles: string[]) {
    const membership = await adminPrisma.schoolMembership.create({
      data: { schoolId: String(school.id), userId, status: "ACTIVE" },
      select: { id: true },
    });
    for (const role of roles) {
      await adminPrisma.schoolMembershipRole.create({ data: { schoolId: String(school.id), membershipId: membership.id, role: role as never } });
    }
    return membership;
  }

  let fixtureHash: string;

  /**
   * The token the service just issued, read back the way an operator would: from
   * the outbox. The routes deliberately never return it, so a test that wants to
   * use one has to prove the outbox holds a usable link.
   */
  async function issuedTokenFor(email: string, index = 0) {
    const rows = await adminPrisma.notificationOutbox.findMany({
      where: { recipient: email, kind: "PASSWORD_RESET" },
      orderBy: { createdAt: "desc" },
      select: { id: true, link: true, body: true, status: true },
    });
    const row = rows[index];
    if (!row?.link) throw new Error(`no recorded reset link for ${email}`);
    const url = new URL(row.link, ORIGIN);
    const token = tokens.sanitizeResetToken(url.searchParams.get("token"));
    if (!token) throw new Error(`recorded link is not a usable token: ${row.link}`);
    return { token, row };
  }

  /**
   * Ages a link out. `createdAt` moves with it, because the schema requires
   * `expiresAt` to be after the row was created — a token cannot be born expired.
   */
  async function expireToken(token: string) {
    const createdAt = new Date(Date.now() - 2 * 3_600_000);
    const expiresAt = new Date(Date.now() - 3_600_000);
    await adminPrisma.$executeRaw`
      UPDATE "PasswordResetToken"
      SET "createdAt" = ${createdAt}, "expiresAt" = ${expiresAt}
      WHERE "tokenHash" = ${tokens.hashResetToken(token)}
    `;
  }

  function postRequest(pathname: string, body: unknown, headers: Record<string, string> = {}) {
    return new Request(`${ORIGIN}${pathname}`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  async function call(handler: (request: Request) => Promise<Response>, request: Request) {
    const response = await handler(request);
    return { status: response.status, text: await response.text(), headers: response.headers };
  }

  /** For the one route here that takes a path parameter, as Next.js passes it. */
  async function callWith<C>(handler: (request: Request, context: C) => Promise<Response>, request: Request, context: C) {
    const response = await handler(request, context);
    return { status: response.status, text: await response.text(), headers: response.headers };
  }

  beforeAll(async () => {
    captureLogs();
    database = await startAppDatabase();
    process.env.DATABASE_URL = database.url;
    // The default deployment: no provider, no absolute base URL.
    delete process.env.PASSWORD_RESET_BASE_URL;
    delete process.env.AUTH_URL;
    delete process.env.NOTIFICATION_PROVIDER;

    const { PrismaClient: Client } = await import("@prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    adminPrisma = new Client({ adapter: new PrismaPg({ connectionString: database.url }) });

    service = await import("@/server/services/password-reset");
    tokens = await import("@/lib/auth/reset-token");
    requestRoute = await import("@/app/api/auth/password-reset/request/route");
    confirmRoute = await import("@/app/api/auth/password-reset/confirm/route");
    outbox = await import("@/server/services/notification-outbox");
    revealRoute = await import("@/app/api/platform/notifications/[notificationId]/link/route");

    fixtureHash = await hash(FIXTURE_PASSWORD, 10);

    Object.assign(
      schoolA,
      await adminPrisma.school.create({ data: { name: "Akropong Presbyterian Basic", slug: "akropong-reset", status: "ACTIVE" }, select: { id: true, name: true, slug: true } }),
    );
    Object.assign(
      schoolB,
      await adminPrisma.school.create({ data: { name: "Other Community School", slug: "other-reset", status: "ACTIVE" }, select: { id: true, name: true, slug: true } }),
    );

    await createPerson("head", "Mrs Eleanor Addo", "eleanor.head@akropong.test");
    await createPerson("teacher", "Akosua Mensah", "akosua.teacher@akropong.test");
    await createPerson("disabled", "Kwesi Appiah", "kwesi.disabled@akropong.test", { status: "DISABLED" });
    await createPerson("invited", "Invited Guardian", "invited.guardian@akropong.test", { passwordHash: null });
    await createPerson("operator", "Platform Operator", "operator@akropong.test");

    await addMembership(schoolA, String(people.head.id), ["SCHOOL_ADMIN", "HEADTEACHER"]);
    // The teacher belongs to two workspaces, so recovery must be recorded twice.
    await addMembership(schoolA, String(people.teacher.id), ["TEACHER"]);
    await addMembership(schoolB, String(people.teacher.id), ["TEACHER"]);
    // A suspended membership must not receive an entry.
    const suspended = await addMembership(schoolB, String(people.head.id), ["TEACHER"]);
    await adminPrisma.schoolMembership.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
    await adminPrisma.platformRoleAssignment.create({ data: { userId: String(people.operator.id), role: "SUPER_ADMIN" } });
  });

  beforeEach(async () => {
    logs = [];
    await adminPrisma.passwordResetToken.deleteMany({});
    await adminPrisma.notificationOutbox.deleteMany({});
    await adminPrisma.rateLimitBucket.deleteMany({});
    await adminPrisma.schoolAuditLog.deleteMany({});
    await adminPrisma.platformAuditLog.deleteMany({});
    // Everyone who can sign in goes back to the fixture password. The invited
    // guardian keeps a null hash on purpose: recovery must refuse an account that
    // was never given a password, because its administrator sets the first one.
    await adminPrisma.user.updateMany({
      where: { status: "ACTIVE", email: { not: String(people.invited.email) } },
      data: { passwordHash: fixtureHash, mustChangePassword: false },
    });
    await adminPrisma.user.update({ where: { id: people.invited.id }, data: { passwordHash: null } });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await adminPrisma?.$disconnect();
    await database?.close();
  });

  describe("asking for a link", () => {
    it("records the message and keeps the token out of the response and the log", async () => {
      const result = await service.requestPasswordReset("akosua.teacher@akropong.test");

      expect(result.issued).toBe(true);
      expect(result.delivery).toEqual({ status: "RECORDED", provider: "record-only" });

      const { token, row } = await issuedTokenFor("akosua.teacher@akropong.test");
      expect(row.status).toBe("RECORDED");
      expect(row.body).toContain("Choose a new one within 60 minutes");
      // No provider is configured, so the body says so instead of promising email.
      expect(row.body).toContain("no messaging provider connected");
      expect(row.body).toContain("Akosua Mensah");

      const stored = await adminPrisma.passwordResetToken.findFirst({ where: { userId: String(people.teacher.id) } });
      expect(stored).toBeTruthy();
      expect(stored?.tokenHash).toBe(tokens.hashResetToken(token));
      expect(stored?.tokenHash).not.toContain(token);
      expect(stored?.consumedAt).toBeNull();
      expect(stored?.revokedAt).toBeNull();
      expect(stored?.expiresAt.getTime()).toBeGreaterThan(Date.now());

      // The link is root-relative by default, so a poisoned Host header cannot
      // turn somebody else's request into a link on an attacker's domain.
      expect(row.link?.startsWith("/reset-password?token=")).toBe(true);
      expect(tokens.resetLinkIsAbsolute()).toBe(false);

      // Neither the server log nor the audit trail may carry a working link.
      expect(logs.join("\n")).not.toContain(token);
      expect(logs.some((line) => line.includes("notification recorded"))).toBe(true);
      const audited = await adminPrisma.schoolAuditLog.findMany({ where: { action: "PASSWORD_RESET_REQUESTED" } });
      expect(audited.map((row_) => row_.schoolId).sort()).toEqual([String(schoolA.id), String(schoolB.id)].sort());
      for (const entry of audited) {
        expect(JSON.stringify(entry.details)).not.toContain(token);
        expect(entry.entityType).toBe("User");
        expect(entry.entityId).toBe(String(people.teacher.id));
        expect(entry.details).toMatchObject({ channel: "EMAIL", provider: "record-only", deliveryStatus: "RECORDED", linkAbsolute: false });
      }
    });

    it("builds an absolute link only from a configured base URL", async () => {
      process.env.PASSWORD_RESET_BASE_URL = "https://portal.akropong.test";
      try {
        await service.requestPasswordReset("eleanor.head@akropong.test");
        const { row } = await issuedTokenFor("eleanor.head@akropong.test");

        expect(row.link?.startsWith("https://portal.akropong.test/reset-password?token=")).toBe(true);
        expect(row.body).not.toContain("no messaging provider connected");
        expect(row.body).toContain("If this was not you, tell your school administrator");
        // This person's second membership is suspended, so it is not told anything.
        const audited = await adminPrisma.schoolAuditLog.findMany({ where: { action: "PASSWORD_RESET_REQUESTED" } });
        expect(audited.map((entry) => entry.schoolId)).toEqual([String(schoolA.id)]);
        expect(audited[0]?.details).toMatchObject({ linkAbsolute: true });
      } finally {
        delete process.env.PASSWORD_RESET_BASE_URL;
      }
    });

    it("writes nothing for an address that cannot have a link", async () => {
      for (const email of ["nobody@akropong.test", "kwesi.disabled@akropong.test", "invited.guardian@akropong.test"]) {
        const result = await service.requestPasswordReset(email);
        expect(result.issued, email).toBe(false);
        expect(result.delivery, email).toBeNull();
      }

      expect(await adminPrisma.passwordResetToken.count()).toBe(0);
      expect(await adminPrisma.notificationOutbox.count()).toBe(0);
      expect(await adminPrisma.schoolAuditLog.count()).toBe(0);
      expect(await adminPrisma.platformAuditLog.count()).toBe(0);
      expect(logs.join("\n")).not.toMatch(/notification/);
    });

    it("cancels the previous link, because only one may be outstanding", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      await service.requestPasswordReset("akosua.teacher@akropong.test");

      const recorded = await adminPrisma.notificationOutbox.findMany({
        where: { recipient: "akosua.teacher@akropong.test" },
        select: { link: true },
      });
      expect(recorded).toHaveLength(2);
      const recordedTokens = recorded.map((row) => tokens.sanitizeResetToken(new URL(String(row.link), ORIGIN).searchParams.get("token")));
      expect(new Set(recordedTokens).size).toBe(2);

      const stored = await adminPrisma.passwordResetToken.findMany({ where: { userId: String(people.teacher.id) } });
      expect(stored).toHaveLength(2);
      const outstanding = stored.find((row) => !row.consumedAt && !row.revokedAt);
      expect(outstanding).toBeTruthy();
      const second = recordedTokens.find((token) => token === tokens.sanitizeResetToken(token) && tokens.hashResetToken(String(token)) === outstanding?.tokenHash);
      const first = recordedTokens.find((token) => token !== second);

      // The database keeps the invariant; the older row is kept, but revoked.
      expect(stored.filter((row) => row.revokedAt)).toHaveLength(1);
      expect((await service.inspectResetToken(String(first))).state).toBe("used");
      expect((await service.inspectResetToken(String(second))).state).toBe("valid");
      expect(await service.confirmPasswordReset({ token: String(first), password: NEW_PASSWORD })).toEqual({ ok: false, reason: "invalid" });
      expect(await service.confirmPasswordReset({ token: String(second), password: NEW_PASSWORD })).toEqual({
        ok: true,
        email: "akosua.teacher@akropong.test",
      });
    });

    it("records a platform operator's request where the operator can see it", async () => {
      const result = await service.requestPasswordReset("operator@akropong.test");
      expect(result.issued).toBe(true);

      expect(await adminPrisma.schoolAuditLog.count()).toBe(0);
      const platformRows = await adminPrisma.platformAuditLog.findMany({ where: { action: "PASSWORD_RESET_REQUESTED" } });
      expect(platformRows).toHaveLength(1);
      expect(platformRows[0]?.entityId).toBe(String(people.operator.id));
      expect(platformRows[0]?.actorUserId).toBeNull();
    });
  });

  describe("inspecting a link", () => {
    it("says whether a link still works, without consuming it", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      const valid = await service.inspectResetToken(token);
      expect(valid).toMatchObject({ state: "valid", emailHint: "ak••••••@akropong.test", ttlMinutes: 60 });
      expect(new Date(valid.expiresAt as string).getTime()).toBeGreaterThan(Date.now());
      // Inspecting is not consuming.
      expect(await service.inspectResetToken(token)).toMatchObject({ state: "valid" });
      expect(valid.emailHint).not.toContain("akosua.teacher@");
    });

    it("reports an expired link, a used link, and a foreign one differently", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      await expireToken(token);
      expect(await service.inspectResetToken(token)).toMatchObject({ state: "expired", emailHint: "ak••••••@akropong.test" });
      expect(await service.confirmPasswordReset({ token, password: NEW_PASSWORD })).toEqual({ ok: false, reason: "invalid" });

      await adminPrisma.passwordResetToken.updateMany({
        where: { tokenHash: tokens.hashResetToken(token) },
        data: { expiresAt: new Date(Date.now() + 60_000), consumedAt: new Date() },
      });
      expect(await service.inspectResetToken(token)).toMatchObject({ state: "used" });

      // A token nobody issued is not distinguished from one belonging to a
      // disabled account: both are simply unknown.
      expect(await service.inspectResetToken(tokens.generateResetToken())).toEqual({
        state: "unknown",
        emailHint: null,
        expiresAt: null,
        ttlMinutes: 60,
      });

      const disabledToken = tokens.generateResetToken();
      await adminPrisma.passwordResetToken.create({
        data: { userId: String(people.disabled.id), tokenHash: tokens.hashResetToken(disabledToken), expiresAt: new Date(Date.now() + 60_000) },
      });
      expect(await service.inspectResetToken(disabledToken)).toMatchObject({ state: "unknown", emailHint: null });
      expect(await service.confirmPasswordReset({ token: disabledToken, password: NEW_PASSWORD })).toEqual({ ok: false, reason: "invalid" });
    });
  });

  describe("using a link", () => {
    it("changes the password, clears the first-login flag, and consumes the link", async () => {
      await adminPrisma.user.update({ where: { id: String(people.teacher.id) }, data: { mustChangePassword: true } });
      // A locked-out account is the usual reason somebody recovers.
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");
      const { recordFailedAttempt } = await import("@/lib/auth/rate-limit");
      for (let index = 0; index < 9; index += 1) await recordFailedAttempt("login:akosua.teacher@akropong.test");

      const result = await service.confirmPasswordReset({ token, password: NEW_PASSWORD });
      expect(result).toEqual({ ok: true, email: "akosua.teacher@akropong.test" });

      const user = await adminPrisma.user.findUniqueOrThrow({ where: { id: String(people.teacher.id) } });
      expect(await compare(NEW_PASSWORD, String(user.passwordHash))).toBe(true);
      expect(await compare(FIXTURE_PASSWORD, String(user.passwordHash))).toBe(false);
      expect(user.mustChangePassword).toBe(false);

      const stored = await adminPrisma.passwordResetToken.findFirstOrThrow({ where: { tokenHash: tokens.hashResetToken(token) } });
      expect(stored.consumedAt).toBeTruthy();
      expect(stored.revokedAt).toBeNull();

      // The sign-in throttle for that address is lifted, so recovery actually helps.
      expect(await adminPrisma.rateLimitBucket.count()).toBe(0);

      const completed = await adminPrisma.schoolAuditLog.findMany({ where: { action: "PASSWORD_RESET_COMPLETED" } });
      expect(completed.map((row) => row.schoolId).sort()).toEqual([String(schoolA.id), String(schoolB.id)].sort());
      for (const entry of completed) {
        expect(entry.actorUserId).toBe(String(people.teacher.id));
        expect(entry.details).toMatchObject({ channel: "EMAIL", mustChangePasswordCleared: true });
        expect(JSON.stringify(entry.details)).not.toContain(token);
        expect(JSON.stringify(entry.details)).not.toContain(NEW_PASSWORD);
      }
      // Confirming sends no message: only the one recorded link exists.
      expect(await adminPrisma.notificationOutbox.count()).toBe(1);
    });

    it("refuses to reuse a link", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      expect(await service.confirmPasswordReset({ token, password: NEW_PASSWORD })).toEqual({ ok: true, email: "akosua.teacher@akropong.test" });
      expect(await service.confirmPasswordReset({ token, password: OTHER_PASSWORD })).toEqual({ ok: false, reason: "invalid" });
      expect((await service.inspectResetToken(token)).state).toBe("used");

      const user = await adminPrisma.user.findUniqueOrThrow({ where: { id: String(people.teacher.id) } });
      expect(await compare(OTHER_PASSWORD, String(user.passwordHash))).toBe(false);
      expect(await adminPrisma.schoolAuditLog.count({ where: { action: "PASSWORD_RESET_COMPLETED" } })).toBe(2);
    });

    it("refuses the password the account already uses", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      expect(await service.confirmPasswordReset({ token, password: FIXTURE_PASSWORD })).toEqual({ ok: false, reason: "unchanged" });
      // The link survives a refused password: the person can still choose one.
      expect((await service.inspectResetToken(token)).state).toBe("valid");
      expect(await service.confirmPasswordReset({ token, password: NEW_PASSWORD })).toEqual({ ok: true, email: "akosua.teacher@akropong.test" });
    });

    it("refuses to overwrite a password that changed underneath the link", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      const administratorHash = await hash("Administrator-Set-2026", 10);

      // The guard only fires if the stored hash moves *between* the service's read
      // and its write, so the race is injected there: the administrator's change
      // lands while the new password is being hashed.
      let raced = false;
      bcryptHook.beforeHash = async () => {
        await adminPrisma.user.update({ where: { id: String(people.teacher.id) }, data: { passwordHash: administratorHash } });
        raced = true;
      };

      try {
        expect(await service.confirmPasswordReset({ token, password: NEW_PASSWORD })).toEqual({ ok: false, reason: "conflict" });
      } finally {
        bcryptHook.beforeHash = null;
      }
      expect(raced, "the administrator's change never landed mid-reset").toBe(true);

      // The administrator's password stands, the link is untouched, and nothing
      // was audited as completed.
      const user = await adminPrisma.user.findUniqueOrThrow({ where: { id: String(people.teacher.id) } });
      expect(user.passwordHash).toBe(administratorHash);
      expect(await service.inspectResetToken(token)).toMatchObject({ state: "valid" });
      expect(await adminPrisma.schoolAuditLog.count({ where: { action: "PASSWORD_RESET_COMPLETED" } })).toBe(0);
    });

    it("refuses an expired link", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");
      await expireToken(token);

      expect(await service.confirmPasswordReset({ token, password: NEW_PASSWORD })).toEqual({ ok: false, reason: "invalid" });
      const user = await adminPrisma.user.findUniqueOrThrow({ where: { id: String(people.teacher.id) } });
      expect(await compare(FIXTURE_PASSWORD, String(user.passwordHash))).toBe(true);
      expect(await adminPrisma.schoolAuditLog.count({ where: { action: "PASSWORD_RESET_COMPLETED" } })).toBe(0);
    });
  });

  describe("the HTTP routes", () => {
    it("answers an unknown address exactly as it answers a real one", async () => {
      const known = await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "akosua.teacher@akropong.test" }));
      const unknown = await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "nobody@akropong.test" }));

      expectStatus(known, 200);
      expectStatus(unknown, 200);
      expect(known.text).toBe(unknown.text);
      expect(known.text).not.toContain("token");
      expect(JSON.parse(known.text).message).toMatch(/held for your school administrator/);

      // Only the real address produced a token and a recorded message.
      expect(await adminPrisma.passwordResetToken.count()).toBe(1);
      expect(await adminPrisma.notificationOutbox.count()).toBe(1);
    });

    it("refuses a cross-origin caller and a malformed body", async () => {
      const crossOrigin = await call(
        requestRoute.POST,
        postRequest("/api/auth/password-reset/request", { email: "akosua.teacher@akropong.test" }, { origin: "https://evil.example" }),
      );
      expectStatus(crossOrigin, 403);
      expect(await adminPrisma.passwordResetToken.count()).toBe(0);

      const notJson = await call(
        requestRoute.POST,
        new Request(`${ORIGIN}/api/auth/password-reset/request`, { method: "POST", headers: { origin: ORIGIN }, body: "email=akosua" }),
      );
      expectStatus(notJson, 400);

      const badEmail = await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "not-an-address" }));
      expectStatus(badEmail, 400);
      expect(JSON.parse(badEmail.text).error).toMatch(/email address/i);

      const huge = await call(
        requestRoute.POST,
        new Request(`${ORIGIN}/api/auth/password-reset/request`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ email: `${"a".repeat(9_000)}@example.com` }),
        }),
      );
      expect(huge.status, huge.text).toBe(413);
    });

    it("throttles one address that keeps asking", async () => {
      for (let index = 0; index < 8; index += 1) {
        const response = await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "eleanor.head@akropong.test" }));
        expectStatus(response, 200);
      }
      const blocked = await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "eleanor.head@akropong.test" }));
      expectStatus(blocked, 429);
      expect(JSON.parse(blocked.text).error).toMatch(/Too many/);
      // Another address from the same source is unaffected: the lock is per address.
      expectStatus(await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "akosua.teacher@akropong.test" })), 200);
    });

    it("throttles a source only after far more probes, because an office shares one address", async () => {
      // Probing addresses that do not exist costs the source, but a school behind
      // one NAT must not be locked out by eight typos.
      for (let index = 0; index < 8; index += 1) {
        expectStatus(await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: `probe${index}@nowhere.test` })), 200);
      }
      for (let index = 8; index < MAX_SOURCE_ATTEMPTS; index += 1) {
        await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: `probe${index}@nowhere.test` }));
      }
      const blocked = await call(
        requestRoute.POST,
        postRequest("/api/auth/password-reset/request", { email: `probe${MAX_SOURCE_ATTEMPTS}@nowhere.test` }),
      );
      expectStatus(blocked, 429);
    });

    it("confirms a good password and redirects to sign-in", async () => {
      await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "akosua.teacher@akropong.test" }));
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      const response = await call(confirmRoute.POST, postRequest("/api/auth/password-reset/confirm", { token, password: NEW_PASSWORD }));
      expectStatus(response, 200);
      const payload = JSON.parse(response.text) as { message: string; redirectTo: string };
      expect(payload.redirectTo).toBe("/login?password-updated=1");
      expect(payload.message).toMatch(/Sign in with your new password/);
      // The response says nothing about which account was changed.
      expect(response.text).not.toContain("akosua.teacher@");

      const user = await adminPrisma.user.findUniqueOrThrow({ where: { id: String(people.teacher.id) } });
      expect(await compare(NEW_PASSWORD, String(user.passwordHash))).toBe(true);
      expect(logs.join("\n")).not.toContain(token);
    });

    it("refuses a weak password without spending the link", async () => {
      await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "akosua.teacher@akropong.test" }));
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      // 71 ASCII characters plus one two-byte character: 72 characters, 73 bytes,
      // which is over bcrypt's own limit even though the character count is not.
      const overByteLimit = `${"a".repeat(71)}\u00e9`;
      for (const [password, expected] of [
        ["short", /at least 12 characters/],
        [overByteLimit, /72 UTF-8 bytes/],
      ] as Array<[string, RegExp]>) {
        expect(Buffer.byteLength(overByteLimit, "utf8")).toBe(73);
        const response = await call(confirmRoute.POST, postRequest("/api/auth/password-reset/confirm", { token, password }));
        expectStatus(response, 400);
        expect(JSON.parse(response.text).error).toMatch(expected);
      }
      expect((await service.inspectResetToken(token)).state).toBe("valid");

      const stillWorks = await call(confirmRoute.POST, postRequest("/api/auth/password-reset/confirm", { token, password: NEW_PASSWORD }));
      expectStatus(stillWorks, 200);
    });

    it("answers every unusable token the same way", async () => {
      const random = tokens.generateResetToken();
      const answers: string[] = [];

      for (const token of [random, "not-a-token", ""]) {
        const response = await call(confirmRoute.POST, postRequest("/api/auth/password-reset/confirm", { token, password: NEW_PASSWORD }));
        expect([400, 403].includes(response.status), `${token}: ${response.status} ${response.text}`).toBe(true);
        answers.push(response.text);
      }

      // A consumed token and a made-up one are indistinguishable.
      await call(requestRoute.POST, postRequest("/api/auth/password-reset/request", { email: "akosua.teacher@akropong.test" }));
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");
      await call(confirmRoute.POST, postRequest("/api/auth/password-reset/confirm", { token, password: NEW_PASSWORD }));
      const reused = await call(confirmRoute.POST, postRequest("/api/auth/password-reset/confirm", { token, password: OTHER_PASSWORD }));
      expectStatus(reused, 400);
      expect(JSON.parse(reused.text).error).toBe(JSON.parse(answers[0]).error);
    });

    it("refuses a cross-origin confirm and a huge body", async () => {
      const crossOrigin = await call(
        confirmRoute.POST,
        postRequest("/api/auth/password-reset/confirm", { token: tokens.generateResetToken(), password: NEW_PASSWORD }, { origin: "https://evil.example" }),
      );
      expectStatus(crossOrigin, 403);

      const huge = await call(
        confirmRoute.POST,
        new Request(`${ORIGIN}/api/auth/password-reset/confirm`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ token: tokens.generateResetToken(), password: `${"a".repeat(12_000)}` }),
        }),
      );
      expect(huge.status, huge.text).toBe(413);
    });
  });

  describe("the operator console", () => {
    const emptyFilters = { query: "", status: "", kind: "", channel: "", page: 1 };
    const operatorSession = () => ({ user: { id: String(people.operator.id), isPlatformAdmin: true, mustChangePassword: false } });

    /**
     * Extra rows, so paging and the counts have something to count. They belong to
     * a *different* person from the recovery message: free text also searches the
     * account a message is for, and rows sharing that account would all match.
     */
    async function padOutbox(count: number) {
      for (let index = 0; index < count; index += 1) {
        await adminPrisma.notificationOutbox.create({
          data: {
            userId: String(people.head.id),
            channel: index % 3 === 0 ? "SMS" : "EMAIL",
            kind: "PASSWORD_RESET",
            recipient: `padded${index}@akropong.test`,
            subject: `Reset your SchoolDesk password (${index})`,
            body: `Placeholder ${index}`,
            link: `/reset-password?token=${"p".repeat(40)}${index}`,
            status: index % 5 === 0 ? "FAILED" : "RECORDED",
            provider: "record-only",
            failureReason: index % 5 === 0 ? "webhook could not be reached" : null,
          },
        });
      }
    }

    it("lists a recorded message without the link or the body in it", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");

      const data = await outbox.getOutboxWorkspace({ userId: String(people.operator.id), filters: emptyFilters });

      expect(data.title).toBe("Recorded messages");
      expect(data.total).toBe(1);
      expect(data.entries).toHaveLength(1);
      const entry = data.entries[0];
      expect(entry).toMatchObject({
        kind: "PASSWORD_RESET",
        kindLabel: "Password reset link",
        channel: "EMAIL",
        recipient: "akosua.teacher@akropong.test",
        personName: "Akosua Mensah",
        status: "RECORDED",
        statusLabel: "Recorded — not sent",
        provider: "record-only",
        hasLink: true,
        linkState: "live",
      });
      expect(entry.linkExpiresAt).toBeTruthy();
      // The credential itself is not in the payload a screen renders by default.
      expect(Object.keys(entry as object)).not.toContain("link");
      expect(Object.keys(entry as object)).not.toContain("body");
      expect(JSON.stringify(data)).not.toContain(token);
      expect(data.baseUrl).toBeNull();
    });

    it("reports a link that has been used, so nobody hands over a dead one", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token } = await issuedTokenFor("akosua.teacher@akropong.test");
      await service.confirmPasswordReset({ token, password: NEW_PASSWORD });

      const data = await outbox.getOutboxWorkspace({ userId: String(people.operator.id), filters: emptyFilters });
      expect(data.entries[0]?.linkState).toBe("used");
      expect(data.entries[0]?.hasLink).toBe(true);
    });

    it("refuses anybody who is not a Super Admin", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");

      await expect(outbox.getOutboxWorkspace({ userId: String(people.head.id), filters: emptyFilters })).rejects.toThrow(
        /Platform administrator access is required/,
      );
      await expect(outbox.getRecordedMessage({ userId: String(people.head.id), notificationId: randomUUID() })).rejects.toThrow(
        /Platform administrator access is required/,
      );
    });

    it("filters by status, kind, channel, and free text", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      await padOutbox(6);

      const read = (filters: Partial<typeof emptyFilters>) =>
        outbox.getOutboxWorkspace({ userId: String(people.operator.id), filters: { ...emptyFilters, ...filters } });

      expect((await read({})).total).toBe(7);
      expect((await read({ status: "FAILED" })).total).toBe(2);
      expect((await read({ status: "SENT" })).total).toBe(0);
      expect((await read({ channel: "SMS" })).total).toBe(2);
      expect((await read({ kind: "PASSWORD_RESET" })).total).toBe(7);
      expect((await read({ query: "akosua.teacher" })).total).toBe(1);
      expect((await read({ query: "Akosua Mensah" })).total).toBe(1);
      expect((await read({ query: "padded3" })).total).toBe(1);
      expect((await read({ query: "nobody-at-all" })).total).toBe(0);

      const counts = await read({});
      expect(counts.unfilteredTotal).toBe(7);
      expect(counts.statuses.find((status) => status.value === "RECORDED")?.count).toBe(5);
      expect(counts.statuses.find((status) => status.value === "FAILED")?.count).toBe(2);
      expect(counts.channels.map((channel) => channel.value).sort()).toEqual(["EMAIL", "SMS"]);
    });

    it("pages the outbox and says when a filter was ignored", async () => {
      await padOutbox(30);

      const first = await outbox.getOutboxWorkspace({ userId: String(people.operator.id), filters: emptyFilters });
      expect(first.pageSize).toBe(25);
      expect(first.totalPages).toBe(2);
      expect(first.entries).toHaveLength(25);

      const second = await outbox.getOutboxWorkspace({
        userId: String(people.operator.id),
        filters: { ...emptyFilters, page: 2 },
      });
      expect(second.entries).toHaveLength(5);
      expect(second.entries.map((entry) => entry.id)).not.toContain(first.entries[0]?.id);

      const corrected = outbox.normalizeOutboxFilters({ status: "DELIVERED", page: "0", query: "x".repeat(400) });
      expect(corrected.filters.status).toBe("");
      expect(corrected.filters.page).toBe(1);
      expect(corrected.filters.query).toHaveLength(120);
      expect(corrected.message).toMatch(/not a recognised status/);
      expect(corrected.message).toMatch(/Page numbers start at 1/);

      // Case does not matter, and a good choice is kept as written.
      expect(outbox.normalizeOutboxFilters({ status: "recorded" }).filters.status).toBe("RECORDED");
      expect(outbox.normalizeOutboxFilters({ channel: "sms" }).filters.channel).toBe("SMS");
      expect(outbox.normalizeOutboxFilters({ kind: "PASSWORD_RESET" }).filters.kind).toBe("PASSWORD_RESET");
      // The kinds a school produces are recognised; something else is refused with a
      // message rather than silently applied as an empty filter.
      expect(outbox.normalizeOutboxFilters({ kind: "ABSENCE_ALERT" }).filters.kind).toBe("ABSENCE_ALERT");
      expect(outbox.normalizeOutboxFilters({ kind: "announcement" }).filters.kind).toBe("ANNOUNCEMENT");
      expect(outbox.normalizeOutboxFilters({ kind: "BIRTHDAY" }).message).toMatch(/not a recognised kind of message/);
      expect(outbox.normalizeOutboxFilters({}).message).toBeNull();
    });

    it("hands over the link and the message, and records that it did", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { token, row } = await issuedTokenFor("akosua.teacher@akropong.test");

      const found = await outbox.getRecordedMessage({ userId: String(people.operator.id), notificationId: row.id });
      expect(found.exists).toBe(true);
      if (!found.exists || !found.hasLink) throw new Error("expected a message with a link");

      expect(found.message.link).toBe(row.link);
      expect(found.message.link?.endsWith(token)).toBe(true);
      expect(found.message.body).toContain("Akosua Mensah");
      expect(found.message.absoluteLink).toBeNull();
      expect(found.message.linkState).toBe("live");
      expect(found.message.recipient).toBe("akosua.teacher@akropong.test");

      const reveals = await adminPrisma.platformAuditLog.findMany({ where: { action: "PLATFORM_NOTIFICATION_LINK_REVEALED" } });
      expect(reveals).toHaveLength(1);
      expect(reveals[0]?.actorUserId).toBe(String(people.operator.id));
      expect(reveals[0]?.entityType).toBe("NotificationOutbox");
      expect(reveals[0]?.entityId).toBe(row.id);
      expect(reveals[0]?.details).toMatchObject({
        kind: "PASSWORD_RESET",
        channel: "EMAIL",
        status: "RECORDED",
        provider: "record-only",
        recipientMasked: "ak••••••@akropong.test",
        linkAbsolute: false,
        linkState: "live",
      });
      // The platform log is rendered on screen and downloaded as CSV: no link in it.
      expect(JSON.stringify(reveals[0]?.details)).not.toContain(token);

      // Reading it twice is two records, because two handovers may have happened.
      await outbox.getRecordedMessage({ userId: String(people.operator.id), notificationId: row.id });
      expect(await adminPrisma.platformAuditLog.count({ where: { action: "PLATFORM_NOTIFICATION_LINK_REVEALED" } })).toBe(2);
    });

    it("says when there is nothing to hand over", async () => {
      await adminPrisma.notificationOutbox.create({
        data: { channel: "SMS", kind: "ABSENCE_ALERT", recipient: "+233244123987", body: "Your ward was absent today.", status: "RECORDED" },
      });
      const noLink = await adminPrisma.notificationOutbox.findFirstOrThrow({ where: { kind: "ABSENCE_ALERT" } });

      expect(await outbox.getRecordedMessage({ userId: String(people.operator.id), notificationId: noLink.id })).toEqual({
        exists: true,
        hasLink: false,
      });
      expect(await outbox.getRecordedMessage({ userId: String(people.operator.id), notificationId: randomUUID() })).toEqual({ exists: false });
      // Neither refusal is a reveal, so neither is audited.
      expect(await adminPrisma.platformAuditLog.count({ where: { action: "PLATFORM_NOTIFICATION_LINK_REVEALED" } })).toBe(0);
    });

    it("builds an absolute link only from configuration, never from the request", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { row } = await issuedTokenFor("akosua.teacher@akropong.test");

      process.env.PASSWORD_RESET_BASE_URL = "https://portal.akropong.test";
      try {
        const data = await outbox.getOutboxWorkspace({ userId: String(people.operator.id), filters: emptyFilters });
        expect(data.baseUrl).toBe("https://portal.akropong.test");

        const found = await outbox.getRecordedMessage({ userId: String(people.operator.id), notificationId: row.id });
        if (!found.exists || !found.hasLink) throw new Error("expected a message with a link");
        expect(found.message.absoluteLink).toBe(`https://portal.akropong.test${row.link}`);
      } finally {
        delete process.env.PASSWORD_RESET_BASE_URL;
      }
    });

    it("answers the reveal route only for a Super Admin, same-origin, real id", async () => {
      await service.requestPasswordReset("akosua.teacher@akropong.test");
      const { row } = await issuedTokenFor("akosua.teacher@akropong.test");
      const revealPath = `/api/platform/notifications/${row.id}/link`;
      const reveal = (headers: Record<string, string> = {}) =>
        new Request(`${ORIGIN}${revealPath}`, { method: "POST", headers: { origin: ORIGIN, ...headers } });
      const params = { params: Promise.resolve({ notificationId: row.id }) };

      identity.session = operatorSession();
      const allowed = await callWith(revealRoute.POST, reveal(), params);
      expectStatus(allowed, 200);
      expect(allowed.headers.get("cache-control")).toBe("private, no-store, max-age=0");
      expect(allowed.headers.get("x-content-type-options")).toBe("nosniff");
      const payload = JSON.parse(allowed.text) as { message: { link: string; body: string; recipient: string } };
      expect(payload.message.link).toBe(row.link);
      expect(payload.message.recipient).toBe("akosua.teacher@akropong.test");
      expect(logs.join("\n")).not.toContain(row.link?.split("token=")[1] ?? "");

      identity.session = { user: { id: String(people.head.id), isPlatformAdmin: false, mustChangePassword: false } };
      expectStatus(await callWith(revealRoute.POST, reveal(), params), 403);

      identity.session = null;
      expectStatus(await callWith(revealRoute.POST, reveal(), params), 403);

      identity.session = operatorSession();
      expectStatus(await callWith(revealRoute.POST, reveal({ origin: "https://evil.example" }), params), 403);
      expectStatus(await callWith(revealRoute.POST, reveal(), { params: Promise.resolve({ notificationId: "not-a-uuid" }) }), 404);
      expectStatus(await callWith(revealRoute.POST, reveal(), { params: Promise.resolve({ notificationId: randomUUID() }) }), 404);

      // Only the successful reveals were recorded.
      expect(await adminPrisma.platformAuditLog.count({ where: { action: "PLATFORM_NOTIFICATION_LINK_REVEALED" } })).toBe(1);
    });
  });

  function expectStatus(result: { status: number; text: string }, expected: number) {
    expect(result.status, `route answered ${result.status} with ${result.text.slice(0, 300)}`).toBe(expected);
  }
});
