import type { Metadata } from "next";
import { ActivityLogView } from "@/components/activity/activity-log-view";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { requirePlatformContext } from "@/lib/auth/context";
import { getPlatformActivityWorkspace, normalizeActivityFilters } from "@/server/services/activity-log";

export const metadata: Metadata = { title: "System activity" };

type ActivitySearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Platform-side counterpart of the school activity log: Super Admin actions
 * across every school, read from `PlatformAuditLog`.
 */
export default async function PlatformActivityPage({ searchParams }: { searchParams: ActivitySearchParams }) {
  const context = await requirePlatformContext();
  const { filters, message } = normalizeActivityFilters(await searchParams);
  const data = await getPlatformActivityWorkspace({ userId: context.userId, filters });

  return (
    <PlatformAppShell email={context.email}>
      <ActivityLogView
        data={data}
        filterMessage={message}
        basePath="/platform/activity"
        eyebrow="Platform operations"
        heading="System activity"
        description="Every action taken by a platform administrator — school access paused or restored, and files taken out of the platform — with who did it and when. School staff cannot see this log, and it does not contain their schools' internal changes."
        badge="Super Admin only"
        exportPath="/api/platform/activity/export"
      />
    </PlatformAppShell>
  );
}
