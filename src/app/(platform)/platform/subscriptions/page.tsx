import type { Metadata } from "next";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { SubscriptionsManager } from "@/components/platform/subscriptions-manager";
import { requirePlatformContext } from "@/lib/auth/context";
import { withPlatformContext } from "@/lib/tenancy/context";
import { getSubscriptionWorkspace } from "@/server/services/subscriptions";

export const metadata: Metadata = { title: "Subscriptions" };

/**
 * What every school is entitled to, what has been recorded as paid for it, and the catalogue
 * those entitlements come from.
 *
 * Read inside a platform context, so every school's subscription is visible at once; the
 * pupil and staff-seat counts come from the same transaction, which is what makes "24 of 600
 * pupils" a statement about one moment rather than two queries that could disagree.
 */
export default async function PlatformSubscriptionsPage() {
  const context = await requirePlatformContext();
  const workspace = await withPlatformContext(context.userId, (tx) => getSubscriptionWorkspace(tx));

  return (
    <PlatformAppShell email={context.email}>
      <SubscriptionsManager workspace={workspace} />
    </PlatformAppShell>
  );
}
