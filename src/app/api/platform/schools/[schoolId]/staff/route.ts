import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { withPlatformContext } from "@/lib/tenancy/context";
import type { SchoolRole } from "@/lib/roles";
import { changeStaffRoles, getPlatformStaffView, StaffActionError, STAFF_BODY_LIMIT } from "@/server/services/staff";

export const runtime = "nodejs";

const id = z.string().uuid("Choose a member of that school's staff.");

/**
 * The roles are taken as words and checked against the ones a school employs inside the
 * service, rather than as a `z.enum` here: the sentence an operator gets should name the
 * roles, and a schema that duplicated the list is a second place for the two to drift apart.
 */
const rolesSchema = z.object({
  membershipId: id,
  roles: z.array(z.string().trim(), { message: "Choose the roles this person should hold." }),
});

type RouteContext = { params: Promise<{ schoolId: string }> };

/**
 * A school's staff, as the platform may see and change them.
 *
 * **Why the platform has this at all.** Every refusal a school gets about its staff ends by
 * naming the platform team: the last leadership account that can sign in cannot be demoted,
 * because a workspace nobody can administer cannot be recovered from inside itself. That
 * sentence is only honest if the platform can do the thing it points at, and until now it
 * could not — promoting a teacher to headteacher, or bringing a school's only administrator
 * down, meant editing the database.
 *
 * **What it may do, and what it may not.** It may change roles, including the change the
 * school is refused, because the platform always has a way back in that a school does not: it
 * can promote somebody else, or suspend the school. When it leaves a school with no
 * leadership account that can sign in, the reply says so out loud rather than letting the
 * school discover it. It may not remove a membership: taking a person out of a school is the
 * school's decision about its own staff, and the platform's answer to a school that cannot
 * administer itself is to suspend the workspace, not to quietly delete rows from it.
 *
 * Both directions are audited — the change lands in the school's own log, marked as the
 * platform's, so a school that finds its headteacher demoted can read who did it, and in the
 * platform's, so an operator's decisions about another school's staff are attributable.
 */
async function platformSession() {
  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) return null;
  return session.user.id;
}

export async function GET(_request: Request, context: RouteContext) {
  const actorUserId = await platformSession();
  if (!actorUserId) return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  const { schoolId } = await context.params;

  try {
    const view = await withPlatformContext(actorUserId, (tx) => getPlatformStaffView(tx, schoolId));
    if (!view) return NextResponse.json({ error: "That school is not on this platform." }, { status: 404 });
    return NextResponse.json(view);
  } catch (error) {
    console.error("Platform staff read failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not read that school's staff." }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const actorUserId = await platformSession();
  if (!actorUserId) return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  const { schoolId } = await context.params;

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > STAFF_BODY_LIMIT) {
    return NextResponse.json({ error: "That request is too large." }, { status: 413 });
  }
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send a valid staff form." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > STAFF_BODY_LIMIT) {
    return NextResponse.json({ error: "That request is too large." }, { status: 413 });
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send a valid staff form." }, { status: 400 });
  }
  const parsed = rolesSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the submitted fields." }, { status: 400 });

  try {
    const changed = await withPlatformContext(actorUserId, (tx) =>
      changeStaffRoles(tx, {
        schoolId,
        actorUserId,
        membershipId: parsed.data.membershipId,
        wantedRoles: parsed.data.roles as SchoolRole[],
        actingAs: "platform",
      }),
    );
    return NextResponse.json({ message: changed.message, roles: changed.roles });
  } catch (error) {
    if (error instanceof StaffActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Platform staff role change failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not change those roles." }, { status: 500 });
  }
}
