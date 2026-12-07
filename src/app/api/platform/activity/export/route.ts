import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { formatGhanaDate } from "@/lib/format";
import { withPlatformContext } from "@/lib/tenancy/context";
import { activityLogCsvRows, getPlatformActivityExport, normalizeActivityFilters } from "@/server/services/activity-log";

export const runtime = "nodejs";

/**
 * CSV export of the platform audit log — what Super Admins did, across schools.
 *
 * Mirrors the school activity export: the file is built from the same service
 * the `/platform/activity` screen reads, and the download is itself recorded in
 * the log after the file contents are assembled, so the file never claims to
 * contain its own download record. Access is checked twice — once from the
 * session here, and again by `withPlatformContext`, which refuses to open the
 * transaction unless the caller still holds an active SUPER_ADMIN grant.
 */

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) {
    return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  }

  const { filters } = normalizeActivityFilters(Object.fromEntries(new URL(request.url).searchParams));

  try {
    const exported = await getPlatformActivityExport({ userId: session.user.id, filters });
    const rows = activityLogCsvRows({
      heading: "System activity — SchoolDesk platform",
      exportedBy: session.user.email ?? session.user.name ?? "Platform administrator",
      filters,
      entries: exported.entries,
      total: exported.total,
      truncated: exported.truncated,
    });

    await withPlatformContext(session.user.id, async (tx) => {
      await tx.platformAuditLog.create({
        data: {
          actorUserId: session.user.id,
          action: "PLATFORM_ACTIVITY_LOG_EXPORTED",
          entityType: "ActivityLog",
          details: {
            source: "platform_activity",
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
        "content-disposition": `attachment; filename="schooldesk-system-activity-${formatGhanaDate(new Date()).replaceAll("/", "-")}.csv"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Platform activity export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The system activity log could not be exported. Try again or contact support." }, { status: 500 });
  }
}
