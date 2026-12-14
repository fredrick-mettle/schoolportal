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
export default async function PlatformSubscriptionsPage({ searchParams }: { searchParams: Promise<{ school?: string }> }) {
  const context = await requirePlatformContext();
  const params = await searchParams;
  const workspace = await withPlatformContext(context.userId, (tx) => getSubscriptionWorkspace(tx));
  // The directory links here as `?school=<id>`. A school the operator cannot see — one that is
  // not on this platform, or an id typed by hand — is ignored rather than an error: the screen
  // still works, and guessing at a row would open somebody else's form.
  const wantedSchool = workspace.schools.some((row) => row.schoolId === params.school) ? (params.school ?? null) : null;

  return (
    <PlatformAppShell email={context.email}>
      <SubscriptionsManager workspace={workspace} initialSchoolId={wantedSchool} />
    </PlatformAppShell>
  );
}
