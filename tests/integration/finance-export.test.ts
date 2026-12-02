import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/**
 * Verifies the raw SQL behind `GET /api/school/fees/export` against a real
 * PostgreSQL engine: the invoice file must show the balance the school actually
 * holds (billed minus discount minus payments), and the receipt file must list one
 * row per receipt even when that receipt was allocated across two invoices.
 *
 * The queries are pasted as literal SQL, kept in sync by hand with
 * `src/app/api/school/fees/export/route.ts`, because the test runs without a
 * generated Prisma client. Their job is to prove the column and join assumptions.
 */

const schoolOne = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const schoolTwo = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const classOne = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const yearOne = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const termOne = "ffffffff-ffff-4fff-8fff-fffffffffff1";
const termTwo = "ffffffff-ffff-4fff-8fff-fffffffffff2";
const termThree = "ffffffff-ffff-4fff-8fff-fffffffffff3";
const student = "90000000-0000-4000-8000-000000000001";
const membership = "99999999-9999-4999-8999-999999999991";
const invoiceOne = "c1000000-0000-4000-8000-000000000001";
const invoiceTwo = "c1000000-0000-4000-8000-000000000002";
const invoiceVoid = "c1000000-0000-4000-8000-000000000003";
const paymentSplit = "d1000000-0000-4000-8000-000000000001";
const paymentReversed = "d1000000-0000-4000-8000-000000000002";

async function createMigratedDatabase() {
  const db = new PGlite();
  const entries = await readdir("prisma/migrations", { withFileTypes: true });
  for (const directory of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    await db.exec(await readFile(`prisma/migrations/${directory}/migration.sql`, "utf8"));
  }
  await db.exec(`
    INSERT INTO "School" ("id", "name", "slug", "status", "timezone", "isDemo", "createdAt", "updatedAt") VALUES
      ('${schoolOne}', 'Finance School', 'finance-school', 'ACTIVE', 'Africa/Accra', false, now(), now()),
      ('${schoolTwo}', 'Other School', 'other-school', 'ACTIVE', 'Africa/Accra', false, now(), now());
    INSERT INTO "SchoolClass" ("id", "schoolId", "name", "stream", "level", "isActive", "createdAt") VALUES
      ('${classOne}', '${schoolOne}', 'Basic 7', 'A', 7, true, now());
    INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
      ('${yearOne}', '${schoolOne}', '2025/2026', '2026-01-01', '2026-12-31', 'ACTIVE', now());
    INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
      ('${termOne}', '${schoolOne}', '${yearOne}', 1, 'Michaelmas', '2026-01-05', '2026-04-03', 'COMPLETED', now()),
      ('${termTwo}', '${schoolOne}', '${yearOne}', 2, 'Lent', '2026-05-05', '2026-08-14', 'ACTIVE', now()),
      ('${termThree}', '${schoolOne}', '${yearOne}', 3, 'Whitsun', '2026-09-08', '2026-12-18', 'PLANNED', now());
    INSERT INTO "User" ("id", "fullName", "status", "createdAt", "updatedAt") VALUES
      ('11111111-1111-4111-8111-111111111111', 'Bursar', 'ACTIVE', now(), now());
    INSERT INTO "SchoolMembership" ("id", "schoolId", "userId", "status", "joinedAt", "createdAt") VALUES
      ('${membership}', '${schoolOne}', '11111111-1111-4111-8111-111111111111', 'ACTIVE', now(), now());
    INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "gender", "status", "createdAt", "updatedAt") VALUES
      ('${student}', '${schoolOne}', 'ADM-701', 'Ama Serwaa', 'FEMALE', 'ACTIVE', now(), now());
    INSERT INTO "StudentInvoice" ("id", "schoolId", "studentId", "classId", "termId", "invoiceNumber", "totalAmount", "discountAmount", "discountReason", "amountPaid", "status", "dueDate", "createdAt", "updatedAt") VALUES
      ('${invoiceOne}', '${schoolOne}', '${student}', '${classOne}', '${termOne}', 'INV-0001', 500.00, 100.00, 'Two-children staff waiver', 200.00, 'PARTIAL', '2026-02-28', now(), now()),
      ('${invoiceTwo}', '${schoolOne}', '${student}', '${classOne}', '${termTwo}', 'INV-0002', 300.00, 0.00, NULL, 100.00, 'PARTIAL', '2026-06-30', now(), now()),
      ('${invoiceVoid}', '${schoolOne}', '${student}', '${classOne}', '${termThree}', 'INV-0003', 40.00, 0.00, NULL, 0.00, 'VOID', NULL, now(), now());
    INSERT INTO "FeePayment" ("id", "schoolId", "studentId", "amount", "method", "providerReference", "receiptNumber", "paidAt", "status", "reversedAt", "reversedByMembershipId", "reversalReason", "recordedByMembershipId", "createdAt") VALUES
      ('${paymentSplit}', '${schoolOne}', '${student}', 300.00, 'MOMO', 'MOMO-777', 'RCP-0001', '2026-03-02', 'RECORDED', NULL, NULL, NULL, '${membership}', now()),
      ('${paymentReversed}', '${schoolOne}', '${student}', 50.00, 'CASH', NULL, 'RCP-0002', '2026-03-05', 'REVERSED', '2026-03-06', '${membership}', 'Amount paid against the wrong student', NULL, now());
    INSERT INTO "PaymentAllocation" ("id", "schoolId", "paymentId", "invoiceId", "amount", "createdAt") VALUES
      ('e1000000-0000-4000-8000-000000000001', '${schoolOne}', '${paymentSplit}', '${invoiceOne}', 200.00, now()),
      ('e1000000-0000-4000-8000-000000000002', '${schoolOne}', '${paymentSplit}', '${invoiceTwo}', 100.00, now());
  `);
  return db;
}

const invoicesSql = (schoolId: string, termId: string | null) => `
  SELECT
    invoice."invoiceNumber",
    student."admissionNumber",
    student."fullName" AS "studentName",
    school_class."name" AS "className",
    school_class."stream" AS "classStream",
    year."name" AS "academicYearName",
    term."name" AS "termName",
    invoice."totalAmount"::text AS "totalAmount",
    invoice."discountAmount"::text AS "discountAmount",
    invoice."discountReason",
    invoice."amountPaid"::text AS "amountPaid",
    (invoice."totalAmount" - invoice."discountAmount" - invoice."amountPaid")::text AS "outstandingAmount",
    invoice."status"::text AS "status",
    to_char(invoice."dueDate", 'YYYY-MM-DD') AS "dueDate",
    to_char(invoice."createdAt", 'YYYY-MM-DD') AS "createdAt"
  FROM "StudentInvoice" AS invoice
  JOIN "Student" AS student ON student."id" = invoice."studentId" AND student."schoolId" = invoice."schoolId"
  JOIN "SchoolClass" AS school_class ON school_class."id" = invoice."classId" AND school_class."schoolId" = invoice."schoolId"
  JOIN "Term" AS term ON term."id" = invoice."termId" AND term."schoolId" = invoice."schoolId"
  JOIN "AcademicYear" AS year ON year."id" = term."academicYearId" AND year."schoolId" = term."schoolId"
  WHERE invoice."schoolId" = '${schoolId}'::uuid
    AND invoice."status" <> 'VOID'
    AND (${termId ? `'${termId}'` : "NULL"}::uuid IS NULL OR invoice."termId" = ${termId ? `'${termId}'` : "NULL"}::uuid)
  ORDER BY year."startsOn" DESC, term."startsOn" DESC, student."fullName", invoice."invoiceNumber"
  LIMIT 1001
`;

const paymentsSql = (schoolId: string, termId: string | null) => `
  WITH allocation_summary AS (
    SELECT allocation."paymentId",
           COUNT(*)::int AS "invoiceCount",
           MIN(invoice."invoiceNumber") AS "invoiceNumber"
    FROM "PaymentAllocation" AS allocation
    JOIN "StudentInvoice" AS invoice ON invoice."id" = allocation."invoiceId" AND invoice."schoolId" = allocation."schoolId"
    WHERE allocation."schoolId" = '${schoolId}'::uuid
    GROUP BY allocation."paymentId"
  )
  SELECT
    payment."receiptNumber",
    to_char(payment."paidAt", 'YYYY-MM-DD') AS "paidAt",
    student."admissionNumber",
    student."fullName" AS "studentName",
    payment."method"::text AS "method",
    payment."providerReference",
    payment."amount"::text AS "amount",
    payment."status"::text AS "status",
    to_char(payment."reversedAt", 'YYYY-MM-DD') AS "reversedAt",
    payment."reversalReason",
    summary."invoiceCount",
    summary."invoiceNumber",
    recorder_user."fullName" AS "recordedBy"
  FROM "FeePayment" AS payment
  JOIN "Student" AS student ON student."id" = payment."studentId" AND student."schoolId" = payment."schoolId"
  LEFT JOIN allocation_summary AS summary ON summary."paymentId" = payment."id"
  LEFT JOIN "SchoolMembership" AS recorder ON recorder."id" = payment."recordedByMembershipId" AND recorder."schoolId" = payment."schoolId"
  LEFT JOIN "User" AS recorder_user ON recorder_user."id" = recorder."userId"
  WHERE payment."schoolId" = '${schoolId}'::uuid
    AND (${termId ? `'${termId}'` : "NULL"}::uuid IS NULL OR EXISTS (
      SELECT 1
      FROM "PaymentAllocation" AS scoped
      JOIN "StudentInvoice" AS scoped_invoice
        ON scoped_invoice."id" = scoped."invoiceId" AND scoped_invoice."schoolId" = scoped."schoolId"
      WHERE scoped."paymentId" = payment."id"
        AND scoped."schoolId" = payment."schoolId"
        AND scoped_invoice."termId" = ${termId ? `'${termId}'` : "NULL"}::uuid
    ))
  ORDER BY payment."paidAt" DESC, payment."createdAt" DESC
  LIMIT 1001
`;

describe("finance invoice export query", () => {
  it("reports the outstanding balance after the recorded discount", async () => {
    const db = await createMigratedDatabase();
    try {
      const rows = (await db.query<Record<string, string>>(invoicesSql(schoolOne, null))).rows;
      // INV-0003 exists but is voided, so it is out of the file entirely.
      const all = await db.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM "StudentInvoice" WHERE "schoolId" = '${schoolOne}'`);
      expect(all.rows[0]?.count).toBe(3);
      expect(rows.map((row) => row.invoiceNumber)).toEqual(["INV-0002", "INV-0001"]);
      expect(rows[1]).toMatchObject({
        totalAmount: "500.00",
        discountAmount: "100.00",
        amountPaid: "200.00",
        outstandingAmount: "200.00",
        status: "PARTIAL",
        dueDate: "2026-02-28",
        className: "Basic 7",
        termName: "Michaelmas",
        academicYearName: "2025/2026",
      });
      expect(rows[1]?.discountReason).toBe("Two-children staff waiver");
    } finally {
      await db.close();
    }
  });

  it("narrows to one term when a term is chosen", async () => {
    const db = await createMigratedDatabase();
    try {
      const rows = (await db.query<Record<string, string>>(invoicesSql(schoolOne, termOne))).rows;
      expect(rows.map((row) => row.invoiceNumber)).toEqual(["INV-0001"]);
      const otherSchool = (await db.query<Record<string, string>>(invoicesSql(schoolTwo, null))).rows;
      expect(otherSchool).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe("finance payment export query", () => {
  it("keeps one row per receipt even when it covered several invoices", async () => {
    const db = await createMigratedDatabase();
    try {
      const rows = (await db.query<Record<string, string | number | null>>(paymentsSql(schoolOne, null))).rows;
      expect(rows.map((row) => row.receiptNumber)).toEqual(["RCP-0002", "RCP-0001"]);
      const split = rows.find((row) => row.receiptNumber === "RCP-0001");
      expect(split).toMatchObject({
        amount: "300.00",
        status: "RECORDED",
        invoiceCount: 2,
        invoiceNumber: "INV-0001",
        recordedBy: "Bursar",
        method: "MOMO",
        providerReference: "MOMO-777",
      });
      const reversed = rows.find((row) => row.receiptNumber === "RCP-0002");
      expect(reversed).toMatchObject({ status: "REVERSED", reversalReason: "Amount paid against the wrong student", recordedBy: null });
    } finally {
      await db.close();
    }
  });

  it("filters receipts by the term their allocation landed in", async () => {
    const db = await createMigratedDatabase();
    try {
      const lent = (await db.query<Record<string, string>>(paymentsSql(schoolOne, termTwo))).rows;
      expect(lent.map((row) => row.receiptNumber)).toEqual(["RCP-0001"]);
      // An unallocated reversed receipt belongs to no term, so a term-scoped file
      // leaves it out rather than guessing where the money went.
      const michaelmas = (await db.query<Record<string, string>>(paymentsSql(schoolOne, termOne))).rows;
      expect(michaelmas.map((row) => row.receiptNumber)).toEqual(["RCP-0001"]);
      expect((michaelmas[0] as Record<string, unknown>).invoiceNumber).toBe("INV-0001");
    } finally {
      await db.close();
    }
  });
});
