import { compare, hash } from "bcryptjs";
import {
  RESET_TOKEN_TTL_MINUTES,
  generateResetToken,
  hashResetToken,
  maskEmailAddress,
  passwordResetLink,
  resetLinkIsAbsolute,
  resetTokenExpiresAt,
} from "@/lib/auth/reset-token";
import { clearFailedAttempts } from "@/lib/auth/rate-limit";
import { prisma } from "@/lib/db/prisma";
import { deliverNotification } from "@/lib/notify/delivery";
import type { DeliveryOutcome } from "@/lib/notify/provider";
import { withAuthLookup, withTenantContext } from "@/lib/tenancy/context";

/**
 * Password recovery: ask for a link, then exchange it for a new password.
 *
 * Until now the only way into an account whose password was unknown was for an
 * administrator to create a *new* one — `POST /api/account/password` changes a
 * password you already know, and `mustChangePassword` only forces that change at
 * first sign-in. Nobody could recover an existing account.
 *
 * How this works, and the choices behind it:
 *
 * - **No account enumeration.** A request for an address that does not exist, is
 *   disabled, or has never had a password (an invited guardian, say) produces the
 *   same result as one that does: nothing is written, and the route answers with
 *   the same generic message. Timing still differs slightly, which is the usual
 *   limit of this defence and is why the route throttles by address.
 * - **The link never comes back in the response.** It is generated here, recorded
 *   in the notification outbox, and dropped. A caller who can reach the endpoint
 *   cannot harvest links for other people's addresses.
 * - **Delivery is honest.** With no provider configured — the default — nothing is
 *   sent: the message is `RECORDED` in the outbox for an operator to hand over.
 *   See `src/lib/notify/provider.ts`.
 * - **Tokens are digests, single-use, and short-lived.** Only a SHA-256 hash is
 *   stored; consuming one revokes the rest; the database keeps "one outstanding
 *   token per person" as an invariant.
 * - **An old password cannot be reused**, matching the first-login change.
 * - **Recovery clears the sign-in throttle** for that address, so somebody who
 *   was locked out by guessing can actually get back in.
 * - **Audit entries are written per school afterwards, best-effort.** A person can
 *   belong to more than one workspace, and each entry needs its own tenant
 *   transaction, so they cannot share the transaction that changes the password.
 *   A failure to write one is logged loudly and does not undo a completed reset:
 *   stranding somebody half-recovered is the worse outcome. Accounts with no
 *   school membership (a Super Admin) are recorded in the platform log instead.
 */

export const RESET_PASSWORD_BCRYPT_COST = 12;

export interface ResetRequestResult {
  /** Whether a token was issued. Deliberately never reflected in the HTTP response. */
  issued: boolean;
  delivery: DeliveryOutcome | null;
}

export type ResetTokenState = "valid" | "expired" | "used" | "unknown";

export interface ResetTokenInspection {
  state: ResetTokenState;
  /** Part of the address, so the person knows which account the link is for. */
  emailHint: string | null;
  expiresAt: string | null;
  ttlMinutes: number;
}

export type ResetConfirmResult = { ok: true; email: string } | { ok: false; reason: "invalid" | "unchanged" | "conflict" };

type AuditDetails = Record<string, string | number | boolean>;

/** The message an email provider would send. Plain text, no tracking, no marketing. */
export function resetMessageBody(fullName: string, link: string, absolute: boolean, ttlMinutes = RESET_TOKEN_TTL_MINUTES) {
  return [
    `${fullName},`,
    "",
    `Somebody asked to reset the password for this SchoolDesk account. Choose a new one within ${ttlMinutes} minutes:`,
    "",
    link,
    "",
    absolute
      ? "If this was not you, tell your school administrator. Nothing changes unless that link is opened, and opening it does not sign anybody in."
      : "This deployment has no messaging provider connected, so this link was recorded for an operator to pass on rather than sent. Open it on your own school's SchoolDesk address. If this was not you, tell your school administrator: nothing changes unless the link is used.",
    "",
    "— SchoolDesk",
  ].join("\n");
}

/**
 * Issues a recovery token for an address, if that address can have one.
 * Returns whether a token was issued; the caller must answer the same way either
 * way.
 */
export async function requestPasswordReset(email: string): Promise<ResetRequestResult> {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, fullName: true, email: true, status: true, passwordHash: true },
  });

  // An account that was invited but never given a password has nothing to reset:
  // its administrator sets an initial password instead, as before.
  if (!user || !user.email || user.status !== "ACTIVE" || !user.passwordHash) {
    return { issued: false, delivery: null };
  }

  const token = generateResetToken();
  const now = new Date();
  const expiresAt = resetTokenExpiresAt(now);

  // Revoking first is not tidiness: the partial unique index allows one
  // outstanding token per person, so an insert without this would fail.
  await prisma.$transaction([
    prisma.passwordResetToken.updateMany({
      where: { userId: user.id, consumedAt: null, revokedAt: null },
      data: { revokedAt: now },
    }),
    prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashResetToken(token), expiresAt, requestKeyHash: hashResetToken(user.email) },
    }),
  ]);

  const absolute = resetLinkIsAbsolute();
  const link = passwordResetLink(token);
  const { outcome } = await deliverNotification({
    channel: "EMAIL",
    kind: "PASSWORD_RESET",
    recipient: user.email,
    userId: user.id,
    subject: "Reset your SchoolDesk password",
    body: resetMessageBody(user.fullName, link, absolute),
    link,
  });

  await auditAccountEvent(user.id, "PASSWORD_RESET_REQUESTED", null, {
    channel: "EMAIL",
    provider: outcome.provider,
    deliveryStatus: outcome.status,
    expiresAt: expiresAt.toISOString(),
    linkAbsolute: absolute,
  });

  return { issued: true, delivery: outcome };
}

/** Reads a token the way the reset screen needs to, without consuming it. */
export async function inspectResetToken(token: string): Promise<ResetTokenInspection> {
  const unknown: ResetTokenInspection = { state: "unknown", emailHint: null, expiresAt: null, ttlMinutes: RESET_TOKEN_TTL_MINUTES };

  const row = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashResetToken(token) },
    select: {
      expiresAt: true,
      consumedAt: true,
      revokedAt: true,
      user: { select: { email: true, status: true, passwordHash: true } },
    },
  });

  // A disabled account, or one with no password, is reported the same as a token
  // that never existed: the confirm step refuses it either way.
  if (!row || !row.user || !row.user.email || row.user.status !== "ACTIVE" || !row.user.passwordHash) return unknown;

  if (row.consumedAt || row.revokedAt) return { ...unknown, state: "used", emailHint: maskEmailAddress(row.user.email) };
  if (row.expiresAt.getTime() <= Date.now()) return { ...unknown, state: "expired", emailHint: maskEmailAddress(row.user.email) };

  return { state: "valid", emailHint: maskEmailAddress(row.user.email), expiresAt: row.expiresAt.toISOString(), ttlMinutes: RESET_TOKEN_TTL_MINUTES };
}

/** Exchanges a token for a new password. Everything about it is single-use. */
export async function confirmPasswordReset(input: { token: string; password: string }): Promise<ResetConfirmResult> {
  const row = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashResetToken(input.token) },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      consumedAt: true,
      revokedAt: true,
      user: { select: { id: true, email: true, status: true, passwordHash: true } },
    },
  });

  const now = new Date();
  if (
    !row ||
    !row.user?.email ||
    !row.user.passwordHash ||
    row.user.status !== "ACTIVE" ||
    row.consumedAt ||
    row.revokedAt ||
    row.expiresAt.getTime() <= now.getTime()
  ) {
    return { ok: false, reason: "invalid" };
  }

  if (await compare(input.password, row.user.passwordHash)) return { ok: false, reason: "unchanged" };

  const passwordHash = await hash(input.password, RESET_PASSWORD_BCRYPT_COST);
  const email = row.user.email;
  const previousHash = row.user.passwordHash;

  const changed = await prisma.$transaction(async (tx) => {
    // Guarded the way the first-login change is: if the stored hash moved under
    // us, somebody else changed this account and the reset must not overwrite it.
    const updated = await tx.$executeRaw`
      UPDATE "User"
      SET "passwordHash" = ${passwordHash}, "mustChangePassword" = false, "updatedAt" = ${now}
      WHERE "id" = ${row.userId}::uuid
        AND "status" = 'ACTIVE'
        AND "passwordHash" = ${previousHash}
    `;
    if (updated !== 1) return false;

    await tx.passwordResetToken.update({ where: { id: row.id }, data: { consumedAt: now } });
    await tx.passwordResetToken.updateMany({
      where: { userId: row.userId, id: { not: row.id }, consumedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    return true;
  });

  if (!changed) return { ok: false, reason: "conflict" };

  try {
    await clearFailedAttempts(`login:${email.toLowerCase()}`);
  } catch (error) {
    console.error("Could not clear the sign-in throttle after a password reset.", error instanceof Error ? error.message : "Unknown error");
  }

  await auditAccountEvent(row.userId, "PASSWORD_RESET_COMPLETED", row.userId, {
    channel: "EMAIL",
    mustChangePasswordCleared: true,
  });

  return { ok: true, email };
}

/**
 * Writes an account-level event into every workspace the person belongs to, or
 * into the platform log when they belong to none. Best-effort: see the header.
 */
async function auditAccountEvent(userId: string, action: string, actorUserId: string | null, details: AuditDetails): Promise<void> {
  try {
    const memberships = await withAuthLookup<Array<{ schoolId: string }>>(userId, (tx) =>
      tx.schoolMembership.findMany({
        where: { userId, status: "ACTIVE" },
        select: { schoolId: true },
      }) as Promise<Array<{ schoolId: string }>>,
    );
    const schoolIds = [...new Set(memberships.map((membership) => membership.schoolId))];

    for (const schoolId of schoolIds) {
      await withTenantContext(schoolId, (tx) =>
        tx.schoolAuditLog.create({
          data: { schoolId, actorUserId, action, entityType: "User", entityId: userId, details },
        }),
      );
    }

    if (schoolIds.length === 0) {
      await prisma.platformAuditLog.create({
        data: { actorUserId, action, entityType: "User", entityId: userId, details },
      });
    }
  } catch (error) {
    console.error(`Could not record ${action} in the audit trail.`, error instanceof Error ? error.message : "Unknown error");
  }
}
