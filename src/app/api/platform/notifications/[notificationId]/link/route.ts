import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { getRecordedMessage } from "@/server/services/notification-outbox";

export const runtime = "nodejs";

/**
 * Hands one recorded message — link and body — to a Super Admin.
 *
 * `POST`, not `GET`, even though it reads: a reveal writes an audit entry, and a
 * `GET` can be fired by a prefetcher, a link scanner, or a browser warming its
 * cache, which would both pollute the log and leak a credential into whatever made
 * the request. Nothing here is cached, and the response carries `no-store`.
 *
 * The link in a password reset message is a working credential, so this endpoint is
 * the only place in the application that returns one, it is Super Admin only, and
 * every call is recorded against the caller in the platform log.
 */

type RouteContext = { params: Promise<{ notificationId: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });

  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) {
    return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  }

  const { notificationId } = await context.params;
  if (!UUID.test(notificationId)) {
    return NextResponse.json({ error: "That message does not exist." }, { status: 404 });
  }

  try {
    const found = await getRecordedMessage({ userId: session.user.id, notificationId });
    if (!found.exists) return NextResponse.json({ error: "That message does not exist." }, { status: 404 });
    if (!found.hasLink) return NextResponse.json({ error: "This message has no link to hand over." }, { status: 404 });

    console.info(`recorded message revealed: id=${found.message.id} kind=${found.message.kind} state=${found.message.linkState}`);
    return NextResponse.json(
      { message: found.message },
      { headers: { "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff" } },
    );
  } catch (error) {
    console.error("Revealing a recorded message failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not read this message." }, { status: 500 });
  }
}
