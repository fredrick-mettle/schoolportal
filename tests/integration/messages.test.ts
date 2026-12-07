import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { AuthContext, SchoolAuthContext } from "@/lib/auth/context";
import { getAttendanceReportWorkspace } from "@/server/services/attendance-reports";
import { isPrismaClientGenerated, startAppDatabase, type AppDatabase } from "../helpers/app-database";
import { applyDemoSeed } from "../../scripts/demo/apply-seed";

/**
 * The messages a school records, driven against a migrated PostgreSQL server that
 * holds the demo workspace — the same data the hosted preview shows, so the pupils,
 * guardians, phone numbers and absence streaks asserted here are real ones rather
 * than a fixture invented for the test.
 *
 * What this suite has to prove, in the order a headteacher meets it:
 *
 * - publishing an announcement records **one message per person it reaches**, in a
 *   channel that person can actually be reached on, and counts the contacts it could
 *   not reach rather than dropping them silently;
 * - an absence alert is the term report's own follow-up list, not a second opinion
 *   about who is absent, and pressing the button twice records once;
 * - nothing claims to have been sent, because no provider is configured;
 * - withdrawing an announcement keeps the record of what the school said;
 * - the reference key that makes a duplicate impossible is a database invariant, not
 *   a check the service is trusted to perform;
 * - and the route handlers refuse anybody who is not school leadership, anybody who
 *   is not signed in, and anybody calling from another origin.
 *
 * Row-level security is inert here — a local `prisma dev` server is PGlite, which
 * authenticates every connection as its own superuser — so the policies that keep one
 * school's messages away from another are covered by `tests/integration/rls.test.ts`.
 * The session is faked for the reason the write-path suite fakes it: a real one needs
 * a cookie jar and a signed-in browser.
 */

const auth = vi.hoisted(() => ({ context: null as unknown }));

// Replaced outright, the way the write-path suite replaces it: importing the real
// module would pull `next-auth` into the runner, whose `next/server` import does not
// resolve outside a Next build. The routes only ever ask this module for a context.
vi.mock("@/lib/auth/context", () => ({
  getAuthContext: async (): Promise<AuthContext | null> => auth.context as AuthContext | null,
}));

const ORIGIN = "http://localhost:3000";
/** The demo workspace's reserved ids, and the addresses its accounts sign in with. */
const DEMO_SCHOOL_ID = "5eed0000-0000-4000-8000-000000000001";
const BASIC_THREE_ID = "5eed0000-0000-4000-8000-000000000015";
const BASIC_THREE_LABEL = "Basic 3 A";
const HEAD_EMAIL = "head@akosua-demo.test";
const TEACHER_EMAIL = "teacher@akosua-demo.test";
/** The demo workspace as seeded: 25 guardian contacts with numbers, 12 of them in Basic 3 A. */
const GUARDIANS_WHOLE_SCHOOL = 25;
const GUARDIANS_BASIC_THREE = 12;
/** Three staff accounts hold an active membership here; the Super Admin has none. */
const STAFF_ACCOUNTS = 3;
/** A well-formed bcrypt digest, not a usable password: the seed only checks its shape. */
const SEED_PASSWORD_HASH = "$2b$12$00000000000000000000000000000000000000000000000000000";

type Json = Record<string, unknown>;
type CallResult = { status: number; body: Json };
type ArchiveContext = { params: Promise<{ announcementId: string }> };

const runSuite = isPrismaClientGenerated();

function post(pathname: string, payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(payload),
  });
}

async function read(response: Response): Promise<CallResult> {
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

async function call(handler: (request: Request) => Promise<Response>, request: Request): Promise<CallResult> {
  return read(await handler(request));
}

/** The archive route also receives its path parameter, the way Next hands one over. */
async function callArchive(
  handler: (request: Request, context: ArchiveContext) => Promise<Response>,
  announcementId: string,
): Promise<CallResult> {
  return read(
    await handler(post(`/api/school/messages/announcements/${announcementId}`, { action: "archive-announcement" }), {
      params: Promise.resolve({ announcementId }),
    }),
  );
}

describe.skipIf(!runSuite)("messages a school records", () => {
  let database: AppDatabase;
  let adminPrisma: PrismaClient;
  let messages: typeof import("@/server/services/messages");
  let announcementsRoute: typeof import("@/app/api/school/messages/announcements/route");
  let archiveRoute: typeof import("@/app/api/school/messages/announcements/[announcementId]/route");
  let alertsRoute: typeof import("@/app/api/school/messages/absence-alerts/route");

  let head: { id: string; membershipId: string };
  let teacher: { id: string; membershipId: string };

  function schoolContext(user: { id: string; membershipId: string }, roles: SchoolAuthContext["roles"]): SchoolAuthContext {
    return {
      kind: "school",
      userId: user.id,
      schoolId: DEMO_SCHOOL_ID,
      schoolName: "Akosua Model Basic School (demo)",
      slug: "akosua-demo",
      membershipId: user.membershipId,
      roles,
      isDemo: true,
    };
  }

  beforeAll(async () => {
    database = await startAppDatabase(`schooldesk-messages-${process.pid}`);
    process.env.DATABASE_URL = database.url;
    // The default deployment: no provider, so every message is recorded and nothing
    // is sent. Pinned rather than inherited, because a developer's own shell may
    // carry NOTIFICATION_PROVIDER and silently change what these tests assert.
    delete process.env.NOTIFICATION_PROVIDER;
    delete process.env.NOTIFICATION_WEBHOOK_URL;

    const { PrismaClient: Client } = await import("@prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    adminPrisma = new Client({ adapter: new PrismaPg({ connectionString: database.url }) });

    await applyDemoSeed({
      connectionString: database.url,
      passwordHash: SEED_PASSWORD_HASH,
      replace: false,
      log: () => {},
    });

    messages = await import("@/server/services/messages");
    announcementsRoute = await import("@/app/api/school/messages/announcements/route");
    archiveRoute = await import("@/app/api/school/messages/announcements/[announcementId]/route");
    alertsRoute = await import("@/app/api/school/messages/absence-alerts/route");

    head = await account(HEAD_EMAIL);
    teacher = await account(TEACHER_EMAIL);
    auth.context = schoolContext(head, ["SCHOOL_ADMIN", "HEADTEACHER"]);
  }, 240_000);

  async function account(email: string): Promise<{ id: string; membershipId: string }> {
    const user = await adminPrisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    const membership = await adminPrisma.schoolMembership.findFirstOrThrow({
      where: { schoolId: DEMO_SCHOOL_ID, userId: user.id },
      select: { id: true },
    });
    return { id: user.id, membershipId: membership.id };
  }

  afterAll(async () => {
    await adminPrisma?.$disconnect();
    await database?.close();
  });

  it("tells a headteacher what publishing from here would actually do", async () => {
    const workspace = await messages.getMessagesWorkspace({ schoolId: DEMO_SCHOOL_ID, roles: ["HEADTEACHER"] });

    expect(workspace.title).toBe("Messages");
    expect(workspace.schoolName).toBe("Akosua Model Basic School (demo)");
    expect(workspace.isSchoolLeader).toBe(true);
    expect(workspace.provider.id).toBe("record-only");
    expect(workspace.alerts.enabled, "the demo workspace runs absence alerts").toBe(true);
    expect(workspace.alerts.thresholdDays).toBe(3);
    expect(workspace.alerts.activeTermName).toBe("Michaelmas");
    expect(workspace.alerts.classes.map((entry) => entry.label)).toEqual([BASIC_THREE_LABEL, "Basic 4 A"]);
    expect(workspace.limits).toEqual({ titleMax: 120, bodyMax: 480, maxMessages: 400 });
    expect(workspace.guardianChannels.map((entry) => entry.value)).toEqual(["SMS", "WHATSAPP"]);
    // Nothing has been published yet, and the screen says why a message stays put.
    expect(workspace.announcements).toEqual([]);
    expect(workspace.messages).toEqual([]);
    expect(workspace.total).toBe(0);
    expect(workspace.notes.join(" ")).toMatch(/No delivery provider is configured, so nothing here is sent/);

    // A teacher reads the follow-up list on the attendance report but does not
    // message every parent in the school, and gets a reason rather than a blank page.
    const teacherWorkspace = await messages.getMessagesWorkspace({ schoolId: DEMO_SCHOOL_ID, roles: ["TEACHER"] });
    expect(teacherWorkspace.isSchoolLeader).toBe(false);
    expect(teacherWorkspace.announcements).toEqual([]);
    expect(teacherWorkspace.notes.join(" ")).toMatch(/Only school leadership/);
  });

  it("records one message per guardian, and none of them claims to be sent", async () => {
    const result = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: {
        title: "PTA meeting moved",
        body: "The PTA meeting moves to Thursday at 4pm in the school hall.\n\nPlease bring this term's fee receipt.",
        audience: "GUARDIANS",
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recorded).toBe(GUARDIANS_WHOLE_SCHOOL);
    expect(result.unreachable).toBe(0);
    expect(result.channel).toBe("SMS");
    expect(result.className).toBeNull();
    expect(result.delivery, "nothing is configured to send, so nothing was attempted").toEqual({
      provider: "record-only",
      attempted: 0,
      sent: 0,
      failed: 0,
    });

    const announcement = await adminPrisma.announcement.findUniqueOrThrow({
      where: { id: result.announcementId },
      select: {
        schoolId: true,
        title: true,
        body: true,
        audience: true,
        status: true,
        publishedAt: true,
        publishedByUserId: true,
        messageCount: true,
        classId: true,
      },
    });
    expect(announcement).toMatchObject({
      schoolId: DEMO_SCHOOL_ID,
      title: "PTA meeting moved",
      audience: "GUARDIANS",
      status: "PUBLISHED",
      classId: null,
      publishedByUserId: head.id,
      messageCount: GUARDIANS_WHOLE_SCHOOL,
    });
    expect(announcement.publishedAt).toBeInstanceOf(Date);
    // The paragraph break a headteacher typed is flattened: an SMS that arrives as
    // three segments with gaps in it reads as an error on a small phone.
    expect(announcement.body).toContain("\n\n");

    const rows = await adminPrisma.notificationOutbox.findMany({
      where: { schoolId: DEMO_SCHOOL_ID, kind: "ANNOUNCEMENT" },
      select: {
        channel: true,
        recipient: true,
        subject: true,
        body: true,
        status: true,
        provider: true,
        link: true,
        reference: true,
        userId: true,
        sentAt: true,
      },
    });
    expect(rows).toHaveLength(GUARDIANS_WHOLE_SCHOOL);
    expect(new Set(rows.map((row) => row.channel))).toEqual(new Set(["SMS"]));
    expect(new Set(rows.map((row) => row.status))).toEqual(new Set(["RECORDED"]));
    expect(new Set(rows.map((row) => row.provider))).toEqual(new Set(["record-only"]));
    expect(rows.every((row) => row.sentAt === null), "nothing was sent, so nothing has a sent time").toBe(true);
    expect(rows.every((row) => row.link === null), "an announcement carries no credential").toBe(true);
    expect(rows.every((row) => row.subject === null), "an SMS has no subject line").toBe(true);
    // Guardians are reached on the number the office recorded, and every message says
    // which school it is from before it says what it wants.
    expect(rows.every((row) => row.recipient.startsWith("+233"))).toBe(true);
    expect(rows.every((row) => row.body === rows[0]?.body), "one announcement is one text, not 25 drafts").toBe(true);
    expect(rows[0]?.body).toBe(
      "Akosua Model Basic School (demo): PTA meeting moved. The PTA meeting moves to Thursday at 4pm in the school hall. Please bring this term's fee receipt.",
    );
    // One reference per person per announcement, and an account behind each message,
    // so the operator console can show who it was for.
    expect(new Set(rows.map((row) => row.reference)).size).toBe(GUARDIANS_WHOLE_SCHOOL);
    expect(rows.every((row) => row.reference?.startsWith(`announcement:${result.announcementId}:`))).toBe(true);
    expect(rows.every((row) => typeof row.userId === "string")).toBe(true);

    const audit = await adminPrisma.schoolAuditLog.findMany({
      where: { schoolId: DEMO_SCHOOL_ID, action: "ANNOUNCEMENT_PUBLISHED" },
      select: { entityType: true, entityId: true, actorUserId: true, details: true },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entityType).toBe("Announcement");
    expect(audit[0]?.entityId).toBe(result.announcementId);
    expect(audit[0]?.actorUserId).toBe(head.id);
    expect(audit[0]?.details).toMatchObject({
      audience: "Guardians",
      channel: "SMS",
      className: "Whole school",
      messages: GUARDIANS_WHOLE_SCHOOL,
      withoutContact: 0,
      provider: "record-only",
    });

    // The screen now reads back what the school said, in words rather than enums.
    const workspace = await messages.getMessagesWorkspace({ schoolId: DEMO_SCHOOL_ID, roles: ["HEADTEACHER"] });
    expect(workspace.total).toBe(GUARDIANS_WHOLE_SCHOOL);
    expect(workspace.messages).toHaveLength(25);
    expect(workspace.messages[0]).toMatchObject({
      kindLabel: "Announcement",
      statusLabel: "Recorded — not sent",
      about: "Announcement",
      channel: "SMS",
    });
    expect(workspace.announcements).toHaveLength(1);
    expect(workspace.announcements[0]).toMatchObject({
      title: "PTA meeting moved",
      statusLabel: "Published",
      audienceLabel: "Guardians",
      className: null,
      messageCount: GUARDIANS_WHOLE_SCHOOL,
      publishedByName: "Mrs Eleanor Addo",
    });
    expect(workspace.totalPages).toBe(1);
  });

  it("narrows an announcement to one class, and reaches staff by email instead", async () => {
    const narrowed = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: {
        title: "Class excursion",
        body: "Basic 3 pupils go to the cocoa farm on Friday and return by 2pm.",
        audience: "GUARDIANS",
        classId: BASIC_THREE_ID,
      },
    });
    expect(narrowed.ok).toBe(true);
    if (!narrowed.ok) return;
    expect(narrowed.className).toBe(BASIC_THREE_LABEL);
    expect(narrowed.recorded).toBe(GUARDIANS_BASIC_THREE);
    expect(
      await adminPrisma.notificationOutbox.count({
        where: { schoolId: DEMO_SCHOOL_ID, reference: { startsWith: `announcement:${narrowed.announcementId}:` } },
      }),
      "only the guardians of that class are messaged, not the whole school",
    ).toBe(GUARDIANS_BASIC_THREE);

    const staff = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: {
        title: "Staff meeting",
        body: "Staff meeting on Monday at 3pm in the staff room. Bring your registers.",
        audience: "STAFF",
      },
    });
    expect(staff.ok).toBe(true);
    if (!staff.ok) return;
    expect(staff.recorded).toBe(STAFF_ACCOUNTS);
    expect(staff.channel).toBe("EMAIL");

    const staffRows = await adminPrisma.notificationOutbox.findMany({
      where: { schoolId: DEMO_SCHOOL_ID, channel: "EMAIL" },
      select: { recipient: true, subject: true, body: true },
    });
    expect(staffRows).toHaveLength(STAFF_ACCOUNTS);
    expect(staffRows.map((row) => row.recipient).sort()).toEqual([
      "bursar@akosua-demo.test",
      "head@akosua-demo.test",
      "teacher@akosua-demo.test",
    ]);
    expect(staffRows[0]?.subject).toBe("Staff meeting");
    // An email has a subject line, so the title stays there and the body is signed.
    expect(staffRows[0]?.body).toBe(
      "Staff meeting on Monday at 3pm in the staff room. Bring your registers.\n\nAkosua Model Basic School (demo)",
    );

    // A class narrows an announcement to guardians; it means nothing for staff, and
    // the table refuses it even if a caller skips the service.
    const refused = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: { title: "Impossible", body: "This combination cannot be published at all.", audience: "STAFF", classId: BASIC_THREE_ID },
    });
    expect(refused).toMatchObject({ ok: false, reason: "no-class" });
    if (!refused.ok) expect(refused.message).toMatch(/Staff are not organised by class/);
    await expect(
      adminPrisma.announcement.create({
        data: {
          schoolId: DEMO_SCHOOL_ID,
          title: "Smuggled",
          body: "Written straight to the table, past the service.",
          audience: "STAFF",
          classId: BASIC_THREE_ID,
          status: "DRAFT",
        },
      }),
    ).rejects.toThrow(/class_only_narrows_guardians|check/i);

    // A class that belongs to somebody else is not this school's to message.
    expect(
      await messages.publishAnnouncement({
        schoolId: DEMO_SCHOOL_ID,
        actorUserId: head.id,
        input: {
          title: "Another school",
          body: "A class id from a different workspace is refused rather than followed.",
          audience: "GUARDIANS",
          classId: "99999999-9999-4999-8999-999999999999",
        },
      }),
    ).toMatchObject({ ok: false, reason: "no-class" });
  });

  it("counts a guardian it cannot reach instead of quietly dropping them", async () => {
    // One Basic 3 A contact loses the number the office recorded. The publish still
    // succeeds — the other eleven parents are told — but the school has to be able to
    // see that one household heard nothing, because that is the one to phone.
    const link = await adminPrisma.studentGuardian.findFirstOrThrow({
      where: {
        schoolId: DEMO_SCHOOL_ID,
        student: { status: "ACTIVE", enrollments: { some: { classId: BASIC_THREE_ID, status: "ACTIVE", isCurrent: true } } },
      },
      select: { parentProfile: { select: { membership: { select: { user: { select: { id: true, phoneE164: true } } } } } } },
    });
    const contact = link.parentProfile.membership.user;
    expect(contact.phoneE164, "the demo contact starts with a number on file").toBeTruthy();

    try {
      await adminPrisma.user.update({ where: { id: contact.id }, data: { phoneE164: null } });

      const result = await messages.publishAnnouncement({
        schoolId: DEMO_SCHOOL_ID,
        actorUserId: head.id,
        input: {
          title: "Reading books",
          body: "Please send your child's reading book to school on Monday.",
          audience: "GUARDIANS",
          classId: BASIC_THREE_ID,
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.recorded).toBe(GUARDIANS_BASIC_THREE - 1);
      expect(result.unreachable).toBe(1);

      // The wording is the route's, which is the only place it is written, so this is
      // the one service-level test that goes through HTTP.
      const response = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Sports day",
          body: "Sports day is on Saturday at 8am. Please come in the colours of your house.",
          audience: "GUARDIANS",
          classId: BASIC_THREE_ID,
        }),
      );
      expect(response.status).toBe(200);
      expect(String(response.body["message"])).toBe(
        `Announcement recorded for ${GUARDIANS_BASIC_THREE - 1} guardians in ${BASIC_THREE_LABEL}. ` +
          "1 contact has no phone number on file and received nothing. " +
          "No provider is configured, so each message is recorded for a Super Admin to hand on.",
      );
      expect(response.body["unreachable"]).toBe(1);
    } finally {
      await adminPrisma.user.update({ where: { id: contact.id }, data: { phoneE164: contact.phoneE164 } });
    }

    // Put back, and proven put back: the tests that follow count on the whole demo
    // roster being reachable again.
    expect(await adminPrisma.user.findUniqueOrThrow({ where: { id: contact.id }, select: { phoneE164: true } })).toEqual({
      phoneE164: contact.phoneE164,
    });
  });

  it("sends a guardian announcement as WhatsApp when the school asks for it", async () => {
    const result = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: {
        title: "Mid-term break",
        body: "Pupils go home on Friday after lunch and return on Monday morning.",
        audience: "GUARDIANS",
        channel: "WHATSAPP",
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.channel).toBe("WHATSAPP");
    expect(result.recorded).toBe(GUARDIANS_WHOLE_SCHOOL);

    const rows = await adminPrisma.notificationOutbox.findMany({
      where: { schoolId: DEMO_SCHOOL_ID, channel: "WHATSAPP" },
      select: { recipient: true, body: true },
    });
    expect(rows).toHaveLength(GUARDIANS_WHOLE_SCHOOL);
    // Same number, same text: only the channel changes, so a school that switches
    // provider later has a consistent record to compare against.
    expect(rows[0]?.body).toMatch(/^Akosua Model Basic School \(demo\): Mid-term break\. /);

    // A channel a guardian cannot be reached on is not an error, it is ignored: the
    // form offers SMS and WhatsApp only, and staff are always emailed.
    const fallback = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: { title: "Channel fallback", body: "Email was asked for guardians; SMS is used.", audience: "GUARDIANS", channel: "EMAIL" },
    });
    expect(fallback.ok).toBe(true);
    if (fallback.ok) expect(fallback.channel).toBe("SMS");
  });

  it("refuses to publish for a suspended school, and says so on the screen", async () => {
    await adminPrisma.school.update({ where: { id: DEMO_SCHOOL_ID }, data: { status: "SUSPENDED" } });
    try {
      const refused = await messages.publishAnnouncement({
        schoolId: DEMO_SCHOOL_ID,
        actorUserId: head.id,
        input: { title: "Suspended", body: "A suspended workspace cannot message anybody.", audience: "STAFF" },
      });
      expect(refused).toMatchObject({ ok: false, reason: "suspended" });

      const response = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Suspended over HTTP",
          body: "A suspended workspace cannot message anybody over HTTP either.",
          audience: "STAFF",
        }),
      );
      expect(response.status).toBe(403);

      const workspace = await messages.getMessagesWorkspace({ schoolId: DEMO_SCHOOL_ID, roles: ["HEADTEACHER"] });
      expect(workspace.notes.join(" ")).toMatch(/suspended, so no new messages can be recorded/);
    } finally {
      await adminPrisma.school.update({ where: { id: DEMO_SCHOOL_ID }, data: { status: "ACTIVE" } });
    }
  });

  it("alerts the guardians on the report's follow-up list, and only once a day", async () => {
    // The list is read from the term report itself, so the alerts are exactly the
    // pupils a headteacher was just looking at: same threshold, same term window.
    const report = await getAttendanceReportWorkspace({
      schoolId: DEMO_SCHOOL_ID,
      membershipId: head.membershipId,
      roles: ["HEADTEACHER"],
      requestedClassId: BASIC_THREE_ID,
      requestedTermId: null,
    });
    expect(report.alerts.enabled).toBe(true);
    expect(report.followUp.length, "the demo register puts pupils over the threshold").toBeGreaterThan(0);
    const expected = report.followUp.filter((row) => row.phone);

    const first = await messages.recordAbsenceAlerts({
      schoolId: DEMO_SCHOOL_ID,
      membershipId: head.membershipId,
      actorUserId: head.id,
      roles: ["HEADTEACHER"],
      classId: BASIC_THREE_ID,
    });

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.className).toBe(BASIC_THREE_LABEL);
    expect(first.termName).toBe("Michaelmas");
    expect(first.thresholdDays).toBe(report.alerts.thresholdDays);
    expect(first.flagged).toBe(report.followUp.length);
    expect(first.recorded).toBe(expected.length);
    expect(first.alreadyRecorded).toBe(0);
    expect(first.unreachable).toBe(report.followUp.length - expected.length);
    expect(first.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(first.delivery.attempted).toBe(0);

    const rows = await adminPrisma.notificationOutbox.findMany({
      where: { schoolId: DEMO_SCHOOL_ID, kind: "ABSENCE_ALERT" },
      select: { channel: true, recipient: true, body: true, status: true, reference: true, userId: true, subject: true, link: true },
    });
    expect(rows).toHaveLength(expected.length);
    expect(rows.every((row) => row.channel === "SMS" && row.status === "RECORDED")).toBe(true);
    expect(rows.every((row) => row.subject === null && row.link === null)).toBe(true);
    // A pupil is not an account: the alert is addressed to the guardian's number, and
    // the reference says which pupil and which day rather than which user.
    expect(rows.every((row) => row.userId === null)).toBe(true);
    expect(rows.map((row) => row.recipient).sort()).toEqual(expected.map((row) => row.phone as string).sort());
    expect(rows.every((row) => row.reference?.startsWith("absence:") && row.reference?.endsWith(`:${first.day}`))).toBe(true);
    expect(new Set(rows.map((row) => row.reference)).size).toBe(expected.length);
    // The message explains itself: which pupil, which class, how many days, the
    // school's own threshold, and one thing to do about it.
    const quaye = rows.find((row) => row.body.includes("Nii Armah Quaye"));
    expect(quaye?.body).toBe(
      `Akosua Model Basic School (demo): Nii Armah Quaye of ${BASIC_THREE_LABEL} has been marked absent 6 school days this term, ` +
        "most recently on 10/11/2026. The school's alert threshold is 3 days. Please contact the school office.",
    );

    const audit = await adminPrisma.schoolAuditLog.findMany({
      where: { schoolId: DEMO_SCHOOL_ID, action: "ABSENCE_ALERTS_RECORDED" },
      select: { entityType: true, entityId: true, actorUserId: true, details: true },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entityType).toBe("AbsenceAlert");
    expect(audit[0]?.entityId).toBe(`${BASIC_THREE_ID}:${first.day}`);
    expect(audit[0]?.actorUserId).toBe(head.id);
    expect(audit[0]?.details).toMatchObject({
      className: BASIC_THREE_LABEL,
      term: "Michaelmas",
      thresholdDays: 3,
      messages: expected.length,
      alreadyRecorded: 0,
      provider: "record-only",
    });

    // The same list, the same day: nothing new is recorded, and the trail does not
    // grow either, because an action that changed nothing is not an event.
    const second = await messages.recordAbsenceAlerts({
      schoolId: DEMO_SCHOOL_ID,
      membershipId: head.membershipId,
      actorUserId: head.id,
      roles: ["HEADTEACHER"],
      classId: BASIC_THREE_ID,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.flagged).toBe(report.followUp.length);
    expect(second.recorded).toBe(0);
    expect(second.alreadyRecorded).toBe(expected.length);
    expect(await adminPrisma.notificationOutbox.count({ where: { schoolId: DEMO_SCHOOL_ID, kind: "ABSENCE_ALERT" } })).toBe(expected.length);
    expect(await adminPrisma.schoolAuditLog.count({ where: { schoolId: DEMO_SCHOOL_ID, action: "ABSENCE_ALERTS_RECORDED" } })).toBe(1);

    // Another class has its own follow-up list, and its own day key.
    const other = await messages.recordAbsenceAlerts({
      schoolId: DEMO_SCHOOL_ID,
      membershipId: head.membershipId,
      actorUserId: head.id,
      roles: ["HEADTEACHER"],
      classId: "5eed0000-0000-4000-8000-000000000016",
    });
    expect(other.ok).toBe(true);
    if (other.ok) expect(other.className).toBe("Basic 4 A");
  });

  it("says so when alerts are switched off, and lets the school turn them back on", async () => {
    await adminPrisma.schoolSettings.update({ where: { schoolId: DEMO_SCHOOL_ID }, data: { absenceAlertsEnabled: false } });
    try {
      const disabled = await messages.recordAbsenceAlerts({
        schoolId: DEMO_SCHOOL_ID,
        membershipId: head.membershipId,
        actorUserId: head.id,
        roles: ["HEADTEACHER"],
        classId: BASIC_THREE_ID,
      });
      expect(disabled).toMatchObject({ ok: false, reason: "disabled" });
      if (!disabled.ok) expect(disabled.message).toMatch(/switched off for this school/);

      const response = await call(
        alertsRoute.POST,
        post("/api/school/messages/absence-alerts", { action: "record-absence-alerts", classId: BASIC_THREE_ID }),
      );
      expect(response.status).toBe(409);
      expect(String(response.body["error"])).toMatch(/switched off/);

      const workspace = await messages.getMessagesWorkspace({ schoolId: DEMO_SCHOOL_ID, roles: ["HEADTEACHER"] });
      expect(workspace.alerts.enabled).toBe(false);
      expect(workspace.notes.join(" ")).toMatch(/Absence alerts are switched off/);
    } finally {
      await adminPrisma.schoolSettings.update({ where: { schoolId: DEMO_SCHOOL_ID }, data: { absenceAlertsEnabled: true } });
    }
  });

  it("withdraws an announcement and keeps the record of what was said", async () => {
    const published = await messages.publishAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      input: { title: "Withdrawn later", body: "This one is published and then withdrawn by the headteacher.", audience: "STAFF" },
    });
    expect(published.ok).toBe(true);
    if (!published.ok) return;
    const before = await adminPrisma.notificationOutbox.count({ where: { schoolId: DEMO_SCHOOL_ID, kind: "ANNOUNCEMENT" } });

    const archived = await messages.archiveAnnouncement({
      schoolId: DEMO_SCHOOL_ID,
      actorUserId: head.id,
      announcementId: published.announcementId,
    });
    expect(archived).toMatchObject({ ok: true, title: "Withdrawn later" });
    expect(
      await adminPrisma.announcement.findUniqueOrThrow({ where: { id: published.announcementId }, select: { status: true, publishedAt: true } }),
    ).toMatchObject({ status: "ARCHIVED" });
    // Withdrawn, not deleted: the messages already recorded stay where they are, for
    // the same reason the audit trail has no delete.
    expect(await adminPrisma.notificationOutbox.count({ where: { schoolId: DEMO_SCHOOL_ID, kind: "ANNOUNCEMENT" } })).toBe(before);
    expect(
      await adminPrisma.schoolAuditLog.count({
        where: { schoolId: DEMO_SCHOOL_ID, action: "ANNOUNCEMENT_ARCHIVED", entityId: published.announcementId },
      }),
    ).toBe(1);

    const workspace = await messages.getMessagesWorkspace({ schoolId: DEMO_SCHOOL_ID, roles: ["HEADTEACHER"] });
    expect(workspace.announcements.find((entry) => entry.id === published.announcementId)?.statusLabel).toBe("Withdrawn");

    expect(
      await messages.archiveAnnouncement({ schoolId: DEMO_SCHOOL_ID, actorUserId: head.id, announcementId: published.announcementId }),
      "withdrawing twice is refused rather than written twice",
    ).toMatchObject({ ok: false, reason: "already-archived" });
    expect(
      await messages.archiveAnnouncement({
        schoolId: DEMO_SCHOOL_ID,
        actorUserId: head.id,
        announcementId: "88888888-8888-4888-8888-888888888888",
      }),
    ).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("lets the database refuse a duplicate message, not just the service", async () => {
    const existing = await adminPrisma.notificationOutbox.findFirstOrThrow({
      where: { schoolId: DEMO_SCHOOL_ID, kind: "ABSENCE_ALERT" },
      select: { reference: true },
    });
    await expect(
      adminPrisma.notificationOutbox.create({
        data: {
          schoolId: DEMO_SCHOOL_ID,
          channel: "SMS",
          kind: "ABSENCE_ALERT",
          reference: existing.reference,
          recipient: "+233209999999",
          body: "A second copy of the same alert, written straight to the table.",
          status: "RECORDED",
          provider: "record-only",
        },
      }),
      "the partial unique index is the double-click invariant",
    ).rejects.toThrow(/one_message_per_reference|23505|unique/i);

    // A message with no reference is not constrained by it: account-level notices
    // such as a password reset are allowed to repeat, and a CHECK on the table keeps
    // a recorded row honest about whether it was ever sent.
    const withoutReference = await adminPrisma.notificationOutbox.create({
      data: {
        channel: "EMAIL",
        kind: "PASSWORD_RESET",
        recipient: "someone@example.test",
        subject: "Reset your password",
        body: "A link to reset your password.",
        link: "https://example.test/reset?token=x",
        status: "RECORDED",
        provider: "record-only",
      },
      select: { id: true, schoolId: true },
    });
    expect(withoutReference.schoolId).toBeNull();
    await adminPrisma.notificationOutbox.delete({ where: { id: withoutReference.id } });

    await expect(
      adminPrisma.notificationOutbox.create({
        data: {
          schoolId: DEMO_SCHOOL_ID,
          channel: "SMS",
          kind: "ANNOUNCEMENT",
          recipient: "+233209999998",
          body: "Claimed as sent, but nothing was sent.",
          status: "SENT",
          provider: "record-only",
        },
      }),
      "a row may only say SENT when it has a sent time",
    ).rejects.toThrow(/sent_only_when_sent|check/i);
  });

  describe("the route handlers", () => {
    it("publishes for leadership and refuses everybody else", async () => {
      auth.context = schoolContext(head, ["SCHOOL_ADMIN", "HEADTEACHER"]);
      const allowed = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Vacation notice",
          body: "The school closes for vacation on Friday and reopens on the first Monday of next term.",
          audience: "GUARDIANS",
        }),
      );
      expect(allowed.status).toBe(200);
      expect(String(allowed.body["message"])).toBe(
        `Announcement recorded for ${GUARDIANS_WHOLE_SCHOOL} guardians. ` +
          "No provider is configured, so each message is recorded for a Super Admin to hand on.",
      );
      expect(allowed.body["recorded"]).toBe(GUARDIANS_WHOLE_SCHOOL);
      expect(allowed.body["delivery"]).toMatchObject({ provider: "record-only", sent: 0, failed: 0 });

      // The other two shapes of the same sentence: staff, and one class. Pluralised
      // on the noun, because "3 member of staffs" is the kind of thing a school
      // notices on the screen it looks at every day.
      const staff = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Register reminder",
          body: "Please close your registers before you leave for the day.",
          audience: "STAFF",
        }),
      );
      expect(staff.status).toBe(200);
      expect(String(staff.body["message"])).toBe(
        `Announcement recorded for ${STAFF_ACCOUNTS} members of staff. ` +
          "No provider is configured, so each message is recorded for a Super Admin to hand on.",
      );

      const oneClass = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Homework",
          body: "Homework is on the board; please check it with your child tonight.",
          audience: "GUARDIANS",
          classId: BASIC_THREE_ID,
        }),
      );
      expect(oneClass.status).toBe(200);
      expect(String(oneClass.body["message"])).toBe(
        `Announcement recorded for ${GUARDIANS_BASIC_THREE} guardians in ${BASIC_THREE_LABEL}. ` +
          "No provider is configured, so each message is recorded for a Super Admin to hand on.",
      );

      // A teacher marks the register and reads the follow-up list; messaging every
      // parent in the school is the headteacher's decision.
      auth.context = schoolContext(teacher, ["TEACHER"]);
      const refused = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Not allowed",
          body: "A teacher cannot publish to every guardian in the school.",
          audience: "GUARDIANS",
        }),
      );
      expect(refused.status).toBe(403);
      expect(refused.body["error"]).toMatch(/Only school leadership can publish an announcement/);

      auth.context = null;
      expect(
        (
          await call(
            announcementsRoute.POST,
            post("/api/school/messages/announcements", {
              action: "publish-announcement",
              title: "Anonymous",
              body: "Nobody is signed in here, so nothing is recorded.",
              audience: "STAFF",
            }),
          )
        ).status,
      ).toBe(401);

      auth.context = schoolContext(head, ["HEADTEACHER"]);
      const crossOrigin = await call(
        announcementsRoute.POST,
        post(
          "/api/school/messages/announcements",
          {
            action: "publish-announcement",
            title: "Cross origin",
            body: "Posted from somewhere else entirely, with a signed-in cookie.",
            audience: "STAFF",
          },
          { origin: "https://evil.example" },
        ),
      );
      expect(crossOrigin.status).toBe(403);

      const tooShort = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "x",
          body: "too short",
          audience: "GUARDIANS",
        }),
      );
      expect(tooShort.status).toBe(400);
      expect(String(tooShort.body["error"])).toMatch(/title/i);

      // The cap is a byte count, not a character count, so a long body is refused
      // before it is parsed into anything.
      const tooLong = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", {
          action: "publish-announcement",
          title: "Far too long",
          body: "x".repeat(4_000),
          audience: "GUARDIANS",
        }),
      );
      expect(tooLong.status).toBe(400);
      expect(String(tooLong.body["error"])).toMatch(/several SMS segments/);

      const notAnAction = await call(
        announcementsRoute.POST,
        post("/api/school/messages/announcements", { action: "delete-everything", title: "Nope", body: "Not a real action.", audience: "STAFF" }),
      );
      expect(notAnAction.status).toBe(400);
    });

    it("records absence alerts over HTTP, and refuses a class that is not an id", async () => {
      auth.context = schoolContext(head, ["HEADTEACHER"]);
      const recorded = await call(
        alertsRoute.POST,
        post("/api/school/messages/absence-alerts", { action: "record-absence-alerts", classId: BASIC_THREE_ID }),
      );
      expect(recorded.status).toBe(200);
      // Already alerted earlier in this suite, so the honest answer is that nothing
      // new was recorded — and the message says that rather than implying success.
      expect(recorded.body["recorded"]).toBe(0);
      expect(String(recorded.body["message"])).toBe(
        `No new alerts for ${BASIC_THREE_LABEL}: today's were already recorded. ` +
          "No provider is configured, so each alert is recorded for a Super Admin to hand on.",
      );
      expect(recorded.body["day"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(recorded.body["flagged"]).toBeGreaterThan(0);

      const malformed = await call(
        alertsRoute.POST,
        post("/api/school/messages/absence-alerts", { action: "record-absence-alerts", classId: "Basic 3 A" }),
      );
      expect(malformed.status).toBe(400);

      const foreign = await call(
        alertsRoute.POST,
        post("/api/school/messages/absence-alerts", {
          action: "record-absence-alerts",
          classId: "99999999-9999-4999-8999-999999999999",
        }),
      );
      expect(foreign.status).toBe(404);

      auth.context = schoolContext(teacher, ["TEACHER"]);
      expect(
        (await call(alertsRoute.POST, post("/api/school/messages/absence-alerts", { action: "record-absence-alerts", classId: BASIC_THREE_ID })))
          .status,
      ).toBe(403);
    });

    it("withdraws an announcement over HTTP and refuses one that is not there", async () => {
      auth.context = schoolContext(head, ["HEADTEACHER"]);
      const published = await messages.publishAnnouncement({
        schoolId: DEMO_SCHOOL_ID,
        actorUserId: head.id,
        input: { title: "Withdrawn over HTTP", body: "Published and then withdrawn through the route handler.", audience: "STAFF" },
      });
      expect(published.ok).toBe(true);
      if (!published.ok) return;

      const withdrawn = await callArchive(archiveRoute.POST, published.announcementId);
      expect(withdrawn.status).toBe(200);
      expect(String(withdrawn.body["message"])).toBe(
        '"Withdrawn over HTTP" is withdrawn. Messages already recorded for it are kept.',
      );

      const again = await callArchive(archiveRoute.POST, published.announcementId);
      expect(again.status).toBe(409);
      expect(again.body["error"]).toMatch(/already been withdrawn/);

      expect((await callArchive(archiveRoute.POST, "77777777-7777-4777-8777-777777777777")).status).toBe(404);
      expect((await callArchive(archiveRoute.POST, "nope")).status).toBe(404);

      auth.context = schoolContext(teacher, ["TEACHER"]);
      expect((await callArchive(archiveRoute.POST, published.announcementId)).status).toBe(403);
    });
  });
});
