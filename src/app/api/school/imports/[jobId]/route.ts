import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { databaseErrorCode, isDatabaseError } from "@/lib/db/errors";
import { getImportJob, IMPORT_ROLES, MARKS_IMPORT_ROLES } from "@/server/services/imports";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ jobId: string }> };

/**
 * What one past import did, row by row.
 *
 * The screen that runs an import shows its result straight away, but a head teacher comes
 * back the next morning and asks what happened to the file the bursar uploaded. That
 * question is answered from these rows, not from memory.
 *
 * Which imports a person may open depends on the file's kind, and that cannot be known
 * before the record is read: a teacher may see the marks files they are allowed to write
 * but not a pupil register, which is not theirs to read. A pupil file asked for by
 * somebody without the pupil roles is answered with the same 404 as a file that does not
 * exist, so the route does not confirm that the record is there.
 */
export async function GET(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const sessionContext = await getAuthContext();
  if (!sessionContext || sessionContext.kind !== "school") {
    return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  }
  const readsPupilImports = sessionContext.roles.some((role) => IMPORT_ROLES.includes(role));
  const readsMarksImports = sessionContext.roles.some((role) => MARKS_IMPORT_ROLES.includes(role));
  if (!readsPupilImports && !readsMarksImports) {
    return NextResponse.json({ error: "Only school leadership or a teacher can read an import." }, { status: 403 });
  }

  const { jobId } = await context.params;
  if (!z.string().uuid().safeParse(jobId).success) {
    return NextResponse.json({ error: "That import does not exist." }, { status: 404 });
  }

  try {
    const job = await getImportJob(sessionContext.schoolId, jobId);
    if (!job) return NextResponse.json({ error: "That import does not exist in this school." }, { status: 404 });
    if (job.kind === "STUDENTS" && !readsPupilImports) {
      return NextResponse.json({ error: "That import does not exist in this school." }, { status: 404 });
    }
    return NextResponse.json({ job });
  } catch (error) {
    console.error(
      "Import detail could not be read.",
      isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "The import could not be read. Try again or contact support." }, { status: 500 });
  }
}
