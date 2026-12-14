import type { TransactionClient } from "@/lib/tenancy/context";
import { ROLE_LABELS, type SchoolRole } from "@/lib/roles";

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
  /** Whether the caller may open the role editor for this member. The last-leadership rule
   *  is not decided here: only the roles actually being saved can say whether *this* change
   *  would strand the school, and the service refuses it when it would. */
  canChangeRoles: boolean;
  /** Whether the caller may remove this member from the school. Whether the database will
   *  allow it is a separate question, answered by `removalBlockersOf` at the click. */
  canRemove: boolean;
  /** Whether this member also holds a guardian's link to a pupil, which removal would take
   *  with it — so the screen can say so before anybody clicks. */
  isGuardianToo: boolean;
  /** Why the flags above are false, in words, when they are. */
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
        // Read with the rest rather than per row: whether a member of staff is also a
        // guardian decides whether they may be removed from here at all.
        parentProfile: { select: { id: true } },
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
    const changes = staffChangePermissionsFor({ roles, isSelf, isLeadershipAccount: leader, canSignIn, activeLeaders });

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
      canChangeRoles: changes.canChangeRoles,
      canRemove: changes.canRemove,
      isGuardianToo: member.parentProfile !== null || memberRoles.includes("PARENT"),
      blockedReason: permissions.blockedReason ?? changes.blockedReason,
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

// ── The rest of the staff lifecycle: what somebody is, and removing them ────────────────

/**
 * The roles leadership may give or take away from here.
 *
 * `PARENT` is deliberately absent. A guardian's access belongs to the pupil's record: it is
 * created by naming a contact on a pupil and it is the only role in the product that is not
 * about working at the school. Letting the staff directory hand it out would make the
 * directory a second way to attach a person to a child, and taking it away here would be a
 * way to cut a parent off without going near the pupil — the same reason the existing code
 * refuses to pause a guardian from this screen.
 */
export const STAFF_ASSIGNABLE_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"];

/**
 * One refusal, carrying the status it should arrive with.
 *
 * It lives here rather than in the route because the sentences are the product: a refusal
 * about the last leadership account has to read the same whether it came from the school's
 * own screen or from a test, and a service that throws strings the route then re-wraps is a
 * service whose wording nobody can find.
 */
export class StaffActionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The order the product always lists roles in, so two sentences about the same person agree. */
const SCHOOL_ROLES_ORDER: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER", "PARENT"];

/** Role labels in that order, and only the ones this person actually holds. */
function rolesInOrder(roles: SchoolRole[]) {
  return SCHOOL_ROLES_ORDER.filter((role) => roles.includes(role));
}

/** "School administrator and Headteacher" — the words a screen and an audit row both use. */
export function roleSentenceOf(roles: SchoolRole[]) {
  const labels = rolesInOrder(roles).map((role) => ROLE_LABELS[role]);
  if (labels.length === 0) return "no roles";
  if (labels.length === 1) return labels[0];
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export type RoleChange = { added: SchoolRole[]; removed: SchoolRole[]; unchanged: boolean };

/** What a set of roles would become, as three facts rather than as a diff to interpret. */
export function roleChangeOf(before: SchoolRole[], after: SchoolRole[]): RoleChange {
  const added = rolesInOrder(after.filter((role) => !before.includes(role)));
  const removed = rolesInOrder(before.filter((role) => !after.includes(role)));
  return { added, removed, unchanged: added.length === 0 && removed.length === 0 };
}

/** The sentence for refusing to take the last leadership role away from the last leader. */
export const LAST_LEADER_ROLE_REFUSAL =
  "This is the last leadership account that can sign in, and those roles are what make it one. " +
  "Give somebody else School administrator or Headteacher first, or ask the platform operator to do it.";

/** The sentence for refusing to remove the last leadership account. */
export const LAST_LEADER_REMOVAL_REFUSAL =
  "This is the last leadership account that can sign in. Removing it would leave the workspace with nobody able to administer it. " +
  "Bring somebody else up first, or ask the platform operator.";

/** The sentence for a guardian, which is the same one the pause path already uses. */
export const GUARDIAN_NOT_STAFF_REFUSAL =
  "That account is a parent or guardian, not a member of staff. Manage it from the pupil's record.";

/**
 * The sentence for changing your own account from the staff directory.
 *
 * Enforced here rather than only by the absent button the screen shows, because the rule is
 * not about the screen: an administrator who demotes themselves is not making a change to the
 * staff, they are leaving the school unable to make one, and if they also remove their own
 * membership they are left signed in to a workspace with no membership to sign in through.
 * The pause path and the password path already refuse it; these two are the same refusal.
 */
export function selfChangeRefusalOf(verb: "change" | "remove") {
  return `You cannot ${verb} your own account from here. Ask another administrator, or ask the platform operator.`;
}

/**
 * The sentence for a removal reason that is too short, exported because the route's form
 * validation says it first.
 *
 * A removal reason is not a pause reason. A pause is written onto a membership row that stays
 * in the directory, where somebody can read it next to the account; a removal takes the row
 * with it, so the reason in the activity log is the only record there ever was of why this
 * person is not here any more. Both checks quote this one sentence so the form and the service
 * cannot drift apart about what a removal reason is for.
 */
export function removalReasonSentenceOf() {
  return `Say why this account is being removed, in at least ${STAFF_REASON_MIN} characters. There will be no membership row left to hold it, so the reason is the record.`;
}

/**
 * Whether one member of staff may have their roles changed, or be removed from the school.
 *
 * The same reasoning `staffPermissionsFor` uses for pausing, extended: you may not change
 * your own account from here, and the last leadership account that can sign in may not be
 * demoted or removed, because a workspace nobody can administer cannot be recovered from
 * inside itself.
 *
 * Two of these decisions cannot be made from the flags alone and are taken in the service
 * where the actual change is known: whether *this* set of roles removes the last leader, and
 * whether anything in the database still names the member being removed. A flag can say who
 * may open the editor; only the change can say whether this edit strands the school.
 */
export function staffChangePermissionsFor({
  roles,
  isSelf,
  isLeadershipAccount,
  canSignIn,
  activeLeaders,
}: {
  roles: SchoolRole[];
  isSelf: boolean;
  isLeadershipAccount: boolean;
  canSignIn: boolean;
  activeLeaders: number;
}): { canChangeRoles: boolean; canRemove: boolean; blockedReason: string | null } {
  if (!isLeadership(roles)) return { canChangeRoles: false, canRemove: false, blockedReason: null };
  if (isSelf) {
    return {
      canChangeRoles: false,
      canRemove: false,
      blockedReason: "You cannot change your own account from here. Ask another administrator, or ask the platform operator.",
    };
  }
  const lastLeader = isLeadershipAccount && canSignIn && activeLeaders <= 1;
  return {
    // Opening the editor is allowed even for the last leader: giving them a role is fine, and
    // taking the last leadership role away is what the service refuses.
    canChangeRoles: true,
    canRemove: !lastLeader,
    // The constant rather than a copy of its first sentence: the second sentence is the one
    // that says what to do about it, and a screen that shows only the problem is a screen
    // somebody has to go and ask about.
    blockedReason: lastLeader ? LAST_LEADER_REMOVAL_REFUSAL : null,
  };
}

/** The sentence for refusing to take the last leadership role away from the last leader. */
type MembershipForChange = {
  id: string;
  status: string;
  user: { id: string; fullName: string; status: string };
  roles: Array<{ role: SchoolRole }>;
  parentProfile: { id: string } | null;
};

async function membershipForChange(
  tx: TransactionClient,
  schoolId: string,
  membershipId: string,
): Promise<MembershipForChange | null> {
  return tx.schoolMembership.findFirst({
    where: { schoolId, id: membershipId },
    select: {
      id: true,
      status: true,
      user: { select: { id: true, fullName: true, status: true } },
      roles: { select: { role: true } },
      parentProfile: { select: { id: true } },
    },
  });
}

/** How many leadership accounts can still sign in, counted fresh inside the transaction. */
async function activeLeadersIn(tx: TransactionClient, schoolId: string) {
  return tx.schoolMembership.count({
    where: {
      schoolId,
      status: "ACTIVE",
      user: { status: "ACTIVE" },
      roles: { some: { role: { in: ["SCHOOL_ADMIN", "HEADTEACHER"] } } },
    },
  });
}

/**
 * Gives a member of staff the roles leadership chose, and takes away the ones it did not.
 *
 * Three rules shape it, and each one is a thing a school would otherwise discover the hard
 * way:
 *
 * - **A `PARENT` role on the same membership is kept.** A teacher who is also a parent at the
 *   same school holds both, and a role editor that only lists staff roles would silently cut
 *   them off from their own child. The reply says so when it happens.
 * - **The last leader cannot be demoted.** Refused with the sentence that names the two ways
 *   out, because the alternative is a workspace nobody can administer and a platform operator
 *   on the phone.
 * - **A change that changes nothing is refused.** The audit log holds changes, not clicks.
 */
export async function changeStaffRoles(
  tx: TransactionClient,
  input: {
    schoolId: string;
    actorUserId: string;
    membershipId: string;
    wantedRoles: SchoolRole[];
    /**
     * Who is making the change, which decides two things and nothing else.
     *
     * A school may not demote its own last leadership account, because a workspace nobody can
     * administer cannot be recovered from inside itself — every refusal on the school's side
     * ends by naming the platform operator. The operator is therefore allowed to do exactly
     * that, because the platform always has a way back in: it can promote somebody else, or
     * suspend the school. What it may not do is do it quietly, so the reply says out loud that
     * the school now has nobody who can administer it, and the change is written to the
     * school's own log as well as the platform's.
     */
    actingAs?: "school" | "platform";
  },
): Promise<{ message: string; roles: SchoolRole[] }> {
  const { schoolId, actorUserId, membershipId } = input;
  const actingAs = input.actingAs ?? "school";
  const target = await membershipForChange(tx, schoolId, membershipId);
  if (!target) throw new StaffActionError(404, "That member of staff does not belong to this school.");

  const before = target.roles.map((row) => row.role);
  if (!before.some((role) => role !== "PARENT")) throw new StaffActionError(400, GUARDIAN_NOT_STAFF_REFUSAL);
  // The platform is exempt: an operator who happens to be a member of the school they are
  // administering is acting as the platform, and the platform is the party this refusal sends
  // everybody else to.
  if (actingAs === "school" && target.user.id === actorUserId) throw new StaffActionError(400, selfChangeRefusalOf("change"));

  // Re-checked here rather than trusted from the form: the roles are the whole payload, and a
  // hand-posted one is how a `PARENT` role would get into a staff directory.
  const wanted = rolesInOrder(input.wantedRoles.filter((role) => STAFF_ASSIGNABLE_ROLES.includes(role)));
  // The unknown-role refusal comes first, and the two are not interchangeable. Somebody who
  // posted `PARENT` chose a role; telling them they chose none is a sentence about a different
  // mistake, and the one that names the roles a school employs is the one that ends the
  // conversation. An empty list is the only case the second sentence is true of.
  if (wanted.length !== new Set(input.wantedRoles).size) {
    throw new StaffActionError(400, `Choose from the roles a school employs: ${roleSentenceOf(STAFF_ASSIGNABLE_ROLES)}.`);
  }
  if (wanted.length === 0) {
    throw new StaffActionError(400, "Choose at least one role. An account with no roles can sign in and see nothing, which helps nobody.");
  }

  // A guardian's access belongs to the pupil's record, so this editor never takes it away.
  const keepsParent = before.includes("PARENT");
  const after = rolesInOrder([...wanted, ...(keepsParent ? (["PARENT"] as SchoolRole[]) : [])]);
  const change = roleChangeOf(before, after);
  if (change.unchanged) {
    throw new StaffActionError(409, `${target.user.fullName} already holds ${roleSentenceOf(before)}. Nothing was changed.`);
  }

  const wasLeader = before.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
  const becomesLeader = after.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
  const canSignIn = target.status === "ACTIVE" && target.user.status === "ACTIVE";
  const strandsSchool = wasLeader && !becomesLeader && canSignIn && (await activeLeadersIn(tx, schoolId)) <= 1;
  if (strandsSchool && actingAs === "school") throw new StaffActionError(409, LAST_LEADER_ROLE_REFUSAL);

  await tx.schoolMembershipRole.deleteMany({ where: { schoolId, membershipId, role: { notIn: after } } });
  if (change.added.length > 0) {
    await tx.schoolMembershipRole.createMany({
      data: change.added.map((role) => ({ schoolId, membershipId, role })),
    });
  }

  const details = {
    staffName: target.user.fullName,
    previousRoles: roleSentenceOf(before),
    roles: roleSentenceOf(after),
    ...(change.added.length ? { added: roleSentenceOf(change.added) } : {}),
    ...(change.removed.length ? { removed: roleSentenceOf(change.removed) } : {}),
    ...(keepsParent ? { keptParentAccess: true } : {}),
  };
  // The school's own log carries the change whoever made it. A school that finds its
  // headteacher demoted has to be able to read that it was the platform operator and not a
  // colleague, which is what `changedByPlatform` is for.
  await tx.schoolAuditLog.create({
    data: {
      schoolId,
      actorUserId,
      action: "STAFF_ROLES_CHANGED",
      entityType: "SchoolMembershipRole",
      entityId: membershipId,
      details: {
        source: actingAs === "platform" ? "platform_schools" : "staff_directory",
        ...details,
        ...(actingAs === "platform" ? { changedByPlatform: true } : {}),
      },
    },
  });
  if (actingAs === "platform") {
    await tx.platformAuditLog.create({
      data: {
        actorUserId,
        action: "PLATFORM_STAFF_ROLES_CHANGED",
        entityType: "SchoolMembershipRole",
        entityId: membershipId,
        details: { ...details, schoolId, ...(strandsSchool ? { leavesNoLeadership: true } : {}) },
      },
    });
  }

  const parts = [`${target.user.fullName} now holds ${roleSentenceOf(wanted)}.`];
  if (change.added.length) parts.push(`Added: ${roleSentenceOf(change.added)}.`);
  if (change.removed.length) parts.push(`No longer: ${roleSentenceOf(change.removed)}.`);
  if (keepsParent) parts.push("Their access as a parent or guardian is untouched, because it belongs to the pupil's record.");
  if (!canSignIn) parts.push("The account cannot sign in at the moment, so this takes effect when it is brought back.");
  if (strandsSchool) {
    // Only reachable from the platform path: the school's own is refused above.
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { name: true } });
    parts.push(
      `${school?.name ?? "This school"} now has no leadership account that can sign in, so nothing can be administered from inside it. ` +
        "Promote somebody else, or suspend the school in Platform → Schools.",
    );
  }
  return { message: parts.join(" "), roles: after };
}

/** One kind of record that still names a member of staff, and how many of them. */
export type StaffRecordBlocker = { label: string; count: number };

export type StaffRemovalBlockers = {
  /** Courses this member holds. These would be deleted silently, so they are refused. */
  courses: number;
  /** Records that name them. The database refuses to un-name them, so they are refused too. */
  named: StaffRecordBlocker[];
  /** Whether the membership carries a guardian's link to a pupil. */
  isGuardian: boolean;
};

/**
 * Everything that would be lost, or that refuses to be lost, if a membership were removed.
 *
 * Two different kinds of problem, which is why they are counted separately and the sentence
 * gives different advice for each:
 *
 * - **Courses cascade.** `ClassSubjectAssignment` hangs off `TeacherProfile`, which hangs off
 *   the membership, so removing a member of staff would quietly delete the school's record of
 *   who teaches what. The school has **Move** and **Remove** for exactly that decision, so it
 *   is made there and not as a side effect.
 * - **Records restrict.** Everything a member of staff *wrote* — an assessment, a mark, a
 *   finalized result, a receipt, a reversal, a photo, an import, a recorded consent — points
 *   back at their membership with `ON DELETE RESTRICT` (and `NO ACTION` for a consent). The
 *   database will not let a receipt stop naming the person who took the money, and neither
 *   will this service: the counts are read first so the refusal can say what they are, rather
 *   than the delete being attempted and its foreign-key error translated.
 */
export async function removalBlockersOf(
  tx: TransactionClient,
  input: { schoolId: string; membershipId: string },
): Promise<StaffRemovalBlockers> {
  const { schoolId, membershipId } = input;
  // The two profiles are read first, because whether the member holds a course depends on
  // having a teacher profile to hold it, and whether they hold a guardian's link decides the
  // refusal before any of the counting matters.
  const [profile, guardian] = await Promise.all([
    tx.teacherProfile.findFirst({ where: { schoolId, membershipId }, select: { id: true } }),
    tx.parentProfile.findFirst({ where: { schoolId, membershipId }, select: { id: true } }),
  ]);
  const [assessments, marks, finalized, reopened, published, signedOff, receipts, reversals, photos, imports, consents, courses] =
    await Promise.all([
      tx.assessment.count({ where: { schoolId, createdByMembershipId: membershipId } }),
      tx.assessmentScore.count({ where: { schoolId, recordedByMembershipId: membershipId } }),
      tx.termResultFinalization.count({ where: { schoolId, finalizedByMembershipId: membershipId } }),
      tx.termResultFinalization.count({ where: { schoolId, reopenedByMembershipId: membershipId } }),
      tx.termResultFinalization.count({ where: { schoolId, publishedByMembershipId: membershipId } }),
      tx.termResultFinalization.count({ where: { schoolId, signedOffByMembershipId: membershipId } }),
      tx.feePayment.count({ where: { schoolId, recordedByMembershipId: membershipId } }),
      tx.feePayment.count({ where: { schoolId, reversedByMembershipId: membershipId } }),
      tx.studentPhoto.count({ where: { schoolId, uploadedByMembershipId: membershipId } }),
      tx.importJob.count({ where: { schoolId, createdByMembershipId: membershipId } }),
      tx.student.count({ where: { schoolId, consentByMembershipId: membershipId } }),
      // A membership with no teacher profile holds no course; asking for a profile id that
      // does not exist would match every course in the school instead, so it asks for one that
      // cannot exist.
      tx.classSubjectAssignment.count({ where: { schoolId, teacherProfileId: profile?.id ?? "00000000-0000-4000-8000-000000000000" } }),
    ]);

  const candidates: StaffRecordBlocker[] = [
    { label: "assessment they created", count: assessments },
    { label: "mark they recorded", count: marks },
    { label: "term result they finalized", count: finalized },
    { label: "term result they reopened", count: reopened },
    { label: "term result they published", count: published },
    { label: "term result they signed off", count: signedOff },
    { label: "receipt they recorded", count: receipts },
    { label: "receipt they reversed", count: reversals },
    { label: "pupil photo they uploaded", count: photos },
    { label: "imported file they uploaded", count: imports },
    { label: "pupil consent they recorded", count: consents },
  ];

  return {
    courses,
    named: candidates.filter((row) => row.count > 0),
    isGuardian: guardian !== null,
  };
}

/** "3 receipts they recorded and 12 marks they recorded" — pluralised, joined, and honest. */
export function blockerSentenceOf(blockers: StaffRecordBlocker[]) {
  const parts = blockers.map(({ label, count }) => `${count.toLocaleString("en-GH")} ${count === 1 ? label : `${label}s`}`);
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * Removes a member of staff from the school: the membership row goes, and with it their sign-in.
 *
 * What does *not* go is the point of the guards above, and of the sentence the reply carries:
 * the records they wrote stay and still name them, their account is kept — they may be a member
 * of another school, and a `User` row is what the audit log names — and nothing is deleted to
 * make the removal possible. A member of staff who has done anything at all cannot be removed
 * here at all, and the refusal says to pause them instead, which stops sign-in and keeps every
 * record. That is the ordinary case; removal is for the account created by mistake.
 */
export async function removeStaffMembership(
  tx: TransactionClient,
  input: { schoolId: string; actorUserId: string; membershipId: string; reason: string },
): Promise<{ message: string }> {
  const { schoolId, actorUserId, membershipId } = input;
  const target = await membershipForChange(tx, schoolId, membershipId);
  if (!target) throw new StaffActionError(404, "That member of staff does not belong to this school.");

  const before = target.roles.map((row) => row.role);
  if (!before.some((role) => role !== "PARENT")) throw new StaffActionError(400, GUARDIAN_NOT_STAFF_REFUSAL);
  if (target.user.id === actorUserId) throw new StaffActionError(400, selfChangeRefusalOf("remove"));

  const reasonText = input.reason.trim();
  if (reasonText.length < STAFF_REASON_MIN) throw new StaffActionError(400, removalReasonSentenceOf());
  if (reasonText.length > STAFF_REASON_MAX) {
    throw new StaffActionError(400, `Keep the reason under ${STAFF_REASON_MAX} characters.`);
  }

  const canSignIn = target.status === "ACTIVE" && target.user.status === "ACTIVE";
  const isLeader = before.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
  if (isLeader && canSignIn && (await activeLeadersIn(tx, schoolId)) <= 1) {
    throw new StaffActionError(409, LAST_LEADER_REMOVAL_REFUSAL);
  }

  const blockers = await removalBlockersOf(tx, { schoolId, membershipId });
  if (blockers.isGuardian) {
    throw new StaffActionError(
      409,
      `${target.user.fullName} is also a parent or guardian of a pupil at this school, and removing the account would take the pupil's contact with it. Remove them from the pupil's record first, or pause the account instead.`,
    );
  }
  if (blockers.courses > 0 || blockers.named.length > 0) {
    const held = blockers.courses > 0 ? `${blockers.courses} ${blockers.courses === 1 ? "course" : "courses"} they hold` : null;
    const written = blockers.named.length > 0 ? blockerSentenceOf(blockers.named) : null;
    const list = [held, written].filter(Boolean).join(", and ");
    throw new StaffActionError(
      409,
      `${target.user.fullName} cannot be removed from this school: ${list}. ` +
        (held ? "Move each course to another teacher or remove it first — removing a person should not quietly delete what they teach. " : "") +
        "What they wrote here is kept and still names them, and the database will not let it be un-written. Pause the account instead: that stops sign-in and keeps every record.",
    );
  }

  await tx.schoolMembership.delete({ where: { id: membershipId } });

  await tx.schoolAuditLog.create({
    data: {
      schoolId,
      actorUserId,
      action: "STAFF_MEMBERSHIP_REMOVED",
      entityType: "SchoolMembership",
      entityId: membershipId,
      details: {
        source: "staff_directory",
        staffName: target.user.fullName,
        previousRoles: roleSentenceOf(before),
        reason: reasonText,
      },
    },
  });

  return {
    message:
      `${target.user.fullName} was removed from this school and can no longer sign in to it. ` +
      `They held ${roleSentenceOf(before)}. Their account is kept — the audit log still names them, and they may be a member of another school.`,
  };
}

// ── What the platform sees of a school's staff, and the one change it may make ──────────

/** One member of staff, as the platform operator needs to see them: enough to change a role. */
export type PlatformStaffRow = {
  membershipId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  roles: SchoolRole[];
  /** Whether they hold a role that lets them administer the school. */
  isLeadership: boolean;
  membershipStatus: "ACTIVE" | "INVITED" | "SUSPENDED";
  userStatus: "ACTIVE" | "DISABLED";
  canSignIn: boolean;
  /** Whether this is one of the leadership accounts the school could not demote for itself. */
  isLastActiveLeader: boolean;
  /** Whether they are also a pupil's parent or guardian, whose access a role change never takes. */
  isGuardianToo: boolean;
};

export type PlatformStaffView = {
  schoolId: string;
  schoolName: string;
  schoolStatus: "ACTIVE" | "SUSPENDED";
  staff: PlatformStaffRow[];
  /** The roles an operator may give, with the labels the school's own screen uses. */
  assignableRoles: Array<{ role: SchoolRole; label: string }>;
  counts: { members: number; canSignIn: number; activeLeaders: number };
};

/**
 * A school's staff, read by the platform rather than by the school.
 *
 * Read in a platform context, which row-level security admits on `SchoolMembership` for the
 * same reason it admits the ledger: the platform is the party every school-side refusal names
 * when it runs out of answers. "Ask the platform team" is only an honest sentence if the
 * platform team can actually do the thing — so the last-leadership rule that stops a school
 * demoting its own only administrator does not stop the operator, who has a way back in that
 * the school does not: they can promote somebody else, or suspend the school.
 *
 * This is a narrower read than the school's own directory on purpose. An operator changing a
 * role needs the name, the contact, the roles and whether the account can sign in; they do not
 * need the courses, the staff numbers or the job titles, and a screen that shows less of a
 * school's staff than the school itself sees is a screen with less to leak.
 */
export async function getPlatformStaffView(tx: TransactionClient, schoolId: string): Promise<PlatformStaffView | null> {
  const school = await tx.school.findUnique({ where: { id: schoolId }, select: { id: true, name: true, status: true } });
  if (!school) return null;

  const memberships = await tx.schoolMembership.findMany({
    where: { schoolId },
    orderBy: [{ status: "asc" }, { user: { fullName: "asc" } }],
    include: {
      roles: { select: { role: true } },
      user: { select: { id: true, fullName: true, email: true, phoneE164: true, status: true } },
      parentProfile: { select: { id: true } },
    },
  });

  // Typed as the row rather than `satisfies`-checked against it: `isLastActiveLeader` is
  // decided after the loop below, from a count of these same rows, and a literal `false` here
  // would freeze the field to the type it was first given.
  const rows: PlatformStaffRow[] = memberships.map((membership) => {
    const roles = rolesInOrder(membership.roles.map((row) => row.role));
    const canSignIn = membership.status === "ACTIVE" && membership.user.status === "ACTIVE";
    return {
      membershipId: membership.id,
      fullName: membership.user.fullName,
      email: membership.user.email,
      phone: membership.user.phoneE164,
      roles,
      isLeadership: roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER"),
      membershipStatus: membership.status,
      userStatus: membership.user.status,
      canSignIn,
      isGuardianToo: membership.parentProfile !== null || roles.includes("PARENT"),
      isLastActiveLeader: false,
    };
  });

  // Counted from the rows just read rather than with a second query, so the flag and the count
  // cannot disagree about the same membership: if exactly one leadership account can sign in,
  // that account is the one the school could not demote for itself.
  const activeLeaders = rows.filter((row) => row.isLeadership && row.canSignIn).length;
  for (const row of rows) {
    if (row.isLeadership && row.canSignIn && activeLeaders <= 1) row.isLastActiveLeader = true;
  }

  return {
    schoolId: school.id,
    schoolName: school.name,
    schoolStatus: school.status,
    staff: rows,
    assignableRoles: STAFF_ASSIGNABLE_ROLES.map((role) => ({ role, label: ROLE_LABELS[role] })),
    counts: { members: rows.length, canSignIn: rows.filter((row) => row.canSignIn).length, activeLeaders },
  };
}
