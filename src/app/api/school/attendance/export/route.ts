import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { formatAttendanceRate } from "@/lib/attendance";
import { toCsv } from "@/lib/csv";
import { formatGhanaDate } from "@/lib/format";
import { withTenantContext } from "@/lib/tenancy/context";
import { MAX_EXPORT_STUDENTS, getAttendanceReportWorkspace } from "@/server/services/attendance-reports";

export const runtime = "nodejs";

/**
 * CSV export of the attendance term report.
 *
 * Built from the same service the report screen uses, so a downloaded file can
 * never disagree with what staff just looked at: same class scoping, same role
 * checks, and the same rule that only registered days are counted. Absences are
 * never inferred from a missing register, and no message is sent to anyone — the
 * follow-up section is a worklist for the school office.
 */

const uuid = z.string().uuid();
const querySchema = z.object({ classId: uuid, termId: uuid });

function safeFilePart(value: string) {
  return value.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40) || "report";
}

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "TEACHER")) {
    return NextResponse.json({ error: "Attendance reports are available to school leadership and assigned teachers." }, { status: 403 });
  }

  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Choose both a class and a term before downloading a report." }, { status: 400 });

  try {
    const report = await getAttendanceReportWorkspace({
      schoolId: context.schoolId,
      membershipId: context.membershipId,
      roles: context.roles,
      requestedClassId: parsed.data.classId,
      requestedTermId: parsed.data.termId,
      maxRosterStudents: MAX_EXPORT_STUDENTS,
    });
    const { selectedClass, selectedTerm } = report;
    if (!selectedClass || !selectedTerm) {
      return NextResponse.json({ error: report.message ?? "The selected class or term is not available in this workspace." }, { status: 404 });
    }

    const flagged = new Set(report.followUp.map((row) => row.studentId));
    const rows: Array<Array<string | number>> = [
      ["School", "Class", "Term", "Academic year", "Term period", "Days of registers marked", "Students on roll", "Students with any mark"],
      [
        report.schoolName,
        selectedClass.label,
        selectedTerm.name,
        selectedTerm.academicYearName,
        `${formatGhanaDate(selectedTerm.startsOn)} to ${formatGhanaDate(selectedTerm.endsOn)}`,
        report.coverage.markedSessions,
        report.totals.students,
        report.coverage.markedStudents,
      ],
      [],
      [
        "Student",
        "Admission number",
        "Gender",
        "Present",
        "Absent (unexcused)",
        "Late",
        "Excused",
        "Days marked",
        "Presence rate",
        "Absence rate",
        "Last marked",
        "On follow-up list",
      ],
      ...report.students.map((student) => [
        student.fullName,
        student.admissionNumber,
        student.gender === "FEMALE" ? "Female" : student.gender === "MALE" ? "Male" : "Not specified",
        student.presentDays,
        student.absentDays,
        student.lateDays,
        student.excusedDays,
        student.markedDays,
        formatAttendanceRate(student.presenceRateBasisPoints),
        formatAttendanceRate(student.absenceRateBasisPoints),
        student.lastMarkedOn ? formatGhanaDate(student.lastMarkedOn) : "Not marked yet",
        flagged.has(student.id) ? "Yes" : "No",
      ]),
      [],
      [
        "Class totals",
        `Present ${report.totals.presentDays}`,
        `Absent ${report.totals.absentDays}`,
        `Late ${report.totals.lateDays}`,
        `Excused ${report.totals.excusedDays}`,
        `Presence rate ${report.totals.presenceRateLabel}`,
        `Absence rate ${report.totals.absenceRateLabel}`,
      ],
    ];

    if (report.alerts.enabled && report.followUp.length > 0) {
      rows.push(
        [],
        [`Follow-up list — ${report.alerts.thresholdDays} or more absent days recorded`],
        ["Student", "Admission number", "Absent days", "Excused days", "Primary guardian", "Contact number", "Consent on file", "Contacted by the school?"],
        ...report.followUp.map((student) => [
          student.fullName,
          student.admissionNumber,
          student.absentDays,
          student.excusedDays,
          student.guardianName ?? "No guardian linked",
          student.phone ?? "No phone recorded",
          student.hasConsent ? "Yes" : "No",
          "",
        ]),
      );
    }

    rows.push(
      [],
      report.alerts.enabled
        ? ["Rates cover only the days registered for this class in this term. Absences were never inferred from a missing register."]
        : ["Rates cover only the days registered for this class in this term. Absences were never inferred from a missing register, and absence alerts are off for this school, so no follow-up list is included."],
      ["SchoolDesk does not send SMS, WhatsApp, or email. Any call or message to a guardian is made by the school, outside this file."],
      report.tooManyStudents
        ? [`Only the first ${MAX_EXPORT_STUDENTS} students of this class are included; the class is larger than the export ceiling.`]
        : [],
    );

    await withTenantContext(context.schoolId, async (tx) => {
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "ATTENDANCE_REPORT_EXPORTED",
          entityType: "SchoolClass",
          entityId: selectedClass.id,
          details: {
            source: "attendance_report_export",
            termId: selectedTerm.id,
            studentCount: report.totals.students,
            markedSessions: report.coverage.markedSessions,
            followUpCount: report.followUp.length,
            truncated: report.tooManyStudents,
          },
        },
      });
    });

    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="schooldesk-attendance-${safeFilePart(selectedClass.label)}-${safeFilePart(selectedTerm.name)}.csv"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Attendance report export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The attendance report could not be exported. Try again or contact support." }, { status: 500 });
  }
}
