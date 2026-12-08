import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { databaseErrorCode, isDatabaseError } from "@/lib/db/errors";
import {
  describeStudentImport,
  getImportHistory,
  IMPORT_ROLES,
  importStudents,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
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

const studentImportSchema = z.object({
  action: z.enum(["preview-student-import", "run-student-import"]),
  /** What the file was called on the uploader's machine, kept for the record. */
  fileName: z.string().trim().min(1, "Choose a file to import.").max(180, "That file name is too long."),
  /**
   * The file's text, sent as a string rather than as a multipart upload. Every other
   * write in this application is a JSON body with a size cap and an origin check, and a
   * second upload convention would be a second set of things to get wrong.
   */
  fileText: z.string().min(1, "That file is empty."),
  classId: z.string().uuid("Choose the class these pupils are joining."),
  startsOn: dateOnly,
});

/**
 * The file cap plus room for JSON escaping: a spreadsheet with many accented names or
 * line breaks inside quoted cells grows when it is quoted into a JSON string.
 */
const BODY_LIMIT = MAX_IMPORT_FILE_BYTES + 512_000;

/** A whole-file refusal is a bad request, except where another status says more. */
function refusalStatus(reason: StudentImportRefusalReason): number {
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

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => IMPORT_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can import pupil records." }, { status: 403 });
  }
  try {
    const jobs = await getImportHistory(context.schoolId);
    return NextResponse.json({ jobs, limits: { maxRows: MAX_IMPORT_ROWS, maxBytes: MAX_IMPORT_FILE_BYTES } });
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
  if (!context.roles.some((role) => IMPORT_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can import pupil records." }, { status: 403 });
  }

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
    if (!result.ok) return NextResponse.json({ error: result.message, reason: result.reason }, { status: refusalStatus(result.reason) });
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
      // A preview changes nothing, so it is a plain 200; an import that wrote pupils
      // created records and says so.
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
