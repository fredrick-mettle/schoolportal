import { readFile, readdir } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { normalizeGhanaPhone } from "@/lib/phone";
import { censusDiff, censusSql } from "../../scripts/demo/apply-seed";
import { buildDemoSeed, SCHOOL_SLUG, type DemoSeedExpectations } from "../../scripts/demo/generate-seed";

/**
 * Guards `scripts/demo/generate-seed.ts`, the generator behind the hosted
 * preview's demo workspace. Nothing in the application depends on the seed at
 * runtime — but a schema change silently breaks it, and a preview without demo
 * data looks like a broken product. This turns that failure into a test run.
 *
 * It applies every migration to a real PostgreSQL (PGlite), runs the generated
 * SQL, and asserts both the row counts and the invariants the screens rely on:
 * one primary guardian per pupil except the household that deliberately has
 * none, absence streaks long enough to cross the alert threshold, invoice status
 * agreeing with recorded allocations, and no row visible to the runtime role
 * until `app.current_school_id` names the demo school — which also proves every
 * seeded row carries the right `schoolId`.
 *
 * The digest below is a well-formed bcrypt string, not a usable password: the
 * generator only requires a valid shape, so no real digest can end up committed
 * and nothing here needs to call bcrypt.
 */

const DEMO_PASSWORD_HASH = "$2b$12$00000000000000000000000000000000000000000000000000000";
/** `id(1)` and `id(11)` of the generator's id block: the school and Michaelmas. */
const SCHOOL_ID = "5eed0000-0000-4000-8000-000000000001";
const MICHAELMAS_ID = "5eed0000-0000-4000-8000-00000000000b";
const RUNTIME_ROLE = "schooldesk_demo_seed_role";

const { sql, expected } = buildDemoSeed({ passwordHash: DEMO_PASSWORD_HASH });

async function countRows(db: PGlite, from: string): Promise<number> {
  const result = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${from}`);
  return Number(result.rows[0]?.n ?? -1);
}

async function amountText(db: PGlite, query: string): Promise<string> {
  const result = await db.query<{ total: string | null }>(query);
  return result.rows[0]?.total ?? "NULL";
}

async function singleNumber(db: PGlite, query: string): Promise<number> {
  const result = await db.query<{ n: string | null }>(query);
  return Number(result.rows[0]?.n ?? -1);
}

describe("demo preview seed", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    const entries = await readdir("prisma/migrations", { withFileTypes: true });
    for (const directory of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
      await db.exec(await readFile(`prisma/migrations/${directory}/migration.sql`, "utf8"));
    }
    await db.exec(sql);
  }, 180_000);

  afterAll(async () => {
    await db?.close();
  });

  it("loads the whole workspace without violating a single constraint", async () => {
    const tables: Array<[string, keyof DemoSeedExpectations]> = [
      ['"School"', "schools"],
      ['"User"', "users"],
      ['"SchoolMembership"', "memberships"],
      ['"SchoolMembershipRole"', "membershipRoles"],
      ['"ParentProfile"', "parentProfiles"],
      ['"Student"', "students"],
      ['"StudentEnrollment"', "enrollments"],
      ['"StudentGuardian"', "guardianLinks"],
      ['"AttendanceRecord"', "attendanceRows"],
      ['"StudentInvoice"', "invoices"],
      ['"InvoiceLineItem"', "invoiceLineItems"],
      ['"FeePayment"', "receipts"],
      ['"PaymentAllocation"', "allocations"],
      ['"FeeStructure"', "feeStructures"],
      ['"FeeStructureItem"', "feeStructureItems"],
      ['"TeacherProfile"', "teacherProfiles"],
      ['"ClassSubjectAssignment"', "classSubjectAssignments"],
      ['"Term"', "terms"],
      ['"SchoolClass"', "classes"],
      ['"Subject"', "subjects"],
      ['"CalendarEvent"', "calendarEvents"],
    ];
    for (const [table, key] of tables) {
      await expect(countRows(db, table), `${table} row count`).resolves.toBe(expected[key]);
    }
    // Scratch tables must not survive: the seed runs as one transaction, and a
    // leftover "demoAbsence" would mean the COMMIT never happened.
    await expect(countRows(db, "information_schema.tables WHERE table_name = 'demoabsence'")).resolves.toBe(0);
  }, 60_000);

  it("records consent for every pupil except the two the office is chasing", async () => {
    expect(await countRows(db, '"Student" WHERE "consentCollectedAt" IS NOT NULL')).toBe(expected.pupilsWithConsent);
    expect(await countRows(db, '"Student" WHERE "consentCollectedAt" IS NULL')).toBe(expected.pupilsWithoutConsent);
    expect(expected.pupilsWithConsent).toBe(22);
    expect(expected.pupilsWithoutConsent).toBe(2);
    // The all-or-nothing CHECK means a half-filled consent set cannot exist, so
    // the two outstanding pupils are null across all four columns.
    const partial = await countRows(
      db,
      `"Student"
        WHERE ("consentMethod" IS NULL) <> ("consentCollectedAt" IS NULL)
           OR ("consentMethod" IS NULL) <> ("consentByMembershipId" IS NULL)`,
    );
    expect(partial).toBe(0);
  }, 60_000);

  it("leaves exactly the households the warnings point at without a primary contact", async () => {
    const orphaned = await db.query<{ admission: string }>(
      `SELECT student."admissionNumber" AS "admission" FROM "Student" AS student
        WHERE NOT EXISTS (
          SELECT 1 FROM "StudentGuardian" AS link
          WHERE link."studentId" = student."id" AND link."isPrimary"
        )
        ORDER BY student."admissionNumber"`,
    );
    expect(orphaned.rows.map((row) => row.admission)).toEqual(["ADM-2026-012", "ADM-2026-022"]);
    expect(expected.pupilsWithoutPrimaryGuardian).toBe(2);

    // The number of contacts on the deliberately imperfect households: pupil 012
    // has none, pupil 022 has two non-primary contacts.
    const linkCounts = await db.query<{ admission: string; n: string }>(
      `SELECT student."admissionNumber" AS "admission", count(link."id")::text AS n
         FROM "Student" AS student
         LEFT JOIN "StudentGuardian" AS link ON link."studentId" = student."id"
         WHERE student."admissionNumber" IN ('ADM-2026-012', 'ADM-2026-022', 'ADM-2026-003')
         GROUP BY student."admissionNumber"
         ORDER BY student."admissionNumber"`,
    );
    expect(linkCounts.rows.map((row) => `${row.admission}:${row.n}`)).toEqual([
      "ADM-2026-003:2",
      "ADM-2026-012:0",
      "ADM-2026-022:2",
    ]);
  }, 60_000);

  it("marks every covered school day exactly once, on weekdays inside the term", async () => {
    const perStatus = await db.query<{ status: string; n: string }>(
      `SELECT "status"::text AS "status", count(*)::text AS n FROM "AttendanceRecord" GROUP BY "status"`,
    );
    const seen = new Map(perStatus.rows.map((row) => [row.status, Number(row.n)]));
    expect(seen.get("PRESENT")).toBe(expected.presentDays);
    expect(seen.get("ABSENT")).toBe(expected.absentDays);
    expect(seen.get("LATE")).toBe(expected.lateDays);
    expect(seen.get("EXCUSED")).toBe(expected.excusedDays);
    expect(expected.attendanceRows).toBe(677);

    const offTerm = await countRows(
      db,
      `"AttendanceRecord" AS record
        JOIN "Term" AS term ON term."id" = '${MICHAELMAS_ID}'::uuid
        WHERE extract(isodow FROM record."attendanceDate") > 5
           OR record."attendanceDate" NOT BETWEEN term."startsOn" AND term."endsOn"`,
    );
    expect(offTerm).toBe(0);

    // The one-pupil-per-day uniqueness is an index, so a duplicate would have
    // aborted the insert; the distinct count here proves the register is one row
    // per pupil per day and that the unmarked pupil really has nothing.
    expect(await singleNumber(db, `SELECT count(DISTINCT "studentId")::text AS n FROM "AttendanceRecord"`))
      .toBe(expected.markedPupils);
    expect(expected.markedPupils).toBe(23);
    const unmarked = await db.query<{ admission: string }>(
      `SELECT student."admissionNumber" AS "admission" FROM "Student" AS student
        WHERE NOT EXISTS (SELECT 1 FROM "AttendanceRecord" AS record WHERE record."studentId" = student."id")`,
    );
    expect(unmarked.rows.map((row) => row.admission)).toEqual(["ADM-2026-024"]);
  }, 60_000);

  it("builds absence streaks that cross the alert threshold", async () => {
    // Streak = consecutive *marked school days* that are all ABSENT, so a
    // Friday-to-Monday run counts. `dayOrdinal - absentOrdinal` is constant
    // within such a run and changes across any gap.
    const streaks = await db.query<{ admission: string; longest: string }>(
      `WITH marked AS (
         SELECT "studentId", "attendanceDate", "status",
                row_number() OVER (PARTITION BY "studentId" ORDER BY "attendanceDate") AS "dayOrdinal"
         FROM "AttendanceRecord"
       ), absent AS (
         SELECT "studentId",
                "dayOrdinal" - row_number() OVER (PARTITION BY "studentId" ORDER BY "attendanceDate") AS "island"
         FROM marked WHERE "status" = 'ABSENT'::"AttendanceStatus"
       ), runs AS (
         SELECT student."admissionNumber" AS "admission", absent."island", count(*)::int AS "length"
         FROM "absent" AS absent
         JOIN "Student" AS student ON student."id" = absent."studentId"
         GROUP BY student."admissionNumber", absent."island"
       )
       SELECT "admission", max("length")::text AS "longest" FROM "runs"
        WHERE "length" >= 3 GROUP BY "admission" ORDER BY "admission"`,
    );
    expect(streaks.rows.map((row) => `${row.admission}:${row.longest}`)).toEqual([
      "ADM-2026-003:5",
      "ADM-2026-004:3",
      "ADM-2026-008:6",
      "ADM-2026-014:3",
    ]);
    expect(expected.absentDays).toBe(32);

    // The list a visitor actually sees is *not* driven by run length:
    // `getAttendanceReportWorkspace` flags a pupil when their total absences inside
    // the selected term reach `absenceAlertDays`
    // (`students.filter((row) => row.absentDays >= threshold)`), per class. Pinned
    // here, class by class, so the preview notes can say what the screen shows
    // without anyone having to click through it to find out.
    const flagged = await db.query<{ cls: string; admission: string; days: string }>(
      `SELECT cls."name" || ' ' || cls."stream" AS "cls",
              st."admissionNumber" AS "admission",
              count(*) FILTER (WHERE ar."status" = 'ABSENT'::"AttendanceStatus")::text AS "days"
         FROM "AttendanceRecord" AS ar
         JOIN "SchoolClass" AS cls ON cls."id" = ar."classId"
         JOIN "Student" AS st ON st."id" = ar."studentId"
         JOIN "Term" AS term ON term."id" = $1
          AND ar."attendanceDate" BETWEEN term."startsOn" AND term."endsOn"
        GROUP BY cls."name", cls."stream", st."admissionNumber"
        HAVING count(*) FILTER (WHERE ar."status" = 'ABSENT'::"AttendanceStatus")
             >= (SELECT "absenceAlertDays" FROM "SchoolSettings" LIMIT 1)
        ORDER BY cls."name", cls."stream", count(*) FILTER (WHERE ar."status" = 'ABSENT'::"AttendanceStatus") DESC,
                 st."admissionNumber"`,
      [MICHAELMAS_ID],
    );
    expect(flagged.rows.map((row) => `${row.cls}|${row.admission}|${row.days}`)).toEqual([
      "Basic 3 A|ADM-2026-008|6",
      "Basic 3 A|ADM-2026-003|5",
      "Basic 3 A|ADM-2026-004|3",
      "Basic 4 A|ADM-2026-014|3",
    ]);
  }, 60_000);

  it("keeps invoice status, discounts, and recorded payments consistent", async () => {
    expect(await amountText(db, `SELECT sum("totalAmount")::text AS "total" FROM "StudentInvoice"`))
      .toBe(expected.billed);
    expect(await amountText(db, `SELECT sum("discountAmount")::text AS "total" FROM "StudentInvoice"`))
      .toBe(expected.waived);
    expect(await amountText(db, `SELECT sum("amountPaid")::text AS "total" FROM "StudentInvoice"`))
      .toBe(expected.collected);
    expect(await amountText(
      db,
      `SELECT (sum("totalAmount") - sum("discountAmount") - sum("amountPaid"))::text AS "total" FROM "StudentInvoice"`,
    )).toBe(expected.outstanding);

    // Line items must add up to the invoice total, which no constraint covers.
    expect(await countRows(
      db,
      `"StudentInvoice" AS invoice
        WHERE (SELECT sum(item."amount") FROM "InvoiceLineItem" AS item WHERE item."invoiceId" = invoice."id")
              <> invoice."totalAmount"`,
    )).toBe(0);
    // amountPaid tracks the RECORDED allocations, and no invoice is collected
    // beyond its discounted total (the CHECK constraint, restated as a count).
    expect(await countRows(
      db,
      `"StudentInvoice" AS invoice
        WHERE invoice."amountPaid" <> COALESCE((
          SELECT sum(alloc."amount") FROM "PaymentAllocation" AS alloc
          JOIN "FeePayment" AS pay ON pay."id" = alloc."paymentId"
          WHERE alloc."invoiceId" = invoice."id" AND pay."status" = 'RECORDED'::"FeePaymentStatus"
        ), 0)`,
    )).toBe(0);

    const statuses = await db.query<{ status: string; n: string }>(
      `SELECT "status"::text AS "status", count(*)::text AS n FROM "StudentInvoice" GROUP BY "status"`,
    );
    const seen = new Map(statuses.rows.map((row) => [row.status, Number(row.n)]));
    expect(seen.get("PAID")).toBe(expected.paidInvoices);
    expect(seen.get("PARTIAL")).toBe(expected.partialInvoices);
    expect(seen.get("UNPAID")).toBe(expected.unpaidInvoices);
    expect(expected.discountedInvoices).toBe(3);
  }, 60_000);

  it("reverses exactly one receipt, with the full audit trail attached", async () => {
    const reversed = await db.query<{ number: string; reason: string | null; amount: string }>(
      `SELECT "receiptNumber" AS "number", "reversalReason" AS "reason", "amount"::text AS "amount"
         FROM "FeePayment" WHERE "status" = 'REVERSED'::"FeePaymentStatus"`,
    );
    expect(reversed.rows.length).toBe(1);
    expect(reversed.rows[0]?.number).toBe(expected.reversedReceiptNumber);
    expect(expected.reversedReceiptNumber).toBe("RCP-2026-0009");
    expect(reversed.rows[0]?.reason).toBeTruthy();
    expect(reversed.rows[0]?.amount).toBe("960.00");
    // A reversal must not leak into the collected total: the pupil's invoice
    // stays UNPAID with nothing against it, and the allocation row survives.
    const reversedInvoice = await db.query<{ status: string; paid: string }>(
      `SELECT invoice."status"::text AS "status", invoice."amountPaid"::text AS "paid"
         FROM "StudentInvoice" AS invoice
         JOIN "Student" AS student ON student."id" = invoice."studentId"
         WHERE student."admissionNumber" = 'ADM-2026-002'`,
    );
    expect(reversedInvoice.rows[0]).toEqual({ status: "UNPAID", paid: "0.00" });
    expect(await countRows(db, `"PaymentAllocation" AS alloc
      JOIN "FeePayment" AS pay ON pay."id" = alloc."paymentId"
      WHERE pay."status" = 'REVERSED'::"FeePaymentStatus"`)).toBe(1);
  }, 60_000);

  it("is invisible to the runtime role until the tenant context names the demo school", async () => {
    await db.exec(`
      CREATE ROLE ${RUNTIME_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
      GRANT USAGE ON SCHEMA public TO ${RUNTIME_ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${RUNTIME_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${RUNTIME_ROLE};
      SET ROLE ${RUNTIME_ROLE};
    `);
    try {
      const withoutContext = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM "Student"`);
      expect(withoutContext.rows[0]?.n).toBe("0");
      // Every pupil carries the demo school's id, so the scoped read sees all 24.
      await db.exec(`SELECT set_config('app.current_school_id', '${SCHOOL_ID}', false);`);
      const scoped = await db.query<{ k: string; n: string }>(
        `SELECT 'students' AS "k", count(*)::text AS "n" FROM "Student"
         UNION ALL SELECT 'attendance', count(*)::text FROM "AttendanceRecord"
         UNION ALL SELECT 'invoices', count(*)::text FROM "StudentInvoice"
         UNION ALL SELECT 'guardians', count(*)::text FROM "StudentGuardian"`,
      );
      expect(Object.fromEntries(scoped.rows.map((row) => [row.k, Number(row.n)]))).toEqual({
        students: expected.students,
        attendance: expected.attendanceRows,
        invoices: expected.invoices,
        guardians: expected.guardianLinks,
      });
      // And a foreign school id sees nothing, which is the property that matters
      // for a multi-tenant preview database.
      await db.exec(`SELECT set_config('app.current_school_id',
        '00000000-0000-4000-8000-0000000000ff', false);`);
      const foreign = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM "Student"`);
      expect(foreign.rows[0]?.n).toBe("0");
    } finally {
      await db.exec(`RESET ROLE;`);
    }
  }, 60_000);

  it("answers the self-checking census the operator script runs", async () => {
    // `apply-seed.ts` will not COMMIT unless this query, run against the real
    // database, agrees with the generator key for key. A column name that only
    // exists here (the first version asked for `FeePayment.number`, which is
    // `receiptNumber`) is therefore caught here rather than by a deployment build
    // that rolls back a fully applied seed.
    // The census is keyed on the slug, which is the handle an operator types.
    const result = await db.query<Record<string, string>>(censusSql(), [SCHOOL_SLUG]);
    expect(censusDiff(expected, result.rows[0] ?? {})).toEqual([]);
  }, 60_000);

  it("refuses to run twice against the same database", async () => {
    await expect(db.exec(sql)).rejects.toThrow(/refusing to seed twice/);
    // The guard aborts the seed's transaction, which is the point: nothing from
    // the second run is applied. Close the aborted transaction before checking.
    await db.exec("ROLLBACK;");
    expect(await countRows(db, '"Student"')).toBe(expected.students);
    expect(await countRows(db, '"AttendanceRecord"')).toBe(expected.attendanceRows);
  }, 60_000);

  it("is deterministic and carries no credential beyond the digest it was given", () => {
    expect(buildDemoSeed({ passwordHash: DEMO_PASSWORD_HASH }).sql).toBe(sql);
    expect(sql).toContain(DEMO_PASSWORD_HASH);
    expect(sql).not.toContain("--hash");
    expect(() => buildDemoSeed({ passwordHash: "" })).toThrow(/bcrypt digest/);
  }, 30_000);

  it("seeds phone numbers the application's own validator already accepts", async () => {
    // `normalizeGhanaPhone` runs before every write on the school-setup, staff, and
    // guardian routes, so a stored number that is not already canonical in E.164
    // makes an untouched form reject the value the form displayed. Row counts can
    // never show that; the demo would just look broken.
    const phones = await db.query<{ label: string; value: string }>(`
      SELECT 'user' AS label, "phoneE164" AS value FROM "User" WHERE "phoneE164" IS NOT NULL
      UNION ALL SELECT 'school', "phone" FROM "SchoolSettings" WHERE "phone" IS NOT NULL
      ORDER BY 1, 2`);
    // Every account carries a phone (the guardian lookup depends on it), plus the
    // school's own contact line. `ParentProfile` deliberately has no phone column:
    // a guardian's number belongs to the user, so one edit keeps both in step.
    expect(phones.rows.length).toBe(expected.users + 1);
    for (const row of phones.rows) {
      expect(`${row.label} ${row.value}`).toBe(`${row.label} ${normalizeGhanaPhone(row.value)}`);
    }
  }, 30_000);

  it("keeps the credentials and the platform role the handover promises", async () => {
    // Four staff accounts share the one digest the operator passed in; the 25
    // guardian contacts are invited users with no password, because there is no
    // parent portal to sign in to yet. And the platform sign-in is only a platform
    // sign-in while `PlatformRoleAssignment` carries a row.
    const credentials = await db.query<{ n: string }>(`
      SELECT count(*)::text AS n FROM "User"
      WHERE "email" IS NOT NULL AND "passwordHash" = '${DEMO_PASSWORD_HASH}'`);
    expect(Number(credentials.rows[0]?.n)).toBe(4);
    const invited = await db.query<{ n: string }>(`
      SELECT count(*)::text AS n FROM "User" WHERE "email" IS NULL AND "passwordHash" IS NULL`);
    expect(Number(invited.rows[0]?.n)).toBe(expected.users - 4);
    const platform = await db.query<{ email: string; role: string }>(`
      SELECT u."email" AS email, p."role" AS role FROM "PlatformRoleAssignment" p
      JOIN "User" u ON u."id" = p."userId" ORDER BY u."email"`);
    expect(platform.rows).toEqual([{ email: "platform@akosua-demo.test", role: "SUPER_ADMIN" }]);
  }, 30_000);
});
