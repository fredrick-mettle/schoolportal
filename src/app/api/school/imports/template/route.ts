import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { IMPORT_ROLES, studentImportTemplate } from "@/server/services/imports";

export const runtime = "nodejs";

/**
 * The empty pupil-import template.
 *
 * A download rather than a list of column names on screen, because the thing that goes
 * wrong first in a school office is the header row: a column called "Admission No" is
 * accepted, but a column that was renamed by a merged cell or a stray space is not, and
 * the person fixing it needs the real file open in front of them.
 */
export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => IMPORT_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can import pupil records." }, { status: 403 });
  }

  return new NextResponse(studentImportTemplate(), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="schooldesk-pupil-import-template.csv"',
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
