import {
  AUDIT_GROUP_LABELS,
  AUDIT_GROUPS,
  auditActionGroup,
  auditActionLabel,
  auditActionsInGroup,
  auditEntityTypeLabel,
  summarizeAuditDetails,
  type AuditDetail,
  type AuditGroup,
} from "@/lib/audit";
import { dateOnlyUtc, formatGhanaDateTime } from "@/lib/format";
import type { SchoolRole } from "@/lib/roles";
import { withPlatformContext, withTenantContext } from "@/lib/tenancy/context";

/**
 * The audit trail as a screen: who changed what, when, in which part of the
 * school, and what the change carried with it.
 *
 * Twelve route handlers already write `SchoolAuditLog` rows inside the same
 * transaction as the change they record, and one writes `PlatformAuditLog` when
 * a Super Admin pauses or restores a school. Until now nothing read them, so a
 * headteacher could not answer "who reversed that receipt?" without a database
 * client. This service is that reader.
 *
 * Decisions worth knowing:
 *
 * - The log is append-only. Nothing here edits, deletes, or "resolves" an
 *   entry, and no route exposes such a mutation: an audit trail that can be
 *   tidied up is not one.
 * - Only school leadership reads it (`ACTIVITY_ROLES`). A log entry names the
 *   actor and repeats financial amounts and result decisions, so a bursar's
 *   reversals and a headteacher's sign-offs are not shown to teachers or
 *   parents. This is a deliberate narrowing, not an oversight.
 * - Reads stay inside `withTenantContext`, so the `schoolId` filter is applied
 *   twice: by the query and by the session's own setting. A log from another
 *   school is unreachable even if the caller passes a foreign id.
 * - Filters are clamped rather than rejected wherever a wrong value is merely
 *   useless (an unknown area, a malformed id), and reported in `message` when
 *   they change what the user asked for (a start date after the end date).
 * - `createdAt` is `TIMESTAMP(3)` and Prisma stores it as UTC. Ghana does not
 *   observe daylight saving, so a UTC day boundary is also the Accra day
 *   boundary and `dateOnlyUtc` needs no timezone arithmetic here.
 */

/** Who may open the school activity log. */
export const ACTIVITY_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];
/** Entries per screen page. */
export const ACTIVITY_PAGE_SIZE = 40;
/** Ceiling for one CSV download, so a single request cannot pull a whole year. */
export const MAX_ACTIVITY_EXPORT_ROWS = 5000;
/** Area/entity filters longer than this are not model names. */
const MAX_FILTER_LENGTH = 80;

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ActivityLogEntry {
  id: string;
  createdAt: string;
  action: string;
  actionLabel: string;
  /** `null` for an action this build does not recognise; the UI says so. */
  group: AuditGroup | null;
  groupLabel: string;
  known: boolean;
  entityType: string;
  entityTypeLabel: string;
  entityId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  /** For the platform log only: the school a row is about, when it is one. */
  subjectLabel?: string | null;
  details: AuditDetail[];
  detailsOmitted: number;
}

export interface ActivityLogFilters {
  query: string;
  group: AuditGroup | null;
  action: string;
  entityType: string;
  actorUserId: string;
  from: string;
  to: string;
  page: number;
}

export interface ActivityLogWorkspaceData {
  title: string;
  entries: ActivityLogEntry[];
  total: number;
  /** Total for this tenant ignoring every filter, so "12 of 4,310" is possible. */
  unfilteredTotal: number;
  page: number;
  pageSize: number;
  totalPages: number;
  filters: ActivityLogFilters;
  groups: Array<{ group: AuditGroup; label: string; count: number }>;
  entityTypes: Array<{ value: string; label: string; count: number }>;
  actors: Array<{ userId: string; label: string }>;
  range: { oldestAt: string | null; newestAt: string | null };
  /** Non-null when a filter was ignored or corrected; shown above the list. */
  message: string | null;
}

/** Raw search-parameter values, before clamping. */
export type ActivityFilterInput = Partial<Record<keyof ActivityLogFilters, string | string[] | number | null | undefined>>;

function firstValue(value: string | string[] | number | null | undefined) {
  if (Array.isArray(value)) return value[0];
  if (value === null || value === undefined) return "";
  return String(value);
}

export function normalizeActivityFilters(input: ActivityFilterInput): { filters: ActivityLogFilters; message: string | null } {
  const notes: string[] = [];

  const query = firstValue(input.query).trim().slice(0, 100);

  const rawGroup = firstValue(input.group).trim().toLowerCase();
  const group = (AUDIT_GROUPS as readonly string[]).includes(rawGroup) ? (rawGroup as AuditGroup) : null;
  if (rawGroup && !group) notes.push(`“${rawGroup}” is not a recognised area, so every area is shown.`);

  const action = firstValue(input.action).trim().toUpperCase().slice(0, MAX_FILTER_LENGTH);
  const entityType = firstValue(input.entityType).trim().slice(0, MAX_FILTER_LENGTH);
  const actorUserId = firstValue(input.actorUserId).trim();
  if (actorUserId && !UUID.test(actorUserId)) notes.push("That staff member could not be identified, so the entry is not filtered by person.");

  const rawFrom = firstValue(input.from).trim();
  const rawTo = firstValue(input.to).trim();
  let from = DATE_KEY.test(rawFrom) && !Number.isNaN(new Date(`${rawFrom}T00:00:00.000Z`).getTime()) ? rawFrom : "";
  let to = DATE_KEY.test(rawTo) && !Number.isNaN(new Date(`${rawTo}T00:00:00.000Z`).getTime()) ? rawTo : "";
  if (rawFrom && !from) notes.push("The start date was not in YYYY-MM-DD form and was ignored.");
  if (rawTo && !to) notes.push("The end date was not in YYYY-MM-DD form and was ignored.");
  if (from && to && from > to) {
    notes.push("The start date was after the end date, so the two were swapped.");
    [from, to] = [to, from];
  }

  const rawPage = Number(firstValue(input.page) || 1);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;

  return {
    filters: {
      query,
      group,
      action,
      entityType: entityType && /^[A-Za-z]+$/.test(entityType) ? entityType : "",
      actorUserId: actorUserId && UUID.test(actorUserId) ? actorUserId : "",
      from,
      to,
      page,
    },
    message: notes.length ? notes.join(" ") : null,
  };
}

type AuditRow = {
  id: string;
  createdAt: Date;
  action: string;
  entityType: string;
  entityId: string | null;
  details: unknown;
  actor: { id: string; fullName: string; email: string | null } | null;
};

function toEntry(row: AuditRow, subjectLabel?: string | null): ActivityLogEntry {
  const group = auditActionGroup(row.action);
  const summary = summarizeAuditDetails(row.details);
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    action: row.action,
    actionLabel: auditActionLabel(row.action),
    group,
    groupLabel: group ? AUDIT_GROUP_LABELS[group] : "Unclassified",
    known: group !== null,
    entityType: row.entityType,
    entityTypeLabel: auditEntityTypeLabel(row.entityType),
    entityId: row.entityId,
    actorName: row.actor?.fullName ?? null,
    actorEmail: row.actor?.email ?? null,
    subjectLabel: subjectLabel ?? null,
    details: summary.details,
    detailsOmitted: summary.omitted,
  };
}

function buildDateRange(filters: ActivityLogFilters) {
  if (!filters.from && !filters.to) return undefined;
  return {
    gte: filters.from ? dateOnlyUtc(filters.from) : undefined,
    // `to` is inclusive: the day itself counts, so the bound is its next midnight.
    lt: filters.to ? new Date(dateOnlyUtc(filters.to).getTime() + 86_400_000) : undefined,
  };
}

/** Describes the filters in one sentence, for the CSV header and the UI. */
export function describeActivityFilters(filters: ActivityLogFilters) {
  const parts: string[] = [];
  if (filters.group) parts.push(`area ${AUDIT_GROUP_LABELS[filters.group]}`);
  if (filters.action) parts.push(`action ${auditActionLabel(filters.action)}`);
  if (filters.entityType) parts.push(`record type ${auditEntityTypeLabel(filters.entityType)}`);
  if (filters.actorUserId) parts.push("one staff member");
  if (filters.query) parts.push(`matching “${filters.query}”`);
  if (filters.from || filters.to) parts.push(`from ${filters.from || "the first entry"} to ${filters.to || "today"}`);
  return parts.length ? parts.join(", ") : "no filters — the whole log";
}

/** The `where` clause shared by the screen and the CSV export. */
function buildSchoolWhere(schoolId: string, filters: ActivityLogFilters) {
  const createdAt = buildDateRange(filters);
  return {
    schoolId,
    ...(filters.group ? { action: { in: auditActionsInGroup(filters.group) } } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.entityType ? { entityType: filters.entityType } : {}),
    ...(filters.actorUserId ? { actorUserId: filters.actorUserId } : {}),
    ...(filters.query ? { OR: buildQueryClauses(filters.query) } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

function buildQueryClauses(query: string) {
  return [
    { action: { contains: query.toUpperCase(), mode: "insensitive" as const } },
    { entityType: { contains: query, mode: "insensitive" as const } },
    { actor: { fullName: { contains: query, mode: "insensitive" as const } } },
    { actor: { email: { contains: query, mode: "insensitive" as const } } },
  ];
}

/**
 * Reads the school activity log for one screen page, plus the facet counts the
 * filter bar needs.
 */
export async function getActivityLogWorkspace(input: {
  schoolId: string;
  filters: ActivityLogFilters;
  title?: string;
}): Promise<ActivityLogWorkspaceData> {
  const { schoolId, filters } = input;
  const pageSize = ACTIVITY_PAGE_SIZE;
  const skip = (filters.page - 1) * pageSize;
  const where = buildSchoolWhere(schoolId, filters);

  return withTenantContext<ActivityLogWorkspaceData>(schoolId, async (tx) => {
    const [total, rows, actionCounts, entityTypeCounts, actorCounts, span] = await Promise.all([
      tx.schoolAuditLog.count({ where }),
      tx.schoolAuditLog.findMany({
        where,
        include: { actor: { select: { id: true, fullName: true, email: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: pageSize,
      }) as Promise<AuditRow[]>,
      tx.schoolAuditLog.groupBy({ by: ["action"], where: { schoolId }, _count: { _all: true } }),
      tx.schoolAuditLog.groupBy({ by: ["entityType"], where: { schoolId }, _count: { _all: true } }),
      tx.schoolAuditLog.groupBy({ by: ["actorUserId"], where: { schoolId }, _count: { _all: true } }),
      tx.schoolAuditLog.aggregate({ where: { schoolId }, _min: { createdAt: true }, _max: { createdAt: true } }),
    ]);

    const actorIds = actorCounts.map((row) => row.actorUserId).filter((id): id is string => Boolean(id));
    const actorUsers = actorIds.length
      ? await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, fullName: true, email: true } })
      : [];
    const actorNames = new Map(actorUsers.map((user) => [user.id, user.fullName]));

    const groupCounts = new Map<AuditGroup, number>();
    let unknownActions = 0;
    for (const row of actionCounts) {
      const group = auditActionGroup(row.action);
      if (!group) {
        unknownActions += row._count._all;
        continue;
      }
      groupCounts.set(group, (groupCounts.get(group) ?? 0) + row._count._all);
    }

    const unfilteredTotal = actionCounts.reduce((sum, row) => sum + row._count._all, 0);

    return {
      title: input.title ?? "Activity log",
      entries: rows.map((row) => toEntry(row)),
      total,
      unfilteredTotal,
      page: filters.page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      filters,
      groups: AUDIT_GROUPS.map((group) => ({
        group,
        label: AUDIT_GROUP_LABELS[group],
        count: groupCounts.get(group) ?? 0,
      })).filter((entry) => entry.count > 0 || entry.group === filters.group),
      entityTypes: entityTypeCounts
        .map((row) => ({ value: row.entityType, label: auditEntityTypeLabel(row.entityType), count: row._count._all }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      actors: actorCounts
        .filter((row) => row.actorUserId && actorNames.has(row.actorUserId))
        .map((row) => ({ userId: row.actorUserId as string, label: actorNames.get(row.actorUserId as string) as string }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      range: { oldestAt: span._min.createdAt?.toISOString() ?? null, newestAt: span._max.createdAt?.toISOString() ?? null },
      message: unknownActions
        ? `${unknownActions} entr${unknownActions === 1 ? "y" : "ies"} use an action this build does not recognise; they are listed under “Unclassified”.`
        : null,
    };
  });
}

/**
 * Reads the platform audit log — Super Admin actions across every school —
 * resolving the school a row is about so the list names schools, not ids.
 */
export async function getPlatformActivityWorkspace(input: {
  userId: string;
  filters: ActivityLogFilters;
}): Promise<ActivityLogWorkspaceData> {
  const { userId, filters } = input;
  const pageSize = ACTIVITY_PAGE_SIZE;
  const skip = (filters.page - 1) * pageSize;

  const where = buildPlatformWhere(filters);

  return withPlatformContext<ActivityLogWorkspaceData>(userId, async (tx) => {
    const [total, rows, actionCounts, entityTypeCounts, actorCounts, span] = await Promise.all([
      tx.platformAuditLog.count({ where }),
      tx.platformAuditLog.findMany({
        where,
        include: { actor: { select: { id: true, fullName: true, email: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: pageSize,
      }) as Promise<AuditRow[]>,
      tx.platformAuditLog.groupBy({ by: ["action"], _count: { _all: true } }),
      tx.platformAuditLog.groupBy({ by: ["entityType"], _count: { _all: true } }),
      tx.platformAuditLog.groupBy({ by: ["actorUserId"], _count: { _all: true } }),
      tx.platformAuditLog.aggregate({ _min: { createdAt: true }, _max: { createdAt: true } }),
    ]);

    const schoolIds = rows.filter((row) => row.entityType === "School" && row.entityId && UUID.test(row.entityId)).map((row) => row.entityId as string);
    const schools = schoolIds.length ? await tx.school.findMany({ where: { id: { in: schoolIds } }, select: { id: true, name: true, slug: true } }) : [];
    const schoolNames = new Map(schools.map((school) => [school.id, `${school.name} (${school.slug})`]));

    const actorIds = actorCounts.map((row) => row.actorUserId).filter((id): id is string => Boolean(id));
    const actorUsers = actorIds.length
      ? await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, fullName: true } })
      : [];
    const actorNames = new Map(actorUsers.map((user) => [user.id, user.fullName]));

    const groupCounts = new Map<AuditGroup, number>();
    let unknownActions = 0;
    for (const row of actionCounts) {
      const group = auditActionGroup(row.action);
      if (!group) {
        unknownActions += row._count._all;
        continue;
      }
      groupCounts.set(group, (groupCounts.get(group) ?? 0) + row._count._all);
    }

    return {
      title: "System activity",
      entries: rows.map((row) => toEntry(row, row.entityId ? (schoolNames.get(row.entityId) ?? null) : null)),
      total,
      unfilteredTotal: actionCounts.reduce((sum, row) => sum + row._count._all, 0),
      page: filters.page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      filters,
      groups: AUDIT_GROUPS.map((group) => ({ group, label: AUDIT_GROUP_LABELS[group], count: groupCounts.get(group) ?? 0 })).filter(
        (entry) => entry.count > 0,
      ),
      entityTypes: entityTypeCounts
        .map((row) => ({ value: row.entityType, label: auditEntityTypeLabel(row.entityType), count: row._count._all }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      actors: actorCounts
        .filter((row) => row.actorUserId && actorNames.has(row.actorUserId))
        .map((row) => ({ userId: row.actorUserId as string, label: actorNames.get(row.actorUserId as string) as string }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      range: { oldestAt: span._min.createdAt?.toISOString() ?? null, newestAt: span._max.createdAt?.toISOString() ?? null },
      message: unknownActions
        ? `${unknownActions} entr${unknownActions === 1 ? "y" : "ies"} use an action this build does not recognise.`
        : null,
    };
  });
}

/**
 * Reads every entry matching the filters, up to `MAX_ACTIVITY_EXPORT_ROWS`, for
 * the CSV download. Uses the same `where` clause as the screen through
 * `buildSchoolWhere`, so a file can never show entries the screen would hide.
 */
export async function getActivityLogExport(input: {
  schoolId: string;
  filters: ActivityLogFilters;
}): Promise<{ entries: ActivityLogEntry[]; total: number; truncated: boolean }> {
  const { schoolId, filters } = input;
  const where = buildSchoolWhere(schoolId, filters);

  return withTenantContext(schoolId, async (tx) => {
    const total = await tx.schoolAuditLog.count({ where });
    const rows = (await tx.schoolAuditLog.findMany({
      where,
      include: { actor: { select: { id: true, fullName: true, email: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_ACTIVITY_EXPORT_ROWS,
    })) as AuditRow[];
    return { entries: rows.map((row) => toEntry(row)), total, truncated: total > rows.length };
  });
}

/** The platform log has no tenant column: access is the Super Admin grant. */
function buildPlatformWhere(filters: ActivityLogFilters) {
  const createdAt = buildDateRange(filters);
  return {
    ...(filters.group ? { action: { in: auditActionsInGroup(filters.group) } } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.entityType ? { entityType: filters.entityType } : {}),
    ...(filters.actorUserId ? { actorUserId: filters.actorUserId } : {}),
    ...(filters.query ? { OR: buildQueryClauses(filters.query) } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

/** Platform-log counterpart of `getActivityLogExport`, for the operator CSV. */
export async function getPlatformActivityExport(input: {
  userId: string;
  filters: ActivityLogFilters;
}): Promise<{ entries: ActivityLogEntry[]; total: number; truncated: boolean }> {
  const { userId, filters } = input;
  const where = buildPlatformWhere(filters);

  return withPlatformContext(userId, async (tx) => {
    const total = await tx.platformAuditLog.count({ where });
    const rows = (await tx.platformAuditLog.findMany({
      where,
      include: { actor: { select: { id: true, fullName: true, email: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_ACTIVITY_EXPORT_ROWS,
    })) as AuditRow[];

    const schoolIds = rows
      .filter((row) => row.entityType === "School" && row.entityId && UUID.test(row.entityId))
      .map((row) => row.entityId as string);
    const schools = schoolIds.length
      ? await tx.school.findMany({ where: { id: { in: schoolIds } }, select: { id: true, name: true, slug: true } })
      : [];
    const schoolNames = new Map(schools.map((school) => [school.id, `${school.name} (${school.slug})`]));

    return {
      entries: rows.map((row) => toEntry(row, row.entityId ? (schoolNames.get(row.entityId) ?? null) : null)),
      total,
      truncated: total > rows.length,
    };
  });
}

/**
 * Rows for the activity CSV, shared by the download route so the file and the
 * screen cannot disagree about wording or ordering.
 */export function activityLogCsvRows(input: {
  heading: string;
  exportedBy: string;
  filters: ActivityLogFilters;
  entries: ActivityLogEntry[];
  total: number;
  truncated: boolean;
}) {
  const { heading, exportedBy, filters, entries, total, truncated } = input;
  const rows: Array<Array<string | number>> = [
    [heading],
    ["Downloaded by", exportedBy],
    ["Filters", describeActivityFilters(filters)],
    ["Rows in this file", entries.length],
    ["Rows matching the filters", total],
    [],
    ["When (Ghana time)", "Who", "Staff email", "Action", "Area", "Record type", "Record ID", "About", "Details"],
    ...entries.map((entry) => [
      formatGhanaDateTime(entry.createdAt, { second: "2-digit" }),
      entry.actorName ?? "System",
      entry.actorEmail ?? "",
      entry.actionLabel,
      entry.groupLabel,
      entry.entityTypeLabel,
      entry.entityId ?? "",
      entry.subjectLabel ?? "",
      entry.details.map((detail) => `${detail.label}: ${detail.value}`).join("; "),
    ]),
    [],
    [
      "The log is append-only: SchoolDesk never edits or deletes an entry, and no screen offers a way to do so.",
    ],
    truncated
      ? [`Only the most recent ${MAX_ACTIVITY_EXPORT_ROWS} matching entries are included; narrow the filters to see the rest.`]
      : [],
  ];
  return rows.filter((row) => row.length > 0);
}
