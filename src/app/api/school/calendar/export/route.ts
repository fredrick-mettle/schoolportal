import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { withTenantContext } from "@/lib/tenancy/context";
import { CALENDAR_CATEGORIES, CALENDAR_ROLES, MAX_CALENDAR_ROWS, calendarCsvRows, getCalendarWorkspace } from "@/server/services/calendar";

export const runtime = "nodejs";

/**
 * CSV of the school calendar for the window the screen is showing.
 *
 * Built from the same service the screen reads, so a downloaded file cannot disagree with
 * what somebody just looked at: the same window, the same filters, the same term labels.
 * It is a notice-board and office file, not a register — nothing in it is sent to anybody,
 * and the file says so.
 */

function safeFilePart(value: string) {
  return value.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40) || "calendar";
}

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => CALENDAR_ROLES.includes(role))) {
    return NextResponse.json({ error: "The school calendar is available to this school's staff." }, { status: 403 });
  }

  const params = new URL(request.url).searchParams;
  const from = params.get("from");
  const to = params.get("to");
  const classId = params.get("classId");
  const category = params.get("category");
  if (category && !CALENDAR_CATEGORIES.includes(category as (typeof CALENDAR_CATEGORIES)[number])) {
    return NextResponse.json({ error: "That is not a kind of event this calendar holds." }, { status: 400 });
  }
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) {
    return NextResponse.json({ error: "Choose a window as two dates, YYYY-MM-DD." }, { status: 400 });
  }

  try {
    const data = await withTenantContext(context.schoolId, (tx) =>
      getCalendarWorkspace({
        tx,
        schoolId: context.schoolId,
        roles: context.roles,
        from,
        to,
        classId: classId || null,
        category: (category as (typeof CALENDAR_CATEGORIES)[number]) || null,
      }),
    );

    const rows = calendarCsvRows(data.events);
    rows.push(
      [],
      [`${data.events.length} event(s) from ${data.range.from} to ${data.range.to}${data.truncated ? `, the first ${MAX_CALENDAR_ROWS} only` : ""}.`],
      ["SchoolDesk does not send SMS, WhatsApp, or email. A calendar is read here and printed or shared by the school."],
    );

    await withTenantContext(context.schoolId, async (tx) => {
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "CALENDAR_EXPORTED",
          entityType: "School",
          entityId: context.schoolId,
          details: {
            source: "school_calendar_export",
            recordType: category ? `Calendar — ${category.toLowerCase()} events` : classId ? "Calendar — one class" : "Calendar — whole school",
            rowCount: data.events.length,
            truncated: data.truncated,
          },
        },
      });
    });

    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="schooldesk-calendar-${safeFilePart(data.range.from)}-to-${safeFilePart(data.range.to)}.csv"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error("School calendar export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The school calendar could not be exported. Try again or contact support." }, { status: 500 });
  }
}
