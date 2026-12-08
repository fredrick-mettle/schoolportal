import type { SchoolRole } from "@/lib/roles";
import { isUniqueConflict } from "@/lib/db/errors";
import { matchHeaders, normalizeHeader, parseCsv } from "@/lib/csv-parse";
import { toCsv } from "@/lib/csv";
import { accraDateKey } from "@/lib/format";
import { normalizeGhanaPhone } from "@/lib/phone";
import { withTenantContext } from "@/lib/tenancy/context";
import { ensureParentProfile } from "@/server/services/guardian-profiles";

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

export type StudentFileRefusalReason =
  | "empty"
  | "no-header"
  | "too-large"
  | "too-many-rows"
  | "ragged"
  | "unterminated-quote"
  | "missing-columns"
  | "no-data-rows";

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

export interface StudentImportOutcome {
  rowNumber: number;
  status: ImportRowStatus;
  message: string;
  label: string;
  studentId: string | null;
}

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
  outcomes: StudentImportOutcome[];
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

/** A refusal of the whole file, thrown inside the transaction so it rolls back. */
class ImportRefusal extends Error {
  constructor(readonly reason: StudentImportRefusalReason, message: string) {
    super(message);
    this.name = "ImportRefusal";
  }
}

/**
 * Carries a dry run's outcomes out of the transaction that is about to discard them.
 * Throwing is the only way to make Prisma roll back, so the results travel with the
 * error rather than in a return value.
 */
class DryRunComplete extends Error {
  constructor(
    readonly outcomes: StudentImportOutcome[],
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
async function recordRejectedImport(input: StudentImportInput, reason: string) {
  try {
    await withTenantContext(input.schoolId, async (tx) => {
      await tx.importJob.create({
        data: {
          schoolId: input.schoolId,
          createdByMembershipId: input.membershipId,
          kind: "STUDENTS",
          status: "FAILED",
          fileName: clip(input.fileName, 180),
          fileBytes: input.fileBytes,
          rowCount: 0,
          error: clip(reason, IMPORT_JOB_ERROR_MAX),
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
      await tx.schoolAuditLog.create({
        data: {
          schoolId: input.schoolId,
          actorUserId: input.userId,
          action: "STUDENT_IMPORT_REJECTED",
          entityType: "ImportJob",
          entityId: input.fileName,
          details: { source: "bulk_import", fileName: clip(input.fileName, 120), reason: clip(reason, 120) },
        },
      });
    });
  } catch (error) {
    // Losing the record of a refusal must not turn the refusal itself into a 500.
    console.error("Could not record a rejected import.", error instanceof Error ? error.message : error);
  }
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
    if (input.mode === "commit") await recordRejectedImport(input, file.message);
    return { ok: false, reason: file.reason, message: file.message };
  }

  try {
    return await withTenantContext(input.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: input.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") {
        throw new ImportRefusal("suspended", "This school workspace is suspended, so no pupil can be added to it.");
      }

      const year = await tx.academicYear.findFirst({
        where: { schoolId: input.schoolId, status: "ACTIVE" },
        select: { id: true, name: true, startsOn: true, endsOn: true },
        orderBy: { startsOn: "desc" },
      });
      if (!year) {
        throw new ImportRefusal("no-active-year", "This school has no active academic year, so there is nothing to enrol these pupils into.");
      }
      const yearStartsOn = dateLabel(year.startsOn);
      const yearEndsOn = dateLabel(year.endsOn);
      if (input.startsOn < yearStartsOn || input.startsOn > yearEndsOn) {
        throw new ImportRefusal(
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
      if (!target) throw new ImportRefusal("class-not-found", "Choose an active class in this school for these pupils to join.");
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

      const outcomes: StudentImportOutcome[] = [];
      const startsOn = new Date(`${input.startsOn}T00:00:00.000Z`);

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

        const savepoint = `import_row_${row.rowNumber}`;
        await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
        try {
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
    if (error instanceof ImportRefusal) {
      if (input.mode === "commit") await recordRejectedImport(input, error.message);
      return { ok: false, reason: error.reason, message: error.message };
    }
    throw error;
  }
}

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
  createdAt: string;
  startedBy: string;
}

/** The most recent imports, newest first, for the screen that offers the upload. */
export async function getImportHistory(schoolId: string, take = IMPORT_HISTORY_LENGTH): Promise<ImportHistoryEntry[]> {
  return withTenantContext(schoolId, async (tx) => {
    const jobs = await tx.importJob.findMany({
      where: { schoolId },
      orderBy: { createdAt: "desc" },
      take,
      include: { createdBy: { include: { user: { select: { fullName: true, email: true } } } } },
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
        where: { schoolId },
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
