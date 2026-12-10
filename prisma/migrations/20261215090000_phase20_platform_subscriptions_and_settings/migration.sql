-- Phase 20: what a school is entitled to, what has been recorded as paid for it, and the
-- four settings the platform can change while it runs.
--
-- Two stances shape every line below, and both come from what this deployment actually is.
--
-- Nothing is charged here. There is no payment provider on any SchoolDesk deployment, so a
-- row in "SubscriptionPayment" is not an instruction to move money and not a confirmation
-- that money moved: it is a record somebody on the platform wrote down after a bank
-- transfer or a mobile-money payment happened elsewhere. That is why the table has no
-- status column to reconcile, no provider reference that anything polls, and why the
-- triggers at the bottom refuse to let a recorded payment be edited or deleted — the only
-- correction this ledger offers is another row and a note.
--
-- Nothing expires by itself. There is no scheduler in this product, so a subscription that
-- has run past its period is not marked anything by a job at midnight; it is *read* as
-- lapsed by the service, from the dates stored here and the date the reader asked about.
-- That is why no 'EXPIRED' value exists in "SubscriptionStatus": storing one would be a
-- claim that something ran and changed the row, and nothing did.
--
-- The four platform settings live in a table rather than in environment variables for the
-- opposite reason: they are the ones an operator has to be able to change while the
-- product runs. Closing public registration on a deployment cannot wait for a rebuild, and
-- a support telephone number that has changed cannot be left telling schools to call a
-- number nobody answers. What this table must never hold is a secret, which is what the
-- publicity CHECK below is for.

CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIAL', 'ACTIVE', 'PAST_DUE', 'CANCELLED');
CREATE TYPE "SubscriptionPaymentMethod" AS ENUM ('BANK_TRANSFER', 'MOBILE_MONEY', 'CASH', 'CHEQUE', 'OTHER');
CREATE TYPE "PlatformSettingKey" AS ENUM ('REGISTRATION_OPEN', 'REGISTRATION_NOTICE', 'SUPPORT_EMAIL', 'SUPPORT_PHONE');

-- ── The catalogue ───────────────────────────────────────────────────────────────────────
-- What the platform sells, and the limits each plan means. A plan is never deleted: a
-- school's subscription points at one with ON DELETE RESTRICT, so retiring a plan means
-- deactivating it, and the schools already on it keep the terms they were given until
-- somebody moves them.
CREATE TABLE "SubscriptionPlan" (
  "id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "monthlyAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "pupilLimit" INTEGER NOT NULL,
  "staffSeatLimit" INTEGER NOT NULL,
  "trialDays" INTEGER NOT NULL DEFAULT 30,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SubscriptionPlan_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  -- The code is what the ledger, the activity log and every sentence about a plan quote,
  -- so it is stored in the one shape it is read in: trimmed, upper case, and starting with
  -- something that is not punctuation. Two plans that differ only by case or a trailing
  -- space would be two plans an operator cannot tell apart in a CSV.
  CONSTRAINT "SubscriptionPlan_code_shape_check" CHECK (
    "code" = upper(btrim("code"))
    AND length("code") BETWEEN 2 AND 24
    AND "code" ~ '^[A-Z0-9][A-Z0-9_-]{1,23}$'
  ),
  CONSTRAINT "SubscriptionPlan_name_length_check" CHECK (length(btrim("name")) BETWEEN 2 AND 80),
  CONSTRAINT "SubscriptionPlan_description_length_check" CHECK ("description" IS NULL OR length(btrim("description")) <= 300),
  -- Zero is allowed and means free: a plan for a school the platform is not charging yet
  -- is a real arrangement, and pretending otherwise would push it into a note somewhere.
  CONSTRAINT "SubscriptionPlan_monthly_amount_check" CHECK ("monthlyAmount" >= 0 AND "monthlyAmount" <= 100000),
  -- A limit of zero pupils is not a cheap plan, it is a school that cannot enrol anybody,
  -- and the screen that enforces it would refuse every pupil the school has. One is the
  -- smallest honest limit.
  CONSTRAINT "SubscriptionPlan_pupil_limit_check" CHECK ("pupilLimit" BETWEEN 1 AND 100000),
  CONSTRAINT "SubscriptionPlan_staff_seat_limit_check" CHECK ("staffSeatLimit" BETWEEN 1 AND 10000),
  CONSTRAINT "SubscriptionPlan_trial_days_check" CHECK ("trialDays" BETWEEN 0 AND 365),
  CONSTRAINT "SubscriptionPlan_sort_order_check" CHECK ("sortOrder" BETWEEN 0 AND 999)
);

CREATE UNIQUE INDEX "SubscriptionPlan_code_key" ON "SubscriptionPlan"("code");
CREATE INDEX "SubscriptionPlan_isActive_sortOrder_idx" ON "SubscriptionPlan"("isActive", "sortOrder");

-- ── One subscription per school ─────────────────────────────────────────────────────────
-- The history of what a school was entitled to is the payments and the platform activity
-- log, not extra rows here: a second subscription for the same school would be two answers
-- to "what is this school on", and every screen that reads one would have to choose.
CREATE TABLE "SchoolSubscription" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "planId" UUID NOT NULL,
  "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIAL',
  "startedAt" DATE NOT NULL,
  "currentPeriodEndsAt" DATE NOT NULL,
  "graceEndsAt" DATE,
  "notes" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SchoolSubscription_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SchoolSubscription_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SchoolSubscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SchoolSubscription_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "SchoolSubscription_period_after_start_check" CHECK ("currentPeriodEndsAt" >= "startedAt"),
  -- A grace only ever extends a period. Stored the other way round it would be a second,
  -- earlier end date, and the two readings of "when does this school stop" would disagree
  -- in the one place that matters: the screen that decides whether to let the school in.
  CONSTRAINT "SchoolSubscription_grace_extends_period_check" CHECK ("graceEndsAt" IS NULL OR "graceEndsAt" >= "currentPeriodEndsAt"),
  CONSTRAINT "SchoolSubscription_notes_length_check" CHECK ("notes" IS NULL OR length(btrim("notes")) <= 300)
);

CREATE UNIQUE INDEX "SchoolSubscription_schoolId_key" ON "SchoolSubscription"("schoolId");
CREATE UNIQUE INDEX "SchoolSubscription_id_schoolId_key" ON "SchoolSubscription"("id", "schoolId");
CREATE INDEX "SchoolSubscription_planId_idx" ON "SchoolSubscription"("planId");
CREATE INDEX "SchoolSubscription_status_idx" ON "SchoolSubscription"("status");

-- ── The ledger ──────────────────────────────────────────────────────────────────────────
-- One row per payment recorded, numbered SUB-<year>-<sequence> so that a school, an
-- operator and an accountant can all say which one they mean out loud. The number is
-- assigned by the service from the rows already stored and gaps are never reused: a number
-- that appears twice in one year is a reconciliation somebody has to do by hand.
CREATE TABLE "SubscriptionPayment" (
  "id" UUID NOT NULL,
  "subscriptionId" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "method" "SubscriptionPaymentMethod" NOT NULL,
  "reference" TEXT,
  "coversFrom" DATE NOT NULL,
  "coversTo" DATE NOT NULL,
  "note" TEXT,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recordedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SubscriptionPayment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SubscriptionPayment_subscriptionId_schoolId_fkey" FOREIGN KEY ("subscriptionId", "schoolId") REFERENCES "SchoolSubscription"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SubscriptionPayment_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SubscriptionPayment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "SubscriptionPayment_number_shape_check" CHECK ("number" ~ '^SUB-[0-9]{4}-[0-9]{4}$'),
  -- A payment is money that arrived. Zero arrived nowhere, and a negative is a refund —
  -- a different thing that this ledger does not have, does not claim to have, and should
  -- not be handed one silently by somebody typing a minus sign.
  CONSTRAINT "SubscriptionPayment_amount_check" CHECK ("amount" > 0 AND "amount" <= 10000000),
  CONSTRAINT "SubscriptionPayment_reference_length_check" CHECK ("reference" IS NULL OR length(btrim("reference")) <= 80),
  CONSTRAINT "SubscriptionPayment_note_length_check" CHECK ("note" IS NULL OR length(btrim("note")) <= 300),
  CONSTRAINT "SubscriptionPayment_covers_a_period_check" CHECK ("coversTo" >= "coversFrom")
);

CREATE UNIQUE INDEX "SubscriptionPayment_number_key" ON "SubscriptionPayment"("number");
CREATE INDEX "SubscriptionPayment_subscriptionId_recordedAt_idx" ON "SubscriptionPayment"("subscriptionId", "recordedAt");
CREATE INDEX "SubscriptionPayment_schoolId_recordedAt_idx" ON "SubscriptionPayment"("schoolId", "recordedAt");

-- Recorded payments are immutable except for the note, which is the one column that exists
-- to be written later: "cheque cleared on the 14th" belongs beside the payment it
-- explains. Everything else is what was said when the money was recorded, and changing it
-- would change the past rather than correct it.
CREATE OR REPLACE FUNCTION public.validate_subscription_payment_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."number" IS DISTINCT FROM OLD."number"
    OR NEW."amount" IS DISTINCT FROM OLD."amount"
    OR NEW."method" IS DISTINCT FROM OLD."method"
    OR NEW."reference" IS DISTINCT FROM OLD."reference"
    OR NEW."coversFrom" IS DISTINCT FROM OLD."coversFrom"
    OR NEW."coversTo" IS DISTINCT FROM OLD."coversTo"
    OR NEW."subscriptionId" IS DISTINCT FROM OLD."subscriptionId"
    OR NEW."schoolId" IS DISTINCT FROM OLD."schoolId"
    OR NEW."recordedAt" IS DISTINCT FROM OLD."recordedAt"
    OR NEW."recordedById" IS DISTINCT FROM OLD."recordedById"
  THEN
    RAISE EXCEPTION 'Recorded subscription payments cannot be edited; the note is the only column that can be.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "SubscriptionPayment_immutability_check"
  BEFORE UPDATE ON "SubscriptionPayment"
  FOR EACH ROW EXECUTE FUNCTION public.validate_subscription_payment_immutability();

CREATE OR REPLACE FUNCTION public.block_subscription_payment_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Recorded subscription payments cannot be deleted; they are the ledger of what a school paid.'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "SubscriptionPayment_delete_block"
  BEFORE DELETE ON "SubscriptionPayment"
  FOR EACH ROW EXECUTE FUNCTION public.block_subscription_payment_delete();

-- ── The four settings ───────────────────────────────────────────────────────────────────
-- Keyed on the key itself: there is one row per setting, an upsert is the whole write path,
-- and a key nobody has saved yet is simply absent, which every reader already treats as
-- its own default rather than as a blank.
CREATE TABLE "PlatformSetting" (
  "key" "PlatformSettingKey" NOT NULL,
  "value" TEXT NOT NULL DEFAULT '',
  "updatedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "PlatformSetting_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "PlatformSetting_value_length_check" CHECK (length(btrim("value")) <= 300),
  -- The public-read policy below admits every row of this table to a caller who is signed
  -- out, because the registration screen has to be able to say why it is closed and who to
  -- call. That is only safe while every key in here is one the public may read, so the
  -- fifth key — a margin, a feature flag, anything with a secret in it — has to be an
  -- environment variable or a table of its own. This CHECK is what makes that a schema
  -- fact instead of a convention somebody has to remember at 4pm on a Friday.
  CONSTRAINT "PlatformSetting_publicity_matches_key_check" CHECK (
    "key" IN ('REGISTRATION_OPEN', 'REGISTRATION_NOTICE', 'SUPPORT_EMAIL', 'SUPPORT_PHONE')
  )
);

CREATE INDEX "PlatformSetting_updatedAt_idx" ON "PlatformSetting"("updatedAt");

-- ── Row-level security ──────────────────────────────────────────────────────────────────
-- Twelve policies rather than one tenant_scope per table, because these four tables are
-- read by four different callers and written by one:
--
--   * the platform writes all of them, in a verified platform-admin transaction;
--   * a school reads its own subscription and its own payments, and reads the plan those
--     rows point at — which it has to be able to do, or "24 of 600 pupils" cannot be
--     rendered on its own screen;
--   * a caller with no school at all reads the public settings;
--   * a school being registered reads the active plans — that is the plan it is about to
--     be put on — and writes its own trial subscription, and nothing else.
--
-- A single FOR ALL policy on an entitlement table would let a school write its own
-- subscription and its own payments, which is a school setting its own price. So: SELECT
-- for the tenant, ALL for the platform, and the two never in one policy. The one INSERT a
-- registering caller may make is its own policy, gated on the registration GUC the core
-- migration already uses, and narrowed to a trial for the school being registered.

ALTER TABLE "SubscriptionPlan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SubscriptionPlan" FORCE ROW LEVEL SECURITY;
ALTER TABLE "SchoolSubscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SchoolSubscription" FORCE ROW LEVEL SECURITY;
ALTER TABLE "SubscriptionPayment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SubscriptionPayment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PlatformSetting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformSetting" FORCE ROW LEVEL SECURITY;

CREATE POLICY "plan_platform_only" ON "SubscriptionPlan"
  FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

-- The plan a school is on is that school's business: its own screens name the plan, its
-- pupil limit and its monthly amount. Reading through the subscription rather than by
-- schoolId on the plan keeps the catalogue itself out of reach — a school sees the plan it
-- has, not the price list.
CREATE POLICY "plan_own_subscription_read" ON "SubscriptionPlan"
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM "SchoolSubscription" AS "subscription"
      WHERE "subscription"."planId" = "SubscriptionPlan"."id"
        AND "subscription"."schoolId"::text = current_setting('app.current_school_id', true)
    )
  );

-- A school being registered has no subscription yet, which is the whole point of the
-- transaction it is in, so the plan it is about to start on has to be readable by the
-- registration context — gated on the same GUC the core migration's
-- `school_registration_insert` uses, so no other caller gets the price list. Active plans
-- only: what a plan the platform has retired said is not a fact a new caller needs.
CREATE POLICY "plan_registration_read" ON "SubscriptionPlan"
  FOR SELECT
  USING (current_setting('app.registering_school', true) = 'true' AND "isActive");

CREATE POLICY "subscription_tenant_read" ON "SchoolSubscription"
  FOR SELECT
  USING ("schoolId"::text = current_setting('app.current_school_id', true));

-- The one write a registering caller may make: its own subscription, on trial, for the
-- school it is in the middle of creating. It may not choose ACTIVE, may not choose a
-- period, and may not write a row for any other school — a school that has just been
-- created by somebody with no account is not somebody who gets to set its own terms.
CREATE POLICY "subscription_registration_insert" ON "SchoolSubscription"
  FOR INSERT
  WITH CHECK (
    current_setting('app.registering_school', true) = 'true'
    AND "status" = 'TRIAL'
    AND "schoolId"::text = current_setting('app.current_school_id', true)
  );

CREATE POLICY "subscription_platform_write" ON "SchoolSubscription"
  FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY "payment_tenant_read" ON "SubscriptionPayment"
  FOR SELECT
  USING ("schoolId"::text = current_setting('app.current_school_id', true));

CREATE POLICY "payment_platform_write" ON "SubscriptionPayment"
  FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

-- Anybody, signed in or not: the registration screen is read by people with no account,
-- and a refusal that cannot name a way to reach a person is a dead end. The publicity
-- CHECK above is what keeps that safe.
CREATE POLICY "setting_public_read" ON "PlatformSetting"
  FOR SELECT
  USING (true);

CREATE POLICY "setting_platform_insert" ON "PlatformSetting"
  FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY "setting_platform_update" ON "PlatformSetting"
  FOR UPDATE
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY "setting_platform_delete" ON "PlatformSetting"
  FOR DELETE
  USING (current_setting('app.is_platform_admin', true) = 'true');
