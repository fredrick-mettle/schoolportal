import { NextResponse } from "next/server";
import { z } from "zod";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { MAX_SOURCE_ATTEMPTS, isRateLimited, recordFailedAttempt } from "@/lib/auth/rate-limit";
import { requestPasswordReset } from "@/server/services/password-reset";

export const runtime = "nodejs";

/**
 * Asks for a password reset link.
 *
 * Public, throttled, and deliberately uninformative: the response is byte-for-byte
 * the same whether or not the address belongs to an account, because an endpoint
 * that answers differently is an account lookup service. The link is recorded in
 * the notification outbox and never returned here — a caller who can reach this
 * route cannot collect links for other people's addresses.
 *
 * Throttling is per address and per source, so neither a guessed list of addresses
 * nor one person hammering the form can run far.
 */

const requestSchema = z.object({
  email: z.string().trim().email("Enter the email address you sign in with.").max(254).transform((value) => value.toLowerCase()),
});

const MAX_BODY_BYTES = 4_096;

/** The same answer in every branch, including the ones that issued nothing. */
const GENERIC_RESPONSE = {
  message:
    "If that address has a SchoolDesk account, a password reset link has been issued for it. Where this deployment has no messaging provider connected, the link is held for your school administrator or the SchoolDesk operator to pass on.",
};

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
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Enter the email address you sign in with." }, { status: 400 });

  const { email } = parsed.data;
  const source = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const emailKey = `password-reset:${email}`;
  const sourceKey = `password-reset-source:${source}`;

  try {
    if ((await isRateLimited(emailKey)) || (await isRateLimited(sourceKey, MAX_SOURCE_ATTEMPTS))) {
      return NextResponse.json({ error: "Too many password reset requests. Try again in a little while." }, { status: 429 });
    }

    const result = await requestPasswordReset(email);

    // Every request costs the address it named, issued or not, so the outbox
    // cannot be filled by one person asking repeatedly.
    await recordFailedAttempt(emailKey);
    if (!result.issued) {
      // Probing an address that has no account also costs the source, so a list
      // of guessed addresses is throttled by IP as well as by address — with a
      // wider ceiling, because a school office shares one address.
      await recordFailedAttempt(sourceKey, MAX_SOURCE_ATTEMPTS);
      return NextResponse.json(GENERIC_RESPONSE);
    }

    console.info(`password reset requested: delivery=${result.delivery?.status} provider=${result.delivery?.provider}`);
    return NextResponse.json(GENERIC_RESPONSE);
  } catch (error) {
    console.error("Password reset request failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "A password reset link could not be issued. Try again or contact your school administrator." }, { status: 500 });
  }
}
