import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { StaffManager } from "@/components/staff/staff-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { withTenantContext } from "@/lib/tenancy/context";
import { getStaffWorkspace, STAFF_ROLES } from "@/server/services/staff";

export const metadata: Metadata = { title: "Staff & classes" };

export default async function StaffPage() {
  // A teacher may read this directory; the service decides what a reader who cannot
  // manage staff is sent, so the gate here is about opening the screen at all and the
  // route behind it checks again on every write.
  const context = await requireActiveSchoolContext(STAFF_ROLES);
  const session = await auth();
  const data = await withTenantContext(context.schoolId, (tx) =>
    getStaffWorkspace({ tx, schoolId: context.schoolId, membershipId: context.membershipId, roles: context.roles }),
  );

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <StaffManager data={data} />
    </AppShell>
  );
}
