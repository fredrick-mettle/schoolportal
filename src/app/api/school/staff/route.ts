import { hash } from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import type { SchoolRole } from "@/lib/roles";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { isDatabaseError, isUniqueConflict } from "@/lib/db/errors";
import { withTenantContext } from "@/lib/tenancy/context";
import { PlanLimitError, assertPlanAllowsStaffSeats } from "@/server/services/subscriptions";
import {
  changeStaffRoles,
  courseLabelOf,
  getStaffWorkspace,
  removalReasonSentenceOf,
  removeStaffMembership,
  StaffActionError,
  staffPermissionsFor,
  STAFF_BODY_LIMIT,
  STAFF_MANAGE_ROLES,
  STAFF_REASON_MAX,
  STAFF_REASON_MIN,
  STAFF_ROLES,
} from "@/server/services/staff";

export const runtime = "nodejs";

const id = z.string().uuid("Choose a member of staff from this school.");

/**
 * A reason is required when pausing and optional when reactivating.
 *
 * The asymmetry is deliberate: "why can't Mrs Mensah sign in" is a question somebody
 * will ask in six months, and the person who paused her may have left too. Reactivating
 * needs no defence, so demanding one only teaches people to type a full stop.
 */
const reason = z
  .string()
  .trim()
  .min(STAFF_REASON_MIN, `Say why in at least ${STAFF_REASON_MIN} characters, so it can be read back later.`)
  .max(STAFF_REASON_MAX, `Keep the reason under ${STAFF_REASON_MAX} characters.`);

/**
 * A removal reason, held to a higher sentence than a pause reason.
 *
 * The form check runs first, so this is the sentence a headteacher actually reads — which is
 * why it is the service's own, quoted rather than copied: a removal takes the membership row
 * with it, so the reason is the only record of why this person is not here any more.
 */
const removalReason = z
  .string()
  .trim()
  .min(STAFF_REASON_MIN, removalReasonSentenceOf())
  .max(STAFF_REASON_MAX, `Keep the reason under ${STAFF_REASON_MAX} characters.`);

const payloadSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set-staff-status"),
    membershipId: id,
    status: z.enum(["ACTIVE", "SUSPENDED"]),
    reason: reason.optional(),
  }),
  z.object({
    action: z.literal("update-staff-profile"),
    teacherProfileId: id,
    staffNumber: z.string().trim().max(32).optional(),
    jobTitle: z.string().trim().max(80).optional(),
  }),
  z.object({
    action: z.literal("set-staff-roles"),
    membershipId: id,
    // Taken as words rather than as a `z.enum`, and checked against the roles a school
    // employs inside the service: a union reports the branch it guessed at, and the sentence
    // a headteacher gets should name the roles rather than the schema.
    roles: z.array(z.string().trim(), { message: "Choose the roles this person holds." }),
  }),
  z.object({ action: z.literal("remove-staff"), membershipId: id, reason: removalReason }),
  z.object({ action: z.literal("remove-assignment"), assignmentId: id }),
  z.object({ action: z.literal("reassign-course"), assignmentId: id, teacherProfileId: id }),
  z.object({
    action: z.literal("reset-staff-password"),
    membershipId: id,
    initialPassword: z
      .string()
      .min(12, "Use at least 12 characters.")
      .max(72, "Use at most 72 characters.")
      .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Use at most 72 bytes."),
  }),
]);

type StaffPayload = z.infer<typeof payloadSchema>;

const STAFF_ENTITY = "SchoolMembership";

async function writeAudit(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  schoolId: string,
  actorUserId: string,
  action: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, unknown>,
) {
  await tx.schoolAuditLog.create({
    data: { schoolId, actorUserId, action, entityType, entityId, details: { source: "staff_directory", ...details } },
  });
}

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  // A teacher may read the directory: who teaches what is not a secret in a school. The
  // service withholds contact details and every control from a caller who may not manage
  // staff, so this is not a widening of what a teacher can see about a colleague.
  if (!context.roles.some((role) => STAFF_ROLES.includes(role))) {
    return NextResponse.json({ error: "Staff and classes is available to this school's staff." }, { status: 403 });
  }

  try {
    const data = await withTenantContext(context.schoolId, (tx) =>
      getStaffWorkspace({ tx, schoolId: context.schoolId, membershipId: context.membershipId, roles: context.roles }),
    );
    return NextResponse.json(data);
  } catch (error) {
    console.error("Staff directory could not be read.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The staff directory could not be read. Try again or contact support." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => STAFF_MANAGE_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can change staff and classes." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > STAFF_BODY_LIMIT) {
    return NextResponse.json({ error: "That staff request is too large." }, { status: 413 });
  }
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send a valid staff form." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > STAFF_BODY_LIMIT) {
    return NextResponse.json({ error: "That staff request is too large." }, { status: 413 });
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send a valid staff form." }, { status: 400 });
  }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the submitted fields." }, { status: 400 });

  const payload: StaffPayload = parsed.data;

  try {
    // Hashed outside the transaction: bcrypt at cost 12 takes long enough that holding a
    // database transaction open across it would hold locks for no reason.
    const passwordHash = payload.action === "reset-staff-password" ? await hash(payload.initialPassword, 12) : null;

    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new StaffActionError(403, "This school workspace is suspended.");

      switch (payload.action) {
        case "set-staff-status": {
          const target = await tx.schoolMembership.findFirst({
            where: { schoolId: context.schoolId, id: payload.membershipId },
            include: {
              roles: { select: { role: true } },
              user: { select: { id: true, fullName: true, status: true } },
              teacherProfile: { select: { id: true } },
            },
          });
          if (!target) throw new StaffActionError(404, "That member of staff does not belong to this school.");

          const roles = target.roles.map((role) => role.role);
          // Guardians are invited memberships with a PARENT role. Pausing one from the
          // staff screen would be a way to cut a parent off without going near the
          // child's record, and this screen has no business doing that.
          if (!roles.some((role) => role !== "PARENT")) {
            throw new StaffActionError(400, "That account is a parent or guardian, not a member of staff. Manage it from the pupil's record.");
          }
          if (target.status === payload.status) {
            throw new StaffActionError(409, payload.status === "SUSPENDED" ? "That account is already paused." : "That account can already sign in.");
          }

          const leader = roles.includes("SCHOOL_ADMIN") || roles.includes("HEADTEACHER");
          // Counted here rather than trusted from the screen: how many leaders can still
          // sign in is exactly the number that decides whether this one may be paused,
          // and it can move between a page render and a click. Only a leadership target
          // needs the count, and `staffPermissionsFor` only reads it for one.
          const activeLeaders = leader
            ? await tx.schoolMembership.count({
                where: {
                  schoolId: context.schoolId,
                  status: "ACTIVE",
                  user: { status: "ACTIVE" },
                  roles: { some: { role: { in: ["SCHOOL_ADMIN", "HEADTEACHER"] } } },
                },
              })
            : 0;

          // The same decision the screen made when it chose whether to show the button,
          // so a control that is visible is a control that works and one that is hidden
          // says why.
          const permissions = staffPermissionsFor({
            roles: context.roles,
            isSelf: target.id === context.membershipId,
            isLeadershipAccount: leader,
            canSignIn: target.status === "ACTIVE" && target.user.status === "ACTIVE",
            activeLeaders,
          });
          if (!permissions.canPause) {
            const isSelf = target.id === context.membershipId;
            throw new StaffActionError(
              isSelf ? 400 : 409,
              `${permissions.blockedReason ?? "That account cannot be changed from here."}${isSelf ? " Ask another administrator, or use password recovery." : leader ? " Ask the platform operator instead." : ""}`,
            );
          }

          const reasonText = payload.reason?.trim() ?? "";
          if (payload.status === "SUSPENDED" && reasonText.length < STAFF_REASON_MIN) {
            throw new StaffActionError(400, `Say why this account is being paused, in at least ${STAFF_REASON_MIN} characters.`);
          }

          // Bringing an account back takes a staff seat, so it is checked the way a new
          // teacher is: pausing somebody to free a seat and then un-pausing them must not be
          // a way past a plan's limit. Checked after the permission decisions above, so a
          // person who has no business changing this account is told that rather than
          // something about the school's plan.
          if (payload.status === "ACTIVE") await assertPlanAllowsStaffSeats(tx, context.schoolId, 1);

          await tx.schoolMembership.update({
            where: { id: target.id },
            data: {
              status: payload.status,
              statusChangedAt: new Date(),
              // Reactivating keeps the reason that was given for the pause, so the record
              // still says what happened and when; it is not a note to be cleared.
              ...(payload.status === "SUSPENDED" ? { statusReason: reasonText } : {}),
            },
          });

          await writeAudit(tx, context.schoolId, context.userId, payload.status === "SUSPENDED" ? "STAFF_MEMBERSHIP_PAUSED" : "STAFF_MEMBERSHIP_REACTIVATED", STAFF_ENTITY, target.id, {
            staffName: target.user.fullName,
            previousStatus: target.status,
            status: payload.status,
            ...(reasonText ? { reason: reasonText } : {}),
          });

          return {
            message:
              payload.status === "SUSPENDED"
                ? `${target.user.fullName} can no longer sign in to this school. Their records and history are kept.`
                : `${target.user.fullName} can sign in to this school again.`,
          };
        }

        case "set-staff-roles": {
          const changed = await changeStaffRoles(tx, {
            schoolId: context.schoolId,
            actorUserId: context.userId,
            membershipId: payload.membershipId,
            wantedRoles: payload.roles as SchoolRole[],
          });
          return { message: changed.message, roles: changed.roles };
        }

        case "remove-staff": {
          const removed = await removeStaffMembership(tx, {
            schoolId: context.schoolId,
            actorUserId: context.userId,
            membershipId: payload.membershipId,
            reason: payload.reason,
          });
          return { message: removed.message };
        }

        case "update-staff-profile": {
          const profile = await tx.teacherProfile.findFirst({
            where: { schoolId: context.schoolId, id: payload.teacherProfileId },
            include: { membership: { select: { id: true, user: { select: { fullName: true } } } } },
          });
          if (!profile) throw new StaffActionError(404, "That member of staff does not belong to this school.");

          const changes: Array<string> = [];
          const data: { staffNumber?: string | null; jobTitle?: string } = {};
          if (payload.staffNumber !== undefined) {
            const next = payload.staffNumber.trim();
            if (next.length > 32) throw new StaffActionError(400, "Keep the staff number under 32 characters.");
            const normalized = next || null;
            if (normalized !== (profile.staffNumber ?? null)) {
              data.staffNumber = normalized;
              changes.push(`staff number ${profile.staffNumber ?? "none"} → ${normalized ?? "none"}`);
            }
          }
          if (payload.jobTitle !== undefined) {
            const next = payload.jobTitle.trim();
            if (!next) throw new StaffActionError(400, "A job title cannot be blank. Leave it as it is instead.");
            if (next !== (profile.jobTitle ?? "")) {
              data.jobTitle = next;
              changes.push(`job title ${profile.jobTitle ?? "none"} → ${next}`);
            }
          }
          if (!changes.length) {
            throw new StaffActionError(409, "Nothing to save: those details are already what the record says.");
          }

          await tx.teacherProfile.update({ where: { id: profile.id }, data });
          await writeAudit(tx, context.schoolId, context.userId, "STAFF_PROFILE_UPDATED", "TeacherProfile", profile.id, {
            staffName: profile.membership.user.fullName,
            changes: changes.join("; "),
          });
          return { message: `${profile.membership.user.fullName}'s details were updated: ${changes.join(", ")}.` };
        }

        case "remove-assignment":
        case "reassign-course": {
          const assignment = await tx.classSubjectAssignment.findFirst({
            where: { schoolId: context.schoolId, id: payload.assignmentId },
            include: {
              schoolClass: { select: { name: true, stream: true } },
              subject: { select: { name: true } },
              academicYear: { select: { name: true } },
              teacherProfile: { select: { id: true, membership: { select: { user: { select: { fullName: true } } } } } },
            },
          });
          if (!assignment) throw new StaffActionError(404, "That assignment does not belong to this school.");

          const course = courseLabelOf({
            className: assignment.schoolClass.name,
            classStream: assignment.schoolClass.stream,
            subjectName: assignment.subject.name,
          });

          if (payload.action === "remove-assignment") {
            await tx.classSubjectAssignment.delete({ where: { id: assignment.id } });
            await writeAudit(tx, context.schoolId, context.userId, "TEACHER_ASSIGNMENT_REMOVED", "ClassSubjectAssignment", assignment.id, {
              courseLabel: `${course} (${assignment.academicYear.name})`,
              staffName: assignment.teacherProfile.membership.user.fullName,
            });
            return { message: `${assignment.teacherProfile.membership.user.fullName} no longer teaches ${course}. Marks already saved are kept.` };
          }

          const next = await tx.teacherProfile.findFirst({
            where: { schoolId: context.schoolId, id: payload.teacherProfileId },
            include: { membership: { select: { status: true, user: { select: { fullName: true, status: true } } } } },
          });
          if (!next) throw new StaffActionError(404, "That teacher does not belong to this school.");
          if (next.id === assignment.teacherProfileId) {
            throw new StaffActionError(409, `${next.membership.user.fullName} already teaches ${course}.`);
          }
          if (next.membership.status !== "ACTIVE" || next.membership.user.status !== "ACTIVE") {
            throw new StaffActionError(409, `${next.membership.user.fullName} cannot sign in to this school, so the course cannot be handed to them.`);
          }

          await tx.classSubjectAssignment.update({ where: { id: assignment.id }, data: { teacherProfileId: next.id } });
          await writeAudit(tx, context.schoolId, context.userId, "TEACHER_ASSIGNMENT_REASSIGNED", "ClassSubjectAssignment", assignment.id, {
            courseLabel: `${course} (${assignment.academicYear.name})`,
            previousTeacher: assignment.teacherProfile.membership.user.fullName,
            staffName: next.membership.user.fullName,
          });
          return { message: `${course} was moved from ${assignment.teacherProfile.membership.user.fullName} to ${next.membership.user.fullName}.` };
        }

        case "reset-staff-password": {
          if (!passwordHash) throw new StaffActionError(500, "The new password could not be secured. Try again.");
          const target = await tx.schoolMembership.findFirst({
            where: { schoolId: context.schoolId, id: payload.membershipId },
            include: { roles: { select: { role: true } }, user: { select: { id: true, fullName: true } }, teacherProfile: { select: { id: true } } },
          });
          if (!target) throw new StaffActionError(404, "That member of staff does not belong to this school.");
          const roles = target.roles.map((role) => role.role);
          if (!roles.some((role) => role !== "PARENT")) {
            throw new StaffActionError(400, "That account is a parent or guardian, not a member of staff.");
          }
          // The same rule the screen applied when it decided whether to offer the button.
          // `activeLeaders` is not consulted on this path: resetting a password never
          // removes anybody who can administer the school, so the lockout guard does not
          // apply and the leadership refusal does.
          const permissions = staffPermissionsFor({
            roles: context.roles,
            isSelf: target.id === context.membershipId,
            isLeadershipAccount: roles.includes("SCHOOL_ADMIN") || roles.includes("HEADTEACHER"),
            canSignIn: true,
            activeLeaders: 2,
          });
          if (!permissions.canResetPassword) {
            throw new StaffActionError(
              target.id === context.membershipId ? 400 : 403,
              target.id === context.membershipId
                ? "Change your own password from your account settings, not from the staff directory."
                : permissions.blockedReason ?? "That account's password cannot be reset from here.",
            );
          }

          await tx.user.update({ where: { id: target.user.id }, data: { passwordHash, mustChangePassword: true } });
          // Any recovery link already issued is now the older secret, so it is revoked in
          // the same transaction: otherwise two people could hold two ways in.
          const revoked = await tx.passwordResetToken.updateMany({
            where: { userId: target.user.id, consumedAt: null, revokedAt: null },
            data: { revokedAt: new Date() },
          });

          await writeAudit(tx, context.schoolId, context.userId, "STAFF_PASSWORD_RESET", STAFF_ENTITY, target.id, {
            staffName: target.user.fullName,
            // Never the password, and never the hash: the audit log is rendered on screen
            // and downloaded as CSV.
            resetTokensRevoked: revoked.count,
          });

          return {
            message: `${target.user.fullName} must change this password at first sign-in. Share it through a channel your school approves; SchoolDesk does not send it.`,
          };
        }
      }
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof StaffActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    // The plan's seat limit, in the service's own words: it names the plan, both numbers and
    // the two ways out, none of which a generic "changes could not be saved" would say.
    if (error instanceof PlanLimitError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (isUniqueConflict(error)) {
      return NextResponse.json({ error: "Another member of staff in this school already uses that staff number." }, { status: 409 });
    }
    // Never repeat a database error: Prisma quotes the source around the failure, which
    // would leak file paths and column names into a message a headteacher reads.
    const message = error instanceof Error ? error.message : "Staff changes could not be saved.";
    console.error("Staff mutation failed.", message);
    if (isDatabaseError(error)) {
      return NextResponse.json({ error: "Staff changes could not be saved. Try again or contact support." }, { status: 500 });
    }
    return NextResponse.json({ error: "Staff changes could not be saved. Try again or contact support." }, { status: 500 });
  }
}
