import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { databaseErrorCode, isDatabaseError } from "@/lib/db/errors";
import { archiveAnnouncement, MESSAGE_ROLES } from "@/server/services/messages";

export const runtime = "nodejs";

const payloadSchema = z.object({ action: z.literal("archive-announcement") });

type RouteContext = { params: Promise<{ announcementId: string }> };

export async function POST(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const sessionContext = await getAuthContext();
  if (!sessionContext || sessionContext.kind !== "school") {
    return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  }
  if (!sessionContext.roles.some((role) => MESSAGE_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only school leadership can withdraw an announcement." }, { status: 403 });
  }

  const { announcementId } = await context.params;
  if (!z.string().uuid().safeParse(announcementId).success) {
    return NextResponse.json({ error: "That announcement does not exist." }, { status: 404 });
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(await request.text());
  } catch {
    return NextResponse.json({ error: "Send a valid request." }, { status: 400 });
  }
  if (!payloadSchema.safeParse(rawBody).success) return NextResponse.json({ error: "Send a valid request." }, { status: 400 });

  try {
    const result = await archiveAnnouncement({
      schoolId: sessionContext.schoolId,
      actorUserId: sessionContext.userId,
      announcementId,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.message }, { status: result.reason === "not-found" ? 404 : 409 });
    }
    // Withdrawn, not deleted: the messages already recorded stay in the outbox, and
    // the audit trail keeps the entry saying who published it and who withdrew it.
    return NextResponse.json({
      message: `"${result.title}" is withdrawn. Messages already recorded for it are kept.`,
      announcementId: result.announcementId,
    });
  } catch (error) {
    console.error(
      "Announcement archive failed.",
      isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "The announcement could not be withdrawn. Try again or contact support." }, { status: 500 });
  }
}
