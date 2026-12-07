import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

export type TransactionClient = Prisma.TransactionClient;

export async function withTenantContext<T>(
  schoolId: string,
  callback: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx: TransactionClient) => {
    await tx.$queryRaw`SELECT set_config('app.current_school_id', ${schoolId}, true)`;
    return callback(tx);
  }) as Promise<T>;
}

/** Restricted server-only lookup context used during credential authentication. */
export async function withAuthLookup<T>(userId: string, callback: (tx: TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx: TransactionClient) => {
    await tx.$queryRaw`SELECT set_config('app.auth_lookup', 'true', true)`;
    await tx.$queryRaw`SELECT set_config('app.auth_user_id', ${userId}, true)`;
    return callback(tx);
  }) as Promise<T>;
}

/**
 * Platform access is granted only after checking the global Super Admin grant.
 * The RLS context is transaction-local and cannot leak through the pool.
 */
export async function withPlatformContext<T>(
  userId: string,
  callback: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx: TransactionClient) => {
    const grant = await tx.platformRoleAssignment.findFirst({
      where: { userId, role: "SUPER_ADMIN" },
      select: { id: true },
    });
    if (!grant) throw new Error("Platform administrator access is required.");
    await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;
    return callback(tx);
  }) as Promise<T>;
}

/**
 * The single account-level message a signed-out caller may write back to.
 *
 * Password recovery runs with no tenant and no platform context, and the policies on
 * `NotificationOutbox` are deliberately blind to everything else for such a caller.
 * PostgreSQL applies the SELECT policies to an UPDATE too — a command has to see a
 * row to change it — so without this the delivery status of a reset mail could never
 * be recorded, and the update would match nothing at all. Naming the row in a
 * transaction-local GUC keeps the privilege as narrow as the write-back needs: this
 * caller still cannot enumerate the table, which is where every live reset link is.
 */
export async function withAccountMessageContext<T>(
  messageId: string,
  callback: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx: TransactionClient) => {
    await tx.$queryRaw`SELECT set_config('app.account_message_id', ${messageId}, true)`;
    return callback(tx);
  }) as Promise<T>;
}

export async function withSchoolRegistration<T>(
  callback: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx: TransactionClient) => {
    await tx.$queryRaw`SELECT set_config('app.registering_school', 'true', true)`;
    return callback(tx);
  }) as Promise<T>;
}
