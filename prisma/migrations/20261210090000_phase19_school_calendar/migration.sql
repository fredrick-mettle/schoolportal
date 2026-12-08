-- Phase 19: a school calendar worth keeping
--
-- `CalendarEvent` has existed since the core migration — a title, two timestamps and a
-- school — and no row has ever been written to it on any deployment, because nothing in
-- the product could write one. The sidebar item that promised it has read "Soon" since
-- the shell was built. An event with no kind cannot be filtered, one with no class cannot
-- belong to a register, and one with no notion of a whole day cannot tell a public
-- holiday that closes the school from a PTA meeting that starts at three in the
-- afternoon — which is the difference a teacher and a parent actually care about.
--
-- The table is empty everywhere, so all three columns can be added NOT NULL with a
-- default that is also the right default for a new row: an event is a whole day until
-- somebody says otherwise, and it is "other" until somebody says what it is. No existing
-- row is rewritten and no value is invented for one.

CREATE TYPE "CalendarCategory" AS ENUM ('HOLIDAY', 'EXAM', 'MEETING', 'INSET', 'SPORTS', 'OTHER');

ALTER TABLE "CalendarEvent" ADD COLUMN "category" "CalendarCategory" NOT NULL DEFAULT 'OTHER';
ALTER TABLE "CalendarEvent" ADD COLUMN "allDay" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "CalendarEvent" ADD COLUMN "classId" UUID;

-- A blank title is an event nobody can read on a notice board, a 400-character one is a
-- description in the wrong column, and an event that ends before it starts is a mistyped
-- month. All three are caught here as well as in the service, because the service is not
-- the only thing that can write a row.
ALTER TABLE "CalendarEvent"
  ADD CONSTRAINT "CalendarEvent_title_length_check"
  CHECK (length(btrim("title")) BETWEEN 1 AND 120);

ALTER TABLE "CalendarEvent"
  ADD CONSTRAINT "CalendarEvent_description_length_check"
  CHECK ("description" IS NULL OR length(btrim("description")) <= 600);

ALTER TABLE "CalendarEvent"
  ADD CONSTRAINT "CalendarEvent_ends_after_it_starts_check"
  CHECK ("endsAt" IS NULL OR "endsAt" >= "startsAt");

-- The same event twice on the same day is the mistake a calendar invites: a headteacher
-- adds "Eid al-Fitr", somebody else adds it a week later, and the notice board says it
-- twice while the office argues about which one is right. The service refuses it in words
-- and names the event already there; this index refuses it if the service is bypassed.
CREATE UNIQUE INDEX "CalendarEvent_schoolId_title_startsAt_key"
  ON "CalendarEvent"("schoolId", "title", "startsAt");

-- One class's excursion is not the whole school's, so an event may name a register. The
-- foreign key is the composite one this schema uses wherever a child row must belong to
-- the same school as its parent, so a class from another school cannot be named even by
-- a caller who somehow holds its id, and archiving nothing here deletes nothing: the
-- cascade follows the class, which the school owns.
ALTER TABLE "CalendarEvent"
  ADD CONSTRAINT "CalendarEvent_classId_schoolId_fkey"
  FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "CalendarEvent_schoolId_classId_idx" ON "CalendarEvent"("schoolId", "classId");

-- No new table, so no new row-level security: CalendarEvent is in the core migration's
-- tenant_scope list, and three columns cannot widen a policy.
