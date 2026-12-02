import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { ResultsManager } from "@/components/results/results-manager";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getResultsWorkspace } from "@/server/services/results";

export const metadata: Metadata = { title: "Assessment marks" };

type ResultsSearchParams = Promise<{
  course?: string | string[];
  assessmentId?: string | string[];
}>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ResultsPage({ searchParams }: { searchParams: ResultsSearchParams }) {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"]);
  const session = await auth();
  const params = await searchParams;
  const courseValue = firstValue(params.course) ?? "";
  const [requestedClassId, requestedSubjectId] = courseValue.split(":");
  const data = await getResultsWorkspace({
    schoolId: context.schoolId,
    membershipId: context.membershipId,
    roles: context.roles,
    requestedClassId,
    requestedSubjectId,
    requestedAssessmentId: firstValue(params.assessmentId),
  });

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <ResultsManager key={`${data.selectedClassId}:${data.selectedSubjectId}:${data.selectedAssessment?.id ?? "new"}:${data.gradeBands.map((band) => `${band.label}-${band.minimumBasisPoints}`).join("|")}:${data.gradeScaleLocked}`} data={data} />
    </AppShell>
  );
}
