-- Phase 10 persists frozen term-result snapshots for one class and subject.
-- A finalized snapshot blocks assessment-score changes until a school leader
-- reopens it. Reopening does not reactivate a completed term or academic
-- year; score corrections still require both to be active.
CREATE TYPE "TermResultFinalizationStatus" AS ENUM ('FINALIZED', 'REOPENED');
CREATE TYPE "TermResultStatus" AS ENUM ('COMPLETE', 'INCOMPLETE');

CREATE TABLE "TermResultFinalization" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "subjectId" UUID NOT NULL,
  "termId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "status" "TermResultFinalizationStatus" NOT NULL DEFAULT 'FINALIZED',
  "assessmentCount" INTEGER NOT NULL,
  "studentCount" INTEGER NOT NULL,
  "completeCount" INTEGER NOT NULL,
  "incompleteCount" INTEGER NOT NULL,
  "finalizedByMembershipId" UUID NOT NULL,
  "finalizedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reopenedByMembershipId" UUID,
  "reopenedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TermResultFinalization_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TermResultFinalization_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_subjectId_schoolId_fkey" FOREIGN KEY ("subjectId", "schoolId") REFERENCES "Subject"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_termId_schoolId_fkey" FOREIGN KEY ("termId", "schoolId") REFERENCES "Term"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_academicYearId_schoolId_fkey" FOREIGN KEY ("academicYearId", "schoolId") REFERENCES "AcademicYear"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_finalizedByMembershipId_schoolId_fkey" FOREIGN KEY ("finalizedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_reopenedByMembershipId_schoolId_fkey" FOREIGN KEY ("reopenedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalization_counts_check" CHECK ("assessmentCount" > 0 AND "studentCount" > 0 AND "completeCount" >= 0 AND "incompleteCount" >= 0 AND "completeCount" + "incompleteCount" = "studentCount"),
  CONSTRAINT "TermResultFinalization_reopen_fields_check" CHECK (("status" = 'FINALIZED' AND "reopenedByMembershipId" IS NULL AND "reopenedAt" IS NULL) OR ("status" = 'REOPENED' AND "reopenedByMembershipId" IS NOT NULL AND "reopenedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "TermResultFinalization_schoolId_classId_subjectId_termId_key" ON "TermResultFinalization"("schoolId", "classId", "subjectId", "termId");
CREATE UNIQUE INDEX "TermResultFinalization_id_schoolId_key" ON "TermResultFinalization"("id", "schoolId");
CREATE INDEX "TermResultFinalization_schoolId_termId_classId_subjectId_idx" ON "TermResultFinalization"("schoolId", "termId", "classId", "subjectId");

CREATE TABLE "TermResultFinalizationEntry" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "finalizationId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "fullName" TEXT NOT NULL,
  "admissionNumber" TEXT NOT NULL,
  "assessmentCount" INTEGER NOT NULL,
  "completedCount" INTEGER NOT NULL,
  "missingCount" INTEGER NOT NULL,
  "averageBasisPoints" INTEGER,
  "gradeLabel" TEXT,
  "status" "TermResultStatus" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TermResultFinalizationEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TermResultFinalizationEntry_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalizationEntry_finalizationId_schoolId_fkey" FOREIGN KEY ("finalizationId", "schoolId") REFERENCES "TermResultFinalization"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalizationEntry_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TermResultFinalizationEntry_counts_check" CHECK ("assessmentCount" > 0 AND "completedCount" >= 0 AND "missingCount" >= 0 AND "completedCount" + "missingCount" = "assessmentCount"),
  CONSTRAINT "TermResultFinalizationEntry_result_check" CHECK (
    ("status" = 'COMPLETE' AND "missingCount" = 0 AND "averageBasisPoints" IS NOT NULL AND "averageBasisPoints" BETWEEN 0 AND 10000)
    OR ("status" = 'INCOMPLETE' AND "missingCount" > 0 AND "averageBasisPoints" IS NULL AND "gradeLabel" IS NULL)
  ),
  CONSTRAINT "TermResultFinalizationEntry_grade_label_check" CHECK ("gradeLabel" IS NULL OR length(btrim("gradeLabel")) BETWEEN 1 AND 20)
);
CREATE UNIQUE INDEX "TermResultFinalizationEntry_schoolId_finalizationId_studentId_key" ON "TermResultFinalizationEntry"("schoolId", "finalizationId", "studentId");
CREATE UNIQUE INDEX "TermResultFinalizationEntry_id_schoolId_key" ON "TermResultFinalizationEntry"("id", "schoolId");
CREATE INDEX "TermResultFinalizationEntry_schoolId_finalizationId_status_idx" ON "TermResultFinalizationEntry"("schoolId", "finalizationId", "status");

CREATE FUNCTION public.validate_finalized_term_result_score_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  assessment_class_id UUID;
  assessment_subject_id UUID;
  assessment_term_id UUID;
BEGIN
  SELECT "classId", "subjectId", "termId"
    INTO assessment_class_id, assessment_subject_id, assessment_term_id
    FROM "Assessment"
    WHERE "id" = NEW."assessmentId" AND "schoolId" = NEW."schoolId";
  IF assessment_class_id IS NULL THEN
    RAISE EXCEPTION 'Assessment does not exist in this school.' USING ERRCODE = '23503';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "TermResultFinalization"
    WHERE "schoolId" = NEW."schoolId"
      AND "classId" = assessment_class_id
      AND "subjectId" = assessment_subject_id
      AND "termId" = assessment_term_id
      AND "status" = 'FINALIZED'
  ) THEN
    RAISE EXCEPTION 'Term results are finalized and cannot be changed until a school leader reopens them.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "AssessmentScore_finalized_result_check"
  BEFORE INSERT OR UPDATE OF "schoolId", "assessmentId", "score" ON "AssessmentScore"
  FOR EACH ROW EXECUTE FUNCTION public.validate_finalized_term_result_score_change();

ALTER TABLE "TermResultFinalization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TermResultFinalization" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON "TermResultFinalization" FOR ALL
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );

ALTER TABLE "TermResultFinalizationEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TermResultFinalizationEntry" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON "TermResultFinalizationEntry" FOR ALL
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );
