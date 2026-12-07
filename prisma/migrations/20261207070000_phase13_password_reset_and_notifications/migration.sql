-- Phase 13: self-service password recovery, and a record of what the app asked to be sent.
--
-- Both tables are account-level and deliberately sit outside the tenant_scope
-- policies, following "User", "OtpChallenge" and "RateLimitBucket" before them:
-- they belong to a person rather than to a school, and a recovery request arrives
-- from somebody who is signed in to no workspace at all. The narrowing happens in
-- the application and in the data itself:
--
--   * a reset token is stored only as a SHA-256 digest, so reading this table
--     does not hand anybody a working link;
--   * a token is single-use, expires, and is revoked when a newer one is issued —
--     the partial unique index below makes "one outstanding token per person" a
--     database invariant rather than a convention;
--   * the outbox is written by the app and read only through the platform-admin
--     screen, because a queued message can contain a recovery link.

CREATE TABLE "PasswordResetToken" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "requestKeyHash" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PasswordResetToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PasswordResetToken_expires_after_creation" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "PasswordResetToken_consumed_after_creation" CHECK ("consumedAt" IS NULL OR "consumedAt" >= "createdAt"),
  CONSTRAINT "PasswordResetToken_revoked_after_creation" CHECK ("revokedAt" IS NULL OR "revokedAt" >= "createdAt"),
  CONSTRAINT "PasswordResetToken_single_use" CHECK ("consumedAt" IS NULL OR "revokedAt" IS NULL)
);

CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");
CREATE INDEX "PasswordResetToken_userId_createdAt_idx" ON "PasswordResetToken"("userId", "createdAt");
CREATE INDEX "PasswordResetToken_expiresAt_consumedAt_idx" ON "PasswordResetToken"("expiresAt", "consumedAt");
CREATE UNIQUE INDEX "PasswordResetToken_one_outstanding_per_user" ON "PasswordResetToken"("userId")
  WHERE "consumedAt" IS NULL AND "revokedAt" IS NULL;

CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL', 'SMS', 'WHATSAPP');
CREATE TYPE "NotificationStatus" AS ENUM ('RECORDED', 'SENT', 'FAILED');

CREATE TABLE "NotificationOutbox" (
  "id" UUID NOT NULL,
  "userId" UUID,
  "channel" "NotificationChannel" NOT NULL,
  "kind" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "subject" TEXT,
  "body" TEXT NOT NULL,
  "link" TEXT,
  "status" "NotificationStatus" NOT NULL DEFAULT 'RECORDED',
  "provider" TEXT NOT NULL DEFAULT 'record-only',
  "providerReference" TEXT,
  "failureReason" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NotificationOutbox_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "NotificationOutbox_recipient_present" CHECK (length(btrim("recipient")) > 0),
  CONSTRAINT "NotificationOutbox_sent_only_when_sent" CHECK (("sentAt" IS NULL) = ("status" <> 'SENT')),
  CONSTRAINT "NotificationOutbox_failure_explained" CHECK ("status" <> 'FAILED' OR length(btrim(coalesce("failureReason", ''))) > 0)
);

CREATE INDEX "NotificationOutbox_status_createdAt_idx" ON "NotificationOutbox"("status", "createdAt");
CREATE INDEX "NotificationOutbox_kind_createdAt_idx" ON "NotificationOutbox"("kind", "createdAt");
CREATE INDEX "NotificationOutbox_userId_createdAt_idx" ON "NotificationOutbox"("userId", "createdAt");
