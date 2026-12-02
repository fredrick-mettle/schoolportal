import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { AttendanceManager } from "@/components/attendance/attendance-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getAttendanceWorkspace } from "@/server/services/attendance";

export const metadata: Metadata = { title: "Attendance" };

type AttendanceSearchParams = Promise<{ classId?: string | string[]; date?: string | string[] }>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AttendancePage({ searchParams }: { searchParams: AttendanceSearchParams }) {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"]);
  const session = await auth();
  const params = await searchParams;
  const data = await getAttendanceWorkspace({
    schoolId: context.schoolId,
    membershipId: context.membershipId,
    roles: context.roles,
    requestedClassId: firstValue(params.classId),
    requestedDate: firstValue(params.date),
  });

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <AttendanceManager key={`${data.selectedClassId}:${data.attendanceDate}`} data={data} />
    </AppShell>
  );
}
