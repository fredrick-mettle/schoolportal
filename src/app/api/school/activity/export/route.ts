import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { formatGhanaDate } from "@/lib/format";
import { withTenantContext } from "@/lib/tenancy/context";
import {
  ACTIVITY_ROLES,
  activityLogCsvRows,
  getActivityLogExport,
  normalizeActivityFilters,
} from "@/server/services/activity-log";

export const runtime = "nodejs";

/**
 * CSV export of the school activity log.
 *
 * Built from the same service and the same filter normalisation as the
 * `/dashboard/activity` screen, so a downloaded file cannot disagree with what
 * leadership just read: same role gate, same tenant scoping, same wording for
 * every action. Downloading is itself an audited event — the row recording this
 * export is written after the file contents are assembled, so the file never
 * claims to contain its own download record.
 *
 * The log stays append-only: this route can only read it.
 */

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => ACTIVITY_ROLES.includes(role))) {
    return NextResponse.json({ error: "The activity log is available to school leadership." }, { status: 403 });
  }

  const { filters } = normalizeActivityFilters(Object.fromEntries(new URL(request.url).searchParams));

  try {
    const exported = await getActivityLogExport({ schoolId: context.schoolId, filters });
    const rows = activityLogCsvRows({
      heading: `Activity log — ${context.schoolName}`,
      exportedBy: context.roles.join(", "),
      filters,
      entries: exported.entries,
      total: exported.total,
      truncated: exported.truncated,
    });

    await withTenantContext(context.schoolId, async (tx) => {
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "ACTIVITY_LOG_EXPORTED",
          entityType: "ActivityLog",
          details: {
            source: "activity_log",
            recordType: filters.group ?? "all_areas",
            rowCount: exported.entries.length,
            matchingRows: exported.total,
            truncated: exported.truncated,
            ...(filters.query ? { query: filters.query } : {}),
            ...(filters.from ? { fromDate: filters.from } : {}),
            ...(filters.to ? { toDate: filters.to } : {}),
          },
        },
      });
    });

    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="schooldesk-activity-log-${formatGhanaDate(new Date()).replaceAll("/", "-")}.csv"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Activity log export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The activity log could not be exported. Try again or contact support." }, { status: 500 });
  }
}
