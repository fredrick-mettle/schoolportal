import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { StudentManager } from "@/components/students/student-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { accraDateKey } from "@/lib/format";
import { withTenantContext } from "@/lib/tenancy/context";

export const metadata: Metadata = { title: "Students" };

export default async function StudentsPage() {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER"]);
  const session = await auth();
  const data = await withTenantContext(context.schoolId, async (tx) => {
    const where = { schoolId: context.schoolId };
    const [classes, academicYears, students, totalStudents] = await Promise.all([
      tx.schoolClass.findMany({ where: { schoolId: context.schoolId, isActive: true }, orderBy: [{ level: "asc" }, { name: "asc" }, { stream: "asc" }] }),
      tx.academicYear.findMany({ where: { schoolId: context.schoolId, status: "ACTIVE" }, orderBy: { startsOn: "desc" } }),
      tx.student.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          enrollments: {
            where: { isCurrent: true, status: "ACTIVE" },
            take: 1,
            orderBy: { startsOn: "desc" },
            include: { schoolClass: { select: { name: true, stream: true } }, academicYear: { select: { name: true } } },
          },
          photos: {
            take: 1,
            orderBy: { updatedAt: "desc" },
            select: { id: true, updatedAt: true },
          },
          guardians: {
            orderBy: [{ isPrimary: "desc" }],
            include: {
              parentProfile: {
                include: {
                  membership: {
                    include: { user: { select: { fullName: true, email: true, phoneE164: true, status: true } } },
                  },
                },
              },
            },
          },
        },
      }),
      tx.student.count({ where }),
    ]);
    return { classes, academicYears, students, totalStudents };
  });

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <StudentManager data={data} defaultEnrollmentDate={accraDateKey()} />
    </AppShell>
  );
}
