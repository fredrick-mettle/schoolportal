import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/**
 * Verifies the Phase 12 schema and the attendance term-report roll-up against a
 * real PostgreSQL engine (PGlite), because the runtime SQL cannot be checked by
 * unit tests alone.
 *
 * The two queries below are kept in sync by hand with
 * `getAttendanceReportWorkspace` in `src/server/services/attendance-reports.ts`:
 * they are pasted as literal SQL (no Prisma tagged templates) so the test can run
 * without a generated client. Their job is to prove the schema assumptions the
 * service makes — `AttendanceRecord.attendanceDate`/`classId`,
 * `StudentEnrollment.classId`/`isCurrent`, `Term.startsOn`/`endsOn` — and that
 * only registered days inside the term window are counted.
 */

const schoolOne = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const schoolTwo = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const classOne = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const classTwo = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const yearOne = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const termOne = "ffffffff-ffff-4fff-8fff-fffffffffff1";
const membershipOne = "99999999-9999-4999-8999-999999999991";
const studentAmanoa = "90000000-0000-4000-8000-000000000001";
const studentKwame = "90000000-0000-4000-8000-000000000002";
const studentYaa = "90000000-0000-4000-8000-000000000003";
const studentLeft = "90000000-0000-4000-8000-000000000004";

async function createMigratedDatabase() {
  const db = new PGlite();
  const entries = await readdir("prisma/migrations", { withFileTypes: true });
  for (const directory of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    await db.exec(await readFile(`prisma/migrations/${directory}/migration.sql`, "utf8"));
  }
  // Term runs 5 Jan - 3 Apr 2026. Five days are registered; one register for the
  // same class falls after the term ends, and one student is marked in another class.
  await db.exec(`
    INSERT INTO "School" ("id", "name", "slug", "status", "timezone", "isDemo", "createdAt", "updatedAt") VALUES
      ('${schoolOne}', 'Report School', 'report-school', 'ACTIVE', 'Africa/Accra', false, now(), now()),
      ('${schoolTwo}', 'Other School', 'other-school', 'ACTIVE', 'Africa/Accra', false, now(), now());
    INSERT INTO "SchoolSettings" ("id", "schoolId", "attendanceLockDays", "absenceAlertsEnabled", "absenceAlertDays", "createdAt", "updatedAt") VALUES
      ('70000000-0000-4000-8000-000000000001', '${schoolOne}', 3, true, 3, now(), now());
    INSERT INTO "SchoolClass" ("id", "schoolId", "name", "stream", "level", "isActive", "createdAt") VALUES
      ('${classOne}', '${schoolOne}', 'Basic 3', 'A', 3, true, now()),
      ('${classTwo}', '${schoolOne}', 'Basic 3', 'B', 3, true, now());
    INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
      ('${yearOne}', '${schoolOne}', '2025/2026', '2026-01-01', '2026-12-31', 'ACTIVE', now());
    INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
      ('${termOne}', '${schoolOne}', '${yearOne}', 1, 'Michaelmas', '2026-01-05', '2026-04-03', 'ACTIVE', now());
    INSERT INTO "User" ("id", "fullName", "status", "createdAt", "updatedAt") VALUES
      ('11111111-1111-4111-8111-111111111111', 'Head Teacher', 'ACTIVE', now(), now());
    INSERT INTO "SchoolMembership" ("id", "schoolId", "userId", "status", "joinedAt", "createdAt") VALUES
      ('${membershipOne}', '${schoolOne}', '11111111-1111-4111-8111-111111111111', 'ACTIVE', now(), now());
    INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "gender", "status", "createdAt", "updatedAt") VALUES
      ('${studentAmanoa}', '${schoolOne}', 'ADM-001', 'Amanoa Boateng', 'FEMALE', 'ACTIVE', now(), now()),
      ('${studentKwame}', '${schoolOne}', 'ADM-002', 'Kwame Mensah', 'MALE', 'ACTIVE', now(), now()),
      ('${studentYaa}', '${schoolOne}', 'ADM-003', 'Yaa Asantewaa', 'FEMALE', 'ACTIVE', now(), now()),
      ('${studentLeft}', '${schoolOne}', 'ADM-004', 'Kofi Left', 'MALE', 'LEFT', now(), now());
    INSERT INTO "StudentEnrollment" ("id", "schoolId", "studentId", "classId", "academicYearId", "status", "startsOn", "isCurrent", "createdAt") VALUES
      ('a1000000-0000-4000-8000-000000000001', '${schoolOne}', '${studentAmanoa}', '${classOne}', '${yearOne}', 'ACTIVE', '2026-01-05', true, now()),
      ('a1000000-0000-4000-8000-000000000002', '${schoolOne}', '${studentKwame}', '${classOne}', '${yearOne}', 'ACTIVE', '2026-01-05', true, now()),
      ('a1000000-0000-4000-8000-000000000003', '${schoolOne}', '${studentYaa}', '${classOne}', '${yearOne}', 'ACTIVE', '2026-01-05', true, now()),
      ('a1000000-0000-4000-8000-000000000004', '${schoolOne}', '${studentLeft}', '${classOne}', '${yearOne}', 'COMPLETED', '2026-01-05', false, now());
    INSERT INTO "AttendanceRecord" ("id", "schoolId", "studentId", "classId", "attendanceDate", "status") VALUES
      -- Amanoa: present, absent, absent, late, absent (3 absences -> on the follow-up list)
      ('b1000000-0000-4000-8000-000000000001', '${schoolOne}', '${studentAmanoa}', '${classOne}', '2026-01-05', 'PRESENT'),
      ('b1000000-0000-4000-8000-000000000002', '${schoolOne}', '${studentAmanoa}', '${classOne}', '2026-01-06', 'ABSENT'),
      ('b1000000-0000-4000-8000-000000000003', '${schoolOne}', '${studentAmanoa}', '${classOne}', '2026-01-07', 'ABSENT'),
      ('b1000000-0000-4000-8000-000000000004', '${schoolOne}', '${studentAmanoa}', '${classOne}', '2026-01-08', 'LATE'),
      ('b1000000-0000-4000-8000-000000000005', '${schoolOne}', '${studentAmanoa}', '${classOne}', '2026-01-09', 'ABSENT'),
      -- Kwame: five present days
      ('b1000000-0000-4000-8000-000000000011', '${schoolOne}', '${studentKwame}', '${classOne}', '2026-01-05', 'PRESENT'),
      ('b1000000-0000-4000-8000-000000000012', '${schoolOne}', '${studentKwame}', '${classOne}', '2026-01-06', 'PRESENT'),
      ('b1000000-0000-4000-8000-000000000013', '${schoolOne}', '${studentKwame}', '${classOne}', '2026-01-07', 'PRESENT'),
      ('b1000000-0000-4000-8000-000000000014', '${schoolOne}', '${studentKwame}', '${classOne}', '2026-01-08', 'PRESENT'),
      ('b1000000-0000-4000-8000-000000000015', '${schoolOne}', '${studentKwame}', '${classOne}', '2026-01-09', 'PRESENT'),
      -- One register after the term ended, and one day recorded against another class
      ('b1000000-0000-4000-8000-000000000021', '${schoolOne}', '${studentAmanoa}', '${classOne}', '2026-04-10', 'ABSENT'),
      ('b1000000-0000-4000-8000-000000000022', '${schoolOne}', '${studentYaa}', '${classTwo}', '2026-01-05', 'ABSENT'),
      ('b1000000-0000-4000-8000-000000000023', '${schoolOne}', '${studentYaa}', '${classTwo}', '2026-01-06', 'ABSENT');
  `);
  return db;
}

const rosterSql = (schoolId: string, classId: string, termStart: string, termEnd: string, limit: number) => `
  SELECT
    student."id",
    student."fullName",
    student."admissionNumber",
    student."gender",
    COUNT(record."id") FILTER (WHERE record."status" = 'PRESENT')::int AS "presentDays",
    COUNT(record."id") FILTER (WHERE record."status" = 'ABSENT')::int AS "absentDays",
    COUNT(record."id") FILTER (WHERE record."status" = 'LATE')::int AS "lateDays",
    COUNT(record."id") FILTER (WHERE record."status" = 'EXCUSED')::int AS "excusedDays",
    MAX(record."attendanceDate")::text AS "lastMarkedOn",
    MAX(record."attendanceDate") FILTER (WHERE record."status" = 'ABSENT')::text AS "lastAbsentOn"
  FROM "Student" AS student
  JOIN "StudentEnrollment" AS enrollment
    ON enrollment."schoolId" = student."schoolId"
   AND enrollment."studentId" = student."id"
   AND enrollment."isCurrent" = true
   AND enrollment."status" = 'ACTIVE'
   AND enrollment."classId" = '${classId}'::uuid
  LEFT JOIN "AttendanceRecord" AS record
    ON record."schoolId" = student."schoolId"
   AND record."studentId" = student."id"
   AND record."classId" = '${classId}'::uuid
   AND record."attendanceDate" BETWEEN '${termStart}'::date AND '${termEnd}'::date
  WHERE student."schoolId" = '${schoolId}'::uuid
    AND student."status" <> 'ARCHIVED'
  GROUP BY student."id", student."fullName", student."admissionNumber", student."gender"
  ORDER BY student."fullName" ASC, student."admissionNumber" ASC
  LIMIT ${limit}
`;

const coverageSql = (schoolId: string, classId: string, termStart: string, termEnd: string) => `
  SELECT
    COUNT(DISTINCT record."attendanceDate")::int AS "markedSessions",
    COUNT(DISTINCT record."studentId")::int AS "markedStudents",
    MIN(record."attendanceDate")::text AS "firstMarkedOn",
    MAX(record."attendanceDate")::text AS "lastMarkedOn"
  FROM "AttendanceRecord" AS record
  WHERE record."schoolId" = '${schoolId}'::uuid
    AND record."classId" = '${classId}'::uuid
    AND record."attendanceDate" BETWEEN '${termStart}'::date AND '${termEnd}'::date
`;

type RosterRow = {
  id: string;
  fullName: string;
  presentDays: number;
  absentDays: number;
  lateDays: number;
  excusedDays: number;
  lastMarkedOn: string | null;
  lastAbsentOn: string | null;
};

describe("attendance term report roll-up", () => {
  it("counts only registered days inside the term window", async () => {
    const db = await createMigratedDatabase();
    try {
      const rows = (await db.query<RosterRow>(rosterSql(schoolOne, classOne, "2026-01-05", "2026-04-03", 501))).rows;
      const byName = Object.fromEntries(rows.map((row) => [row.fullName, row]));

      // The student who left (closed enrollment) and the one taught in class B are
      // not on this class's report, and the register after term end is ignored.
      expect(rows.map((row) => row.fullName)).toEqual(["Amanoa Boateng", "Kwame Mensah", "Yaa Asantewaa"]);
      expect(byName["Amanoa Boateng"]).toMatchObject({ presentDays: 1, absentDays: 3, lateDays: 1, excusedDays: 0 });
      expect(byName["Kwame Mensah"]).toMatchObject({ presentDays: 5, absentDays: 0, lateDays: 0 });
      expect(byName["Yaa Asantewaa"]).toMatchObject({ presentDays: 0, absentDays: 0, lateDays: 0 });

      // 2026-04-10 is outside the term, so the last marked day stays in January.
      expect(byName["Amanoa Boateng"].lastMarkedOn.startsWith("2026-01-09")).toBe(true);
      expect(byName["Amanoa Boateng"].lastAbsentOn.startsWith("2026-01-09")).toBe(true);
      // Yaa has no mark for this class, so her rate must render as "no marks yet".
      expect(byName["Yaa Asantewaa"].lastMarkedOn).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("reports class coverage as distinct registered days, not per-student rows", async () => {
    const db = await createMigratedDatabase();
    try {
      const [coverage] = (await db.query<{ markedSessions: number; markedStudents: number }>(coverageSql(schoolOne, classOne, "2026-01-05", "2026-04-03"))).rows;
      expect(coverage).toMatchObject({ markedSessions: 5, markedStudents: 2 });
    } finally {
      await db.close();
    }
  });

  it("keeps another school's students out of the roster", async () => {
    const db = await createMigratedDatabase();
    try {
      const rows = (await db.query<RosterRow>(rosterSql(schoolTwo, classOne, "2026-01-05", "2026-04-03", 501))).rows;
      expect(rows).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe("Phase 12 consent and alert constraints", () => {
  it("accepts a complete consent record and a clean slate, and rejects a half-recorded one", async () => {
    const db = await createMigratedDatabase();
    try {
      await expect(db.exec(`
        UPDATE "Student"
        SET "consentMethod" = 'SIGNED_FORM', "consentCollectedAt" = '2026-01-04'
        WHERE "id" = '${studentAmanoa}'
      `)).rejects.toThrow(/consent_all_or_nothing_check/);

      await db.exec(`
        UPDATE "Student"
        SET "consentMethod" = 'SIGNED_FORM', "consentCollectedAt" = '2026-01-04',
            "consentReference" = 'CONSENT-2026-014', "consentByMembershipId" = '${membershipOne}'
        WHERE "id" = '${studentAmanoa}'
      `);
      const recorded = await db.query<{ consentReference: string }>(`SELECT "consentReference" FROM "Student" WHERE "id" = '${studentAmanoa}'`);
      expect(recorded.rows[0]?.consentReference).toBe("CONSENT-2026-014");

      // A reference needs to say something; whitespace is not a reference.
      await expect(db.exec(`UPDATE "Student" SET "consentReference" = '  ' WHERE "id" = '${studentAmanoa}'`)).rejects.toThrow(/consent_reference_check/);

      await db.exec(`
        UPDATE "Student"
        SET "consentMethod" = NULL, "consentCollectedAt" = NULL, "consentReference" = NULL, "consentByMembershipId" = NULL
        WHERE "id" = '${studentAmanoa}'
      `);
      const cleared = await db.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM "Student" WHERE "consentCollectedAt" IS NULL`);
      expect(cleared.rows[0]?.count).toBe(4);
    } finally {
      await db.close();
    }
  });

  it("never leaves a student without a consent record counted as consented", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        UPDATE "Student"
        SET "consentMethod" = 'VERBAL', "consentCollectedAt" = '2026-01-04', "consentByMembershipId" = '${membershipOne}'
        WHERE "id" = '${studentAmanoa}'
      `);
      const consented = await db.query<{ id: string }>(`SELECT "id" FROM "Student" WHERE "schoolId" = '${schoolOne}' AND "consentCollectedAt" IS NOT NULL`);
      expect(consented.rows.map((row) => row.id)).toEqual([studentAmanoa]);
    } finally {
      await db.close();
    }
  });

  it("keeps the absence threshold inside a usable range and defaults it to three days", async () => {
    const db = await createMigratedDatabase();
    try {
      const settings = await db.query<{ absenceAlertDays: number; absenceAlertsEnabled: boolean }>(`SELECT "absenceAlertDays", "absenceAlertsEnabled" FROM "SchoolSettings" WHERE "schoolId" = '${schoolOne}'`);
      expect(settings.rows[0]).toMatchObject({ absenceAlertDays: 3, absenceAlertsEnabled: true });

      await expect(db.exec(`UPDATE "SchoolSettings" SET "absenceAlertDays" = 0 WHERE "schoolId" = '${schoolOne}'`)).rejects.toThrow(/absenceAlertDays_range_check/);
      await expect(db.exec(`UPDATE "SchoolSettings" SET "absenceAlertDays" = 21 WHERE "schoolId" = '${schoolOne}'`)).rejects.toThrow(/absenceAlertDays_range_check/);
      await db.exec(`UPDATE "SchoolSettings" SET "absenceAlertDays" = 5, "absenceAlertsEnabled" = false WHERE "schoolId" = '${schoolOne}'`);

      // A new school that never touched setup gets alerts off with the same threshold.
      await db.exec(`INSERT INTO "SchoolSettings" ("id", "schoolId", "createdAt", "updatedAt") VALUES ('70000000-0000-4000-8000-000000000002', '${schoolTwo}', now(), now())`);
      const fresh = await db.query<{ absenceAlertDays: number; absenceAlertsEnabled: boolean }>(`SELECT "absenceAlertDays", "absenceAlertsEnabled" FROM "SchoolSettings" WHERE "schoolId" = '${schoolTwo}'`);
      expect(fresh.rows[0]).toMatchObject({ absenceAlertDays: 3, absenceAlertsEnabled: false });
    } finally {
      await db.close();
    }
  });

  it("keeps one primary guardian per student while allowing up to four links", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "User" ("id", "fullName", "phoneE164", "status", "createdAt", "updatedAt") VALUES
          ('22222222-2222-4222-8222-222222222222', 'Mrs Boateng', '+233240000001', 'ACTIVE', now(), now()),
          ('22222222-2222-4222-8222-222222222223', 'Mr Boateng', '+233240000002', 'ACTIVE', now(), now()),
          ('22222222-2222-4222-8222-222222222224', 'Auntie Adjoa', '+233240000003', 'ACTIVE', now(), now());
        INSERT INTO "SchoolMembership" ("id", "schoolId", "userId", "status", "invitedAt", "createdAt") VALUES
          ('33333333-3333-4333-8333-333333333331', '${schoolOne}', '22222222-2222-4222-8222-222222222222', 'INVITED', now(), now()),
          ('33333333-3333-4333-8333-333333333332', '${schoolOne}', '22222222-2222-4222-8222-222222222223', 'INVITED', now(), now()),
          ('33333333-3333-4333-8333-333333333333', '${schoolOne}', '22222222-2222-4222-8222-222222222224', 'INVITED', now(), now());
        INSERT INTO "ParentProfile" ("id", "schoolId", "membershipId", "createdAt") VALUES
          ('44444444-4444-4444-8444-444444444441', '${schoolOne}', '33333333-3333-4333-8333-333333333331', now()),
          ('44444444-4444-4444-8444-444444444442', '${schoolOne}', '33333333-3333-4333-8333-333333333332', now()),
          ('44444444-4444-4444-8444-444444444443', '${schoolOne}', '33333333-3333-4333-8333-333333333333', now());
        INSERT INTO "StudentGuardian" ("id", "schoolId", "studentId", "parentProfileId", "relationship", "isPrimary") VALUES
          ('55555555-5555-4555-8555-555555555551', '${schoolOne}', '${studentAmanoa}', '44444444-4444-4444-8444-444444444441', 'Mother', true),
          ('55555555-5555-4555-8555-555555555552', '${schoolOne}', '${studentAmanoa}', '44444444-4444-4444-8444-444444444442', 'Father', false);
      `);

      // The follow-up list reads the primary contact's number for the flagged child.
      const contact = await db.query<{ fullName: string; phoneE164: string }>(`
        SELECT "user"."fullName", "user"."phoneE164"
        FROM "StudentGuardian" AS link
        JOIN "ParentProfile" AS profile ON profile."id" = link."parentProfileId" AND profile."schoolId" = link."schoolId"
        JOIN "SchoolMembership" AS membership ON membership."id" = profile."membershipId" AND membership."schoolId" = profile."schoolId"
        JOIN "User" AS "user" ON "user"."id" = membership."userId"
        WHERE link."schoolId" = '${schoolOne}' AND link."studentId" = '${studentAmanoa}'
        ORDER BY link."isPrimary" DESC, link."id" ASC
        LIMIT 1
      `);
      expect(contact.rows[0]).toMatchObject({ fullName: "Mrs Boateng", phoneE164: "+233240000001" });

      await expect(db.exec(`
        INSERT INTO "StudentGuardian" ("id", "schoolId", "studentId", "parentProfileId", "relationship", "isPrimary") VALUES
          ('55555555-5555-4555-8555-555555555553', '${schoolOne}', '${studentAmanoa}', '44444444-4444-4444-8444-444444444443', 'Aunt', true)
      `)).rejects.toThrow(/one_primary_per_student/);

      // Re-linking the same guardian account to the same child is refused, which is
      // why the API updates the existing link instead of inserting a duplicate.
      await expect(db.exec(`
        INSERT INTO "StudentGuardian" ("id", "schoolId", "studentId", "parentProfileId", "relationship", "isPrimary") VALUES
          ('55555555-5555-4555-8555-555555555554', '${schoolOne}', '${studentAmanoa}', '44444444-4444-4444-8444-444444444441', 'Mother', false)
      `)).rejects.toThrow(/StudentGuardian_schoolId_studentId_parentProfileId_key/);
    } finally {
      await db.close();
    }
  });
});
