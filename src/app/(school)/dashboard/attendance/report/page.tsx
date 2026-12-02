import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { AttendanceReportView } from "@/components/attendance/attendance-report-view";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getAttendanceReportWorkspace } from "@/server/services/attendance-reports";

export const metadata: Metadata = { title: "Attendance reports" };

type AttendanceReportSearchParams = Promise<{ classId?: string | string[]; termId?: string | string[] }>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AttendanceReportPage({ searchParams }: { searchParams: AttendanceReportSearchParams }) {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"]);
  const session = await auth();
  const params = await searchParams;
  const data = await getAttendanceReportWorkspace({
    schoolId: context.schoolId,
    membershipId: context.membershipId,
    roles: context.roles,
    requestedClassId: firstValue(params.classId),
    requestedTermId: firstValue(params.termId),
  });

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <AttendanceReportView
        key={`${data.selectedClass?.id ?? "none"}:${data.selectedTerm?.id ?? "none"}`}
        data={data}
        selectedClassId={data.selectedClass?.id ?? ""}
        selectedTermId={data.selectedTerm?.id ?? ""}
      />
    </AppShell>
  );
}
