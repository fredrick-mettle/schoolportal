-- Phase 8 stores school-defined assessment grade thresholds by academic year.
-- No grading scale is seeded or assumed; bands are derived from inclusive minimum percentages.
CREATE TABLE "GradeBand" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "minimumBasisPoints" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GradeBand_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GradeBand_academicYearId_schoolId_fkey"
    FOREIGN KEY ("academicYearId", "schoolId")
    REFERENCES "AcademicYear"("id", "schoolId")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GradeBand_label_length_check"
    CHECK (length(btrim("label")) BETWEEN 1 AND 20),
  CONSTRAINT "GradeBand_minimumBasisPoints_range_check"
    CHECK ("minimumBasisPoints" BETWEEN 0 AND 10000)
);

CREATE UNIQUE INDEX "GradeBand_schoolId_academicYearId_label_key"
  ON "GradeBand"("schoolId", "academicYearId", "label");
CREATE UNIQUE INDEX "GradeBand_schoolId_academicYearId_minimumBasisPoints_key"
  ON "GradeBand"("schoolId", "academicYearId", "minimumBasisPoints");
CREATE UNIQUE INDEX "GradeBand_id_schoolId_key"
  ON "GradeBand"("id", "schoolId");
ALTER TABLE "GradeBand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "GradeBand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON "GradeBand" FOR ALL
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );
