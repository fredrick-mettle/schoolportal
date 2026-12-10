import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { StaffManager } from "@/components/staff/staff-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { withTenantContext } from "@/lib/tenancy/context";
import { getStaffWorkspace, STAFF_ROLES } from "@/server/services/staff";
import { getSchoolEntitlement } from "@/server/services/subscriptions";

export const metadata: Metadata = { title: "Staff & classes" };

export default async function StaffPage() {
  // A teacher may read this directory; the service decides what a reader who cannot
  // manage staff is sent, so the gate here is about opening the screen at all and the
  // route behind it checks again on every write.
  const context = await requireActiveSchoolContext(STAFF_ROLES);
  const session = await auth();
  const [data, entitlement] = await withTenantContext(context.schoolId, (tx) =>
    Promise.all([
      getStaffWorkspace({ tx, schoolId: context.schoolId, membershipId: context.membershipId, roles: context.roles }),
      // Read beside the directory rather than after it: the seat count has to be the same
      // number the directory is showing, and `null` for a school with no subscription.
      getSchoolEntitlement(tx, context.schoolId),
    ]),
  );

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <StaffManager data={data} entitlement={entitlement} />
    </AppShell>
  );
}
