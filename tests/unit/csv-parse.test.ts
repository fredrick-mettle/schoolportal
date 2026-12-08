import { describe, expect, it } from "vitest";
import { matchHeaders, normalizeHeader, parseCsv } from "@/lib/csv-parse";

/**
 * The reader behind every import.
 *
 * These cases are the ones a real spreadsheet produces, not the ones a textbook
 * example does: a cell holding a comma, a cell holding a line break, `""` for one
 * literal quote, CRLF line endings, a byte-order mark, a trailing blank line, and a
 * row where somebody typed a comma they did not quote — which is the row that must be
 * refused rather than imported with its columns shifted.
 */

const SPEC = {
  admissionNumber: { aliases: ["admno", "admissionnumber", "studentnumber"], required: true },
  fullName: { aliases: ["name", "studentname", "pupilname", "nameofpupil", "nameofstudent"], required: true },
  gender: { aliases: ["sex"] },
};

describe("parseCsv", () => {
  it("reads a header row and the rows under it", () => {
    const result = parseCsv("Admission Number,Full Name\nSD-001,Ama Serwaa\nSD-002,Kofi Mensah\n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.headers).toEqual(["Admission Number", "Full Name"]);
    expect(result.document.rows).toEqual([
      { line: 2, fields: ["SD-001", "Ama Serwaa"] },
      { line: 3, fields: ["SD-002", "Kofi Mensah"] },
    ]);
    expect(result.document.skippedBlankLines).toBe(0);
  });

  it("keeps a comma, a line break and a quote inside a quoted cell", () => {
    const result = parseCsv('name,note\n"Ama, Jr.","said ""come early"""\n"Kofi\nMensah","line two"\n');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.rows[0]?.fields).toEqual(["Ama, Jr.", 'said "come early"']);
    // A cell that spans two physical lines still reports the line it *starts* on,
    // which is the line an editor shows when the office goes looking for it.
    expect(result.document.rows[1]).toEqual({ line: 3, fields: ["Kofi\nMensah", "line two"] });
  });

  it("treats a quote in the middle of a cell as text", () => {
    const result = parseCsv("name,height\nAma,5'6\"\n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.rows[0]?.fields).toEqual(["Ama", `5'6"`]);
  });

  it("accepts CRLF, a byte-order mark, and no trailing newline", () => {
    const result = parseCsv("\uFEFFadm,name\r\nSD-001,Ama\r\nSD-002,Kofi");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.headers).toEqual(["adm", "name"]);
    expect(result.document.rows.map((row) => row.fields[0])).toEqual(["SD-001", "SD-002"]);
    expect(result.document.rows[1]?.line).toBe(3);
  });

  it("skips blank lines and counts them", () => {
    const result = parseCsv("adm,name\n\nSD-001,Ama\n   \nSD-002,Kofi\n\n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.rows).toHaveLength(2);
    expect(result.document.skippedBlankLines).toBe(3);
  });

  it("pads a short row, because Excel omits trailing empty cells", () => {
    const result = parseCsv("adm,name,gender\nSD-001,Ama\n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.rows[0]?.fields).toEqual(["SD-001", "Ama", ""]);
  });

  it("refuses a file that ends inside a quoted cell", () => {
    const result = parseCsv('name,phone\n"Kofi,0244000000');
    expect(result).toMatchObject({ ok: false, reason: "unterminated-quote", line: 2 });
  });

  it("refuses a row with more fields than the header, naming the line", () => {
    const result = parseCsv("adm,name\nSD-001,Ama\nSD-002,Kofi, Mensah\n");
    expect(result).toMatchObject({ ok: false, reason: "ragged", line: 3 });
    if (result.ok) return;
    expect(result.message).toMatch(/Line 3 has 3 fields but the header row has 2/);
    expect(result.message).toMatch(/quote the cell|quotation mark/i);
  });

  it("refuses more rows than the caller allows", () => {
    const rows = Array.from({ length: 6 }, (_, index) => `SD-00${index + 1},Pupil ${index + 1}`).join("\n");
    const result = parseCsv(`adm,name\n${rows}\n`, { maxRows: 5 });
    expect(result).toMatchObject({ ok: false, reason: "too-many-rows" });
    if (result.ok) return;
    expect(result.message).toMatch(/more than 5 rows/);
  });

  it("refuses a file over the byte limit before parsing it", () => {
    const result = parseCsv(`adm,name\nSD-001,${"x".repeat(2_000)}\n`, { maxBytes: 1_024 });
    expect(result).toMatchObject({ ok: false, reason: "too-large" });
    if (result.ok) return;
    expect(result.message).toMatch(/larger than the 1 KB limit/);
  });

  it("says so when there is nothing to read", () => {
    expect(parseCsv("")).toMatchObject({ ok: false, reason: "empty" });
    expect(parseCsv("   \n\n")).toMatchObject({ ok: false, reason: "empty" });
    // Only newlines is an empty file; a row of nothing but separators has no header.
    expect(parseCsv("\n\n\n")).toMatchObject({ ok: false, reason: "empty" });
    expect(parseCsv(",,,\n,,,\n")).toMatchObject({ ok: false, reason: "no-header" });
  });

  it("trims cells, so a spreadsheet's padding is not a pupil's name", () => {
    const result = parseCsv(" adm , name \n  SD-001 ,  Ama Serwaa  \n");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.headers).toEqual(["adm", "name"]);
    expect(result.document.rows[0]?.fields).toEqual(["SD-001", "Ama Serwaa"]);
  });
});

describe("header matching", () => {
  it("folds case, spaces, underscores and dashes", () => {
    expect(normalizeHeader("Admission Number")).toBe("admissionnumber");
    expect(normalizeHeader("admission_number")).toBe("admissionnumber");
    expect(normalizeHeader("  FULL-NAME ")).toBe("fullname");
  });

  it("finds required columns by name or alias, and reports what it could not use", () => {
    const match = matchHeaders(["Admission Number", "Name of Pupil", "Sex", "Notes"], SPEC);
    expect(match.columns).toEqual({ admissionNumber: 0, fullName: 1, gender: 2 });
    expect(match.missing).toEqual([]);
    // A column nobody claimed is reported, not silently dropped: it is usually a
    // column the office meant to fill in.
    expect(match.unknown).toEqual(["Notes"]);
  });

  it("names the required columns a file does not have", () => {
    const match = matchHeaders(["Surname", "First Name"], SPEC);
    expect(match.missing).toEqual(["admissionNumber", "fullName"]);
    expect(match.columns.admissionNumber).toBeNull();
  });

  it("never lets two keys read the same column", () => {
    const match = matchHeaders(["name", "other"], {
      fullName: { aliases: ["name"], required: true },
      nickname: { aliases: ["name"] },
    });
    expect(match.columns.fullName).toBe(0);
    expect(match.columns.nickname).toBeNull();
    expect(match.unknown).toEqual(["other"]);
  });
});
