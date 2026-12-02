import type { SchoolRole } from "@/lib/roles";
import { accraDateKey } from "@/lib/format";
import { calculateEqualWeightTermResult, formatGradePercent } from "@/lib/grading";
import { withTenantContext } from "@/lib/tenancy/context";

type ActiveYearRow = {
  id: string;
  name: string;
};

type ActiveTermRow = {
  id: string;
  name: string;
  academicYearId: string;
  academicYearName: string;
  startsOn: string;
  endsOn: string;
};

type GradeBandRow = {
  label: string;
  minimumBasisPoints: number;
};

type CourseRow = {
  classId: string;
  className: string;
  classStream: string;
  subjectId: string;
  subjectName: string;
};

type AssessmentRow = {
  id: string;
  title: string;
  assessmentDate: string;
  maxScore: string;
  scoreCount: number;
};

type RosterRow = {
  studentId: string;
  fullName: string;
  admissionNumber: string;
  score: string | null;
};

type TermScoreRow = {
  studentId: string;
  fullName: string;
  admissionNumber: string;
  maximum: string;
  score: string | null;
};

type TermResultRow = {
  studentId: string;
  fullName: string;
  admissionNumber: string;
  assessmentCount: number;
  completedCount: number;
  missingCount: number;
  averageBasisPoints: number | null;
  averagePercentage: string | null;
  gradeLabel: string | null;
  status: "COMPLETE" | "INCOMPLETE";
};

type FinalizationRow = {
  id: string;
  status: "FINALIZED" | "REOPENED";
  assessmentCount: number;
  studentCount: number;
  completeCount: number;
  incompleteCount: number;
  finalizedAt: string;
  reopenedAt: string | null;
};

type FinalizationEntryRow = {
  studentId: string;
  fullName: string;
  admissionNumber: string;
  assessmentCount: number;
  completedCount: number;
  missingCount: number;
  averageBasisPoints: number | null;
  gradeLabel: string | null;
  status: "COMPLETE" | "INCOMPLETE";
};

export async function getResultsWorkspace({
  schoolId,
  membershipId,
  roles,
  requestedClassId,
  requestedSubjectId,
  requestedAssessmentId,
}: {
  schoolId: string;
  membershipId: string;
  roles: SchoolRole[];
  requestedClassId?: string;
  requestedSubjectId?: string;
  requestedAssessmentId?: string;
}) {
  return withTenantContext(schoolId, async (tx) => {
    const activeYearRows = await tx.$queryRaw<ActiveYearRow[]>`
      SELECT "id", "name"
      FROM "AcademicYear"
      WHERE "schoolId" = ${schoolId}::uuid
        AND "status" = 'ACTIVE'
      ORDER BY "startsOn" DESC
      LIMIT 1
    `;
    const activeYear = activeYearRows[0] ?? null;
    const termRows = await tx.$queryRaw<ActiveTermRow[]>`
      SELECT
        term."id",
        term."name",
        term."academicYearId",
        year."name" AS "academicYearName",
        term."startsOn"::text AS "startsOn",
        term."endsOn"::text AS "endsOn"
      FROM "Term" AS term
      JOIN "AcademicYear" AS year
        ON year."id" = term."academicYearId" AND year."schoolId" = term."schoolId"
      WHERE term."schoolId" = ${schoolId}::uuid
        AND term."status" = 'ACTIVE'
        AND year."status" = 'ACTIVE'
      ORDER BY term."startsOn" DESC
      LIMIT 1
    `;
    const activeTerm = termRows[0] ?? null;
    const today = accraDateKey();
    const defaultAssessmentDate = activeTerm
      ? today < activeTerm.startsOn ? activeTerm.startsOn : today > activeTerm.endsOn ? activeTerm.endsOn : today
      : today;
    const isSchoolLeader = roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
    const gradeBands = activeYear
      ? await tx.$queryRaw<GradeBandRow[]>`
          SELECT "label", "minimumBasisPoints"
          FROM "GradeBand"
          WHERE "schoolId" = ${schoolId}::uuid
            AND "academicYearId" = ${activeYear.id}::uuid
          ORDER BY "minimumBasisPoints" DESC
        `
      : [];
    const gradeScoreRows = activeYear && gradeBands.length
      ? await tx.$queryRaw<Array<{ hasScores: boolean }>>`
          SELECT EXISTS (
            SELECT 1
            FROM "AssessmentScore" AS score
            JOIN "Assessment" AS assessment
              ON assessment."id" = score."assessmentId" AND assessment."schoolId" = score."schoolId"
            JOIN "Term" AS term
              ON term."id" = assessment."termId" AND term."schoolId" = assessment."schoolId"
            WHERE score."schoolId" = ${schoolId}::uuid
              AND term."academicYearId" = ${activeYear.id}::uuid
          ) AS "hasScores"
        `
      : [];
    const gradeScaleLocked = gradeBands.length > 0 && gradeScoreRows[0]?.hasScores === true;

    let courses: CourseRow[] = [];
    if (activeTerm && (isSchoolLeader || roles.includes("TEACHER"))) {
      courses = await tx.$queryRaw<CourseRow[]>`
        SELECT DISTINCT
          school_class."id" AS "classId",
          school_class."name" AS "className",
          school_class."stream" AS "classStream",
          subject."id" AS "subjectId",
          subject."name" AS "subjectName"
        FROM "ClassSubjectAssignment" AS assignment
        JOIN "SchoolClass" AS school_class
          ON school_class."id" = assignment."classId" AND school_class."schoolId" = assignment."schoolId"
        JOIN "Subject" AS subject
          ON subject."id" = assignment."subjectId" AND subject."schoolId" = assignment."schoolId"
        JOIN "TeacherProfile" AS teacher
          ON teacher."id" = assignment."teacherProfileId" AND teacher."schoolId" = assignment."schoolId"
        WHERE assignment."schoolId" = ${schoolId}::uuid
          AND assignment."academicYearId" = ${activeTerm.academicYearId}::uuid
          AND school_class."isActive" = true
          AND subject."isActive" = true
          AND (${isSchoolLeader}::boolean = true OR teacher."membershipId" = ${membershipId}::uuid)
        ORDER BY school_class."name", school_class."stream", subject."name"
      `;
    }

    const selectedCourse = courses.find((course) => course.classId === requestedClassId && course.subjectId === requestedSubjectId)
      ?? courses[0]
      ?? null;
    let assessments: AssessmentRow[] = [];
    let tooManyAssessments = false;
    if (activeTerm && selectedCourse) {
      const assessmentRows = await tx.$queryRaw<AssessmentRow[]>`
        SELECT
          assessment."id",
          assessment."title",
          assessment."assessmentDate"::text AS "assessmentDate",
          assessment."maxScore"::text AS "maxScore",
          COUNT(score."id")::int AS "scoreCount"
        FROM "Assessment" AS assessment
        LEFT JOIN "AssessmentScore" AS score
          ON score."assessmentId" = assessment."id" AND score."schoolId" = assessment."schoolId"
        WHERE assessment."schoolId" = ${schoolId}::uuid
          AND assessment."classId" = ${selectedCourse.classId}::uuid
          AND assessment."subjectId" = ${selectedCourse.subjectId}::uuid
          AND assessment."termId" = ${activeTerm.id}::uuid
        GROUP BY assessment."id"
        ORDER BY assessment."assessmentDate" DESC, assessment."createdAt" DESC
        LIMIT 101
      `;
      tooManyAssessments = assessmentRows.length > 100;
      assessments = assessmentRows.slice(0, 100);
    }
    const selectedAssessment = assessments.find((assessment) => assessment.id === requestedAssessmentId) ?? null;
    let students: Array<{ id: string; fullName: string; admissionNumber: string; score: string }> = [];
    let tooManyStudents = false;
    if (activeTerm && selectedCourse && selectedAssessment) {
      const roster = await tx.$queryRaw<RosterRow[]>`
        SELECT
          student."id" AS "studentId",
          student."fullName",
          student."admissionNumber",
          score."score"::text AS "score"
        FROM "StudentEnrollment" AS enrollment
        JOIN "Student" AS student
          ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
        LEFT JOIN "AssessmentScore" AS score
          ON score."schoolId" = enrollment."schoolId"
          AND score."assessmentId" = ${selectedAssessment.id}::uuid
          AND score."studentId" = student."id"
        WHERE enrollment."schoolId" = ${schoolId}::uuid
          AND enrollment."classId" = ${selectedCourse.classId}::uuid
          AND enrollment."academicYearId" = ${activeTerm.academicYearId}::uuid
          AND enrollment."status" = 'ACTIVE'
          AND enrollment."isCurrent" = true
          AND enrollment."startsOn" <= ${selectedAssessment.assessmentDate}::date
          AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= ${selectedAssessment.assessmentDate}::date)
          AND student."status" = 'ACTIVE'
        ORDER BY student."fullName", student."admissionNumber"
        LIMIT 501
      `;
      tooManyStudents = roster.length > 500;
      if (!tooManyStudents) {
        students = roster.map((student) => ({
          id: student.studentId,
          fullName: student.fullName,
          admissionNumber: student.admissionNumber,
          score: student.score ?? "",
        }));
      }
    }

    let finalization: FinalizationRow | null = null;
    if (activeTerm && selectedCourse) {
      const finalizationRows = await tx.$queryRaw<FinalizationRow[]>`
        SELECT
          "id",
          "status",
          "assessmentCount",
          "studentCount",
          "completeCount",
          "incompleteCount",
          "finalizedAt"::text AS "finalizedAt",
          "reopenedAt"::text AS "reopenedAt"
        FROM "TermResultFinalization"
        WHERE "schoolId" = ${schoolId}::uuid
          AND "classId" = ${selectedCourse.classId}::uuid
          AND "subjectId" = ${selectedCourse.subjectId}::uuid
          AND "termId" = ${activeTerm.id}::uuid
        LIMIT 1
      `;
      finalization = finalizationRows[0] ?? null;
    }
    const isFinalized = finalization?.status === "FINALIZED";

    let termResults: TermResultRow[] = [];
    let termResultsMessage: string | null = null;
    if (activeTerm && selectedCourse && isFinalized && finalization) {
      const entries = await tx.$queryRaw<FinalizationEntryRow[]>`
        SELECT
          "studentId",
          "fullName",
          "admissionNumber",
          "assessmentCount",
          "completedCount",
          "missingCount",
          "averageBasisPoints",
          "gradeLabel",
          "status"
        FROM "TermResultFinalizationEntry"
        WHERE "schoolId" = ${schoolId}::uuid
          AND "finalizationId" = ${finalization.id}::uuid
        ORDER BY "fullName", "admissionNumber"
      `;
      termResults = entries.map((entry) => ({
        ...entry,
        averagePercentage: entry.averageBasisPoints === null ? null : formatGradePercent(entry.averageBasisPoints),
      }));
    } else if (activeTerm && selectedCourse) {
      if (tooManyAssessments) {
        termResultsMessage = "Term results are unavailable because this course has more than 100 assessments in the active term.";
      } else if (!assessments.length) {
        termResultsMessage = "No assessments have been created for this class and subject in the active term.";
      } else {
        const termScoreRows = await tx.$queryRaw<TermScoreRow[]>`
          SELECT
            student."id" AS "studentId",
            student."fullName",
            student."admissionNumber",
            assessment."maxScore"::text AS "maximum",
            score."score"::text AS "score"
          FROM "Assessment" AS assessment
          JOIN "StudentEnrollment" AS enrollment
            ON enrollment."schoolId" = assessment."schoolId"
            AND enrollment."classId" = assessment."classId"
            AND enrollment."academicYearId" = ${activeTerm.academicYearId}::uuid
            AND enrollment."status" = 'ACTIVE'
            AND enrollment."isCurrent" = true
            AND enrollment."startsOn" <= assessment."assessmentDate"
            AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= assessment."assessmentDate")
          JOIN "Student" AS student
            ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
          LEFT JOIN "AssessmentScore" AS score
            ON score."schoolId" = assessment."schoolId"
            AND score."assessmentId" = assessment."id"
            AND score."studentId" = student."id"
          WHERE assessment."schoolId" = ${schoolId}::uuid
            AND assessment."classId" = ${selectedCourse.classId}::uuid
            AND assessment."subjectId" = ${selectedCourse.subjectId}::uuid
            AND assessment."termId" = ${activeTerm.id}::uuid
            AND student."status" = 'ACTIVE'
          ORDER BY student."fullName", student."admissionNumber", assessment."assessmentDate", assessment."createdAt"
          LIMIT 50001
        `;
        if (termScoreRows.length > 50_000) {
          termResultsMessage = "Term results are unavailable because this course exceeds the 500-student and 100-assessment calculation limit.";
        } else {
          const groupedRows = new Map<string, { fullName: string; admissionNumber: string; marks: Array<{ score: string | null; maximum: string }> }>();
          for (const row of termScoreRows) {
            const group = groupedRows.get(row.studentId);
            if (group) group.marks.push({ score: row.score, maximum: row.maximum });
            else groupedRows.set(row.studentId, {
              fullName: row.fullName,
              admissionNumber: row.admissionNumber,
              marks: [{ score: row.score, maximum: row.maximum }],
            });
          }
          if (groupedRows.size > 500) {
            termResultsMessage = "Term results are unavailable because more than 500 students are eligible in this course.";
          } else if (!groupedRows.size) {
            termResultsMessage = "No active students are enrolled in this course on any assessment date.";
          } else {
            termResults = [...groupedRows.entries()].map(([studentId, group]) => {
              const result = calculateEqualWeightTermResult(group.marks, gradeBands);
              if (!result) throw new Error("An eligible term-result row must contain at least one assessment.");
              return {
                studentId,
                fullName: group.fullName,
                admissionNumber: group.admissionNumber,
                ...result,
              };
            });
          }
        }
      }
    }

    let workspaceMessage: string | null = null;
    if (!activeTerm) workspaceMessage = "Create and activate an academic year and term before entering assessment marks.";
    else if (!courses.length) workspaceMessage = "No active class and subject assignments are available for this academic year. Complete teacher assignments in school setup first.";
    else if (tooManyStudents) workspaceMessage = "This class has more than 500 active students. Score entry is disabled until the roster is reviewed.";

    return {
      activeYear,
      activeTerm,
      gradeBands,
      gradeScaleLocked,
      isSchoolLeader,
      courses,
      selectedClassId: selectedCourse?.classId ?? "",
      selectedSubjectId: selectedCourse?.subjectId ?? "",
      assessments,
      tooManyAssessments,
      selectedAssessment,
      students,
      termResults,
      termResultsMessage,
      finalization,
      isFinalized,
      defaultAssessmentDate,
      tooManyStudents,
      workspaceMessage,
      isTeacher: roles.includes("TEACHER") && !isSchoolLeader,
    };
  });
}

export type ResultsWorkspaceData = Awaited<ReturnType<typeof getResultsWorkspace>>;
