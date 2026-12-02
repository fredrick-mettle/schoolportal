import type { SchoolRole } from "@/lib/roles";
import { accraDateKey, dateOnlyUtc } from "@/lib/format";
import { attendanceLockMessage, getAttendanceLockReason } from "@/lib/attendance";
import { withTenantContext } from "@/lib/tenancy/context";

function validDateKey(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = dateOnlyUtc(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export async function getAttendanceWorkspace({
  schoolId,
  membershipId,
  roles,
  requestedClassId,
  requestedDate,
}: {
  schoolId: string;
  membershipId: string;
  roles: SchoolRole[];
  requestedClassId?: string;
  requestedDate?: string;
}) {
  return withTenantContext(schoolId, async (tx) => {
    const [activeTerm, settings] = await Promise.all([
      tx.term.findFirst({
        where: { schoolId, status: "ACTIVE" },
        orderBy: { startsOn: "desc" },
        include: { academicYear: { select: { id: true, name: true, status: true } } },
      }),
      tx.schoolSettings.findUnique({ where: { schoolId }, select: { attendanceLockDays: true } }),
    ]);
    const today = accraDateKey();
    const attendanceDate = validDateKey(requestedDate) ? requestedDate! : today;
    const isSchoolLeader = roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
    const attendanceLockDays = Math.max(0, settings?.attendanceLockDays ?? 3);

    let classes: Array<{ id: string; name: string; stream: string }> = [];
    if (isSchoolLeader) {
      classes = await tx.schoolClass.findMany({
        where: { schoolId, isActive: true },
        orderBy: [{ level: "asc" }, { name: "asc" }, { stream: "asc" }],
        select: { id: true, name: true, stream: true },
      });
    } else if (roles.includes("TEACHER") && activeTerm?.academicYear.status === "ACTIVE") {
      const assignments = await tx.classSubjectAssignment.findMany({
        where: {
          schoolId,
          academicYearId: activeTerm.academicYearId,
          teacherProfile: { is: { membershipId } },
          schoolClass: { is: { isActive: true } },
        },
        select: { schoolClass: { select: { id: true, name: true, stream: true } } },
        orderBy: { schoolClass: { name: "asc" } },
      });
      const uniqueClasses = new Map(assignments.map(({ schoolClass }) => [schoolClass.id, schoolClass]));
      classes = [...uniqueClasses.values()].sort((left, right) => left.name.localeCompare(right.name) || left.stream.localeCompare(right.stream));
    }

    const selectedClass = classes.find((schoolClass) => schoolClass.id === requestedClassId) ?? classes[0] ?? null;
    let students: Array<{
      id: string;
      fullName: string;
      admissionNumber: string;
      status: string | null;
      note: string;
    }> = [];
    let tooManyStudents = false;

    if (selectedClass && activeTerm?.academicYear.status === "ACTIVE") {
      const selectedDate = dateOnlyUtc(attendanceDate);
      const enrollments = await tx.studentEnrollment.findMany({
        where: {
          schoolId,
          classId: selectedClass.id,
          academicYearId: activeTerm.academicYearId,
          status: "ACTIVE",
          isCurrent: true,
          startsOn: { lte: selectedDate },
          OR: [{ endsOn: null }, { endsOn: { gte: selectedDate } }],
          student: { is: { status: "ACTIVE" } },
        },
        orderBy: { student: { fullName: "asc" } },
        take: 501,
        include: { student: { select: { id: true, fullName: true, admissionNumber: true } } },
      });
      tooManyStudents = enrollments.length > 500;
      if (!tooManyStudents && enrollments.length) {
        const studentIds = enrollments.map((enrollment) => enrollment.student.id);
        const records = await tx.attendanceRecord.findMany({
          where: { schoolId, classId: selectedClass.id, attendanceDate: selectedDate, studentId: { in: studentIds } },
          select: { studentId: true, status: true, note: true },
        });
        const recordByStudent = new Map(records.map((record) => [record.studentId, record]));
        students = enrollments.map(({ student }) => {
          const record = recordByStudent.get(student.id);
          return {
            id: student.id,
            fullName: student.fullName,
            admissionNumber: student.admissionNumber,
            status: record?.status ?? null,
            note: record?.note ?? "",
          };
        });
      }
    }

    let lockReason: string | null = null;
    if (!activeTerm) lockReason = "Create and activate an academic term before recording attendance.";
    else if (activeTerm.academicYear.status !== "ACTIVE") lockReason = "Attendance requires an active academic year and term.";
    else if (!selectedClass) lockReason = "Create an active class or assign this teacher to a class for the active academic year.";
    else {
      const reason = getAttendanceLockReason({
        attendanceDate,
        today,
        termStartsOn: activeTerm.startsOn.toISOString().slice(0, 10),
        termEndsOn: activeTerm.endsOn.toISOString().slice(0, 10),
        lockDays: attendanceLockDays,
      });
      if (reason) lockReason = attendanceLockMessage(reason);
    }
    if (tooManyStudents) lockReason = "This class has more than 500 active students. Attendance saving is disabled until the roster is reviewed.";

    return {
      classes,
      students,
      selectedClassId: selectedClass?.id ?? "",
      attendanceDate,
      today,
      attendanceLockDays,
      activeTerm: activeTerm ? {
        id: activeTerm.id,
        name: activeTerm.name,
        academicYearName: activeTerm.academicYear.name,
        academicYearStatus: activeTerm.academicYear.status,
        startsOn: activeTerm.startsOn.toISOString().slice(0, 10),
        endsOn: activeTerm.endsOn.toISOString().slice(0, 10),
      } : null,
      lockReason,
      tooManyStudents,
      isTeacher: roles.includes("TEACHER") && !isSchoolLeader,
    };
  });
}

export type AttendanceWorkspaceData = Awaited<ReturnType<typeof getAttendanceWorkspace>>;
