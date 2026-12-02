import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { withPlatformContext } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const statusSchema = z.object({ status: z.enum(["ACTIVE", "SUSPENDED"]) });

type RouteContext = { params: Promise<{ schoolId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) {
    return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  }

  const { schoolId } = await context.params;
  const parsed = statusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a valid school status." }, { status: 400 });

  try {
    const school = await withPlatformContext(session.user.id, async (tx) => {
      const updated = await tx.school.update({
        where: { id: schoolId },
        data: { status: parsed.data.status },
        select: { id: true, name: true, status: true },
      });
      await tx.platformAuditLog.create({
        data: {
          actorUserId: session.user.id,
          action: parsed.data.status === "ACTIVE" ? "SCHOOL_ACTIVATED" : "SCHOOL_SUSPENDED",
          entityType: "School",
          entityId: schoolId,
          details: { status: parsed.data.status },
        },
      });
      return updated;
    });
    return NextResponse.json({ school });
  } catch (error) {
    console.error("School status update failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not update this school." }, { status: 500 });
  }
}
