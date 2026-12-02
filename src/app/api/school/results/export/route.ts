import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { withTenantContext } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const assessmentIdSchema = z.string().uuid();

class ExportError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type AssessmentInfo = {
  id: string;
  title: string;
  assessmentDate: string;
  maxScore: string;
  schoolName: string;
  academicYearName: string;
  termName: string;
  className: string;
  classStream: string;
  subjectName: string;
  academicYearId: string;
  classId: string;
  subjectId: string;
};

type ExportStudent = {
  fullName: string;
  admissionNumber: string;
  score: string | null;
};

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "TEACHER")) {
    return NextResponse.json({ error: "Assessment exports are available only to school leadership or assigned teachers." }, { status: 403 });
  }
  const parsedId = assessmentIdSchema.safeParse(new URL(request.url).searchParams.get("assessmentId"));
  if (!parsedId.success) return NextResponse.json({ error: "Choose a valid assessment to export." }, { status: 400 });
  const isSchoolLeader = context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");

  try {
    const exported = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { name: true, status: true } });
      if (!school || school.status !== "ACTIVE") throw new ExportError(403, "This school workspace is suspended.");
      const assessments = await tx.$queryRaw<AssessmentInfo[]>`
        SELECT
          assessment."id",
          assessment."title",
          assessment."assessmentDate"::text AS "assessmentDate",
          assessment."maxScore"::text AS "maxScore",
          ${school.name}::text AS "schoolName",
          year."name" AS "academicYearName",
          term."name" AS "termName",
          school_class."name" AS "className",
          school_class."stream" AS "classStream",
          subject."name" AS "subjectName",
          year."id" AS "academicYearId",
          school_class."id" AS "classId",
          subject."id" AS "subjectId"
        FROM "Assessment" AS assessment
        JOIN "Term" AS term
          ON term."id" = assessment."termId" AND term."schoolId" = assessment."schoolId"
        JOIN "AcademicYear" AS year
          ON year."id" = term."academicYearId" AND year."schoolId" = term."schoolId"
        JOIN "SchoolClass" AS school_class
          ON school_class."id" = assessment."classId" AND school_class."schoolId" = assessment."schoolId"
        JOIN "Subject" AS subject
          ON subject."id" = assessment."subjectId" AND subject."schoolId" = assessment."schoolId"
        WHERE assessment."id" = ${parsedId.data}::uuid
          AND assessment."schoolId" = ${context.schoolId}::uuid
        LIMIT 1
      `;
      const assessment = assessments[0];
      if (!assessment) throw new ExportError(404, "Assessment not found in this school.");

      if (!isSchoolLeader) {
        const assignments = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT assignment."id"
          FROM "ClassSubjectAssignment" AS assignment
          JOIN "TeacherProfile" AS teacher
            ON teacher."id" = assignment."teacherProfileId" AND teacher."schoolId" = assignment."schoolId"
          WHERE assignment."schoolId" = ${context.schoolId}::uuid
            AND assignment."academicYearId" = ${assessment.academicYearId}::uuid
            AND assignment."classId" = ${assessment.classId}::uuid
            AND assignment."subjectId" = ${assessment.subjectId}::uuid
            AND teacher."membershipId" = ${context.membershipId}::uuid
          LIMIT 1
        `;
        if (!assignments.length) throw new ExportError(403, "You are not assigned to this class and subject assessment.");
      }

      const students = await tx.$queryRaw<ExportStudent[]>`
        SELECT
          student."fullName",
          student."admissionNumber",
          score."score"::text AS "score"
        FROM "StudentEnrollment" AS enrollment
        JOIN "Student" AS student
          ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
        LEFT JOIN "AssessmentScore" AS score
          ON score."schoolId" = enrollment."schoolId"
          AND score."assessmentId" = ${assessment.id}::uuid
          AND score."studentId" = student."id"
        WHERE enrollment."schoolId" = ${context.schoolId}::uuid
          AND enrollment."classId" = ${assessment.classId}::uuid
          AND enrollment."academicYearId" = ${assessment.academicYearId}::uuid
          AND enrollment."startsOn" <= ${assessment.assessmentDate}::date
          AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= ${assessment.assessmentDate}::date)
        ORDER BY student."fullName", student."admissionNumber"
        LIMIT 501
      `;
      if (students.length > 500) throw new ExportError(413, "This assessment roster exceeds the safe export limit of 500 students.");

      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "ASSESSMENT_MARKS_EXPORTED",
          entityType: "Assessment",
          entityId: assessment.id,
          details: {
            source: "assessment_csv_export",
            studentCount: students.length,
            scoreCount: students.filter((student) => student.score !== null).length,
          },
        },
      });

      const rows: Array<Array<string | number>> = [
        ["School", "Academic year", "Term", "Class", "Stream", "Subject", "Assessment", "Assessment date", "Maximum score", "Admission number", "Student name", "Score"],
        ...students.map((student) => [
          school.name,
          assessment.academicYearName,
          assessment.termName,
          assessment.className,
          assessment.classStream,
          assessment.subjectName,
          assessment.title,
          assessment.assessmentDate,
          assessment.maxScore,
          student.admissionNumber,
          student.fullName,
          student.score ?? "",
        ]),
      ];
      return { csv: toCsv(rows), assessmentDate: assessment.assessmentDate, assessmentId: assessment.id };
    });

    return new Response(exported.csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="schooldesk-assessment-${exported.assessmentDate}-${exported.assessmentId.slice(0, 8)}.csv"`,
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof ExportError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Assessment CSV export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Assessment scores could not be exported. Try again or contact support." }, { status: 500 });
  }
}
