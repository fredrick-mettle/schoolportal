import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { SchoolRole } from "@/lib/roles";
import { isPrismaClientGenerated, startAppDatabase, type AppDatabase } from "../helpers/app-database";

/**
 * Drives the platform's **subscription ledger through the route handlers that ship to
 * production**, against a real PostgreSQL wire endpoint with the real migrations and the real
 * Prisma Client.
 *
 * What this suite is for, that `tests/unit/subscriptions.test.ts` is not: the unit suite pins
 * the rules — how a period is read, how a payment is numbered, what a refusal says. This one
 * pins the *wiring* around them, which is where a phase actually breaks:
 *
 *   * the status code a refusal arrives with, and whether the reply is a sentence rather than
 *     a zod issue path or a Prisma error quoting this repository's file layout;
 *   * that every write lands in `PlatformAuditLog` with the actor, the entity and the change,
 *     because a ledger nobody can audit is a ledger nobody can trust;
 *   * that a write reply carries the ledger as it now is, so the screen and the API cannot
 *     disagree about what just happened;
 *   * that the registration gate refuses **before** the rate limiter and before the password
 *     hash, so closing registration does not spend a school's allowance;
 *   * that a school registering itself is given its trial inside the same transaction, and
 *     that the audit row for it names no actor, because there is nobody to name.
 *
 * Two things are not what production does, and both are deliberate. The session is faked —
 * `auth()` is replaced, because a real one needs a cookie jar and a NextAuth request context
 * that do not exist in a test runner — and row-level security is inert, PGlite authenticating
 * every connection as its `postgres` superuser. The policies are `tests/integration/rls.test.ts`'s
 * job; what is asserted here is the application's own scoping and its sentences.
 *
 * Skipped — not failed — when `@prisma/client` has not been generated, because route handlers
 * import it at module scope. Run `npm run db:generate` first.
 */

const session = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null; isPlatformAdmin: boolean; mustChangePassword: boolean },
}));

vi.mock("@/lib/auth", () => ({
  auth: async () => (session.user ? { user: session.user } : null),
}));

const ORIGIN = "http://localhost:3000";
const ADMIN_PASSWORD = "Correct-Horse-99";

type Json = Record<string, unknown>;
type CallResult = { status: number; body: Json & { error?: string } };

function post(pathname: string, payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(payload),
  });
}

function get(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: "GET", headers: { origin: ORIGIN } });
}

function patch(pathname: string, payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(payload),
  });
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
 * Asserts a status code and, when it is wrong, shows what the route actually said. These
 * handlers answer with one sentence per refusal, so the body is the only way to tell a
 * validation rejection from a conflict — which is exactly the distinction a failing test needs.
 */
function expectStatus(result: CallResult, expected: number) {
  expect(result.status, `route answered ${result.status} with ${JSON.stringify(result.body)}`).toBe(expected);
}

/** A UTC `YYYY-MM-DD` key offset from today, so the suite never depends on the calendar. */
function dayKey(offsetDays: number): string {
  const now = new Date();
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays);
  return new Date(day).toISOString().slice(0, 10);
}

/** The year the ledger numbers its payments by: the year a payment was recorded in. */
const thisYear = Number(dayKey(0).slice(0, 4));

const runSuite = isPrismaClientGenerated();

describe.skipIf(!runSuite)("the platform subscription ledger, driven through the production route handlers", () => {
  let database: AppDatabase;
  /**
   * A second client used only by the harness, for fixtures and for reading back rows no
   * tenant is meant to see. The application under test never touches it: it builds its own
   * client from `process.env.DATABASE_URL`.
   */
  let adminPrisma: PrismaClient;

  let subscriptionsRoute: typeof import("@/app/api/platform/subscriptions/route");
  let exportRoute: typeof import("@/app/api/platform/subscriptions/export/route");
  let settingsRoute: typeof import("@/app/api/platform/settings/route");
  let registerRoute: typeof import("@/app/api/schools/register/route");
  let platformStaffRoute: typeof import("@/app/api/platform/schools/[schoolId]/staff/route");
  let ledgerServices: typeof import("@/server/services/subscriptions");

  /** Ids discovered as the ledger is built, shared by the steps below in order. */
  const platform: Json = {};
  const schoolOne: Json = {};
  const schoolTwo: Json = {};
  const starter: Json = {};
  const plus: Json = {};
  const registered: Json = {};

  const signInAsPlatform = () => {
    session.user = { id: String(platform.id), email: String(platform.email), isPlatformAdmin: true, mustChangePassword: false };
  };
  const signOut = () => {
    session.user = null;
  };

  /** The ledger's own audit trail, newest first, for one action. */
  async function auditRows(action: string) {
    return adminPrisma.platformAuditLog.findMany({ where: { action }, orderBy: { createdAt: "desc" } });
  }

  async function send(action: string, payload: Record<string, unknown>) {
    return call(subscriptionsRoute.POST, post("/api/platform/subscriptions", { action, ...payload }));
  }

  /**
   * For the routes here that take a path parameter, as Next.js passes it.
   *
   * Written out rather than reusing `call`, because a route with a context reads the school's
   * id from it: handing `call` a handler that expects two arguments would silently invoke it
   * with one, and the test would then be asserting what the route does with `undefined` as the
   * school it was asked about.
   */
  async function callWith<C>(handler: (request: Request, context: C) => Promise<Response>, request: Request, context: C): Promise<CallResult> {
    const response = await handler(request, context);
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

  async function workspace() {
    const result = await call(subscriptionsRoute.GET, get("/api/platform/subscriptions"));
    expectStatus(result, 200);
    return result.body as unknown as {
      today: string;
      plans: Array<Json & { id: string; code: string; name: string }>;
      schools: Array<Json & { schoolId: string; schoolName: string; subscription: Json | null }>;
      counts: Record<string, number>;
      totals: Record<string, string>;
      planForNewSchools: { id: string; code: string; name: string; trialDays: number } | null;
      limits: { maxRows: number };
      truncated: boolean;
    };
  }

  /** One plan's stored fields, echoed back as a form would send them. */
  function planFormOf(plan: Json) {
    return {
      code: plan.code,
      name: plan.name,
      description: plan.description ?? "",
      monthlyAmount: plan.monthlyAmount,
      pupilLimit: plan.pupilLimit,
      staffSeatLimit: plan.staffSeatLimit,
      trialDays: plan.trialDays,
      sortOrder: plan.sortOrder,
    };
  }

  beforeAll(async () => {
    database = await startAppDatabase();
    process.env.DATABASE_URL = database.url;

    const { PrismaClient: Client } = await import("@prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    adminPrisma = new Client({ adapter: new PrismaPg({ connectionString: database.url }) });

    // Imported after DATABASE_URL is set: the global client in `@/lib/db/prisma` is built on
    // first use, and a route module pulled in before this would build one against nothing.
    subscriptionsRoute = await import("@/app/api/platform/subscriptions/route");
    exportRoute = await import("@/app/api/platform/subscriptions/export/route");
    settingsRoute = await import("@/app/api/platform/settings/route");
    registerRoute = await import("@/app/api/schools/register/route");
    platformStaffRoute = await import("@/app/api/platform/schools/[schoolId]/staff/route");
    ledgerServices = await import("@/server/services/subscriptions");

    const administrator = await adminPrisma.user.create({
      data: { fullName: "Platform Administrator", email: "platform.subscriptions@example.com", status: "ACTIVE" },
    });
    await adminPrisma.platformRoleAssignment.create({ data: { userId: administrator.id, role: "SUPER_ADMIN" } });
    Object.assign(platform, { id: administrator.id, email: administrator.email });

    const [one, two] = await Promise.all([
      adminPrisma.school.create({ data: { name: "Sankore Basic School", slug: "sankore-basic" } }),
      adminPrisma.school.create({ data: { name: "Asante Mampong Basic School", slug: "mampong-basic" } }),
    ]);
    Object.assign(schoolOne, { id: one.id, name: one.name });
    Object.assign(schoolTwo, { id: two.id, name: two.name });
  }, 240_000);

  /** Each step starts signed in as the operator, so a failure cannot leak into the next. */
  beforeEach(() => {
    signInAsPlatform();
  });

  afterAll(async () => {
    await adminPrisma?.$disconnect();
    await database?.close();
  }, 240_000);

  it("applies the migration that creates the ledger", () => {
    expect(database.migrations[database.migrations.length - 1]).toContain("phase20");
  });

  it("refuses a caller who is not the platform's administrator, and writes nothing", async () => {
    signOut();
    const read = await call(subscriptionsRoute.GET, get("/api/platform/subscriptions"));
    expectStatus(read, 403);
    expect(read.body.error).toBe("Platform administrator access is required.");

    const write = await send("create-plan", { code: "SNEAKED", name: "Sneaked In", pupilLimit: 10, staffSeatLimit: 2 });
    expectStatus(write, 403);
    expect(write.body.error).toBe("Platform administrator access is required.");

    expect(await adminPrisma.subscriptionPlan.count()).toBe(0);
    expect(await adminPrisma.platformAuditLog.count()).toBe(0);
  });

  it("refuses a ledger change posted from another origin", async () => {
    const result = await call(
      subscriptionsRoute.POST,
      post("/api/platform/subscriptions", { action: "create-plan", code: "FORGED", name: "Forged", pupilLimit: 10, staffSeatLimit: 2 }, { origin: "https://evil.example" }),
    );
    expectStatus(result, 403);
    expect(result.body.error).toMatch(/cross-origin/i);
    expect(await adminPrisma.subscriptionPlan.count()).toBe(0);
  });

  it("adds a plan to the catalogue, in the one shape its code is quoted in", async () => {
    // Lower case and padded, because that is what a form sends; the ledger quotes one shape.
    const result = await send("create-plan", {
      code: "  starter ",
      name: "Starter",
      description: "Pupils, attendance and marks.",
      monthlyAmount: "400",
      pupilLimit: "200",
      staffSeatLimit: "5",
      trialDays: "30",
      sortOrder: "1",
    });

    expectStatus(result, 201);
    expect(result.body.message).toBe(
      "Starter (STARTER) was added to the catalogue at GH₵400.00 a month, for up to 200 pupils and 5 staff seats.",
    );
    Object.assign(starter, { id: String(result.body.planId) });

    const stored = await adminPrisma.subscriptionPlan.findUniqueOrThrow({ where: { id: String(result.body.planId) } });
    expect(stored.code).toBe("STARTER");
    expect(stored.monthlyAmount.toFixed(2)).toBe("400.00");
    expect(stored.pupilLimit).toBe(200);
    expect(stored.createdById).toBe(platform.id);

    const audit = await auditRows("SUBSCRIPTION_PLAN_CREATED");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entityType).toBe("SubscriptionPlan");
    expect(audit[0]?.entityId).toBe(starter.id);
    expect(audit[0]?.actorUserId).toBe(platform.id);
    expect(audit[0]?.details as Json).toMatchObject({ code: "STARTER", name: "Starter", monthlyAmount: "400.00", pupilLimit: 200 });

    // The reply carries the ledger as it now is, so the screen needs no second read.
    const replied = result.body.workspace as { plans: unknown[] };
    expect(replied.plans).toHaveLength(1);
  });

  it("refuses a second plan with a code the ledger already quotes", async () => {
    const result = await send("create-plan", { code: "STARTER", name: "Starter Again", pupilLimit: 50, staffSeatLimit: 2 });
    expectStatus(result, 409);
    // Naming the plan as it currently is, not as the form spelled it: the operator has to be
    // able to find the other one in the catalogue.
    expect(result.body.error).toBe(
      "A plan called Starter already uses the code STARTER. Change one of them: the code is what the ledger quotes.",
    );
    expect(await adminPrisma.subscriptionPlan.count()).toBe(1);
  });

  it("refuses a plan the form left short, naming the field rather than the schema", async () => {
    const missing = await send("create-plan", { code: "TINY", pupilLimit: 50, staffSeatLimit: 2 });
    expectStatus(missing, 400);
    expect(missing.body.error).toBe("Check the name: A plan name is at least 2 characters.");

    const shortName = await send("create-plan", { code: "TINY", name: "S", pupilLimit: 50, staffSeatLimit: 2 });
    expectStatus(shortName, 400);
    expect(shortName.body.error).toBe("Check the name: A plan name is at least 2 characters.");

    const noPupils = await send("create-plan", { code: "TINY", name: "Tiny", staffSeatLimit: 2 });
    expectStatus(noPupils, 400);
    expect(noPupils.body.error).toBe("Check the pupilLimit: Enter how many pupils the plan allows.");

    // Nothing at all is not a catalogue change either, and the refusal says what is.
    const noAction = await call(subscriptionsRoute.POST, post("/api/platform/subscriptions", { code: "TINY" }));
    expectStatus(noAction, 400);
    expect(noAction.body.error).toBe("Choose a catalogue change, a school's plan, or a payment to record.");

    expect(await adminPrisma.subscriptionPlan.count()).toBe(1);
  });

  it("reports the ledger: who is on what, and what it comes to", async () => {
    const ledger = await workspace();
    expect(ledger.today).toBe(dayKey(0));
    expect(ledger.counts.schools).toBe(2);
    expect(ledger.counts.subscribed).toBe(0);
    expect(ledger.counts.unsubscribed).toBe(2);
    expect(ledger.plans.map((plan) => plan.code)).toEqual(["STARTER"]);
    expect(ledger.planForNewSchools).toMatchObject({ code: "STARTER", trialDays: 30 });
    expect(ledger.totals.monthlyRecurringLabel).toBe("GH₵0.00");
    expect(ledger.limits.maxRows).toBeGreaterThan(0);
    expect(ledger.truncated).toBe(false);
    // A school with no subscription has no plan, so no limit: headroom is `null` rather than
    // zero, because zero would say "full" about a school nobody has put on anything.
    expect(ledger.schools.every((school) => school.subscription === null)).toBe(true);
    expect(ledger.schools.map((school) => school.pupilHeadroom)).toEqual([null, null]);
  });

  it("puts a school on a plan as a trial, in the words the screen quotes back", async () => {
    const result = await send("put-school-on-plan", { schoolId: schoolOne.id, planId: starter.id });

    expectStatus(result, 200);
    expect(result.body.message).toBe("Sankore Basic School was put on Starter (STARTER) as trial, 30 days left.");

    const stored = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(schoolOne.id) } });
    expect(stored.id).toBe(result.body.subscriptionId);
    expect(stored.status).toBe("TRIAL");
    expect(stored.startedAt.toISOString().slice(0, 10)).toBe(dayKey(0));
    expect(stored.currentPeriodEndsAt.toISOString().slice(0, 10)).toBe(dayKey(30));
    expect(stored.graceEndsAt).toBeNull();

    const audit = await auditRows("SCHOOL_SUBSCRIPTION_STARTED");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe(platform.id);
    expect(audit[0]?.details as Json).toMatchObject({ school: "Sankore Basic School", planCode: "STARTER", status: "TRIAL", periodEndsAt: dayKey(30) });
  });

  it("keeps a trial out of the money the platform is owed, and names it beside that", async () => {
    const ledger = await workspace();
    expect(ledger.counts.onTrial).toBe(1);
    expect(ledger.counts.subscribed).toBe(1);
    // The monthly figure is what the platform is owed. A free month inside it would be a
    // number somebody repeats to somebody else as revenue.
    expect(ledger.totals.monthlyRecurringLabel).toBe("GH₵0.00");
    expect(ledger.totals.onTrialMonthlyLabel).toBe("GH₵400.00");

    const school = ledger.schools.find((row) => row.schoolId === schoolOne.id);
    const subscription = school?.subscription as Json | null;
    expect(subscription as Json).toMatchObject({
      status: "TRIAL",
      statusLabel: "Trial",
      planCode: "STARTER",
      monthlyAmountLabel: "GH₵400.00",
      pupilLimit: 200,
      staffSeatLimit: 5,
      isLapsed: false,
      isInGrace: false,
      stateLabel: "30 days left",
    });
    expect(school?.pupilHeadroom).toBe(200);
    expect(school?.seatHeadroom).toBe(5);
  });

  it("names both plans when a school is moved from one to another", async () => {
    const created = await send("create-plan", {
      code: "PLUS",
      name: "Starter Plus",
      monthlyAmount: "850",
      pupilLimit: "600",
      staffSeatLimit: "10",
      trialDays: "30",
      sortOrder: "2",
    });
    expectStatus(created, 201);
    Object.assign(plus, { id: String(created.body.planId) });

    const result = await send("put-school-on-plan", {
      schoolId: schoolOne.id,
      planId: plus.id,
      status: "ACTIVE",
      startedAt: "2026-09-01",
      currentPeriodEndsAt: "2027-03-01",
    });

    expectStatus(result, 200);
    // What moved, field by field, with the dates in the shape the activity log quotes. The
    // "from" side of the two date changes is today, which this suite must not hardcode.
    expect(String(result.body.message)).toMatch(
      /^Sankore Basic School was updated: plan Starter → Starter Plus, status Trial → Active, started \d{2} \w{3,4} \d{4} → 01 Sept 2026, period ends \d{2} \w{3,4} \d{4} → 01 Mar 2027\.$/,
    );

    const stored = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(schoolOne.id) } });
    expect(stored.planId).toBe(plus.id);
    expect(stored.status).toBe("ACTIVE");
    expect(stored.currentPeriodEndsAt.toISOString().slice(0, 10)).toBe("2027-03-01");
    // Carried over rather than defaulted: the operator changed the plan and the dates, and
    // said nothing about notes, so nothing about notes changed.
    expect(stored.graceEndsAt).toBeNull();

    const audit = await auditRows("SCHOOL_SUBSCRIPTION_CHANGED");
    expect(audit).toHaveLength(1);
    expect(String((audit[0]?.details as Json).changes)).toContain("plan Starter → Starter Plus");
    expect(String((audit[0]?.details as Json).changes)).toContain("status Trial → Active");

    const ledger = await workspace();
    expect(ledger.counts.onTrial).toBe(0);
    expect(ledger.totals.monthlyRecurringLabel).toBe("GH₵850.00");
    expect(ledger.totals.onTrialMonthlyLabel).toBe("GH₵0.00");
  });

  it("refuses to save a change that would change nothing", async () => {
    const ledger = await workspace();
    const stored = ledger.plans.find((plan) => plan.code === "PLUS") as Json;

    const unchanged = await send("update-plan", { planId: plus.id, ...planFormOf(stored) });
    expectStatus(unchanged, 409);
    expect(unchanged.body.error).toBe("Nothing to save: Starter Plus already says that.");

    const alreadyActive = await send("set-plan-availability", { planId: plus.id, isActive: true });
    expectStatus(alreadyActive, 409);
    expect(alreadyActive.body.error).toBe("Nothing to save: Starter Plus is already active.");

    const samePlanAgain = await send("put-school-on-plan", {
      schoolId: schoolOne.id,
      planId: plus.id,
      status: "ACTIVE",
      startedAt: "2026-09-01",
      currentPeriodEndsAt: "2027-03-01",
    });
    expectStatus(samePlanAgain, 409);
    expect(samePlanAgain.body.error).toBe("Nothing to save: Sankore Basic School is already on Starter Plus with those dates.");

    // Three refusals, and not one row of the audit log between them.
    expect(await auditRows("SUBSCRIPTION_PLAN_UPDATED")).toHaveLength(0);
  });

  it("says what a change to a plan means for the schools already on it", async () => {
    const ledger = await workspace();
    const stored = ledger.plans.find((plan) => plan.code === "PLUS") as Json;

    const result = await send("update-plan", {
      planId: plus.id,
      ...planFormOf(stored),
      pupilLimit: 900,
      monthlyAmount: "900",
    });

    expectStatus(result, 200);
    expect(String(result.body.message)).toBe(
      "Starter Plus was updated: monthly amount GH₵850.00 → GH₵900.00, pupil limit 600 → 900. The 1 school on it keeps what it was given until its next period.",
    );

    const audit = await auditRows("SUBSCRIPTION_PLAN_UPDATED");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entityId).toBe(plus.id);
    expect(String((audit[0]?.details as Json).changes)).toBe("monthly amount GH₵850.00 → GH₵900.00; pupil limit 600 → 900");
  });

  it("refuses a grace that would end before the period it extends", async () => {
    const result = await send("put-school-on-plan", {
      schoolId: schoolOne.id,
      planId: plus.id,
      currentPeriodEndsAt: "2027-03-01",
      graceEndsAt: "2027-01-01",
    });
    expectStatus(result, 400);
    expect(result.body.error).toBe("Grace cannot end on 01 Jan 2027, before the period it extends ends on 01 Mar 2027.");

    const backwards = await send("put-school-on-plan", {
      schoolId: schoolOne.id,
      planId: plus.id,
      startedAt: "2027-03-01",
      currentPeriodEndsAt: "2027-01-01",
    });
    expectStatus(backwards, 400);
    expect(backwards.body.error).toBe("The period cannot end on 01 Jan 2027, before it started on 01 Mar 2027.");
  });

  it("records money that arrived, numbers it, and moves the period to the later date", async () => {
    const result = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "5100",
      method: "BANK_TRANSFER",
      reference: "GTB/2026/090841",
      coversFrom: "2027-03-01",
      coversTo: "2027-09-01",
      note: "Six months, cleared.",
    });

    expectStatus(result, 201);
    const number = String(result.body.number);
    expect(number).toBe(`SUB-${thisYear}-0001`);
    expect(String(result.body.message)).toBe(
      `GH₵5,100.00 was recorded for Sankore Basic School against ${number}, covering 01 Mar 2027 to 01 Sept 2027.` +
        " The period now runs to 01 Sept 2027; it ran to 01 Mar 2027." +
        " Nothing was charged by SchoolDesk: this is the record of money that moved elsewhere.",
    );

    const stored = await adminPrisma.subscriptionPayment.findUniqueOrThrow({ where: { number } });
    expect(stored.amount.toFixed(2)).toBe("5100.00");
    expect(stored.method).toBe("BANK_TRANSFER");
    expect(stored.reference).toBe("GTB/2026/090841");
    expect(stored.coversFrom.toISOString().slice(0, 10)).toBe("2027-03-01");
    expect(stored.coversTo.toISOString().slice(0, 10)).toBe("2027-09-01");
    expect(stored.recordedById).toBe(platform.id);

    const subscription = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(schoolOne.id) } });
    expect(subscription.currentPeriodEndsAt.toISOString().slice(0, 10)).toBe("2027-09-01");
    expect(subscription.status).toBe("ACTIVE");

    const audit = await auditRows("SUBSCRIPTION_PAYMENT_RECORDED");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entityId).toBe(String(result.body.paymentId));
    expect(audit[0]?.details as Json).toMatchObject({
      number,
      amount: "5100.00",
      method: "BANK_TRANSFER",
      covers: "2027-03-01 to 2027-09-01",
      school: "Sankore Basic School",
    });
  });

  it("counts the next payment of a year after the highest one stored, and never reuses a number", async () => {
    // A payment from a previous year, written by hand, with a sequence this year must not
    // inherit: the ledger counts the highest `SUB-<this year>-<sequence>` and ignores every
    // other number, so 0007 last year cannot make this year's next payment 0008. The number's
    // shape is a database CHECK, which is why the "somebody else's receipt number" case lives
    // in the unit suite rather than here.
    const subscription = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(schoolOne.id) } });
    await adminPrisma.$executeRaw`
      INSERT INTO "SubscriptionPayment" ("id", "subscriptionId", "schoolId", "number", "amount", "method", "coversFrom", "coversTo", "recordedAt", "updatedAt")
      VALUES (gen_random_uuid(), ${subscription.id}, ${subscription.schoolId}, 'SUB-2025-0007', 10.00, 'CASH', '2025-01-01', '2025-02-01', '2025-06-01', '2025-06-01')
    `;

    const first = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "900",
      method: "MOBILE_MONEY",
      coversFrom: "2027-09-01",
      coversTo: "2027-10-01",
    });
    expectStatus(first, 201);
    expect(first.body.number).toBe(`SUB-${thisYear}-0002`);

    const second = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: 900,
      method: "CASH",
      coversFrom: "2027-10-01",
      coversTo: "2027-11-01",
    });
    expectStatus(second, 201);
    expect(second.body.number).toBe(`SUB-${thisYear}-0003`);

    const ledger = await workspace();
    expect(ledger.counts.payments).toBe(4);
    expect(ledger.totals.recordedAllTimeLabel).toBe("GH₵6,910.00");
    expect(ledger.totals.recordedThisYearLabel).toBe("GH₵6,900.00");
    const school = ledger.schools.find((row) => row.schoolId === schoolOne.id);
    const payments = (school?.subscription as Json).payments as Array<Json>;
    // Newest first, because that is the order an operator reconciles in.
    expect(payments.map((payment) => payment.number)).toEqual([
      `SUB-${thisYear}-0003`,
      `SUB-${thisYear}-0002`,
      `SUB-${thisYear}-0001`,
      "SUB-2025-0007",
    ]);
    expect((school?.subscription as Json).recordedTotalLabel).toBe("GH₵6,910.00");
  });

  it("clears a grace that the recorded payment now covers, and says that it did", async () => {
    const given = await send("put-school-on-plan", { schoolId: schoolOne.id, planId: plus.id, graceEndsAt: "2027-12-01" });
    expectStatus(given, 200);
    expect(String(given.body.message)).toContain("grace none → 01 Dec 2027");

    const result = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "1800",
      method: "CHEQUE",
      coversFrom: "2027-11-01",
      coversTo: "2028-01-01",
    });

    expectStatus(result, 201);
    // The grace was there while the payment was on its way; keeping it would store a grace
    // earlier than the period it extends, which the database refuses.
    expect(String(result.body.message)).toContain("The grace to 01 Dec 2027 is gone: it was there while this payment was on its way.");

    const stored = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(schoolOne.id) } });
    expect(stored.graceEndsAt).toBeNull();
    expect(stored.currentPeriodEndsAt.toISOString().slice(0, 10)).toBe("2028-01-01");
  });

  it("never moves a period backwards, however old the dates on the payment are", async () => {
    const result = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "450",
      method: "OTHER",
      coversFrom: "2026-01-01",
      coversTo: "2026-06-01",
    });
    expectStatus(result, 201);
    // No "the period now runs to" clause: it did not move, and saying it did would be a lie.
    expect(String(result.body.message)).not.toContain("The period now runs to");

    const stored = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(schoolOne.id) } });
    expect(stored.currentPeriodEndsAt.toISOString().slice(0, 10)).toBe("2028-01-01");
  });

  it("refuses the payments that would make the ledger say something false", async () => {
    const negative = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "-400",
      method: "CASH",
      coversFrom: "2028-01-01",
      coversTo: "2028-02-01",
    });
    expectStatus(negative, 400);
    expect(negative.body.error).toBe("Amount has to be more than zero. A refund is not a payment, and this ledger records payments.");

    const backwards = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "400",
      method: "CASH",
      coversFrom: "2028-02-01",
      coversTo: "2028-01-01",
    });
    expectStatus(backwards, 400);
    expect(backwards.body.error).toBe("A payment cannot cover 01 Feb 2028 to 01 Jan 2028: the last day is before the first.");

    const noSubscription = await send("record-payment", {
      schoolId: schoolTwo.id,
      amount: "400",
      method: "CASH",
      coversFrom: "2028-01-01",
      coversTo: "2028-02-01",
    });
    expectStatus(noSubscription, 409);
    expect(noSubscription.body.error).toBe("That school has no subscription to record a payment against. Put it on a plan first.");

    const noMethod = await send("record-payment", {
      schoolId: schoolOne.id,
      amount: "400",
      coversFrom: "2028-01-01",
      coversTo: "2028-02-01",
    });
    expectStatus(noMethod, 400);
    expect(noMethod.body.error).toBe("Check the method: Choose how it reached the platform: Bank transfer, Mobile money, Cash, Cheque, Other.");

    expect(await adminPrisma.subscriptionPayment.count()).toBe(6);
  });

  it("retires a plan rather than deleting it, and says who is still on it", async () => {
    const empty = await send("set-plan-availability", { planId: starter.id, isActive: false });
    expectStatus(empty, 200);
    expect(empty.body.error).toBeUndefined();
    expect(String(empty.body.message)).toBe("Starter was deactivated and cannot be chosen for a school. No school is on it.");

    const inUse = await send("set-plan-availability", { planId: plus.id, isActive: false });
    expectStatus(inUse, 200);
    expect(String(inUse.body.message)).toBe(
      "Starter Plus was deactivated and cannot be chosen for a school. 1 school still on it keeps the terms they were given; moving them is a separate decision.",
    );

    // Retired, not removed: the payments recorded against it quote it.
    expect(await adminPrisma.subscriptionPlan.count()).toBe(2);
    const retired = await adminPrisma.subscriptionPlan.findUniqueOrThrow({ where: { id: String(starter.id) } });
    expect(retired.isActive).toBe(false);

    const audit = await auditRows("SUBSCRIPTION_PLAN_DEACTIVATED");
    expect(audit).toHaveLength(2);
    expect(audit.map((row) => (row.details as Json).schoolsOnPlan)).toEqual([1, 0]);

    // And a retired plan is not a choice for a school.
    const refused = await send("put-school-on-plan", { schoolId: schoolTwo.id, planId: starter.id });
    expectStatus(refused, 409);
    expect(refused.body.error).toBe("Starter is deactivated, so a school cannot be put on it. Reactivate the plan first, or choose another one.");

    const back = await send("set-plan-availability", { planId: plus.id, isActive: true });
    expectStatus(back, 200);
    expect(String(back.body.message)).toBe("Starter Plus is active again and can be chosen for a school.");
    expect(await auditRows("SUBSCRIPTION_PLAN_REACTIVATED")).toHaveLength(1);
  });

  it("refuses a school or a plan that is not on this platform", async () => {
    const noSchool = await send("put-school-on-plan", { schoolId: "11111111-1111-4111-8111-111111111111", planId: plus.id });
    expectStatus(noSchool, 404);
    expect(noSchool.body.error).toBe("That school is not on this platform.");

    const noPlan = await send("put-school-on-plan", { schoolId: schoolTwo.id, planId: "22222222-2222-4222-8222-222222222222" });
    expectStatus(noPlan, 404);
    expect(noPlan.body.error).toBe("That plan is not in the catalogue.");
  });

  describe("the ledger as one file", () => {
    /** The download, as text, with the status asserted by the caller. */
    async function download() {
      const response = await exportRoute.GET(get("/api/platform/subscriptions/export"));
      return { status: response.status, headers: response.headers, csv: await response.text() };
    }

    it("refuses to hand the ledger to anybody who is not the platform", async () => {
      signOut();
      const anonymous = await download();
      expect(anonymous.status).toBe(403);
      expect(JSON.parse(anonymous.csv || "{}")?.error).toBe("Platform administrator access is required.");

      signInAsPlatform();
      const forged = await exportRoute.GET(
        new Request(`${ORIGIN}/api/platform/subscriptions/export`, { method: "GET", headers: { origin: "https://evil.example" } }),
      );
      expect(forged.status).toBe(403);

      // Nothing was recorded as downloaded by a caller who never got one.
      expect(await auditRows("SUBSCRIPTION_LEDGER_EXPORTED")).toHaveLength(0);
    });

    it("downloads every school, every receipt and every plan in one file", async () => {
      const { status, headers, csv } = await download();
      expect(status, `download answered ${status}: ${csv.slice(0, 300)}`).toBe(200);
      expect(headers.get("content-type")).toMatch(/text\/csv/);
      expect(headers.get("content-disposition")).toMatch(/attachment; filename="schooldesk-subscriptions-\d{2}-\d{2}-\d{4}\.csv"/);
      expect(headers.get("cache-control")).toMatch(/no-store/);

      // Three sections, because the three questions have different shapes.
      expect(csv).toContain('"Schools"');
      expect(csv).toContain('"Receipts"');
      expect(csv).toContain('"Plans"');

      // Both schools, one of them not on a plan, and the plan they are on.
      expect(csv).toContain("Sankore Basic School");
      expect(csv).toContain("Asante Mampong Basic School");
      expect(csv).toContain("Starter Plus");
      expect(csv).toContain("Not on a plan");

      // Every receipt recorded so far, and the honest line about what charged nothing.
      expect(csv).toContain("SUB-2026-0001");
      expect(csv).toContain("SUB-2026-0002");
      expect(csv).toContain("SchoolDesk charged nothing");

      // A file is a thing an operator reads, so it says how it was made and what it holds.
      expect(csv).toContain("Downloaded by");
      expect(csv).toContain(String(platform.email));
      expect(csv).toContain("Owed each month");
      expect(csv).not.toMatch(/route\.ts|tx\.|prisma|at Object\./i);
    });

    it("orders the receipts newest first, across every school", async () => {
      const { csv } = await download();
      const receiptSection = csv.slice(csv.indexOf('"Receipts"'));
      const first = receiptSection.indexOf("SUB-2026-0002");
      const second = receiptSection.indexOf("SUB-2026-0001");
      // 0002 was recorded after 0001, so it is the one an operator reads first.
      expect(first).toBeGreaterThan(-1);
      expect(second).toBeGreaterThan(first);
    });

    it("records the download, with the counts it holds and no actor missing", async () => {
      // Compared against the ledger as it is rather than against numbers written into this
      // test: the steps above record payments, so the count is whatever the ledger holds.
      const ledger = await workspace();
      const audit = await auditRows("SUBSCRIPTION_LEDGER_EXPORTED");
      expect(audit.length).toBeGreaterThan(0);
      const latest = audit[0];
      expect(latest?.actorUserId).toBe(platform.id);
      expect(latest?.entityType).toBe("SubscriptionLedger");
      expect(latest?.entityId).toBeNull();
      expect(latest?.details as Json).toMatchObject({
        source: "platform_subscriptions",
        plans: ledger.plans.length,
        schools: ledger.counts.schools,
        subscribed: ledger.counts.subscribed,
        payments: ledger.counts.payments,
      });
      // One download, one row: the record is written after the file is assembled, so a
      // download is never counted twice and never misses.
      const again = await download();
      expect(again.status).toBe(200);
      expect(await auditRows("SUBSCRIPTION_LEDGER_EXPORTED")).toHaveLength(audit.length + 1);
    });
  });

  describe("the platform's own settings", () => {
    async function saveSettings(values: Record<string, unknown>) {
      return call(settingsRoute.POST, post("/api/platform/settings", values));
    }

    it("saves the settings an operator posts, and only those", async () => {
      const result = await saveSettings({
        REGISTRATION_OPEN: false,
        SUPPORT_EMAIL: "support@schooldesk.test",
        SUPPORT_PHONE: "0302 000 000",
      });

      expectStatus(result, 200);
      expect(String(result.body.message)).toBe(
        "Platform settings saved: public registration open → closed, support email not set → “support@schooldesk.test”, " +
          "support phone not set → 0302 000 000. Public registration is now closed, so the registration screen says so and the API refuses a new school.",
      );
      expect(result.body.registrationOpen).toBe(false);

      const rows = await adminPrisma.platformSetting.findMany({ orderBy: { key: "asc" } });
      expect(rows.map((row) => [row.key, row.value])).toEqual([
        ["REGISTRATION_OPEN", "false"],
        ["SUPPORT_EMAIL", "support@schooldesk.test"],
        // Stored as it is dialled, not as it was typed: the registration screen has to be able
        // to put it in a `tel:` link, and a local shape only makes sense in Ghana.
        ["SUPPORT_PHONE", "+233302000000"],
      ]);
      // The key nobody posted is not written at all, so it keeps reading as its default.
      expect(rows.some((row) => row.key === "REGISTRATION_NOTICE")).toBe(false);

      const audit = await auditRows("PLATFORM_SETTINGS_UPDATED");
      expect(audit).toHaveLength(1);
      expect(audit[0]?.actorUserId).toBe(platform.id);
      expect((audit[0]?.details as Json).keys).toBe("REGISTRATION_OPEN,SUPPORT_EMAIL,SUPPORT_PHONE");
    });

    it("refuses to save settings that already say that", async () => {
      const result = await saveSettings({ REGISTRATION_OPEN: false, SUPPORT_EMAIL: "support@schooldesk.test", SUPPORT_PHONE: "0302 000 000" });
      expectStatus(result, 409);
      expect(result.body.error).toBe("Nothing to save: the settings already say that.");
      expect(await auditRows("PLATFORM_SETTINGS_UPDATED")).toHaveLength(1);
    });

    it("accepts the boolean a checkbox posts and the word a hand-posted form sends", async () => {
      const posted = await saveSettings({ REGISTRATION_OPEN: true });
      expectStatus(posted, 200);
      expect(posted.body.registrationOpen).toBe(true);
      expect((await adminPrisma.platformSetting.findUniqueOrThrow({ where: { key: "REGISTRATION_OPEN" } })).value).toBe("true");

      const word = await saveSettings({ REGISTRATION_OPEN: "off" });
      expectStatus(word, 200);
      expect(word.body.registrationOpen).toBe(false);
      expect((await adminPrisma.platformSetting.findUniqueOrThrow({ where: { key: "REGISTRATION_OPEN" } })).value).toBe("false");

      // An unrecognised word reads as open — closing the door is the destructive act — and
      // the screen says so rather than hiding a value it did not write.
      const unrecognised = await adminPrisma.platformSetting.update({ where: { key: "REGISTRATION_OPEN" }, data: { value: "perhaps" } });
      expect(unrecognised.value).toBe("perhaps");
      const read = await call(settingsRoute.GET, get("/api/platform/settings"));
      expectStatus(read, 200);
      expect(read.body.registrationOpen).toBe(true);
      expect(read.body.storedOpenValue).toBe("perhaps");
      expect(read.body.openValueRecognised).toBe(false);

      await saveSettings({ REGISTRATION_OPEN: "true" });
    });

    it("reads the settings back to an operator, and refuses everybody else", async () => {
      const read = await call(settingsRoute.GET, get("/api/platform/settings"));
      expectStatus(read, 200);
      expect(read.body.keys).toEqual(["REGISTRATION_OPEN", "REGISTRATION_NOTICE", "SUPPORT_EMAIL", "SUPPORT_PHONE"]);
      expect(read.body.registrationOpen).toBe(true);
      expect(read.body.supportEmail).toBe("support@schooldesk.test");
      expect(read.body.supportLine).toBe("email support@schooldesk.test or call 0302 000 000");
      expect((read.body.rows as Json[]).map((row) => row.label)).toEqual([
        "Public registration",
        "Notice on the registration screen",
        "Support email",
        "Support phone",
      ]);

      // What this deployment is configured to do, as booleans and short labels: no key, no
      // secret and no connection string reaches a browser from here.
      const deployment = read.body.deployment as Json;
      expect(deployment.paymentProvider).toBe(false);
      expect(deployment.notificationProvider).toBe("record-only");
      expect(JSON.stringify(read.body)).not.toMatch(/DATABASE_URL|AUTH_SECRET|postgres:\/\//);

      signOut();
      const refused = await call(settingsRoute.GET, get("/api/platform/settings"));
      expectStatus(refused, 403);
      const refusedWrite = await saveSettings({ SUPPORT_EMAIL: "attacker@example.com" });
      expectStatus(refusedWrite, 403);
      expect((await adminPrisma.platformSetting.findUniqueOrThrow({ where: { key: "SUPPORT_EMAIL" } })).value).toBe("support@schooldesk.test");
    });

    it("refuses a settings form that is not a settings form", async () => {
      const tooLong = await saveSettings({ REGISTRATION_NOTICE: "n".repeat(301) });
      expectStatus(tooLong, 400);
      expect(tooLong.body.error).toBe("Check the notice on the registration screen: A notice is 300 characters or fewer.");

      const notJson = await call(
        settingsRoute.POST,
        new Request(`${ORIGIN}/api/platform/settings`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: "{" }),
      );
      expectStatus(notJson, 400);
      expect(notJson.body.error).toMatch(/check the form/i);
    });
  });

  describe("the gate on the front door", () => {
    const form = {
      adminName: "Ama Boateng",
      password: ADMIN_PASSWORD,
      privacyAccepted: true,
    };

    /**
     * Each registration attempt is charged against the caller's address, so a test that
     * means to register gives itself an address of its own: eight attempts is the ceiling,
     * and a suite that shared one address would start refusing for a reason of its own
     * making.
     */
    function register(payload: Record<string, unknown>, address: string) {
      return call(registerRoute.POST, post("/api/schools/register", payload, { "x-forwarded-for": address }));
    }

    it("refuses a new school while registration is closed, without spending its allowance", async () => {
      const closed = await call(settingsRoute.POST, post("/api/platform/settings", { REGISTRATION_OPEN: "false" }));
      expectStatus(closed, 200);
      expect(closed.body.registrationOpen).toBe(false);

      const address = "196.61.32.10";
      const schoolsBefore = await adminPrisma.school.count();

      // Nine refusals: more than the eight an address is allowed before the limiter locks it.
      // None of them may cost an attempt, because a closed door is the platform's answer, not
      // the school's failure — and if it did cost one, reopening would find the school locked
      // out by refusals it never got past.
      for (let attempt = 0; attempt < 9; attempt += 1) {
        const refused = await register(
          { ...form, schoolName: `Turned Away ${attempt}`, adminName: "Ama Boateng", email: `turned.away.${attempt}@example.com`, phone: `024412${String(3900 + attempt)}` },
          address,
        );
        expectStatus(refused, 403);
        expect(refused.body.error).toBe(
          "SchoolDesk is not registering new schools at the moment. To be added by hand, email support@schooldesk.test or call 0302 000 000.",
        );
        expect(refused.body.supportLine).toBe("email support@schooldesk.test or call 0302 000 000");
      }

      expect(await adminPrisma.school.count()).toBe(schoolsBefore);
      expect(await adminPrisma.user.count({ where: { email: { startsWith: "turned.away." } } })).toBe(0);
      expect(await adminPrisma.rateLimitBucket.count()).toBe(0);

      // The same address, once the door is open again, gets straight through.
      const reopened = await call(settingsRoute.POST, post("/api/platform/settings", { REGISTRATION_OPEN: "true" }));
      expectStatus(reopened, 200);

      const admitted = await register(
        { ...form, schoolName: "Kwahu Presbyterian Basic School", email: "ama.head@kwahu-presby.test", phone: "0244123991" },
        address,
      );
      expectStatus(admitted, 201);
      expect(admitted.body.message).toBe("Your school workspace is ready. Sign in with your email and school code.");
      Object.assign(registered, {
        id: String(admitted.body.schoolCode),
        name: String(admitted.body.schoolName),
        slug: String(admitted.body.schoolCode),
      });
    });

    it("gives a school that registers itself a trial, and names nobody in the audit row", async () => {
      expect(registered.name).toBe("Kwahu Presbyterian Basic School");
      // Starter is retired, so the first active plan in catalogue order is Starter Plus.
      expect(registered.slug).toMatch(/^kwahu-presbyterian-basic-school-/);

      const school = await adminPrisma.school.findUniqueOrThrow({ where: { slug: String(registered.slug) } });
      const subscription = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: school.id } });
      expect(subscription.status).toBe("TRIAL");
      expect(subscription.planId).toBe(plus.id);
      expect(subscription.startedAt.toISOString().slice(0, 10)).toBe(dayKey(0));
      expect(subscription.currentPeriodEndsAt.toISOString().slice(0, 10)).toBe(dayKey(30));
      expect(subscription.graceEndsAt).toBeNull();
      expect(subscription.createdById).toBeNull();

      // The row exists because registering created it, and there is no signed-in person to
      // attribute it to — so it is the system's, with the screen it came from named instead.
      const started = await auditRows("SCHOOL_SUBSCRIPTION_STARTED");
      const fromRegistration = started.filter((row) => (row.details as Json).source === "registration");
      expect(fromRegistration).toHaveLength(1);
      expect(fromRegistration[0]?.actorUserId).toBeNull();
      expect(fromRegistration[0]?.entityId).toBe(subscription.id);
      expect(fromRegistration[0]?.details as Json).toMatchObject({
        school: "Kwahu Presbyterian Basic School",
        planCode: "PLUS",
        status: "TRIAL",
        trialDays: 30,
        periodEndsAt: dayKey(30),
      });

      // The school's own audit log still has its registration row: writing the subscription
      // must not have displaced it.
      const registered_ = await adminPrisma.schoolAuditLog.findMany({ where: { schoolId: school.id, action: "SCHOOL_REGISTERED" } });
      expect(registered_).toHaveLength(1);
    });

    it("registers a school even with no active plan, and says it has no trial", async () => {
      const retired = await send("set-plan-availability", { planId: plus.id, isActive: false });
      expectStatus(retired, 200);

      const result = await register(
        { ...form, schoolName: "Adisadel Model School", adminName: "Kofi Mensah", email: "kofi.head@adisadel-model.test", phone: "0244123992" },
        "196.61.32.11",
      );
      expectStatus(result, 201);
      // Told plainly that there is no plan, rather than handed a message promising a trial it
      // does not have.
      expect(result.body.planName).toBeNull();
      expect(result.body.trialDays).toBe(0);

      const school = await adminPrisma.school.findUniqueOrThrow({ where: { slug: String(result.body.schoolCode) } });
      expect(await adminPrisma.schoolSubscription.count({ where: { schoolId: school.id } })).toBe(0);

      // With no plan on record there is no limit either: the school is not locked out of
      // enrolling a pupil because an operator has not got round to the catalogue.
      const ledger = await workspace();
      const view = ledger.schools.find((row) => row.schoolId === school.id);
      expect(view?.subscription).toBeNull();
      expect(view?.pupilHeadroom).toBeNull();
      expect(ledger.planForNewSchools).toBeNull();
    });
  });

  /**
   * Moving a school between plans by hand, and what the platform is told when the plan it
   * chose does not fit the school it chose it for.
   *
   * The move itself has always worked from the ledger. What it never did was ask whether the
   * school fits: an operator could put a school of 600 pupils on a plan for 200 and get back
   * "was updated: plan Standard → Starter", with the consequence arriving a week later as a
   * headteacher's refusal that blames the headteacher. These tests pin the count, the sentence
   * and the fact that the move still happens — because a plan too small is the platform's to
   * put right, and refusing the move would mean a school that has outgrown its plan could
   * never be moved to a cheaper one.
   */
  describe("moving a school between plans by hand", () => {
    const fitSchool: Json = {};
    const tiny: Json = {};
    const roomy: Json = {};

    /** The school's own reading of its entitlement, through the app's transaction type. */
    function entitlementOf(schoolId: unknown) {
      return adminPrisma.$transaction((tx) => ledgerServices.getSchoolEntitlement(tx, String(schoolId)));
    }

    function directoryOf() {
      return adminPrisma.$transaction((tx) => ledgerServices.getPlatformSchoolDirectory(tx));
    }

    it("counts the school it is about to move, and says nothing when the plan fits", async () => {
      const created = await adminPrisma.school.create({ data: { name: "Fit Demonstration School", slug: "fit-demo" } });
      Object.assign(fitSchool, { id: created.id, name: created.name });
      // Three pupils and two staff, written by the harness: this block is about what a move
      // does to a school that already has people in it, not about admitting them.
      for (const [index, fullName] of ["Efua Danquah", "Yaw Boateng"].entries()) {
        const user = await adminPrisma.user.create({ data: { fullName, email: `fit.staff${index}@example.com`, status: "ACTIVE" } });
        const membership = await adminPrisma.schoolMembership.create({ data: { schoolId: created.id, userId: user.id, status: "ACTIVE" } });
        await adminPrisma.schoolMembershipRole.create({
          data: { schoolId: created.id, membershipId: membership.id, role: index === 0 ? "SCHOOL_ADMIN" : "TEACHER" },
        });
      }
      for (const index of [1, 2, 3]) {
        await adminPrisma.student.create({
          data: { schoolId: created.id, admissionNumber: `FIT-${index}`, fullName: `Fit Pupil ${index}`, status: "ACTIVE" },
        });
      }

      const made = await send("create-plan", {
        code: "roomy",
        name: "Roomy",
        monthlyAmount: "900",
        pupilLimit: "500",
        staffSeatLimit: "20",
        trialDays: "30",
        sortOrder: "20",
      });
      expectStatus(made, 201);
      Object.assign(roomy, { id: String(made.body.planId) });

      const result = await send("put-school-on-plan", { schoolId: fitSchool.id, planId: roomy.id, status: "ACTIVE" });
      expectStatus(result, 200);
      expect(result.body.message).toBe("Fit Demonstration School was put on Roomy (ROOMY) as active, 30 days left.");
      expect((result.body.fit as Json).fits).toBe(true);
      expect((result.body.fit as Json).sentence).toBeNull();

      const audit = await auditRows("SCHOOL_SUBSCRIPTION_STARTED");
      const row = audit.find((entry) => (entry.details as Json).school === "Fit Demonstration School");
      // No overflow keys at all, rather than zeros: a detail nobody wrote is different from a
      // detail that says nothing happened, and the log reads better without the noise.
      expect(row?.details as Json).not.toHaveProperty("pupilsOver");
      expect(row?.details as Json).not.toHaveProperty("seatsOver");
    });

    it("moves a school onto a plan too small for it, and says exactly what it is over", async () => {
      const made = await send("create-plan", {
        code: "tiny",
        name: "Tiny",
        monthlyAmount: "50",
        pupilLimit: "2",
        staffSeatLimit: "1",
        trialDays: "30",
        sortOrder: "21",
      });
      expectStatus(made, 201);
      Object.assign(tiny, { id: String(made.body.planId) });

      const result = await send("put-school-on-plan", { schoolId: fitSchool.id, planId: tiny.id });
      // Made, not refused. The status code is the point of this assertion: a 409 here would
      // mean an operator cannot move a school down, which is a decision the platform is
      // entitled to make.
      expectStatus(result, 200);
      expect(result.body.message).toBe(
        "Fit Demonstration School was updated: plan Roomy → Tiny. " +
          "Fit Demonstration School does not fit Tiny: 3 active pupils where the plan allows 2, and 2 active staff where the plan allows 1. " +
          "Nothing is locked out by this, so raise the plan's limits or move the school to a plan that fits.",
      );
      expect(result.body.fit as Json).toMatchObject({ pupilsOver: 1, seatsOver: 1, fits: false });

      // The move happened: what the reply warned about is the state the school is now in.
      const stored = await adminPrisma.schoolSubscription.findUniqueOrThrow({ where: { schoolId: String(fitSchool.id) } });
      expect(stored.planId).toBe(tiny.id);

      const audit = await auditRows("SCHOOL_SUBSCRIPTION_CHANGED");
      const row = audit.find((entry) => (entry.details as Json).school === "Fit Demonstration School");
      expect(row?.actorUserId).toBe(platform.id);
      expect(row?.details as Json).toMatchObject({ planCode: "TINY", changes: "plan Roomy → Tiny", pupilsOver: 1, seatsOver: 1 });
    });

    it("lets the school read that it is over, and who can put it right", async () => {
      const entitlement = await entitlementOf(fitSchool.id);
      expect(entitlement).not.toBeNull();
      expect(entitlement?.isOverLimit).toBe(true);
      expect(entitlement?.pupilsOver).toBe(1);
      expect(entitlement?.seatsOver).toBe(1);
      // Floored at zero rather than negative: a screen that says "room for -1 pupils" is not a
      // sentence anybody can act on, which is why the overflow is kept beside it.
      expect(entitlement?.pupilHeadroom).toBe(0);
      expect(entitlement?.seatHeadroom).toBe(0);
      expect(entitlement?.overLimitSentence).toMatch(/^Tiny is smaller than this school right now — 3 active pupils where the plan allows 2, and 2 active staff where the plan allows 1\./);
      expect(entitlement?.overLimitSentence).toMatch(/Nothing here is locked/);
      expect(entitlement?.overLimitSentence).toMatch(/Ask the platform team to move this school to a plan that fits/);
      // The plan sentence is still the plan sentence: being over does not replace what the
      // school is on, it adds to it.
      expect(entitlement?.sentence).toMatch(/^You are on the Tiny plan/);
      expect(entitlement?.sentence).not.toMatch(/does not fit/);
    });

    it("lists every school with what it is on and whether it fits", async () => {
      const directory = await directoryOf();
      // Every school the suite has made, not just this block's: the directory is the screen an
      // operator reads to find the schools that need moving.
      expect(directory.length).toBeGreaterThanOrEqual(3);

      const row = directory.find((entry) => entry.id === fitSchool.id);
      expect(row).toMatchObject({
        name: "Fit Demonstration School",
        slug: "fit-demo",
        planName: "Tiny",
        planCode: "TINY",
        pupilCount: 3,
        seatCount: 2,
        membershipCount: 2,
      });
      expect(row?.fit).toMatchObject({ pupilLimit: 2, seatLimit: 1, pupilsOver: 1, seatsOver: 1, fits: false });
      expect(row?.fit?.sentence).toMatch(/does not fit Tiny/);

      // A school nobody has put on a plan has no fit to report, and says so with `null` rather
      // than with zeros that would read as a plan allowing nothing.
      const unplanned = directory.find((entry) => entry.id === schoolTwo.id);
      expect(unplanned?.planId).toBeNull();
      expect(unplanned?.fit).toBeNull();
      expect(unplanned?.periodEndsAtLabel).toBeNull();
    });

    it("moves the school back onto a plan that fits, and stops saying it is over", async () => {
      const result = await send("put-school-on-plan", { schoolId: fitSchool.id, planId: roomy.id });
      expectStatus(result, 200);
      expect(result.body.message).toBe("Fit Demonstration School was updated: plan Tiny → Roomy.");
      expect((result.body.fit as Json).fits).toBe(true);

      const entitlement = await entitlementOf(fitSchool.id);
      expect(entitlement?.isOverLimit).toBe(false);
      expect(entitlement?.overLimitSentence).toBeNull();
      expect(entitlement?.pupilHeadroom).toBe(497);
      expect(entitlement?.seatHeadroom).toBe(18);
    });
  });

  /**
   * The platform's one change to a school's staff: who holds which role.
   *
   * This is the screen every school-side refusal points at and that did not exist. A school
   * may not demote its own last leadership account, because a workspace nobody can administer
   * cannot be recovered from inside itself — so the platform may, since it has a way back in
   * that the school does not. What it may not do is do it quietly: the change lands in the
   * school's own log marked as the platform's, and in the platform's with the operator named.
   */
  describe("what the platform may change about a school's staff", () => {
    const roleSchool: Json = {};
    /** Keyed by the name the fixture gave them, so a step can say who it means. */
    const members: Record<string, Json> = {};

    function staffPath(schoolId: unknown) {
      return `/api/platform/schools/${String(schoolId)}/staff`;
    }

    function readStaff(schoolId: unknown) {
      return callWith(platformStaffRoute.GET, get(staffPath(schoolId)), { params: Promise.resolve({ schoolId: String(schoolId) }) });
    }

    function changeRoles(schoolId: unknown, membershipId: unknown, roles: unknown) {
      return callWith(
        platformStaffRoute.PATCH,
        patch(staffPath(schoolId), { membershipId, roles }),
        { params: Promise.resolve({ schoolId: String(schoolId) }) },
      );
    }

    /** The roles a member holds now, read back through the harness. */
    function rolesOf(name: string) {
      return adminPrisma.schoolMembershipRole.findMany({
        where: { schoolId: String(roleSchool.id), membershipId: String(members[name]?.membershipId) },
        select: { role: true },
        orderBy: { role: "asc" },
      });
    }

    it("refuses to show a school's staff to anybody who is not the platform", async () => {
      // Four members: the only leadership account, an ordinary teacher, a teacher who is also
      // a pupil's guardian, and a guardian who is not a member of staff at all. The last two
      // are the ones a role editor has to get right, because both hold a membership in the
      // same table and only one of them is somebody the school employs.
      const created = await adminPrisma.school.create({ data: { name: "Role Change Demonstration School", slug: "role-demo" } });
      Object.assign(roleSchool, { id: created.id, name: created.name });
      for (const [name, fullName, roles] of [
        ["admin", "Nana Adjei", ["SCHOOL_ADMIN"]],
        ["teacher", "Kofi Mensah", ["TEACHER"]],
        ["teacherGuardian", "Abena Osei", ["TEACHER", "PARENT"]],
        ["guardian", "Kwesi Appiah", ["PARENT"]],
        // Typed as roles rather than as words: the fixture writes them straight into
        // `SchoolMembershipRole`, and a cast at that end would hide a role nobody employs.
      ] as Array<[string, string, SchoolRole[]]>) {
        const user = await adminPrisma.user.create({ data: { fullName, email: `${name}@role-demo.example.com`, status: "ACTIVE" } });
        const membership = await adminPrisma.schoolMembership.create({ data: { schoolId: created.id, userId: user.id, status: "ACTIVE" } });
        for (const role of roles) {
          await adminPrisma.schoolMembershipRole.create({ data: { schoolId: created.id, membershipId: membership.id, role } });
        }
        Object.assign(members, { [name]: { userId: user.id, membershipId: membership.id, fullName, roles } });
      }

      signOut();
      const anonymous = await readStaff(roleSchool.id);
      expectStatus(anonymous, 403);
      expect(anonymous.body.error).toBe("Platform administrator access is required.");

      // A signed-in school member is not the platform either, however senior they are in their
      // own workspace.
      session.user = { id: String(members.admin.userId), email: "admin@role-demo.example.com", isPlatformAdmin: false, mustChangePassword: false };
      const schoolMember = await readStaff(roleSchool.id);
      expectStatus(schoolMember, 403);

      // Nor is an operator who has not chosen their own password yet.
      session.user = { id: String(platform.id), email: String(platform.email), isPlatformAdmin: true, mustChangePassword: true };
      const provisional = await readStaff(roleSchool.id);
      expectStatus(provisional, 403);
      signInAsPlatform();
    });

    it("reads a school's staff, with the roles each holds and whether they can sign in", async () => {
      const result = await readStaff(roleSchool.id);
      expectStatus(result, 200);
      expect(result.body.schoolName).toBe("Role Change Demonstration School");
      expect(result.body.counts as Json).toEqual({ members: 4, canSignIn: 4, activeLeaders: 1 });
      // The roles an operator may give, with the labels the school's own screen uses: one set
      // of words, so the platform's form and the school's pills cannot disagree.
      expect(result.body.assignableRoles as Array<Json>).toEqual([
        { role: "SCHOOL_ADMIN", label: "School administrator" },
        { role: "HEADTEACHER", label: "Headteacher" },
        { role: "BURSAR", label: "Bursar / accountant" },
        { role: "TEACHER", label: "Teacher" },
      ]);

      const staff = result.body.staff as Array<Json>;
      const admin = staff.find((row) => row.fullName === "Nana Adjei");
      expect(admin).toMatchObject({ roles: ["SCHOOL_ADMIN"], isLeadership: true, canSignIn: true, isLastActiveLeader: true, isGuardianToo: false });
      const guardian = staff.find((row) => row.fullName === "Kwesi Appiah");
      expect(guardian).toMatchObject({ roles: ["PARENT"], isLeadership: false, isGuardianToo: true });
      const both = staff.find((row) => row.fullName === "Abena Osei");
      expect(both).toMatchObject({ roles: ["TEACHER", "PARENT"], isGuardianToo: true, isLastActiveLeader: false });
    });

    it("promotes a teacher to headteacher, which used to mean editing the database", async () => {
      const result = await changeRoles(roleSchool.id, members.teacher.membershipId, ["HEADTEACHER", "TEACHER"]);
      expectStatus(result, 200);
      expect(result.body.message).toBe("Kofi Mensah now holds Headteacher and Teacher. Added: Headteacher.");
      expect(result.body.roles).toEqual(["HEADTEACHER", "TEACHER"]);

      const stored = await rolesOf("teacher");
      expect(stored.map((row) => row.role).sort()).toEqual(["HEADTEACHER", "TEACHER"]);

      // Both logs. The school's own, so a headteacher who finds a colleague promoted can read
      // who did it and that it was not somebody inside the school.
      const schoolLog = await adminPrisma.schoolAuditLog.findMany({
        where: { schoolId: String(roleSchool.id), action: "STAFF_ROLES_CHANGED" },
        orderBy: { createdAt: "desc" },
      });
      expect(schoolLog).toHaveLength(1);
      expect(schoolLog[0]?.actorUserId).toBe(platform.id);
      expect(schoolLog[0]?.entityType).toBe("SchoolMembershipRole");
      expect(schoolLog[0]?.entityId).toBe(members.teacher.membershipId);
      expect(schoolLog[0]?.details as Json).toMatchObject({
        source: "platform_schools",
        changedByPlatform: true,
        staffName: "Kofi Mensah",
        previousRoles: "Teacher",
        roles: "Headteacher and Teacher",
        added: "Headteacher",
      });

      // And the platform's, so an operator's decisions about another school's staff are
      // attributable to them by name.
      const platformLog = await auditRows("PLATFORM_STAFF_ROLES_CHANGED");
      expect(platformLog).toHaveLength(1);
      expect(platformLog[0]?.actorUserId).toBe(platform.id);
      expect(platformLog[0]?.details as Json).toMatchObject({ staffName: "Kofi Mensah", roles: "Headteacher and Teacher" });
      expect(platformLog[0]?.details as Json).not.toHaveProperty("leavesNoLeadership");
    });

    it("keeps a guardian's access that the form did not mention", async () => {
      const result = await changeRoles(roleSchool.id, members.teacherGuardian.membershipId, ["BURSAR"]);
      expectStatus(result, 200);
      expect(result.body.message).toBe(
        "Abena Osei now holds Bursar / accountant. Added: Bursar / accountant. No longer: Teacher. " +
          "Their access as a parent or guardian is untouched, because it belongs to the pupil's record.",
      );
      // The reply carries the set as it is now stored, guardian's role included: it is the
      // answer to "what does this person hold", and a reply that listed only the staff roles
      // would be a second, shorter truth about the same row.
      expect(result.body.roles).toEqual(["BURSAR", "PARENT"]);
      expect((await rolesOf("teacherGuardian")).map((row) => row.role).sort()).toEqual(["BURSAR", "PARENT"]);
    });

    it("refuses a guardian, who is not a member of staff", async () => {
      const result = await changeRoles(roleSchool.id, members.guardian.membershipId, ["TEACHER"]);
      expectStatus(result, 400);
      expect(result.body.error).toBe("That account is a parent or guardian, not a member of staff. Manage it from the pupil's record.");
      expect((await rolesOf("guardian")).map((row) => row.role)).toEqual(["PARENT"]);
    });

    it("refuses a set of roles that would not change anything", async () => {
      const written = (await auditRows("PLATFORM_STAFF_ROLES_CHANGED")).length;
      const result = await changeRoles(roleSchool.id, members.teacher.membershipId, ["TEACHER", "HEADTEACHER"]);
      expectStatus(result, 409);
      expect(result.body.error).toBe("Kofi Mensah already holds Headteacher and Teacher. Nothing was changed.");
      // A save that changes nothing is either a mistake or a stale form; both are worth saying
      // out loud rather than answering with a success nobody can tell from a real change. And
      // nothing was logged: counted as a difference rather than as a total, because the total
      // depends on how many changes the steps before this one made.
      expect(await auditRows("PLATFORM_STAFF_ROLES_CHANGED")).toHaveLength(written);
    });

    it("refuses a role a school does not employ, and an empty set", async () => {
      const guardianRole = await changeRoles(roleSchool.id, members.teacher.membershipId, ["PARENT"]);
      expectStatus(guardianRole, 400);
      expect(guardianRole.body.error).toBe(
        "Choose from the roles a school employs: School administrator, Headteacher, Bursar / accountant and Teacher.",
      );

      const none = await changeRoles(roleSchool.id, members.teacher.membershipId, []);
      expectStatus(none, 400);
      expect(none.body.error).toBe("Choose at least one role. An account with no roles can sign in and see nothing, which helps nobody.");

      // A hand-posted body is checked against the same list, so the form cannot widen it.
      const invented = await changeRoles(roleSchool.id, members.teacher.membershipId, ["SUPERUSER"]);
      expectStatus(invented, 400);
      expect((await rolesOf("teacher")).map((row) => row.role).sort()).toEqual(["HEADTEACHER", "TEACHER"]);
    });

    it("refuses a member of staff who belongs to another school", async () => {
      const written = (await auditRows("PLATFORM_STAFF_ROLES_CHANGED")).length;
      const result = await changeRoles(schoolTwo.id, members.teacher.membershipId, ["BURSAR"]);
      expectStatus(result, 404);
      expect(result.body.error).toBe("That member of staff does not belong to this school.");
      // And nothing was written anywhere: the refusal is the whole reply.
      expect((await rolesOf("teacher")).map((row) => row.role).sort()).toEqual(["HEADTEACHER", "TEACHER"]);
      expect(await auditRows("PLATFORM_STAFF_ROLES_CHANGED")).toHaveLength(written);
    });

    it("refuses a change posted from another origin, or a body that is not a role form", async () => {
      const forged = await callWith(
        platformStaffRoute.PATCH,
        patch(staffPath(roleSchool.id), { membershipId: members.teacher.membershipId, roles: ["BURSAR"] }, { origin: "https://evil.example" }),
        { params: Promise.resolve({ schoolId: String(roleSchool.id) }) },
      );
      expectStatus(forged, 403);
      expect(forged.body.error).toMatch(/cross-origin/i);

      const notAnId = await changeRoles(roleSchool.id, "not-a-uuid", ["BURSAR"]);
      expectStatus(notAnId, 400);
      expect(notAnId.body.error).toBe("Choose a member of that school's staff.");

      const noRoles = await callWith(
        platformStaffRoute.PATCH,
        patch(staffPath(roleSchool.id), { membershipId: members.teacher.membershipId }),
        { params: Promise.resolve({ schoolId: String(roleSchool.id) }) },
      );
      expectStatus(noRoles, 400);
      expect(noRoles.body.error).toBe("Choose the roles this person should hold.");
      expect((await rolesOf("teacher")).map((row) => row.role).sort()).toEqual(["HEADTEACHER", "TEACHER"]);
    });

    it("demotes the last leadership account, which the school itself is refused, and says what it has done", async () => {
      // Bring the school back to one leadership account, so this is the change a school may
      // not make for itself rather than an ordinary demotion.
      const written = (await auditRows("PLATFORM_STAFF_ROLES_CHANGED")).length;
      const first = await changeRoles(roleSchool.id, members.teacher.membershipId, ["TEACHER"]);
      expectStatus(first, 200);
      const reading = await readStaff(roleSchool.id);
      expect((reading.body.counts as Json).activeLeaders).toBe(1);

      const result = await changeRoles(roleSchool.id, members.admin.membershipId, ["TEACHER"]);
      expectStatus(result, 200);
      expect(result.body.message).toBe(
        "Nana Adjei now holds Teacher. Added: Teacher. No longer: School administrator. " +
          "Role Change Demonstration School now has no leadership account that can sign in, so nothing can be administered from inside it. " +
          "Promote somebody else, or suspend the school in Platform → Schools.",
      );

      // Two more rows than before this step: the teacher brought back down, and the
      // administrator's demotion. Counted as a difference so the assertion is about what this
      // step wrote rather than about how the steps before it were ordered.
      const log = await auditRows("PLATFORM_STAFF_ROLES_CHANGED");
      expect(log).toHaveLength(written + 2);
      expect(log[0]?.details as Json).toMatchObject({ staffName: "Nana Adjei", leavesNoLeadership: true });
      // The one before it is the teacher's demotion, which stranded nobody: there were two
      // leadership accounts that could sign in at the moment it was made.
      expect(log[1]?.details as Json).toMatchObject({ staffName: "Kofi Mensah" });
      expect(log[1]?.details as Json).not.toHaveProperty("leavesNoLeadership");

      // The school's own log says the same thing happened, and that the platform did it.
      const schoolLog = await adminPrisma.schoolAuditLog.findMany({
        where: { schoolId: String(roleSchool.id), action: "STAFF_ROLES_CHANGED" },
        orderBy: { createdAt: "desc" },
      });
      expect(schoolLog[0]?.details as Json).toMatchObject({ staffName: "Nana Adjei", changedByPlatform: true });

      // And the platform can put it back, which is the whole reason it is allowed to take it
      // away: there is always a way in from here.
      const restored = await changeRoles(roleSchool.id, members.admin.membershipId, ["SCHOOL_ADMIN", "HEADTEACHER"]);
      expectStatus(restored, 200);
      expect(String(restored.body.message)).not.toMatch(/no leadership account/);
      expect((await rolesOf("admin")).map((row) => row.role)).toEqual(["SCHOOL_ADMIN", "HEADTEACHER"]);
    });

    it("reads a school that is not on this platform as missing, rather than as empty", async () => {
      const result = await readStaff("11111111-1111-4111-8111-111111111111");
      expectStatus(result, 404);
      expect(result.body.error).toBe("That school is not on this platform.");
    });
  });
});
