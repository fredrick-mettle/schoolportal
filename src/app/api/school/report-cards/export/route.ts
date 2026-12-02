import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { formatGradePercent } from "@/lib/grading";
import { withTenantContext } from "@/lib/tenancy/context";
import { getReportCardWorkspace } from "@/server/services/results";

export const runtime = "nodejs";

const uuid = z.string().uuid();
const querySchema = z.object({ studentId: uuid, termId: uuid });

function cell(value: string | number | null | undefined) {
  return value === null || value === undefined ? "" : value;
}

function safeFilePart(value: string) {
  return value.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 32) || "student";
}

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "TEACHER")) {
    return NextResponse.json({ error: "Report cards are available to school leadership and assigned teachers." }, { status: 403 });
  }

  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Choose a student and a finalized term to export." }, { status: 400 });

  try {
    const workspace = await getReportCardWorkspace({
      schoolId: context.schoolId,
      membershipId: context.membershipId,
      roles: context.roles,
      requestedStudentId: parsed.data.studentId,
      requestedTermId: parsed.data.termId,
    });
    const { schoolName, selectedStudent, selectedTerm, entries, attendance, overallPercentage } = workspace;
    if (!selectedStudent || !selectedTerm) {
      return NextResponse.json({ error: workspace.message ?? "Choose a student and a term that has finalized results." }, { status: 404 });
    }
    if (!entries.length) {
      return NextResponse.json({ error: workspace.message ?? "No finalized results are visible for this student and term." }, { status: 404 });
    }

    const rows: Array<Array<string | number>> = [
      ["School", "Academic year", "Term", "Student", "Admission number", "Class", "Stream"],
      [schoolName, selectedTerm.academicYearName, selectedTerm.name, selectedStudent.fullName, selectedStudent.admissionNumber, selectedStudent.className, selectedStudent.classStream],
      [""],
      ["Subject", "Assessments", "Marks recorded", "Marks missing", "Term average", "Grade", "Teacher remark", "Moderation comment", "Headteacher comment", "State"],
      ...entries.map((entry) => [
        entry.subjectName,
        entry.assessmentCount,
        entry.completedCount,
        entry.missingCount,
        entry.averageBasisPoints === null ? "Incomplete" : `${formatGradePercent(entry.averageBasisPoints)}%`,
        cell(entry.gradeLabel),
        cell(entry.teacherComment),
        cell(entry.moderationComment),
        cell(entry.headteacherComment),
        entry.publishedAt ? "Published" : entry.signedOffAt ? "Signed off" : "Finalized",
      ]),
      [""],
      ["Overall average", overallPercentage ? `${overallPercentage}%` : "Incomplete"],
      ["Attendance", `Present ${attendance.present}`, `Absent ${attendance.absent}`, `Late ${attendance.late}`, `Excused ${attendance.excused}`],
    ];

    await withTenantContext(context.schoolId, async (tx) => {
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "REPORT_CARD_EXPORTED",
          entityType: "Student",
          entityId: selectedStudent.id,
          details: {
            source: "report_card_export",
            termId: selectedTerm.id,
            subjectCount: entries.length,
          },
        },
      });
    });

    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="schooldesk-report-card-${safeFilePart(selectedStudent.admissionNumber)}-${selectedTerm.id.slice(0, 8)}.csv"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Report card export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The report card could not be exported. Try again or contact support." }, { status: 500 });
  }
}
