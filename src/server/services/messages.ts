import { accraDateKey, formatGhanaDate } from "@/lib/format";
import { withTenantContext, type TransactionClient } from "@/lib/tenancy/context";
import { recordNotification, sendRecordedNotifications, type RecordedDelivery } from "@/lib/notify/delivery";
import { selectNotificationProvider, type NotificationChannel } from "@/lib/notify/provider";
import type { SchoolRole } from "@/lib/roles";
import { getAttendanceReportWorkspace } from "@/server/services/attendance-reports";

/**
 * The messages a school sends, and the record it keeps of them.
 *
 * Two things can be said from here, and both were already half-built:
 *
 * - **Announcements** — a title and a body for every guardian in the school or in
 *   one class, or for staff. Guardians are reached on the phone number the office
 *   recorded (they have no email address and no sign-in yet); staff are reached on
 *   the address they sign in with.
 * - **Absence alerts** — the follow-up list the term report already computes,
 *   turned into one message per pupil's guardian. Until now that list was a report:
 *   it told a headteacher who to chase and left the chasing to a phone and a
 *   notebook.
 *
 * Neither is *sent* anywhere unless an operator configured a provider. With none,
 * every message is recorded in `NotificationOutbox` as `RECORDED` and a Super Admin
 * carries it the last mile from Platform → Recorded messages — the same handover
 * that password recovery uses. That is why the screens say "recorded" rather than
 * "sent", and why nothing here is allowed to claim a delivery it did not see.
 *
 * Three rules shape the code:
 *
 * - **The record and the change commit together.** An announcement row, its
 *   messages, and the audit entry are written in one tenant transaction, so there
 *   is no state where the school believes it published something and the outbox
 *   disagrees. Delivery happens *after* the commit, because a provider call inside
 *   a transaction holds row locks across somebody else's network.
 * - **One message per reference.** `absence:<pupil>:<day>` and
 *   `announcement:<id>:<person>` are backed by a partial unique index, so pressing
 *   the button twice records once. A guardian who receives the same message twice
 *   learns that the school's records cannot be trusted.
 * - **A pupil with no contact is reported, not silently dropped.** The counts come
 *   back to the caller and onto the screen, because "we told the parents" is only
 *   true for the parents we could reach.
 */

/** Who may write a message. Teachers read the follow-up list; leadership acts on it. */
export const MESSAGE_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];

/** Rows per screen page, matching the operator console. */
export const MESSAGE_PAGE_SIZE = 25;
/** Announcements kept on the screen. Older ones are still in the database. */
export const ANNOUNCEMENT_LIST_LENGTH = 20;

export const ANNOUNCEMENT_TITLE_MAX = 120;
/**
 * Three SMS segments. A message longer than this costs three times as much to send
 * and is not read on a phone anyway; a school that needs a page should attach a
 * letter, not write one into a text.
 */
export const ANNOUNCEMENT_BODY_MAX = 480;

/**
 * A ceiling on one action's fan-out. The term report caps a roster at 500 pupils,
 * and a whole-school announcement can reach two contacts each, so the honest limit
 * is a policy decision rather than a technical one: this is what one button press
 * may record.
 */
export const MAX_MESSAGES_PER_ACTION = 400;

export type AnnouncementAudience = "GUARDIANS" | "STAFF";
export type AnnouncementStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export const AUDIENCES: AnnouncementAudience[] = ["GUARDIANS", "STAFF"];
/** Guardian channels. Staff are always EMAIL: that is the address they sign in with. */
export const GUARDIAN_CHANNELS: NotificationChannel[] = ["SMS", "WHATSAPP"];

const AUDIENCE_LABELS: Record<AnnouncementAudience, string> = {
  GUARDIANS: "Guardians",
  STAFF: "Staff",
};

const STATUS_LABELS: Record<AnnouncementStatus, string> = {
  DRAFT: "Draft",
  PUBLISHED: "Published",
  ARCHIVED: "Withdrawn",
};

export function audienceLabel(audience: AnnouncementAudience): string {
  return AUDIENCE_LABELS[audience] ?? audience;
}

export function announcementStatusLabel(status: AnnouncementStatus): string {
  return STATUS_LABELS[status] ?? status;
}

/** `announcement:<id>:<userId>` — one message per person per announcement. */
export function announcementReference(announcementId: string, userId: string): string {
  return `announcement:${announcementId}:${userId}`;
}

/** `absence:<studentId>:<day>` — one alert per pupil per day, in Ghana time. */
export function absenceReference(studentId: string, day: string): string {
  return `absence:${studentId}:${day}`;
}

/**
 * Turns a stored reference back into something a person can read, without a join:
 * the reference already says what the message was about and, for an absence alert,
 * which day it was recorded for.
 */
export function describeReference(reference: string | null): { label: string | null; detail: string | null } {
  if (!reference) return { label: null, detail: null };
  if (reference.startsWith("absence:")) {
    const day = reference.split(":")[2];
    return { label: "Absence alert", detail: day ? formatGhanaDate(day) : null };
  }
  if (reference.startsWith("announcement:")) return { label: "Announcement", detail: null };
  return { label: null, detail: null };
}

/**
 * The text a guardian receives. One line, no link, no markup: an SMS has no subject
 * line, and a parent who does not recognise the number has to be told who is asking
 * before being told what is wanted. Whitespace is collapsed because a message that
 * arrives as three segments with paragraph breaks in it reads as an error.
 */
export function announcementSmsBody({
  schoolName,
  title,
  body,
}: {
  schoolName: string;
  title: string;
  body: string;
}): string {
  const heading = title.trim().replace(/\.$/, "");
  return `${schoolName}: ${heading}. ${body.trim()}`.replace(/\s+/g, " ").trim();
}

/** The text a member of staff receives. An email has a subject, so the title stays there. */
export function announcementEmailBody({ schoolName, body }: { schoolName: string; body: string }): string {
  return `${body.trim()}\n\n${schoolName}`;
}

/**
 * The text a guardian receives about an absence. It names the pupil and the class
 * before the number, states the school's own threshold so the message explains
 * itself, and asks for one thing.
 */
export function absenceAlertBody({
  schoolName,
  pupilName,
  className,
  absentDays,
  lastAbsentOn,
  thresholdDays,
}: {
  schoolName: string;
  pupilName: string;
  className: string;
  absentDays: number;
  lastAbsentOn: string | null;
  thresholdDays: number;
}): string {
  const days = `${absentDays} school day${absentDays === 1 ? "" : "s"}`;
  const when = lastAbsentOn ? `, most recently on ${formatGhanaDate(lastAbsentOn)}` : "";
  return `${schoolName}: ${pupilName} of ${className} has been marked absent ${days} this term${when}. The school's alert threshold is ${thresholdDays} day${
    thresholdDays === 1 ? "" : "s"
  }. Please contact the school office.`.replace(/[ \t]+/g, " ");
}

export interface MessageRecipient {
  userId: string;
  personName: string;
  recipient: string;
  channel: NotificationChannel;
}

export interface AnnouncementEntry {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  audienceLabel: string;
  className: string | null;
  status: AnnouncementStatus;
  statusLabel: string;
  publishedAt: string | null;
  publishedByName: string | null;
  messageCount: number;
  createdAt: string;
}

export interface SchoolMessageEntry {
  id: string;
  kind: string;
  kindLabel: string;
  channel: NotificationChannel;
  recipient: string;
  personName: string | null;
  subject: string | null;
  body: string;
  status: string;
  statusLabel: string;
  failureReason: string | null;
  about: string | null;
  aboutDetail: string | null;
  createdAt: string;
}

export interface MessagesWorkspaceData {
  title: "Messages";
  schoolName: string;
  isSchoolLeader: boolean;
  /** What would actually happen to a message recorded here, stated plainly. */
  provider: { id: string; configured: boolean; description: string };
  alerts: {
    enabled: boolean;
    thresholdDays: number;
    activeTermName: string | null;
    classes: Array<{ id: string; label: string }>;
  };
  announcements: AnnouncementEntry[];
  messages: SchoolMessageEntry[];
  total: number;
  page: number;
  totalPages: number;
  pageSize: number;
  limits: { titleMax: number; bodyMax: number; maxMessages: number };
  audiences: Array<{ value: AnnouncementAudience; label: string }>;
  guardianChannels: Array<{ value: NotificationChannel; label: string }>;
  notes: string[];
}

const KIND_LABELS: Record<string, string> = {
  ANNOUNCEMENT: "Announcement",
  ABSENCE_ALERT: "Absence alert",
};

const STATUS_LABELS_OUTBOX: Record<string, string> = {
  RECORDED: "Recorded — not sent",
  SENT: "Sent",
  FAILED: "Failed",
};

function emptyWorkspace(overrides: Partial<MessagesWorkspaceData>): MessagesWorkspaceData {
  const provider = selectNotificationProvider();
  return {
    title: "Messages",
    schoolName: "",
    isSchoolLeader: false,
    provider: { id: provider.id, configured: provider.configured, description: provider.describe() },
    alerts: { enabled: false, thresholdDays: 3, activeTermName: null, classes: [] },
    announcements: [],
    messages: [],
    total: 0,
    page: 1,
    totalPages: 1,
    pageSize: MESSAGE_PAGE_SIZE,
    limits: { titleMax: ANNOUNCEMENT_TITLE_MAX, bodyMax: ANNOUNCEMENT_BODY_MAX, maxMessages: MAX_MESSAGES_PER_ACTION },
    audiences: AUDIENCES.map((value) => ({ value, label: AUDIENCE_LABELS[value] })),
    guardianChannels: GUARDIAN_CHANNELS.map((value) => ({ value, label: value === "SMS" ? "SMS" : "WhatsApp" })),
    notes: [],
    ...overrides,
  };
}

/**
 * Guardians are reached through the pupil's recorded contacts. A contact whose
 * account has no phone number cannot be texted, and is counted rather than dropped:
 * the difference between "published to 24 guardians" and "published to 19, five
 * have no number on file" is the part a headteacher has to act on.
 */
async function guardianRecipients(
  tx: TransactionClient,
  schoolId: string,
  classId: string | null,
  channel: NotificationChannel,
): Promise<{ recipients: MessageRecipient[]; unreachable: number }> {
  const links = await tx.studentGuardian.findMany({
    where: {
      schoolId,
      student: {
        status: "ACTIVE",
        ...(classId
          ? { enrollments: { some: { schoolId, classId, status: "ACTIVE", isCurrent: true } } }
          : {}),
      },
    },
    select: {
      parentProfile: {
        select: {
          membership: {
            select: {
              // An invited membership is exactly who a message is for: a guardian who
              // has never signed in still has a phone the office recorded.
              user: { select: { id: true, fullName: true, phoneE164: true, status: true } },
            },
          },
        },
      },
    },
    orderBy: { id: "asc" },
  });

  const byUser = new Map<string, { personName: string; phone: string | null; active: boolean }>();
  for (const link of links) {
    const user = link.parentProfile?.membership?.user;
    if (!user) continue;
    const existing = byUser.get(user.id);
    if (existing) {
      existing.phone = existing.phone ?? user.phoneE164;
      continue;
    }
    byUser.set(user.id, { personName: user.fullName, phone: user.phoneE164, active: user.status === "ACTIVE" });
  }

  const recipients: MessageRecipient[] = [];
  let unreachable = 0;
  for (const [userId, contact] of byUser) {
    if (!contact.active || !contact.phone) {
      unreachable += 1;
      continue;
    }
    recipients.push({ userId, personName: contact.personName, recipient: contact.phone, channel });
  }
  return { recipients, unreachable };
}

/** Staff are reached on the address they sign in with; a parent role is not staff. */
async function staffRecipients(tx: TransactionClient, schoolId: string): Promise<{ recipients: MessageRecipient[]; unreachable: number }> {
  const memberships = await tx.schoolMembership.findMany({
    where: {
      schoolId,
      status: "ACTIVE",
      roles: { some: { role: { not: "PARENT" } } },
      user: { status: "ACTIVE" },
    },
    select: { userId: true, user: { select: { id: true, fullName: true, email: true } } },
    orderBy: { userId: "asc" },
  });

  const recipients: MessageRecipient[] = [];
  let unreachable = 0;
  for (const membership of memberships) {
    const user = membership.user;
    if (!user?.email) {
      unreachable += 1;
      continue;
    }
    recipients.push({ userId: user.id, personName: user.fullName, recipient: user.email, channel: "EMAIL" });
  }
  return { recipients, unreachable };
}

export async function getMessagesWorkspace({
  schoolId,
  roles,
  page = 1,
}: {
  schoolId: string;
  roles: SchoolRole[];
  page?: number;
}): Promise<MessagesWorkspaceData> {
  const isSchoolLeader = roles.some((role) => MESSAGE_ROLES.includes(role));
  if (!isSchoolLeader) return emptyWorkspace({ notes: ["Only school leadership can read the messages this school recorded."] });
  const requestedPage = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1;

  return withTenantContext(schoolId, async (tx) => {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { name: true, status: true } });
    if (!school) return emptyWorkspace({ notes: ["This school workspace could not be found."] });

    const settings = await tx.schoolSettings.findUnique({
      where: { schoolId },
      select: { absenceAlertsEnabled: true, absenceAlertDays: true },
    });
    const classes = await tx.schoolClass.findMany({
      where: { schoolId, isActive: true },
      select: { id: true, name: true, stream: true },
      orderBy: [{ level: "asc" }, { name: "asc" }],
    });
    const activeTerm = await tx.term.findFirst({
      where: { schoolId, status: "ACTIVE" },
      orderBy: { startsOn: "desc" },
      select: { name: true },
    });
    const announcements = await tx.announcement.findMany({
      where: { schoolId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: ANNOUNCEMENT_LIST_LENGTH,
      select: {
        id: true,
        title: true,
        body: true,
        audience: true,
        status: true,
        publishedAt: true,
        messageCount: true,
        createdAt: true,
        schoolClass: { select: { name: true, stream: true } },
        publishedBy: { select: { fullName: true } },
      },
    });
    const total = await tx.notificationOutbox.count({ where: { schoolId } });
    const rows = await tx.notificationOutbox.findMany({
      where: { schoolId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (requestedPage - 1) * MESSAGE_PAGE_SIZE,
      take: MESSAGE_PAGE_SIZE,
      select: {
        id: true,
        kind: true,
        channel: true,
        recipient: true,
        subject: true,
        body: true,
        status: true,
        failureReason: true,
        reference: true,
        createdAt: true,
        user: { select: { fullName: true } },
      },
    });

    const notes: string[] = [];
    const provider = selectNotificationProvider();
    if (!provider.configured || provider.id === "record-only") {
      notes.push(
        "No delivery provider is configured, so nothing here is sent. Each message is recorded and a Super Admin hands it on from Platform → Recorded messages.",
      );
    }
    if (school.status !== "ACTIVE") notes.push("This school workspace is suspended, so no new messages can be recorded.");
    if (!settings?.absenceAlertsEnabled) notes.push("Absence alerts are switched off for this school. Turn them on in School setup.");

    return emptyWorkspace({
      schoolName: school.name,
      isSchoolLeader: true,
      provider: { id: provider.id, configured: provider.configured, description: provider.describe() },
      alerts: {
        enabled: settings?.absenceAlertsEnabled ?? false,
        thresholdDays: settings?.absenceAlertDays ?? 3,
        activeTermName: activeTerm?.name ?? null,
        classes: classes.map((entry) => ({
          id: entry.id,
          label: entry.stream ? `${entry.name} ${entry.stream}` : entry.name,
        })),
      },
      announcements: announcements.map((entry) => ({
        id: entry.id,
        title: entry.title,
        body: entry.body,
        audience: entry.audience as AnnouncementAudience,
        audienceLabel: audienceLabel(entry.audience as AnnouncementAudience),
        className: entry.schoolClass ? (entry.schoolClass.stream ? `${entry.schoolClass.name} ${entry.schoolClass.stream}` : entry.schoolClass.name) : null,
        status: entry.status as AnnouncementStatus,
        statusLabel: announcementStatusLabel(entry.status as AnnouncementStatus),
        publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
        publishedByName: entry.publishedBy?.fullName ?? null,
        messageCount: entry.messageCount,
        createdAt: entry.createdAt.toISOString(),
      })),
      messages: rows.map((row) => {
        const about = describeReference(row.reference);
        return {
          id: row.id,
          kind: row.kind,
          kindLabel: KIND_LABELS[row.kind] ?? row.kind.replaceAll("_", " ").toLowerCase(),
          channel: row.channel,
          recipient: row.recipient,
          personName: row.user?.fullName ?? null,
          subject: row.subject,
          body: row.body,
          status: row.status,
          statusLabel: STATUS_LABELS_OUTBOX[row.status] ?? row.status,
          failureReason: row.failureReason,
          about: about.label,
          aboutDetail: about.detail,
          createdAt: row.createdAt.toISOString(),
        };
      }),
      total,
      page: requestedPage,
      totalPages: Math.max(1, Math.ceil(total / MESSAGE_PAGE_SIZE)),
      notes,
    });
  });
}

export type PublishAnnouncementResult =
  | {
      ok: true;
      announcementId: string;
      audience: AnnouncementAudience;
      channel: NotificationChannel;
      recorded: number;
      unreachable: number;
      className: string | null;
      delivery: { provider: string; attempted: number; sent: number; failed: number };
    }
  | { ok: false; reason: "suspended" | "no-class" | "no-recipients" | "too-many"; message: string };

export interface AnnouncementInput {
  title: string;
  body: string;
  audience: AnnouncementAudience;
  classId?: string | null;
  channel?: NotificationChannel;
}

/**
 * Publishes an announcement and records one message per person it reaches, in a
 * single tenant transaction. Delivery is attempted after the commit.
 */
export async function publishAnnouncement({
  schoolId,
  actorUserId,
  input,
}: {
  schoolId: string;
  actorUserId: string;
  input: AnnouncementInput;
}): Promise<PublishAnnouncementResult> {
  const title = input.title.trim();
  const body = input.body.trim();
  const classId = input.classId ?? null;
  const channel: NotificationChannel =
    input.audience === "STAFF" ? "EMAIL" : GUARDIAN_CHANNELS.includes(input.channel ?? "SMS") ? (input.channel ?? "SMS") : "SMS";

  const prepared = await withTenantContext(schoolId, async (tx) => {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { name: true, status: true } });
    if (!school || school.status !== "ACTIVE") {
      return { ok: false as const, reason: "suspended" as const, message: "This school workspace is suspended." };
    }

    let className: string | null = null;
    if (classId) {
      if (input.audience === "STAFF") {
        return {
          ok: false as const,
          reason: "no-class" as const,
          message: "A class narrows an announcement to guardians. Staff are not organised by class.",
        };
      }
      const schoolClass = await tx.schoolClass.findFirst({
        where: { id: classId, schoolId, isActive: true },
        select: { name: true, stream: true },
      });
      if (!schoolClass) return { ok: false as const, reason: "no-class" as const, message: "Choose an active class from this school." };
      className = schoolClass.stream ? `${schoolClass.name} ${schoolClass.stream}` : schoolClass.name;
    }

    const resolved =
      input.audience === "STAFF"
        ? await staffRecipients(tx, schoolId)
        : await guardianRecipients(tx, schoolId, classId, channel);

    if (resolved.recipients.length === 0) {
      return {
        ok: false as const,
        reason: "no-recipients" as const,
        message:
          input.audience === "STAFF"
            ? "No staff account has an email address to publish to."
            : resolved.unreachable > 0
              ? `${resolved.unreachable} guardian contact${resolved.unreachable === 1 ? "" : "s"} ${
                  resolved.unreachable === 1 ? "has" : "have"
                } no phone number on file, so there is nobody to send this to.`
              : "No guardian contacts are recorded for this audience yet.",
      };
    }
    if (resolved.recipients.length > MAX_MESSAGES_PER_ACTION) {
      return {
        ok: false as const,
        reason: "too-many" as const,
        message: `That would record ${resolved.recipients.length} messages at once; the limit is ${MAX_MESSAGES_PER_ACTION}. Narrow it to one class.`,
      };
    }

    const provider = selectNotificationProvider();
    const now = new Date();
    const announcement = await tx.announcement.create({
      data: {
        schoolId,
        title,
        body,
        audience: input.audience,
        classId,
        status: "PUBLISHED",
        publishedAt: now,
        publishedByUserId: actorUserId,
        messageCount: resolved.recipients.length,
      },
      select: { id: true },
    });

    const text =
      channel === "EMAIL"
        ? announcementEmailBody({ schoolName: school.name, body })
        : announcementSmsBody({ schoolName: school.name, title, body });

    const recorded: RecordedDelivery[] = [];
    for (const person of resolved.recipients) {
      const message = {
        schoolId,
        userId: person.userId,
        channel: person.channel,
        kind: "ANNOUNCEMENT" as const,
        reference: announcementReference(announcement.id, person.userId),
        recipient: person.recipient,
        subject: channel === "EMAIL" ? title : null,
        body: text,
        link: null,
      };
      const id = await recordNotification(tx, message, provider.id);
      recorded.push({ id, message });
    }

    await tx.schoolAuditLog.create({
      data: {
        schoolId,
        actorUserId,
        action: "ANNOUNCEMENT_PUBLISHED",
        entityType: "Announcement",
        entityId: announcement.id,
        details: {
          audience: input.audience === "STAFF" ? "Staff" : "Guardians",
          channel,
          className: className ?? "Whole school",
          messages: resolved.recipients.length,
          withoutContact: resolved.unreachable,
          provider: provider.id,
        },
      },
    });

    return {
      ok: true as const,
      announcementId: announcement.id,
      audience: input.audience,
      channel,
      recorded: resolved.recipients.length,
      unreachable: resolved.unreachable,
      className,
      deliveryInput: { schoolId, recorded },
    };
  });

  if (!prepared.ok) return prepared;
  const delivery = await sendRecordedNotifications(prepared.deliveryInput.schoolId, prepared.deliveryInput.recorded);
  return {
    ok: true,
    announcementId: prepared.announcementId,
    audience: prepared.audience,
    channel: prepared.channel,
    recorded: prepared.recorded,
    unreachable: prepared.unreachable,
    className: prepared.className,
    delivery,
  };
}

export type ArchiveAnnouncementResult =
  | { ok: true; announcementId: string; title: string }
  | { ok: false; reason: "not-found" | "already-archived"; message: string };

/**
 * Withdraws an announcement. The messages already recorded stay where they are:
 * a record of what the school said is not something the school can tidy up, for the
 * same reason the audit trail has no delete.
 */
export async function archiveAnnouncement({
  schoolId,
  actorUserId,
  announcementId,
}: {
  schoolId: string;
  actorUserId: string;
  announcementId: string;
}): Promise<ArchiveAnnouncementResult> {
  return withTenantContext(schoolId, async (tx) => {
    const announcement = await tx.announcement.findFirst({
      where: { id: announcementId, schoolId },
      select: { id: true, title: true, status: true },
    });
    if (!announcement) return { ok: false as const, reason: "not-found", message: "That announcement is not in this school workspace." };
    if (announcement.status === "ARCHIVED") {
      return { ok: false as const, reason: "already-archived", message: "That announcement has already been withdrawn." };
    }

    await tx.announcement.update({ where: { id: announcement.id }, data: { status: "ARCHIVED" } });
    await tx.schoolAuditLog.create({
      data: {
        schoolId,
        actorUserId,
        action: "ANNOUNCEMENT_ARCHIVED",
        entityType: "Announcement",
        entityId: announcement.id,
        details: { title: announcement.title },
      },
    });
    return { ok: true, announcementId: announcement.id, title: announcement.title };
  });
}

export type AbsenceAlertResult =
  | {
      ok: true;
      className: string;
      termName: string | null;
      flagged: number;
      recorded: number;
      alreadyRecorded: number;
      unreachable: number;
      thresholdDays: number;
      day: string;
      delivery: { provider: string; attempted: number; sent: number; failed: number };
    }
  | { ok: false; reason: "disabled" | "no-class" | "no-report" | "nothing-to-alert" | "too-many"; message: string };

/**
 * Records one absence alert per pupil on the term report's follow-up list who has a
 * guardian with a phone number on file.
 *
 * The list is not recomputed here: it is read from `getAttendanceReportWorkspace`,
 * the same call the report screen makes, so the alerts are exactly the pupils a
 * headteacher was just looking at — same threshold, same term window, same
 * exclusions. Recording is idempotent per pupil per day through the reference key,
 * which makes "press it again to be sure" safe rather than a duplicate text to a
 * parent.
 */
export async function recordAbsenceAlerts({
  schoolId,
  membershipId,
  actorUserId,
  roles,
  classId,
  termId = null,
}: {
  schoolId: string;
  membershipId: string;
  actorUserId: string;
  roles: SchoolRole[];
  classId: string;
  termId?: string | null;
}): Promise<AbsenceAlertResult> {
  const report = await getAttendanceReportWorkspace({
    schoolId,
    membershipId,
    roles,
    requestedClassId: classId,
    requestedTermId: termId,
  });
  if (!report.selectedClass) return { ok: false as const, reason: "no-class", message: "Choose an active class from this school." };
  if (!report.alerts.enabled) {
    return { ok: false as const, reason: "disabled", message: "Absence alerts are switched off for this school. Turn them on in School setup." };
  }
  if (report.tooManyStudents) {
    return { ok: false as const, reason: "no-report", message: report.message ?? "That class is too large to report on." };
  }
  if (report.followUp.length === 0) {
    return {
      ok: false as const,
      reason: "nothing-to-alert",
      message: `No pupil in ${report.selectedClass.label} has reached ${report.alerts.thresholdDays} absent day${
        report.alerts.thresholdDays === 1 ? "" : "s"
      } this term.`,
    };
  }
  const reachable = report.followUp.filter((row) => row.phone);
  if (reachable.length > MAX_MESSAGES_PER_ACTION) {
    return {
      ok: false as const,
      reason: "too-many",
      message: `That would record ${reachable.length} alerts at once; the limit is ${MAX_MESSAGES_PER_ACTION}.`,
    };
  }
  if (reachable.length === 0) {
    return {
      ok: false as const,
      reason: "nothing-to-alert",
      message: `${report.followUp.length} pupil${report.followUp.length === 1 ? " is" : "s are"} on the follow-up list, and none has a guardian phone number on file.`,
    };
  }

  const className = report.selectedClass.label;
  const thresholdDays = report.alerts.thresholdDays;
  const day = accraDateKey();

  const prepared = await withTenantContext(schoolId, async (tx) => {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { name: true, status: true } });
    if (!school || school.status !== "ACTIVE") return { ok: false as const, reason: "no-report" as const, message: "This school workspace is suspended." };

    const keys = reachable.map((row) => absenceReference(row.studentId, day));
    // Asked of the database rather than assumed: the unique index would stop a
    // duplicate anyway, but a conflict is not a count, and the screen has to say
    // "already recorded today" rather than "failed".
    const existing = await tx.notificationOutbox.findMany({
      where: { schoolId, kind: "ABSENCE_ALERT", reference: { in: keys } },
      select: { reference: true },
    });
    const already = new Set(existing.map((row) => row.reference));

    const provider = selectNotificationProvider();
    const recorded: RecordedDelivery[] = [];
    for (const row of reachable) {
      const reference = absenceReference(row.studentId, day);
      if (already.has(reference)) continue;
      const message = {
        schoolId,
        userId: null,
        channel: "SMS" as NotificationChannel,
        kind: "ABSENCE_ALERT" as const,
        reference,
        recipient: row.phone as string,
        subject: null,
        body: absenceAlertBody({
          schoolName: school.name,
          pupilName: row.fullName,
          className,
          absentDays: row.absentDays,
          lastAbsentOn: row.lastAbsentOn,
          thresholdDays,
        }),
        link: null,
      };
      const id = await recordNotification(tx, message, provider.id);
      recorded.push({ id, message });
    }

    // An action that recorded nothing new is not worth a line in the audit trail:
    // the log answers "what did the school say, and when", and the screen already
    // reports that today's alerts were recorded earlier.
    if (recorded.length > 0) {
      await tx.schoolAuditLog.create({
        data: {
          schoolId,
          actorUserId,
          action: "ABSENCE_ALERTS_RECORDED",
          entityType: "AbsenceAlert",
          entityId: `${report.selectedClass?.id ?? classId}:${day}`,
          details: {
            className,
            term: report.selectedTerm?.name ?? "No active term",
            thresholdDays,
            messages: recorded.length,
            alreadyRecorded: already.size,
            withoutContact: report.followUp.length - reachable.length,
            provider: provider.id,
          },
        },
      });
    }

    return {
      ok: true as const,
      className,
      termName: report.selectedTerm?.name ?? null,
      flagged: report.followUp.length,
      recorded: recorded.length,
      alreadyRecorded: already.size,
      unreachable: report.followUp.length - reachable.length,
      thresholdDays,
      day,
      deliveryInput: { schoolId, recorded },
    };
  });

  if (!prepared.ok) return prepared;
  const delivery = await sendRecordedNotifications(prepared.deliveryInput.schoolId, prepared.deliveryInput.recorded);
  return {
    ok: true,
    className: prepared.className,
    termName: prepared.termName,
    flagged: prepared.flagged,
    recorded: prepared.recorded,
    alreadyRecorded: prepared.alreadyRecorded,
    unreachable: prepared.unreachable,
    thresholdDays: prepared.thresholdDays,
    day: prepared.day,
    delivery,
  };
}
