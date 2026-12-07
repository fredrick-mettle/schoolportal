import {
  hashResetToken,
  maskEmailAddress,
  sanitizeResetToken,
  configuredBaseUrl,
} from "@/lib/auth/reset-token";
import { withPlatformContext } from "@/lib/tenancy/context";
import type { NotificationChannel, NotificationStatus } from "@/lib/notify/provider";
import { NOTIFICATION_KINDS } from "@/lib/notify/provider";

/**
 * The operator's view of `NotificationOutbox`.
 *
 * SchoolDesk ships no delivery provider, so on a normal deployment every message
 * sits in this table as `RECORDED` and somebody has to carry it the last mile:
 * a password reset link handed to the person who asked for one, the way a
 * teacher's initial password is handed over today. Without a screen, that person
 * is whoever has a database client, which is not an operator workflow.
 *
 * Two rules shape what this returns:
 *
 * - **The list never contains a link or a message body.** Both hold a live
 *   credential, and a screen that renders them by default would put a working
 *   reset link in front of anybody who can open the page — and in their browser
 *   cache, and in any screenshot. Rows say whether a link exists and whether it
 *   is still usable; the link itself comes from an explicit, audited reveal
 *   (`POST /api/platform/notifications/[id]/link`).
 * - **Nothing here is scoped to a school.** Recovery belongs to an account, not
 *   to a workspace, and the outbox follows `User` in having no row-level
 *   security. Access is therefore all-or-nothing: Super Admin, checked through
 *   the platform context, or nothing at all.
 */

/** Rows per screen page. Fewer than the activity log: each row needs reading. */
export const OUTBOX_PAGE_SIZE = 25;
/** Free-text filters longer than this are not addresses or subjects. */
const MAX_FILTER_LENGTH = 120;

export const OUTBOX_STATUSES: NotificationStatus[] = ["RECORDED", "SENT", "FAILED"];
export const OUTBOX_CHANNELS: NotificationChannel[] = ["EMAIL", "SMS", "WHATSAPP"];

export const OUTBOX_STATUS_LABELS: Record<NotificationStatus, string> = {
  RECORDED: "Recorded — not sent",
  SENT: "Sent",
  FAILED: "Failed",
};

export const NOTIFICATION_KIND_LABELS: Record<string, string> = {
  PASSWORD_RESET: "Password reset link",
  ANNOUNCEMENT: "Announcement",
  ABSENCE_ALERT: "Absence alert",
};

/** Whether a recorded link can still be used, so nobody hands over a dead one. */
export type OutboxLinkState = "live" | "used" | "expired" | "unknown";

export interface OutboxEntry {
  id: string;
  createdAt: string;
  channel: NotificationChannel;
  kind: string;
  kindLabel: string;
  recipient: string;
  recipientHint: string;
  personName: string | null;
  subject: string | null;
  status: NotificationStatus;
  statusLabel: string;
  provider: string;
  providerReference: string | null;
  failureReason: string | null;
  sentAt: string | null;
  hasLink: boolean;
  linkState: OutboxLinkState | null;
  linkExpiresAt: string | null;
}

export interface OutboxFilters {
  query: string;
  status: string;
  kind: string;
  channel: string;
  page: number;
}

export interface OutboxWorkspaceData {
  title: string;
  entries: OutboxEntry[];
  total: number;
  unfilteredTotal: number;
  page: number;
  pageSize: number;
  totalPages: number;
  filters: OutboxFilters;
  statuses: Array<{ value: string; label: string; count: number }>;
  kinds: Array<{ value: string; label: string; count: number }>;
  channels: Array<{ value: string; label: string; count: number }>;
  range: { oldestAt: string | null; newestAt: string | null };
  /**
   * The configured base URL, or `null` when links are root-relative. Deliberately
   * not derived from the request's own host: an absolute link built from a header
   * an attacker controls is how reset poisoning works, and this screen is exactly
   * where such a link would be handed to a victim.
   */
  baseUrl: string | null;
  /** Non-null when a filter was ignored or corrected. */
  message: string | null;
}

export type OutboxFilterInput = Partial<Record<keyof OutboxFilters, string | string[] | number | null | undefined>>;

function firstValue(value: string | string[] | number | null | undefined) {
  if (Array.isArray(value)) return value[0];
  if (value === null || value === undefined) return "";
  return String(value);
}

function normalizeChoice(value: string, allowed: readonly string[], label: string, notes: string[]) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const match = allowed.find((option) => option.toLowerCase() === trimmed.toLowerCase());
  if (match) return match;
  notes.push(`${trimmed} is not a recognised ${label}, so that filter was ignored.`);
  return "";
}

/** Clamps raw search parameters the way the activity log does, and says what it changed. */
export function normalizeOutboxFilters(input: OutboxFilterInput): { filters: OutboxFilters; message: string | null } {
  const notes: string[] = [];

  const rawQuery = firstValue(input.query).trim();
  if (rawQuery.length > MAX_FILTER_LENGTH) notes.push(`Search text was cut to ${MAX_FILTER_LENGTH} characters.`);
  const query = rawQuery.slice(0, MAX_FILTER_LENGTH);

  const status = normalizeChoice(firstValue(input.status), OUTBOX_STATUSES, "status", notes);
  const channel = normalizeChoice(firstValue(input.channel), OUTBOX_CHANNELS, "channel", notes);
  const kind = normalizeChoice(firstValue(input.kind), NOTIFICATION_KINDS, "kind of message", notes);

  const rawPage = Number(firstValue(input.page) || 1);
  let page = Number.isFinite(rawPage) ? Math.floor(rawPage) : 1;
  if (page < 1) {
    notes.push("Page numbers start at 1, so the first page was shown.");
    page = 1;
  }

  return { filters: { query, status, kind, channel, page }, message: notes.length ? notes.join(" ") : null };
}

type OutboxRow = {
  id: string;
  createdAt: Date;
  channel: NotificationChannel;
  kind: string;
  recipient: string;
  subject: string | null;
  body: string;
  link: string | null;
  status: NotificationStatus;
  provider: string;
  providerReference: string | null;
  failureReason: string | null;
  sentAt: Date | null;
  user: { fullName: string; email: string | null } | null;
};

/** The token inside a recorded link, if the link is one of ours. */
export function tokenFromLink(link: string | null): string | null {
  if (!link) return null;
  try {
    return sanitizeResetToken(new URL(link, "https://schooldesk.invalid").searchParams.get("token"));
  } catch {
    return null;
  }
}

function linkStateOf(row: { expiresAt: Date; consumedAt: Date | null; revokedAt: Date | null }, now = Date.now()): OutboxLinkState {
  if (row.consumedAt || row.revokedAt) return "used";
  if (row.expiresAt.getTime() <= now) return "expired";
  return "live";
}

function buildWhere(filters: OutboxFilters) {
  const where: Record<string, unknown> = {};
  if (filters.status) where.status = filters.status;
  if (filters.kind) where.kind = filters.kind;
  if (filters.channel) where.channel = filters.channel;
  if (filters.query) {
    const query = filters.query;
    where.OR = [
      { recipient: { contains: query, mode: "insensitive" } },
      { subject: { contains: query, mode: "insensitive" } },
      { providerReference: { contains: query, mode: "insensitive" } },
      { user: { OR: [{ fullName: { contains: query, mode: "insensitive" } }, { email: { contains: query, mode: "insensitive" } }] } },
    ];
  }
  return where;
}

function toEntry(row: OutboxRow, linkState: OutboxLinkState | null, linkExpiresAt: string | null): OutboxEntry {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    channel: row.channel,
    kind: row.kind,
    kindLabel: NOTIFICATION_KIND_LABELS[row.kind] ?? row.kind.replaceAll("_", " ").toLowerCase(),
    recipient: row.recipient,
    recipientHint: row.channel === "EMAIL" ? maskEmailAddress(row.recipient) : row.recipient,
    personName: row.user?.fullName ?? null,
    subject: row.subject,
    status: row.status,
    statusLabel: OUTBOX_STATUS_LABELS[row.status] ?? row.status,
    provider: row.provider,
    providerReference: row.providerReference,
    failureReason: row.failureReason,
    sentAt: row.sentAt?.toISOString() ?? null,
    hasLink: Boolean(row.link),
    linkState: row.link ? linkState : null,
    linkExpiresAt: linkExpiresAt,
  };
}

/** Reads one page of the outbox for a Super Admin, without any link in it. */
export async function getOutboxWorkspace(input: { userId: string; filters: OutboxFilters }): Promise<OutboxWorkspaceData> {
  const { userId, filters } = input;
  const pageSize = OUTBOX_PAGE_SIZE;
  const skip = (filters.page - 1) * pageSize;
  const where = buildWhere(filters);

  return withPlatformContext<OutboxWorkspaceData>(userId, async (tx) => {
    const [total, rows, statusCounts, kindCounts, channelCounts, span] = await Promise.all([
      tx.notificationOutbox.count({ where }),
      tx.notificationOutbox.findMany({
        where,
        // `body` is selected because a link lives inside it; it is never returned.
        select: {
          id: true,
          createdAt: true,
          channel: true,
          kind: true,
          recipient: true,
          subject: true,
          body: true,
          link: true,
          status: true,
          provider: true,
          providerReference: true,
          failureReason: true,
          sentAt: true,
          user: { select: { fullName: true, email: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: pageSize,
      }) as Promise<OutboxRow[]>,
      tx.notificationOutbox.groupBy({ by: ["status"], _count: { _all: true } }),
      tx.notificationOutbox.groupBy({ by: ["kind"], _count: { _all: true } }),
      tx.notificationOutbox.groupBy({ by: ["channel"], _count: { _all: true } }),
      tx.notificationOutbox.aggregate({ _min: { createdAt: true }, _max: { createdAt: true } }),
    ]);

    // Whether each row's link still works, so an operator does not hand over one
    // that was already used, replaced, or left to expire.
    const digests = rows.map((row) => tokenFromLink(row.link)).filter((token): token is string => Boolean(token)).map(hashResetToken);
    const tokenRows = digests.length
      ? await tx.passwordResetToken.findMany({
          where: { tokenHash: { in: digests } },
          select: { tokenHash: true, expiresAt: true, consumedAt: true, revokedAt: true },
        })
      : [];
    const states = new Map(tokenRows.map((row) => [row.tokenHash, { state: linkStateOf(row), expiresAt: row.expiresAt.toISOString() }]));

    const statusTotals = new Map(statusCounts.map((row) => [row.status as string, row._count._all]));
    const kindTotals = new Map(kindCounts.map((row) => [row.kind as string, row._count._all]));
    const channelTotals = new Map(channelCounts.map((row) => [row.channel as string, row._count._all]));

    return {
      title: "Recorded messages",
      entries: rows.map((row) => {
        const token = tokenFromLink(row.link);
        const found = token ? states.get(hashResetToken(token)) : undefined;
        // A link whose token row is gone is reported as unknown, not as usable.
        return toEntry(row, token ? (found?.state ?? "unknown") : null, found?.expiresAt ?? null);
      }),
      total,
      unfilteredTotal: statusCounts.reduce((sum, row) => sum + row._count._all, 0),
      page: filters.page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      filters,
      statuses: OUTBOX_STATUSES.map((status) => ({ value: status, label: OUTBOX_STATUS_LABELS[status], count: statusTotals.get(status) ?? 0 })),
      kinds: [...kindTotals]
        .map(([value, count]) => ({ value, label: NOTIFICATION_KIND_LABELS[value] ?? value, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      channels: OUTBOX_CHANNELS.map((channel) => ({ value: channel, label: channel, count: channelTotals.get(channel) ?? 0 })).filter(
        (entry) => entry.count > 0,
      ),
      range: { oldestAt: span._min.createdAt?.toISOString() ?? null, newestAt: span._max.createdAt?.toISOString() ?? null },
      baseUrl: configuredBaseUrl(),
      message: null,
    };
  });
}

/**
 * One recorded message, link and body included, for a Super Admin who is about to
 * hand it over. Says separately when the row does not exist and when it exists but
 * carries no link.
 *
 * The reveal is written to the platform audit log **in the same transaction**, so
 * there is no way to read a link without leaving a record of having read it, and no
 * way to leave a record of a reveal that did not happen. The entry names the row,
 * the kind, the channel, the status, and a masked recipient — never the link
 * itself, because the platform log is rendered on screen and downloaded as CSV.
 */
export async function getRecordedMessage(input: {
  userId: string;
  notificationId: string;
}): Promise<{ exists: false } | { exists: true; hasLink: false } | { exists: true; hasLink: true; message: RevealedMessage }> {
  const { userId, notificationId } = input;

  return withPlatformContext(userId, async (tx) => {
    const row = (await tx.notificationOutbox.findUnique({
      where: { id: notificationId },
      select: {
        id: true,
        createdAt: true,
        channel: true,
        kind: true,
        recipient: true,
        subject: true,
        body: true,
        link: true,
        status: true,
        provider: true,
        sentAt: true,
        user: { select: { fullName: true } },
      },
    })) as (OutboxRow & { user: { fullName: string } | null }) | null;

    if (!row) return { exists: false } as const;
    if (!row.link) return { exists: true, hasLink: false } as const;

    const token = tokenFromLink(row.link);
    const tokenRow = token
      ? await tx.passwordResetToken.findUnique({
          where: { tokenHash: hashResetToken(token) },
          select: { expiresAt: true, consumedAt: true, revokedAt: true },
        })
      : null;
    const baseUrl = configuredBaseUrl();
    const linkState = tokenRow ? linkStateOf(tokenRow) : "unknown";

    await tx.platformAuditLog.create({
      data: {
        actorUserId: userId,
        action: "PLATFORM_NOTIFICATION_LINK_REVEALED",
        entityType: "NotificationOutbox",
        entityId: row.id,
        details: {
          kind: row.kind,
          channel: row.channel,
          status: row.status,
          provider: row.provider,
          recipientMasked: row.channel === "EMAIL" ? maskEmailAddress(row.recipient) : row.recipient,
          linkAbsolute: Boolean(baseUrl),
          linkState,
        },
      },
    });

    return {
      exists: true,
      hasLink: true,
      message: {
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        kind: row.kind,
        kindLabel: NOTIFICATION_KIND_LABELS[row.kind] ?? row.kind,
        channel: row.channel,
        status: row.status,
        provider: row.provider,
        recipient: row.recipient,
        personName: row.user?.fullName ?? null,
        subject: row.subject,
        body: row.body,
        link: row.link,
        absoluteLink: baseUrl ? `${baseUrl}${row.link.startsWith("/") ? row.link : `/${row.link}`}` : null,
        linkState,
        linkExpiresAt: tokenRow?.expiresAt.toISOString() ?? null,
      },
    } as const;
  });
}

export interface RevealedMessage {
  id: string;
  createdAt: string;
  kind: string;
  kindLabel: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  provider: string;
  recipient: string;
  personName: string | null;
  subject: string | null;
  body: string;
  link: string;
  /** `null` when this deployment has no configured base URL, so links stay relative. */
  absoluteLink: string | null;
  linkState: OutboxLinkState;
  linkExpiresAt: string | null;
}
