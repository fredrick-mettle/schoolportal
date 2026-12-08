import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { MarksImport } from "@/components/results/marks-import";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getMarksImportWorkspace, MARKS_IMPORT_ROLES } from "@/server/services/imports";

export const metadata: Metadata = { title: "Import marks" };

type ImportSearchParams = Promise<{
  course?: string | string[];
  assessmentId?: string | string[];
}>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function MarksImportPage({ searchParams }: { searchParams: ImportSearchParams }) {
  // Leadership or a teacher, and the route behind this screen checks it again against the
  // assessment itself: who may pour marks into one course is decided by the same
  // assignment rule that decides who may type them in.
  const context = await requireActiveSchoolContext(MARKS_IMPORT_ROLES);
  const session = await auth();
  const params = await searchParams;
  const courseValue = firstValue(params.course) ?? "";
  const [requestedClassId, requestedSubjectId] = courseValue.split(":");
  const data = await getMarksImportWorkspace({
    schoolId: context.schoolId,
    membershipId: context.membershipId,
    roles: context.roles,
    requestedClassId,
    requestedSubjectId,
    requestedAssessmentId: firstValue(params.assessmentId),
  });

  const courseKey = data.selectedCourse ? `${data.selectedCourse.classId}:${data.selectedCourse.subjectId}` : "none";

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      {/* Keyed on the selection so changing course or assessment starts from a clean
          screen: a preview of one assessment must never survive a move to another. */}
      <MarksImport key={`${courseKey}:${data.selectedAssessment?.id ?? "none"}`} data={data} />
    </AppShell>
  );
}
