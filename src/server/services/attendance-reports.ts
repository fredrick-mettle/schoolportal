import type { SchoolRole } from "@/lib/roles";
import { withTenantContext } from "@/lib/tenancy/context";
import { formatAttendanceRate, summarizeAttendance } from "@/lib/attendance";

/**
 * Attendance term report: how much of a class was actually marked in a term,
 * each student's presence and absence rates, and the list of children whose
 * absence count has reached the school's follow-up threshold.
 *
 * Boundaries kept on purpose:
 * - Only days that were registered count. Absent days are never inferred from a
 *   missing register, so a partially marked term reports a lower
 *   `coverage.markedSessions` instead of inventing absences.
 * - The follow-up list is an in-school worklist. SchoolDesk does not send SMS,
 *   WhatsApp, or email, and nothing here marks a contact as attempted.
 * - Roster and scope follow the day sheet: students with a current active
 *   enrollment in the class. Attendance recorded before a transfer stays in
 *   history but is not folded into the new class's report.
 */

const LEADER_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];
/** Above this roster size the screen is refused; the CSV export is the right tool. */
export const MAX_REPORT_STUDENTS = 500;
/** Ceiling for the CSV export, so one request cannot pull a whole district. */
export const MAX_EXPORT_STUDENTS = 5000;
const MAX_TERMS = 12;

export interface AttendanceReportWorkspaceData {
  schoolName: string;
  today: string;
  terms: Array<{
    id: string;
    name: string;
    academicYearId: string;
    academicYearName: string;
    startsOn: string;
    endsOn: string;
    status: string;
  }>;
  classes: Array<{ id: string; label: string; name: string; stream: string | null }>;
  selectedTerm: AttendanceReportWorkspaceData["terms"][number] | null;
  selectedClass: AttendanceReportWorkspaceData["classes"][number] | null;
  students: Array<{
    id: string;
    fullName: string;
    admissionNumber: string;
    gender: string;
    presentDays: number;
    absentDays: number;
    lateDays: number;
    excusedDays: number;
    markedDays: number;
    presenceRateBasisPoints: number | null;
    absenceRateBasisPoints: number | null;
    presenceRateLabel: string;
    absenceRateLabel: string;
    lastMarkedOn: string | null;
    lastAbsentOn: string | null;
  }>;
  totals: {
    students: number;
    presentDays: number;
    absentDays: number;
    lateDays: number;
    excusedDays: number;
    markedDays: number;
    presenceRateBasisPoints: number | null;
    absenceRateBasisPoints: number | null;
    presenceRateLabel: string;
    absenceRateLabel: string;
  };
  followUp: Array<{
    studentId: string;
    fullName: string;
    admissionNumber: string;
    absentDays: number;
    excusedDays: number;
    presenceRateBasisPoints: number | null;
    lastAbsentOn: string | null;
    phone: string | null;
    guardianName: string | null;
    hasConsent: boolean;
  }>;
  alerts: {
    enabled: boolean;
    thresholdDays: number;
    /** Teachers read the list but only school leadership may change the school default. */
    isConfigurable: boolean;
  };
  coverage: {
    markedSessions: number;
    markedStudents: number;
    firstMarkedOn: string | null;
    lastMarkedOn: string | null;
  };
  isSchoolLeader: boolean;
  tooManyStudents: boolean;
  message: string | null;
}

function emptyReport(overrides: Partial<AttendanceReportWorkspaceData>): AttendanceReportWorkspaceData {
  return {
    schoolName: "",
    today: "",
    terms: [],
    classes: [],
    selectedTerm: null,
    selectedClass: null,
    students: [],
    totals: {
      students: 0,
      presentDays: 0,
      absentDays: 0,
      lateDays: 0,
      excusedDays: 0,
      markedDays: 0,
      presenceRateBasisPoints: null,
      absenceRateBasisPoints: null,
      presenceRateLabel: formatAttendanceRate(null),
      absenceRateLabel: formatAttendanceRate(null),
    },
    followUp: [],
    alerts: { enabled: false, thresholdDays: 3, isConfigurable: false },
    coverage: { markedSessions: 0, markedStudents: 0, firstMarkedOn: null, lastMarkedOn: null },
    isSchoolLeader: false,
    tooManyStudents: false,
    message: null,
    ...overrides,
  };
}

export async function getAttendanceReportWorkspace({
  schoolId,
  membershipId,
  roles,
  requestedClassId,
  requestedTermId,
  maxRosterStudents = MAX_REPORT_STUDENTS,
}: {
  schoolId: string;
  membershipId: string;
  roles: SchoolRole[];
  requestedClassId?: string | null;
  requestedTermId?: string | null;
  /** The screen caps the roster; the CSV export asks for a larger ceiling. */
  maxRosterStudents?: number;
}): Promise<AttendanceReportWorkspaceData> {
  return withTenantContext(schoolId, async (tx) => {
    const isSchoolLeader = roles.some((role) => LEADER_ROLES.includes(role));
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { name: true } });
    const settings = await tx.schoolSettings.findUnique({
      where: { schoolId },
      select: { absenceAlertsEnabled: true, absenceAlertDays: true },
    });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Accra" });

    const terms = await tx.$queryRaw<AttendanceReportWorkspaceData["terms"][]>`
      SELECT
        term."id",
        term."name",
        term."status",
        term."academicYearId",
        term."startsOn"::text AS "startsOn",
        term."endsOn"::text AS "endsOn",
        year."name" AS "academicYearName"
      FROM "Term" AS term
      JOIN "AcademicYear" AS year
        ON year."id" = term."academicYearId" AND year."schoolId" = term."schoolId"
      WHERE term."schoolId" = ${schoolId}::uuid
      ORDER BY year."startsOn" DESC, term."termNumber" DESC
      LIMIT ${MAX_TERMS}
    `;

    // The term being reported on: explicit choice, else the active term, else the
    // term that contains today, else the most recent term that has already closed.
    const currentTerm = terms.find((term) => term.status === "ACTIVE")
      ?? terms.find((term) => term.startsOn.slice(0, 10) <= today && today <= term.endsOn.slice(0, 10))
      ?? terms.find((term) => term.endsOn.slice(0, 10) < today)
      ?? terms[0]
      ?? null;
    const selectedTerm = requestedTermId ? terms.find((term) => term.id === requestedTermId) ?? currentTerm : currentTerm;

    const empty = emptyReport({
      schoolName: school?.name ?? "your school",
      today,
      terms,
      selectedTerm,
      isSchoolLeader,
      alerts: {
        enabled: settings?.absenceAlertsEnabled ?? false,
        thresholdDays: settings?.absenceAlertDays ?? 3,
        isConfigurable: isSchoolLeader,
      },
    });
    if (!selectedTerm) {
      return { ...empty, message: "Create an academic year and its terms in setup before reporting attendance." };
    }

    // A teacher only sees classes they teach in that term's academic year; school
    // leadership sees every class. Same rule the results workspace uses, and it is
    // enforced in SQL, not by hiding rows.
    const classRows = isSchoolLeader
      ? await tx.$queryRaw<Array<{ id: string; name: string; stream: string | null }>>`
          SELECT class."id", class."name", class."stream"
          FROM "SchoolClass" AS class
          WHERE class."schoolId" = ${schoolId}::uuid AND class."isActive" = true
          ORDER BY class."level" ASC, class."name" ASC, class."stream" ASC
        `
      : await tx.$queryRaw<Array<{ id: string; name: string; stream: string | null }>>`
          SELECT DISTINCT class."id", class."name", class."stream"
          FROM "SchoolClass" AS class
          JOIN "ClassSubjectAssignment" AS assignment
            ON assignment."schoolId" = class."schoolId" AND assignment."classId" = class."id"
          JOIN "TeacherProfile" AS teacher
            ON teacher."id" = assignment."teacherProfileId" AND teacher."schoolId" = assignment."schoolId"
          WHERE class."schoolId" = ${schoolId}::uuid
            AND class."isActive" = true
            AND teacher."membershipId" = ${membershipId}::uuid
            AND assignment."academicYearId" = ${selectedTerm.academicYearId}::uuid
          ORDER BY class."level" ASC, class."name" ASC, class."stream" ASC
        `;

    if (!isSchoolLeader && classRows.length === 0) {
      return {
        ...empty,
        message: "Attendance reports are limited to the classes you are assigned to teach. Ask school leadership for a school-wide report.",
      };
    }

    const classes = classRows.map((row) => ({
      id: row.id,
      label: row.stream ? `${row.name} ${row.stream}` : row.name,
      name: row.name,
      stream: row.stream,
    }));
    const selectedClass = requestedClassId ? classes.find((entry) => entry.id === requestedClassId) ?? null : classes[0] ?? null;
    if (!selectedClass) {
      return { ...empty, classes, message: "No class is available for this report yet." };
    }

    const termStart = selectedTerm.startsOn.slice(0, 10);
    const termEnd = selectedTerm.endsOn.slice(0, 10);

    const roster = await tx.$queryRaw<
      Array<{
        id: string;
        fullName: string;
        admissionNumber: string;
        gender: string;
        presentDays: number;
        absentDays: number;
        lateDays: number;
        excusedDays: number;
        lastMarkedOn: string | null;
        lastAbsentOn: string | null;
      }>
    >`
      SELECT
        student."id",
        student."fullName",
        student."admissionNumber",
        student."gender",
        COUNT(record."id") FILTER (WHERE record."status" = 'PRESENT')::int AS "presentDays",
        COUNT(record."id") FILTER (WHERE record."status" = 'ABSENT')::int AS "absentDays",
        COUNT(record."id") FILTER (WHERE record."status" = 'LATE')::int AS "lateDays",
        COUNT(record."id") FILTER (WHERE record."status" = 'EXCUSED')::int AS "excusedDays",
        MAX(record."attendanceDate")::text AS "lastMarkedOn",
        MAX(record."attendanceDate") FILTER (WHERE record."status" = 'ABSENT')::text AS "lastAbsentOn"
      FROM "Student" AS student
      JOIN "StudentEnrollment" AS enrollment
        ON enrollment."schoolId" = student."schoolId"
       AND enrollment."studentId" = student."id"
       AND enrollment."isCurrent" = true
       AND enrollment."status" = 'ACTIVE'
       AND enrollment."classId" = ${selectedClass.id}::uuid
      LEFT JOIN "AttendanceRecord" AS record
        ON record."schoolId" = student."schoolId"
       AND record."studentId" = student."id"
       AND record."classId" = ${selectedClass.id}::uuid
       AND record."attendanceDate" BETWEEN ${termStart}::date AND ${termEnd}::date
      WHERE student."schoolId" = ${schoolId}::uuid
        AND student."status" <> 'ARCHIVED'
      GROUP BY student."id", student."fullName", student."admissionNumber", student."gender"
      ORDER BY student."fullName" ASC, student."admissionNumber" ASC
      LIMIT ${maxRosterStudents + 1}
    `;

    const tooManyStudents = roster.length > maxRosterStudents;
    if (tooManyStudents) {
      return {
        ...empty,
        classes,
        selectedClass,
        message: `This class has more than ${maxRosterStudents} students, which is too many for one screen. Download the CSV export instead.`,
      };
    }

    const students = roster.map((row) => {
      const summary = summarizeAttendance({
        presentDays: row.presentDays,
        absentDays: row.absentDays,
        lateDays: row.lateDays,
        excusedDays: row.excusedDays,
      });
      return {
        id: row.id,
        fullName: row.fullName,
        admissionNumber: row.admissionNumber,
        gender: row.gender,
        ...summary,
        presenceRateLabel: formatAttendanceRate(summary.presenceRateBasisPoints),
        absenceRateLabel: formatAttendanceRate(summary.absenceRateBasisPoints),
        lastMarkedOn: row.lastMarkedOn ? row.lastMarkedOn.slice(0, 10) : null,
        lastAbsentOn: row.lastAbsentOn ? row.lastAbsentOn.slice(0, 10) : null,
      };
    });

    const totals = summarizeAttendance(
      students.reduce(
        (accumulator, row) => ({
          presentDays: accumulator.presentDays + row.presentDays,
          absentDays: accumulator.absentDays + row.absentDays,
          lateDays: accumulator.lateDays + row.lateDays,
          excusedDays: accumulator.excusedDays + row.excusedDays,
        }),
        { presentDays: 0, absentDays: 0, lateDays: 0, excusedDays: 0 },
      ),
    );

    // Coverage is per class and date range: AttendanceRecord carries the class and
    // the day, so a term register is simply the set of distinct marked days.
    const [coverageRow] = await tx.$queryRaw<
      Array<{ markedSessions: number; markedStudents: number; firstMarkedOn: string | null; lastMarkedOn: string | null }>
    >`
      SELECT
        COUNT(DISTINCT record."attendanceDate")::int AS "markedSessions",
        COUNT(DISTINCT record."studentId")::int AS "markedStudents",
        MIN(record."attendanceDate")::text AS "firstMarkedOn",
        MAX(record."attendanceDate")::text AS "lastMarkedOn"
      FROM "AttendanceRecord" AS record
      WHERE record."schoolId" = ${schoolId}::uuid
        AND record."classId" = ${selectedClass.id}::uuid
        AND record."attendanceDate" BETWEEN ${termStart}::date AND ${termEnd}::date
    `;
    const coverage = {
      markedSessions: coverageRow?.markedSessions ?? 0,
      markedStudents: coverageRow?.markedStudents ?? 0,
      firstMarkedOn: coverageRow?.firstMarkedOn ? coverageRow.firstMarkedOn.slice(0, 10) : null,
      lastMarkedOn: coverageRow?.lastMarkedOn ? coverageRow.lastMarkedOn.slice(0, 10) : null,
    };

    const threshold = settings?.absenceAlertDays ?? 3;
    const alertsEnabled = settings?.absenceAlertsEnabled ?? false;
    const flagged = alertsEnabled ? students.filter((row) => row.absentDays >= threshold) : [];
    let followUp: AttendanceReportWorkspaceData["followUp"] = [];
    if (flagged.length > 0) {
      const links = await tx.studentGuardian.findMany({
        where: { schoolId, studentId: { in: flagged.map((row) => row.id) } },
        include: {
          parentProfile: {
            include: { membership: { include: { user: { select: { fullName: true, phoneE164: true } } } } },
          },
        },
      });
      const byStudent = new Map<string, { guardianName: string; phone: string | null }>();
      for (const link of [...links].sort((left, right) => Number(right.isPrimary) - Number(left.isPrimary) || (left.id < right.id ? -1 : 1))) {
        // The primary contact wins; otherwise the first link by id keeps the office
        // calling the same person for the same child every time.
        if (!byStudent.has(link.studentId)) {
          byStudent.set(link.studentId, {
            guardianName: link.parentProfile.membership.user.fullName,
            phone: link.parentProfile.membership.user.phoneE164,
          });
        }
      }
      const consented = await tx.student.findMany({
        where: { id: { in: flagged.map((row) => row.id) }, consentCollectedAt: { not: null } },
        select: { id: true },
      });
      const consentedIds = new Set(consented.map((row) => row.id));
      followUp = flagged.map((row) => ({
        studentId: row.id,
        fullName: row.fullName,
        admissionNumber: row.admissionNumber,
        absentDays: row.absentDays,
        excusedDays: row.excusedDays,
        presenceRateBasisPoints: row.presenceRateBasisPoints,
        lastAbsentOn: row.lastAbsentOn,
        phone: byStudent.get(row.id)?.phone ?? null,
        guardianName: byStudent.get(row.id)?.guardianName ?? null,
        hasConsent: consentedIds.has(row.id),
      }));
    }

    return {
      ...empty,
      classes,
      selectedClass,
      students,
      totals: {
        ...totals,
        students: students.length,
        presenceRateLabel: formatAttendanceRate(totals.presenceRateBasisPoints),
        absenceRateLabel: formatAttendanceRate(totals.absenceRateBasisPoints),
      },
      followUp,
      coverage,
      message:
        coverage.markedSessions === 0
          ? "No attendance has been registered for this class in this term yet, so there is nothing to report."
          : coverage.markedSessions < students.length
            ? `${coverage.markedSessions} day${coverage.markedSessions === 1 ? "" : "s"} of registers found for ${students.length} students. Rates below cover only the days that were marked.`
            : null,
    };
  });
}
