-- Phase 15: the messages a school sends, and the messages a school can see.
--
-- Until now `NotificationOutbox` held exactly one kind of row: a password reset
-- link, written for an account by a caller who was not signed in, belonging to no
-- workspace. Announcements and absence alerts are the opposite — they are a
-- school's business, about that school's pupils and staff, and a headteacher must
-- be able to read what their own school recorded without being able to read what
-- anybody else's did. So the outbox becomes a tenant table, and recovery keeps
-- working through policies that are explicitly about rows with no school at all.

-- 1) Announcements: who they are for, who published them, and when. -------------

CREATE TYPE "AnnouncementAudience" AS ENUM ('GUARDIANS', 'STAFF');

ALTER TABLE "Announcement"
  ADD COLUMN "audience" "AnnouncementAudience" NOT NULL DEFAULT 'GUARDIANS',
  ADD COLUMN "classId" UUID,
  ADD COLUMN "publishedByUserId" UUID;

ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_classId_schoolId_fkey"
  FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_publishedByUserId_fkey"
  FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Announcement_schoolId_classId_idx" ON "Announcement"("schoolId", "classId");

-- How many messages publishing this announcement recorded. Written in the same
-- transaction as the messages themselves and never updated afterwards, so it is a
-- cache of a fact that transaction knew exactly — and it keeps the messages screen
-- from counting outbox rows by reference prefix for every row on the page.
ALTER TABLE "Announcement" ADD COLUMN "messageCount" INTEGER NOT NULL DEFAULT 0;

-- A class narrows a guardian announcement to one register. It means nothing for
-- staff, who are not organised by class, so the combination is refused here rather
-- than explained later by a screen that has to render it.
ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_class_only_narrows_guardians"
  CHECK ("audience" <> 'STAFF' OR "classId" IS NULL);

-- The three states have to mean something: a published announcement has a date it
-- was published, and an archived one was published before it was withdrawn. A
-- draft has neither, and cannot be mistaken for a message anybody received.
ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_published_has_a_date"
  CHECK ("status" <> 'PUBLISHED' OR "publishedAt" IS NOT NULL);

ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_archived_was_published"
  CHECK ("status" <> 'ARCHIVED' OR "publishedAt" IS NOT NULL);

-- 2) The outbox gains a workspace and a dedupe key. -----------------------------

ALTER TABLE "NotificationOutbox"
  ADD COLUMN "schoolId" UUID,
  ADD COLUMN "reference" TEXT;

ALTER TABLE "NotificationOutbox" ADD CONSTRAINT "NotificationOutbox_schoolId_fkey"
  FOREIGN KEY ("schoolId") REFERENCES "School"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "NotificationOutbox_schoolId_createdAt_idx" ON "NotificationOutbox"("schoolId", "createdAt");

-- Recording the same alert twice is what a button pressed twice does, and a
-- guardian who receives the same message twice learns that the school's records
-- cannot be trusted. "One message per reference" is therefore a database
-- invariant rather than a check the service is trusted to perform: the caller
-- supplies a key that says what the message is *about* (this pupil's absence on
-- this day, this announcement to this contact) and a second attempt is a conflict
-- the service reports as "already recorded", not as a duplicate sent.
--
-- NULL for account-level messages, which have no natural key and are already
-- single-use by construction.
CREATE UNIQUE INDEX "NotificationOutbox_one_message_per_reference"
  ON "NotificationOutbox"("kind", "reference") WHERE "reference" IS NOT NULL;

-- 3) Row-level security. --------------------------------------------------------
--
-- Three kinds of caller touch this table, and each gets exactly the rows it has a
-- reason for:
--
--   a school, inside its own tenant transaction — its own messages, and only its
--     own, for reading, writing and updating;
--   a Super Admin, on the operator console — everything, because handing a
--     recorded message to a person is a platform task;
--   a signed-out caller recovering an account — the one school-less row it has just
--     recorded: it may write that row and update its delivery status, and it can
--     never read the rest of the table, which is where every live reset link lives.
--
-- The last one is why the account policies test that no tenant context is set,
-- rather than merely that the school does not match: a school transaction can
-- never produce an account-level row and can never alter one, whatever it puts in
-- `schoolId`, and a school can never read a reset link belonging to somebody
-- else's account — including a Super Admin's.
--
-- It is also why the account caller gets a SELECT policy at all. PostgreSQL applies
-- the SELECT policies to an UPDATE as well as its own, because a command has to be
-- able to see a row to change it, so a caller that can insert but not select can
-- never write a delivery status back: the update matches nothing, and the driver
-- reports a missing record in the middle of a password reset. The policy is scoped
-- to a single row id in a transaction-local GUC the application sets after
-- inserting, which is the narrowest thing that makes the write-back work.

ALTER TABLE "NotificationOutbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NotificationOutbox" FORCE ROW LEVEL SECURITY;

CREATE POLICY outbox_select_scope ON "NotificationOutbox" FOR SELECT
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );

CREATE POLICY outbox_tenant_insert ON "NotificationOutbox" FOR INSERT
  WITH CHECK (
    "schoolId" IS NOT NULL
    AND "schoolId"::text = current_setting('app.current_school_id', true)
  );

CREATE POLICY outbox_tenant_update ON "NotificationOutbox" FOR UPDATE
  USING (
    "schoolId" IS NOT NULL
    AND "schoolId"::text = current_setting('app.current_school_id', true)
  )
  WITH CHECK (
    "schoolId" IS NOT NULL
    AND "schoolId"::text = current_setting('app.current_school_id', true)
  );

CREATE POLICY outbox_account_insert ON "NotificationOutbox" FOR INSERT
  WITH CHECK (
    "schoolId" IS NULL
    AND current_setting('app.current_school_id', true) IS NULL
    AND current_setting('app.is_platform_admin', true) IS DISTINCT FROM 'true'
  );

-- The one row this caller recorded, and no other: `app.account_message_id` is set
-- transaction-locally by `withAccountMessageContext` around the delivery write-back.
CREATE POLICY outbox_account_select_own ON "NotificationOutbox" FOR SELECT
  USING (
    "schoolId" IS NULL
    AND current_setting('app.current_school_id', true) IS NULL
    AND current_setting('app.is_platform_admin', true) IS DISTINCT FROM 'true'
    AND "id"::text = current_setting('app.account_message_id', true)
  );

CREATE POLICY outbox_account_update ON "NotificationOutbox" FOR UPDATE
  USING (
    "schoolId" IS NULL
    AND current_setting('app.current_school_id', true) IS NULL
    AND current_setting('app.is_platform_admin', true) IS DISTINCT FROM 'true'
    AND "id"::text = current_setting('app.account_message_id', true)
  )
  WITH CHECK (
    "schoolId" IS NULL
    AND current_setting('app.current_school_id', true) IS NULL
    AND current_setting('app.is_platform_admin', true) IS DISTINCT FROM 'true'
  );

-- There is deliberately no DELETE policy: a record of what a school said to a
-- parent is not something the school can tidy up, for the same reason the audit
-- trail has no edit or delete route.
