import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { isDatabaseError, isUniqueConflict } from "@/lib/db/errors";
import { accraDateKey, dateOnlyUtc } from "@/lib/format";
import { normalizeGhanaPhone } from "@/lib/phone";
import { withTenantContext, type TransactionClient } from "@/lib/tenancy/context";
import { studentDirectoryInclude } from "@/server/services/students";

export const runtime = "nodejs";

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date.");
const uuid = z.string().uuid();
const gender = z.enum(["FEMALE", "MALE", "UNSPECIFIED"]);

const guardianSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(9).max(24),
  email: z.union([z.string().trim().email().max(254), z.literal("")]).optional().transform((value) => value ? value.toLowerCase() : null),
  relationship: z.string().trim().min(2).max(40),
  isPrimary: z.boolean(),
});

const createStudentSchema = z.object({
  action: z.literal("create-student"),
  admissionNumber: z.string().trim().min(1).max(32).transform((value) => value.toUpperCase()),
  fullName: z.string().trim().min(2).max(120),
  dateOfBirth: dateOnly.nullable().optional(),
  gender,
  classId: uuid,
  academicYearId: uuid,
  startsOn: dateOnly,
  guardians: z.array(guardianSchema).max(4).default([]),
}).superRefine((payload, issues) => {
  if (payload.guardians.length > 0 && payload.guardians.filter((guardian) => guardian.isPrimary).length !== 1) {
    issues.addIssue({ code: "custom", path: ["guardians"], message: "Choose exactly one primary parent or guardian." });
  }
  const seenPhones = new Set<string>();
  payload.guardians.forEach((guardian, index) => {
    try {
      const phone = normalizeGhanaPhone(guardian.phone);
      if (seenPhones.has(phone)) issues.addIssue({ code: "custom", path: ["guardians", index, "phone"], message: "Each guardian must use a different phone number." });
      seenPhones.add(phone);
    } catch {
      issues.addIssue({ code: "custom", path: ["guardians", index, "phone"], message: "Enter a valid Ghana phone number for each guardian." });
    }
  });
});

const updateStudentSchema = z.object({
  action: z.literal("update-student"),
  studentId: uuid,
  admissionNumber: z.string().trim().min(1).max(32).transform((value) => value.toUpperCase()),
  fullName: z.string().trim().min(2).max(120),
  dateOfBirth: dateOnly.nullable().optional(),
  gender,
});

const statusSchema = z.object({ action: z.literal("set-student-status"), studentId: uuid, status: z.enum(["LEFT", "ARCHIVED"]) });
const searchStudentsSchema = z.object({ action: z.literal("search-students"), query: z.string().trim().max(100) });

const saveGuardianSchema = z.object({
  action: z.literal("save-guardian"),
  studentId: uuid,
  guardianId: uuid.optional(),
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(9).max(24),
  email: z.union([z.string().trim().email().max(254), z.literal("")]).optional().transform((value) => (value ? value.toLowerCase() : "")),
  relationship: z.string().trim().min(2).max(40),
  isPrimary: z.boolean(),
});
const removeGuardianSchema = z.object({ action: z.literal("remove-guardian"), studentId: uuid, guardianId: uuid });
const saveConsentSchema = z.object({
  action: z.literal("save-consent"),
  studentId: uuid,
  clearConsent: z.boolean().optional().default(false),
  consentMethod: z.enum(["SIGNED_FORM", "VERBAL", "WHATSAPP_OR_SMS_REPLY", "EMAIL", "OTHER"]).optional(),
  consentCollectedAt: dateOnly.optional(),
  consentReference: z.string().trim().max(80).optional().default(""),
}).superRefine((payload, issues) => {
  if (payload.clearConsent) return;
  if (!payload.consentMethod) issues.addIssue({ code: "custom", path: ["consentMethod"], message: "Choose how consent was collected." });
  if (!payload.consentCollectedAt) issues.addIssue({ code: "custom", path: ["consentCollectedAt"], message: "Enter the date consent was collected." });
});
const payloadSchema = z.discriminatedUnion("action", [searchStudentsSchema, createStudentSchema, updateStudentSchema, statusSchema, saveGuardianSchema, removeGuardianSchema, saveConsentSchema]);
type GuardianInput = z.infer<typeof guardianSchema>;

function dateAtUtcMidnight(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

async function writeAudit(tx: TransactionClient, schoolId: string, actorUserId: string, action: string, entityId: string, details?: Record<string, string | number | boolean | null>) {
  await tx.schoolAuditLog.create({
    data: { schoolId, actorUserId, action, entityType: "Student", entityId, details: details ?? { source: "student_management" } },
  });
}

async function ensureParentProfile(tx: TransactionClient, schoolId: string, guardian: GuardianInput, phoneE164: string) {
  const localMembership = await tx.schoolMembership.findFirst({
    where: { schoolId, user: { is: { phoneE164 } } },
    include: { parentProfile: true, roles: true, user: { select: { status: true, email: true } } },
  });
  if (localMembership) {
    if (localMembership.user.status !== "ACTIVE") throw new Error("GUARDIAN_CONTACT_CONFLICT");
    if (!localMembership.roles.some((grant) => grant.role === "PARENT")) throw new Error("GUARDIAN_CONTACT_CONFLICT");
    if (guardian.email && localMembership.user.email && guardian.email !== localMembership.user.email) throw new Error("GUARDIAN_CONTACT_CONFLICT");
    if (guardian.email && !localMembership.user.email) {
      const emailOwner = await tx.user.findUnique({ where: { email: guardian.email }, select: { id: true } });
      if (emailOwner && emailOwner.id !== localMembership.userId) throw new Error("GUARDIAN_CONTACT_CONFLICT");
      await tx.user.update({ where: { id: localMembership.userId }, data: { email: guardian.email } });
    }
    if (localMembership.parentProfile) return localMembership.parentProfile.id;
    const profile = await tx.parentProfile.create({ data: { schoolId, membershipId: localMembership.id } });
    return profile.id;
  }

  const existingUser = await tx.user.findUnique({
    where: { phoneE164 },
    select: { id: true, email: true, passwordHash: true, status: true },
  });
  if (existingUser && (existingUser.status !== "ACTIVE" || existingUser.passwordHash)) {
    throw new Error("GUARDIAN_CONTACT_CONFLICT");
  }

  if (guardian.email) {
    const emailOwner = await tx.user.findUnique({ where: { email: guardian.email }, select: { id: true } });
    if (emailOwner && emailOwner.id !== existingUser?.id) throw new Error("GUARDIAN_CONTACT_CONFLICT");
    if (existingUser?.email && existingUser.email !== guardian.email) throw new Error("GUARDIAN_CONTACT_CONFLICT");
  }

  if (existingUser && guardian.email && !existingUser.email) {
    await tx.user.update({ where: { id: existingUser.id }, data: { email: guardian.email } });
  }
  const user = existingUser ?? await tx.user.create({
    data: { fullName: guardian.fullName, email: guardian.email, phoneE164, passwordHash: null },
  });
  const membership = await tx.schoolMembership.create({ data: { schoolId, userId: user.id, status: "INVITED", invitedAt: new Date() } });
  await tx.schoolMembershipRole.create({ data: { schoolId, membershipId: membership.id, role: "PARENT" } });
  const profile = await tx.parentProfile.create({ data: { schoolId, membershipId: membership.id } });
  return profile.id;
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.includes("SCHOOL_ADMIN") && !context.roles.includes("HEADTEACHER")) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can manage student records." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 32_768) return NextResponse.json({ error: "Student request is too large." }, { status: 413 });
  let bodyText: string;
  try { bodyText = await request.text(); } catch { return NextResponse.json({ error: "Send a valid student form." }, { status: 400 }); }
  if (Buffer.byteLength(bodyText, "utf8") > 32_768) return NextResponse.json({ error: "Student request is too large." }, { status: 413 });
  let rawBody: unknown;
  try { rawBody = JSON.parse(bodyText); } catch { return NextResponse.json({ error: "Send a valid student form." }, { status: 400 }); }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the student fields." }, { status: 400 });

  const payload = parsed.data;
  const today = accraDateKey();
  if ((payload.action === "create-student" || payload.action === "update-student") && payload.dateOfBirth && payload.dateOfBirth > today) {
    return NextResponse.json({ error: "Date of birth cannot be in the future." }, { status: 400 });
  }

  if (payload.action === "save-consent" && !payload.clearConsent && payload.consentCollectedAt && payload.consentCollectedAt > today) {
    return NextResponse.json({ error: "The consent collection date cannot be in the future." }, { status: 400 });
  }

  const normalizedGuardianPhones = payload.action === "create-student"
    ? payload.guardians.map((guardian) => normalizeGhanaPhone(guardian.phone))
    : [];

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new Error("SCHOOL_ACCESS_PAUSED");

      switch (payload.action) {
        case "search-students": {
          const where = {
            schoolId: context.schoolId,
            ...(payload.query ? { OR: [
              { fullName: { contains: payload.query, mode: "insensitive" as const } },
              { admissionNumber: { contains: payload.query, mode: "insensitive" as const } },
            ] } : {}),
          };
          const [students, totalStudents] = await Promise.all([
            tx.student.findMany({
              where,
              orderBy: { createdAt: "desc" },
              take: 100,
              include: studentDirectoryInclude,
            }),
            tx.student.count({ where }),
          ]);
          return { students, totalStudents };
        }
        case "create-student": {
          const [schoolClass, academicYear] = await Promise.all([
            tx.schoolClass.findFirst({ where: { id: payload.classId, schoolId: context.schoolId, isActive: true } }),
            tx.academicYear.findFirst({ where: { id: payload.academicYearId, schoolId: context.schoolId, status: "ACTIVE" } }),
          ]);
          if (!schoolClass || !academicYear) throw new Error("Choose an active class and active academic year from this school.");
          const yearStartsOn = academicYear.startsOn.toISOString().slice(0, 10);
          const yearEndsOn = academicYear.endsOn.toISOString().slice(0, 10);
          if (payload.startsOn < yearStartsOn || payload.startsOn > yearEndsOn) throw new Error("Enrollment date must fall within the active academic year.");

          const student = await tx.student.create({
            data: {
              schoolId: context.schoolId,
              admissionNumber: payload.admissionNumber,
              fullName: payload.fullName,
              dateOfBirth: payload.dateOfBirth ? dateAtUtcMidnight(payload.dateOfBirth) : null,
              gender: payload.gender,
              status: "ACTIVE",
            },
          });
          await tx.studentEnrollment.create({
            data: {
              schoolId: context.schoolId,
              studentId: student.id,
              classId: schoolClass.id,
              academicYearId: academicYear.id,
              startsOn: dateAtUtcMidnight(payload.startsOn),
              status: "ACTIVE",
              isCurrent: true,
            },
          });

          for (const [index, guardian] of payload.guardians.entries()) {
            const parentProfileId = await ensureParentProfile(tx, context.schoolId, guardian, normalizedGuardianPhones[index]!);
            await tx.studentGuardian.create({
              data: {
                schoolId: context.schoolId,
                studentId: student.id,
                parentProfileId,
                relationship: guardian.relationship,
                isPrimary: guardian.isPrimary,
              },
            });
          }

          await writeAudit(tx, context.schoolId, context.userId, "STUDENT_CREATED", student.id, { source: "student_management", guardiansLinked: payload.guardians.length });
          return { message: "Student record created." };
        }
        case "update-student": {
          const update = await tx.student.updateMany({
            where: { id: payload.studentId, schoolId: context.schoolId },
            data: {
              admissionNumber: payload.admissionNumber,
              fullName: payload.fullName,
              dateOfBirth: payload.dateOfBirth ? dateAtUtcMidnight(payload.dateOfBirth) : null,
              gender: payload.gender,
            },
          });
          if (!update.count) throw new Error("STUDENT_NOT_FOUND");
          await writeAudit(tx, context.schoolId, context.userId, "STUDENT_PROFILE_UPDATED", payload.studentId);
          return { message: "Student profile updated." };
        }
        case "set-student-status": {
          const student = await tx.student.findFirst({ where: { id: payload.studentId, schoolId: context.schoolId }, select: { id: true, status: true } });
          if (!student) throw new Error("STUDENT_NOT_FOUND");
          if (student.status !== payload.status) {
            await tx.student.update({ where: { id: student.id }, data: { status: payload.status } });
            await tx.studentEnrollment.updateMany({
              where: { schoolId: context.schoolId, studentId: student.id, status: "ACTIVE", isCurrent: true },
              data: { status: "WITHDRAWN", isCurrent: false, endsOn: dateOnlyUtc(today) },
            });
            await writeAudit(tx, context.schoolId, context.userId, payload.status === "LEFT" ? "STUDENT_MARKED_LEFT" : "STUDENT_ARCHIVED", student.id);
          }
          return { message: payload.status === "LEFT" ? "Student marked as left; historical records are retained." : "Student archived; historical records are retained." };
        }
        case "save-guardian": {
          const student = await tx.student.findFirst({ where: { id: payload.studentId, schoolId: context.schoolId }, select: { id: true, fullName: true } });
          if (!student) throw new Error("STUDENT_NOT_FOUND");
          let phoneE164: string;
          try { phoneE164 = normalizeGhanaPhone(payload.phone); }
          catch (error) { throw new Error(error instanceof Error ? error.message : "Enter a valid Ghana phone number for the guardian."); }

          const links = await tx.studentGuardian.findMany({
            where: { schoolId: context.schoolId, studentId: student.id },
            select: { id: true, parentProfileId: true, isPrimary: true },
            orderBy: { id: "asc" },
          });
          const currentLink = payload.guardianId ? links.find((link) => link.id === payload.guardianId) : undefined;
          if (payload.guardianId && !currentLink) throw new Error("GUARDIAN_NOT_FOUND");
          if (!currentLink && links.length >= 4) throw new Error("GUARDIAN_LIMIT");

          // The phone number identifies the guardian account, so reusing it re-points the
          // link at that account instead of creating a duplicate person.
          const parentProfileId = await ensureParentProfile(tx, context.schoolId, {
            fullName: payload.fullName,
            phone: payload.phone,
            email: payload.email || null,
            relationship: payload.relationship,
            isPrimary: payload.isPrimary,
          }, phoneE164);

          // A guardian account can only be linked to a child once: re-saving the same
          // phone number updates the existing link instead of tripping the unique index.
          const duplicateLink = await tx.studentGuardian.findFirst({
            where: { schoolId: context.schoolId, studentId: student.id, parentProfileId },
            select: { id: true },
          });
          if (duplicateLink && duplicateLink.id !== currentLink?.id) {
            await tx.studentGuardian.update({
              where: { id: duplicateLink.id },
              data: { relationship: payload.relationship, isPrimary: payload.isPrimary || links.length === 1 },
            });
            await writeAudit(tx, context.schoolId, context.userId, "GUARDIAN_LINK_UPDATED", student.id, {
              source: "student_management",
              guardianId: duplicateLink.id,
              mergedDuplicate: true,
            });
            return { message: "That phone number already belongs to a linked guardian of this student, so the existing contact was updated instead of adding a duplicate." };
          }

          const profile = await tx.parentProfile.findUnique({ where: { id: parentProfileId }, select: { membershipId: true } });
          const membership = profile ? await tx.schoolMembership.findUnique({
            where: { id: profile.membershipId },
            select: { userId: true, user: { select: { fullName: true, email: true } } },
          }) : null;
          if (membership) {
            const sharedAccount = (await tx.schoolMembership.count({ where: { userId: membership.userId } })) > 1;
            const accountChanged = membership.user.fullName !== payload.fullName || (membership.user.email ?? "") !== (payload.email || "");
            if (sharedAccount && accountChanged) throw new Error("GUARDIAN_SHARED_ACCOUNT");
            if (!sharedAccount && accountChanged) {
              if (payload.email) {
                const emailOwner = await tx.user.findUnique({ where: { email: payload.email }, select: { id: true } });
                if (emailOwner && emailOwner.id !== membership.userId) throw new Error("GUARDIAN_CONTACT_CONFLICT");
              }
              await tx.user.update({ where: { id: membership.userId }, data: { fullName: payload.fullName, email: payload.email || null } });
            }
          }

          const isPrimary = payload.isPrimary || links.length === 0;
          if (isPrimary) {
            await tx.studentGuardian.updateMany({
              where: { schoolId: context.schoolId, studentId: student.id, ...(currentLink ? { id: { not: currentLink.id } } : {}) },
              data: { isPrimary: false },
            });
          }

          let guardianId: string;
          if (currentLink) {
            await tx.studentGuardian.update({
              where: { id: currentLink.id },
              data: { parentProfileId, relationship: payload.relationship, isPrimary },
            });
            guardianId = currentLink.id;
          } else {
            const created = await tx.studentGuardian.create({
              data: { schoolId: context.schoolId, studentId: student.id, parentProfileId, relationship: payload.relationship, isPrimary },
            });
            guardianId = created.id;
          }

          await writeAudit(tx, context.schoolId, context.userId, currentLink ? "GUARDIAN_LINK_UPDATED" : "GUARDIAN_LINK_ADDED", student.id, {
            source: "student_management",
            guardianId,
            isPrimary,
            linkedExistingAccount: currentLink?.parentProfileId !== parentProfileId,
          });
          return {
            message: isPrimary && !payload.isPrimary
              ? `Guardian saved and set as the primary contact because ${student.fullName} had no primary contact.`
              : currentLink ? "Guardian contact updated." : "Guardian contact added.",
          };
        }
        case "remove-guardian": {
          const link = await tx.studentGuardian.findFirst({
            where: { id: payload.guardianId, schoolId: context.schoolId, studentId: payload.studentId },
            select: { id: true, isPrimary: true },
          });
          if (!link) throw new Error("GUARDIAN_NOT_FOUND");
          const remaining = await tx.studentGuardian.count({ where: { schoolId: context.schoolId, studentId: payload.studentId, id: { not: link.id } } });
          // Only this student's link is removed: the guardian account, their other children,
          // and every historical record stay untouched.
          await tx.studentGuardian.delete({ where: { id: link.id } });
          await writeAudit(tx, context.schoolId, context.userId, "GUARDIAN_LINK_REMOVED", payload.studentId, {
            source: "student_management",
            guardianId: link.id,
            removedPrimary: link.isPrimary,
            remainingGuardians: remaining,
          });
          return {
            message: link.isPrimary && remaining
              ? `Guardian unlinked. ${remaining} guardian${remaining === 1 ? "" : "s"} still ${remaining === 1 ? "is" : "are"} linked, but no primary contact is set — choose one before the next term.`
              : "Guardian unlinked from this student. The account and its history remain in the school records.",
          };
        }
        case "save-consent": {
          const student = await tx.student.findFirst({ where: { id: payload.studentId, schoolId: context.schoolId }, select: { id: true } });
          if (!student) throw new Error("STUDENT_NOT_FOUND");
          if (payload.clearConsent) {
            await tx.student.update({
              where: { id: student.id },
              data: { consentMethod: null, consentCollectedAt: null, consentReference: null, consentByMembershipId: null },
            });
            await writeAudit(tx, context.schoolId, context.userId, "STUDENT_CONSENT_CLEARED", student.id);
            return { message: "Consent record cleared. This student now shows as having no recorded guardian consent." };
          }
          const reference = payload.consentReference.trim();
          if (reference.length > 0 && reference.length < 2) throw new Error("GUARDIAN_CONSENT_REFERENCE");
          if (!payload.consentMethod || !payload.consentCollectedAt) throw new Error("Choose how consent was collected and the date it was collected.");
          await tx.student.update({
            where: { id: student.id },
            data: {
              consentMethod: payload.consentMethod,
              consentCollectedAt: dateAtUtcMidnight(payload.consentCollectedAt),
              consentReference: reference || null,
              consentByMembershipId: context.membershipId,
            },
          });
          await writeAudit(tx, context.schoolId, context.userId, "STUDENT_CONSENT_RECORDED", student.id, {
            source: "student_management",
            consentMethod: payload.consentMethod,
            consentCollectedAt: payload.consentCollectedAt,
          });
          return { message: "Guardian consent recorded for this student." };
        }
      }
    });
    return NextResponse.json(result, { status: payload.action === "create-student" ? 201 : 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Student record could not be saved.";
    if (message === "SCHOOL_ACCESS_PAUSED") return NextResponse.json({ error: "This school workspace is suspended." }, { status: 403 });
    if (message === "GUARDIAN_CONTACT_CONFLICT") return NextResponse.json({ error: "A guardian contact conflicts with an existing account. Verify the phone/email with the school administrator before linking." }, { status: 409 });
    if (message === "STUDENT_NOT_FOUND") return NextResponse.json({ error: "Student record not found in this school." }, { status: 404 });
    if (message === "GUARDIAN_NOT_FOUND") return NextResponse.json({ error: "That guardian link no longer exists on this student. Reload the page and try again." }, { status: 404 });
    if (message === "GUARDIAN_LIMIT") return NextResponse.json({ error: "A student can have up to four guardian contacts. Remove one before adding another." }, { status: 409 });
    if (message === "GUARDIAN_SHARED_ACCOUNT") return NextResponse.json({ error: "This guardian account is shared with another school workspace, so the name or email cannot be changed here. Update the relationship or primary contact, or ask support." }, { status: 409 });
    if (message === "GUARDIAN_CONSENT_REFERENCE") return NextResponse.json({ error: "A consent reference needs at least 2 characters. Leave it blank if you have no form number." }, { status: 400 });
    if (isUniqueConflict(error)) return NextResponse.json({ error: "A student, guardian, or admission number with those details already exists in this school." }, { status: 409 });
    // Only this route's own validation messages may be repeated to the caller. A Prisma
    // error quotes the source lines around the failing call, so it both leaks file paths
    // and matches this pattern with the very text it quotes — which is why the conflict
    // check above has to come first and why database errors are excluded here.
    if (!isDatabaseError(error) && /choose an active class|enrollment date must fall/i.test(message)) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    console.error("Student management mutation failed.", message);
    return NextResponse.json({ error: "Student record could not be saved. Try again or contact support." }, { status: 500 });
  }
}
