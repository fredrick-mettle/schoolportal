import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { databaseErrorCode, isDatabaseError, isUniqueConflict } from "@/lib/db/errors";
import { MESSAGE_ROLES, recordAbsenceAlerts } from "@/server/services/messages";

export const runtime = "nodejs";

const payloadSchema = z.object({
  action: z.literal("record-absence-alerts"),
  classId: z.string().uuid(),
  termId: z.string().uuid().nullish(),
});

/**
 * Records one absence alert per pupil on the term report's follow-up list.
 *
 * Leadership only: a teacher reads the list, and the school's threshold and its
 * wording are the headteacher's to act on. Idempotent per pupil per day through the
 * stored reference, so pressing it twice — or twice by accident in two tabs — texts
 * nobody twice.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => MESSAGE_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only school leadership can record absence alerts." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 4_096) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send a valid request." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > 4_096) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send a valid request." }, { status: 400 });
  }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Choose a class." }, { status: 400 });
  const payload = parsed.data;

  try {
    const result = await recordAbsenceAlerts({
      schoolId: context.schoolId,
      membershipId: context.membershipId,
      actorUserId: context.userId,
      roles: context.roles,
      classId: payload.classId,
      termId: payload.termId ?? null,
    });
    if (!result.ok) {
      const status = result.reason === "disabled" ? 409 : result.reason === "no-class" ? 404 : 409;
      return NextResponse.json({ error: result.message }, { status });
    }

    const parts = [
      result.recorded > 0
        ? `${result.recorded} absence alert${result.recorded === 1 ? "" : "s"} recorded for ${result.className}.`
        : `No new alerts for ${result.className}: today's were already recorded.`,
    ];
    if (result.alreadyRecorded > 0 && result.recorded > 0) parts.push(`${result.alreadyRecorded} pupil${result.alreadyRecorded === 1 ? "" : "s"} already alerted today.`);
    if (result.unreachable > 0) {
      parts.push(
        `${result.unreachable} pupil${result.unreachable === 1 ? "" : "s"} on the follow-up list ${
          result.unreachable === 1 ? "has" : "have"
        } no guardian phone number on file.`,
      );
    }
    parts.push(
      result.delivery.attempted === 0
        ? "No provider is configured, so each alert is recorded for a Super Admin to hand on."
        : `${result.delivery.sent} sent, ${result.delivery.failed} failed.`,
    );

    return NextResponse.json({
      message: parts.join(" "),
      recorded: result.recorded,
      alreadyRecorded: result.alreadyRecorded,
      unreachable: result.unreachable,
      flagged: result.flagged,
      day: result.day,
      delivery: result.delivery,
    });
  } catch (error) {
    if (isUniqueConflict(error)) {
      return NextResponse.json(
        { error: "Those alerts were recorded twice at the same moment. Refresh the list: one set was recorded, not two." },
        { status: 409 },
      );
    }
    console.error(
      "Absence alerts failed.",
      isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "Absence alerts could not be recorded. Try again or contact support." }, { status: 500 });
  }
}
