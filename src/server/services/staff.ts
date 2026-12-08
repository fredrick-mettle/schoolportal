import type { TransactionClient } from "@/lib/tenancy/context";
import type { SchoolRole } from "@/lib/roles";

/**
 * The staff directory, and the things a school has to be able to do to its staff after
 * the day they were hired.
 *
 * School setup creates a teacher and assigns them a course. It has never been able to
 * pause somebody who left, correct a staff number, move a course from one teacher to
 * another, take a course away altogether, or issue a new initial password to a teacher
 * who never signed in — so a school that made one wrong click in September was still
 * living with it in December, and a teacher who left kept a working account forever.
 *
 * Two rules shape everything here, and both are the reason this is a service rather than
 * a set of `tx` calls in a route:
 *
 * - **A school cannot lock itself out.** Pausing the last active administrator or
 *   headteacher is refused, and so is pausing yourself. A workspace nobody can
 *   administer cannot be recovered from inside itself, and the platform operator should
 *   not have to be called for a misclick.
 * - **Leadership accounts are not resettable by their peers.** One administrator setting
 *   another administrator's password is an account takeover with an audit row, so the
 *   screen resets teachers and refers administrators to self-service recovery or the
 *   platform operator.
 *
 * A teacher may read this directory — who teaches what is not a secret in a school — but
 * sees no contact details and no controls. The API omits the fields rather than the
 * component hiding them, so a teacher's browser never holds a colleague's phone number.
 */

/**
 * Who may open the directory. Every role the school employs, including the bursar, who
 * teaches nothing and still works there: a screen that lists somebody but will not open
 * for them is a worse answer than one they can read.
 */
export const STAFF_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"];
export const STAFF_MANAGE_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];

/** Longest reason accepted for pausing or reactivating an account. */
export const STAFF_REASON_MAX = 220;
/** Shortest. A reason of "x" explains nothing to whoever reads it in six months. */
export const STAFF_REASON_MIN = 3;
/** Largest body the staff route accepts; it carries a password and nothing bigger. */
export const STAFF_BODY_LIMIT = 16_384;
/** Ceiling on the classes list, so a large school's directory stays one request. */
export const MAX_STAFF_DIRECTORY_ROWS = 300;

export type StaffCourse = {
  assignmentId: string;
  classId: string;
  className: string;
  classStream: string;
  subjectId: string;
  subjectName: string;
  academicYearId: string;
  academicYearName: string;
  yearActive: boolean;
};

export type StaffMember = {
  membershipId: string;
  userId: string;
  teacherProfileId: string | null;
  fullName: string;
  jobTitle: string | null;
  staffNumber: string | null;
  /** Withheld from a caller who may not manage staff: the API omits it, the screen never
   *  receives it, so it cannot be read out of a browser either. */
  email: string | null;
  phone: string | null;
  roles: SchoolRole[];
  membershipStatus: "ACTIVE" | "INVITED" | "SUSPENDED";
  userStatus: "ACTIVE" | "DISABLED";
  mustChangePassword: boolean;
  /** `YYYY-MM-DD`, or null on a membership that has never been paused or reactivated. */
  statusChangedOn: string | null;
  statusReason: string | null;
  isSelf: boolean;
  /** Can sign in to this school today. A paused membership or a disabled account cannot,
   *  and the screen says which. */
  canSignIn: boolean;
  courses: StaffCourse[];
  canPause: boolean;
  canResetPassword: boolean;
  /** Why the two flags above are false, in words, when they are. */
  blockedReason: string | null;
};

export type StaffClassRow = {
  classId: string;
  className: string;
  classStream: string;
  isActive: boolean;
  pupilCount: number;
  courses: Array<{ subjectName: string; teacherName: string | null; teacherActive: boolean; academicYearName: string }>;
};

export type StaffWorkspaceData = {
  canManage: boolean;
  showsContactDetails: boolean;
  activeYear: { id: string; name: string } | null;
  staff: StaffMember[];
  classes: StaffClassRow[];
  subjects: Array<{ id: string; name: string; code: string | null; isActive: boolean }>;
  /** Assignments whose teacher can no longer sign in. The course looks covered on paper
   *  and is not, which is the gap worth naming. */
  orphanedCourses: Array<{ assignmentId: string; className: string; classStream: string; subjectName: string; teacherName: string }>;
  /** Active classes with no assignment at all in the active academic year. */
  classesWithNoTeacher: Array<{ classId: string; className: string; classStream: string }>;
  counts: {
    staff: number;
    canSignIn: number;
    paused: number;
    awaitingFirstSignIn: number;
    assignments: number;
    orphanedCourses: number;
    classesWithNoTeacher: number;
  };
  limits: { reasonMin: number; reasonMax: number; passwordMin: number };
  today: string;
};

function isLeadership(roles: SchoolRole[]) {
  return roles.some((role) => STAFF_MANAGE_ROLES.includes(role));
}

function dayKey(value: Date | null) {
  return value ? value.toISOString().slice(0, 10) : null;
}

/** A readable name for one course, used in the screen and in the audit trail. */
export function courseLabelOf(row: { className: string; classStream: string; subjectName: string }) {
  const place = row.classStream ? `${row.className} ${row.classStream}` : row.className;
  return `${place} ${row.subjectName}`;
}

/**
 * Whether one member of staff may be paused, and whether their password may be reset.
 *
 * Extracted because the screen and the route both have to answer it and must not answer
 * it differently: a button that is shown and then refused is a bug, and a button that is
 * hidden for a reason the route does not enforce is a hole. The route recomputes
 * `activeLeaders` from the database inside its own transaction — the number can move
 * between a page render and a click — and then asks this function, so the counting is
 * fresh and the reasoning is shared.
 *
 * Both refusals are the kind of thing that looks like a bug until it is explained, so
 * each one comes with the sentence the screen shows.
 */
export function staffPermissionsFor({
  roles,
  isSelf,
  isLeadershipAccount,
  canSignIn,
  activeLeaders,
}: {
  /** The roles of the caller. */
  roles: SchoolRole[];
  /** Whether the member being judged is the caller. */
  isSelf: boolean;
  /** Whether the member being judged holds SCHOOL_ADMIN or HEADTEACHER. */
  isLeadershipAccount: boolean;
  /** Whether the member being judged can sign in to this school today. */
  canSignIn: boolean;
  /** Leadership accounts in this school that can still sign in, counting the target. */
  activeLeaders: number;
}): { canPause: boolean; canResetPassword: boolean; blockedReason: string | null } {
  const canManage = isLeadership(roles);
  if (!canManage) return { canPause: false, canResetPassword: false, blockedReason: null };

  // Changing your own account from the directory is how a school loses its last
  // administrator to a misclick, and password recovery already exists for the one case
  // where you genuinely need to change your own.
  if (isSelf) {
    return { canPause: false, canResetPassword: false, blockedReason: "You cannot change your own account from here." };
  }

  if (!isLeadershipAccount) return { canPause: true, canResetPassword: true, blockedReason: null };

  // One administrator setting another's password is an account takeover with an audit
  // row attached. Leadership accounts recover by themselves or through the platform
  // operator, so this is refused even for the last leader standing.
  const lockout = canSignIn && activeLeaders <= 1;
  return {
    canPause: !lockout,
    canResetPassword: false,
    blockedReason: lockout
      ? "This is the last leadership account that can sign in. Pausing it would leave the workspace with nobody able to administer it."
      : "An administrator's password is changed by them, through recovery, or by the platform operator — not by a colleague.",
  };
}

/**
 * Reads the directory.
 *
 * Runs inside the caller's tenant transaction, so row-level security has already decided
 * which school's rows exist; this function does not filter by school to make itself safe,
 * it filters by school because that is what the query needs.
 */
export async function getStaffWorkspace({
  tx,
  schoolId,
  membershipId,
  roles,
}: {
  tx: TransactionClient;
  schoolId: string;
  membershipId: string;
  roles: SchoolRole[];
}): Promise<StaffWorkspaceData> {
  const canManage = isLeadership(roles);

  const [activeYear, memberships, assignments, classes, subjects, pupilCounts] = await Promise.all([
    tx.academicYear.findFirst({
      where: { schoolId, status: "ACTIVE" },
      select: { id: true, name: true },
      orderBy: { startsOn: "desc" },
    }),
    tx.schoolMembership.findMany({
      where: {
        schoolId,
        // Guardians are invited memberships with a PARENT role. They belong on the pupil
        // record, not in a staff directory, and pausing one from here would be a way to
        // cut a parent off without going near the child's record.
        roles: { some: { role: { in: ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"] } } },
      },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      include: {
        roles: { select: { role: true } },
        user: { select: { id: true, fullName: true, email: true, phoneE164: true, status: true, mustChangePassword: true } },
        teacherProfile: { select: { id: true, staffNumber: true, jobTitle: true } },
      },
    }),
    tx.classSubjectAssignment.findMany({
      where: { schoolId },
      orderBy: { createdAt: "asc" },
      include: {
        schoolClass: { select: { id: true, name: true, stream: true } },
        subject: { select: { id: true, name: true } },
        academicYear: { select: { id: true, name: true, status: true } },
        teacherProfile: {
          select: { id: true, membership: { select: { id: true, status: true, user: { select: { fullName: true, status: true } } } } },
        },
      },
    }),
    tx.schoolClass.findMany({
      where: { schoolId },
      orderBy: [{ level: "asc" }, { name: "asc" }, { stream: "asc" }],
      select: { id: true, name: true, stream: true, isActive: true },
      take: MAX_STAFF_DIRECTORY_ROWS,
    }),
    tx.subject.findMany({
      where: { schoolId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, code: true, isActive: true },
      take: MAX_STAFF_DIRECTORY_ROWS,
    }),
    tx.$queryRaw<Array<{ classId: string; pupils: number }>>`
      SELECT enrollment."classId"::text AS "classId", count(*)::int AS pupils
      FROM "StudentEnrollment" AS enrollment
      JOIN "Student" AS student
        ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
      WHERE enrollment."schoolId" = ${schoolId}::uuid
        AND enrollment."status" = 'ACTIVE'
        AND enrollment."isCurrent" = true
        AND student."status" = 'ACTIVE'
      GROUP BY enrollment."classId"
    `,
  ]);

  const countsByClass = new Map(pupilCounts.map((row) => [row.classId, row.pupils]));

  // How many leadership accounts can still sign in. Pausing one of them is only refused
  // when this is the last, so the guard has to be computed before any single member is
  // judged rather than per row.
  const activeLeaders = memberships.filter((member) => {
    const leader = member.roles.some((role) => role.role === "SCHOOL_ADMIN" || role.role === "HEADTEACHER");
    return leader && member.status === "ACTIVE" && member.user.status === "ACTIVE";
  }).length;

  const coursesByMembership = new Map<string, StaffCourse[]>();
  const orphanedCourses: StaffWorkspaceData["orphanedCourses"] = [];
  for (const assignment of assignments) {
    const teacherMembershipId = assignment.teacherProfile.membership.id;
    const course: StaffCourse = {
      assignmentId: assignment.id,
      classId: assignment.schoolClass.id,
      className: assignment.schoolClass.name,
      classStream: assignment.schoolClass.stream,
      subjectId: assignment.subject.id,
      subjectName: assignment.subject.name,
      academicYearId: assignment.academicYear.id,
      academicYearName: assignment.academicYear.name,
      yearActive: assignment.academicYear.status === "ACTIVE",
    };
    const list = coursesByMembership.get(teacherMembershipId);
    if (list) list.push(course);
    else coursesByMembership.set(teacherMembershipId, [course]);

    const teacherCanSignIn =
      assignment.teacherProfile.membership.status === "ACTIVE" && assignment.teacherProfile.membership.user.status === "ACTIVE";
    if (!teacherCanSignIn) {
      orphanedCourses.push({
        assignmentId: assignment.id,
        className: course.className,
        classStream: course.classStream,
        subjectName: course.subjectName,
        teacherName: assignment.teacherProfile.membership.user.fullName,
      });
    }
  }

  const staff: StaffMember[] = memberships.map((member) => {
    const memberRoles = member.roles.map((role) => role.role) as SchoolRole[];
    const isSelf = member.id === membershipId;
    const canSignIn = member.status === "ACTIVE" && member.user.status === "ACTIVE";
    const leader = memberRoles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
    const courses = coursesByMembership.get(member.id) ?? [];

    const permissions = staffPermissionsFor({ roles, isSelf, isLeadershipAccount: leader, canSignIn, activeLeaders });

    return {
      membershipId: member.id,
      userId: member.user.id,
      teacherProfileId: member.teacherProfile?.id ?? null,
      fullName: member.user.fullName,
      jobTitle: member.teacherProfile?.jobTitle ?? null,
      staffNumber: member.teacherProfile?.staffNumber ?? null,
      email: canManage ? member.user.email : null,
      phone: canManage ? member.user.phoneE164 : null,
      roles: memberRoles,
      membershipStatus: member.status,
      userStatus: member.user.status,
      mustChangePassword: member.user.mustChangePassword,
      statusChangedOn: dayKey(member.statusChangedAt),
      statusReason: member.statusReason,
      isSelf,
      canSignIn,
      courses,
      canPause: permissions.canPause,
      canResetPassword: permissions.canResetPassword,
      blockedReason: permissions.blockedReason,
    };
  });

  const classesWithNoTeacher = classes
    .filter((schoolClass) => schoolClass.isActive && activeYear !== null)
    .filter((schoolClass) => !assignments.some((assignment) => assignment.schoolClass.id === schoolClass.id && assignment.academicYear.id === activeYear?.id))
    .map((schoolClass) => ({ classId: schoolClass.id, className: schoolClass.name, classStream: schoolClass.stream }));

  const classRows: StaffClassRow[] = classes.map((schoolClass) => ({
    classId: schoolClass.id,
    className: schoolClass.name,
    classStream: schoolClass.stream,
    isActive: schoolClass.isActive,
    pupilCount: countsByClass.get(schoolClass.id) ?? 0,
    courses: assignments
      .filter((assignment) => assignment.schoolClass.id === schoolClass.id)
      .map((assignment) => ({
        subjectName: assignment.subject.name,
        teacherName: assignment.teacherProfile.membership.user.fullName,
        teacherActive:
          assignment.teacherProfile.membership.status === "ACTIVE" && assignment.teacherProfile.membership.user.status === "ACTIVE",
        academicYearName: assignment.academicYear.name,
      })),
  }));

  return {
    canManage,
    showsContactDetails: canManage,
    activeYear,
    staff,
    classes: classRows,
    subjects,
    orphanedCourses,
    classesWithNoTeacher,
    counts: {
      staff: staff.length,
      canSignIn: staff.filter((member) => member.canSignIn).length,
      paused: staff.filter((member) => !member.canSignIn).length,
      awaitingFirstSignIn: staff.filter((member) => member.mustChangePassword).length,
      assignments: assignments.length,
      orphanedCourses: orphanedCourses.length,
      classesWithNoTeacher: classesWithNoTeacher.length,
    },
    limits: { reasonMin: STAFF_REASON_MIN, reasonMax: STAFF_REASON_MAX, passwordMin: 12 },
    today: new Date().toISOString().slice(0, 10),
  };
}
