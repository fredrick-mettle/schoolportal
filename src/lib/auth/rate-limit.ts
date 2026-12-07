import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const LOCK_MS = 15 * 60 * 1000;

/**
 * A wider ceiling for keys that count *sources* rather than accounts.
 *
 * Eight attempts is right for one address or one token, but a whole school office
 * behind one NAT, or a mobile network, shares a single egress address — so eight
 * requests from one IP in fifteen minutes is ordinary traffic, and locking it
 * would deny the people it was meant to protect. Callers that throttle a source
 * pass this instead; both the check and the record must use the same number, or
 * the stricter one wins through `blockedUntil`.
 */
export const MAX_SOURCE_ATTEMPTS = 40;

type BucketRow = { attempts: number; windowStartedAt: Date; blockedUntil: Date | null };

function hashKey(key: string) {
  return createHash("sha256").update(key.trim().toLowerCase()).digest("hex");
}

export async function isRateLimited(key: string, maxAttempts = MAX_ATTEMPTS): Promise<boolean> {
  const keyHash = hashKey(key);
  const bucket = await prisma.rateLimitBucket.findUnique({ where: { keyHash } }) as BucketRow | null;
  if (!bucket) return false;

  const now = new Date();
  if (bucket.blockedUntil && bucket.blockedUntil > now) return true;
  if (now.getTime() - bucket.windowStartedAt.getTime() >= WINDOW_MS) {
    await prisma.rateLimitBucket.update({
      where: { keyHash },
      data: { attempts: 0, blockedUntil: null, windowStartedAt: now },
    });
    return false;
  }
  return bucket.attempts >= maxAttempts;
}

export async function recordFailedAttempt(key: string, maxAttempts = MAX_ATTEMPTS): Promise<void> {
  const keyHash = hashKey(key);
  const now = new Date();
  const resetAt = new Date(now.getTime() - WINDOW_MS);
  const blockedUntil = new Date(now.getTime() + LOCK_MS);
  await prisma.$queryRaw<BucketRow[]>`
    INSERT INTO "RateLimitBucket" ("id", "keyHash", "attempts", "windowStartedAt", "blockedUntil", "updatedAt")
    VALUES (${randomUUID()}, ${keyHash}, 1, ${now}, NULL, ${now})
    ON CONFLICT ("keyHash") DO UPDATE SET
      "attempts" = CASE
        WHEN "RateLimitBucket"."windowStartedAt" <= ${resetAt} THEN 1
        ELSE "RateLimitBucket"."attempts" + 1
      END,
      "windowStartedAt" = CASE
        WHEN "RateLimitBucket"."windowStartedAt" <= ${resetAt} THEN ${now}
        ELSE "RateLimitBucket"."windowStartedAt"
      END,
      "blockedUntil" = CASE
        WHEN "RateLimitBucket"."windowStartedAt" <= ${resetAt} THEN NULL
        WHEN "RateLimitBucket"."attempts" + 1 >= ${maxAttempts} THEN ${blockedUntil}
        ELSE "RateLimitBucket"."blockedUntil"
      END,
      "updatedAt" = ${now}
    RETURNING "attempts", "windowStartedAt", "blockedUntil"
  `;
}

export async function clearFailedAttempts(key: string): Promise<void> {
  await prisma.rateLimitBucket.deleteMany({ where: { keyHash: hashKey(key) } });
}
