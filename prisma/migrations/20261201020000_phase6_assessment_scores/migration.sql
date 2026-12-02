-- Phase 6 assessment score entry. Marks are stored as exact NUMERIC values;
-- school users enter raw scores only. Grade calculation and result publication
-- are intentionally handled in a later phase.
CREATE TABLE "Assessment" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "subjectId" UUID NOT NULL,
  "termId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "assessmentDate" DATE NOT NULL,
  "maxScore" DECIMAL(7,2) NOT NULL,
  "createdByMembershipId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Assessment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Assessment_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Assessment_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Assessment_subjectId_schoolId_fkey" FOREIGN KEY ("subjectId", "schoolId") REFERENCES "Subject"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Assessment_termId_schoolId_fkey" FOREIGN KEY ("termId", "schoolId") REFERENCES "Term"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Assessment_createdByMembershipId_schoolId_fkey" FOREIGN KEY ("createdByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Assessment_title_length_check" CHECK (length(btrim("title")) BETWEEN 2 AND 80),
  CONSTRAINT "Assessment_maxScore_bounds_check" CHECK ("maxScore" > 0 AND "maxScore" <= 1000.00)
);
CREATE UNIQUE INDEX "Assessment_id_schoolId_key" ON "Assessment"("id", "schoolId");
CREATE UNIQUE INDEX "Assessment_schoolId_classId_subjectId_termId_title_key" ON "Assessment"("schoolId", "classId", "subjectId", "termId", "title");
CREATE INDEX "Assessment_schoolId_termId_classId_subjectId_assessmentDate_idx" ON "Assessment"("schoolId", "termId", "classId", "subjectId", "assessmentDate");

CREATE TABLE "AssessmentScore" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "assessmentId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "score" DECIMAL(7,2) NOT NULL,
  "recordedByMembershipId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AssessmentScore_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AssessmentScore_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AssessmentScore_assessmentId_schoolId_fkey" FOREIGN KEY ("assessmentId", "schoolId") REFERENCES "Assessment"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AssessmentScore_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AssessmentScore_recordedByMembershipId_schoolId_fkey" FOREIGN KEY ("recordedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AssessmentScore_score_bounds_check" CHECK ("score" >= 0 AND "score" <= 1000.00)
);
CREATE UNIQUE INDEX "AssessmentScore_schoolId_assessmentId_studentId_key" ON "AssessmentScore"("schoolId", "assessmentId", "studentId");
CREATE UNIQUE INDEX "AssessmentScore_id_schoolId_key" ON "AssessmentScore"("id", "schoolId");
CREATE INDEX "AssessmentScore_schoolId_studentId_assessmentId_idx" ON "AssessmentScore"("schoolId", "studentId", "assessmentId");

CREATE FUNCTION public.validate_assessment_score_maximum() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  assessment_max DECIMAL(7,2);
BEGIN
  SELECT "maxScore" INTO assessment_max
  FROM "Assessment"
  WHERE "id" = NEW."assessmentId" AND "schoolId" = NEW."schoolId";
  IF assessment_max IS NULL THEN
    RAISE EXCEPTION 'Assessment does not exist in this school.' USING ERRCODE = '23503';
  END IF;
  IF NEW."score" > assessment_max THEN
    RAISE EXCEPTION 'Assessment score cannot exceed its maximum score.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "AssessmentScore_maximum_check"
  BEFORE INSERT OR UPDATE OF "schoolId", "assessmentId", "score" ON "AssessmentScore"
  FOR EACH ROW EXECUTE FUNCTION public.validate_assessment_score_maximum();

CREATE FUNCTION public.validate_assessment_maximum_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW."maxScore" < OLD."maxScore" AND EXISTS (
    SELECT 1 FROM "AssessmentScore"
    WHERE "schoolId" = OLD."schoolId"
      AND "assessmentId" = OLD."id"
      AND "score" > NEW."maxScore"
  ) THEN
    RAISE EXCEPTION 'Assessment maximum cannot be reduced below an existing score.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Assessment_maximum_update_check"
  BEFORE UPDATE OF "maxScore" ON "Assessment"
  FOR EACH ROW EXECUTE FUNCTION public.validate_assessment_maximum_update();

ALTER TABLE "Assessment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Assessment" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON "Assessment" FOR ALL
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );

ALTER TABLE "AssessmentScore" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AssessmentScore" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON "AssessmentScore" FOR ALL
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );
