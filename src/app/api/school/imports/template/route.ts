import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { IMPORT_ROLES, marksImportTemplate, MARKS_IMPORT_ROLES, studentImportTemplate } from "@/server/services/imports";

export const runtime = "nodejs";

const TEMPLATES = {
  students: { body: studentImportTemplate, fileName: "schooldesk-pupil-import-template.csv", roles: IMPORT_ROLES, refusal: "Only a school administrator or headteacher can import pupil records." },
  marks: { body: marksImportTemplate, fileName: "schooldesk-marks-import-template.csv", roles: MARKS_IMPORT_ROLES, refusal: "Assessment marks can only be imported by school leadership or a teacher assigned to the class." },
} as const;

type TemplateKind = keyof typeof TEMPLATES;

function isTemplateKind(value: string | null): value is TemplateKind {
  return value === "students" || value === "marks";
}

/**
 * The empty import templates.
 *
 * A download rather than a list of column names on screen, because the thing that goes
 * wrong first in a school office is the header row: a column called "Admission No" is
 * accepted, but a column that was renamed by a merged cell or a stray space is not, and
 * the person fixing it needs the real file open in front of them.
 *
 * `?kind=marks` returns the marks header, which is also the header this app's own
 * assessment-marks download writes — so a teacher can export a roster, fill the score
 * column in offline, and upload that same file back.
 */
export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });

  const requested = new URL(request.url).searchParams.get("kind");
  const kind: TemplateKind = isTemplateKind(requested) ? requested : "students";
  const template = TEMPLATES[kind];
  if (!context.roles.some((role) => template.roles.includes(role))) {
    return NextResponse.json({ error: template.refusal }, { status: 403 });
  }

  return new NextResponse(template.body(), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${template.fileName}"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
