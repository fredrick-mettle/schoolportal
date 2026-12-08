-- Phase 17: which assessment a marks file was poured into
--
-- A marks import only means anything against one assessment, and the history has to say
-- which: "marks.csv - 24 saved" three times over tells a headteacher nothing about what
-- changed. The column is nullable because a pupil register has no assessment, and the
-- CHECK ties the two together so neither kind of job can be recorded without the
-- reference that makes it readable.
--
-- No new table, so no new row-level security: ImportJob already carries the tenant_scope
-- policy Phase 16 gave it, and a column cannot widen it.

ALTER TABLE "ImportJob" ADD COLUMN "assessmentId" UUID;

ALTER TABLE "ImportJob"
  ADD CONSTRAINT "ImportJob_assessmentId_schoolId_fkey"
  FOREIGN KEY ("assessmentId", "schoolId")
  REFERENCES "Assessment"("id", "schoolId")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ImportJob"
  ADD CONSTRAINT "ImportJob_assessment_matches_kind_check"
  CHECK (("kind" = 'MARKS') = ("assessmentId" IS NOT NULL));

CREATE INDEX "ImportJob_schoolId_assessmentId_idx" ON "ImportJob"("schoolId", "assessmentId");
