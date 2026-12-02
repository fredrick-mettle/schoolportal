import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { ReportCardView } from "@/components/results/report-card-view";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getFinalizedResultsHistory, getReportCardWorkspace } from "@/server/services/results";

export const metadata: Metadata = { title: "Report cards" };

type ReportCardSearchParams = Promise<{
  studentId?: string | string[];
  termId?: string | string[];
}>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ReportCardsPage({ searchParams }: { searchParams: ReportCardSearchParams }) {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"]);
  const session = await auth();
  const params = await searchParams;
  const [data, history] = await Promise.all([
    getReportCardWorkspace({
      schoolId: context.schoolId,
      membershipId: context.membershipId,
      roles: context.roles,
      requestedStudentId: firstValue(params.studentId),
      requestedTermId: firstValue(params.termId),
    }),
    getFinalizedResultsHistory({ schoolId: context.schoolId, membershipId: context.membershipId, roles: context.roles }),
  ]);

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <ReportCardView
        key={`${data.selectedStudent?.id ?? "none"}:${data.selectedTerm?.id ?? "none"}`}
        data={data}
        selectedStudentId={data.selectedStudent?.id ?? ""}
        selectedTermId={data.selectedTerm?.id ?? ""}
        history={history}
      />
    </AppShell>
  );
}
