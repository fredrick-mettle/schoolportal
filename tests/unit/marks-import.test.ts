import { describe, expect, it } from "vitest";
import {
  describeMarksImport,
  MARKS_IMPORT_COLUMNS,
  marksImportTemplate,
  MAX_MARKS_IMPORT_ROWS,
  readMarksImportFile,
  type MarksImportSuccess,
} from "@/server/services/imports";

/**
 * The half of a marks import that a file alone can decide: what its columns mean, which
 * cells are marks at all, and which rows are malformed before any assessment is known.
 *
 * The other half — whether this pupil sat the assessment, whether the mark fits under its
 * maximum, whether it is already recorded, whether the results are frozen — needs the
 * assessment, and is covered by `tests/integration/write-paths.test.ts`.
 */

/** Builds a file from the template header, so a test never retypes the column names. */
function fileOf(...rows: string[]) {
  return [MARKS_IMPORT_COLUMNS.join(","), ...rows].join("\n");
}

describe("reading a marks import file", () => {
  it("accepts its own template header with one row underneath", () => {
    const result = readMarksImportFile(`${marksImportTemplate()}ADM-2026-014,Kofi Mensah,34.5\n`);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rowCount).toBe(1);
    const row = result.rows[0]!;
    expect(row.rowNumber).toBe(2);
    expect(row.label).toBe("Kofi Mensah (ADM-2026-014)");
    expect(row.admissionNumber).toBe("ADM-2026-014");
    expect(row.fullName).toBe("Kofi Mensah");
    expect(row.scoreText).toBe("34.5");
    expect(row.scoreHundredths).toBe(3450n);
    expect(row.problems).toEqual([]);
  });

  it("reads a header-only template as a file with no marks in it", () => {
    expect(readMarksImportFile(marksImportTemplate())).toMatchObject({ ok: false, reason: "no-data-rows" });
  });

  it("refuses a file with no Admission Number column", () => {
    const result = readMarksImportFile("Student Name,Score\nKofi Mensah,34\n");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("missing-columns");
    expect(result.message).toMatch(/Admission Number/);
  });

  it("refuses a file with no Score column rather than guessing which column holds marks", () => {
    const result = readMarksImportFile("Admission Number,Student Name,Grade\nADM-1,Kofi Mensah,A1\n");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("missing-columns");
    expect(result.message).toMatch(/Score/);
  });

  it("matches a header a teacher typed their own way", () => {
    const result = readMarksImportFile("Index Number,Name,Mark\nadm-14,Kofi Mensah,34\n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = result.rows[0]!;
    // Case is folded on the way in, because a register typed in lower case and one typed
    // in upper case are the same pupil to a person.
    expect(row.admissionNumber).toBe("ADM-14");
    expect(row.fullName).toBe("Kofi Mensah");
    expect(row.scoreHundredths).toBe(3400n);
    expect(row.problems).toEqual([]);
  });

  it("reads this app's own marks download without editing a single header", () => {
    const text = [
      "School,Academic year,Term,Class,Stream,Subject,Assessment,Assessment date,Maximum score,Admission number,Student name,Score",
      "Akosua Model Basic School (demo),2026/2027,Michaelmas,Basic 3,A,Mathematics,Mid-term Test,2026-10-12,40.00,ADM-014,Kofi Mensah,34.00",
      "Akosua Model Basic School (demo),2026/2027,Michaelmas,Basic 3,A,Mathematics,Mid-term Test,2026-10-12,40.00,ADM-015,Ama Owusu,",
    ].join("\n");
    const result = readMarksImportFile(text);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rowCount).toBe(2);
    expect(result.rows[0]!.scoreHundredths).toBe(3400n);
    // The nine columns that describe the assessment rather than the pupil are read,
    // reported and otherwise left alone — which is what makes the round trip work.
    expect(result.ignoredColumns).toEqual([
      "School",
      "Academic year",
      "Term",
      "Class",
      "Stream",
      "Subject",
      "Assessment",
      "Assessment date",
      "Maximum score",
    ]);
  });

  it("treats an empty score cell as no mark rather than as a mistake", () => {
    const result = readMarksImportFile(fileOf("ADM-1,Kofi Mensah,", "ADM-2,Ama Owusu,  "));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.map((row) => row.scoreHundredths)).toEqual([null, null]);
    expect(result.rows.flatMap((row) => row.problems)).toEqual([]);
  });

  it("refuses a score that is not a plain number", () => {
    const result = readMarksImportFile(fileOf(
      "ADM-1,Kofi Mensah,A1",
      "ADM-2,Ama Owusu,34%",
      'ADM-3,Yaw Boateng,"1,000"',
      "ADM-4,Abena Danso,12.",
      "ADM-5,Kwame Adjei,-3",
    ));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const row of result.rows) {
      expect(row.scoreHundredths).toBe(null);
      expect(row.problems).toHaveLength(1);
      expect(row.problems[0]).toMatch(/is not a mark this screen can read/);
    }
  });

  it("keeps a mark exact to the hundredth and refuses one with three decimals", () => {
    const result = readMarksImportFile(fileOf("ADM-1,Kofi Mensah,34.05", "ADM-2,Ama Owusu,34.055"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]!.scoreHundredths).toBe(3405n);
    expect(result.rows[1]!.problems[0]).toMatch(/is not a mark this screen can read/);
  });

  it("marks the second of two rows carrying the same admission number", () => {
    const result = readMarksImportFile(fileOf("ADM-1,Kofi Mensah,30", "ADM-1,Kofi Mensah,34"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]!.problems).toEqual([]);
    expect(result.rows[1]!.problems[0]).toMatch(/already on line 2 of this file/);
  });

  it("refuses a row with no admission number, because there is nothing to match it on", () => {
    const result = readMarksImportFile(fileOf(",Kofi Mensah,34"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]!.problems).toEqual(["Admission number is missing."]);
    expect(result.rows[0]!.label).toBe("Kofi Mensah");
  });

  it("names a row by its admission number when the file carries no name column", () => {
    const result = readMarksImportFile("Admission Number,Score\nADM-1,34\n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]!.label).toBe("ADM-1");
    expect(result.rows[0]!.fullName).toBe("");
    expect(result.ignoredColumns).toEqual([]);
  });

  it("refuses an admission number longer than the register allows", () => {
    const result = readMarksImportFile(fileOf(`${"A".repeat(33)},Kofi Mensah,34`));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]!.problems).toEqual(["Admission number is longer than 32 characters."]);
  });

  it("refuses more rows than one marks import may carry", () => {
    const rows = Array.from({ length: MAX_MARKS_IMPORT_ROWS + 1 }, (_, index) => `ADM-${index + 1},Pupil ${index + 1},30`);
    const result = readMarksImportFile(fileOf(...rows));
    expect(result).toMatchObject({ ok: false, reason: "too-many-rows" });
    if (result.ok) return;
    expect(result.message).toContain(`${MAX_MARKS_IMPORT_ROWS}`);
  });

  it("counts the physical line a row is on, quoted cells included", () => {
    const text = [
      MARKS_IMPORT_COLUMNS.join(","),
      'ADM-1,"Mensah,',
      'Kofi",34',
      "ADM-2,Ama Owusu,35",
    ].join("\n");
    const result = readMarksImportFile(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.map((row) => row.rowNumber)).toEqual([2, 4]);
    // The line break inside the quoted cell is kept as one space, which is what the
    // register itself would hold.
    expect(result.rows[0]!.fullName).toBe("Mensah, Kofi");
  });

  it("refuses a file that opens a quotation mark and never closes it", () => {
    const result = readMarksImportFile(fileOf('ADM-1,"Kofi Mensah,34'));
    expect(result).toMatchObject({ ok: false, reason: "unterminated-quote" });
  });

  it("refuses a row with more cells than the header has columns", () => {
    const result = readMarksImportFile(fileOf("ADM-1,Kofi Mensah,34,extra"));
    expect(result).toMatchObject({ ok: false, reason: "ragged" });
  });

  it("refuses an empty file", () => {
    expect(readMarksImportFile("")).toMatchObject({ ok: false, reason: "empty" });
    expect(readMarksImportFile("   \n\n")).toMatchObject({ ok: false, reason: "empty" });
  });

  it("collects every problem on one row rather than only the first", () => {
    const result = readMarksImportFile(fileOf(",Kofi Mensah,thirty"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]!.problems).toEqual([
      "Admission number is missing.",
      'Score "thirty" is not a mark this screen can read. Use a plain number from 0 to 1,000 with at most two decimal places, for example 34 or 34.5.',
    ]);
  });
});

describe("describing a marks import", () => {
  function resultOf(overrides: Partial<MarksImportSuccess> = {}): MarksImportSuccess {
    return {
      ok: true,
      mode: "dry-run",
      jobId: null,
      fileName: "basic-3-maths.csv",
      rowCount: 3,
      created: 2,
      skipped: 1,
      failed: 0,
      unlisted: 0,
      stillBlank: 1,
      ignoredColumns: [],
      outcomes: [],
      assessment: {
        id: "00000000-0000-4000-8000-0000000000a1",
        title: "Mid-term Test",
        classLabel: "Basic 3 A",
        subjectName: "Mathematics",
        termName: "Michaelmas",
        assessmentDate: "2026-10-12",
        maxScore: "40.00",
        rosterCount: 3,
        recordedCount: 2,
      },
      ...overrides,
    };
  }

  it("reads as a preview before anything is written", () => {
    expect(describeMarksImport(resultOf())).toBe("Preview: 3 rows read — 2 would be saved, 1 left as they were.");
  });

  it("reads as a result afterwards", () => {
    expect(describeMarksImport(resultOf({ mode: "commit", jobId: "00000000-0000-4000-8000-0000000000b2" }))).toBe(
      "Marks imported: 3 rows read — 2 saved, 1 left as they were.",
    );
  });

  it("says when pupils sat the assessment but were not in the file", () => {
    expect(describeMarksImport(resultOf({ mode: "commit", unlisted: 4 }))).toBe(
      "Marks imported: 3 rows read — 2 saved, 1 left as they were. 4 pupils in this assessment had no row in the file.",
    );
    expect(describeMarksImport(resultOf({ mode: "commit", unlisted: 1 }))).toMatch(/1 pupil in this assessment had no row/);
  });

  it("leaves out counts that are zero and pluralises one row", () => {
    expect(describeMarksImport(resultOf({ rowCount: 1, created: 1, skipped: 0 }))).toBe("Preview: 1 row read — 1 would be saved.");
    expect(describeMarksImport(resultOf({ rowCount: 2, created: 0, skipped: 0, failed: 2 }))).toBe(
      "Preview: 2 rows read — 0 would be saved, 2 could not be saved.",
    );
  });
});
