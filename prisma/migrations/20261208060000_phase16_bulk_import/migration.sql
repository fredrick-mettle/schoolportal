-- Phase 16: bulk import jobs
--
-- A file an administrator uploads is turned into one ImportJob plus one ImportRow per
-- data row, so the result of an import survives a page refresh and can be audited later.
-- Both tables are tenant-scoped and inherit row-level security like every other school table.

CREATE TABLE "ImportJob" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "createdByMembershipId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "fileName" TEXT NOT NULL,
  "fileBytes" INTEGER NOT NULL,
  "rowCount" INTEGER NOT NULL DEFAULT 0,
  "createdCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ImportJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ImportJob_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ImportJob_createdByMembershipId_schoolId_fkey" FOREIGN KEY ("createdByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ImportJob_kind_check" CHECK ("kind" IN ('STUDENTS', 'MARKS')),
  CONSTRAINT "ImportJob_status_check" CHECK ("status" IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED')),
  CONSTRAINT "ImportJob_file_name_check" CHECK (length(btrim("fileName")) BETWEEN 1 AND 180),
  CONSTRAINT "ImportJob_file_size_check" CHECK ("fileBytes" > 0 AND "fileBytes" <= 1048576),
  CONSTRAINT "ImportJob_counts_check" CHECK (
    "rowCount" >= 0
    AND "createdCount" >= 0
    AND "skippedCount" >= 0
    AND "failedCount" >= 0
    AND "createdCount" + "skippedCount" + "failedCount" <= "rowCount"
  ),
  CONSTRAINT "ImportJob_error_present_check" CHECK ("status" <> 'FAILED' OR "error" IS NOT NULL),
  CONSTRAINT "ImportJob_error_explained_check" CHECK ("error" IS NULL OR length(btrim("error")) BETWEEN 1 AND 300),
  CONSTRAINT "ImportJob_started_check" CHECK (
    "startedAt" IS NULL OR "status" IN ('RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED')
  ),
  CONSTRAINT "ImportJob_finished_check" CHECK ("completedAt" IS NULL OR "startedAt" IS NOT NULL)
);
CREATE UNIQUE INDEX "ImportJob_id_schoolId_key" ON "ImportJob"("id", "schoolId");
CREATE INDEX "ImportJob_schoolId_createdAt_idx" ON "ImportJob"("schoolId", "createdAt");
CREATE INDEX "ImportJob_schoolId_status_idx" ON "ImportJob"("schoolId", "status");

CREATE TABLE "ImportRow" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "rowNumber" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "message" TEXT,
  "studentId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ImportRow_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ImportRow_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ImportRow_jobId_schoolId_fkey" FOREIGN KEY ("jobId", "schoolId") REFERENCES "ImportJob"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ImportRow_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ImportRow_status_check" CHECK ("status" IN ('CREATED', 'SKIPPED', 'FAILED')),
  CONSTRAINT "ImportRow_row_number_check" CHECK ("rowNumber" > 0),
  CONSTRAINT "ImportRow_message_explained_check" CHECK ("message" IS NULL OR length(btrim("message")) BETWEEN 1 AND 220),
  CONSTRAINT "ImportRow_outcome_explained_check" CHECK ("status" = 'CREATED' OR "message" IS NOT NULL),
  CONSTRAINT "ImportRow_student_reference_check" CHECK ("studentId" IS NULL OR "status" IN ('CREATED', 'SKIPPED'))
);
CREATE UNIQUE INDEX "ImportRow_jobId_rowNumber_key" ON "ImportRow"("jobId", "rowNumber");
CREATE UNIQUE INDEX "ImportRow_id_schoolId_key" ON "ImportRow"("id", "schoolId");
CREATE INDEX "ImportRow_jobId_status_idx" ON "ImportRow"("jobId", "status");
CREATE INDEX "ImportRow_schoolId_createdAt_idx" ON "ImportRow"("schoolId", "createdAt");

-- Row-level security: an import is a school's business, so it is visible only inside a
-- transaction that has declared which school it is acting for, or in a verified
-- platform-admin transaction. This is the same `tenant_scope` policy every other
-- tenant-owned table carries.
DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['ImportJob', 'ImportRow'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON public.%I FOR ALL USING ("schoolId"::text = current_setting(''app.current_school_id'', true) OR current_setting(''app.is_platform_admin'', true) = ''true'') WITH CHECK ("schoolId"::text = current_setting(''app.current_school_id'', true) OR current_setting(''app.is_platform_admin'', true) = ''true'')',
      table_name
    );
  END LOOP;
END $$;
