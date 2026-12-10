import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { SchoolSetup } from "@/components/setup/school-setup";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { withTenantContext } from "@/lib/tenancy/context";
import { getSchoolEntitlement } from "@/server/services/subscriptions";

export const metadata: Metadata = { title: "School setup" };

export default async function SchoolSetupPage() {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER"]);
  const session = await auth();
  const data = await withTenantContext(context.schoolId, async (tx) => {
    const [school, settings, academicYears, classes, subjects, teachers, assignments, entitlement] = await Promise.all([
      tx.school.findUnique({ where: { id: context.schoolId }, select: { name: true } }),
      tx.schoolSettings.findUnique({ where: { schoolId: context.schoolId }, select: { address: true, phone: true, motto: true, headteacherName: true, attendanceLockDays: true, absenceAlertsEnabled: true, absenceAlertDays: true } }),
      tx.academicYear.findMany({
        where: { schoolId: context.schoolId },
        orderBy: { startsOn: "desc" },
        include: { terms: { orderBy: { termNumber: "asc" } } },
      }),
      tx.schoolClass.findMany({ where: { schoolId: context.schoolId }, orderBy: [{ level: "asc" }, { name: "asc" }, { stream: "asc" }] }),
      tx.subject.findMany({ where: { schoolId: context.schoolId }, orderBy: { name: "asc" } }),
      tx.teacherProfile.findMany({
        where: { schoolId: context.schoolId },
        orderBy: { createdAt: "asc" },
        include: { membership: { include: { user: { select: { id: true, fullName: true, email: true, phoneE164: true, status: true } } } } },
      }),
      tx.classSubjectAssignment.findMany({
        where: { schoolId: context.schoolId },
        orderBy: { createdAt: "desc" },
        include: {
          schoolClass: { select: { name: true, stream: true } },
          subject: { select: { name: true } },
          teacherProfile: { include: { membership: { include: { user: { select: { fullName: true } } } } } },
          academicYear: { select: { name: true, status: true } },
        },
      }),
      // Read beside the rest rather than after it: the teacher form needs to say how many
      // seats are left, and a school with no subscription gets `null` and no line at all.
      getSchoolEntitlement(tx, context.schoolId),
    ]);
    return { school, settings, academicYears, classes, subjects, teachers, assignments, entitlement };
  });

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <SchoolSetup data={data} entitlement={data.entitlement} />
    </AppShell>
  );
}
