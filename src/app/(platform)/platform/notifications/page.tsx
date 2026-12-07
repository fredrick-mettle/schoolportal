import type { Metadata } from "next";
import { NotificationOutboxView } from "@/components/notifications/notification-outbox-view";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { requirePlatformContext } from "@/lib/auth/context";
import { getOutboxWorkspace, normalizeOutboxFilters } from "@/server/services/notification-outbox";

export const metadata: Metadata = { title: "Recorded messages" };

type OutboxSearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The operator's outbox: every message the application wanted to send, and what
 * happened to it. On a deployment with no provider configured — the default — this
 * is where a password reset link waits to be handed over.
 */
export default async function PlatformNotificationsPage({ searchParams }: { searchParams: OutboxSearchParams }) {
  const context = await requirePlatformContext();
  const { filters, message } = normalizeOutboxFilters(await searchParams);
  const data = await getOutboxWorkspace({ userId: context.userId, filters });

  return (
    <PlatformAppShell email={context.email}>
      <NotificationOutboxView data={data} filterMessage={message} basePath="/platform/notifications" />
    </PlatformAppShell>
  );
}
