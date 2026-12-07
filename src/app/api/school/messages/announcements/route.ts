import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { databaseErrorCode, isDatabaseError, isUniqueConflict } from "@/lib/db/errors";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
  MESSAGE_ROLES,
  publishAnnouncement,
} from "@/server/services/messages";

export const runtime = "nodejs";

const payloadSchema = z.object({
  action: z.literal("publish-announcement"),
  title: z
    .string()
    .trim()
    .min(3, "Give the announcement a title people will recognise.")
    .max(ANNOUNCEMENT_TITLE_MAX, `Keep the title to ${ANNOUNCEMENT_TITLE_MAX} characters.`),
  body: z
    .string()
    .trim()
    .min(10, "Write the message itself — at least ten characters.")
    .max(ANNOUNCEMENT_BODY_MAX, `Keep the message to ${ANNOUNCEMENT_BODY_MAX} characters; a longer one costs several SMS segments.`),
  audience: z.enum(["GUARDIANS", "STAFF"]),
  classId: z.string().uuid().nullish(),
  channel: z.enum(["SMS", "WHATSAPP"]).optional(),
});

/** The body cap is a policy, not a guess: the largest announcement is title + body + JSON. */
const BODY_LIMIT = 8_192;

function publishMessage(result: {
  audience: "GUARDIANS" | "STAFF";
  channel: string;
  className: string | null;
  recorded: number;
  unreachable: number;
  delivery: { attempted: number; sent: number; failed: number };
}): string {
  // Pluralised on the noun, not on the end of the phrase: "11 guardians in Basic 3 A",
  // never "11 guardian in Basic 3 As".
  const who =
    result.audience === "STAFF"
      ? result.recorded === 1
        ? "member of staff"
        : "members of staff"
      : result.recorded === 1
        ? "guardian"
        : "guardians";
  const where = result.audience === "STAFF" || !result.className ? "" : ` in ${result.className}`;
  const parts = [`Announcement recorded for ${result.recorded} ${who}${where}.`];
  if (result.unreachable > 0) {
    const missing = result.channel === "EMAIL" ? "email address" : "phone number";
    parts.push(
      `${result.unreachable} contact${result.unreachable === 1 ? "" : "s"} ${
        result.unreachable === 1 ? "has" : "have"
      } no ${missing} on file and received nothing.`,
    );
  }
  if (result.delivery.attempted === 0) {
    parts.push("No provider is configured, so each message is recorded for a Super Admin to hand on.");
  } else {
    parts.push(`${result.delivery.sent} sent, ${result.delivery.failed} failed.`);
  }
  return parts.join(" ");
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => MESSAGE_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only school leadership can publish an announcement." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > BODY_LIMIT) {
    return NextResponse.json({ error: "That announcement is too long." }, { status: 413 });
  }
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send a valid announcement form." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > BODY_LIMIT) return NextResponse.json({ error: "That announcement is too long." }, { status: 413 });
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send a valid announcement form." }, { status: 400 });
  }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the announcement fields." }, { status: 400 });
  const payload = parsed.data;

  try {
    const result = await publishAnnouncement({
      schoolId: context.schoolId,
      actorUserId: context.userId,
      input: {
        title: payload.title,
        body: payload.body,
        audience: payload.audience,
        classId: payload.classId ?? null,
        channel: payload.channel,
      },
    });
    if (!result.ok) {
      const status = result.reason === "suspended" ? 403 : result.reason === "no-class" ? 404 : 409;
      return NextResponse.json({ error: result.message }, { status });
    }
    return NextResponse.json({
      message: publishMessage(result),
      announcementId: result.announcementId,
      recorded: result.recorded,
      unreachable: result.unreachable,
      delivery: result.delivery,
    });
  } catch (error) {
    // A unique violation here means one announcement was fanned out twice at the
    // same moment. The database is the only thing that can see that, and it is the
    // reason the reference key exists — so it is reported as a duplicate, not as a
    // failure, and the caller is told to look rather than to press again.
    if (isUniqueConflict(error)) {
      return NextResponse.json(
        { error: "That announcement was published twice at the same moment. Refresh the list: one copy was recorded, not two." },
        { status: 409 },
      );
    }
    // A driver's message quotes source lines and query text, so it is never repeated
    // to a browser; the code is enough to find it in the logs.
    console.error(
      "Announcement publish failed.",
      isDatabaseError(error) ? `database error ${databaseErrorCode(error) ?? "unknown"}` : error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "The announcement could not be published. Try again or contact support." }, { status: 500 });
  }
}
