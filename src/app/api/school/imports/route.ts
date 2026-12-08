import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { databaseErrorCode, isDatabaseError } from "@/lib/db/errors";
import type { SchoolRole } from "@/lib/roles";
import {
  describeMarksImport,
  describeStudentImport,
  getImportHistory,
  IMPORT_ROLES,
  importMarks,
  importStudents,
  MARKS_IMPORT_ROLES,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  MAX_MARKS_IMPORT_ROWS,
  type ImportKind,
  type MarksImportRefusalReason,
  type StudentImportRefusalReason,
} from "@/server/services/imports";

export const runtime = "nodejs";

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date these pupils join the class.")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
  }, "Choose a valid calendar date.");

/**
 * What both kinds of file share: a name to keep, and the file's text.
 *
 * Sent as a string rather than as a multipart upload, because every other write in this
 * application is a JSON body with a size cap and an origin check, and a second upload
 * convention would be a second set of things to get wrong.
 */
const fileFields = {
  fileName: z.string().trim().min(1, "Choose a file to import.").max(180, "That file name is too long."),
  fileText: z.string().min(1, "That file is empty."),
};

const studentImportSchema = z.object({
  ...fileFields,
  action: z.enum(["preview-student-import", "run-student-import"]),
  classId: z.string().uuid("Choose the class these pupils are joining."),
  startsOn: dateOnly,
});

const marksImportSchema = z.object({
  ...fileFields,
  action: z.enum(["preview-marks-import", "run-marks-import"]),
  assessmentId: z.string().uuid("Choose the assessment these marks belong to."),
});

/**
 * The file cap plus room for JSON escaping: a spreadsheet with many accented names or
 * line breaks inside quoted cells grows when it is quoted into a JSON string.
 */
const BODY_LIMIT = MAX_IMPORT_FILE_BYTES + 512_000;

const MARKS_ACTIONS = new Set(["preview-marks-import", "run-marks-import"]);

/** A whole-file refusal is a bad request, except where another status says more. */
function studentRefusalStatus(reason: StudentImportRefusalReason): number {
  switch (reason) {
    case "too-large":
      return 413;
    case "suspended":
      return 403;
    case "class-not-found":
      return 404;
    case "no-active-year":
      return 409;
    default:
      return 400;
  }
}

/**
 * The marks equivalents, kept in step with the assessment screen: a frozen result and a
 * closed term are conflicts, a course this person does not teach is forbidden, and an
 * assessment that is not there is not found. A roster over the batch limit is a bad
 * request for the same reason `save-scores` makes it one — the file is fine, the class is
 * too big for one save.
 */
function marksRefusalStatus(reason: MarksImportRefusalReason): number {
  switch (reason) {
    case "too-large":
      return 413;
    case "suspended":
    case "not-assigned":
      return 403;
    case "assessment-not-found":
      return 404;
    case "term-not-active":
    case "results-finalized":
      return 409;
    default:
      return 400;
  }
}

function someRole(roles: SchoolRole[], allowed: SchoolRole[]) {
  return roles.some((role) => allowed.includes(role));
}

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!someRole(context.roles, IMPORT_ROLES) && !someRole(context.roles, MARKS_IMPORT_ROLES)) {
    return NextResponse.json({ error: "Only school leadership or a teacher can read the import history." }, { status: 403 });
  }
  const requestedKind = new URL(request.url).searchParams.get("kind");
  const kind: ImportKind | undefined = requestedKind === "marks" ? "MARKS" : requestedKind === "students" ? "STUDENTS" : undefined;
  try {
    // The service narrows the list to what these roles may see: a teacher is shown marks
    // files only, because the pupil register is not theirs to read.
    const jobs = await getImportHistory(context.schoolId, { roles: context.roles, kind });
    return NextResponse.json({
      jobs,
      limits: { maxRows: MAX_IMPORT_ROWS, maxBytes: MAX_IMPORT_FILE_BYTES, marksMaxRows: MAX_MARKS_IMPORT_ROWS },
    });
  } catch (error) {
    console.error(
      "Import history could not be read.",
      isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "The import history could not be read. Try again or contact support." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > BODY_LIMIT) {
    return NextResponse.json({ error: "That file is too large to import." }, { status: 413 });
  }
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send the file again." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > BODY_LIMIT) {
    return NextResponse.json({ error: "That file is too large to import." }, { status: 413 });
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send the file again." }, { status: 400 });
  }

  // The action is read before the schema is chosen so a malformed body is answered by the
  // schema that applies to it: a union of both would report whichever branch complained
  // first, which is usually the one the caller did not mean.
  const rawAction = typeof rawBody === "object" && rawBody !== null ? (rawBody as { action?: unknown }).action : undefined;
  const isMarks = typeof rawAction === "string" && MARKS_ACTIONS.has(rawAction);

  if (isMarks) {
    if (!someRole(context.roles, MARKS_IMPORT_ROLES)) {
      return NextResponse.json(
        { error: "Assessment marks can only be imported by school leadership or a teacher assigned to the class." },
        { status: 403 },
      );
    }
    const parsed = marksImportSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the import details." }, { status: 400 });
    }
    const payload = parsed.data;
    if (Buffer.byteLength(payload.fileText, "utf8") > MAX_IMPORT_FILE_BYTES) {
      return NextResponse.json({ error: "That file is larger than the 1 MB limit. Import one assessment at a time." }, { status: 413 });
    }
    const mode = payload.action === "run-marks-import" ? "commit" : "dry-run";
    try {
      const result = await importMarks({
        schoolId: context.schoolId,
        userId: context.userId,
        membershipId: context.membershipId,
        roles: context.roles,
        fileName: payload.fileName,
        fileBytes: Buffer.byteLength(payload.fileText, "utf8"),
        text: payload.fileText,
        assessmentId: payload.assessmentId,
        mode,
      });
      if (!result.ok) return NextResponse.json({ error: result.message, reason: result.reason }, { status: marksRefusalStatus(result.reason) });
      return NextResponse.json(
        {
          message: describeMarksImport(result),
          mode: result.mode,
          jobId: result.jobId,
          fileName: result.fileName,
          rowCount: result.rowCount,
          created: result.created,
          skipped: result.skipped,
          failed: result.failed,
          unlisted: result.unlisted,
          stillBlank: result.stillBlank,
          assessment: result.assessment,
          ignoredColumns: result.ignoredColumns,
          outcomes: result.outcomes,
        },
        // A preview changes nothing, so it is a plain 200; an import that wrote marks
        // created records and says so.
        { status: result.mode === "commit" ? 201 : 200 },
      );
    } catch (error) {
      console.error(
        "Marks import failed.",
        isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
      );
      return NextResponse.json(
        {
          error:
            mode === "commit"
              ? "The marks could not be imported. Check the assessment before trying the file again."
              : "The preview could not be read. Check the assessment before trying the file again.",
        },
        { status: 500 },
      );
    }
  }

  if (!someRole(context.roles, IMPORT_ROLES)) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can import pupil records." }, { status: 403 });
  }
  const parsed = studentImportSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the import details." }, { status: 400 });
  }
  const payload = parsed.data;
  if (Buffer.byteLength(payload.fileText, "utf8") > MAX_IMPORT_FILE_BYTES) {
    return NextResponse.json({ error: "That file is larger than the 1 MB limit. Import one class at a time." }, { status: 413 });
  }

  const mode = payload.action === "run-student-import" ? "commit" : "dry-run";
  try {
    const result = await importStudents({
      schoolId: context.schoolId,
      userId: context.userId,
      membershipId: context.membershipId,
      fileName: payload.fileName,
      fileBytes: Buffer.byteLength(payload.fileText, "utf8"),
      text: payload.fileText,
      classId: payload.classId,
      startsOn: payload.startsOn,
      mode,
    });
    if (!result.ok) return NextResponse.json({ error: result.message, reason: result.reason }, { status: studentRefusalStatus(result.reason) });
    return NextResponse.json(
      {
        message: describeStudentImport(result),
        mode: result.mode,
        jobId: result.jobId,
        fileName: result.fileName,
        rowCount: result.rowCount,
        created: result.created,
        skipped: result.skipped,
        failed: result.failed,
        ignoredColumns: result.ignoredColumns,
        outcomes: result.outcomes,
      },
      { status: result.mode === "commit" ? 201 : 200 },
    );
  } catch (error) {
    console.error(
      "Pupil import failed.",
      isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json(
      {
        error:
          mode === "commit"
            ? "The import could not be finished. Check the pupil list before trying the file again."
            : "The preview could not be read. Check the pupil list before trying the file again.",
      },
      { status: 500 },
    );
  }
}
