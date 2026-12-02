import { compare, hash } from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { clearFailedAttempts, isRateLimited, recordFailedAttempt } from "@/lib/auth/rate-limit";
import { prisma } from "@/lib/db/prisma";

export const runtime = "nodejs";

const passwordSchema = z.string().min(12, "Choose a password with at least 12 characters.").max(72).refine(
  (value) => Buffer.byteLength(value, "utf8") <= 72,
  "Password must be no more than 72 UTF-8 bytes.",
);
const currentPasswordSchema = z.string().min(1).max(72).refine(
  (value) => Buffer.byteLength(value, "utf8") <= 72,
  "Password must be no more than 72 UTF-8 bytes.");
const requestSchema = z.object({ currentPassword: currentPasswordSchema, newPassword: passwordSchema });

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Sign in to change your password." }, { status: 401 });
  if (!session.user.mustChangePassword) return NextResponse.json({ error: "A first-login password change is not required for this account." }, { status: 403 });

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 8_192) return NextResponse.json({ error: "Password request is too large." }, { status: 413 });
  let bodyText: string;
  try { bodyText = await request.text(); } catch { return NextResponse.json({ error: "Send a valid password form." }, { status: 400 }); }
  if (Buffer.byteLength(bodyText, "utf8") > 8_192) return NextResponse.json({ error: "Password request is too large." }, { status: 413 });

  let rawBody: unknown;
  try { rawBody = JSON.parse(bodyText); } catch { return NextResponse.json({ error: "Send a valid password form." }, { status: 400 }); }
  const parsed = requestSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the password fields." }, { status: 400 });

  const rateKey = `password-change:${session.user.id}`;
  try {
    if (await isRateLimited(rateKey)) return NextResponse.json({ error: "Too many password attempts. Try again later." }, { status: 429 });
    const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { passwordHash: true, status: true } });
    if (!user || user.status !== "ACTIVE" || !user.passwordHash) return NextResponse.json({ error: "This account cannot change its password. Contact your school administrator." }, { status: 403 });

    if (!(await compare(parsed.data.currentPassword, user.passwordHash))) {
      await recordFailedAttempt(rateKey);
      return NextResponse.json({ error: "The current password is incorrect." }, { status: 400 });
    }
    if (await compare(parsed.data.newPassword, user.passwordHash)) {
      return NextResponse.json({ error: "Choose a new password that is different from the initial password." }, { status: 400 });
    }

    const passwordHash = await hash(parsed.data.newPassword, 12);
    const updated = await prisma.$transaction((tx) => tx.$executeRaw`
      UPDATE "User"
      SET "passwordHash" = ${passwordHash}, "mustChangePassword" = false, "updatedAt" = ${new Date()}
      WHERE "id" = ${session.user.id}::uuid
        AND "passwordHash" = ${user.passwordHash}
        AND "mustChangePassword" = true
    `);
    if (updated !== 1) return NextResponse.json({ error: "Your password state changed. Sign in again and retry if needed." }, { status: 409 });

    try { await clearFailedAttempts(rateKey); }
    catch (error) { console.error("Could not clear password-change throttle after success.", error instanceof Error ? error.message : "Unknown error"); }
    return NextResponse.json({ message: "Password changed. Sign in again with your new password." });
  } catch (error) {
    console.error("First-login password update failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Your password could not be changed. Try again or contact your school administrator." }, { status: 500 });
  }
}
