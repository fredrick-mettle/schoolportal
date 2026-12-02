import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { FeeManager } from "@/components/fees/fee-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getFeeManagementData } from "@/server/services/fees";

export const metadata: Metadata = { title: "School fees" };

export default async function FeesPage() {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR"]);
  const session = await auth();
  const data = await getFeeManagementData(context.schoolId);

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <FeeManager data={data} />
    </AppShell>
  );
}
