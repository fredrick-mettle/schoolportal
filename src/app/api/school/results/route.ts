import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { assessmentMarkToDecimal, ASSESSMENT_MARK_PATTERN, parseAssessmentMark } from "@/lib/assessment-marks";
import { ASSESSMENT_WEIGHT_PATTERN, calculateWeightedTermResult, formatAssessmentWeight, MINIMUM_GRADE_PERCENT_PATTERN, parseAssessmentWeight, parseMinimumGradePercent } from "@/lib/grading";
import { withTenantContext, type TransactionClient } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const uuid = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, "Choose a valid assessment date.");
const assessmentMark = z.string().trim().regex(ASSESSMENT_MARK_PATTERN, "Enter a mark from 0 to 1,000 with up to two decimal places.").refine((value) => {
  try { return parseAssessmentMark(value) >= 0n; } catch { return false; }
}, "Enter a valid assessment mark.");
const positiveMaximum = assessmentMark.refine((value) => {
  try { return parseAssessmentMark(value) > 0n; } catch { return false; }
}, "Maximum score must be greater than zero.");

const assessmentWeight = z.string().trim().regex(ASSESSMENT_WEIGHT_PATTERN, "Enter an assessment weight from 0.01 to 10.00.").refine((value) => {
  try { parseAssessmentWeight(value); return true; } catch { return false; }
}, "Enter an assessment weight from 0.01 to 10.00.");
const createAssessmentSchema = z.object({
  action: z.literal("create-assessment"),
  classId: uuid,
  subjectId: uuid,
  title: z.string().trim().min(2).max(80),
  assessmentDate: dateOnly,
  maxScore: positiveMaximum,
  weight: assessmentWeight.optional().default("1"),
});
const saveScoresSchema = z.object({
  action: z.literal("save-scores"),
  assessmentId: uuid,
  scores: z.array(z.object({ studentId: uuid, score: assessmentMark })).min(1, "Enter at least one score before saving.").max(500, "Save scores for at most 500 students at a time.").superRefine((scores, issues) => {
    const seen = new Set<string>();
    scores.forEach((score, index) => {
      if (seen.has(score.studentId)) issues.addIssue({ code: "custom", path: [index, "studentId"], message: "A student can only appear once in a score save." });
      seen.add(score.studentId);
    });
  }),
});
const gradeBandSchema = z.object({
  label: z.string().trim().min(1, "Enter a grade label.").max(20, "Grade labels are limited to 20 characters."),
  minimumPercent: z.string().trim().regex(MINIMUM_GRADE_PERCENT_PATTERN, "Enter a minimum percentage from 0 to 100, with up to two decimal places.").refine((value) => {
    try { parseMinimumGradePercent(value); return true; } catch { return false; }
  }, "Minimum percentage must be from 0 to 100."),
});
const saveGradeScaleSchema = z.object({
  action: z.literal("save-grade-scale"),
  bands: z.array(gradeBandSchema).min(1, "Add at least one grade band.").max(20, "A grade scale can contain at most 20 bands.").superRefine((bands, issues) => {
    const labels = new Set<string>();
    const thresholds = new Set<number>();
    let includesZero = false;
    bands.forEach((band, index) => {
      const normalizedLabel = band.label.trim().toLocaleLowerCase("en-US");
      if (labels.has(normalizedLabel)) {
        issues.addIssue({ code: "custom", path: [index, "label"], message: "Grade labels must be unique." });
      }
      labels.add(normalizedLabel);
      try {
        const minimumBasisPoints = parseMinimumGradePercent(band.minimumPercent);
        if (thresholds.has(minimumBasisPoints)) {
          issues.addIssue({ code: "custom", path: [index, "minimumPercent"], message: "Each grade band must have a different minimum percentage." });
        }
        thresholds.add(minimumBasisPoints);
        if (minimumBasisPoints === 0) includesZero = true;
      } catch {
        // The field-level validation above reports malformed thresholds.
      }
    });
    if (!includesZero) issues.addIssue({ code: "custom", path: ["bands"], message: "Add a 0% minimum band so every score has a grade." });
  }),
});
const finalizeResultsSchema = z.object({
  action: z.literal("finalize-results"),
  classId: uuid,
  subjectId: uuid,
});
const reopenResultsSchema = z.object({
  action: z.literal("reopen-results"),
  classId: uuid,
  subjectId: uuid,
});
const commentText = z.string().trim().max(2000).optional();
const saveResultCommentsSchema = z.object({
  action: z.literal("save-result-comments"),
  finalizationId: uuid,
  studentId: uuid,
  teacherComment: commentText,
  moderationComment: commentText,
  headteacherComment: commentText,
}).superRefine((payload, issues) => {
  if (!payload.teacherComment && !payload.moderationComment && !payload.headteacherComment) {
    issues.addIssue({ code: "custom", path: [], message: "Enter at least one comment to save." });
  }
});
const signOffResultsSchema = z.object({
  action: z.literal("sign-off-results"),
  finalizationId: uuid,
  note: z.string().trim().max(2000).optional().default(""),
});
const publishResultsSchema = z.object({ action: z.literal("publish-results"), finalizationId: uuid });
const unpublishResultsSchema = z.object({ action: z.literal("unpublish-results"), finalizationId: uuid });
const updateAssessmentWeightSchema = z.object({
  action: z.literal("update-assessment-weight"),
  assessmentId: uuid,
  weight: assessmentWeight,
});
const payloadSchema = z.discriminatedUnion("action", [createAssessmentSchema, saveScoresSchema, saveGradeScaleSchema, finalizeResultsSchema, reopenResultsSchema, saveResultCommentsSchema, signOffResultsSchema, publishResultsSchema, unpublishResultsSchema, updateAssessmentWeightSchema]);

class ResultsActionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type ActiveTermRow = { id: string; academicYearId: string; startsOn: string; endsOn: string };
type LockedAssessmentRow = {
  id: string;
  classId: string;
  subjectId: string;
  termId: string;
  assessmentDate: string;
  maxScore: string;
  academicYearId: string;
  termStatus: string;
};
type FinalizationRow = {
  id: string;
  status: "FINALIZED" | "REOPENED";
  classId: string;
  subjectId: string;
  termId: string;
  academicYearId: string;
  publishedAt: string | null;
  signedOffAt: string | null;
};
type GradeBandRow = { label: string; minimumBasisPoints: number };
type TermScoreRow = {
  studentId: string;
  fullName: string;
  admissionNumber: string;
  maximum: string;
  weightBasisPoints: number;
  score: string | null;
};

function isUniqueConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const details = error as { code?: unknown; meta?: { code?: unknown } };
  return details.code === "P2002" || details.code === "23505" || (details.code === "P2010" && details.meta?.code === "23505");
}

async function getActiveTerm(tx: TransactionClient, schoolId: string) {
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

async function isAssignedCourse({ tx, schoolId, membershipId, academicYearId, classId, subjectId, isSchoolLeader }: {
  tx: TransactionClient;
  schoolId: string;
  membershipId: string;
  academicYearId: string;
  classId: string;
  subjectId: string;
  isSchoolLeader: boolean;
}) {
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

async function getFinalization(tx: TransactionClient, schoolId: string, classId: string, subjectId: string, termId: string, forUpdate = false) {
  const rows = forUpdate
    ? await tx.$queryRaw<FinalizationRow[]>`
        SELECT "id", "status", "classId", "subjectId", "termId", "academicYearId",
          "publishedAt"::text AS "publishedAt", "signedOffAt"::text AS "signedOffAt"
        FROM "TermResultFinalization"
        WHERE "schoolId" = ${schoolId}::uuid
          AND "classId" = ${classId}::uuid
          AND "subjectId" = ${subjectId}::uuid
          AND "termId" = ${termId}::uuid
        FOR UPDATE
      `
    : await tx.$queryRaw<FinalizationRow[]>`
        SELECT "id", "status", "classId", "subjectId", "termId", "academicYearId",
          "publishedAt"::text AS "publishedAt", "signedOffAt"::text AS "signedOffAt"
        FROM "TermResultFinalization"
        WHERE "schoolId" = ${schoolId}::uuid
          AND "classId" = ${classId}::uuid
          AND "subjectId" = ${subjectId}::uuid
          AND "termId" = ${termId}::uuid
      `;
  return rows[0] ?? null;
}

async function getFinalizationById(tx: TransactionClient, schoolId: string, finalizationId: string, forUpdate = false) {
  const rows = forUpdate
    ? await tx.$queryRaw<FinalizationRow[]>`
        SELECT "id", "status", "classId", "subjectId", "termId", "academicYearId",
          "publishedAt"::text AS "publishedAt", "signedOffAt"::text AS "signedOffAt"
        FROM "TermResultFinalization"
        WHERE "id" = ${finalizationId}::uuid AND "schoolId" = ${schoolId}::uuid
        FOR UPDATE
      `
    : await tx.$queryRaw<FinalizationRow[]>`
        SELECT "id", "status", "classId", "subjectId", "termId", "academicYearId",
          "publishedAt"::text AS "publishedAt", "signedOffAt"::text AS "signedOffAt"
        FROM "TermResultFinalization"
        WHERE "id" = ${finalizationId}::uuid AND "schoolId" = ${schoolId}::uuid
      `;
  return rows[0] ?? null;
}

async function writeAudit(tx: TransactionClient, schoolId: string, actorUserId: string, action: string, entityType: string, entityId: string, details: Record<string, string | number | boolean>) {
  await tx.schoolAuditLog.create({
    data: { schoolId, actorUserId, action, entityType, entityId, details },
  });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "TEACHER")) {
    return NextResponse.json({ error: "Assessment marks can only be managed by school leadership or assigned teachers." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 65_536) return NextResponse.json({ error: "Assessment request is too large." }, { status: 413 });
  let bodyText: string;
  try { bodyText = await request.text(); } catch { return NextResponse.json({ error: "Send a valid assessment form." }, { status: 400 }); }
  if (Buffer.byteLength(bodyText, "utf8") > 65_536) return NextResponse.json({ error: "Assessment request is too large." }, { status: 413 });
  let rawBody: unknown;
  try { rawBody = JSON.parse(bodyText); } catch { return NextResponse.json({ error: "Send a valid assessment form." }, { status: 400 }); }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the assessment fields." }, { status: 400 });
  const payload = parsed.data;
  const isSchoolLeader = context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new ResultsActionError(403, "This school workspace is suspended.");

      if (payload.action === "finalize-results" || payload.action === "reopen-results") {
        const activeTerm = await getActiveTerm(tx, context.schoolId);
        if (!activeTerm) throw new ResultsActionError(400, "Create and activate an academic year and term before finalizing results.");
        const assigned = await isAssignedCourse({
          tx,
          schoolId: context.schoolId,
          membershipId: context.membershipId,
          academicYearId: activeTerm.academicYearId,
          classId: payload.classId,
          subjectId: payload.subjectId,
          isSchoolLeader,
        });
        if (!assigned) throw new ResultsActionError(403, "Choose an active class and subject assigned for the current academic year.");

        if (payload.action === "reopen-results") {
          if (!isSchoolLeader) throw new ResultsActionError(403, "Only a School Admin or Headteacher can reopen finalized results.");
          const existing = await getFinalization(tx, context.schoolId, payload.classId, payload.subjectId, activeTerm.id, true);
          if (!existing) throw new ResultsActionError(404, "No finalized results exist for this class, subject, and term.");
          if (existing.status !== "FINALIZED") throw new ResultsActionError(409, "These results are already reopened.");
          await tx.$executeRaw`
            UPDATE "TermResultFinalization"
            SET "status" = 'REOPENED', "reopenedByMembershipId" = ${context.membershipId}::uuid, "reopenedAt" = NOW(),
              "publishedAt" = NULL, "publishedByMembershipId" = NULL,
              "signedOffAt" = NULL, "signedOffByMembershipId" = NULL, "signOffNote" = NULL,
              "updatedAt" = NOW()
            WHERE "id" = ${existing.id}::uuid AND "schoolId" = ${context.schoolId}::uuid
          `;
          await writeAudit(tx, context.schoolId, context.userId, "TERM_RESULTS_REOPENED", "TermResultFinalization", existing.id, {
            source: "term_result_finalization",
            classId: payload.classId,
            subjectId: payload.subjectId,
            termId: activeTerm.id,
          });
          return { message: "Finalized results reopened. Marks can be corrected while the term and academic year remain active." };
        }

        const existing = await getFinalization(tx, context.schoolId, payload.classId, payload.subjectId, activeTerm.id, true);
        if (existing?.status === "FINALIZED") throw new ResultsActionError(409, "These results are already finalized.");

        const assessmentCounts = await tx.$queryRaw<Array<{ assessmentCount: number }>>`
          SELECT COUNT(*)::int AS "assessmentCount"
          FROM "Assessment"
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "classId" = ${payload.classId}::uuid
            AND "subjectId" = ${payload.subjectId}::uuid
            AND "termId" = ${activeTerm.id}::uuid
        `;
        const assessmentCount = assessmentCounts[0]?.assessmentCount ?? 0;
        if (assessmentCount === 0) throw new ResultsActionError(400, "No assessments have been created for this class and subject in the active term.");
        if (assessmentCount > 100) throw new ResultsActionError(400, "Term results cannot be finalized because this course has more than 100 assessments in the active term.");

        const gradeBands = await tx.$queryRaw<GradeBandRow[]>`
          SELECT "label", "minimumBasisPoints"
          FROM "GradeBand"
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "academicYearId" = ${activeTerm.academicYearId}::uuid
          ORDER BY "minimumBasisPoints" DESC
        `;
        const termScoreRows = await tx.$queryRaw<TermScoreRow[]>`
          SELECT
            student."id" AS "studentId",
            student."fullName",
            student."admissionNumber",
            assessment."maxScore"::text AS "maximum",
            assessment."weightBasisPoints",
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
          WHERE assessment."schoolId" = ${context.schoolId}::uuid
            AND assessment."classId" = ${payload.classId}::uuid
            AND assessment."subjectId" = ${payload.subjectId}::uuid
            AND assessment."termId" = ${activeTerm.id}::uuid
            AND student."status" = 'ACTIVE'
          ORDER BY student."fullName", student."admissionNumber", assessment."assessmentDate", assessment."createdAt"
          LIMIT 50001
        `;
        if (termScoreRows.length > 50_000) throw new ResultsActionError(400, "Term results cannot be finalized because this course exceeds the 500-student and 100-assessment calculation limit.");
        const groupedRows = new Map<string, { fullName: string; admissionNumber: string; marks: Array<{ score: string | null; maximum: string; weightBasisPoints: number }> }>();
        for (const row of termScoreRows) {
          const group = groupedRows.get(row.studentId);
          if (group) group.marks.push({ score: row.score, maximum: row.maximum, weightBasisPoints: row.weightBasisPoints });
          else groupedRows.set(row.studentId, { fullName: row.fullName, admissionNumber: row.admissionNumber, marks: [{ score: row.score, maximum: row.maximum, weightBasisPoints: row.weightBasisPoints }] });
        }
        if (groupedRows.size > 500) throw new ResultsActionError(400, "Term results cannot be finalized because more than 500 students are eligible in this course.");
        if (!groupedRows.size) throw new ResultsActionError(400, "No active students are enrolled in this course on any assessment date.");

        const entries = [...groupedRows.entries()].map(([studentId, group]) => {
          const result = calculateWeightedTermResult(group.marks, gradeBands);
          if (!result) throw new ResultsActionError(400, "An eligible term-result row must contain at least one assessment.");
          return { studentId, fullName: group.fullName, admissionNumber: group.admissionNumber, ...result };
        });
        const completeCount = entries.filter((entry) => entry.status === "COMPLETE").length;
        const incompleteCount = entries.length - completeCount;
        const finalizationId = existing?.id ?? randomUUID();

        if (existing) {
          await tx.$executeRaw`
            DELETE FROM "TermResultFinalizationEntry"
            WHERE "schoolId" = ${context.schoolId}::uuid AND "finalizationId" = ${finalizationId}::uuid
          `;
          await tx.$executeRaw`
            UPDATE "TermResultFinalization"
            SET "status" = 'FINALIZED', "assessmentCount" = ${assessmentCount}, "studentCount" = ${entries.length},
              "completeCount" = ${completeCount}, "incompleteCount" = ${incompleteCount},
              "finalizedByMembershipId" = ${context.membershipId}::uuid, "finalizedAt" = NOW(),
              "reopenedByMembershipId" = NULL, "reopenedAt" = NULL,
              "publishedAt" = NULL, "publishedByMembershipId" = NULL,
              "signedOffAt" = NULL, "signedOffByMembershipId" = NULL, "signOffNote" = NULL,
              "updatedAt" = NOW()
            WHERE "id" = ${finalizationId}::uuid AND "schoolId" = ${context.schoolId}::uuid
          `;
        } else {
          await tx.$executeRaw`
            INSERT INTO "TermResultFinalization" (
              "id", "schoolId", "classId", "subjectId", "termId", "academicYearId", "status",
              "assessmentCount", "studentCount", "completeCount", "incompleteCount",
              "finalizedByMembershipId", "finalizedAt", "createdAt", "updatedAt"
            ) VALUES (
              ${finalizationId}::uuid, ${context.schoolId}::uuid, ${payload.classId}::uuid, ${payload.subjectId}::uuid,
              ${activeTerm.id}::uuid, ${activeTerm.academicYearId}::uuid, 'FINALIZED',
              ${assessmentCount}, ${entries.length}, ${completeCount}, ${incompleteCount},
              ${context.membershipId}::uuid, NOW(), NOW(), NOW()
            )
          `;
        }
        const entryRows = entries.map((entry) => Prisma.sql`(
          ${randomUUID()}::uuid,
          ${context.schoolId}::uuid,
          ${finalizationId}::uuid,
          ${entry.studentId}::uuid,
          ${entry.fullName},
          ${entry.admissionNumber},
          ${entry.assessmentCount},
          ${entry.completedCount},
          ${entry.missingCount},
          ${entry.averageBasisPoints},
          ${entry.gradeLabel},
          ${entry.status}
        )`);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "TermResultFinalizationEntry" (
            "id", "schoolId", "finalizationId", "studentId", "fullName", "admissionNumber",
            "assessmentCount", "completedCount", "missingCount", "averageBasisPoints", "gradeLabel", "status", "createdAt"
          ) VALUES ${Prisma.join(entryRows)}
        `);
        await writeAudit(tx, context.schoolId, context.userId, "TERM_RESULTS_FINALIZED", "TermResultFinalization", finalizationId, {
          source: "term_result_finalization",
          classId: payload.classId,
          subjectId: payload.subjectId,
          termId: activeTerm.id,
          studentCount: entries.length,
          completeCount,
          incompleteCount,
        });
        return { message: `Term results finalized for ${entries.length} students. Marks are now locked until a school leader reopens them.` };
      }

      if (payload.action === "save-result-comments") {
        const finalization = await getFinalizationById(tx, context.schoolId, payload.finalizationId, true);
        if (!finalization) throw new ResultsActionError(404, "Finalized results not found in this school.");
        if (finalization.status !== "FINALIZED") throw new ResultsActionError(409, "Results must be finalized before comments can be added.");
        if (payload.moderationComment || payload.headteacherComment) {
          if (!isSchoolLeader) throw new ResultsActionError(403, "Only a School Admin or Headteacher can add moderation or headteacher comments.");
        } else if (!isSchoolLeader) {
          const assigned = await isAssignedCourse({
            tx,
            schoolId: context.schoolId,
            membershipId: context.membershipId,
            academicYearId: finalization.academicYearId,
            classId: finalization.classId,
            subjectId: finalization.subjectId,
            isSchoolLeader,
          });
          if (!assigned) throw new ResultsActionError(403, "Only the assigned teacher or school leadership can comment on these results.");
        }
        const updated = await tx.$executeRaw`
          UPDATE "TermResultFinalizationEntry"
          SET
            "teacherComment" = COALESCE(${payload.teacherComment ?? null}, "teacherComment"),
            "moderationComment" = COALESCE(${payload.moderationComment ?? null}, "moderationComment"),
            "headteacherComment" = COALESCE(${payload.headteacherComment ?? null}, "headteacherComment")
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "finalizationId" = ${finalization.id}::uuid
            AND "studentId" = ${payload.studentId}::uuid
        `;
        if (!updated) throw new ResultsActionError(404, "This student has no finalized result in this school.");
        await writeAudit(tx, context.schoolId, context.userId, "TERM_RESULT_COMMENTS_SAVED", "TermResultFinalizationEntry", finalization.id, {
          source: "term_result_comments",
          studentId: payload.studentId,
          teacherComment: Boolean(payload.teacherComment),
          moderationComment: Boolean(payload.moderationComment),
          headteacherComment: Boolean(payload.headteacherComment),
        });
        return { message: "Result comment saved." };
      }

      if (payload.action === "sign-off-results" || payload.action === "publish-results" || payload.action === "unpublish-results") {
        const finalization = await getFinalizationById(tx, context.schoolId, payload.finalizationId, true);
        if (!finalization) throw new ResultsActionError(404, "Finalized results not found in this school.");
        if (finalization.status !== "FINALIZED") throw new ResultsActionError(409, "Only finalized results can be signed off or published.");
        if (payload.action === "sign-off-results") {
          if (!isSchoolLeader) throw new ResultsActionError(403, "Only a School Admin or Headteacher can sign off results.");
          if (finalization.signedOffAt) throw new ResultsActionError(409, "These results are already signed off.");
          const missingComments = await tx.$queryRaw<Array<{ studentCount: number }>>`
            SELECT COUNT(*)::int AS "studentCount"
            FROM "TermResultFinalizationEntry"
            WHERE "schoolId" = ${context.schoolId}::uuid
              AND "finalizationId" = ${finalization.id}::uuid
              AND "teacherComment" IS NULL
          `;
          const commentGaps = missingComments[0]?.studentCount ?? 0;
          if (commentGaps > 0) throw new ResultsActionError(409, `Add a teacher comment for every student before signing off. ${commentGaps} student${commentGaps === 1 ? "" : "s"} still have none.`);
          await tx.$executeRaw`
            UPDATE "TermResultFinalization"
            SET "signedOffAt" = NOW(), "signedOffByMembershipId" = ${context.membershipId}::uuid,
              "signOffNote" = ${payload.note || null}::text, "updatedAt" = NOW()
            WHERE "id" = ${finalization.id}::uuid AND "schoolId" = ${context.schoolId}::uuid
          `;
          await writeAudit(tx, context.schoolId, context.userId, "TERM_RESULTS_SIGNED_OFF", "TermResultFinalization", finalization.id, {
            source: "term_result_sign_off",
            noteProvided: Boolean(payload.note),
          });
          return { message: "Term results signed off. They can now be published to parents." };
        }
        if (!isSchoolLeader) throw new ResultsActionError(403, "Only a School Admin or Headteacher can publish results.");
        if (payload.action === "publish-results") {
          if (!finalization.signedOffAt) throw new ResultsActionError(409, "Sign off these results before publishing them to parents.");
          if (finalization.publishedAt) throw new ResultsActionError(409, "These results are already published.");
          await tx.$executeRaw`
            UPDATE "TermResultFinalization"
            SET "publishedAt" = NOW(), "publishedByMembershipId" = ${context.membershipId}::uuid, "updatedAt" = NOW()
            WHERE "id" = ${finalization.id}::uuid AND "schoolId" = ${context.schoolId}::uuid
          `;
          await writeAudit(tx, context.schoolId, context.userId, "TERM_RESULTS_PUBLISHED", "TermResultFinalization", finalization.id, {
            source: "term_result_publication",
          });
          return { message: "Term results published. Parents can view them in the portal once it is available." };
        }
        if (!finalization.publishedAt) throw new ResultsActionError(409, "These results are not published.");
        await tx.$executeRaw`
          UPDATE "TermResultFinalization"
          SET "publishedAt" = NULL, "publishedByMembershipId" = NULL, "updatedAt" = NOW()
          WHERE "id" = ${finalization.id}::uuid AND "schoolId" = ${context.schoolId}::uuid
        `;
        await writeAudit(tx, context.schoolId, context.userId, "TERM_RESULTS_UNPUBLISHED", "TermResultFinalization", finalization.id, {
          source: "term_result_publication",
        });
        return { message: "Term results unpublished. Parents can no longer view them." };
      }

      if (payload.action === "update-assessment-weight") {
        const activeTerm = await getActiveTerm(tx, context.schoolId);
        if (!activeTerm) throw new ResultsActionError(400, "Activate an academic year and term before changing assessment weights.");
        const lockedAssessments = await tx.$queryRaw<Array<{ id: string; classId: string; subjectId: string; termId: string; weightBasisPoints: number }>>`
          SELECT "id", "classId", "subjectId", "termId", "weightBasisPoints"
          FROM "Assessment"
          WHERE "id" = ${payload.assessmentId}::uuid AND "schoolId" = ${context.schoolId}::uuid
          FOR UPDATE
        `;
        const assessment = lockedAssessments[0];
        if (!assessment) throw new ResultsActionError(404, "Assessment not found in this school.");
        if (assessment.termId !== activeTerm.id) throw new ResultsActionError(409, "Only assessments in the active term can be re-weighted.");
        const assigned = await isAssignedCourse({
          tx,
          schoolId: context.schoolId,
          membershipId: context.membershipId,
          academicYearId: activeTerm.academicYearId,
          classId: assessment.classId,
          subjectId: assessment.subjectId,
          isSchoolLeader,
        });
        if (!assigned) throw new ResultsActionError(403, "You are not assigned to this class and subject assessment.");
        const finalization = await getFinalization(tx, context.schoolId, assessment.classId, assessment.subjectId, assessment.termId, true);
        if (finalization?.status === "FINALIZED") throw new ResultsActionError(409, "Term results are finalized for this class and subject. A school leader must reopen them before weights can change.");
        const weightBasisPoints = parseAssessmentWeight(payload.weight);
        if (weightBasisPoints === assessment.weightBasisPoints) {
          return { message: `This assessment already counts at weight ${formatAssessmentWeight(weightBasisPoints)}. No change was saved.` };
        }
        await tx.$executeRaw`
          UPDATE "Assessment"
          SET "weightBasisPoints" = ${weightBasisPoints}, "updatedAt" = NOW()
          WHERE "id" = ${assessment.id}::uuid AND "schoolId" = ${context.schoolId}::uuid
        `;
        await writeAudit(tx, context.schoolId, context.userId, "ASSESSMENT_WEIGHT_UPDATED", "Assessment", assessment.id, {
          source: "assessment_score_entry",
          classId: assessment.classId,
          subjectId: assessment.subjectId,
          termId: assessment.termId,
          previousWeightBasisPoints: assessment.weightBasisPoints,
          weightBasisPoints,
        });
        return { message: `Assessment weight set to ${formatAssessmentWeight(weightBasisPoints)}. The term preview recalculated with the new weight.` };
      }

      if (payload.action === "save-grade-scale") {
        if (!isSchoolLeader) throw new ResultsActionError(403, "Only a School Admin or Headteacher can manage the grade scale.");
        const activeYears = await tx.$queryRaw<Array<{ id: string; name: string }>>`
          SELECT "id", "name"
          FROM "AcademicYear"
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "status" = 'ACTIVE'
          ORDER BY "startsOn" DESC
          LIMIT 1
          FOR UPDATE
        `;
        const activeYear = activeYears[0];
        if (!activeYear) throw new ResultsActionError(400, "Create and activate an academic year before configuring grade bands.");

        const currentBands = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "GradeBand"
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "academicYearId" = ${activeYear.id}::uuid
          LIMIT 1
        `;
        const savedMarks = await tx.$queryRaw<Array<{ hasScores: boolean }>>`
          SELECT EXISTS (
            SELECT 1
            FROM "AssessmentScore" AS score
            JOIN "Assessment" AS assessment
              ON assessment."id" = score."assessmentId" AND assessment."schoolId" = score."schoolId"
            JOIN "Term" AS term
              ON term."id" = assessment."termId" AND term."schoolId" = assessment."schoolId"
            WHERE score."schoolId" = ${context.schoolId}::uuid
              AND term."academicYearId" = ${activeYear.id}::uuid
          ) AS "hasScores"
        `;
        if (currentBands.length && savedMarks[0]?.hasScores) {
          throw new ResultsActionError(409, "The grade scale is locked because marks have been saved in this academic year.");
        }

        const normalizedBands = payload.bands.map((band) => ({
          label: band.label.trim(),
          minimumBasisPoints: parseMinimumGradePercent(band.minimumPercent),
        }));
        await tx.$executeRaw`
          DELETE FROM "GradeBand"
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "academicYearId" = ${activeYear.id}::uuid
        `;
        const bandRows = normalizedBands.map((band) => Prisma.sql`(
          ${randomUUID()}::uuid,
          ${context.schoolId}::uuid,
          ${activeYear.id}::uuid,
          ${band.label},
          ${band.minimumBasisPoints},
          NOW(),
          NOW()
        )`);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "GradeBand" (
            "id", "schoolId", "academicYearId", "label", "minimumBasisPoints", "createdAt", "updatedAt"
          ) VALUES ${Prisma.join(bandRows)}
        `);
        await writeAudit(tx, context.schoolId, context.userId, "GRADE_SCALE_UPDATED", "AcademicYear", activeYear.id, {
          source: "assessment_grade_scale",
          bandCount: normalizedBands.length,
        });
        return { message: `Grade scale saved for ${activeYear.name}. It is applied to individual assessment marks and complete term-result previews.` };
      }

      if (payload.action === "create-assessment") {
        const activeTerm = await getActiveTerm(tx, context.schoolId);
        if (!activeTerm) throw new ResultsActionError(400, "Create and activate an academic year and term before entering assessment marks.");
        if (payload.assessmentDate < activeTerm.startsOn || payload.assessmentDate > activeTerm.endsOn) {
          throw new ResultsActionError(400, "Assessment date must fall within the active term.");
        }
        const assigned = await isAssignedCourse({
          tx,
          schoolId: context.schoolId,
          membershipId: context.membershipId,
          academicYearId: activeTerm.academicYearId,
          classId: payload.classId,
          subjectId: payload.subjectId,
          isSchoolLeader,
        });
        if (!assigned) throw new ResultsActionError(403, "Choose an active class and subject assigned for the current academic year.");
        const finalization = await getFinalization(tx, context.schoolId, payload.classId, payload.subjectId, activeTerm.id, true);
        if (finalization?.status === "FINALIZED") throw new ResultsActionError(409, "Term results are finalized for this class and subject. A school leader must reopen them before assessments can change.");
        const rosterCounts = await tx.$queryRaw<Array<{ studentCount: number }>>`
          SELECT COUNT(*)::int AS "studentCount"
          FROM "StudentEnrollment" AS enrollment
          JOIN "Student" AS student
            ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
          WHERE enrollment."schoolId" = ${context.schoolId}::uuid
            AND enrollment."classId" = ${payload.classId}::uuid
            AND enrollment."academicYearId" = ${activeTerm.academicYearId}::uuid
            AND enrollment."status" = 'ACTIVE'
            AND enrollment."isCurrent" = true
            AND enrollment."startsOn" <= ${payload.assessmentDate}::date
            AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= ${payload.assessmentDate}::date)
            AND student."status" = 'ACTIVE'
        `;
        const rosterCount = rosterCounts[0]?.studentCount ?? 0;
        if (rosterCount === 0) throw new ResultsActionError(400, "No active students are enrolled in this class on the assessment date.");
        if (rosterCount > 500) throw new ResultsActionError(400, "This class exceeds the 500-student score batch limit. No assessment was created.");

        const existingTitle = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Assessment"
          WHERE "schoolId" = ${context.schoolId}::uuid
            AND "classId" = ${payload.classId}::uuid
            AND "subjectId" = ${payload.subjectId}::uuid
            AND "termId" = ${activeTerm.id}::uuid
            AND lower("title") = lower(${payload.title})
          LIMIT 1
        `;
        if (existingTitle.length) throw new ResultsActionError(409, "An assessment with this title already exists for this class, subject, and term.");

        const id = randomUUID();
        const maxScore = assessmentMarkToDecimal(parseAssessmentMark(payload.maxScore));
        const weightBasisPoints = parseAssessmentWeight(payload.weight);
        await tx.$executeRaw`
          INSERT INTO "Assessment" (
            "id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "weightBasisPoints", "createdByMembershipId", "createdAt", "updatedAt"
          ) VALUES (
            ${id}::uuid, ${context.schoolId}::uuid, ${payload.classId}::uuid, ${payload.subjectId}::uuid, ${activeTerm.id}::uuid,
            ${payload.title}, ${payload.assessmentDate}::date, ${maxScore}::numeric, ${weightBasisPoints}, ${context.membershipId}::uuid, NOW(), NOW()
          )
        `;
        await writeAudit(tx, context.schoolId, context.userId, "ASSESSMENT_CREATED", "Assessment", id, {
          source: "assessment_score_entry",
          classId: payload.classId,
          subjectId: payload.subjectId,
          termId: activeTerm.id,
          maxScore,
          weightBasisPoints,
        });
        return { message: "Assessment created. Enter student marks when ready.", assessmentId: id };
      }

      const lockedAssessments = await tx.$queryRaw<LockedAssessmentRow[]>`
        SELECT
          assessment."id",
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
        WHERE assessment."id" = ${payload.assessmentId}::uuid
          AND assessment."schoolId" = ${context.schoolId}::uuid
        FOR UPDATE OF assessment
      `;
      const assessment = lockedAssessments[0];
      if (!assessment) throw new ResultsActionError(404, "Assessment not found in this school.");
      const lockedYears = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status"
        FROM "AcademicYear"
        WHERE "id" = ${assessment.academicYearId}::uuid
          AND "schoolId" = ${context.schoolId}::uuid
        FOR UPDATE
      `;
      if (assessment.termStatus !== "ACTIVE" || lockedYears[0]?.status !== "ACTIVE") {
        throw new ResultsActionError(409, "Scores can only be entered or corrected while the assessment term and academic year are active.");
      }
      const assigned = await isAssignedCourse({
        tx,
        schoolId: context.schoolId,
        membershipId: context.membershipId,
        academicYearId: assessment.academicYearId,
        classId: assessment.classId,
        subjectId: assessment.subjectId,
        isSchoolLeader,
      });
      if (!assigned) throw new ResultsActionError(403, "You no longer have access to this class and subject assessment.");
      const finalization = await getFinalization(tx, context.schoolId, assessment.classId, assessment.subjectId, assessment.termId, true);
      if (finalization?.status === "FINALIZED") throw new ResultsActionError(409, "Term results are finalized for this class and subject. A school leader must reopen them before marks can change.");

      const maximumHundredths = parseAssessmentMark(assessment.maxScore);
      const normalizedScores = payload.scores.map((entry) => {
        const scoreHundredths = parseAssessmentMark(entry.score);
        if (scoreHundredths > maximumHundredths) throw new ResultsActionError(400, "A score cannot be greater than the assessment maximum.");
        return { studentId: entry.studentId, score: assessmentMarkToDecimal(scoreHundredths) };
      });
      const roster = await tx.$queryRaw<Array<{ studentId: string }>>`
        SELECT enrollment."studentId"
        FROM "StudentEnrollment" AS enrollment
        JOIN "Student" AS student
          ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
        WHERE enrollment."schoolId" = ${context.schoolId}::uuid
          AND enrollment."classId" = ${assessment.classId}::uuid
          AND enrollment."academicYearId" = ${assessment.academicYearId}::uuid
          AND enrollment."status" = 'ACTIVE'
          AND enrollment."isCurrent" = true
          AND enrollment."startsOn" <= ${assessment.assessmentDate}::date
          AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= ${assessment.assessmentDate}::date)
          AND student."status" = 'ACTIVE'
        LIMIT 501
      `;
      if (roster.length > 500) throw new ResultsActionError(400, "This class exceeds the 500-student score batch limit. No marks were saved.");
      const eligibleStudents = new Set(roster.map((entry) => entry.studentId));
      if (normalizedScores.some((entry) => !eligibleStudents.has(entry.studentId))) {
        throw new ResultsActionError(400, "Some students are not actively enrolled in this class on the assessment date.");
      }

      const rows = normalizedScores.map((entry) => Prisma.sql`(
        ${randomUUID()}::uuid,
        ${context.schoolId}::uuid,
        ${assessment.id}::uuid,
        ${entry.studentId}::uuid,
        ${entry.score}::numeric,
        ${context.membershipId}::uuid,
        NOW(),
        NOW()
      )`);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "AssessmentScore" (
          "id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt"
        ) VALUES ${Prisma.join(rows)}
        ON CONFLICT ("schoolId", "assessmentId", "studentId")
        DO UPDATE SET
          "score" = EXCLUDED."score",
          "recordedByMembershipId" = EXCLUDED."recordedByMembershipId",
          "updatedAt" = NOW()
      `);
      await writeAudit(tx, context.schoolId, context.userId, "ASSESSMENT_SCORES_SAVED", "Assessment", assessment.id, {
        source: "assessment_score_entry",
        classId: assessment.classId,
        subjectId: assessment.subjectId,
        termId: assessment.termId,
        scoreCount: normalizedScores.length,
        maximumScore: assessment.maxScore,
      });
      return {
        message: `${normalizedScores.length} score${normalizedScores.length === 1 ? "" : "s"} saved. Blank students were left unchanged.`,
        savedCount: normalizedScores.length,
      };
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ResultsActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (isUniqueConflict(error)) {
      const message = payload.action === "save-grade-scale"
        ? "Each grade band must use a unique label and minimum percentage."
        : payload.action === "finalize-results"
          ? "These results have just been finalized. Refresh to view the frozen snapshot."
          : "An assessment with this title already exists for this class, subject, and term.";
      return NextResponse.json({ error: message }, { status: 409 });
    }
    console.error("Assessment results request failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Assessment results could not be saved. Try again or contact support." }, { status: 500 });
  }
}
