import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { CalendarManager } from "@/components/calendar/calendar-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { withTenantContext } from "@/lib/tenancy/context";
import { CALENDAR_CATEGORIES, CALENDAR_ROLES, getCalendarWorkspace, isDateKey } from "@/server/services/calendar";

export const metadata: Metadata = { title: "School calendar" };

type CalendarSearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * What happens inside the academic year: the holidays that close the school, exam weeks,
 * inset days, speech day, a PTA meeting, one class's excursion.
 *
 * The years and terms themselves — the shape of the year — stay in School setup, because
 * that is where a headteacher sets them and where an active term is chosen. This screen
 * reads the terms to say which one an event falls in, and to count the days the school has
 * marked as closed.
 */
export default async function CalendarPage({ searchParams }: { searchParams: CalendarSearchParams }) {
  const context = await requireActiveSchoolContext(CALENDAR_ROLES);
  const session = await auth();
  const params = await searchParams;

  const rawFrom = first(params.from);
  const rawTo = first(params.to);
  const rawClassId = first(params.classId);
  const rawCategory = first(params.category);

  const from = rawFrom && isDateKey(rawFrom) ? rawFrom : null;
  const to = rawTo && isDateKey(rawTo) ? rawTo : null;
  const category = rawCategory && (CALENDAR_CATEGORIES as readonly string[]).includes(rawCategory) ? rawCategory : null;
  const classId = rawClassId && (rawClassId === "whole-school" || /^[0-9a-f-]{36}$/i.test(rawClassId)) ? rawClassId : null;

  // A filter that was asked for and not applied is said out loud, the way the activity log
  // says it: a calendar that quietly answers a wider question than the one asked looks like
  // it worked, and then somebody prints the wrong term's holidays for the notice board.
  const ignored: string[] = [];
  if (rawFrom && !from) ignored.push(`the start date “${rawFrom}”`);
  if (rawTo && !to) ignored.push(`the end date “${rawTo}”`);
  if (rawCategory && !category) ignored.push(`the kind “${rawCategory}”`);
  if (rawClassId && !classId) ignored.push("that class");
  const filterMessage = ignored.length
    ? `${ignored.join(" and ")} ${ignored.length === 1 ? "was" : "were"} not recognised, so ${ignored.length === 1 ? "it was" : "they were"} ignored and the whole window is shown.`
    : null;

  const data = await withTenantContext(context.schoolId, (tx) =>
    getCalendarWorkspace({ tx, schoolId: context.schoolId, roles: context.roles, from, to, classId, category: category as (typeof CALENDAR_CATEGORIES)[number] | null }),
  );

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <CalendarManager data={data} filters={{ category, classId }} filterMessage={filterMessage} />
    </AppShell>
  );
}
