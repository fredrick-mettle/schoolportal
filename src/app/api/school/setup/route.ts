import { hash } from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { isDatabaseError, isUniqueConflict } from "@/lib/db/errors";
import { PlanLimitError, assertPlanAllowsStaffSeats } from "@/server/services/subscriptions";
import { normalizeGhanaPhone } from "@/lib/phone";
import { withTenantContext } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date.").refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date.");
const id = z.string().uuid();
const payloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save-profile"), schoolName: z.string().trim().min(2).max(120), address: z.string().trim().max(240).optional().default(""), phone: z.string().trim().max(24).optional().default(""), motto: z.string().trim().max(160).optional().default(""), headteacherName: z.string().trim().max(120).optional().default("") }),
  z.object({ action: z.literal("create-year"), name: z.string().trim().min(4).max(24), startsOn: dateOnly, endsOn: dateOnly }),
  z.object({ action: z.literal("create-term"), academicYearId: id, termNumber: z.number().int().min(1).max(3), startsOn: dateOnly, endsOn: dateOnly, nextTermOpensOn: dateOnly.nullable().optional() }),
  z.object({ action: z.literal("activate-term"), termId: id }),
  z.object({ action: z.literal("create-class"), name: z.string().trim().min(1).max(48), level: z.number().int().min(0).max(9).nullable().optional(), stream: z.string().trim().max(20).optional().default("") }),
  z.object({ action: z.literal("set-class-status"), classId: id, isActive: z.boolean() }),
  z.object({ action: z.literal("create-subject"), name: z.string().trim().min(2).max(80), code: z.string().trim().max(16).optional().default("") }),
  z.object({ action: z.literal("set-subject-status"), subjectId: id, isActive: z.boolean() }),
  z.object({ action: z.literal("create-teacher"), fullName: z.string().trim().min(2).max(120), email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()), phone: z.string().trim().min(9).max(24), staffNumber: z.string().trim().max(32).optional().default(""), jobTitle: z.string().trim().max(80).optional().default("Teacher"), initialPassword: z.string().min(12).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72) }),
  z.object({ action: z.literal("assign-teacher"), classId: id, subjectId: id, teacherProfileId: id, academicYearId: id }),
  z.object({
    action: z.literal("save-absence-alerts"),
    absenceAlertsEnabled: z.boolean(),
    absenceAlertDays: z.number().int().min(1).max(20),
  }),
]);

type SetupPayload = z.infer<typeof payloadSchema>;

function dateAtUtcMidnight(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

async function writeAudit(tx: Parameters<Parameters<typeof withTenantContext>[1]>[0], schoolId: string, actorUserId: string, action: string, entityType: string, entityId?: string) {
  await tx.schoolAuditLog.create({
    data: { schoolId, actorUserId, action, entityType, entityId: entityId ?? null, details: { source: "school_setup" } },
  });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  const allowed = context.roles.includes("SCHOOL_ADMIN") || context.roles.includes("HEADTEACHER");
  if (!allowed) return NextResponse.json({ error: "Only a school administrator or headteacher can change school setup." }, { status: 403 });

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 16_384) return NextResponse.json({ error: "Setup request is too large." }, { status: 413 });
  let bodyText: string;
  try { bodyText = await request.text(); } catch { return NextResponse.json({ error: "Send a valid setup form." }, { status: 400 }); }
  if (Buffer.byteLength(bodyText, "utf8") > 16_384) return NextResponse.json({ error: "Setup request is too large." }, { status: 413 });
  let rawBody: unknown;
  try { rawBody = JSON.parse(bodyText); } catch { return NextResponse.json({ error: "Send a valid setup form." }, { status: 400 }); }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the submitted fields." }, { status: 400 });

  const payload: SetupPayload = parsed.data;
  if ((payload.action === "create-year" || payload.action === "create-term") && payload.endsOn <= payload.startsOn) {
    return NextResponse.json({ error: "The end date must be after the start date." }, { status: 400 });
  }
  if (payload.action === "create-term" && payload.nextTermOpensOn && payload.nextTermOpensOn <= payload.endsOn) {
    return NextResponse.json({ error: "The next term opening date must be after this term ends." }, { status: 400 });
  }

  try {
    const teacherPasswordHash = payload.action === "create-teacher" ? await hash(payload.initialPassword, 12) : null;
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const activeSchool = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!activeSchool || activeSchool.status !== "ACTIVE") throw new Error("SCHOOL_ACCESS_PAUSED");

      switch (payload.action) {
        case "save-profile": {
          let phone: string | null = null;
          if (payload.phone) {
            try { phone = normalizeGhanaPhone(payload.phone); }
            catch (error) { throw new Error(error instanceof Error ? error.message : "Enter a valid Ghana phone number."); }
          }
          await tx.school.update({ where: { id: context.schoolId }, data: { name: payload.schoolName } });
          await tx.schoolSettings.upsert({
            where: { schoolId: context.schoolId },
            create: { schoolId: context.schoolId, address: payload.address || null, phone, motto: payload.motto || null, headteacherName: payload.headteacherName || null },
            update: { address: payload.address || null, phone, motto: payload.motto || null, headteacherName: payload.headteacherName || null },
          });
          await writeAudit(tx, context.schoolId, context.userId, "SCHOOL_PROFILE_UPDATED", "School", context.schoolId);
          return { message: "School profile saved." };
        }
        case "save-absence-alerts": {
          await tx.schoolSettings.upsert({
            where: { schoolId: context.schoolId },
            create: { schoolId: context.schoolId, absenceAlertsEnabled: payload.absenceAlertsEnabled, absenceAlertDays: payload.absenceAlertDays },
            update: { absenceAlertsEnabled: payload.absenceAlertsEnabled, absenceAlertDays: payload.absenceAlertDays },
          });
          await writeAudit(tx, context.schoolId, context.userId, "ATTENDANCE_ALERT_SETTINGS_UPDATED", "School", context.schoolId);
          return {
            message: payload.absenceAlertsEnabled
              ? `Absence follow-up list saved. Students reach ${payload.absenceAlertDays} marked absent day${payload.absenceAlertDays === 1 ? "" : "s"} before they appear on it.`
              : "Absence follow-up list turned off. Term reports still show absence counts.",
          };
        }

        case "create-year": {
          const year = await tx.academicYear.create({ data: { schoolId: context.schoolId, name: payload.name, startsOn: dateAtUtcMidnight(payload.startsOn), endsOn: dateAtUtcMidnight(payload.endsOn), status: "PLANNED" } });
          await writeAudit(tx, context.schoolId, context.userId, "ACADEMIC_YEAR_CREATED", "AcademicYear", year.id);
          return { message: "Academic year created." };
        }
        case "create-term": {
          const year = await tx.academicYear.findFirst({ where: { id: payload.academicYearId, schoolId: context.schoolId } });
          if (!year) throw new Error("Choose an academic year belonging to this school.");
          const startsOn = dateAtUtcMidnight(payload.startsOn);
          const endsOn = dateAtUtcMidnight(payload.endsOn);
          if (startsOn < year.startsOn || endsOn > year.endsOn) throw new Error("Term dates must fall within the selected academic year.");
          const term = await tx.term.create({
            data: {
              schoolId: context.schoolId,
              academicYearId: year.id,
              termNumber: payload.termNumber,
              name: `Term ${payload.termNumber}`,
              startsOn: dateAtUtcMidnight(payload.startsOn),
              endsOn: dateAtUtcMidnight(payload.endsOn),
              nextTermOpensOn: payload.nextTermOpensOn ? dateAtUtcMidnight(payload.nextTermOpensOn) : null,
              status: "PLANNED",
            },
          });
          await writeAudit(tx, context.schoolId, context.userId, "TERM_CREATED", "Term", term.id);
          return { message: "Term created." };
        }
        case "activate-term": {
          const term = await tx.term.findFirst({ where: { id: payload.termId, schoolId: context.schoolId } });
          if (!term) throw new Error("That term does not belong to this school.");
          await tx.term.updateMany({ where: { schoolId: context.schoolId, status: "ACTIVE", id: { not: term.id } }, data: { status: "COMPLETED" } });
          await tx.academicYear.updateMany({ where: { schoolId: context.schoolId, status: "ACTIVE", id: { not: term.academicYearId } }, data: { status: "COMPLETED" } });
          await tx.academicYear.update({ where: { id: term.academicYearId }, data: { status: "ACTIVE" } });
          await tx.term.update({ where: { id: term.id }, data: { status: "ACTIVE" } });
          await writeAudit(tx, context.schoolId, context.userId, "ACTIVE_TERM_CHANGED", "Term", term.id);
          return { message: `${term.name} is now the active term.` };
        }
        case "create-class": {
          const schoolClass = await tx.schoolClass.create({
            data: { schoolId: context.schoolId, name: payload.name, level: payload.level ?? null, stream: payload.stream || "", isActive: true },
          });
          await writeAudit(tx, context.schoolId, context.userId, "CLASS_CREATED", "SchoolClass", schoolClass.id);
          return { message: "Class created." };
        }
        case "set-class-status": {
          const update = await tx.schoolClass.updateMany({ where: { id: payload.classId, schoolId: context.schoolId }, data: { isActive: payload.isActive } });
          if (!update.count) throw new Error("Class not found.");
          await writeAudit(tx, context.schoolId, context.userId, payload.isActive ? "CLASS_ACTIVATED" : "CLASS_ARCHIVED", "SchoolClass", payload.classId);
          return { message: payload.isActive ? "Class activated." : "Class archived." };
        }
        case "create-subject": {
          const subject = await tx.subject.create({ data: { schoolId: context.schoolId, name: payload.name, code: payload.code || null } });
          await writeAudit(tx, context.schoolId, context.userId, "SUBJECT_CREATED", "Subject", subject.id);
          return { message: "Subject created." };
        }
        case "set-subject-status": {
          const update = await tx.subject.updateMany({ where: { id: payload.subjectId, schoolId: context.schoolId }, data: { isActive: payload.isActive } });
          if (!update.count) throw new Error("Subject not found.");
          await writeAudit(tx, context.schoolId, context.userId, payload.isActive ? "SUBJECT_ACTIVATED" : "SUBJECT_ARCHIVED", "Subject", payload.subjectId);
          return { message: payload.isActive ? "Subject activated." : "Subject archived." };
        }
        case "create-teacher": {
          if (!teacherPasswordHash) throw new Error("The initial password could not be secured.");
          // A teacher account is a staff seat, and a plan's seat limit is a limit. Checked
          // first, before anything is written: the refusal has to be about the plan, not
          // about a half-created account somebody has to clean up.
          await assertPlanAllowsStaffSeats(tx, context.schoolId, 1);
          let phoneE164: string;
          try { phoneE164 = normalizeGhanaPhone(payload.phone); }
          catch (error) { throw new Error(error instanceof Error ? error.message : "Enter a valid Ghana phone number."); }
          const existingUser = await tx.user.findFirst({ where: { OR: [{ email: payload.email }, { phoneE164 }] }, select: { id: true } });
          if (existingUser) throw new Error("An account already uses that email address or phone number.");
          const user = await tx.user.create({ data: { fullName: payload.fullName, email: payload.email, phoneE164, passwordHash: teacherPasswordHash } });
          await tx.$executeRaw`UPDATE "User" SET "mustChangePassword" = true WHERE "id" = ${user.id}::uuid`;
          const membership = await tx.schoolMembership.create({ data: { schoolId: context.schoolId, userId: user.id, status: "ACTIVE" } });
          await tx.schoolMembershipRole.create({ data: { schoolId: context.schoolId, membershipId: membership.id, role: "TEACHER" } });
          const profile = await tx.teacherProfile.create({
            data: { schoolId: context.schoolId, membershipId: membership.id, staffNumber: payload.staffNumber || null, jobTitle: payload.jobTitle || "Teacher" },
          });
          await writeAudit(tx, context.schoolId, context.userId, "TEACHER_CREATED", "TeacherProfile", profile.id);
          return { message: "Teacher account created. The teacher must change the initial password at first sign-in; share it securely." };
        }
        case "assign-teacher": {
          const [schoolClass, subject, teacher, academicYear] = await Promise.all([
            tx.schoolClass.findFirst({ where: { id: payload.classId, schoolId: context.schoolId, isActive: true } }),
            tx.subject.findFirst({ where: { id: payload.subjectId, schoolId: context.schoolId, isActive: true } }),
            tx.teacherProfile.findFirst({
              where: { id: payload.teacherProfileId, schoolId: context.schoolId },
              include: { membership: { include: { user: { select: { status: true } } } } },
            }),
            tx.academicYear.findFirst({ where: { id: payload.academicYearId, schoolId: context.schoolId } }),
          ]);
          if (!schoolClass || !subject || !teacher || teacher.membership.status !== "ACTIVE" || teacher.membership.user.status !== "ACTIVE" || !academicYear) throw new Error("Choose an active class, subject, teacher, and academic year from this school.");
          const assignment = await tx.classSubjectAssignment.create({
            data: { schoolId: context.schoolId, classId: schoolClass.id, subjectId: subject.id, teacherProfileId: teacher.id, academicYearId: academicYear.id },
          });
          await writeAudit(tx, context.schoolId, context.userId, "TEACHER_ASSIGNMENT_CREATED", "ClassSubjectAssignment", assignment.id);
          return { message: "Teacher assigned to the class and subject." };
        }
      }
    });
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "School setup could not be saved.";
    if (message === "SCHOOL_ACCESS_PAUSED") return NextResponse.json({ error: "This school workspace is suspended." }, { status: 403 });
    // The plan's seat limit, in the service's own words: it names the plan, both numbers and
    // the two ways out, which the message-pattern match below is deliberately too narrow to
    // repeat.
    if (error instanceof PlanLimitError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (isUniqueConflict(error)) return NextResponse.json({ error: "A record with those details already exists in this school." }, { status: 409 });
    // Never repeat a database error: Prisma quotes the source around the failure, which
    // would leak file paths and would match this pattern with the text it quotes.
    if (!isDatabaseError(error) && /valid Ghana phone|belong to this school|does not belong|not found|Choose an active|account already uses|Term dates must/i.test(message)) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    console.error("School setup mutation failed.", message);
    return NextResponse.json({ error: "School setup could not be saved. Try again or contact support." }, { status: 500 });
  }
}
