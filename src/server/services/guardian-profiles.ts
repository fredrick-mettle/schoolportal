import type { TransactionClient } from "@/lib/tenancy/context";

/**
 * The guardian a caller described, after the route validated it.
 *
 * `phone` is whatever was typed; `phoneE164` is what identifies the account. The two
 * are passed separately because normalising a Ghana number can fail, and the caller has
 * already decided what to do about that before it gets here.
 */
export interface GuardianInput {
  fullName: string;
  phone: string;
  email: string | null;
  relationship: string;
  isPrimary: boolean;
}

/**
 * Finds the parent account behind a phone number, or creates an invited one, and
 * returns the `ParentProfile` to link a pupil to.
 *
 * This is the only place a guardian account comes into existence, and it is shared by
 * every path that links one: the pupil form, the guardian editor, and a bulk import.
 * One implementation matters because the rules are not obvious — a phone number that
 * already belongs to a member of staff is a conflict, not a new parent; an account that
 * has set a password is never silently re-pointed at a pupil; and an email address may
 * only be attached to the account that already owns it.
 *
 * Throws `GUARDIAN_CONTACT_CONFLICT` when the contact cannot be used. Callers decide
 * what that means to the person watching: a form shows one field, an import marks one
 * row and carries on with the next.
 */
export async function ensureParentProfile(
  tx: TransactionClient,
  schoolId: string,
  guardian: GuardianInput,
  phoneE164: string,
): Promise<string> {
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
