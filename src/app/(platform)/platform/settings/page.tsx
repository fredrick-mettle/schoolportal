import type { Metadata } from "next";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { SettingsManager } from "@/components/platform/settings-manager";
import { requirePlatformContext } from "@/lib/auth/context";
import { withPlatformContext } from "@/lib/tenancy/context";
import { getPlatformSettings } from "@/server/services/subscriptions";

export const metadata: Metadata = { title: "Platform settings" };

/**
 * The platform's own configuration: the four things an operator can change while the product
 * runs, and a read-only account of what this deployment is configured to do.
 *
 * Environment variables are not settings an operator can change — on a deployment they are
 * baked in when it is built — so the panel below reports them rather than pretending to edit
 * them, and reports whether a provider exists at all rather than any value of one.
 */
export default async function PlatformSettingsPage() {
  const context = await requirePlatformContext();
  const settings = await withPlatformContext(context.userId, (tx) => getPlatformSettings(tx));

  return (
    <PlatformAppShell email={context.email}>
      <SettingsManager settings={settings} />
    </PlatformAppShell>
  );
}
