import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { getAttendanceLockReason, attendanceLockMessage } from "@/lib/attendance";
import { accraDateKey, dateOnlyUtc } from "@/lib/format";
import { withTenantContext, type TransactionClient } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const uuid = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, "Choose a valid attendance date.");
const attendanceStatus = z.enum(["PRESENT", "ABSENT", "LATE", "EXCUSED"]);
const payloadSchema = z.object({
  action: z.literal("save-attendance"),
  classId: uuid,
  attendanceDate: dateOnly,
  records: z.array(z.object({
    studentId: uuid,
    status: attendanceStatus,
    note: z.string().trim().max(240).optional().default(""),
  })).min(1, "Choose a status for at least one student.").max(500, "Save attendance for at most 500 students at a time.").superRefine((records, issues) => {
    const seen = new Set<string>();
    records.forEach((record, index) => {
      if (seen.has(record.studentId)) issues.addIssue({ code: "custom", path: [index, "studentId"], message: "A student can only appear once in this attendance save." });
      seen.add(record.studentId);
    });
  }),
});

class AttendanceActionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function writeAudit(tx: TransactionClient, schoolId: string, actorUserId: string, classId: string, attendanceDate: string, counts: Record<string, number>) {
  await tx.schoolAuditLog.create({
    data: {
      schoolId,
      actorUserId,
      action: "ATTENDANCE_MARKS_SAVED",
      entityType: "AttendanceSession",
      entityId: `${classId}:${attendanceDate}`,
      details: { source: "attendance_management", classId, attendanceDate, ...counts },
    },
  });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "TEACHER")) {
    return NextResponse.json({ error: "Attendance can only be managed by school leadership or an assigned teacher." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 65_536) return NextResponse.json({ error: "Attendance request is too large." }, { status: 413 });
  let bodyText: string;
  try { bodyText = await request.text(); } catch { return NextResponse.json({ error: "Send a valid attendance form." }, { status: 400 }); }
  if (Buffer.byteLength(bodyText, "utf8") > 65_536) return NextResponse.json({ error: "Attendance request is too large." }, { status: 413 });
  let rawBody: unknown;
  try { rawBody = JSON.parse(bodyText); } catch { return NextResponse.json({ error: "Send a valid attendance form." }, { status: 400 }); }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the attendance fields." }, { status: 400 });
  const payload = parsed.data;

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new AttendanceActionError(403, "This school workspace is suspended.");
      const activeTerm = await tx.term.findFirst({
        where: { schoolId: context.schoolId, status: "ACTIVE" },
        orderBy: { startsOn: "desc" },
        include: { academicYear: { select: { id: true, status: true } } },
      });
      if (!activeTerm || activeTerm.academicYear.status !== "ACTIVE") throw new AttendanceActionError(400, "Create and activate an academic year and term before marking attendance.");

      const settings = await tx.schoolSettings.findUnique({ where: { schoolId: context.schoolId }, select: { attendanceLockDays: true } });
      const lockDays = Math.max(0, settings?.attendanceLockDays ?? 3);
      const lockReason = getAttendanceLockReason({
        attendanceDate: payload.attendanceDate,
        today: accraDateKey(),
        termStartsOn: activeTerm.startsOn.toISOString().slice(0, 10),
        termEndsOn: activeTerm.endsOn.toISOString().slice(0, 10),
        lockDays,
      });
      if (lockReason) throw new AttendanceActionError(400, attendanceLockMessage(lockReason));

      const schoolClass = await tx.schoolClass.findFirst({ where: { id: payload.classId, schoolId: context.schoolId, isActive: true }, select: { id: true } });
      if (!schoolClass) throw new AttendanceActionError(404, "Choose an active class from this school.");
      const isSchoolLeader = context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
      if (!isSchoolLeader) {
        const assignment = await tx.classSubjectAssignment.findFirst({
          where: {
            schoolId: context.schoolId,
            classId: schoolClass.id,
            academicYearId: activeTerm.academicYearId,
            teacherProfile: { is: { membershipId: context.membershipId } },
          },
          select: { id: true },
        });
        if (!assignment) throw new AttendanceActionError(403, "You can only mark attendance for a class assigned to you in the active academic year.");
      }

      const date = dateOnlyUtc(payload.attendanceDate);
      const studentIds = payload.records.map((record) => record.studentId);
      const enrollments = await tx.studentEnrollment.findMany({
        where: {
          schoolId: context.schoolId,
          classId: schoolClass.id,
          academicYearId: activeTerm.academicYearId,
          status: "ACTIVE",
          isCurrent: true,
          startsOn: { lte: date },
          OR: [{ endsOn: null }, { endsOn: { gte: date } }],
          studentId: { in: studentIds },
          student: { is: { status: "ACTIVE" } },
        },
        select: { studentId: true },
      });
      const eligibleStudentIds = new Set(enrollments.map((enrollment) => enrollment.studentId));
      if (eligibleStudentIds.size !== studentIds.length) throw new AttendanceActionError(400, "Some selected students are not actively enrolled in this class on the selected date.");

      const existingRecords = await tx.attendanceRecord.findMany({
        where: { schoolId: context.schoolId, attendanceDate: date, studentId: { in: studentIds } },
        select: { studentId: true, classId: true },
      });
      if (existingRecords.some((record) => record.classId !== schoolClass.id)) {
        throw new AttendanceActionError(409, "An attendance record already exists for a selected student in another class on this date. No marks were changed.");
      }

      const counts = { present: 0, absent: 0, late: 0, excused: 0, markedCount: payload.records.length };
      for (const record of payload.records) {
        counts[record.status.toLowerCase() as "present" | "absent" | "late" | "excused"] += 1;
        await tx.attendanceRecord.upsert({
          where: { schoolId_studentId_attendanceDate: { schoolId: context.schoolId, studentId: record.studentId, attendanceDate: date } },
          create: {
            schoolId: context.schoolId,
            studentId: record.studentId,
            classId: schoolClass.id,
            attendanceDate: date,
            status: record.status,
            note: record.note || null,
          },
          update: {
            classId: schoolClass.id,
            status: record.status,
            note: record.note || null,
            markedAt: new Date(),
          },
        });
      }
      await writeAudit(tx, context.schoolId, context.userId, schoolClass.id, payload.attendanceDate, counts);
      return { message: `${payload.records.length} attendance mark${payload.records.length === 1 ? "" : "s"} saved. Unsubmitted students were left unchanged.`, ...counts };
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AttendanceActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "Attendance was updated concurrently. Refresh the roster and review the current marks." }, { status: 409 });
    }
    console.error("Attendance save failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Attendance could not be saved. Try again or contact support." }, { status: 500 });
  }
}
