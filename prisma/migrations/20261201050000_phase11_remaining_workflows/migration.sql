-- Phase 11 adds the remaining in-app workflows that do not require an
-- external provider: assessment weights, result comments/sign-off/publication,
-- payment reversals, invoice discounts, and private student photos.
CREATE TYPE "FeePaymentStatus" AS ENUM ('RECORDED', 'REVERSED');

ALTER TABLE "Assessment"
  ADD COLUMN "weightBasisPoints" INTEGER NOT NULL DEFAULT 10000,
  ADD CONSTRAINT "Assessment_weightBasisPoints_range_check" CHECK ("weightBasisPoints" BETWEEN 100 AND 100000);

ALTER TABLE "TermResultFinalization"
  ADD COLUMN "publishedAt" TIMESTAMP(3),
  ADD COLUMN "publishedByMembershipId" UUID,
  ADD COLUMN "signedOffAt" TIMESTAMP(3),
  ADD COLUMN "signedOffByMembershipId" UUID,
  ADD COLUMN "signOffNote" TEXT,
  ADD CONSTRAINT "TermResultFinalization_publishedByMembershipId_schoolId_fkey" FOREIGN KEY ("publishedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "TermResultFinalization_signedOffByMembershipId_schoolId_fkey" FOREIGN KEY ("signedOffByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "TermResultFinalization_publish_fields_check" CHECK (("publishedAt" IS NULL AND "publishedByMembershipId" IS NULL) OR ("publishedAt" IS NOT NULL AND "publishedByMembershipId" IS NOT NULL)),
  ADD CONSTRAINT "TermResultFinalization_signoff_fields_check" CHECK (("signedOffAt" IS NULL AND "signedOffByMembershipId" IS NULL) OR ("signedOffAt" IS NOT NULL AND "signedOffByMembershipId" IS NOT NULL)),
  ADD CONSTRAINT "TermResultFinalization_signoff_note_check" CHECK ("signOffNote" IS NULL OR length(btrim("signOffNote")) BETWEEN 1 AND 2000);

ALTER TABLE "TermResultFinalizationEntry"
  ADD COLUMN "teacherComment" TEXT,
  ADD COLUMN "moderationComment" TEXT,
  ADD COLUMN "headteacherComment" TEXT,
  ADD CONSTRAINT "TermResultFinalizationEntry_teacher_comment_check" CHECK ("teacherComment" IS NULL OR length(btrim("teacherComment")) BETWEEN 1 AND 2000),
  ADD CONSTRAINT "TermResultFinalizationEntry_moderation_comment_check" CHECK ("moderationComment" IS NULL OR length(btrim("moderationComment")) BETWEEN 1 AND 2000),
  ADD CONSTRAINT "TermResultFinalizationEntry_headteacher_comment_check" CHECK ("headteacherComment" IS NULL OR length(btrim("headteacherComment")) BETWEEN 1 AND 2000);

ALTER TABLE "StudentInvoice"
  ADD COLUMN "discountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "discountReason" TEXT,
  ADD CONSTRAINT "StudentInvoice_discount_bounds_check" CHECK ("discountAmount" >= 0 AND "discountAmount" < "totalAmount"),
  ADD CONSTRAINT "StudentInvoice_discount_reason_check" CHECK (
    ("discountAmount" = 0 AND "discountReason" IS NULL)
    OR ("discountAmount" > 0 AND "discountReason" IS NOT NULL AND length(btrim("discountReason")) BETWEEN 2 AND 300)
  );

-- Net payable becomes (totalAmount - discountAmount); payments may never exceed it.
ALTER TABLE "StudentInvoice"
  DROP CONSTRAINT "StudentInvoice_amount_bounds_check",
  DROP CONSTRAINT "StudentInvoice_status_amount_check",
  ADD CONSTRAINT "StudentInvoice_amount_bounds_check" CHECK (
    "totalAmount" > 0
    AND "amountPaid" >= 0
    AND "amountPaid" <= ("totalAmount" - "discountAmount")
  ),
  ADD CONSTRAINT "StudentInvoice_status_amount_check" CHECK (
    "status" = 'VOID'
    OR ("status" = 'UNPAID' AND "amountPaid" = 0)
    OR ("status" = 'PARTIAL' AND "amountPaid" > 0 AND "amountPaid" < ("totalAmount" - "discountAmount"))
    OR ("status" = 'PAID' AND "amountPaid" = ("totalAmount" - "discountAmount"))
  );

-- Reversals must be recorded by changing payment status only. The recorded
-- amount, receipt, student, and allocation split stay immutable so the audit
-- trail keeps showing exactly what was received before the correction.
CREATE OR REPLACE FUNCTION public.validate_fee_payment_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."amount" IS DISTINCT FROM OLD."amount"
    OR NEW."receiptNumber" IS DISTINCT FROM OLD."receiptNumber"
    OR NEW."studentId" IS DISTINCT FROM OLD."studentId"
    OR NEW."method" IS DISTINCT FROM OLD."method"
    OR NEW."paidAt" IS DISTINCT FROM OLD."paidAt"
    OR NEW."recordedByMembershipId" IS DISTINCT FROM OLD."recordedByMembershipId"
  THEN
    RAISE EXCEPTION 'Recorded fee payments cannot be edited; reverse the payment and record a new one.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "FeePayment_immutability_check"
  BEFORE UPDATE ON "FeePayment"
  FOR EACH ROW EXECUTE FUNCTION public.validate_fee_payment_immutability();

CREATE OR REPLACE FUNCTION public.block_fee_payment_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Recorded fee payments and allocations cannot be deleted; reverse the payment instead.'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "FeePayment_delete_block"
  BEFORE DELETE ON "FeePayment"
  FOR EACH ROW EXECUTE FUNCTION public.block_fee_payment_delete();

CREATE TRIGGER "PaymentAllocation_delete_block"
  BEFORE DELETE OR UPDATE ON "PaymentAllocation"
  FOR EACH ROW EXECUTE FUNCTION public.block_fee_payment_delete();

ALTER TABLE "FeePayment"
  ADD COLUMN "status" "FeePaymentStatus" NOT NULL DEFAULT 'RECORDED',
  ADD COLUMN "reversedAt" TIMESTAMP(3),
  ADD COLUMN "reversedByMembershipId" UUID,
  ADD COLUMN "reversalReason" TEXT,
  ADD CONSTRAINT "FeePayment_reversedByMembershipId_schoolId_fkey" FOREIGN KEY ("reversedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "FeePayment_reversal_fields_check" CHECK (("status" = 'RECORDED' AND "reversedAt" IS NULL AND "reversedByMembershipId" IS NULL AND "reversalReason" IS NULL) OR ("status" = 'REVERSED' AND "reversedAt" IS NOT NULL AND "reversedByMembershipId" IS NOT NULL AND "reversalReason" IS NOT NULL)),
  ADD CONSTRAINT "FeePayment_reversal_reason_check" CHECK ("reversalReason" IS NULL OR length(btrim("reversalReason")) BETWEEN 1 AND 300);

CREATE TABLE "StudentPhoto" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  "uploadedByMembershipId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StudentPhoto_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StudentPhoto_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentPhoto_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentPhoto_uploadedByMembershipId_schoolId_fkey" FOREIGN KEY ("uploadedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StudentPhoto_mimeType_check" CHECK ("mimeType" IN ('image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT "StudentPhoto_size_check" CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 2097152)
);
CREATE UNIQUE INDEX "StudentPhoto_schoolId_studentId_key" ON "StudentPhoto"("schoolId", "studentId");
CREATE UNIQUE INDEX "StudentPhoto_id_schoolId_key" ON "StudentPhoto"("id", "schoolId");
CREATE INDEX "StudentPhoto_schoolId_studentId_idx" ON "StudentPhoto"("schoolId", "studentId");

ALTER TABLE "StudentPhoto" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "StudentPhoto" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON "StudentPhoto" FOR ALL
  USING (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "schoolId"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );
