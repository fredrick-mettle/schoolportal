import { describe, expect, it } from "vitest";
import {
  describeStudentImport,
  MAX_GUARDIANS_PER_ROW,
  readStudentImportFile,
  studentImportTemplate,
  STUDENT_IMPORT_COLUMNS,
  type StudentImportSuccess,
} from "@/server/services/imports";

/**
 * The half of a pupil import that a file alone can decide: what its columns mean, what
 * its cells say, and which rows cannot be imported whatever the database holds.
 *
 * These rules run before anything is written, so they are what a preview shows. The
 * other half — an admission number that is already enrolled, a guardian phone that
 * belongs to a member of staff — needs a database and is covered by
 * `tests/integration/write-paths.test.ts`.
 */

const TODAY = "2026-12-08";

/** Builds a file from the template header, so a test never retypes the column names. */
function fileOf(...rows: string[]) {
  return [STUDENT_IMPORT_COLUMNS.join(","), ...rows].join("\n");
}

describe("reading a pupil import file", () => {
  it("accepts its own template header with one row underneath", () => {
    const text = `${studentImportTemplate()}ADM-2026-010,Ama Mensah,Female,04/05/2016,Basic 3 A,Yaw Mensah,Father,0244000111,,,,,\n`;
    const result = readStudentImportFile(text, { today: TODAY });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rowCount).toBe(1);
    const row = result.rows[0]!;
    expect(row.label).toBe("Ama Mensah (ADM-2026-010)");
    expect(row.admissionNumber).toBe("ADM-2026-010");
    expect(row.gender).toBe("FEMALE");
    expect(row.dateOfBirth).toBe("2016-05-04");
    expect(row.className).toBe("Basic 3 A");
    expect(row.problems).toEqual([]);
    expect(row.guardians).toEqual([
      { fullName: "Yaw Mensah", relationship: "Father", phoneE164: "+233244000111", email: null },
    ]);
  });

  it("reads a header-only template as a file with no pupils in it", () => {
    const result = readStudentImportFile(studentImportTemplate(), { today: TODAY });
    expect(result).toMatchObject({ ok: false, reason: "no-data-rows" });
  });

  it("refuses a file with no Admission Number column", () => {
    const result = readStudentImportFile("Full Name,Gender\nAma Mensah,Female\n", { today: TODAY });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("missing-columns");
    expect(result.message).toMatch(/Admission Number/);
  });

  it("matches a header an office typed its own way", () => {
    const result = readStudentImportFile("admission_no,Pupil Name,Sex,D.O.B.,Parent Name,Relationship,Phone Number\n7b,Ama Mensah,F,4/5/2016,Yaw Mensah,Father,0244000111\n", {
      today: TODAY,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = result.rows[0]!;
    expect(row.admissionNumber).toBe("7B");
    expect(row.fullName).toBe("Ama Mensah");
    expect(row.gender).toBe("FEMALE");
    expect(row.dateOfBirth).toBe("2016-05-04");
    expect(row.guardians[0]?.phoneE164).toBe("+233244000111");
    expect(row.problems).toEqual([]);
  });

  it("reports the columns it ignored rather than reading them silently", () => {
    const result = readStudentImportFile("Admission Number,Full Name,House,Remarks\nA1,Ama Mensah,Ako,Transfer\n", { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ignoredColumns).toEqual(["House", "Remarks"]);
  });

  it("reads dates both ways round and refuses one that is not a date", () => {
    const result = readStudentImportFile(
      fileOf(
        "A1,Ama Mensah,Female,04/05/2016",
        "A2,Kofi Mensah,Male,2016-05-04",
        "A3,Yaa Mensah,Female,31/02/2016",
        "A4,Kwame Mensah,Male,May 2016",
      ),
      { today: TODAY },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.dateOfBirth).toBe("2016-05-04");
    expect(result.rows[1]?.dateOfBirth).toBe("2016-05-04");
    expect(result.rows[2]?.dateOfBirth).toBeNull();
    expect(result.rows[2]?.problems.join(" ")).toMatch(/not a real calendar date/);
    expect(result.rows[3]?.problems.join(" ")).toMatch(/dd\/mm\/yyyy/);
  });

  it("refuses a birthday in the future", () => {
    const result = readStudentImportFile(fileOf("A1,Ama Mensah,Female,09/12/2026"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.problems).toEqual(["Date of birth is in the future."]);
  });

  it("takes a blank gender as unspecified and an unknown one as a problem", () => {
    const result = readStudentImportFile(fileOf("A1,Ama Mensah,,", "A2,Kofi Mensah,boy,", "A3,Yaa Mensah,X,"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.gender).toBe("UNSPECIFIED");
    expect(result.rows[1]?.gender).toBe("MALE");
    expect(result.rows[2]?.gender).toBe("UNSPECIFIED");
    expect(result.rows[2]?.problems.join(" ")).toMatch(/not recognised/);
  });

  it("marks the second of two rows carrying the same admission number", () => {
    const result = readStudentImportFile(fileOf("A1,Ama Mensah", "A1,Someone Else", "a1,Third Pupil"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.problems).toEqual([]);
    expect(result.rows[1]?.problems.join(" ")).toMatch(/already on line 2/);
    expect(result.rows[2]?.problems.join(" ")).toMatch(/already on line 2/);
  });

  it("refuses a row with no name and a row with no admission number", () => {
    const result = readStudentImportFile(fileOf(",Ama Mensah", "A2,", "A3,Bo"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.problems).toEqual(["Admission number is missing."]);
    expect(result.rows[1]?.problems).toEqual(["Full name is missing."]);
    // Two characters is the shortest name the single-pupil form accepts.
    expect(result.rows[2]?.problems).toEqual([]);
    expect(result.rows[1]?.label).toBe("Line 3");
  });

  it("reads up to four guardians and skips the slots a row left empty", () => {
    const cells = ["A1", "Ama Mensah", "", "", ""];
    for (let slot = 1; slot <= MAX_GUARDIANS_PER_ROW; slot += 1) {
      cells.push(slot === 2 ? "" : `Guardian ${slot}`, slot === 2 ? "" : "Aunt", slot === 2 ? "" : `024400011${slot}`, "");
    }
    const result = readStudentImportFile(fileOf(cells.join(",")), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.guardians).toHaveLength(3);
    expect(result.rows[0]?.guardians.map((guardian) => guardian.relationship)).toEqual(["Aunt", "Aunt", "Aunt"]);
    expect(result.rows[0]?.problems).toEqual([]);
  });

  it("refuses a guardian phone that is not a Ghana number, and one used twice on a row", () => {
    const result = readStudentImportFile(
      fileOf(
        "A1,Ama Mensah,,,,Yaw Mensah,Father,12345",
        "A2,Kofi Mensah,,,,Yaw Mensah,Father,0244000111,,Adjoa Mensah,Mother,0244000111",
        "A3,Yaa Mensah,,,,Yaw Mensah,Father,0244000111,,Adjoa Mensah,Mother,0244000112",
      ),
      { today: TODAY },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.problems.join(" ")).toMatch(/not a Ghana number/);
    expect(result.rows[0]?.guardians).toHaveLength(0);
    expect(result.rows[1]?.problems.join(" ")).toMatch(/same phone number as another guardian/);
    expect(result.rows[2]?.guardians).toHaveLength(2);
    expect(result.rows[2]?.problems).toEqual([]);
  });

  it("refuses a guardian half written down", () => {
    const result = readStudentImportFile(fileOf("A1,Ama Mensah,,,,Yaw Mensah,,0244000111,,,Mother,0244000112"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.problems).toEqual([
      "Guardian 1 has no relationship, for example Mother or Father.",
      "Guardian 2 has no name.",
    ]);
  });

  it("refuses an email address that is not one", () => {
    const result = readStudentImportFile(fileOf("A1,Ama Mensah,,,,Yaw Mensah,Father,0244000111,yaw@mensah"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.problems.join(" ")).toMatch(/is not an email address/);
  });

  it("keeps a row's problems to the ones that matter and says how many more there are", () => {
    const result = readStudentImportFile(fileOf(",,,,,,Father,12345"), { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const problems = result.rows[0]!.problems;
    expect(problems.length).toBeGreaterThanOrEqual(3);
    expect(problems[0]).toBe("Admission number is missing.");
  });

  it("refuses more rows than one import may carry", () => {
    const rows = Array.from({ length: 5 }, (_, index) => `A${index + 1},Pupil ${index + 1}`);
    const result = readStudentImportFile(fileOf(...rows), { today: TODAY, maxRows: 3 });
    expect(result).toMatchObject({ ok: false, reason: "too-many-rows" });
  });

  it("counts the physical line a problem is on, quoted cells included", () => {
    const result = readStudentImportFile(
      [STUDENT_IMPORT_COLUMNS.join(","), '"A1","Mensah, Ama"', "", "A2,Kofi Mensah"].join("\n"),
      { today: TODAY },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.rowNumber).toBe(2);
    expect(result.rows[0]?.fullName).toBe("Mensah, Ama");
    expect(result.rows[1]?.rowNumber).toBe(4);
  });
});

describe("describing an import result", () => {
  const summary = {
    ok: true,
    jobId: "job-1",
    fileName: "basic-3.csv",
    rowCount: 3,
    created: 1,
    skipped: 1,
    failed: 1,
    ignoredColumns: [],
    outcomes: [],
  } as unknown as StudentImportSuccess;

  it("reads as a preview before anything is written", () => {
    expect(describeStudentImport({ ...summary, mode: "dry-run" })).toBe(
      "Preview: 3 rows read — 1 would be added, 1 skipped, 1 could not be added.",
    );
  });

  it("reads as a result afterwards", () => {
    expect(describeStudentImport({ ...summary, mode: "commit", jobId: "job-1" })).toBe(
      "Import finished: 3 rows read — 1 added, 1 skipped, 1 could not be added.",
    );
  });

  it("leaves out counts that are zero and pluralises one row", () => {
    expect(describeStudentImport({ ...summary, mode: "commit", rowCount: 1, skipped: 0, failed: 0 })).toBe(
      "Import finished: 1 row read — 1 added.",
    );
  });
});
