import { NextResponse } from "next/server";
import { z } from "zod";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { clearFailedAttempts, isRateLimited, recordFailedAttempt } from "@/lib/auth/rate-limit";
import { hashResetToken, sanitizeResetToken } from "@/lib/auth/reset-token";
import { confirmPasswordReset } from "@/server/services/password-reset";

export const runtime = "nodejs";

/**
 * Exchanges a recovery link for a new password.
 *
 * The password policy is the one registration uses — at least 12 characters and no
 * more than 72 UTF-8 bytes, which is bcrypt's own limit. Every way this can fail
 * that is *about the token* answers with the same message, so the endpoint is not
 * an oracle for which tokens exist; failures about the password say what is wrong
 * with the password, because that reveals nothing about the token.
 *
 * Throttling is keyed on the token's digest: guessing tokens is already hopeless
 * at 256 bits, but a leaked or mistyped one should not be usable as a hammer.
 *
 * A successful reset does not sign anybody in. It clears the sign-in throttle for
 * that address and sends the person to the login screen, so a session is only ever
 * created by the normal credential check.
 */

const passwordSchema = z
  .string()
  .min(12, "Choose a password with at least 12 characters.")
  .max(72)
  .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password must be no more than 72 UTF-8 bytes.");

const requestSchema = z.object({
  token: z.string().trim().min(20).max(200),
  password: passwordSchema,
});

const MAX_BODY_BYTES = 8_192;

const INVALID_RESPONSE = { error: "This password reset link is not valid, has already been used, or has expired. Request a new one." };

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Password reset request is too large." }, { status: 413 });
  }
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send a valid password reset form." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Password reset request is too large." }, { status: 413 });
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send a valid password reset form." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the password fields." }, { status: 400 });

  const token = sanitizeResetToken(parsed.data.token);
  if (!token) return NextResponse.json(INVALID_RESPONSE, { status: 400 });

  const rateKey = `password-reset-confirm:${hashResetToken(token)}`;
  try {
    if (await isRateLimited(rateKey)) {
      return NextResponse.json({ error: "Too many attempts with this link. Request a new one." }, { status: 429 });
    }

    const result = await confirmPasswordReset({ token, password: parsed.data.password });

    if (result.ok) {
      try {
        await clearFailedAttempts(rateKey);
      } catch (error) {
        console.error("Could not clear the reset throttle after a successful reset.", error instanceof Error ? error.message : "Unknown error");
      }
      return NextResponse.json({
        message: "Password updated. Sign in with your new password.",
        redirectTo: "/login?password-updated=1",
      });
    }

    if (result.reason === "unchanged") {
      return NextResponse.json({ error: "Choose a password you have not used on this account." }, { status: 400 });
    }
    if (result.reason === "conflict") {
      return NextResponse.json(
        { error: "This account's password changed while the link was open. Sign in with the new password, or request another link." },
        { status: 409 },
      );
    }

    await recordFailedAttempt(rateKey);
    return NextResponse.json(INVALID_RESPONSE, { status: 400 });
  } catch (error) {
    console.error("Password reset confirmation failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Your password could not be reset. Try again or contact your school administrator." }, { status: 500 });
  }
}
