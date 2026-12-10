import { randomUUID } from "node:crypto";
import type { SchoolRole } from "@/lib/roles";
import { assessmentMarkToDecimal, parseAssessmentMark } from "@/lib/assessment-marks";
import { isUniqueConflict } from "@/lib/db/errors";
import { matchHeaders, normalizeHeader, parseCsv } from "@/lib/csv-parse";
import { toCsv } from "@/lib/csv";
import { accraDateKey } from "@/lib/format";
import { normalizeGhanaPhone } from "@/lib/phone";
import { withTenantContext } from "@/lib/tenancy/context";
import { ensureParentProfile } from "@/server/services/guardian-profiles";
import { capacityMessageOf, pupilCapacityOf } from "@/server/services/subscriptions";
import {
  getActiveTermWithNames,
  getAssessmentRoster,
  getFinalization,
  getRecordedScores,
  isAssignedCourse,
  listAssignedCourses,
  listTermAssessments,
  lockAcademicYearStatus,
  lockAssessmentForScoring,
} from "@/server/services/assessment-gates";

/**
 * Bulk import: a spreadsheet in, pupils out.
 *
 * A school that is opening its doors has a register in Excel and no appetite for typing
 * it in one pupil at a time. This service turns that file into the same records the
 * single-pupil form would have created — same validation, same guardian-account rules,
 * same audit trail — and keeps a durable record of what happened to every row.
 *
 * ## Two passes over the same code
 *
 * A preview that disagrees with the result is worse than no preview, so there is only
 * one code path. A dry run writes every pupil, every guardian account and every link
 * exactly as a real import would, inside a transaction that is then rolled back. The
 * outcomes it reports are therefore not a prediction assembled from parallel rules that
 * could drift; they are the real thing, undone.
 *
 * ## One row at a time
 *
 * Each data row is written inside its own `SAVEPOINT`, so a refusal — a guardian phone
 * number that belongs to a member of staff, an admission number that already exists —
 * costs that row and nothing else. PostgreSQL's own constraints stay in charge of what
 * is allowed; this service only decides what to do about a refusal, which is to note it
 * and carry on.
 */

/** Who may upload a register: the people who own the pupil list. */
export const IMPORT_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];

/** A file larger than this is a whole-school database dump, not a class register. */
export const MAX_IMPORT_FILE_BYTES = 1_048_576;
/**
 * Rows per file. Each row is several writes, and they all sit in one transaction that a
 * request has to finish, so the ceiling is about keeping an import inside a request
 * rather than about storage. A school importing its whole roll splits it by class.
 */
export const MAX_IMPORT_ROWS = 200;
export const MAX_GUARDIANS_PER_ROW = 4;
/** Jobs shown on the imports screen. */
export const IMPORT_HISTORY_LENGTH = 10;
/** The `ImportRow.message` column is CHECKed to 220 characters. */
export const IMPORT_ROW_MESSAGE_MAX = 220;
/** The `ImportJob.error` column is CHECKed to 300 characters. */
export const IMPORT_JOB_ERROR_MAX = 300;

export type ImportMode = "dry-run" | "commit";
export type ImportRowStatus = "CREATED" | "SKIPPED" | "FAILED";
type StudentGenderValue = "FEMALE" | "MALE" | "UNSPECIFIED";

/** The columns a pupil file may carry, in the order the template writes them. */
export const STUDENT_IMPORT_COLUMNS = [
  "Admission Number",
  "Full Name",
  "Gender",
  "Date of Birth",
  "Class",
  "Guardian 1 Name",
  "Guardian 1 Relationship",
  "Guardian 1 Phone",
  "Guardian 1 Email",
  "Guardian 2 Name",
  "Guardian 2 Relationship",
  "Guardian 2 Phone",
  "Guardian 2 Email",
  "Guardian 3 Name",
  "Guardian 3 Relationship",
  "Guardian 3 Phone",
  "Guardian 3 Email",
  "Guardian 4 Name",
  "Guardian 4 Relationship",
  "Guardian 4 Phone",
  "Guardian 4 Email",
] as const;

const PUPIL_HEADER_SPEC: Record<string, { aliases: string[]; required?: boolean }> = {
  admissionNumber: {
    aliases: ["admissionno", "admno", "pupilnumber", "studentnumber", "indexnumber", "studentid", "pupilid"],
    required: true,
  },
  fullName: {
    aliases: ["name", "pupilname", "studentname", "nameofpupil", "nameofstudent", "fullnameofpupil"],
    required: true,
  },
  gender: { aliases: ["sex"] },
  dateOfBirth: { aliases: ["dob", "birthdate", "pupildateofbirth", "dateofbirthofpupil"] },
  className: { aliases: ["class", "classnamestream", "classorsection", "classsection", "register", "form", "stream"] },
};

/**
 * Guardian columns are numbered rather than repeated, because one row of a spreadsheet
 * has to hold a whole family. Slot 1 is the primary contact, which is what the pupil
 * form means by "primary parent or guardian".
 */
function guardianHeaderSpec() {
  const spec: Record<string, { aliases: string[] }> = {};
  for (let slot = 1; slot <= MAX_GUARDIANS_PER_ROW; slot += 1) {
    const first = slot === 1;
    spec[`guardian${slot}Name`] = {
      aliases: first ? [`parent${slot}name`, "guardianname", "parentname", "primaryguardianname", "parentfullname"] : [`parent${slot}name`],
    };
    spec[`guardian${slot}Relationship`] = {
      aliases: first ? [`parent${slot}relationship`, "guardianrelationship", "parentrelationship", "relationshiptopupil", "relationship"] : [`parent${slot}relationship`],
    };
    spec[`guardian${slot}Phone`] = {
      aliases: first
        ? [`parent${slot}phone`, "guardianphone", "parentphone", "primaryguardianphone", "phonenumber", "phone", "mobile", "contactnumber", "guardiancontact"]
        : [`parent${slot}phone`, `parent${slot}phonenumber`],
    };
    spec[`guardian${slot}Email`] = {
      aliases: first ? [`parent${slot}email`, "guardianemail", "parentemail", "emailaddress", "email"] : [`parent${slot}email`],
    };
  }
  return spec;
}

const STUDENT_HEADER_SPEC = { ...PUPIL_HEADER_SPEC, ...guardianHeaderSpec() };

/**
 * The empty template: a header row and nothing else.
 *
 * It carries no example pupil on purpose. A template that ships with a sample row gets
 * uploaded with the sample row still in it, and then a school has a pupil called
 * "Example" in its register. The screen that offers the download lists the columns and
 * what each one accepts instead.
 */
export function studentImportTemplate(): string {
  return toCsv([STUDENT_IMPORT_COLUMNS as unknown as string[]]);
}

export interface GuardianDraft {
  fullName: string;
  relationship: string;
  /** Already normalised to `+233…`; a row with an unusable number never gets here. */
  phoneE164: string;
  email: string | null;
}

export interface StudentImportRow {
  /** Physical line in the file, so a message can be checked against the spreadsheet. */
  rowNumber: number;
  /** How the row is named in the preview: `Kofi Mensah (ADM-014)`, or `Row 7`. */
  label: string;
  admissionNumber: string;
  fullName: string;
  gender: StudentGenderValue;
  /** `YYYY-MM-DD`, or null when the cell was empty or unusable. */
  dateOfBirth: string | null;
  /** Optional per-row class, overriding the class chosen on screen. */
  className: string;
  guardians: GuardianDraft[];
  /** Anything that stops this row being imported. Empty means the row is ready. */
  problems: string[];
}

/** Everything a file can get wrong on its own, before any database is consulted. */
export type ImportFileRefusalReason =
  | "empty"
  | "no-header"
  | "too-large"
  | "too-many-rows"
  | "ragged"
  | "unterminated-quote"
  | "missing-columns"
  | "no-data-rows";

export type StudentFileRefusalReason = ImportFileRefusalReason;

export type StudentImportFile =
  | { ok: true; rowCount: number; rows: StudentImportRow[]; ignoredColumns: string[] }
  | { ok: false; reason: StudentFileRefusalReason; message: string };

const COLUMN_LABELS: Record<string, string> = {
  admissionNumber: "Admission Number",
  fullName: "Full Name",
};

const GENDER_WORDS: Record<string, StudentGenderValue> = {
  female: "FEMALE",
  f: "FEMALE",
  girl: "FEMALE",
  male: "MALE",
  m: "MALE",
  boy: "MALE",
  unspecified: "UNSPECIFIED",
  u: "UNSPECIFIED",
  "": "UNSPECIFIED",
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function clip(message: string, max: number) {
  return message.length <= max ? message : `${message.slice(0, max - 1).trimEnd()}…`;
}

function toLabel(value: string) {
  return normalizeHeader(value);
}

/**
 * Reads a date the way a Ghanaian register writes one: `dd/mm/yyyy` first, because that
 * is what `formatGhanaDate` prints and what a school's spreadsheet holds. ISO is
 * accepted too, since some exports use it. Anything else is a problem on the row rather
 * than a guess: `03/04/2015` could be either way round, but only one of them is the
 * child's birthday, and getting it wrong writes a wrong date that looks right.
 */
function readDateCell(raw: string): { value: string | null; problem?: string } {
  const text = raw.trim();
  if (text === "") return { value: null };

  const slashOrDash = text.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  const iso = text.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  const day = Number(slashOrDash?.[1] ?? iso?.[3]);
  const month = Number(slashOrDash?.[2] ?? iso?.[2]);
  const year = Number(slashOrDash?.[3] ?? iso?.[1]);
  if (!slashOrDash && !iso) {
    return { value: null, problem: `Date of birth "${clip(text, 24)}" is not a date this screen can read. Use dd/mm/yyyy.` };
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    year < 1900
  ) {
    return { value: null, problem: `Date of birth "${clip(text, 24)}" is not a real calendar date.` };
  }
  return { value: parsed.toISOString().slice(0, 10) };
}

function readGenderCell(raw: string): { value: StudentGenderValue; problem?: string } {
  const key = raw.toLowerCase().replace(/[^a-z]/g, "");
  const gender = GENDER_WORDS[key];
  if (!gender) {
    return { value: "UNSPECIFIED", problem: `Gender "${clip(raw.trim(), 24)}" is not recognised. Use Female, Male or leave the cell empty.` };
  }
  return { value: gender };
}

/**
 * Reads and checks a pupil file without touching the database.
 *
 * Everything decided here is decided by the file alone — missing columns, a date that is
 * not a date, a phone number that is not a Ghana number, the same admission number twice
 * in one sheet — so it can be unit-tested without a database and shown to the person
 * uploading before anything is written.
 */
export function readStudentImportFile(
  text: string,
  options: { today?: string; maxRows?: number; maxBytes?: number } = {},
): StudentImportFile {
  const today = options.today ?? accraDateKey();
  const parsed = parseCsv(text, {
    maxRows: options.maxRows ?? MAX_IMPORT_ROWS,
    maxBytes: options.maxBytes ?? MAX_IMPORT_FILE_BYTES,
  });
  if (!parsed.ok) return { ok: false, reason: parsed.reason, message: parsed.message };

  const match = matchHeaders(parsed.document.headers, STUDENT_HEADER_SPEC);
  if (match.missing.length > 0) {
    const names = match.missing.map((key) => COLUMN_LABELS[key] ?? key);
    return {
      ok: false,
      reason: "missing-columns",
      message: `The file has no ${names.join(" or ")} column. Download the template and keep its header row.`,
    };
  }
  if (parsed.document.rows.length === 0) {
    return { ok: false, reason: "no-data-rows", message: "The file has a header row but no pupils in it." };
  }

  const cell = (fields: string[], key: string) => {
    const index = match.columns[key];
    return index === null || index === undefined ? "" : (fields[index] ?? "");
  };

  const rows: StudentImportRow[] = [];
  const seenAdmissionNumbers = new Map<string, number>();

  for (const record of parsed.document.rows) {
    const problems: string[] = [];
    const { fields, line } = record;

    const admissionNumber = cell(fields, "admissionNumber").trim().toUpperCase();
    if (admissionNumber === "") {
      problems.push("Admission number is missing.");
    } else if (admissionNumber.length > 32) {
      problems.push("Admission number is longer than 32 characters.");
    } else if (seenAdmissionNumbers.has(admissionNumber)) {
      problems.push(`Admission number ${admissionNumber} is already on line ${seenAdmissionNumbers.get(admissionNumber)} of this file.`);
    } else {
      seenAdmissionNumbers.set(admissionNumber, line);
    }

    const fullName = cell(fields, "fullName").trim().replace(/\s+/g, " ");
    if (fullName.length < 2) problems.push("Full name is missing.");
    else if (fullName.length > 120) problems.push("Full name is longer than 120 characters.");

    const gender = readGenderCell(cell(fields, "gender"));
    if (gender.problem) problems.push(gender.problem);

    const dateOfBirth = readDateCell(cell(fields, "dateOfBirth"));
    if (dateOfBirth.problem) problems.push(dateOfBirth.problem);
    else if (dateOfBirth.value && dateOfBirth.value > today) problems.push("Date of birth is in the future.");

    const guardians: GuardianDraft[] = [];
    const phonesInRow = new Set<string>();
    for (let slot = 1; slot <= MAX_GUARDIANS_PER_ROW; slot += 1) {
      const name = cell(fields, `guardian${slot}Name`).trim().replace(/\s+/g, " ");
      const relationship = cell(fields, `guardian${slot}Relationship`).trim().replace(/\s+/g, " ");
      const phone = cell(fields, `guardian${slot}Phone`).trim();
      const email = cell(fields, `guardian${slot}Email`).trim().toLowerCase();
      if (name === "" && relationship === "" && phone === "" && email === "") continue;

      const at = `Guardian ${slot}`;
      if (name.length < 2) problems.push(`${at} has no name.`);
      else if (name.length > 120) problems.push(`${at} name is longer than 120 characters.`);
      if (relationship.length < 2) problems.push(`${at} has no relationship, for example Mother or Father.`);
      else if (relationship.length > 40) problems.push(`${at} relationship is longer than 40 characters.`);
      if (phone === "") {
        problems.push(`${at} has no phone number.`);
      } else {
        try {
          const phoneE164 = normalizeGhanaPhone(phone);
          if (phonesInRow.has(phoneE164)) problems.push(`${at} uses the same phone number as another guardian on this row.`);
          phonesInRow.add(phoneE164);
          // The row is refused when a name or a relationship is missing, so nothing here
          // invents one: a guardian written down as "Guardian" is a record nobody can
          // recognise later, and a wrong name is worse than a missing row.
          guardians.push({ fullName: name, relationship, phoneE164, email: email === "" ? null : email });
        } catch {
          problems.push(`${at} phone "${clip(phone, 24)}" is not a Ghana number. Use 0244 000 000 or +233244000000.`);
        }
      }
      if (email !== "" && !EMAIL_PATTERN.test(email)) problems.push(`${at} email "${clip(email, 40)}" is not an email address.`);
    }

    rows.push({
      rowNumber: line,
      label: fullName.length >= 2
        ? admissionNumber === "" ? fullName : `${fullName} (${admissionNumber})`
        : `Line ${line}`,
      admissionNumber,
      fullName,
      gender: gender.value,
      dateOfBirth: dateOfBirth.value,
      className: cell(fields, "className").trim().replace(/\s+/g, " "),
      guardians,
      problems,
    });
  }

  return { ok: true, rowCount: rows.length, rows, ignoredColumns: match.unknown };
}

/** What happened to one line of a file. `rowNumber` is the physical line, header included. */
export interface ImportOutcome {
  rowNumber: number;
  status: ImportRowStatus;
  message: string;
  label: string;
  /**
   * The pupil this row was about, when the row may name one. A refused row leaves it
   * null even when the pupil is known: the database CHECK that keeps a row honest about
   * a failure would otherwise let a refusal point at a pupil it did not write.
   */
  studentId: string | null;
}

export type StudentImportOutcome = ImportOutcome;

export type StudentImportRefusalReason =
  | StudentFileRefusalReason
  | "suspended"
  | "no-active-year"
  | "class-not-found"
  | "enrollment-window";

export type StudentImportRefusal = { ok: false; reason: StudentImportRefusalReason; message: string };

export type StudentImportSuccess = {
  ok: true;
  mode: ImportMode;
  jobId: string | null;
  fileName: string;
  rowCount: number;
  created: number;
  skipped: number;
  failed: number;
  ignoredColumns: string[];
  outcomes: ImportOutcome[];
};

export type StudentImportResult = StudentImportSuccess | StudentImportRefusal;

export interface StudentImportInput {
  schoolId: string;
  userId: string;
  membershipId: string;
  fileName: string;
  fileBytes: number;
  text: string;
  classId: string;
  /** `YYYY-MM-DD`, the date every pupil in the file is enrolled from. */
  startsOn: string;
  mode: ImportMode;
  today?: string;
}

/**
 * A refusal of the whole file, thrown inside the transaction so it rolls back.
 *
 * One class per importer rather than one for both: the reason each can give is a
 * different set, and a shared class would hand the catch block a union it then has to
 * assert its way back out of.
 */
class StudentRefusalError extends Error {
  constructor(readonly reason: StudentImportRefusalReason, message: string) {
    super(message);
    this.name = "StudentRefusalError";
  }
}

class MarksRefusalError extends Error {
  constructor(readonly reason: MarksImportRefusalReason, message: string) {
    super(message);
    this.name = "MarksRefusalError";
  }
}

/**
 * Carries a dry run's outcomes out of the transaction that is about to discard them.
 * Throwing is the only way to make Prisma roll back, so the results travel with the
 * error rather than in a return value.
 */
class DryRunComplete extends Error {
  constructor(
    readonly outcomes: ImportOutcome[],
    readonly ignoredColumns: string[],
    readonly rowCount: number,
  ) {
    super("dry-run");
    this.name = "DryRunComplete";
  }
}

function classLabel(schoolClass: { name: string; stream: string }) {
  return schoolClass.stream ? `${schoolClass.name} ${schoolClass.stream}` : schoolClass.name;
}

function dateLabel(value: Date) {
  return value.toISOString().slice(0, 10);
}

/** Turns whatever a row's write threw into a sentence a head teacher can act on. */
function explainRowFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "GUARDIAN_CONTACT_CONFLICT") {
    return "A guardian on this row could not be linked: that phone number or email belongs to an account that is not a parent here. Check the contact and add this pupil on its own.";
  }
  if (isUniqueConflict(error)) {
    return "A pupil or guardian contact with these details already exists in this school.";
  }
  console.error("Student import row failed.", message || "Unknown error");
  return "This row could not be saved. Add this pupil on the Pupils & guardians screen to see why.";
}

/**
 * Records a file that was refused before any row was read, so the imports screen can
 * show it. A refusal is worth keeping: someone uploaded a file and nothing happened,
 * and "nothing happened" with no trace is how a school ends up re-typing a register.
 */
export type ImportKind = "STUDENTS" | "MARKS";

export interface RejectedImport {
  schoolId: string;
  userId: string;
  membershipId: string;
  fileName: string;
  fileBytes: number;
  kind: ImportKind;
  /**
   * A marks job must name its assessment: the database refuses one that does not, so a
   * caller that has not established the assessment exists must not claim the `MARKS`
   * kind. `importMarks` checks the assessment before it records any refusal for exactly
   * this reason.
   */
  assessmentId?: string;
  /** The audit entry's own context, minus the reason this function adds. */
  details: Record<string, string | number>;
  action: "STUDENT_IMPORT_REJECTED" | "MARKS_IMPORT_REJECTED";
}

async function recordRejectedImport(rejected: RejectedImport, reason: string) {
  try {
    await withTenantContext(rejected.schoolId, async (tx) => {
      await tx.importJob.create({
        data: {
          schoolId: rejected.schoolId,
          createdByMembershipId: rejected.membershipId,
          kind: rejected.kind,
          status: "FAILED",
          fileName: clip(rejected.fileName, 180),
          fileBytes: rejected.fileBytes,
          rowCount: 0,
          error: clip(reason, IMPORT_JOB_ERROR_MAX),
          assessmentId: rejected.assessmentId ?? null,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
      await tx.schoolAuditLog.create({
        data: {
          schoolId: rejected.schoolId,
          actorUserId: rejected.userId,
          action: rejected.action,
          entityType: "ImportJob",
          entityId: rejected.fileName,
          details: { ...rejected.details, reason: clip(reason, 120) },
        },
      });
    });
  } catch (error) {
    // Losing the record of a refusal must not turn the refusal itself into a 500.
    console.error("Could not record a rejected import.", error instanceof Error ? error.message : error);
  }
}

function rejectedStudentImport(input: StudentImportInput): RejectedImport {
  return {
    schoolId: input.schoolId,
    userId: input.userId,
    membershipId: input.membershipId,
    fileName: input.fileName,
    fileBytes: input.fileBytes,
    kind: "STUDENTS",
    action: "STUDENT_IMPORT_REJECTED",
    details: { source: "bulk_import", fileName: clip(input.fileName, 120) },
  };
}

/**
 * Reads a pupil file and either reports what it would do or does it.
 *
 * `mode: "dry-run"` runs the identical writes inside a transaction that is rolled back,
 * so the preview cannot disagree with the import it previews.
 */
export async function importStudents(input: StudentImportInput): Promise<StudentImportResult> {
  const today = input.today ?? accraDateKey();
  const file = readStudentImportFile(input.text, { today });
  if (!file.ok) {
    if (input.mode === "commit") await recordRejectedImport(rejectedStudentImport(input), file.message);
    return { ok: false, reason: file.reason, message: file.message };
  }

  try {
    return await withTenantContext(input.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: input.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") {
        throw new StudentRefusalError("suspended", "This school workspace is suspended, so no pupil can be added to it.");
      }

      const year = await tx.academicYear.findFirst({
        where: { schoolId: input.schoolId, status: "ACTIVE" },
        select: { id: true, name: true, startsOn: true, endsOn: true },
        orderBy: { startsOn: "desc" },
      });
      if (!year) {
        throw new StudentRefusalError("no-active-year", "This school has no active academic year, so there is nothing to enrol these pupils into.");
      }
      const yearStartsOn = dateLabel(year.startsOn);
      const yearEndsOn = dateLabel(year.endsOn);
      if (input.startsOn < yearStartsOn || input.startsOn > yearEndsOn) {
        throw new StudentRefusalError(
          "enrollment-window",
          `The enrolment date must fall inside the ${year.name} academic year, which runs from ${yearStartsOn} to ${yearEndsOn}.`,
        );
      }

      const classes = await tx.schoolClass.findMany({
        where: { schoolId: input.schoolId, isActive: true },
        select: { id: true, name: true, stream: true },
        orderBy: [{ name: "asc" }, { stream: "asc" }],
      });
      const target = classes.find((schoolClass) => schoolClass.id === input.classId);
      if (!target) throw new StudentRefusalError("class-not-found", "Choose an active class in this school for these pupils to join.");
      const classesByName = new Map(classes.map((schoolClass) => [toLabel(classLabel(schoolClass)), schoolClass]));

      // Admission numbers already in the school, so a re-uploaded file skips instead of
      // failing on the unique index. Compared case-insensitively: a register typed in
      // lower case and one typed in upper case are the same pupil to a person.
      const wanted = [...new Set(file.rows.map((row) => row.admissionNumber).filter((value) => value !== ""))];
      const existingStudents = wanted.length === 0 ? [] : await tx.student.findMany({
        where: { schoolId: input.schoolId, admissionNumber: { in: wanted, mode: "insensitive" } },
        select: { id: true, admissionNumber: true, fullName: true },
      });
      const existingByAdmission = new Map(
        existingStudents.map((student) => [student.admissionNumber.toUpperCase(), student]),
      );

      /**
       * The plan's pupil limit, read once for the whole file.
       *
       * Once, not per row: the number a file is measured against must not move while it is
       * being written, and 200 counts of the same table is a cost nobody asked for. A school
       * with no subscription has no limit at all, which is the asymmetry `pupilCapacityOf`
       * documents — a missing plan is the platform's omission, not a reason to refuse a
       * child a place. A row that would take the school past its limit fails on its own, so
       * the places that do fit are used and the preview says exactly which rows did not,
       * rather than the whole file being thrown away for one pupil too many.
       */
      const capacity = await pupilCapacityOf(tx, input.schoolId);
      const room = capacity === null ? null : Math.max(0, capacity.pupilLimit - capacity.pupilCount);

      const outcomes: ImportOutcome[] = [];
      const startsOn = new Date(`${input.startsOn}T00:00:00.000Z`);
      /** Places this file has taken so far, so "already has" counts the rows already written. */
      let placesTaken = 0;

      for (const row of file.rows) {
        if (row.problems.length > 0) {
          const extra = row.problems.length > 1 ? ` (${row.problems.length - 1} more problem${row.problems.length === 2 ? "" : "s"})` : "";
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(`${row.problems[0]}${extra}`, IMPORT_ROW_MESSAGE_MAX),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        const placement = row.className === "" ? target : classesByName.get(toLabel(row.className));
        if (!placement) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(
              `No active class called "${clip(row.className, 40)}". The active classes are ${classes.map(classLabel).slice(0, 6).join(", ")}.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        const already = existingByAdmission.get(row.admissionNumber);
        if (already) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "SKIPPED",
            message: clip(`${row.admissionNumber} is already enrolled as ${already.fullName}. Nothing was changed.`, IMPORT_ROW_MESSAGE_MAX),
            label: row.label,
            studentId: already.id,
          });
          continue;
        }

        if (capacity !== null && room !== null && placesTaken >= room) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(
              capacityMessageOf({ ...capacity, pupilCount: capacity.pupilCount + placesTaken }, 1),
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        const savepoint = `import_row_${row.rowNumber}`;
        await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
        try {
          placesTaken += 1;
          const student = await tx.student.create({
            data: {
              schoolId: input.schoolId,
              admissionNumber: row.admissionNumber,
              fullName: row.fullName,
              dateOfBirth: row.dateOfBirth ? new Date(`${row.dateOfBirth}T00:00:00.000Z`) : null,
              gender: row.gender,
              status: "ACTIVE",
            },
          });
          await tx.studentEnrollment.create({
            data: {
              schoolId: input.schoolId,
              studentId: student.id,
              classId: placement.id,
              academicYearId: year.id,
              startsOn,
              status: "ACTIVE",
              isCurrent: true,
            },
          });
          for (const [index, guardian] of row.guardians.entries()) {
            const parentProfileId = await ensureParentProfile(tx, input.schoolId, {
              fullName: guardian.fullName,
              phone: guardian.phoneE164,
              email: guardian.email,
              relationship: guardian.relationship,
              // The first guardian in the file is the primary contact, which is what the
              // pupil form asks for when it asks which guardian is the main one.
              isPrimary: index === 0,
            }, guardian.phoneE164);
            await tx.studentGuardian.create({
              data: {
                schoolId: input.schoolId,
                studentId: student.id,
                parentProfileId,
                relationship: guardian.relationship,
                isPrimary: index === 0,
              },
            });
          }
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "CREATED",
            message: clip(
              row.guardians.length === 0
                ? `Added to ${classLabel(placement)} with no guardian contact yet.`
                : `Added to ${classLabel(placement)} with ${row.guardians.length} guardian${row.guardians.length === 1 ? "" : "s"}.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: student.id,
          });
          existingByAdmission.set(row.admissionNumber, { id: student.id, admissionNumber: row.admissionNumber, fullName: row.fullName });
        } catch (error) {
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(explainRowFailure(error), IMPORT_ROW_MESSAGE_MAX),
            label: row.label,
            studentId: null,
          });
        }
      }

      if (input.mode === "dry-run") throw new DryRunComplete(outcomes, file.ignoredColumns, file.rowCount);

      const created = outcomes.filter((outcome) => outcome.status === "CREATED").length;
      const skipped = outcomes.filter((outcome) => outcome.status === "SKIPPED").length;
      const failed = outcomes.filter((outcome) => outcome.status === "FAILED").length;

      const job = await tx.importJob.create({
        data: {
          schoolId: input.schoolId,
          createdByMembershipId: input.membershipId,
          kind: "STUDENTS",
          status: "COMPLETED",
          fileName: clip(input.fileName, 180),
          fileBytes: input.fileBytes,
          rowCount: file.rowCount,
          createdCount: created,
          skippedCount: skipped,
          failedCount: failed,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
      // Written with the foreign keys stated outright rather than nested under the job:
      // `ImportRow.schoolId` belongs to two relations at once (its school and its job's
      // composite key), and a nested create cannot be told which of them supplies it.
      await tx.importRow.createMany({
        data: outcomes.map((outcome) => ({
          schoolId: input.schoolId,
          jobId: job.id,
          rowNumber: outcome.rowNumber,
          status: outcome.status,
          message: outcome.message,
          studentId: outcome.studentId,
        })),
      });
      await tx.schoolAuditLog.create({
        data: {
          schoolId: input.schoolId,
          actorUserId: input.userId,
          action: "STUDENT_IMPORT_APPLIED",
          entityType: "ImportJob",
          entityId: job.id,
          details: {
            source: "bulk_import",
            fileName: clip(input.fileName, 120),
            rowCount: file.rowCount,
            createdCount: created,
            skippedCount: skipped,
            failedCount: failed,
          },
        },
      });

      return {
        ok: true as const,
        mode: input.mode,
        jobId: job.id,
        fileName: input.fileName,
        rowCount: file.rowCount,
        created,
        skipped,
        failed,
        ignoredColumns: file.ignoredColumns,
        outcomes,
      };
    });
  } catch (error) {
    if (error instanceof DryRunComplete) {
      const outcomes = error.outcomes;
      return {
        ok: true,
        mode: "dry-run",
        jobId: null,
        fileName: input.fileName,
        rowCount: error.rowCount,
        created: outcomes.filter((outcome) => outcome.status === "CREATED").length,
        skipped: outcomes.filter((outcome) => outcome.status === "SKIPPED").length,
        failed: outcomes.filter((outcome) => outcome.status === "FAILED").length,
        ignoredColumns: error.ignoredColumns,
        outcomes,
      };
    }
    if (error instanceof StudentRefusalError) {
      if (input.mode === "commit") await recordRejectedImport(rejectedStudentImport(input), error.message);
      return { ok: false, reason: error.reason, message: error.message };
    }
    throw error;
  }
}

type AssessmentLabelSource = {
  title: string;
  schoolClass: { name: string; stream: string };
  subject: { name: string };
} | null;

/** `Mid-term Test — Basic 3 A Mathematics`, or null for a pupil register. */
function assessmentLabelOf(assessment: AssessmentLabelSource): string | null {
  return assessment ? `${assessment.title} — ${classLabel(assessment.schoolClass)} ${assessment.subject.name}` : null;
}

/** The assessment a job points at, as far as a list of past imports needs it. */
const IMPORT_ASSESSMENT_SELECT = {
  title: true,
  schoolClass: { select: { name: true, stream: true } },
  subject: { select: { name: true } },
} as const;

export interface ImportHistoryEntry {
  id: string;
  kind: string;
  status: string;
  fileName: string;
  rowCount: number;
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  error: string | null;
  /** What a marks file was poured into. Null for a pupil register. */
  assessmentLabel: string | null;
  createdAt: string;
  startedBy: string;
}

/**
 * The most recent imports, newest first, for the screen that offers the upload.
 *
 * `roles` decides how much of the list is this person's business. A teacher may import
 * marks but may not see the pupil register, so a teacher is shown marks files only; the
 * filter lives here rather than in the route because "what may this person read" is the
 * service's question, and a second caller should not have to remember to ask it. With no
 * roles given the caller is treated as the pupil register's owner, which is what the
 * screen that lists every import has always meant.
 */
export async function getImportHistory(
  schoolId: string,
  options: { roles?: SchoolRole[]; take?: number; kind?: ImportKind } = {},
): Promise<ImportHistoryEntry[]> {
  const take = options.take ?? IMPORT_HISTORY_LENGTH;
  const seesPupilImports = (options.roles ?? IMPORT_ROLES).some((role) => IMPORT_ROLES.includes(role));
  // Intersected rather than overridden: a caller who asks for pupil files but may not
  // read the register gets an empty list, not the marks list they were not asking for
  // and not somebody else's pupils.
  const allowed: ImportKind[] = seesPupilImports ? ["STUDENTS", "MARKS"] : ["MARKS"];
  const wanted = options.kind ? (allowed.includes(options.kind) ? [options.kind] : []) : allowed;
  return withTenantContext(schoolId, async (tx) => {
    const jobs = await tx.importJob.findMany({
      where: { schoolId, kind: { in: wanted } },
      orderBy: { createdAt: "desc" },
      take,
      include: {
        createdBy: { include: { user: { select: { fullName: true, email: true } } } },
        assessment: { select: IMPORT_ASSESSMENT_SELECT },
      },
    });
    return jobs.map((job) => ({
      id: job.id,
      kind: job.kind,
      status: job.status,
      fileName: job.fileName,
      rowCount: job.rowCount,
      createdCount: job.createdCount,
      skippedCount: job.skippedCount,
      failedCount: job.failedCount,
      error: job.error,
      assessmentLabel: assessmentLabelOf(job.assessment),
      createdAt: job.createdAt.toISOString(),
      startedBy: job.createdBy.user.fullName || job.createdBy.user.email || "A school administrator",
    }));
  });
}

export interface ImportJobDetail {
  id: string;
  kind: string;
  status: string;
  fileName: string;
  rowCount: number;
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  error: string | null;
  assessmentLabel: string | null;
  createdAt: string;
  startedBy: string;
  rows: Array<{ rowNumber: number; status: ImportRowStatus; message: string | null; label: string | null }>;
}

/**
 * One past import and what happened to each of its rows.
 *
 * Returns null when the job is not this school's, which is the same answer as "does not
 * exist": a caller from another workspace gets a 404 either way, and row-level security
 * has already refused the read before this runs.
 */
export async function getImportJob(schoolId: string, jobId: string): Promise<ImportJobDetail | null> {
  return withTenantContext(schoolId, async (tx) => {
    const job = await tx.importJob.findFirst({
      where: { id: jobId, schoolId },
      include: {
        createdBy: { include: { user: { select: { fullName: true, email: true } } } },
        rows: {
          orderBy: { rowNumber: "asc" },
          include: { student: { select: { fullName: true } } },
        },
        assessment: { select: IMPORT_ASSESSMENT_SELECT },
      },
    });
    if (!job) return null;
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      fileName: job.fileName,
      rowCount: job.rowCount,
      createdCount: job.createdCount,
      skippedCount: job.skippedCount,
      failedCount: job.failedCount,
      error: job.error,
      assessmentLabel: assessmentLabelOf(job.assessment),
      createdAt: job.createdAt.toISOString(),
      startedBy: job.createdBy.user.fullName || job.createdBy.user.email || "A school administrator",
      rows: job.rows.map((row) => ({
        rowNumber: row.rowNumber,
        status: row.status as ImportRowStatus,
        message: row.message,
        label: row.student?.fullName ?? null,
      })),
    };
  });
}

/**
 * Everything the import screen needs before a file is chosen: the classes a register can
 * be poured into, the academic year those enrolments will sit in, and what this school
 * has uploaded before.
 */
export async function getImportWorkspace(schoolId: string) {
  const data = await withTenantContext(schoolId, async (tx) => {
    const [classes, year, jobs, pupilCount] = await Promise.all([
      tx.schoolClass.findMany({
        where: { schoolId, isActive: true },
        select: { id: true, name: true, stream: true },
        orderBy: [{ level: "asc" }, { name: "asc" }, { stream: "asc" }],
      }),
      tx.academicYear.findFirst({
        where: { schoolId, status: "ACTIVE" },
        select: { id: true, name: true, startsOn: true, endsOn: true },
        orderBy: { startsOn: "desc" },
      }),
      tx.importJob.findMany({
        where: { schoolId, kind: "STUDENTS" },
        orderBy: { createdAt: "desc" },
        take: IMPORT_HISTORY_LENGTH,
        include: { createdBy: { include: { user: { select: { fullName: true, email: true } } } } },
      }),
      tx.student.count({ where: { schoolId } }),
    ]);
    return { classes, year, jobs, pupilCount };
  });

  return {
    classes: data.classes.map((schoolClass) => ({
      id: schoolClass.id,
      label: classLabel(schoolClass),
    })),
    academicYear: data.year
      ? { id: data.year.id, name: data.year.name, startsOn: dateLabel(data.year.startsOn), endsOn: dateLabel(data.year.endsOn) }
      : null,
    pupilCount: data.pupilCount,
    jobs: data.jobs.map((job) => ({
      id: job.id,
      status: job.status,
      fileName: job.fileName,
      rowCount: job.rowCount,
      createdCount: job.createdCount,
      skippedCount: job.skippedCount,
      failedCount: job.failedCount,
      error: job.error,
      createdAt: job.createdAt.toISOString(),
      startedBy: job.createdBy.user.fullName || job.createdBy.user.email || "A school administrator",
    })),
    limits: {
      maxRows: MAX_IMPORT_ROWS,
      maxBytes: MAX_IMPORT_FILE_BYTES,
      guardiansPerRow: MAX_GUARDIANS_PER_ROW,
    },
    columns: STUDENT_IMPORT_COLUMNS as readonly string[],
    today: accraDateKey(),
  };
}

export type ImportWorkspaceData = Awaited<ReturnType<typeof getImportWorkspace>>;

/** A sentence describing an import result, for the screen and for the smoke check. */
export function describeStudentImport(result: StudentImportSuccess): string {
  const counted: string[] = [];
  counted.push(result.mode === "dry-run" ? `${result.created} would be added` : `${result.created} added`);
  if (result.skipped > 0) counted.push(`${result.skipped} skipped`);
  if (result.failed > 0) counted.push(`${result.failed} could not be added`);
  const rows = `${result.rowCount} row${result.rowCount === 1 ? "" : "s"} read`;
  return result.mode === "dry-run" ? `Preview: ${rows} — ${counted.join(", ")}.` : `Import finished: ${rows} — ${counted.join(", ")}.`;
}

/* ---------------------------------------------------------------------------
 * Marks: a spreadsheet of scores into one assessment
 * ---------------------------------------------------------------------------
 *
 * A teacher who has kept a mark book in Excel has 40 numbers to enter, and entering
 * them one pupil at a time on a phone in a staff room is where marks get mistyped. This
 * is the same trick the pupil importer uses, pointed at `AssessmentScore` instead of
 * `Student`.
 *
 * Three rules shape it:
 *
 * **One file, one assessment.** The assessment is chosen on screen, not read from the
 * file. A sheet with a column per assessment would need every one of those columns
 * checked against a different maximum, a different date and a different roster, and a
 * row that half-applied would be worse than a file that was refused. A term's worth of
 * marks is one upload per assessment.
 *
 * **The gates are the form's gates.** Which term is active, whether this person teaches
 * this class and subject, whether results have been frozen, and who was actually in the
 * class on the day it was sat all come from `assessment-gates`, the same module the
 * single-entry route calls, and the mark is written with the same `INSERT … ON CONFLICT`
 * statement. A file cannot do what the form cannot.
 *
 * **The admission number is the key, and a name that disagrees stops the row.** The
 * `Student Name` column is optional — the marks download this app produces carries it,
 * so the round trip works without editing a header — but when it is there and it does not
 * match the pupil that admission number belongs to, the row is refused rather than
 * saved. A mark written against the wrong child is the one mistake here that is hard to
 * see afterwards, and the fix is a corrected cell.
 */

/**
 * Who may upload a marks file: everyone who may type a mark into an assessment.
 *
 * Wider than the pupil importer on purpose. A teacher owns the marks for the classes
 * they teach, and `isAssignedCourse` narrows that to exactly those classes — a teacher
 * who uploads a file for somebody else's assessment is refused by the same check that
 * would refuse them on the assessment screen.
 */
export const MARKS_IMPORT_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"];

/**
 * Rows per marks file. `save-scores` accepts 500 marks in one request and an assessment
 * roster is capped at 500 pupils, so a whole class fits in one file; the ceiling is the
 * same number for the same reason, which is that one transaction has to finish inside
 * one request.
 */
export const MAX_MARKS_IMPORT_ROWS = 500;

/** The columns a marks file may carry, in the order the template writes them. */
export const MARKS_IMPORT_COLUMNS = ["Admission Number", "Student Name", "Score"] as const;

/**
 * Header names a marks sheet arrives with.
 *
 * `Student Name` and `Score` are the names this app's own assessment-marks download
 * uses, so a teacher can export a roster, fill the score column in offline and upload
 * the same file back. The nine context columns that download carries — school, year,
 * term, class, subject, assessment, date, maximum — are read, reported as ignored and
 * otherwise left alone.
 */
const MARKS_HEADER_SPEC: Record<string, { aliases: string[]; required?: boolean }> = {
  admissionNumber: {
    aliases: ["admissionno", "admno", "indexnumber", "studentnumber", "pupilnumber", "studentid", "pupilid"],
    required: true,
  },
  fullName: { aliases: ["studentname", "name", "pupilname", "nameofpupil", "nameofstudent"] },
  // Required: without it every row would read as "no mark for this pupil" and the whole
  // file would be skipped, which looks like success and saves nothing.
  score: { aliases: ["mark", "marks", "assessmentscore", "rawscore", "scoreachieved"], required: true },
};

const MARKS_COLUMN_LABELS: Record<string, string> = {
  admissionNumber: "Admission Number",
  fullName: "Student Name",
  score: "Score",
};

/**
 * The empty marks template: a header row and nothing else.
 *
 * No example pupil, for the reason the pupil template has none — a sample row gets
 * uploaded with the sample still in it, and then a school has a mark recorded against a
 * child called "Example".
 */
export function marksImportTemplate(): string {
  return toCsv([MARKS_IMPORT_COLUMNS as unknown as string[]]);
}

export interface MarksImportRow {
  /** Physical line in the file, so a message can be checked against the spreadsheet. */
  rowNumber: number;
  /** How the row is named in the preview: `Kofi Mensah (ADM-014)`, or `ADM-014`. */
  label: string;
  admissionNumber: string;
  /** As written, and may be empty: the name is a cross-check, never a key. */
  fullName: string;
  /** The score cell as written, quoted back in a refusal. */
  scoreText: string;
  /** Exact hundredths, or null when the cell was empty — no mark is not a bad mark. */
  scoreHundredths: bigint | null;
  /** Anything about the file alone that stops this row. Empty means the row is ready. */
  problems: string[];
}

export type MarksImportFile =
  | { ok: true; rowCount: number; rows: MarksImportRow[]; ignoredColumns: string[] }
  | { ok: false; reason: ImportFileRefusalReason; message: string };

/**
 * Reads a score cell.
 *
 * Empty is a value, not a mistake: a blank cell means "no mark for this pupil", which is
 * what the assessment screen means by leaving a pupil blank, and it is reported as a
 * skipped row rather than a refused one. Anything else has to be a plain number the mark
 * grammar accepts — no symbols, no thousands separator, at most two decimal places —
 * because `34%`, `1,000` and `A` are three different guesses about one cell.
 */
function readScoreCell(raw: string): { hundredths: bigint | null; problem?: string } {
  const text = raw.trim();
  if (text === "") return { hundredths: null };
  try {
    return { hundredths: parseAssessmentMark(text) };
  } catch {
    return {
      hundredths: null,
      problem: `Score "${clip(text, 24)}" is not a mark this screen can read. Use a plain number from 0 to 1,000 with at most two decimal places, for example 34 or 34.5.`,
    };
  }
}

/** Folds a name for comparison: case, punctuation and repeated spaces are not a person. */
function compareName(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first name, for a message that should read like a sentence about a child. */
function givenName(fullName: string) {
  const first = fullName.trim().split(/\s+/)[0];
  return first && first.length > 0 ? first : "This pupil";
}

/**
 * Reads and checks a marks file without touching the database.
 *
 * Only what the file alone can decide belongs here. Whether the pupil sat the assessment,
 * whether the mark fits under its maximum and whether it is already recorded all need the
 * assessment, so they are decided in `importMarks`.
 */
export function readMarksImportFile(
  text: string,
  options: { maxRows?: number; maxBytes?: number } = {},
): MarksImportFile {
  const parsed = parseCsv(text, {
    maxRows: options.maxRows ?? MAX_MARKS_IMPORT_ROWS,
    maxBytes: options.maxBytes ?? MAX_IMPORT_FILE_BYTES,
  });
  if (!parsed.ok) return { ok: false, reason: parsed.reason, message: parsed.message };

  const match = matchHeaders(parsed.document.headers, MARKS_HEADER_SPEC);
  if (match.missing.length > 0) {
    const names = match.missing.map((key) => MARKS_COLUMN_LABELS[key] ?? key);
    return {
      ok: false,
      reason: "missing-columns",
      message: `The file has no ${names.join(" or ")} column. Download the marks template and keep its header row.`,
    };
  }
  if (parsed.document.rows.length === 0) {
    return { ok: false, reason: "no-data-rows", message: "The file has a header row but no marks in it." };
  }

  const cell = (fields: string[], key: string) => {
    const index = match.columns[key];
    return index === null || index === undefined ? "" : (fields[index] ?? "");
  };

  const rows: MarksImportRow[] = [];
  const seenAdmissionNumbers = new Map<string, number>();

  for (const record of parsed.document.rows) {
    const problems: string[] = [];
    const { fields, line } = record;

    const admissionNumber = cell(fields, "admissionNumber").trim().toUpperCase();
    if (admissionNumber === "") {
      problems.push("Admission number is missing.");
    } else if (admissionNumber.length > 32) {
      problems.push("Admission number is longer than 32 characters.");
    } else if (seenAdmissionNumbers.has(admissionNumber)) {
      problems.push(`Admission number ${admissionNumber} is already on line ${seenAdmissionNumbers.get(admissionNumber)} of this file.`);
    } else {
      seenAdmissionNumbers.set(admissionNumber, line);
    }

    const fullName = cell(fields, "fullName").trim().replace(/\s+/g, " ");
    if (fullName.length > 120) problems.push("Student name is longer than 120 characters.");

    const scoreText = cell(fields, "score").trim();
    const score = readScoreCell(scoreText);
    if (score.problem) problems.push(score.problem);

    rows.push({
      rowNumber: line,
      label: fullName.length >= 2
        ? admissionNumber === "" ? fullName : `${fullName} (${admissionNumber})`
        : admissionNumber === "" ? `Line ${line}` : admissionNumber,
      admissionNumber,
      fullName,
      scoreText,
      scoreHundredths: score.hundredths,
      problems,
    });
  }

  return { ok: true, rowCount: rows.length, rows, ignoredColumns: match.unknown };
}

export type MarksImportRefusalReason =
  | ImportFileRefusalReason
  | "suspended"
  | "assessment-not-found"
  | "term-not-active"
  | "not-assigned"
  | "results-finalized"
  | "empty-roster"
  | "roster-too-large";

/** The assessment a marks file is being poured into, described for a person. */
export interface MarksImportAssessment {
  id: string;
  title: string;
  classLabel: string;
  subjectName: string;
  termName: string;
  /** `YYYY-MM-DD`. */
  assessmentDate: string;
  /** Decimal as text, exactly as the assessment stores its maximum. */
  maxScore: string;
  /** How many pupils sat it, and how many already have a mark. */
  rosterCount: number;
  recordedCount: number;
}

/** What a dry run carries out of the transaction that discards it. */
export interface MarksImportPreview {
  fileName: string;
  rowCount: number;
  ignoredColumns: string[];
  outcomes: ImportOutcome[];
  assessment: MarksImportAssessment;
  /** Pupils in this assessment with no row in the file at all. */
  unlisted: number;
  /** Pupils in this assessment who still have no mark, after this file. */
  stillBlank: number;
}

export type MarksImportSuccess = MarksImportPreview & {
  ok: true;
  mode: ImportMode;
  jobId: string | null;
  created: number;
  skipped: number;
  failed: number;
};

export type MarksImportRefusal = { ok: false; reason: MarksImportRefusalReason; message: string };

export type MarksImportResult = MarksImportSuccess | MarksImportRefusal;

export interface MarksImportInput {
  schoolId: string;
  userId: string;
  membershipId: string;
  /** Needed to decide whether this person sees every course or only their own. */
  roles: SchoolRole[];
  fileName: string;
  fileBytes: number;
  text: string;
  assessmentId: string;
  mode: ImportMode;
}

/** Carries a dry run's outcomes out of the transaction that is about to discard them. */
class MarksDryRunComplete extends Error {
  constructor(readonly preview: MarksImportPreview) {
    super("dry-run");
    this.name = "MarksDryRunComplete";
  }
}

/** Turns whatever a row's write threw into a sentence a teacher can act on. */
function explainMarksRowFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (isUniqueConflict(error)) {
    return "This pupil already has a mark for this assessment that could not be replaced. Refresh the assessment and try the row again.";
  }
  console.error("Marks import row failed.", message || "Unknown error");
  return "This mark could not be saved. Enter it on the assessment screen to see why.";
}

function rejectedMarksImport(input: MarksImportInput, assessmentId: string, assessmentTitle: string): RejectedImport {
  return {
    schoolId: input.schoolId,
    userId: input.userId,
    membershipId: input.membershipId,
    fileName: input.fileName,
    fileBytes: input.fileBytes,
    kind: "MARKS",
    assessmentId,
    action: "MARKS_IMPORT_REJECTED",
    details: { source: "marks_import", assessmentTitle: clip(assessmentTitle, 120), fileName: clip(input.fileName, 120) },
  };
}

function countOutcomes(outcomes: ImportOutcome[]) {
  return {
    created: outcomes.filter((outcome) => outcome.status === "CREATED").length,
    skipped: outcomes.filter((outcome) => outcome.status === "SKIPPED").length,
    failed: outcomes.filter((outcome) => outcome.status === "FAILED").length,
  };
}

function marksSuccess(mode: ImportMode, jobId: string | null, preview: MarksImportPreview): MarksImportSuccess {
  return { ok: true, mode, jobId, ...countOutcomes(preview.outcomes), ...preview };
}

/**
 * Reads a marks file and either reports what it would do or does it.
 *
 * `mode: "dry-run"` runs the identical upserts inside a transaction that is rolled back,
 * so the preview cannot disagree with the import it previews — including about which rows
 * would be skipped as already recorded, which only the real read can tell.
 */
export async function importMarks(input: MarksImportInput): Promise<MarksImportResult> {
  const file = readMarksImportFile(input.text);
  const isSchoolLeader = input.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");

  try {
    return await withTenantContext(input.schoolId, async (tx) => {
      // Found and locked before the file is judged. A `MARKS` job cannot be recorded
      // without an assessment the database can point at, so a refusal is only written
      // down once this one is known to exist.
      const locked = await lockAssessmentForScoring(tx, input.schoolId, input.assessmentId);
      if (!locked) throw new MarksRefusalError("assessment-not-found", "That assessment does not exist in this school.");

      const course = await tx.assessment.findUnique({
        where: { id_schoolId: { id: locked.id, schoolId: input.schoolId } },
        select: {
          title: true,
          schoolClass: { select: { name: true, stream: true } },
          subject: { select: { name: true } },
          term: { select: { name: true } },
        },
      });
      const place = classLabel(course?.schoolClass ?? { name: "this class", stream: "" });
      const subjectName = course?.subject.name ?? "this subject";
      const termName = course?.term.name ?? "this term";

      const school = await tx.school.findUnique({ where: { id: input.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") {
        throw new MarksRefusalError("suspended", "This school workspace is suspended, so no mark can be saved into it.");
      }

      const yearStatus = await lockAcademicYearStatus(tx, input.schoolId, locked.academicYearId);
      if (locked.termStatus !== "ACTIVE" || yearStatus !== "ACTIVE") {
        throw new MarksRefusalError(
          "term-not-active",
          `Marks can only be imported while the ${termName} term and its academic year are both active.`,
        );
      }

      const assigned = await isAssignedCourse({
        tx,
        schoolId: input.schoolId,
        membershipId: input.membershipId,
        academicYearId: locked.academicYearId,
        classId: locked.classId,
        subjectId: locked.subjectId,
        isSchoolLeader,
      });
      if (!assigned) {
        throw new MarksRefusalError(
          "not-assigned",
          `You are not assigned to ${subjectName} in ${place} for this academic year, so its marks are not yours to import.`,
        );
      }

      const finalization = await getFinalization(tx, input.schoolId, locked.classId, locked.subjectId, locked.termId, true);
      if (finalization?.status === "FINALIZED") {
        throw new MarksRefusalError(
          "results-finalized",
          `Term results are finalized for ${subjectName} in ${place}. A school leader must reopen them before a marks file can change anything.`,
        );
      }

      // Judged after the gates: a file with a broken header is worth fixing, but not
      // before knowing whether these results are frozen.
      if (!file.ok) throw new MarksRefusalError(file.reason, file.message);

      const roster = await getAssessmentRoster({
        tx,
        schoolId: input.schoolId,
        classId: locked.classId,
        academicYearId: locked.academicYearId,
        assessmentDate: locked.assessmentDate,
      });
      if (roster.length > MAX_MARKS_IMPORT_ROWS) {
        throw new MarksRefusalError(
          "roster-too-large",
          `More than ${MAX_MARKS_IMPORT_ROWS} pupils sat ${locked.title}, which is more than one import can save.`,
        );
      }
      if (roster.length === 0) {
        throw new MarksRefusalError(
          "empty-roster",
          `No pupil was enrolled in ${place} on ${locked.assessmentDate}, so there is nobody to mark for ${locked.title}.`,
        );
      }

      const rosterByAdmission = new Map(roster.map((pupil) => [pupil.admissionNumber.toUpperCase(), pupil]));
      const recorded = await getRecordedScores(tx, input.schoolId, locked.id);
      const maximumHundredths = parseAssessmentMark(locked.maxScore);
      const outcomes: ImportOutcome[] = [];

      for (const row of file.rows) {
        if (row.problems.length > 0) {
          const extra = row.problems.length > 1 ? ` (${row.problems.length - 1} more problem${row.problems.length === 2 ? "" : "s"})` : "";
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(`${row.problems[0]}${extra}`, IMPORT_ROW_MESSAGE_MAX),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        const pupil = rosterByAdmission.get(row.admissionNumber);
        if (!pupil) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(
              `${row.admissionNumber} was not in ${place} on ${locked.assessmentDate}, so there is no mark to save for this row.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        if (row.fullName !== "" && compareName(row.fullName) !== compareName(pupil.fullName)) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(
              `The name on this row ("${clip(row.fullName, 40)}") is not ${pupil.admissionNumber} on the register (${clip(pupil.fullName, 40)}). Correct one of them before saving a mark against this pupil.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        if (row.scoreHundredths === null) {
          const before = recorded.get(pupil.studentId);
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "SKIPPED",
            message: clip(
              before === undefined
                ? `No mark on this row. ${givenName(pupil.fullName)} was left without one.`
                : `No mark on this row. ${givenName(pupil.fullName)} keeps the ${before} already recorded.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: pupil.studentId,
          });
          continue;
        }

        if (row.scoreHundredths > maximumHundredths) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(
              `${row.scoreText} is above the maximum of ${locked.maxScore} for ${locked.title}.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: null,
          });
          continue;
        }

        const score = assessmentMarkToDecimal(row.scoreHundredths);
        const before = recorded.get(pupil.studentId);
        if (before !== undefined && before === score) {
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "SKIPPED",
            message: clip(`${givenName(pupil.fullName)} is already recorded as ${score}. Nothing was changed.`, IMPORT_ROW_MESSAGE_MAX),
            label: row.label,
            studentId: pupil.studentId,
          });
          continue;
        }

        const savepoint = `import_row_${row.rowNumber}`;
        await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
        try {
          // The same statement the assessment screen's save runs, one pupil at a time so
          // that a refusal costs a row rather than the file.
          await tx.$executeRaw`
            INSERT INTO "AssessmentScore" (
              "id", "schoolId", "assessmentId", "studentId", "score", "recordedByMembershipId", "createdAt", "updatedAt"
            ) VALUES (
              ${randomUUID()}::uuid, ${input.schoolId}::uuid, ${locked.id}::uuid, ${pupil.studentId}::uuid,
              ${score}::numeric, ${input.membershipId}::uuid, NOW(), NOW()
            )
            ON CONFLICT ("schoolId", "assessmentId", "studentId")
            DO UPDATE SET
              "score" = EXCLUDED."score",
              "recordedByMembershipId" = EXCLUDED."recordedByMembershipId",
              "updatedAt" = NOW()
          `;
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
          recorded.set(pupil.studentId, score);
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "CREATED",
            message: clip(
              before === undefined
                ? `Saved ${score} out of ${locked.maxScore}.`
                : `Changed from ${before} to ${score} out of ${locked.maxScore}.`,
              IMPORT_ROW_MESSAGE_MAX,
            ),
            label: row.label,
            studentId: pupil.studentId,
          });
        } catch (error) {
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          outcomes.push({
            rowNumber: row.rowNumber,
            status: "FAILED",
            message: clip(explainMarksRowFailure(error), IMPORT_ROW_MESSAGE_MAX),
            label: row.label,
            studentId: null,
          });
        }
      }

      const listedAdmissionNumbers = new Set(file.rows.map((row) => row.admissionNumber).filter((value) => value !== ""));
      const preview: MarksImportPreview = {
        fileName: input.fileName,
        rowCount: file.rowCount,
        ignoredColumns: file.ignoredColumns,
        outcomes,
        assessment: {
          id: locked.id,
          title: locked.title,
          classLabel: place,
          subjectName,
          termName,
          assessmentDate: locked.assessmentDate,
          maxScore: locked.maxScore,
          rosterCount: roster.length,
          recordedCount: recorded.size,
        },
        unlisted: roster.filter((pupil) => !listedAdmissionNumbers.has(pupil.admissionNumber.toUpperCase())).length,
        stillBlank: roster.filter((pupil) => !recorded.has(pupil.studentId)).length,
      };

      if (input.mode === "dry-run") throw new MarksDryRunComplete(preview);

      const { created, skipped, failed } = countOutcomes(outcomes);
      const job = await tx.importJob.create({
        data: {
          schoolId: input.schoolId,
          createdByMembershipId: input.membershipId,
          kind: "MARKS",
          status: "COMPLETED",
          fileName: clip(input.fileName, 180),
          fileBytes: input.fileBytes,
          rowCount: preview.rowCount,
          createdCount: created,
          skippedCount: skipped,
          failedCount: failed,
          assessmentId: locked.id,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
      // Stated outright rather than nested under the job, for the reason the pupil
      // importer states: `ImportRow.schoolId` belongs to two relations at once.
      await tx.importRow.createMany({
        data: outcomes.map((outcome) => ({
          schoolId: input.schoolId,
          jobId: job.id,
          rowNumber: outcome.rowNumber,
          status: outcome.status,
          message: outcome.message,
          studentId: outcome.studentId,
        })),
      });
      await tx.schoolAuditLog.create({
        data: {
          schoolId: input.schoolId,
          actorUserId: input.userId,
          action: "MARKS_IMPORT_APPLIED",
          entityType: "ImportJob",
          entityId: job.id,
          // Six pairs, which is what the activity screen renders: what was imported into,
          // how many rows were read, and what happened to them.
          details: {
            source: "marks_import",
            assessmentTitle: clip(`${locked.title} — ${place} ${subjectName}`, 120),
            rowCount: preview.rowCount,
            savedCount: created,
            skippedCount: skipped,
            failedCount: failed,
          },
        },
      });

      return marksSuccess("commit", job.id, preview);
    });
  } catch (error) {
    if (error instanceof MarksDryRunComplete) return marksSuccess("dry-run", null, error.preview);
    if (error instanceof MarksRefusalError) {
      // Recorded only when the assessment is known to exist, which is the only case the
      // `MARKS` kind allows.
      if (input.mode === "commit" && error.reason !== "assessment-not-found") {
        await recordRejectedImport(rejectedMarksImport(input, input.assessmentId, "This assessment"), error.message);
      }
      return { ok: false, reason: error.reason, message: error.message };
    }
    throw error;
  }
}

/** A sentence describing a marks import, for the screen and for the smoke check. */
export function describeMarksImport(result: MarksImportSuccess): string {
  const counted: string[] = [];
  counted.push(result.mode === "dry-run" ? `${result.created} would be saved` : `${result.created} saved`);
  if (result.skipped > 0) counted.push(`${result.skipped} left as they were`);
  if (result.failed > 0) counted.push(`${result.failed} could not be saved`);
  const rows = `${result.rowCount} row${result.rowCount === 1 ? "" : "s"} read`;
  const trailing = result.unlisted > 0 ? ` ${result.unlisted} pupil${result.unlisted === 1 ? "" : "s"} in this assessment had no row in the file.` : "";
  return result.mode === "dry-run"
    ? `Preview: ${rows} — ${counted.join(", ")}.${trailing}`
    : `Marks imported: ${rows} — ${counted.join(", ")}.${trailing}`;
}

/**
 * Everything the marks-import screen needs before a file is chosen: the active term, the
 * courses this person may mark, the assessments in the chosen course, and what this
 * school has uploaded before.
 *
 * The pickers are filtered by the same assignment rule the write path enforces, so the
 * screen cannot offer an assessment that `importMarks` would then refuse.
 */
export async function getMarksImportWorkspace({ schoolId, membershipId, roles, requestedClassId, requestedSubjectId, requestedAssessmentId }: {
  schoolId: string;
  membershipId: string;
  roles: SchoolRole[];
  requestedClassId?: string;
  requestedSubjectId?: string;
  requestedAssessmentId?: string;
}) {
  const isSchoolLeader = roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");

  const data = await withTenantContext(schoolId, async (tx) => {
    const activeTerm = await getActiveTermWithNames(tx, schoolId);
    const courses = activeTerm
      ? await listAssignedCourses({ tx, schoolId, membershipId, academicYearId: activeTerm.academicYearId, isSchoolLeader })
      : [];
    const selectedCourse = courses.find((course) => course.classId === requestedClassId && course.subjectId === requestedSubjectId)
      ?? courses[0]
      ?? null;
    const allAssessments = activeTerm && selectedCourse
      ? await listTermAssessments({
          tx,
          schoolId,
          classId: selectedCourse.classId,
          subjectId: selectedCourse.subjectId,
          termId: activeTerm.id,
        })
      : [];
    const assessments = allAssessments.slice(0, 100);
    const selectedAssessment = assessments.find((assessment) => assessment.id === requestedAssessmentId) ?? null;

    let rosterCount = 0;
    let rosterTooLarge = false;
    let recordedCount = 0;
    let resultsFinalized = false;
    if (activeTerm && selectedCourse && selectedAssessment) {
      const roster = await getAssessmentRoster({
        tx,
        schoolId,
        classId: selectedCourse.classId,
        academicYearId: activeTerm.academicYearId,
        assessmentDate: selectedAssessment.assessmentDate,
      });
      rosterTooLarge = roster.length > MAX_MARKS_IMPORT_ROWS;
      rosterCount = rosterTooLarge ? MAX_MARKS_IMPORT_ROWS : roster.length;
      recordedCount = (await getRecordedScores(tx, schoolId, selectedAssessment.id)).size;
      const finalization = await getFinalization(tx, schoolId, selectedCourse.classId, selectedCourse.subjectId, activeTerm.id, false);
      resultsFinalized = finalization?.status === "FINALIZED";
    }

    const jobs = await tx.importJob.findMany({
      where: { schoolId, kind: "MARKS" },
      orderBy: { createdAt: "desc" },
      take: IMPORT_HISTORY_LENGTH,
      include: {
        createdBy: { include: { user: { select: { fullName: true, email: true } } } },
        assessment: { select: IMPORT_ASSESSMENT_SELECT },
      },
    });

    return { activeTerm, courses, selectedCourse, assessments, selectedAssessment, allAssessments, rosterCount, rosterTooLarge, recordedCount, resultsFinalized, jobs };
  });

  return {
    activeTerm: data.activeTerm
      ? {
          id: data.activeTerm.id,
          name: data.activeTerm.name,
          academicYearName: data.activeTerm.academicYearName,
          startsOn: data.activeTerm.startsOn,
          endsOn: data.activeTerm.endsOn,
        }
      : null,
    courses: data.courses.map((course) => ({
      classId: course.classId,
      subjectId: course.subjectId,
      classLabel: classLabel({ name: course.className, stream: course.classStream }),
      subjectName: course.subjectName,
    })),
    selectedCourse: data.selectedCourse
      ? {
          classId: data.selectedCourse.classId,
          subjectId: data.selectedCourse.subjectId,
          classLabel: classLabel({ name: data.selectedCourse.className, stream: data.selectedCourse.classStream }),
          subjectName: data.selectedCourse.subjectName,
        }
      : null,
    assessments: data.assessments.map((assessment) => ({
      id: assessment.id,
      title: assessment.title,
      assessmentDate: assessment.assessmentDate,
      maxScore: assessment.maxScore,
      scoreCount: assessment.scoreCount,
    })),
    selectedAssessment: data.selectedAssessment
      ? {
          id: data.selectedAssessment.id,
          title: data.selectedAssessment.title,
          assessmentDate: data.selectedAssessment.assessmentDate,
          maxScore: data.selectedAssessment.maxScore,
          scoreCount: data.selectedAssessment.scoreCount,
        }
      : null,
    tooManyAssessments: data.allAssessments.length > 100,
    rosterCount: data.rosterCount,
    rosterTooLarge: data.rosterTooLarge,
    recordedCount: data.recordedCount,
    resultsFinalized: data.resultsFinalized,
    jobs: data.jobs.map((job) => ({
      id: job.id,
      status: job.status,
      fileName: job.fileName,
      rowCount: job.rowCount,
      createdCount: job.createdCount,
      skippedCount: job.skippedCount,
      failedCount: job.failedCount,
      error: job.error,
      assessmentLabel: assessmentLabelOf(job.assessment),
      createdAt: job.createdAt.toISOString(),
      startedBy: job.createdBy.user.fullName || job.createdBy.user.email || "A member of staff",
    })),
    limits: { maxRows: MAX_MARKS_IMPORT_ROWS, maxBytes: MAX_IMPORT_FILE_BYTES },
    columns: MARKS_IMPORT_COLUMNS as readonly string[],
    today: accraDateKey(),
  };
}

export type MarksImportWorkspaceData = Awaited<ReturnType<typeof getMarksImportWorkspace>>;
