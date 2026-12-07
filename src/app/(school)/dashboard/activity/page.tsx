import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { ActivityLogView } from "@/components/activity/activity-log-view";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { ACTIVITY_ROLES, getActivityLogWorkspace, normalizeActivityFilters } from "@/server/services/activity-log";

export const metadata: Metadata = { title: "Activity log" };

type ActivitySearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Who changed what in this school, and when.
 *
 * Reads the `SchoolAuditLog` rows that every mutating route already writes
 * inside the same transaction as the change it records. Leadership only
 * (`ACTIVITY_ROLES`): entries name the actor and repeat amounts and result
 * decisions, so the screen is not offered to teachers, bursars, or parents.
 */
export default async function ActivityLogPage({ searchParams }: { searchParams: ActivitySearchParams }) {
  const context = await requireActiveSchoolContext(ACTIVITY_ROLES);
  const session = await auth();
  const { filters, message } = normalizeActivityFilters(await searchParams);
  const data = await getActivityLogWorkspace({ schoolId: context.schoolId, filters });

  return (
    <AppShell
      schoolName={context.schoolName}
      isDemo={context.isDemo}
      userName={session?.user?.name || "School user"}
      roles={context.roles}
    >
      <ActivityLogView
        data={data}
        filterMessage={message}
        basePath="/dashboard/activity"
        eyebrow="Accountability"
        heading="Activity log"
        description="Every change made in this workspace — records created, registers saved, payments recorded and reversed, results finalized, and files downloaded — with the person who made it and the time it happened."
        badge="Leadership only"
        exportPath="/api/school/activity/export"
      />
    </AppShell>
  );
}
