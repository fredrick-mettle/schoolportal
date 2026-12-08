/**
 * Reading a CSV file, which is how a school's roster arrives.
 *
 * The repository already had `src/lib/csv.ts` for *writing* downloads; this is the
 * other direction, and it is deliberately small and strict. A spreadsheet export is
 * quoted, may hold commas and line breaks inside a quoted cell, may use CRLF, and may
 * carry a byte-order mark — and if any of that is parsed loosely, a pupil's name lands
 * in the wrong column and the import writes wrong data that looks right.
 *
 * What it refuses, and why:
 *
 * - **More fields than the header row.** A stray quote or an unquoted comma shifts
 *   every column after it, so the row is reported with its line number rather than
 *   guessed at. Fewer fields is accepted and padded: Excel omits trailing empty
 *   cells, and "no second guardian" is a normal thing for a roster to say.
 * - **More rows than the caller allows**, and **more bytes**, so a pasted file cannot
 *   become a very long transaction.
 *
 * Blank lines are skipped and counted, because the last line of a file usually is one
 * and it is not a pupil.
 */

export interface CsvParseOptions {
  /** Reject a file with more data rows than this. */
  maxRows?: number;
  /** Reject input longer than this many UTF-8 bytes. */
  maxBytes?: number;
}

export interface CsvDocument {
  /** The header cells exactly as written, before any name matching. */
  headers: string[];
  /** Data rows, each padded to or checked against the header width. */
  rows: Array<{ line: number; fields: string[] }>;
  /** Empty lines skipped, reported so a row count can be reconciled. */
  skippedBlankLines: number;
}

export type CsvParseResult =
  | { ok: true; document: CsvDocument }
  | {
      ok: false;
      reason: "empty" | "no-header" | "too-large" | "too-many-rows" | "ragged" | "unterminated-quote";
      message: string;
      line?: number;
    };

/** `line` is 1-based and counts physical lines, so it matches what an editor shows. */
export function parseCsv(text: string, options: CsvParseOptions = {}): CsvParseResult {
  const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;
  const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;

  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, reason: "empty", message: "The file is empty." };
  }
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return {
      ok: false,
      reason: "too-large",
      message: `That file is larger than the ${Math.floor(maxBytes / 1024)} KB limit. Import one class at a time.`,
    };
  }

  // A spreadsheet saved as "CSV UTF-8" starts with a byte-order mark, which would
  // otherwise become part of the first header name.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const records: string[][] = [];
  /** The physical line each record starts on, so a message can be checked in an editor. */
  const recordLines: number[] = [];
  let skippedBlankLines = 0;

  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;

  /** Closes the current record. A blank one is counted and dropped, not imported. */
  const finishRecord = () => {
    record.push(field);
    const cells = record;
    const startedOn = recordStartLine;
    field = "";
    record = [];
    recordStartLine = line;
    if (cells.every((cell) => cell.trim() === "")) {
      skippedBlankLines += 1;
      return;
    }
    records.push(cells);
    recordLines.push(startedOn);
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;

    if (inQuotes) {
      if (character === '"') {
        // `""` inside a quoted cell is one literal quote.
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
          continue;
        }
        inQuotes = false;
        continue;
      }
      // A line break inside quotes is part of the cell, not a new row.
      if (character === "\n") line += 1;
      field += character;
      continue;
    }

    if (character === '"') {
      // A quote only opens a cell at its start; anywhere else it is text, which is
      // what a note holding `5'6"` needs.
      if (field.trim() === "") {
        field = "";
        inQuotes = true;
        continue;
      }
      field += character;
      continue;
    }

    if (character === ",") {
      record.push(field);
      field = "";
      continue;
    }

    if (character === "\r") {
      if (source[index + 1] === "\n") index += 1;
      line += 1;
      finishRecord();
      continue;
    }

    if (character === "\n") {
      line += 1;
      finishRecord();
      continue;
    }

    field += character;
  }

  // A quotation mark opened and never closed: everything after it was read as one
  // cell, so the rows below it are not what the file says. Refuse rather than guess.
  if (inQuotes) {
    return {
      ok: false,
      reason: "unterminated-quote",
      message: `Line ${recordStartLine} opens a quotation mark that is never closed, so the rest of the file was read as one cell. Close the quote, or remove it.`,
      line: recordStartLine,
    };
  }

  // The last record has no trailing newline to close it — but a file that *ends* with
  // a newline has nothing pending, and counting that as a skipped blank line would
  // make every file look one line longer than it is.
  if (field !== "" || record.length > 0) finishRecord();

  if (records.length === 0) {
    return { ok: false, reason: "no-header", message: "The file has no header row." };
  }

  const headers = records[0]!.map((header) => header.trim());
  const width = headers.length;

  const rows: Array<{ line: number; fields: string[] }> = [];
  for (const [position, cells] of records.slice(1).entries()) {
    const at = recordLines[position + 1]!;
    if (cells.length > width) {
      return {
        ok: false,
        reason: "ragged",
        message: `Line ${at} has ${cells.length} fields but the header row has ${width}. A comma or a quotation mark inside a cell usually causes this: quote the cell, or remove the comma.`,
        line: at,
      };
    }
    if (cells.length < width) cells.push(...Array.from({ length: width - cells.length }, () => ""));
    rows.push({ line: at, fields: cells.map((cell) => cell.trim()) });
    if (rows.length > maxRows) {
      return {
        ok: false,
        reason: "too-many-rows",
        message: `That file has more than ${maxRows} rows. Split it, or import one class at a time.`,
      };
    }
  }

  return { ok: true, document: { headers, rows, skippedBlankLines } };
}

/**
 * Header names arrive as a spreadsheet wrote them: `Admission Number`,
 * `admission_number`, `ADMISSIONNUMBER`. Matching folds case, spaces, underscores and
 * dashes, so an office does not have to retype a header to satisfy a computer.
 */
export function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/^\uFEFF/, "")
    .replace(/[^a-z0-9]+/g, "");
}

export interface HeaderMatch {
  /** Canonical key → index of the column that supplies it, or null when absent. */
  columns: Record<string, number | null>;
  /** Header cells that matched nothing, so a typo is visible rather than silent. */
  unknown: string[];
  /** Required keys the file does not have. */
  missing: string[];
}

export function matchHeaders(headers: string[], spec: Record<string, { aliases: string[]; required?: boolean }>): HeaderMatch {
  const normalized = headers.map(normalizeHeader);
  const columns: Record<string, number | null> = {};
  const claimed = new Set<number>();

  for (const [key, definition] of Object.entries(spec)) {
    const wanted = [key, ...definition.aliases].map(normalizeHeader);
    let found: number | null = null;
    // An exact match wins, and a column already claimed by an earlier key is not
    // taken again — two keys must never read the same column.
    for (const candidate of wanted) {
      const index = normalized.findIndex((header, position) => !claimed.has(position) && header === candidate);
      if (index >= 0) {
        found = index;
        break;
      }
    }
    if (found !== null) claimed.add(found);
    columns[key] = found;
  }

  const unknown = headers.filter((header, index) => !claimed.has(index) && header.trim() !== "");
  const missing = Object.entries(spec)
    .filter(([key, definition]) => definition.required && columns[key] === null)
    .map(([key]) => key);

  return { columns, unknown, missing };
}
