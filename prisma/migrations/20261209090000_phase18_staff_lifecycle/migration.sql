-- Phase 18: when a staff account was paused, and why
--
-- School setup can create a teacher and assign them a course, and it has always been
-- able to archive a class or a subject. What it has never been able to do is pause a
-- member of staff who left, correct a staff number, take a course away from one teacher
-- and give it to another, or issue a new initial password to somebody who never signed
-- in. This phase adds those, and the screen that carries them.
--
-- Pausing an account is the one of those that a headteacher has to be able to explain
-- afterwards: "why can't Mrs Mensah sign in" is answered from the staff list, not by
-- reading the audit log. `status` already existed; what was missing is when it changed
-- and the reason given at the time.
--
-- Both columns are nullable and neither is forced on existing rows. Guardian
-- memberships are created INVITED and have no reason to give, and a staff membership
-- that has never been touched has no change to record — so a CHECK demanding a value
-- would fail on the rows already in the database, and inventing a date for them would
-- be a lie. What is enforced is the two things that must hold: a reason is not blank,
-- and a reason is never recorded without the change it explains.

ALTER TABLE "SchoolMembership" ADD COLUMN "statusChangedAt" TIMESTAMP(3);
ALTER TABLE "SchoolMembership" ADD COLUMN "statusReason" TEXT;

ALTER TABLE "SchoolMembership"
  ADD CONSTRAINT "SchoolMembership_status_reason_length_check"
  CHECK ("statusReason" IS NULL OR length(btrim("statusReason")) BETWEEN 1 AND 220);

ALTER TABLE "SchoolMembership"
  ADD CONSTRAINT "SchoolMembership_status_reason_needs_a_change_check"
  CHECK ("statusReason" IS NULL OR "statusChangedAt" IS NOT NULL);

-- The staff list is read by school and ordered by who changed most recently, which is
-- the question a headteacher actually asks after pausing somebody.
CREATE INDEX "SchoolMembership_schoolId_status_statusChangedAt_idx"
  ON "SchoolMembership"("schoolId", "status", "statusChangedAt");

-- No new table, so no new row-level security: SchoolMembership already carries the
-- tenant_scope policy the core migration gave it, and two columns cannot widen it.
