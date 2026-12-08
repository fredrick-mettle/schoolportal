import { Prisma } from "@prisma/client";
import type { TransactionClient } from "@/lib/tenancy/context";

/**
 * The gates every door into a pupil's marks must pass.
 *
 * Marks were first written through one route (`/api/school/results`, action
 * `save-scores`). Phase 17 opens a second door — a spreadsheet of marks — and a second
 * door that checks less than the first is how a mark lands on a frozen assessment, on a
 * closed term, or on a class this person does not teach. So the checks themselves live
 * here and both doors call them: which term is active, whether this person is assigned to
 * this class and subject, whether results have been finalized, and which pupils were
 * actually in the class on the assessment date.
 *
 * Everything here takes an already-open transaction, because the locks are the point.
 * `save-scores` locks the assessment row and its academic year *before* deciding
 * anything, so a finalization running at the same moment either happened before these
 * marks or waits for them. A helper that took a Prisma client and opened its own
 * transaction would quietly drop that guarantee.
 */

export type ActiveTermRow = {
  id: string;
  academicYearId: string;
  /** `YYYY-MM-DD`, cast in SQL so a caller never has to know about time zones. */
  startsOn: string;
  endsOn: string;
};

/** The one term whose marks may be written: ACTIVE term inside an ACTIVE year. */
export async function getActiveTerm(tx: TransactionClient, schoolId: string): Promise<ActiveTermRow | null> {
  const rows = await tx.$queryRaw<ActiveTermRow[]>`
    SELECT
      term."id",
      term."academicYearId",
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
  return rows[0] ?? null;
}

export type ActiveTermDetailRow = {
  id: string;
  name: string;
  academicYearId: string;
  academicYearName: string;
  startsOn: string;
  endsOn: string;
};

/**
 * The active term with the names a screen prints next to a picker.
 *
 * The same term `getActiveTerm` finds, and the same reason it is shared: a screen that
 * offers marks entry for a term the write path would refuse is a screen that produces an
 * error message instead of a saved mark.
 */
export async function getActiveTermWithNames(tx: TransactionClient, schoolId: string): Promise<ActiveTermDetailRow | null> {
  const rows = await tx.$queryRaw<ActiveTermDetailRow[]>`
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
  return rows[0] ?? null;
}

export type TermAssessmentRow = {
  id: string;
  title: string;
  assessmentDate: string;
  maxScore: string;
  weightBasisPoints: number;
  /** How many marks are already in, so a picker can say which assessments are empty. */
  scoreCount: number;
};

/**
 * The assessments one course has in the active term, newest first.
 *
 * Capped at one more than the 100 a term-result calculation allows, so a caller can tell
 * "a hundred assessments" from "too many to finalize" without counting them all.
 */
export async function listTermAssessments({ tx, schoolId, classId, subjectId, termId }: {
  tx: TransactionClient;
  schoolId: string;
  classId: string;
  subjectId: string;
  termId: string;
}): Promise<TermAssessmentRow[]> {
  return tx.$queryRaw<TermAssessmentRow[]>`
    SELECT
      assessment."id",
      assessment."title",
      assessment."assessmentDate"::text AS "assessmentDate",
      assessment."maxScore"::text AS "maxScore",
      assessment."weightBasisPoints",
      COUNT(score."id")::int AS "scoreCount"
    FROM "Assessment" AS assessment
    LEFT JOIN "AssessmentScore" AS score
      ON score."assessmentId" = assessment."id" AND score."schoolId" = assessment."schoolId"
    WHERE assessment."schoolId" = ${schoolId}::uuid
      AND assessment."classId" = ${classId}::uuid
      AND assessment."subjectId" = ${subjectId}::uuid
      AND assessment."termId" = ${termId}::uuid
    GROUP BY assessment."id"
    ORDER BY assessment."assessmentDate" DESC, assessment."createdAt" DESC
    LIMIT 101
  `;
}

export type AssignedCourseRow = {
  classId: string;
  className: string;
  classStream: string;
  subjectId: string;
  subjectName: string;
};

/**
 * The class-and-subject pairs this person may write marks for in one academic year.
 *
 * A School Admin or Headteacher sees every active pair; a teacher sees only the ones
 * their own `TeacherProfile` is assigned to. The filter is in SQL rather than in the
 * caller so a screen cannot forget it and offer a class nobody teaches.
 */
export async function listAssignedCourses({ tx, schoolId, membershipId, academicYearId, isSchoolLeader }: {
  tx: TransactionClient;
  schoolId: string;
  membershipId: string;
  academicYearId: string;
  isSchoolLeader: boolean;
}): Promise<AssignedCourseRow[]> {
  return tx.$queryRaw<AssignedCourseRow[]>`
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
      AND assignment."academicYearId" = ${academicYearId}::uuid
      AND school_class."isActive" = true
      AND subject."isActive" = true
      AND (${isSchoolLeader}::boolean = true OR teacher."membershipId" = ${membershipId}::uuid)
    ORDER BY school_class."name", school_class."stream", subject."name"
  `;
}

/** Whether one particular class-and-subject pair is open to this person. */
export async function isAssignedCourse({ tx, schoolId, membershipId, academicYearId, classId, subjectId, isSchoolLeader }: {
  tx: TransactionClient;
  schoolId: string;
  membershipId: string;
  academicYearId: string;
  classId: string;
  subjectId: string;
  isSchoolLeader: boolean;
}): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT assignment."id"
    FROM "ClassSubjectAssignment" AS assignment
    JOIN "SchoolClass" AS school_class
      ON school_class."id" = assignment."classId" AND school_class."schoolId" = assignment."schoolId"
    JOIN "Subject" AS subject
      ON subject."id" = assignment."subjectId" AND subject."schoolId" = assignment."schoolId"
    JOIN "TeacherProfile" AS teacher
      ON teacher."id" = assignment."teacherProfileId" AND teacher."schoolId" = assignment."schoolId"
    WHERE assignment."schoolId" = ${schoolId}::uuid
      AND assignment."academicYearId" = ${academicYearId}::uuid
      AND assignment."classId" = ${classId}::uuid
      AND assignment."subjectId" = ${subjectId}::uuid
      AND school_class."isActive" = true
      AND subject."isActive" = true
      AND (${isSchoolLeader}::boolean = true OR teacher."membershipId" = ${membershipId}::uuid)
    LIMIT 1
  `;
  return rows.length > 0;
}

export type ResultFinalizationRow = {
  id: string;
  status: "FINALIZED" | "REOPENED";
  classId: string;
  subjectId: string;
  termId: string;
  academicYearId: string;
  publishedAt: string | null;
  signedOffAt: string | null;
};

const FINALIZATION_COLUMNS = `"id", "status", "classId", "subjectId", "termId", "academicYearId",
          "publishedAt"::text AS "publishedAt", "signedOffAt"::text AS "signedOffAt"`;

/**
 * The frozen-results record for one course in one term, if there is one.
 *
 * `forUpdate` locks it, which is what a write path needs: without the lock a
 * finalization and a mark save can both read "not finalized" and both proceed.
 */
export async function getFinalization(
  tx: TransactionClient,
  schoolId: string,
  classId: string,
  subjectId: string,
  termId: string,
  forUpdate = false,
): Promise<ResultFinalizationRow | null> {
  const rows = forUpdate
    ? await tx.$queryRaw<ResultFinalizationRow[]>`
        SELECT ${Prisma.raw(FINALIZATION_COLUMNS)}
        FROM "TermResultFinalization"
        WHERE "schoolId" = ${schoolId}::uuid
          AND "classId" = ${classId}::uuid
          AND "subjectId" = ${subjectId}::uuid
          AND "termId" = ${termId}::uuid
        FOR UPDATE
      `
    : await tx.$queryRaw<ResultFinalizationRow[]>`
        SELECT ${Prisma.raw(FINALIZATION_COLUMNS)}
        FROM "TermResultFinalization"
        WHERE "schoolId" = ${schoolId}::uuid
          AND "classId" = ${classId}::uuid
          AND "subjectId" = ${subjectId}::uuid
          AND "termId" = ${termId}::uuid
      `;
  return rows[0] ?? null;
}

/** The same record looked up by its own id, for comment, sign-off and publication. */
export async function getFinalizationById(
  tx: TransactionClient,
  schoolId: string,
  finalizationId: string,
  forUpdate = false,
): Promise<ResultFinalizationRow | null> {
  const rows = forUpdate
    ? await tx.$queryRaw<ResultFinalizationRow[]>`
        SELECT ${Prisma.raw(FINALIZATION_COLUMNS)}
        FROM "TermResultFinalization"
        WHERE "id" = ${finalizationId}::uuid AND "schoolId" = ${schoolId}::uuid
        FOR UPDATE
      `
    : await tx.$queryRaw<ResultFinalizationRow[]>`
        SELECT ${Prisma.raw(FINALIZATION_COLUMNS)}
        FROM "TermResultFinalization"
        WHERE "id" = ${finalizationId}::uuid AND "schoolId" = ${schoolId}::uuid
      `;
  return rows[0] ?? null;
}

export type LockedAssessmentRow = {
  id: string;
  title: string;
  classId: string;
  subjectId: string;
  termId: string;
  /** `YYYY-MM-DD`. */
  assessmentDate: string;
  /** Decimal as text, so a maximum is never compared as a floating-point number. */
  maxScore: string;
  academicYearId: string;
  termStatus: string;
};

/**
 * One assessment, locked, with the term and year it belongs to.
 *
 * `FOR UPDATE OF assessment` locks the assessment row only — the joined term is read,
 * not locked, which is what the single-entry route has always done.
 */
export async function lockAssessmentForScoring(
  tx: TransactionClient,
  schoolId: string,
  assessmentId: string,
): Promise<LockedAssessmentRow | null> {
  const rows = await tx.$queryRaw<LockedAssessmentRow[]>`
    SELECT
      assessment."id",
      assessment."title",
      assessment."classId",
      assessment."subjectId",
      assessment."termId",
      assessment."assessmentDate"::text AS "assessmentDate",
      assessment."maxScore"::text AS "maxScore",
      term."academicYearId",
      term."status" AS "termStatus"
    FROM "Assessment" AS assessment
    JOIN "Term" AS term
      ON term."id" = assessment."termId" AND term."schoolId" = assessment."schoolId"
    WHERE assessment."id" = ${assessmentId}::uuid
      AND assessment."schoolId" = ${schoolId}::uuid
    FOR UPDATE OF assessment
  `;
  return rows[0] ?? null;
}

/** Locks the academic year behind an assessment so its status cannot change mid-write. */
export async function lockAcademicYearStatus(
  tx: TransactionClient,
  schoolId: string,
  academicYearId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT "status"
    FROM "AcademicYear"
    WHERE "id" = ${academicYearId}::uuid
      AND "schoolId" = ${schoolId}::uuid
    FOR UPDATE
  `;
  return rows[0]?.status ?? null;
}

export type AssessmentRosterRow = {
  studentId: string;
  fullName: string;
  admissionNumber: string;
};

/**
 * Who may receive a mark for this assessment.
 *
 * Not "who is in the class now" but "who was in the class on the day it was sat": an
 * ACTIVE, current enrolment whose window covers the assessment date, for a pupil who is
 * still ACTIVE. A pupil who left the class the week before the test has no mark to
 * receive, and a pupil who joined the week after has none either.
 *
 * The limit is one more than the batch ceiling so a caller can tell "exactly at the
 * limit" from "over it" without counting the whole class.
 */
export async function getAssessmentRoster({ tx, schoolId, classId, academicYearId, assessmentDate, limit = 501 }: {
  tx: TransactionClient;
  schoolId: string;
  classId: string;
  academicYearId: string;
  assessmentDate: string;
  limit?: number;
}): Promise<AssessmentRosterRow[]> {
  return tx.$queryRaw<AssessmentRosterRow[]>`
    SELECT
      student."id" AS "studentId",
      student."fullName",
      student."admissionNumber"
    FROM "StudentEnrollment" AS enrollment
    JOIN "Student" AS student
      ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
    WHERE enrollment."schoolId" = ${schoolId}::uuid
      AND enrollment."classId" = ${classId}::uuid
      AND enrollment."academicYearId" = ${academicYearId}::uuid
      AND enrollment."status" = 'ACTIVE'
      AND enrollment."isCurrent" = true
      AND enrollment."startsOn" <= ${assessmentDate}::date
      AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= ${assessmentDate}::date)
      AND student."status" = 'ACTIVE'
    LIMIT ${limit}
  `;
}

/** The marks already recorded for one assessment, as decimal text keyed by pupil. */
export async function getRecordedScores(
  tx: TransactionClient,
  schoolId: string,
  assessmentId: string,
): Promise<Map<string, string>> {
  const rows = await tx.$queryRaw<Array<{ studentId: string; score: string }>>`
    SELECT "studentId", "score"::text AS "score"
    FROM "AssessmentScore"
    WHERE "schoolId" = ${schoolId}::uuid
      AND "assessmentId" = ${assessmentId}::uuid
  `;
  return new Map(rows.map((row) => [row.studentId, row.score]));
}
