-- Phase 12 closes the remaining in-app workflows that need no external provider:
-- a recorded guardian-consent decision on each student, an absence-alert threshold
-- for attendance term reports, and the data the guardian editor and finance/attendance
-- exports read. Guardian contact edits reuse the existing User/SchoolMembership/
-- StudentGuardian rows, and exports are read-only, so neither needs new columns.

-- Consent record: all fields are set together, or none of them are, so a student is
-- never left with a half-recorded decision. The reference (for example a signed form
-- number) is optional but must be meaningful when present.
CREATE TYPE "GuardianConsentMethod" AS ENUM (
  'SIGNED_FORM',
  'VERBAL',
  'WHATSAPP_OR_SMS_REPLY',
  'EMAIL',
  'OTHER'
);

ALTER TABLE "Student"
  ADD COLUMN "consentMethod" "GuardianConsentMethod",
  ADD COLUMN "consentCollectedAt" TIMESTAMP(3),
  ADD COLUMN "consentReference" TEXT,
  ADD COLUMN "consentByMembershipId" UUID;

ALTER TABLE "Student"
  ADD CONSTRAINT "Student_consentByMembershipId_schoolId_fkey" FOREIGN KEY ("consentByMembershipId", "schoolId")
    REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE NO ACTION ON UPDATE CASCADE,
  ADD CONSTRAINT "Student_consent_all_or_nothing_check" CHECK (
    (
      "consentMethod" IS NULL
      AND "consentCollectedAt" IS NULL
      AND "consentReference" IS NULL
      AND "consentByMembershipId" IS NULL
    )
    OR (
      "consentMethod" IS NOT NULL
      AND "consentCollectedAt" IS NOT NULL
      AND "consentByMembershipId" IS NOT NULL
    )
  ),
  ADD CONSTRAINT "Student_consent_reference_check" CHECK (
    "consentReference" IS NULL OR length(btrim("consentReference")) BETWEEN 2 AND 80
  );

CREATE INDEX "Student_schoolId_consentMethod_idx" ON "Student"("schoolId", "consentMethod");

-- Absence alerts are an in-school follow-up list, not a message: SchoolDesk sends no
-- SMS or WhatsApp. The threshold decides when a student appears on that list.
ALTER TABLE "SchoolSettings"
  ADD COLUMN "absenceAlertDays" INTEGER NOT NULL DEFAULT 3,
  ADD CONSTRAINT "SchoolSettings_absenceAlertDays_range_check" CHECK ("absenceAlertDays" BETWEEN 1 AND 20);
