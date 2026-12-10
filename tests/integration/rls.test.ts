import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const schoolOne = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const schoolTwo = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const userOne = "11111111-1111-4111-8111-111111111111";
const userTwo = "22222222-2222-4222-8222-222222222222";

async function createMigratedDatabase() {
  const db = new PGlite();
  const migrationEntries = await readdir("prisma/migrations", { withFileTypes: true });
  const migrationDirectories = migrationEntries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  for (const directory of migrationDirectories) {
    const migration = await readFile(`prisma/migrations/${directory}/migration.sql`, "utf8");
    await db.exec(migration);
  }
  await db.exec(`
    INSERT INTO "School" ("id", "name", "slug", "status", "timezone", "isDemo", "createdAt", "updatedAt") VALUES
      ('${schoolOne}', 'Tenant One', 'tenant-one', 'ACTIVE', 'Africa/Accra', false, now(), now()),
      ('${schoolTwo}', 'Tenant Two', 'tenant-two', 'ACTIVE', 'Africa/Accra', false, now(), now());
    INSERT INTO "SchoolClass" ("id", "schoolId", "name", "stream", "isActive", "createdAt") VALUES
      ('cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '${schoolOne}', 'Basic 1', '', true, now()),
      ('dddddddd-dddd-4ddd-8ddd-ddddddddddd2', '${schoolTwo}', 'Basic 2', '', true, now());
    INSERT INTO "User" ("id", "fullName", "status", "createdAt", "updatedAt") VALUES
      ('${userOne}', 'User One', 'ACTIVE', now(), now()),
      ('${userTwo}', 'User Two', 'ACTIVE', now(), now());
    INSERT INTO "SchoolMembership" ("id", "schoolId", "userId", "status", "joinedAt", "createdAt") VALUES
      ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', '${schoolOne}', '${userOne}', 'ACTIVE', now(), now()),
      ('ffffffff-ffff-4fff-8fff-fffffffffff2', '${schoolTwo}', '${userTwo}', 'ACTIVE', now(), now());
    CREATE ROLE schooldesk_runtime;
    GRANT USAGE ON SCHEMA public TO schooldesk_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO schooldesk_runtime;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO schooldesk_runtime;
  `);
  return db;
}

describe("PostgreSQL tenant isolation policies", () => {
  it("limits tenant reads to the transaction-local school context", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const result = await db.query<{ name: string }>(`SELECT "name" FROM "SchoolClass" ORDER BY "name"`);
      expect(result.rows.map((row) => row.name)).toEqual(["Basic 1"]);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("defaults accounts to no forced change and persists the onboarding flag", async () => {
    const db = await createMigratedDatabase();
    try {
      const before = await db.query<{ mustChangePassword: boolean }>(`SELECT "mustChangePassword" FROM "User" WHERE "id" = '${userOne}'`);
      expect(before.rows[0]?.mustChangePassword).toBe(false);
      await db.exec(`UPDATE "User" SET "mustChangePassword" = true WHERE "id" = '${userOne}'`);
      const after = await db.query<{ mustChangePassword: boolean }>(`SELECT "mustChangePassword" FROM "User" WHERE "id" = '${userOne}'`);
      expect(after.rows[0]?.mustChangePassword).toBe(true);
    } finally {
      await db.close();
    }
  });

  it("scopes school profile changes to the active tenant", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await db.exec(`UPDATE "School" SET "name" = 'Updated Tenant One'`);
      const rows = await db.query<{ id: string; name: string }>(`SELECT "id", "name" FROM "School" ORDER BY "id"`);
      expect(rows.rows).toEqual([{ id: schoolOne, name: "Updated Tenant One" }]);
      await expect(db.exec(`UPDATE "School" SET "name" = 'Tenant Two changed' WHERE "id" = '${schoolTwo}'`)).resolves.toBeDefined();
      const otherTenant = await db.query<{ name: string }>(`SELECT "name" FROM "School" WHERE "id" = '${schoolTwo}'`);
      expect(otherTenant.rows).toHaveLength(0);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("blocks setup writes that target another tenant", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(db.exec(`
        INSERT INTO "SchoolClass" ("id", "schoolId", "name", "stream", "isActive", "createdAt")
        VALUES ('18181818-1818-4818-8818-181818181818', '${schoolTwo}', 'Injected class', '', true, now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("blocks student records from being written into another tenant", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(db.exec(`
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt")
        VALUES ('19191919-1919-4919-8919-191919191919', '${schoolTwo}', 'CROSS-001', 'Private Student', now(), now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("keeps fee structures scoped to the current school", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('31313131-3131-4313-8313-313131313131', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'PLANNED', now()),
          ('32323232-3232-4323-8323-323232323232', '${schoolTwo}', '2026/2027', '2026-09-01', '2027-07-31', 'PLANNED', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('33333333-3333-4333-8333-333333333333', '${schoolOne}', '31313131-3131-4313-8313-313131313131', 1, 'Term 1', '2026-09-01', '2026-12-18', 'PLANNED', now()),
          ('34343434-3434-4434-8434-343434343434', '${schoolTwo}', '32323232-3232-4323-8323-323232323232', 1, 'Term 1', '2026-09-01', '2026-12-18', 'PLANNED', now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(db.exec(`
        INSERT INTO "FeeStructure" ("id", "schoolId", "classId", "termId", "name", "isActive", "createdAt")
        VALUES ('35353535-3535-4535-8535-353535353535', '${schoolTwo}', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', '34343434-3434-4434-8434-343434343434', 'Foreign fees', true, now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("blocks attendance records from being written into another tenant", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt") VALUES
          ('51515151-5151-4151-8151-515151515151', '${schoolOne}', 'ATT-001', 'Tenant One Student', now(), now()),
          ('52525252-5252-4252-8252-525252525252', '${schoolTwo}', 'ATT-002', 'Tenant Two Student', now(), now());
        INSERT INTO "AttendanceRecord" ("id", "schoolId", "studentId", "classId", "attendanceDate", "status", "markedAt") VALUES
          ('54545454-5454-4454-8454-545454545454', '${schoolOne}', '51515151-5151-4151-8151-515151515151', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '2026-12-01', 'PRESENT', now()),
          ('55555555-5555-4555-8555-555555555555', '${schoolTwo}', '52525252-5252-4252-8252-525252525252', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', '2026-12-01', 'ABSENT', now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const visibleAttendance = await db.query<{ schoolId: string }>(`SELECT "schoolId" FROM "AttendanceRecord"`);
      expect(visibleAttendance.rows).toEqual([{ schoolId: schoolOne }]);
      await expect(db.exec(`
        INSERT INTO "AttendanceRecord" ("id", "schoolId", "studentId", "classId", "attendanceDate", "status", "markedAt")
        VALUES ('53535353-5353-4353-8353-535353535353', '${schoolTwo}', '52525252-5252-4252-8252-525252525252', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', '2026-12-01', 'PRESENT', now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("isolates assessment scores by tenant and blocks cross-tenant score writes", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('61616161-6161-4161-8161-616161616161', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now()),
          ('62626262-6262-4262-8262-626262626262', '${schoolTwo}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('63636363-6363-4363-8363-636363636363', '${schoolOne}', '61616161-6161-4161-8161-616161616161', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now()),
          ('64646464-6464-4464-8464-646464646464', '${schoolTwo}', '62626262-6262-4262-8262-626262626262', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now());
        INSERT INTO "Subject" ("id", "schoolId", "name", "isActive", "createdAt") VALUES
          ('65656565-6565-4565-8565-656565656565', '${schoolOne}', 'Mathematics', true, now()),
          ('66666666-6666-4666-8666-666666666666', '${schoolTwo}', 'Mathematics', true, now());
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt") VALUES
          ('67676767-6767-4767-8767-676767676767', '${schoolOne}', 'RES-001', 'Tenant One Learner', now(), now()),
          ('68686868-6868-4868-8868-686868686868', '${schoolTwo}', 'RES-002', 'Tenant Two Learner', now(), now());
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "createdByMembershipId", "createdAt", "updatedAt") VALUES
          ('69696969-6969-4969-8969-696969696969', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '65656565-6565-4565-8565-656565656565', '63636363-6363-4363-8363-636363636363', 'Quiz 1', '2026-12-01', '20.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now()),
          ('70707070-7070-4070-8070-707070707070', '${schoolTwo}', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', '66666666-6666-4666-8666-666666666666', '64646464-6464-4464-8464-646464646464', 'Quiz 1', '2026-12-01', '20.00', 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now());
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt") VALUES
          ('71717171-7171-4171-8171-717171717171', '${schoolOne}', '69696969-6969-4969-8969-696969696969', '67676767-6767-4767-8767-676767676767', '15.50', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now()),
          ('72727272-7272-4272-8272-727272727272', '${schoolTwo}', '70707070-7070-4070-8070-707070707070', '68686868-6868-4868-8868-686868686868', '17.00', 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const visibleScores = await db.query<{ schoolId: string; score: string }>(`SELECT "schoolId", "score"::text AS "score" FROM "AssessmentScore"`);
      expect(visibleScores.rows).toEqual([{ schoolId: schoolOne, score: "15.50" }]);
      await expect(db.exec(`
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt")
        VALUES ('73737373-7373-4373-8373-737373737373', '${schoolTwo}', '70707070-7070-4070-8070-707070707070', '68686868-6868-4868-8868-686868686868', '10.00', 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("builds term-result assessment rows only for students enrolled on each assessment date", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('81818181-8181-4181-8181-818181818181', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('82828282-8282-4282-8282-828282828282', '${schoolOne}', '81818181-8181-4181-8181-818181818181', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now());
        INSERT INTO "Subject" ("id", "schoolId", "name", "isActive", "createdAt")
        VALUES ('83838383-8383-4383-8383-838383838383', '${schoolOne}', 'Mathematics', true, now());
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt") VALUES
          ('84848484-8484-4484-8484-848484848484', '${schoolOne}', 'TERM-001', 'Earlier Enrolment', now(), now()),
          ('85858585-8585-4585-8585-858585858585', '${schoolOne}', 'TERM-002', 'Later Enrolment', now(), now()),
          ('91919191-9191-4191-8191-919191919191', '${schoolOne}', 'TERM-003', 'Ended Enrolment', now(), now());
        INSERT INTO "StudentEnrollment" ("id", "schoolId", "studentId", "classId", "academicYearId", "status", "startsOn", "endsOn", "isCurrent", "createdAt") VALUES
          ('86868686-8686-4686-8686-868686868686', '${schoolOne}', '84848484-8484-4484-8484-848484848484', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '81818181-8181-4181-8181-818181818181', 'ACTIVE', '2026-09-01', NULL, true, now()),
          ('87878787-8787-4787-8787-878787878787', '${schoolOne}', '85858585-8585-4585-8585-858585858585', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '81818181-8181-4181-8181-818181818181', 'ACTIVE', '2026-10-01', NULL, true, now()),
          ('92929292-9292-4292-8292-929292929292', '${schoolOne}', '91919191-9191-4191-8191-919191919191', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '81818181-8181-4181-8181-818181818181', 'ACTIVE', '2026-09-01', '2026-09-30', true, now());
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "createdByMembershipId", "createdAt", "updatedAt") VALUES
          ('88888888-8888-4888-8888-888888888888', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '83838383-8383-4383-8383-838383838383', '82828282-8282-4282-8282-828282828282', 'Quiz 1', '2026-09-15', '20.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now()),
          ('89898989-8989-4989-8989-898989898989', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '83838383-8383-4383-8383-838383838383', '82828282-8282-4282-8282-828282828282', 'Quiz 2', '2026-09-30', '15.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now()),
          ('93939393-9393-4393-8393-939393939393', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '83838383-8383-4383-8383-838383838383', '82828282-8282-4282-8282-828282828282', 'Quiz 3', '2026-10-15', '10.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt")
          VALUES ('90909090-9090-4090-8090-909090909090', '${schoolOne}', '88888888-8888-4888-8888-888888888888', '84848484-8484-4484-8484-848484848484', '15.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const rows = await db.query<{ admissionNumber: string; maximum: string; score: string | null }>(`
        SELECT student."admissionNumber", assessment."maxScore"::text AS "maximum", score."score"::text AS "score"
        FROM "Assessment" AS assessment
        JOIN "StudentEnrollment" AS enrollment
          ON enrollment."schoolId" = assessment."schoolId"
          AND enrollment."classId" = assessment."classId"
          AND enrollment."academicYearId" = '81818181-8181-4181-8181-818181818181'
          AND enrollment."status" = 'ACTIVE'
          AND enrollment."isCurrent" = true
          AND enrollment."startsOn" <= assessment."assessmentDate"
          AND (enrollment."endsOn" IS NULL OR enrollment."endsOn" >= assessment."assessmentDate")
        JOIN "Student" AS student
          ON student."id" = enrollment."studentId" AND student."schoolId" = enrollment."schoolId"
        LEFT JOIN "AssessmentScore" AS score
          ON score."schoolId" = assessment."schoolId"
          AND score."assessmentId" = assessment."id"
          AND score."studentId" = student."id"
        WHERE assessment."schoolId" = '${schoolOne}'
          AND assessment."classId" = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1'
          AND assessment."subjectId" = '83838383-8383-4383-8383-838383838383'
          AND assessment."termId" = '82828282-8282-4282-8282-828282828282'
          AND student."status" = 'ACTIVE'
        ORDER BY student."admissionNumber", assessment."assessmentDate"
      `);
      expect(rows.rows).toEqual([
        { admissionNumber: "TERM-001", maximum: "20.00", score: "15.00" },
        { admissionNumber: "TERM-001", maximum: "15.00", score: null },
        { admissionNumber: "TERM-001", maximum: "10.00", score: null },
        { admissionNumber: "TERM-002", maximum: "10.00", score: null },
        { admissionNumber: "TERM-003", maximum: "20.00", score: null },
        { admissionNumber: "TERM-003", maximum: "15.00", score: null },
      ]);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("isolates grade bands by tenant and enforces unique percentage thresholds", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('71717171-7171-4171-8171-717171717171', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now()),
          ('72727272-7272-4272-8272-727272727272', '${schoolTwo}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "GradeBand" ("id", "schoolId", "academicYearId", "label", "minimumBasisPoints", "createdAt", "updatedAt") VALUES
          ('73737373-7373-4373-8373-737373737373', '${schoolOne}', '71717171-7171-4171-8171-717171717171', 'A', 8000, now(), now()),
          ('74747474-7474-4474-8474-747474747474', '${schoolOne}', '71717171-7171-4171-8171-717171717171', 'B', 0, now(), now()),
          ('75757575-7575-4575-8575-757575757575', '${schoolTwo}', '72727272-7272-4272-8272-727272727272', 'Other tenant', 0, now(), now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const visibleBands = await db.query<{ label: string }>(`SELECT "label" FROM "GradeBand" ORDER BY "label"`);
      expect(visibleBands.rows.map((row) => row.label)).toEqual(["A", "B"]);
      await expect(db.exec(`
        INSERT INTO "GradeBand" ("id", "schoolId", "academicYearId", "label", "minimumBasisPoints", "createdAt", "updatedAt")
        VALUES ('76767676-7676-4676-8676-767676767676', '${schoolOne}', '71717171-7171-4171-8171-717171717171', 'Other A', 8000, now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "GradeBand" ("id", "schoolId", "academicYearId", "label", "minimumBasisPoints", "createdAt", "updatedAt")
        VALUES ('77777777-7777-4777-8777-777777777777', '${schoolTwo}', '72727272-7272-4272-8272-727272727272', 'Foreign band', 100, now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "GradeBand" ("id", "schoolId", "academicYearId", "label", "minimumBasisPoints", "createdAt", "updatedAt")
        VALUES ('78787878-7878-4878-8878-787878787878', '${schoolOne}', '71717171-7171-4171-8171-717171717171', 'Invalid', 10001, now(), now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("enforces assessment score bounds and each assessment's maximum mark", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('74747474-7474-4474-8474-747474747474', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('75757575-7575-4575-8575-757575757575', '${schoolOne}', '74747474-7474-4474-8474-747474747474', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now());
        INSERT INTO "Subject" ("id", "schoolId", "name", "isActive", "createdAt")
        VALUES ('76767676-7676-4676-8676-767676767676', '${schoolOne}', 'English', true, now());
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt")
        VALUES ('77777777-7777-4777-8777-777777777777', '${schoolOne}', 'RES-003', 'Boundary Learner', now(), now());
      `);
      await expect(db.exec(`
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "createdByMembershipId", "createdAt", "updatedAt")
        VALUES ('78787878-7878-4878-8878-787878787878', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '76767676-7676-4676-8676-767676767676', '75757575-7575-4575-8575-757575757575', 'Invalid maximum', '2026-12-01', '0.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();
      await db.exec(`
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "createdByMembershipId", "createdAt", "updatedAt")
        VALUES ('79797979-7979-4979-8979-797979797979', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '76767676-7676-4676-8676-767676767676', '75757575-7575-4575-8575-757575757575', 'Valid maximum', '2026-12-01', '20.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `);
      await expect(db.exec(`
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt")
        VALUES ('80808080-8080-4080-8080-808080808080', '${schoolOne}', '79797979-7979-4979-8979-797979797979', '77777777-7777-4777-8777-777777777777', '20.01', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();
      await db.exec(`
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt")
        VALUES ('81818181-8181-4181-8181-818181818181', '${schoolOne}', '79797979-7979-4979-8979-797979797979', '77777777-7777-4777-8777-777777777777', '19.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `);
      await expect(db.exec(`UPDATE "Assessment" SET "maxScore" = '18.00' WHERE "id" = '79797979-7979-4979-8979-797979797979'`)).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it("isolates finalized term-result snapshots and blocks score changes while finalized", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now()),
          ('b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1', '${schoolTwo}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2', '${schoolOne}', 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now()),
          ('b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2', '${schoolTwo}', 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now());
        INSERT INTO "Subject" ("id", "schoolId", "name", "isActive", "createdAt") VALUES
          ('a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3', '${schoolOne}', 'Mathematics', true, now()),
          ('b3b3b3b3-b3b3-4b3b-8b3b-b3b3b3b3b3b3', '${schoolTwo}', 'Mathematics', true, now());
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt") VALUES
          ('a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4', '${schoolOne}', 'FIN-001', 'Finalized Learner', now(), now()),
          ('b4b4b4b4-b4b4-4b4b-8b4b-b4b4b4b4b4b4', '${schoolTwo}', 'FIN-002', 'Other Tenant Learner', now(), now());
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "createdByMembershipId", "createdAt", "updatedAt") VALUES
          ('a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', 'a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3', 'a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2', 'Quiz 1', '2026-12-01', '20.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now()),
          ('b5b5b5b5-b5b5-4b5b-8b5b-b5b5b5b5b5b5', '${schoolTwo}', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', 'b3b3b3b3-b3b3-4b3b-8b3b-b3b3b3b3b3b3', 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2', 'Quiz 1', '2026-12-01', '20.00', 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now());
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt") VALUES
          ('a6a6a6a6-a6a6-4a6a-8a6a-a6a6a6a6a6a6', '${schoolOne}', 'a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5', 'a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4', '15.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now()),
          ('b6b6b6b6-b6b6-4b6b-8b6b-b6b6b6b6b6b6', '${schoolTwo}', 'b5b5b5b5-b5b5-4b5b-8b5b-b5b5b5b5b5b5', 'b4b4b4b4-b4b4-4b4b-8b4b-b4b4b4b4b4b4', '18.00', 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now());
        INSERT INTO "TermResultFinalization" ("id", "schoolId", "classId", "subjectId", "termId", "academicYearId", "status", "assessmentCount", "studentCount", "completeCount", "incompleteCount", "finalizedByMembershipId", "finalizedAt", "createdAt", "updatedAt") VALUES
          ('a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', 'a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3', 'a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2', 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', 'FINALIZED', 1, 1, 1, 0, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now(), now()),
          ('b7b7b7b7-b7b7-4b7b-8b7b-b7b7b7b7b7b7', '${schoolTwo}', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', 'b3b3b3b3-b3b3-4b3b-8b3b-b3b3b3b3b3b3', 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2', 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1', 'FINALIZED', 1, 1, 0, 1, 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now(), now());
        INSERT INTO "TermResultFinalizationEntry" ("id", "schoolId", "finalizationId", "studentId", "fullName", "admissionNumber", "assessmentCount", "completedCount", "missingCount", "averageBasisPoints", "gradeLabel", "status", "createdAt") VALUES
          ('a8a8a8a8-a8a8-4a8a-8a8a-a8a8a8a8a8a8', '${schoolOne}', 'a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7', 'a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4', 'Finalized Learner', 'FIN-001', 1, 1, 0, 7500, NULL, 'COMPLETE', now()),
          ('b8b8b8b8-b8b8-4b8b-8b8b-b8b8b8b8b8b8', '${schoolTwo}', 'b7b7b7b7-b7b7-4b7b-8b7b-b7b7b7b7b7b7', 'b4b4b4b4-b4b4-4b4b-8b4b-b4b4b4b4b4b4', 'Other Tenant Learner', 'FIN-002', 1, 0, 1, NULL, NULL, 'INCOMPLETE', now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const visibleEntries = await db.query<{ schoolId: string }>(`SELECT "schoolId" FROM "TermResultFinalizationEntry"`);
      expect(visibleEntries.rows).toEqual([{ schoolId: schoolOne }]);
      await db.exec("ROLLBACK; RESET ROLE;");
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(db.exec(`
        INSERT INTO "AssessmentScore" ("id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt")
        VALUES ('a9a9a9a9-a9a9-4a9a-8a9a-a9a9a9a9a9a9', '${schoolOne}', 'a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5', 'a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4', '16.00', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(db.exec(`UPDATE "AssessmentScore" SET "score" = '16.00' WHERE "id" = 'a6a6a6a6-a6a6-4a6a-8a6a-a6a6a6a6a6a6'`)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(db.exec(`
        INSERT INTO "TermResultFinalization" ("id", "schoolId", "classId", "subjectId", "termId", "academicYearId", "status", "assessmentCount", "studentCount", "completeCount", "incompleteCount", "finalizedByMembershipId", "finalizedAt", "createdAt", "updatedAt")
        VALUES ('b9b9b9b9-b9b9-4b9b-8b9b-b9b9b9b9b9b9', '${schoolTwo}', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', 'b3b3b3b3-b3b3-4b3b-8b3b-b3b3b3b3b3b3', 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2', 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1', 'FINALIZED', 1, 1, 0, 1, 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now(), now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await db.exec(`UPDATE "TermResultFinalization" SET "status" = 'REOPENED', "reopenedByMembershipId" = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', "reopenedAt" = now(), "updatedAt" = now() WHERE "id" = 'a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7'`);
      await db.exec(`UPDATE "AssessmentScore" SET "score" = '16.00' WHERE "id" = 'a6a6a6a6-a6a6-4a6a-8a6a-a6a6a6a6a6a6'`);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("enforces positive fee/payment amounts and consistent invoice balances", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('36363636-3636-4636-8636-363636363636', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'PLANNED', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('37373737-3737-4737-8737-373737373737', '${schoolOne}', '36363636-3636-4636-8636-363636363636', 1, 'Term 1', '2026-09-01', '2026-12-18', 'PLANNED', now());
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt")
        VALUES ('38383838-3838-4838-8838-383838383838', '${schoolOne}', 'MONEY-001', 'Finance Test Student', now(), now());
        INSERT INTO "FeeStructure" ("id", "schoolId", "classId", "termId", "name", "isActive", "createdAt")
        VALUES ('39393939-3939-4939-8939-393939393939', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '37373737-3737-4737-8737-373737373737', 'Term fees', true, now());
      `);
      await expect(db.exec(`
        INSERT INTO "FeeStructureItem" ("id", "schoolId", "feeStructureId", "name", "amount", "isOptional")
        VALUES ('40404040-4040-4040-8040-404040404040', '${schoolOne}', '39393939-3939-4939-8939-393939393939', 'Invalid amount', '-1.00', false);
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "StudentInvoice" ("id", "schoolId", "studentId", "classId", "termId", "invoiceNumber", "totalAmount", "amountPaid", "status", "createdAt", "updatedAt")
        VALUES ('41414141-4141-4141-8141-414141414141', '${schoolOne}', '38383838-3838-4838-8838-383838383838', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '37373737-3737-4737-8737-373737373737', 'INVALID-PAID', '100.00', '101.00', 'PARTIAL', now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "StudentInvoice" ("id", "schoolId", "studentId", "classId", "termId", "invoiceNumber", "totalAmount", "amountPaid", "status", "createdAt", "updatedAt")
        VALUES ('43434343-4343-4343-8343-434343434343', '${schoolOne}', '38383838-3838-4838-8838-383838383838', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '37373737-3737-4737-8737-373737373737', 'INVALID-STATUS', '100.00', '50.00', 'UNPAID', now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "FeePayment" ("id", "schoolId", "studentId", "amount", "method", "receiptNumber", "paidAt", "createdAt")
        VALUES ('42424242-4242-4242-8242-424242424242', '${schoolOne}', '38383838-3838-4838-8838-383838383838', '0.00', 'CASH', 'INVALID-ZERO', now(), now());
      `)).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it("enforces Phase 11 weighting, publication, discount, reversal, and photo rules", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now()),
          ('d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', '${schoolTwo}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt") VALUES
          ('c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', '${schoolOne}', 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now()),
          ('d2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2', '${schoolTwo}', 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now());
        INSERT INTO "Subject" ("id", "schoolId", "name", "isActive", "createdAt") VALUES
          ('c3c3c3c3-c3c3-4c3a-8c3a-c3c3c3c3c3c3', '${schoolOne}', 'Science', true, now()),
          ('d3d3d3d3-d3d3-4d3d-8d3d-d3d3d3d3d3d3', '${schoolTwo}', 'Science', true, now());
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt") VALUES
          ('c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', '${schoolOne}', 'PHASE-11', 'Weighted Learner', now(), now()),
          ('d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4', '${schoolTwo}', 'PHASE-12', 'Other Tenant Learner', now(), now());
        INSERT INTO "StudentInvoice" ("id", "schoolId", "studentId", "classId", "termId", "invoiceNumber", "totalAmount", "amountPaid", "status", "createdAt", "updatedAt") VALUES
          ('c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5', '${schoolOne}', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', 'BAL-001', '100.00', '0.00', 'UNPAID', now(), now()),
          ('d5d5d5d5-d5d5-4d5d-8d5d-d5d5d5d5d5d5', '${schoolTwo}', 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2', 'BAL-002', '80.00', '0.00', 'UNPAID', now(), now());
      `);

      await expect(db.exec(`
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "weightBasisPoints", "createdByMembershipId", "createdAt", "updatedAt")
        VALUES ('c6c6c6c6-c6c6-4c6c-8c6c-c6c6c6c6c6c6', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', 'c3c3c3c3-c3c3-4c3a-8c3a-c3c3c3c3c3c3', 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', 'Zero weight', '2026-12-01', '20.00', 0, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "Assessment" ("id", "schoolId", "classId", "subjectId", "termId", "title", "assessmentDate", "maxScore", "weightBasisPoints", "createdByMembershipId", "createdAt", "updatedAt")
        VALUES ('c7c7c7c7-c7c7-4c7c-8c7c-c7c7c7c7c7c7', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', 'c3c3c3c3-c3c3-4c3a-8c3a-c3c3c3c3c3c3', 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', 'Heavy exam', '2026-12-05', '100.00', 30000, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).resolves.toBeDefined();

      await expect(db.exec(`
        UPDATE "StudentInvoice" SET "discountAmount" = '40.00', "updatedAt" = now()
        WHERE "id" = 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5';
      `)).rejects.toThrow();
      await expect(db.exec(`
        UPDATE "StudentInvoice" SET "discountAmount" = '100.00', "discountReason" = 'Full waiver', "updatedAt" = now()
        WHERE "id" = 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5';
      `)).rejects.toThrow();
      await db.exec(`
        UPDATE "StudentInvoice" SET "discountAmount" = '60.00', "discountReason" = 'Scholarship round 2',
          "amountPaid" = '40.00', "status" = 'PAID', "updatedAt" = now()
        WHERE "id" = 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5';
      `);
      await expect(db.exec(`
        UPDATE "StudentInvoice" SET "discountAmount" = '45.00', "updatedAt" = now()
        WHERE "id" = 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5';
      `)).rejects.toThrow();
      await expect(db.exec(`
        UPDATE "StudentInvoice" SET "discountAmount" = '0.00', "discountReason" = 'Kept anyway', "updatedAt" = now()
        WHERE "id" = 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5';
      `)).rejects.toThrow();
      const discounted = await db.query<{ total: string; paid: string; status: string }>(`
        SELECT "totalAmount"::text AS "total", "amountPaid"::text AS "paid", "status"::text AS "status"
        FROM "StudentInvoice" WHERE "id" = 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5'
      `);
      expect(discounted.rows).toEqual([{ total: "100.00", paid: "40.00", status: "PAID" }]);

      await db.exec(`
        INSERT INTO "FeePayment" ("id", "schoolId", "studentId", "amount", "method", "receiptNumber", "paidAt", "createdAt")
        VALUES ('d6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6', '${schoolOne}', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', '40.00', 'CASH', 'RCP-PHASE11', now(), now());
        INSERT INTO "PaymentAllocation" ("id", "schoolId", "paymentId", "invoiceId", "amount", "createdAt")
        VALUES ('d7d7d7d7-d7d7-4d7d-8d7d-d7d7d7d7d7d7', '${schoolOne}', 'd6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6', 'c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5', '40.00', now());
      `);
      await expect(db.exec(`UPDATE "FeePayment" SET "amount" = '35.00' WHERE "id" = 'd6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6'`)).rejects.toThrow();
      await expect(db.exec(`DELETE FROM "FeePayment" WHERE "id" = 'd6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6'`)).rejects.toThrow();
      await expect(db.exec(`
        UPDATE "FeePayment" SET "status" = 'REVERSED', "updatedAt" = now() WHERE "id" = 'd6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6';
      `)).rejects.toThrow();
      await db.exec(`
        UPDATE "FeePayment" SET "status" = 'REVERSED', "reversedAt" = now(), "reversedByMembershipId" = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', "reversalReason" = 'Duplicate entry'
        WHERE "id" = 'd6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6';
      `);
      const reversed = await db.query<{ status: string; reversalReason: string }>(`
        SELECT "status", "reversalReason" FROM "FeePayment" WHERE "id" = 'd6d6d6d6-d6d6-4d6d-8d6d-d6d6d6d6d6d6'
      `);
      expect(reversed.rows).toEqual([{ status: "REVERSED", reversalReason: "Duplicate entry" }]);

      await db.exec(`
        INSERT INTO "TermResultFinalization" ("id", "schoolId", "classId", "subjectId", "termId", "academicYearId", "status", "assessmentCount", "studentCount", "completeCount", "incompleteCount", "finalizedByMembershipId", "finalizedAt", "signedOffAt", "signedOffByMembershipId", "signOffNote", "createdAt", "updatedAt")
        VALUES ('d8d8d8d8-d8d8-4d8d-8d8d-d8d8d8d8d8d8', '${schoolOne}', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1', 'c3c3c3c3-c3c3-4c3a-8c3a-c3c3c3c3c3c3', 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1', 'FINALIZED', 1, 1, 1, 0, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now(), 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', 'Moderated with the panel', now(), now());
        INSERT INTO "TermResultFinalizationEntry" ("id", "schoolId", "finalizationId", "studentId", "fullName", "admissionNumber", "assessmentCount", "completedCount", "missingCount", "averageBasisPoints", "gradeLabel", "status", "teacherComment", "createdAt")
        VALUES ('d9d9d9d9-d9d9-4d9d-8d9d-d9d9d9d9d9d9', '${schoolOne}', 'd8d8d8d8-d8d8-4d8d-8d8d-d8d8d8d8d8d8', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', 'Weighted Learner', 'PHASE-11', 1, 1, 0, 8000, NULL, 'COMPLETE', ' Works steadily. ', now());
      `);
      await expect(db.exec(`
        UPDATE "TermResultFinalizationEntry" SET "teacherComment" = '   ' WHERE "id" = 'd9d9d9d9-d9d9-4d9d-8d9d-d9d9d9d9d9d9';
      `)).rejects.toThrow();
      await expect(db.exec(`
        UPDATE "TermResultFinalization" SET "publishedAt" = now() WHERE "id" = 'd8d8d8d8-d8d8-4d8d-8d8d-d8d8d8d8d8d8';
      `)).rejects.toThrow();
      await db.exec(`
        UPDATE "TermResultFinalization" SET "publishedAt" = now(), "publishedByMembershipId" = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1'
        WHERE "id" = 'd8d8d8d8-d8d8-4d8d-8d8d-d8d8d8d8d8d8';
      `);

      await db.exec(`
        INSERT INTO "StudentPhoto" ("id", "schoolId", "studentId", "mimeType", "sizeBytes", "data", "uploadedByMembershipId", "createdAt", "updatedAt")
        VALUES ('e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1', '${schoolOne}', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', 'image/jpeg', 4, '\\xd8ffd9'::bytea, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `);
      await expect(db.exec(`
        INSERT INTO "StudentPhoto" ("id", "schoolId", "studentId", "mimeType", "sizeBytes", "data", "uploadedByMembershipId", "createdAt", "updatedAt")
        VALUES ('e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2', '${schoolOne}', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', 'image/png', 8, '\\x89504e47'::bytea, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "StudentPhoto" ("id", "schoolId", "studentId", "mimeType", "sizeBytes", "data", "uploadedByMembershipId", "createdAt", "updatedAt")
        VALUES ('e3e3e3e3-e3e3-4e3e-8e3e-e3e3e3e3e3e3', '${schoolOne}', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', 'image/gif', 4, '\\x47494638'::bytea, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();
      await expect(db.exec(`
        INSERT INTO "StudentPhoto" ("id", "schoolId", "studentId", "mimeType", "sizeBytes", "data", "uploadedByMembershipId", "createdAt", "updatedAt")
        VALUES ('e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4', '${schoolOne}', 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4', 'image/jpeg', 2097153, '\\xd8ffd9'::bytea, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now(), now());
      `)).rejects.toThrow();

      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const visiblePhotos = await db.query<{ studentId: string }>(`SELECT "studentId" FROM "StudentPhoto"`);
      expect(visiblePhotos.rows).toEqual([{ studentId: 'c4c4c4c4-c4c4-4c4c-8c4c-c4c4c4c4c4c4' }]);
      await expect(db.exec(`
        INSERT INTO "StudentPhoto" ("id", "schoolId", "studentId", "mimeType", "sizeBytes", "data", "uploadedByMembershipId", "createdAt", "updatedAt")
        VALUES ('e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5', '${schoolTwo}', 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4', 'image/jpeg', 4, '\\xd8ffd9'::bytea, 'ffffffff-ffff-4fff-8fff-fffffffffff2', now(), now());
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("limits authentication lookup to the user being authenticated", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.auth_lookup', 'true', true); SELECT set_config('app.auth_user_id', '${userOne}', true);`);
      const memberships = await db.query<{ schoolId: string }>(`SELECT "schoolId" FROM "SchoolMembership"`);
      const schools = await db.query<{ slug: string }>(`SELECT "slug" FROM "School" ORDER BY "slug"`);
      expect(memberships.rows.map((row) => row.schoolId)).toEqual([schoolOne]);
      expect(schools.rows.map((row) => row.slug)).toEqual(["tenant-one"]);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });


  it("allows only one primary guardian link for a student", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);
        INSERT INTO "Student" ("id", "schoolId", "admissionNumber", "fullName", "createdAt", "updatedAt")
        VALUES ('24242424-2424-4424-8424-242424242424', '${schoolOne}', 'SD-001', 'Student One', now(), now());
        INSERT INTO "SchoolMembership" ("id", "schoolId", "userId", "status", "joinedAt", "createdAt")
        VALUES ('23232323-2323-4323-8323-232323232323', '${schoolOne}', '${userTwo}', 'INVITED', now(), now());
        INSERT INTO "ParentProfile" ("id", "schoolId", "membershipId", "createdAt") VALUES
          ('20202020-2020-4020-8020-202020202020', '${schoolOne}', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', now()),
          ('21212121-2121-4121-8121-212121212121', '${schoolOne}', '23232323-2323-4323-8323-232323232323', now());
        INSERT INTO "StudentGuardian" ("id", "schoolId", "studentId", "parentProfileId", "relationship", "isPrimary")
        VALUES ('25252525-2525-4525-8525-252525252525', '${schoolOne}', '24242424-2424-4424-8424-242424242424', '20202020-2020-4020-8020-202020202020', 'Mother', true);
      `);
      await expect(db.exec(`
        INSERT INTO "StudentGuardian" ("id", "schoolId", "studentId", "parentProfileId", "relationship", "isPrimary")
        VALUES ('26262626-2626-4626-8626-262626262626', '${schoolOne}', '24242424-2424-4424-8424-242424242424', '21212121-2121-4121-8121-212121212121', 'Father', true);
      `)).rejects.toThrow();
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("enforces a single active academic year per school while allowing other tenants their own", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('15151515-1515-4515-8515-151515151515', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
      `);
      await expect(db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('16161616-1616-4616-8616-161616161616', '${schoolOne}', '2027/2028', '2027-09-01', '2028-07-31', 'ACTIVE', now());
      `)).rejects.toThrow();
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('17171717-1717-4717-8717-171717171717', '${schoolTwo}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
      `);
    } finally {
      await db.close();
    }
  });

  it("enforces a single active academic term for a school", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "AcademicYear" ("id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('12121212-1212-4212-8212-121212121212', '${schoolOne}', '2026/2027', '2026-09-01', '2027-07-31', 'ACTIVE', now());
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('13131313-1313-4313-8313-131313131313', '${schoolOne}', '12121212-1212-4212-8212-121212121212', 1, 'Term 1', '2026-09-01', '2026-12-18', 'ACTIVE', now());
      `);
      await expect(db.exec(`
        INSERT INTO "Term" ("id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn", "status", "createdAt")
        VALUES ('14141414-1414-4414-8414-141414141414', '${schoolOne}', '12121212-1212-4212-8212-121212121212', 2, 'Term 2', '2027-01-11', '2027-04-15', 'ACTIVE', now());
      `)).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it("keeps a school's recorded messages inside that school", async () => {
    const db = await createMigratedDatabase();
    const messageOne = "41414141-4141-4441-8441-414141414141";
    const messageTwo = "42424242-4242-4442-8442-424242424242";
    const resetLink = "43434343-4343-4443-8443-434343434343";
    try {
      // Written as the owner, the way an operator script would: one message per
      // tenant, plus an account-level password reset that belongs to no school and
      // carries a live credential.
      await db.exec(`
        INSERT INTO "NotificationOutbox"
          ("id", "schoolId", "userId", "channel", "kind", "reference", "recipient", "body", "status", "provider", "link", "createdAt", "updatedAt") VALUES
          ('${messageOne}', '${schoolOne}', '${userOne}', 'SMS', 'ANNOUNCEMENT', 'announcement:9:${userOne}', '+233201000001', 'Tenant One said this', 'RECORDED', 'record-only', NULL, now(), now()),
          ('${messageTwo}', '${schoolTwo}', '${userTwo}', 'SMS', 'ABSENCE_ALERT', 'absence:9:2026-12-07', '+233201000002', 'Tenant Two said this', 'RECORDED', 'record-only', NULL, now(), now()),
          ('${resetLink}', NULL, '${userTwo}', 'EMAIL', 'PASSWORD_RESET', NULL, 'user.two@example.test', 'A reset link', 'RECORDED', 'record-only', 'https://example.test/reset?token=secret', now(), now());
      `);

      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      // A school sees what it recorded — and not the other school's messages, and not
      // an account-level reset link, which is the row in this table worth stealing.
      const visible = await db.query<{ id: string; body: string }>(`SELECT "id", "body" FROM "NotificationOutbox" ORDER BY "id"`);
      expect(visible.rows).toEqual([{ id: messageOne, body: "Tenant One said this" }]);

      // Its own row can be written back to (that is how a delivery status is stored).
      await db.exec(
        `UPDATE "NotificationOutbox" SET "status" = 'SENT', "sentAt" = now(), "updatedAt" = now() WHERE "id" = '${messageOne}'`,
      );
      // Another school's row is not an error to update, it simply does not exist here.
      await db.exec(`UPDATE "NotificationOutbox" SET "body" = 'rewritten from outside' WHERE "id" = '${messageTwo}'`);
      await db.exec(`UPDATE "NotificationOutbox" SET "status" = 'SENT', "sentAt" = now(), "updatedAt" = now() WHERE "id" = '${resetLink}'`);
      // There is no DELETE policy: a record of what a school said to a parent is not
      // something the school can tidy up.
      await db.exec(`DELETE FROM "NotificationOutbox"`);
      // Committed, so the read-back below is of what a real session would have left
      // behind rather than of a transaction that was rolled back.
      await db.exec("COMMIT; RESET ROLE;");

      const stored = await db.query<{ id: string; status: string; body: string }>(
        `SELECT "id", "status", "body" FROM "NotificationOutbox" ORDER BY "id"`,
      );
      expect(stored.rows).toEqual([
        { id: messageOne, status: "SENT", body: "Tenant One said this" },
        { id: messageTwo, status: "RECORDED", body: "Tenant Two said this" },
        { id: resetLink, status: "RECORDED", body: "A reset link" },
      ]);

      // Writing another school's message is refused outright rather than ignored.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(
        db.exec(`
          INSERT INTO "NotificationOutbox" ("id", "schoolId", "channel", "kind", "recipient", "body", "status", "provider", "createdAt", "updatedAt")
          VALUES ('44444444-4444-4444-8444-444444444444', '${schoolTwo}', 'SMS', 'ANNOUNCEMENT', '+233201000002', 'Injected', 'RECORDED', 'record-only', now(), now());
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");

      // So is smuggling an account-level row out of a signed-in school session: a
      // tenant that could write a NULL-school message could forge a reset link.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(
        db.exec(`
          INSERT INTO "NotificationOutbox" ("id", "schoolId", "userId", "channel", "kind", "recipient", "body", "status", "provider", "link", "createdAt", "updatedAt")
          VALUES ('45454545-4545-4445-8445-454545454545', NULL, '${userTwo}', 'EMAIL', 'PASSWORD_RESET', 'user.two@example.test', 'Forged', 'RECORDED', 'record-only', 'https://example.test/reset?token=forged', now(), now());
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");

      // A verified platform context sees every recorded message: that is the operator
      // console, and it is the only reader this table has outside a school.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.is_platform_admin', 'true', true);`);
      const platform = await db.query<{ id: string }>(`SELECT "id" FROM "NotificationOutbox" ORDER BY "id"`);
      expect(platform.rows.map((row) => row.id)).toEqual([messageOne, messageTwo, resetLink]);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("lets a signed-out caller record an account message and write its delivery back", async () => {
    const db = await createMigratedDatabase();
    const resetLink = "46464646-4646-4446-8446-464646464646";
    const schoolMessage = "48484848-4848-4448-8448-484848484848";
    try {
      // A school's own message, written as the owner, so the signed-out caller below
      // has something it must not be able to reach.
      await db.exec(`
        INSERT INTO "NotificationOutbox"
          ("id", "schoolId", "userId", "channel", "kind", "recipient", "body", "status", "provider", "createdAt", "updatedAt")
        VALUES ('${schoolMessage}', '${schoolOne}', '${userOne}', 'SMS', 'ANNOUNCEMENT', '+233201000001', 'Tenant One said this', 'RECORDED', 'record-only', now(), now());
      `);

      // Password recovery runs with no tenant and no platform context: the caller is
      // signed out, so neither GUC is set. It may write the row that carries its own
      // reset link.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN;`);
      await db.exec(`
        INSERT INTO "NotificationOutbox"
          ("id", "schoolId", "userId", "channel", "kind", "recipient", "subject", "body", "status", "provider", "link", "createdAt", "updatedAt")
        VALUES ('${resetLink}', NULL, '${userOne}', 'EMAIL', 'PASSWORD_RESET', 'user.one@example.test', 'Reset your password', 'A reset link', 'RECORDED', 'record-only', 'https://example.test/reset?token=live', now(), now());
      `);
      // It cannot read the table: a signed-out request that could enumerate outbox
      // rows could read back every live reset link, including ones it never wrote.
      const beforeNaming = await db.query<{ id: string }>(`SELECT "id" FROM "NotificationOutbox"`);
      expect(beforeNaming.rows).toEqual([]);

      // Naming the row it just recorded is what makes the delivery write-back
      // possible at all — an UPDATE has to be able to see the row it changes.
      await db.exec(`SELECT set_config('app.account_message_id', '${resetLink}', true);`);
      const named = await db.query<{ id: string }>(`SELECT "id" FROM "NotificationOutbox"`);
      expect(named.rows).toEqual([{ id: resetLink }]);
      await db.exec(
        `UPDATE "NotificationOutbox" SET "status" = 'SENT', "sentAt" = now(), "updatedAt" = now() WHERE "id" = '${resetLink}'`,
      );

      // Pointing the same GUC at a school's message reaches nothing: the row has a
      // school, so it is not an account-level row and no policy covers it here.
      await db.exec(`SELECT set_config('app.account_message_id', '${schoolMessage}', true);`);
      const borrowed = await db.query<{ id: string }>(`SELECT "id" FROM "NotificationOutbox"`);
      expect(borrowed.rows).toEqual([]);
      await db.exec(`UPDATE "NotificationOutbox" SET "body" = 'stolen', "status" = 'FAILED', "failureReason" = 'x', "updatedAt" = now()`);
      await db.exec("COMMIT; RESET ROLE;");

      const stored = await db.query<{ id: string; status: string; body: string }>(
        `SELECT "id", "status", "body" FROM "NotificationOutbox" ORDER BY "id"`,
      );
      expect(stored.rows).toEqual([
        { id: resetLink, status: "SENT", body: "A reset link" },
        { id: schoolMessage, status: "RECORDED", body: "Tenant One said this" },
      ]);

      // Nor can a signed-out caller write a message into any school.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN;`);
      await expect(
        db.exec(`
          INSERT INTO "NotificationOutbox" ("id", "schoolId", "channel", "kind", "recipient", "body", "status", "provider", "createdAt", "updatedAt")
          VALUES ('47474747-4747-4447-8447-474747474747', '${schoolOne}', 'SMS', 'ANNOUNCEMENT', '+233201000001', 'Signed out', 'RECORDED', 'record-only', now(), now());
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("allows verified platform context to see platform-wide school summaries", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.is_platform_admin', 'true', true);`);
      const result = await db.query<{ count: bigint }>(`SELECT count(*)::bigint AS count FROM "SchoolClass"`);
      expect(Number(result.rows[0]?.count)).toBe(2);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  /**
   * An import record is the school's own account of what it uploaded: which file, how
   * many pupils it added, and which rows it refused. Two schools importing on the same
   * day must not see each other's register, and the counts on a job must add up even if
   * the code that wrote them had a bug.
   */
  it("keeps a school's import record, and its rows, inside that school", async () => {
    const db = await createMigratedDatabase();
    const jobOne = "51515151-5151-4551-8551-515151515151";
    const jobTwo = "52525252-5252-4552-8552-525252525252";
    const membershipOne = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
    const membershipTwo = "ffffffff-ffff-4fff-8fff-fffffffffff2";
    try {
      await db.exec(`
        INSERT INTO "ImportJob"
          ("id", "schoolId", "createdByMembershipId", "kind", "status", "fileName", "fileBytes", "rowCount", "createdCount", "skippedCount", "failedCount", "startedAt", "completedAt", "createdAt", "updatedAt") VALUES
          ('${jobOne}', '${schoolOne}', '${membershipOne}', 'STUDENTS', 'COMPLETED', 'tenant-one.csv', 1024, 2, 1, 1, 0, now(), now(), now(), now()),
          ('${jobTwo}', '${schoolTwo}', '${membershipTwo}', 'STUDENTS', 'COMPLETED', 'tenant-two.csv', 2048, 1, 1, 0, 0, now(), now(), now(), now());
        INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status", "message", "createdAt") VALUES
          ('53535353-5353-4553-8553-535353535353', '${schoolOne}', '${jobOne}', 2, 'CREATED', 'Added to Basic 1.', now()),
          ('54545454-5454-4554-8554-545454545454', '${schoolOne}', '${jobOne}', 3, 'SKIPPED', 'Already enrolled.', now()),
          ('55555555-5555-4555-8555-555555555555', '${schoolTwo}', '${jobTwo}', 2, 'CREATED', 'Added to Basic 2.', now());
      `);

      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const jobs = await db.query<{ id: string; fileName: string }>(`SELECT "id", "fileName" FROM "ImportJob" ORDER BY "id"`);
      expect(jobs.rows).toEqual([{ id: jobOne, fileName: "tenant-one.csv" }]);

      const rows = await db.query<{ rowNumber: number; status: string }>(`SELECT "rowNumber", "status" FROM "ImportRow" ORDER BY "rowNumber"`);
      expect(rows.rows).toEqual([
        { rowNumber: 2, status: "CREATED" },
        { rowNumber: 3, status: "SKIPPED" },
      ]);

      // Another school's job is not an error to update, it simply is not there.
      await db.exec(`UPDATE "ImportJob" SET "fileName" = 'rewritten from outside' WHERE "id" = '${jobTwo}'`);
      await db.exec(`UPDATE "ImportRow" SET "message" = 'rewritten from outside' WHERE "schoolId" = '${schoolTwo}'`);
      await db.exec("COMMIT; RESET ROLE;");

      const stored = await db.query<{ id: string; fileName: string }>(`SELECT "id", "fileName" FROM "ImportJob" ORDER BY "id"`);
      expect(stored.rows).toEqual([
        { id: jobOne, fileName: "tenant-one.csv" },
        { id: jobTwo, fileName: "tenant-two.csv" },
      ]);
      const storedRows = await db.query<{ message: string }>(`SELECT "message" FROM "ImportRow" WHERE "schoolId" = '${schoolTwo}'`);
      expect(storedRows.rows).toEqual([{ message: "Added to Basic 2." }]);

      // Writing a job into another school is refused outright rather than ignored.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(
        db.exec(`
          INSERT INTO "ImportJob" ("id", "schoolId", "createdByMembershipId", "kind", "status", "fileName", "fileBytes", "rowCount", "updatedAt")
          VALUES ('56565656-5656-4556-8556-565656565656', '${schoolTwo}', '${membershipTwo}', 'STUDENTS', 'COMPLETED', 'injected.csv', 10, 0, now());
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");

      // So is writing a row that claims to belong to another school, which is how a
      // forged import would hide pupils in a workspace nobody at this school can read.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(
        db.exec(`
          INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status", "message")
          VALUES ('57575757-5757-4557-8557-575757575757', '${schoolTwo}', '${jobTwo}', 3, 'CREATED', 'Injected');
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");

      // A verified platform context reads every school's imports: that is the operator
      // answering "who uploaded what, and when".
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.is_platform_admin', 'true', true);`);
      const platform = await db.query<{ id: string }>(`SELECT "id" FROM "ImportJob" ORDER BY "id"`);
      expect(platform.rows.map((row) => row.id)).toEqual([jobOne, jobTwo]);
      const platformRows = await db.query<{ count: bigint }>(`SELECT count(*)::bigint AS count FROM "ImportRow"`);
      expect(Number(platformRows.rows[0]?.count)).toBe(3);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("enforces what an import record may claim about itself", async () => {
    const db = await createMigratedDatabase();
    const jobId = "58585858-5858-4558-8558-585858585858";
    const membershipOne = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
    const jobColumns = `"id", "schoolId", "createdByMembershipId", "kind", "status", "fileName", "fileBytes", "rowCount", "updatedAt"`;
    try {
      await db.exec(`
        INSERT INTO "ImportJob" (${jobColumns})
        VALUES ('${jobId}', '${schoolOne}', '${membershipOne}', 'STUDENTS', 'COMPLETED', 'basic-1.csv', 512, 2, now());
      `);

      // The counts have to add up to no more than the rows the file held. A job that
      // claims it added three pupils from a two-row file is a record nobody can trust.
      await expect(
        db.exec(`UPDATE "ImportJob" SET "createdCount" = 3 WHERE "id" = '${jobId}'`),
      ).rejects.toThrow(/ImportJob_counts_check/);

      // A refusal is only worth keeping if it says why.
      await expect(
        db.exec(`
          INSERT INTO "ImportJob" (${jobColumns})
          VALUES ('59595959-5959-4559-8559-595959595959', '${schoolOne}', '${membershipOne}', 'STUDENTS', 'FAILED', 'broken.csv', 512, 0, now());
        `),
      ).rejects.toThrow(/ImportJob_error_present_check/);

      // And a file is a class register, not a database dump.
      await expect(
        db.exec(`
          INSERT INTO "ImportJob" (${jobColumns})
          VALUES ('5a5a5a5a-5a5a-455a-855a-5a5a5a5a5a5a', '${schoolOne}', '${membershipOne}', 'STUDENTS', 'COMPLETED', 'huge.csv', 2000000, 0, now());
        `),
      ).rejects.toThrow(/ImportJob_file_size_check/);

      // A row that was not added has to explain itself, and a row that was added may
      // point at the pupil it created — but a refused row may not point at anybody.
      await expect(
        db.exec(`
          INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status")
          VALUES ('5b5b5b5b-5b5b-455b-855b-5b5b5b5b5b5b', '${schoolOne}', '${jobId}', 2, 'FAILED');
        `),
      ).rejects.toThrow(/ImportRow_outcome_explained_check/);
      await expect(
        db.exec(`
          INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status", "message", "studentId")
          VALUES ('5c5c5c5c-5c5c-455c-855c-5c5c5c5c5c5c', '${schoolOne}', '${jobId}', 3, 'FAILED', 'Refused', '5d5d5d5d-5d5d-455d-855d-5d5d5d5d5d5d');
        `),
      ).rejects.toThrow(/ImportRow_student_reference_check/);
      await expect(
        db.exec(`
          INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status", "message")
          VALUES ('5e5e5e5e-5e5e-455e-855e-5e5e5e5e5e5e', '${schoolOne}', '${jobId}', 0, 'FAILED', 'Refused');
        `),
      ).rejects.toThrow(/ImportRow_row_number_check/);

      // One outcome per line of the file: a second row claiming line 2 would make the
      // report about that file unreadable.
      await db.exec(`
        INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status", "message")
        VALUES ('5f5f5f5f-5f5f-455f-855f-5f5f5f5f5f5f', '${schoolOne}', '${jobId}', 2, 'CREATED', 'Added.');
      `);
      await expect(
        db.exec(`
          INSERT INTO "ImportRow" ("id", "schoolId", "jobId", "rowNumber", "status", "message")
          VALUES ('60606060-6060-4560-8560-606060606060', '${schoolOne}', '${jobId}', 2, 'SKIPPED', 'Already enrolled.');
        `),
      ).rejects.toThrow(/ImportRow_jobId_rowNumber_key/);

      const rows = await db.query<{ rowNumber: number }>(`SELECT "rowNumber" FROM "ImportRow" WHERE "jobId" = '${jobId}'`);
      expect(rows.rows).toEqual([{ rowNumber: 2 }]);
    } finally {
      await db.close();
    }
  });

  // ── Phase 20: what a school is entitled to, and who may say so ────────────────────────

  const planOne = "61616161-6161-4661-8661-616161616161";
  const planTwo = "62626262-6262-4662-8662-626262626262";
  const planRetired = "63636363-6363-4663-8663-636363636363";
  const subscriptionOne = "64646464-6464-4664-8664-646464646464";
  const subscriptionTwo = "65656565-6565-4665-8665-656565656565";
  const paymentOne = "66666666-6666-4666-8666-666666666666";
  const paymentTwo = "67676767-6767-4667-8667-676767676767";

  /**
   * Two schools on two different plans, a third plan nobody is on and one the platform has
   * retired, and one recorded payment each. Written as the superuser, because the point of
   * every test below is what the runtime role may then see and do.
   */
  async function seedLedger(db: PGlite) {
    await db.exec(`
      INSERT INTO "SubscriptionPlan" ("id", "code", "name", "monthlyAmount", "pupilLimit", "staffSeatLimit", "trialDays", "sortOrder", "isActive", "createdAt", "updatedAt") VALUES
        ('${planOne}', 'BASIC', 'Basic', 400.00, 200, 5, 30, 1, true, now(), now()),
        ('${planTwo}', 'STANDARD', 'Standard', 850.00, 600, 10, 30, 2, true, now(), now()),
        ('${planRetired}', 'LEGACY', 'Legacy', 250.00, 100, 4, 0, 0, false, now(), now());
      INSERT INTO "SchoolSubscription" ("id", "schoolId", "planId", "status", "startedAt", "currentPeriodEndsAt", "graceEndsAt", "createdAt", "updatedAt") VALUES
        ('${subscriptionOne}', '${schoolOne}', '${planOne}', 'ACTIVE', '2026-09-01', '2027-03-01', NULL, now(), now()),
        ('${subscriptionTwo}', '${schoolTwo}', '${planTwo}', 'TRIAL', '2026-11-01', '2026-12-01', NULL, now(), now());
      INSERT INTO "SubscriptionPayment" ("id", "subscriptionId", "schoolId", "number", "amount", "method", "coversFrom", "coversTo", "recordedAt", "createdAt", "updatedAt") VALUES
        ('${paymentOne}', '${subscriptionOne}', '${schoolOne}', 'SUB-2026-0001', 2400.00, 'BANK_TRANSFER', '2026-09-01', '2027-03-01', now(), now(), now()),
        ('${paymentTwo}', '${subscriptionTwo}', '${schoolTwo}', 'SUB-2026-0002', 850.00, 'MOBILE_MONEY', '2026-11-01', '2026-12-01', now(), now(), now());
    `);
  }

  it("keeps a school's entitlement inside that school, and out of its own hands", async () => {
    const db = await createMigratedDatabase();
    try {
      await seedLedger(db);

      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);

      // Its own subscription and its own payments, and nobody else's.
      const subscriptions = await db.query<{ id: string }>(`SELECT "id" FROM "SchoolSubscription" ORDER BY "id"`);
      expect(subscriptions.rows.map((row) => row.id)).toEqual([subscriptionOne]);
      const payments = await db.query<{ number: string }>(`SELECT "number" FROM "SubscriptionPayment" ORDER BY "number"`);
      expect(payments.rows.map((row) => row.number)).toEqual(["SUB-2026-0001"]);

      // The plan it is on is readable — without it "200 pupils allowed" cannot be rendered
      // on the school's own screen — but the catalogue is not: the other school's plan and
      // the retired one are the price list, and a school sees the plan it has.
      const plans = await db.query<{ code: string }>(`SELECT "code" FROM "SubscriptionPlan" ORDER BY "code"`);
      expect(plans.rows.map((row) => row.code)).toEqual(["BASIC"]);
      await db.exec("ROLLBACK; RESET ROLE;");

      // A school may not extend its own period, which is the whole reason the write policies
      // are the platform's alone. Nothing raises: an UPDATE with no USING policy for this
      // caller matches no row it is allowed to write, so it changes nothing and says nothing.
      // That silence is why the assertion reads the row back rather than waiting for a
      // refusal — a school that thinks it gave itself five more years must be able to see
      // that it did not.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      const attempted = await db.exec(`UPDATE "SchoolSubscription" SET "currentPeriodEndsAt" = '2030-01-01' WHERE "id" = '${subscriptionOne}'`);
      expect(attempted[0]?.affectedRows).toBe(0);
      const unchanged = await db.query<{ ends: string }>(`SELECT to_char("currentPeriodEndsAt", 'YYYY-MM-DD') AS ends FROM "SchoolSubscription" WHERE "id" = '${subscriptionOne}'`);
      expect(unchanged.rows[0]?.ends).toBe("2027-03-01");
      await db.exec("ROLLBACK; RESET ROLE;");

      // Nor record a payment for itself: money it says arrived is not money that arrived.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await expect(
        db.exec(`
          INSERT INTO "SubscriptionPayment" ("id", "subscriptionId", "schoolId", "number", "amount", "method", "coversFrom", "coversTo", "createdAt", "updatedAt")
          VALUES ('68686868-6868-4668-8668-686868686868', '${subscriptionOne}', '${schoolOne}', 'SUB-2026-0003', 999.00, 'CASH', '2027-03-01', '2027-09-01', now(), now());
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");

      // A delete is refused quietly rather than loudly: with no USING policy for DELETE the
      // statement matches no row this caller may see, so the ledger is untouched. The
      // trigger that also blocks deletes never even fires, and does not need to.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
      await db.exec(`DELETE FROM "SubscriptionPayment"`);
      const stillThere = await db.query<{ count: bigint }>(`SELECT count(*)::bigint AS count FROM "SubscriptionPayment"`);
      expect(Number(stillThere.rows[0]?.count)).toBe(1);
      await db.exec("ROLLBACK; RESET ROLE;");

      // A verified platform context sees every school's entitlement and may write it.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.is_platform_admin', 'true', true);`);
      const everything = await db.query<{ id: string }>(`SELECT "id" FROM "SchoolSubscription" ORDER BY "id"`);
      expect(everything.rows.map((row) => row.id)).toEqual([subscriptionOne, subscriptionTwo]);
      const catalogue = await db.query<{ code: string }>(`SELECT "code" FROM "SubscriptionPlan" ORDER BY "code"`);
      expect(catalogue.rows.map((row) => row.code)).toEqual(["BASIC", "LEGACY", "STANDARD"]);
      await db.exec(`UPDATE "SchoolSubscription" SET "status" = 'ACTIVE' WHERE "id" = '${subscriptionTwo}'`);
      const moved = await db.query<{ status: string }>(`SELECT "status"::text FROM "SchoolSubscription" WHERE "id" = '${subscriptionTwo}'`);
      expect(moved.rows[0]?.status).toBe("ACTIVE");
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("lets a school being registered read the active plans and write only its own trial", async () => {
    const db = await createMigratedDatabase();
    try {
      // Plans only. A school being registered has no subscription yet — that is the whole
      // point of the transaction it is in — so the ledger the other tests seed would leave
      // this one unable to make its first write at all.
      await db.exec(`
        INSERT INTO "SubscriptionPlan" ("id", "code", "name", "monthlyAmount", "pupilLimit", "staffSeatLimit", "trialDays", "sortOrder", "isActive", "createdAt", "updatedAt") VALUES
          ('${planOne}', 'BASIC', 'Basic', 400.00, 200, 5, 30, 1, true, now(), now()),
          ('${planTwo}', 'STANDARD', 'Standard', 850.00, 600, 10, 30, 2, true, now(), now()),
          ('${planRetired}', 'LEGACY', 'Legacy', 250.00, 100, 4, 0, 0, false, now(), now());
      `);

      // The registration context is the one caller with no account and no subscription, and
      // it is the caller `subscribeNewSchool` writes through.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.registering_school', 'true', true); SELECT set_config('app.current_school_id', '${schoolOne}', true);`);

      // Active plans only: what a plan the platform has retired said is not a fact a new
      // caller needs, and a school must not be started on one.
      const plans = await db.query<{ code: string }>(`SELECT "code" FROM "SubscriptionPlan" ORDER BY "code"`);
      expect(plans.rows.map((row) => row.code)).toEqual(["BASIC", "STANDARD"]);

      // Its own trial, for the school it is in the middle of creating.
      await db.exec(`
        INSERT INTO "SchoolSubscription" ("id", "schoolId", "planId", "status", "startedAt", "currentPeriodEndsAt", "createdAt", "updatedAt")
        VALUES ('${subscriptionOne}', '${schoolOne}', '${planOne}', 'TRIAL', '2026-12-01', '2026-12-31', now(), now());
      `);
      const written = await db.query<{ status: string }>(`SELECT "status"::text FROM "SchoolSubscription" WHERE "id" = '${subscriptionOne}'`);
      expect(written.rows[0]?.status).toBe("TRIAL");

      // But not a payment against it. Asserted inside the same transaction, so the
      // subscription the payment points at exists and the refusal can only be the policy's.
      await expect(
        db.exec(`
          INSERT INTO "SubscriptionPayment" ("id", "subscriptionId", "schoolId", "number", "amount", "method", "coversFrom", "coversTo", "createdAt", "updatedAt")
          VALUES ('${paymentOne}', '${subscriptionOne}', '${schoolOne}', 'SUB-2026-0001', 400.00, 'CASH', '2026-12-01', '2027-01-01', now(), now());
        `),
      ).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");

      // The same caller may not choose ACTIVE, and may not write a row for another school: a
      // school created by somebody with no account is not somebody who gets to set its own
      // terms, or anybody else's.
      for (const attempt of [
        `INSERT INTO "SchoolSubscription" ("id", "schoolId", "planId", "status", "startedAt", "currentPeriodEndsAt", "createdAt", "updatedAt")
         VALUES ('${subscriptionOne}', '${schoolOne}', '${planOne}', 'ACTIVE', '2026-12-01', '2030-12-31', now(), now())`,
        `INSERT INTO "SchoolSubscription" ("id", "schoolId", "planId", "status", "startedAt", "currentPeriodEndsAt", "createdAt", "updatedAt")
         VALUES ('${subscriptionTwo}', '${schoolTwo}', '${planOne}', 'TRIAL', '2026-12-01', '2026-12-31', now(), now())`,
      ]) {
        await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.registering_school', 'true', true); SELECT set_config('app.current_school_id', '${schoolOne}', true);`);
        await expect(db.exec(attempt)).rejects.toThrow(/row-level security/);
        await db.exec("ROLLBACK; RESET ROLE;");
      }

      // And a plain tenant gets the plan it is on and nothing else: the catalogue is reached
      // through a subscription that exists, so before the platform puts a school on one it
      // sees no plan at all, and afterwards exactly one — never the price list.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolTwo}', true);`);
      const beforeAnyPlan = await db.query<{ code: string }>(`SELECT "code" FROM "SubscriptionPlan" ORDER BY "code"`);
      expect(beforeAnyPlan.rows).toEqual([]);
      await db.exec("ROLLBACK; RESET ROLE;");

      await db.exec(`
        INSERT INTO "SchoolSubscription" ("id", "schoolId", "planId", "status", "startedAt", "currentPeriodEndsAt", "createdAt", "updatedAt")
        VALUES ('${subscriptionTwo}', '${schoolTwo}', '${planTwo}', 'ACTIVE', '2026-09-01', '2027-03-01', now(), now());
      `);
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.current_school_id', '${schoolTwo}', true);`);
      const ownPlanOnly = await db.query<{ code: string }>(`SELECT "code" FROM "SubscriptionPlan" ORDER BY "code"`);
      expect(ownPlanOnly.rows.map((row) => row.code)).toEqual(["STANDARD"]);
      await db.exec("ROLLBACK; RESET ROLE;");
    } finally {
      await db.close();
    }
  });

  it("publishes the four platform settings to everybody and lets only the platform write them", async () => {
    const db = await createMigratedDatabase();
    try {
      await db.exec(`
        INSERT INTO "PlatformSetting" ("key", "value", "createdAt", "updatedAt") VALUES
          ('REGISTRATION_OPEN', 'true', now(), now()),
          ('REGISTRATION_NOTICE', 'Onboarding Greater Accra first.', now(), now()),
          ('SUPPORT_EMAIL', 'support@example.com', now(), now()),
          ('SUPPORT_PHONE', '+233302000000', now(), now());
      `);

      // A signed-out caller has no tenant and no platform context, and still has to be able
      // to read why registration is closed and whom to call.
      await db.exec("SET ROLE schooldesk_runtime; BEGIN;");
      const published = await db.query<{ key: string }>(`SELECT "key"::text FROM "PlatformSetting" ORDER BY "key"`);
      expect(published.rows.map((row) => row.key)).toEqual(["REGISTRATION_NOTICE", "REGISTRATION_OPEN", "SUPPORT_EMAIL", "SUPPORT_PHONE"]);
      await db.exec("ROLLBACK; RESET ROLE;");

      // That same caller may not close registration for everybody else. As above, the
      // UPDATE matches no row it may write and so changes nothing, which is asserted by
      // reading the value back rather than by waiting for a refusal.
      await db.exec("SET ROLE schooldesk_runtime; BEGIN;");
      const refused = await db.exec(`UPDATE "PlatformSetting" SET "value" = 'false' WHERE "key" = 'REGISTRATION_OPEN'`);
      expect(refused[0]?.affectedRows).toBe(0);
      const stillOpen = await db.query<{ value: string }>(`SELECT "value" FROM "PlatformSetting" WHERE "key" = 'REGISTRATION_OPEN'`);
      expect(stillOpen.rows[0]?.value).toBe("true");
      await db.exec("ROLLBACK; RESET ROLE;");
      await db.exec("SET ROLE schooldesk_runtime; BEGIN;");
      await expect(db.exec(`INSERT INTO "PlatformSetting" ("key", "value", "updatedAt") VALUES ('SUPPORT_PHONE', '0244000000', now())`)).rejects.toThrow(/row-level security/);
      await db.exec("ROLLBACK; RESET ROLE;");
      await db.exec("SET ROLE schooldesk_runtime; BEGIN;");
      await db.exec(`DELETE FROM "PlatformSetting"`);
      const kept = await db.query<{ count: bigint }>(`SELECT count(*)::bigint AS count FROM "PlatformSetting"`);
      expect(Number(kept.rows[0]?.count)).toBe(4);
      await db.exec("ROLLBACK; RESET ROLE;");

      // A verified platform context writes all four.
      await db.exec(`SET ROLE schooldesk_runtime; BEGIN; SELECT set_config('app.is_platform_admin', 'true', true);`);
      await db.exec(`UPDATE "PlatformSetting" SET "value" = 'false' WHERE "key" = 'REGISTRATION_OPEN'`);
      const closed = await db.query<{ value: string }>(`SELECT "value" FROM "PlatformSetting" WHERE "key" = 'REGISTRATION_OPEN'`);
      expect(closed.rows[0]?.value).toBe("false");
      await db.exec("ROLLBACK; RESET ROLE;");

      // A fifth key is refused by the enum before the publicity CHECK is even reached, which
      // is the point of having both: the public-read policy above admits every row of this
      // table to a signed-out caller, so a secret can never live here.
      await expect(
        db.exec(`INSERT INTO "PlatformSetting" ("key", "value", "updatedAt") VALUES ('NOTIFICATION_SECRET', 'hunter2', now())`),
      ).rejects.toThrow(/invalid input value for enum/i);
    } finally {
      await db.close();
    }
  });

  it("enforces what a subscription and its recorded payments may claim", async () => {
    const db = await createMigratedDatabase();
    try {
      await seedLedger(db);

      // A grace is time given while a payment is on its way, so it extends a period rather
      // than shortening it — and a period cannot end before it started.
      await expect(
        db.exec(`UPDATE "SchoolSubscription" SET "graceEndsAt" = '2027-01-01' WHERE "id" = '${subscriptionOne}'`),
      ).rejects.toThrow(/SchoolSubscription_grace_extends_period_check/);
      await expect(
        db.exec(`UPDATE "SchoolSubscription" SET "currentPeriodEndsAt" = '2026-08-01' WHERE "id" = '${subscriptionOne}'`),
      ).rejects.toThrow(/SchoolSubscription_period_after_start_check/);

      // Money that arrived is a positive amount, quoted by a number in the ledger's shape,
      // covering a period that runs forwards.
      const paymentColumns = `"id", "subscriptionId", "schoolId", "number", "amount", "method", "coversFrom", "coversTo", "createdAt", "updatedAt"`;
      await expect(
        db.exec(`
          INSERT INTO "SubscriptionPayment" (${paymentColumns})
          VALUES ('6d6d6d6d-6d6d-466d-866d-6d6d6d6d6d6d', '${subscriptionOne}', '${schoolOne}', 'SUB-2026-0005', -400.00, 'CASH', '2027-03-01', '2027-09-01', now(), now());
        `),
      ).rejects.toThrow(/SubscriptionPayment_amount_check/);
      await expect(
        db.exec(`
          INSERT INTO "SubscriptionPayment" (${paymentColumns})
          VALUES ('6e6e6e6e-6e6e-466e-866e-6e6e6e6e6e6e', '${subscriptionOne}', '${schoolOne}', 'RCPT-7', 400.00, 'CASH', '2027-03-01', '2027-09-01', now(), now());
        `),
      ).rejects.toThrow(/SubscriptionPayment_number_shape_check/);
      await expect(
        db.exec(`
          INSERT INTO "SubscriptionPayment" (${paymentColumns})
          VALUES ('6f6f6f6f-6f6f-466f-866f-6f6f6f6f6f6f', '${subscriptionOne}', '${schoolOne}', 'SUB-2026-0006', 400.00, 'CASH', '2027-09-01', '2027-03-01', now(), now());
        `),
      ).rejects.toThrow(/SubscriptionPayment_covers_a_period_check/);

      // A code is quoted by the ledger and the activity log, so it is stored in the one
      // shape it is quoted in.
      await expect(
        db.exec(`
          INSERT INTO "SubscriptionPlan" ("id", "code", "name", "pupilLimit", "staffSeatLimit", "createdAt", "updatedAt")
          VALUES ('70707070-7070-4670-8670-707070707070', 'starter', 'Starter', 50, 3, now(), now());
        `),
      ).rejects.toThrow(/SubscriptionPlan_code_shape_check/);

      // The note is the only column written later: a payment is a record of what was said
      // when the money arrived, and correcting it would change the past.
      await expect(
        db.exec(`UPDATE "SubscriptionPayment" SET "amount" = 1.00 WHERE "id" = '${paymentOne}'`),
      ).rejects.toThrow(/cannot be edited/);
      await expect(
        db.exec(`UPDATE "SubscriptionPayment" SET "coversTo" = '2030-01-01' WHERE "id" = '${paymentOne}'`),
      ).rejects.toThrow(/cannot be edited/);
      await expect(
        db.exec(`DELETE FROM "SubscriptionPayment" WHERE "id" = '${paymentOne}'`),
      ).rejects.toThrow(/cannot be deleted/);
      await db.exec(`UPDATE "SubscriptionPayment" SET "note" = 'Cheque cleared on the 14th.' WHERE "id" = '${paymentOne}'`);
      const noted = await db.query<{ note: string | null }>(`SELECT "note" FROM "SubscriptionPayment" WHERE "id" = '${paymentOne}'`);
      expect(noted.rows[0]?.note).toBe("Cheque cleared on the 14th.");

      // A plan with schools on it is retired, never removed: the payments recorded against
      // it quote it, and a ledger that names a plan nobody can find is a ledger with a hole.
      await expect(db.exec(`DELETE FROM "SubscriptionPlan" WHERE "id" = '${planOne}'`)).rejects.toThrow(/SchoolSubscription_planId_fkey/);
      await db.exec(`DELETE FROM "SubscriptionPlan" WHERE "id" = '${planRetired}'`);
      const left = await db.query<{ code: string }>(`SELECT "code" FROM "SubscriptionPlan" ORDER BY "code"`);
      expect(left.rows.map((row) => row.code)).toEqual(["BASIC", "STANDARD"]);
    } finally {
      await db.close();
    }
  });
});
