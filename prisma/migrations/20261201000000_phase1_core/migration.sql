-- SchoolDesk Phase 1: identity, tenant boundaries, school setup primitives, and dashboard data.
-- All money is stored as NUMERIC(12,2); timestamps are UTC and school-local dates use DATE.


CREATE TYPE "SchoolStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED');
CREATE TYPE "SchoolRole" AS ENUM ('SCHOOL_ADMIN', 'HEADTEACHER', 'BURSAR', 'TEACHER', 'PARENT');
CREATE TYPE "PlatformRole" AS ENUM ('SUPER_ADMIN');
CREATE TYPE "AcademicYearStatus" AS ENUM ('PLANNED', 'ACTIVE', 'COMPLETED');
CREATE TYPE "TermStatus" AS ENUM ('PLANNED', 'ACTIVE', 'COMPLETED');
CREATE TYPE "EnrollmentStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'WITHDRAWN');
CREATE TYPE "StudentGender" AS ENUM ('FEMALE', 'MALE', 'UNSPECIFIED');
CREATE TYPE "StudentStatus" AS ENUM ('ACTIVE', 'LEFT', 'ARCHIVED');
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'EXCUSED');
CREATE TYPE "FeePaymentMethod" AS ENUM ('CASH', 'MOMO', 'BANK_TRANSFER');
CREATE TYPE "InvoiceStatus" AS ENUM ('UNPAID', 'PARTIAL', 'PAID', 'VOID');
CREATE TYPE "AnnouncementStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

CREATE TABLE "User" (
  "id" UUID NOT NULL,
  "fullName" TEXT NOT NULL,
  "email" TEXT,
  "phoneE164" TEXT,
  "passwordHash" TEXT,
  "mustChangePassword" BOOLEAN NOT NULL DEFAULT FALSE,
  "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
  "privacyConsentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_phoneE164_key" ON "User"("phoneE164");
CREATE INDEX "User_status_createdAt_idx" ON "User"("status", "createdAt");

CREATE TABLE "School" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "status" "SchoolStatus" NOT NULL DEFAULT 'ACTIVE',
  "timezone" TEXT NOT NULL DEFAULT 'Africa/Accra',
  "isDemo" BOOLEAN NOT NULL DEFAULT FALSE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "School_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "School_slug_key" ON "School"("slug");
CREATE INDEX "School_status_createdAt_idx" ON "School"("status", "createdAt");

CREATE TABLE "SchoolSettings" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "address" TEXT,
  "phone" TEXT,
  "motto" TEXT,
  "headteacherName" TEXT,
  "logoStorageKey" TEXT,
  "headteacherSignatureKey" TEXT,
  "attendanceLockDays" INTEGER NOT NULL DEFAULT 3,
  "absenceAlertsEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "onlinePaymentsEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SchoolSettings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SchoolSettings_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SchoolSettings_schoolId_key" ON "SchoolSettings"("schoolId");

CREATE TABLE "SchoolMembership" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
  "invitedAt" TIMESTAMP(3),
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SchoolMembership_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SchoolMembership_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SchoolMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SchoolMembership_schoolId_userId_key" ON "SchoolMembership"("schoolId", "userId");
CREATE UNIQUE INDEX "SchoolMembership_id_schoolId_key" ON "SchoolMembership"("id", "schoolId");
CREATE INDEX "SchoolMembership_userId_status_idx" ON "SchoolMembership"("userId", "status");
CREATE INDEX "SchoolMembership_schoolId_status_idx" ON "SchoolMembership"("schoolId", "status");

CREATE TABLE "SchoolMembershipRole" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "role" "SchoolRole" NOT NULL,
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SchoolMembershipRole_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SchoolMembershipRole_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SchoolMembershipRole_membershipId_schoolId_fkey" FOREIGN KEY ("membershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SchoolMembershipRole_schoolId_membershipId_role_key" ON "SchoolMembershipRole"("schoolId", "membershipId", "role");
CREATE INDEX "SchoolMembershipRole_schoolId_role_idx" ON "SchoolMembershipRole"("schoolId", "role");
CREATE INDEX "SchoolMembershipRole_membershipId_role_idx" ON "SchoolMembershipRole"("membershipId", "role");

CREATE TABLE "PlatformRoleAssignment" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "role" "PlatformRole" NOT NULL,
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformRoleAssignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformRoleAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PlatformRoleAssignment_userId_role_key" ON "PlatformRoleAssignment"("userId", "role");

CREATE TABLE "AcademicYear" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "startsOn" DATE NOT NULL,
  "endsOn" DATE NOT NULL,
  "status" "AcademicYearStatus" NOT NULL DEFAULT 'PLANNED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AcademicYear_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AcademicYear_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AcademicYear_schoolId_name_key" ON "AcademicYear"("schoolId", "name");
CREATE UNIQUE INDEX "AcademicYear_id_schoolId_key" ON "AcademicYear"("id", "schoolId");
CREATE INDEX "AcademicYear_schoolId_status_idx" ON "AcademicYear"("schoolId", "status");
CREATE UNIQUE INDEX "AcademicYear_one_active_per_school" ON "AcademicYear"("schoolId") WHERE "status" = 'ACTIVE';

CREATE TABLE "Term" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "termNumber" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "startsOn" DATE NOT NULL,
  "endsOn" DATE NOT NULL,
  "nextTermOpensOn" DATE,
  "status" "TermStatus" NOT NULL DEFAULT 'PLANNED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Term_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Term_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Term_academicYearId_schoolId_fkey" FOREIGN KEY ("academicYearId", "schoolId") REFERENCES "AcademicYear"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Term_schoolId_academicYearId_termNumber_key" ON "Term"("schoolId", "academicYearId", "termNumber");
CREATE UNIQUE INDEX "Term_id_schoolId_key" ON "Term"("id", "schoolId");
CREATE INDEX "Term_schoolId_status_startsOn_idx" ON "Term"("schoolId", "status", "startsOn");
CREATE UNIQUE INDEX "Term_one_active_per_school" ON "Term"("schoolId") WHERE "status" = 'ACTIVE';

CREATE TABLE "SchoolClass" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "level" INTEGER,
  "stream" TEXT NOT NULL DEFAULT '',
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SchoolClass_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SchoolClass_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SchoolClass_schoolId_name_stream_key" ON "SchoolClass"("schoolId", "name", "stream");
CREATE UNIQUE INDEX "SchoolClass_id_schoolId_key" ON "SchoolClass"("id", "schoolId");
CREATE INDEX "SchoolClass_schoolId_isActive_level_idx" ON "SchoolClass"("schoolId", "isActive", "level");

CREATE TABLE "Subject" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "code" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Subject_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Subject_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Subject_schoolId_name_key" ON "Subject"("schoolId", "name");
CREATE UNIQUE INDEX "Subject_id_schoolId_key" ON "Subject"("id", "schoolId");
CREATE INDEX "Subject_schoolId_isActive_idx" ON "Subject"("schoolId", "isActive");

CREATE TABLE "TeacherProfile" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "staffNumber" TEXT,
  "jobTitle" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeacherProfile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TeacherProfile_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TeacherProfile_membershipId_schoolId_fkey" FOREIGN KEY ("membershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TeacherProfile_membershipId_schoolId_key" ON "TeacherProfile"("membershipId", "schoolId");
CREATE UNIQUE INDEX "TeacherProfile_id_schoolId_key" ON "TeacherProfile"("id", "schoolId");
CREATE UNIQUE INDEX "TeacherProfile_schoolId_staffNumber_key" ON "TeacherProfile"("schoolId", "staffNumber");
CREATE INDEX "TeacherProfile_schoolId_createdAt_idx" ON "TeacherProfile"("schoolId", "createdAt");

CREATE TABLE "ParentProfile" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "relationshipNotes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ParentProfile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ParentProfile_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ParentProfile_membershipId_schoolId_fkey" FOREIGN KEY ("membershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ParentProfile_membershipId_schoolId_key" ON "ParentProfile"("membershipId", "schoolId");
CREATE UNIQUE INDEX "ParentProfile_id_schoolId_key" ON "ParentProfile"("id", "schoolId");
CREATE INDEX "ParentProfile_schoolId_createdAt_idx" ON "ParentProfile"("schoolId", "createdAt");

CREATE TABLE "Student" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "admissionNumber" TEXT NOT NULL,
  "fullName" TEXT NOT NULL,
  "dateOfBirth" DATE,
  "gender" "StudentGender" NOT NULL DEFAULT 'UNSPECIFIED',
  "photoStorageKey" TEXT,
  "status" "StudentStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Student_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Student_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Student_schoolId_admissionNumber_key" ON "Student"("schoolId", "admissionNumber");
CREATE UNIQUE INDEX "Student_id_schoolId_key" ON "Student"("id", "schoolId");
CREATE INDEX "Student_schoolId_status_fullName_idx" ON "Student"("schoolId", "status", "fullName");
CREATE INDEX "Student_schoolId_createdAt_idx" ON "Student"("schoolId", "createdAt");

CREATE TABLE "StudentEnrollment" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "status" "EnrollmentStatus" NOT NULL DEFAULT 'ACTIVE',
  "startsOn" DATE NOT NULL,
  "endsOn" DATE,
  "isCurrent" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StudentEnrollment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StudentEnrollment_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentEnrollment_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentEnrollment_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StudentEnrollment_academicYearId_schoolId_fkey" FOREIGN KEY ("academicYearId", "schoolId") REFERENCES "AcademicYear"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StudentEnrollment_schoolId_studentId_academicYearId_classId_key" ON "StudentEnrollment"("schoolId", "studentId", "academicYearId", "classId");
CREATE UNIQUE INDEX "StudentEnrollment_id_schoolId_key" ON "StudentEnrollment"("id", "schoolId");
CREATE INDEX "StudentEnrollment_schoolId_classId_status_isCurrent_idx" ON "StudentEnrollment"("schoolId", "classId", "status", "isCurrent");
CREATE INDEX "StudentEnrollment_schoolId_academicYearId_status_idx" ON "StudentEnrollment"("schoolId", "academicYearId", "status");
CREATE UNIQUE INDEX "StudentEnrollment_one_current_per_student_year" ON "StudentEnrollment"("schoolId", "studentId", "academicYearId") WHERE "isCurrent" = TRUE AND "status" = 'ACTIVE';

CREATE TABLE "StudentGuardian" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "parentProfileId" UUID NOT NULL,
  "relationship" TEXT NOT NULL DEFAULT 'Guardian',
  "isPrimary" BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT "StudentGuardian_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StudentGuardian_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentGuardian_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentGuardian_parentProfileId_schoolId_fkey" FOREIGN KEY ("parentProfileId", "schoolId") REFERENCES "ParentProfile"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StudentGuardian_schoolId_studentId_parentProfileId_key" ON "StudentGuardian"("schoolId", "studentId", "parentProfileId");
CREATE UNIQUE INDEX "StudentGuardian_one_primary_per_student" ON "StudentGuardian"("schoolId", "studentId") WHERE "isPrimary" = TRUE;
CREATE INDEX "StudentGuardian_schoolId_parentProfileId_idx" ON "StudentGuardian"("schoolId", "parentProfileId");
CREATE INDEX "StudentGuardian_schoolId_studentId_isPrimary_idx" ON "StudentGuardian"("schoolId", "studentId", "isPrimary");

CREATE TABLE "ClassSubjectAssignment" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "subjectId" UUID NOT NULL,
  "teacherProfileId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClassSubjectAssignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClassSubjectAssignment_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClassSubjectAssignment_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClassSubjectAssignment_subjectId_schoolId_fkey" FOREIGN KEY ("subjectId", "schoolId") REFERENCES "Subject"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClassSubjectAssignment_teacherProfileId_schoolId_fkey" FOREIGN KEY ("teacherProfileId", "schoolId") REFERENCES "TeacherProfile"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClassSubjectAssignment_academicYearId_schoolId_fkey" FOREIGN KEY ("academicYearId", "schoolId") REFERENCES "AcademicYear"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ClassSubjectAssignment_schoolId_classId_subjectId_academicYearId_key" ON "ClassSubjectAssignment"("schoolId", "classId", "subjectId", "academicYearId");
CREATE INDEX "ClassSubjectAssignment_schoolId_teacherProfileId_academicYearId_idx" ON "ClassSubjectAssignment"("schoolId", "teacherProfileId", "academicYearId");

CREATE TABLE "AttendanceRecord" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "attendanceDate" DATE NOT NULL,
  "status" "AttendanceStatus" NOT NULL DEFAULT 'PRESENT',
  "note" TEXT,
  "markedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AttendanceRecord_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AttendanceRecord_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AttendanceRecord_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AttendanceRecord_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AttendanceRecord_schoolId_studentId_attendanceDate_key" ON "AttendanceRecord"("schoolId", "studentId", "attendanceDate");
CREATE INDEX "AttendanceRecord_schoolId_classId_attendanceDate_status_idx" ON "AttendanceRecord"("schoolId", "classId", "attendanceDate", "status");
CREATE INDEX "AttendanceRecord_schoolId_studentId_attendanceDate_idx" ON "AttendanceRecord"("schoolId", "studentId", "attendanceDate");

CREATE TABLE "FeeStructure" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "termId" UUID NOT NULL,
  "name" TEXT NOT NULL DEFAULT 'Standard fees',
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FeeStructure_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FeeStructure_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FeeStructure_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FeeStructure_termId_schoolId_fkey" FOREIGN KEY ("termId", "schoolId") REFERENCES "Term"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "FeeStructure_schoolId_classId_termId_key" ON "FeeStructure"("schoolId", "classId", "termId");
CREATE UNIQUE INDEX "FeeStructure_id_schoolId_key" ON "FeeStructure"("id", "schoolId");
CREATE INDEX "FeeStructure_schoolId_termId_isActive_idx" ON "FeeStructure"("schoolId", "termId", "isActive");

CREATE TABLE "FeeStructureItem" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "feeStructureId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "isOptional" BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT "FeeStructureItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FeeStructureItem_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FeeStructureItem_feeStructureId_schoolId_fkey" FOREIGN KEY ("feeStructureId", "schoolId") REFERENCES "FeeStructure"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "FeeStructureItem_schoolId_feeStructureId_idx" ON "FeeStructureItem"("schoolId", "feeStructureId");

CREATE TABLE "StudentInvoice" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "classId" UUID NOT NULL,
  "termId" UUID NOT NULL,
  "feeStructureId" UUID,
  "invoiceNumber" TEXT NOT NULL,
  "totalAmount" DECIMAL(12,2) NOT NULL,
  "amountPaid" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "status" "InvoiceStatus" NOT NULL DEFAULT 'UNPAID',
  "dueDate" DATE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StudentInvoice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StudentInvoice_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentInvoice_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StudentInvoice_classId_schoolId_fkey" FOREIGN KEY ("classId", "schoolId") REFERENCES "SchoolClass"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StudentInvoice_termId_schoolId_fkey" FOREIGN KEY ("termId", "schoolId") REFERENCES "Term"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StudentInvoice_feeStructureId_schoolId_fkey" FOREIGN KEY ("feeStructureId", "schoolId") REFERENCES "FeeStructure"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StudentInvoice_schoolId_invoiceNumber_key" ON "StudentInvoice"("schoolId", "invoiceNumber");
CREATE UNIQUE INDEX "StudentInvoice_schoolId_studentId_termId_key" ON "StudentInvoice"("schoolId", "studentId", "termId");
CREATE UNIQUE INDEX "StudentInvoice_id_schoolId_key" ON "StudentInvoice"("id", "schoolId");
CREATE INDEX "StudentInvoice_schoolId_status_classId_termId_idx" ON "StudentInvoice"("schoolId", "status", "classId", "termId");
CREATE INDEX "StudentInvoice_schoolId_studentId_termId_idx" ON "StudentInvoice"("schoolId", "studentId", "termId");

CREATE TABLE "InvoiceLineItem" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "InvoiceLineItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InvoiceLineItem_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "InvoiceLineItem_invoiceId_schoolId_fkey" FOREIGN KEY ("invoiceId", "schoolId") REFERENCES "StudentInvoice"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "InvoiceLineItem_schoolId_invoiceId_idx" ON "InvoiceLineItem"("schoolId", "invoiceId");

CREATE TABLE "FeePayment" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "method" "FeePaymentMethod" NOT NULL,
  "provider" TEXT,
  "providerReference" TEXT,
  "receiptNumber" TEXT NOT NULL,
  "note" TEXT,
  "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recordedByMembershipId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FeePayment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FeePayment_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FeePayment_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId") REFERENCES "Student"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "FeePayment_recordedByMembershipId_schoolId_fkey" FOREIGN KEY ("recordedByMembershipId", "schoolId") REFERENCES "SchoolMembership"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "FeePayment_schoolId_receiptNumber_key" ON "FeePayment"("schoolId", "receiptNumber");
CREATE UNIQUE INDEX "FeePayment_schoolId_providerReference_key" ON "FeePayment"("schoolId", "providerReference");
CREATE UNIQUE INDEX "FeePayment_id_schoolId_key" ON "FeePayment"("id", "schoolId");
CREATE INDEX "FeePayment_schoolId_paidAt_idx" ON "FeePayment"("schoolId", "paidAt");
CREATE INDEX "FeePayment_schoolId_studentId_paidAt_idx" ON "FeePayment"("schoolId", "studentId", "paidAt");

CREATE TABLE "PaymentAllocation" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "paymentId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentAllocation_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PaymentAllocation_paymentId_schoolId_fkey" FOREIGN KEY ("paymentId", "schoolId") REFERENCES "FeePayment"("id", "schoolId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PaymentAllocation_invoiceId_schoolId_fkey" FOREIGN KEY ("invoiceId", "schoolId") REFERENCES "StudentInvoice"("id", "schoolId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PaymentAllocation_paymentId_invoiceId_key" ON "PaymentAllocation"("paymentId", "invoiceId");
CREATE INDEX "PaymentAllocation_schoolId_invoiceId_idx" ON "PaymentAllocation"("schoolId", "invoiceId");

CREATE TABLE "Announcement" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" "AnnouncementStatus" NOT NULL DEFAULT 'DRAFT',
  "publishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Announcement_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "Announcement_schoolId_status_publishedAt_idx" ON "Announcement"("schoolId", "status", "publishedAt");

CREATE TABLE "CalendarEvent" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CalendarEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CalendarEvent_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "CalendarEvent_schoolId_startsAt_idx" ON "CalendarEvent"("schoolId", "startsAt");

CREATE TABLE "SchoolAuditLog" (
  "id" UUID NOT NULL,
  "schoolId" UUID NOT NULL,
  "actorUserId" UUID,
  "action" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SchoolAuditLog_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SchoolAuditLog_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SchoolAuditLog_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "SchoolAuditLog_schoolId_createdAt_idx" ON "SchoolAuditLog"("schoolId", "createdAt");
CREATE INDEX "SchoolAuditLog_schoolId_entityType_entityId_idx" ON "SchoolAuditLog"("schoolId", "entityType", "entityId");

CREATE TABLE "PlatformAuditLog" (
  "id" UUID NOT NULL,
  "actorUserId" UUID,
  "action" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformAuditLog_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformAuditLog_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "PlatformAuditLog_createdAt_idx" ON "PlatformAuditLog"("createdAt");
CREATE INDEX "PlatformAuditLog_entityType_entityId_idx" ON "PlatformAuditLog"("entityType", "entityId");

CREATE TABLE "OtpChallenge" (
  "id" UUID NOT NULL,
  "phoneE164" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OtpChallenge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OtpChallenge_phoneE164_createdAt_idx" ON "OtpChallenge"("phoneE164", "createdAt");
CREATE INDEX "OtpChallenge_expiresAt_consumedAt_idx" ON "OtpChallenge"("expiresAt", "consumedAt");

CREATE TABLE "RateLimitBucket" (
  "id" UUID NOT NULL,
  "keyHash" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "windowStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "blockedUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RateLimitBucket_keyHash_key" ON "RateLimitBucket"("keyHash");
CREATE INDEX "RateLimitBucket_blockedUntil_idx" ON "RateLimitBucket"("blockedUntil");

-- Tenant-owned records: every query and mutation must run in a transaction that sets
-- app.current_school_id, or through a verified platform-admin transaction.
DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'SchoolSettings', 'SchoolMembership', 'SchoolMembershipRole', 'AcademicYear', 'Term',
    'SchoolClass', 'Subject', 'TeacherProfile', 'ParentProfile', 'Student', 'StudentEnrollment',
    'StudentGuardian', 'ClassSubjectAssignment', 'AttendanceRecord', 'FeeStructure',
    'FeeStructureItem', 'StudentInvoice', 'InvoiceLineItem', 'FeePayment', 'PaymentAllocation',
    'Announcement', 'CalendarEvent', 'SchoolAuditLog'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON public.%I FOR ALL USING ("schoolId"::text = current_setting(''app.current_school_id'', true) OR current_setting(''app.is_platform_admin'', true) = ''true'') WITH CHECK ("schoolId"::text = current_setting(''app.current_school_id'', true) OR current_setting(''app.is_platform_admin'', true) = ''true'')',
      table_name
    );
  END LOOP;
END $$;

-- Authentication may inspect only the memberships needed to resolve the signed-in user's
-- school context. This flag is set only in a server-side transaction after credential checks.
CREATE POLICY membership_auth_lookup ON "SchoolMembership" FOR SELECT
  USING (
    current_setting('app.auth_lookup', true) = 'true'
    AND "userId"::text = current_setting('app.auth_user_id', true)
  );
CREATE POLICY role_auth_lookup ON "SchoolMembershipRole" FOR SELECT
  USING (
    current_setting('app.auth_lookup', true) = 'true'
    AND EXISTS (
      SELECT 1 FROM "SchoolMembership" AS membership
      WHERE membership."id" = "SchoolMembershipRole"."membershipId"
        AND membership."schoolId" = "SchoolMembershipRole"."schoolId"
        AND membership."userId"::text = current_setting('app.auth_user_id', true)
    )
  );

ALTER TABLE "School" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "School" FORCE ROW LEVEL SECURITY;
CREATE POLICY school_select_scope ON "School" FOR SELECT
  USING (
    "id"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
    OR (
      current_setting('app.auth_lookup', true) = 'true'
      AND EXISTS (
        SELECT 1 FROM "SchoolMembership" AS membership
        WHERE membership."schoolId" = "School"."id"
          AND membership."userId"::text = current_setting('app.auth_user_id', true)
      )
    )
  );
CREATE POLICY school_registration_insert ON "School" FOR INSERT
  WITH CHECK (
    current_setting('app.registering_school', true) = 'true'
    OR current_setting('app.is_platform_admin', true) = 'true'
  );
CREATE POLICY school_update_scope ON "School" FOR UPDATE
  USING (
    "id"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  )
  WITH CHECK (
    "id"::text = current_setting('app.current_school_id', true)
    OR current_setting('app.is_platform_admin', true) = 'true'
  );
CREATE POLICY school_platform_delete ON "School" FOR DELETE
  USING (current_setting('app.is_platform_admin', true) = 'true');
