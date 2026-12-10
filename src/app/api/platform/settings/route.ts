import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { withPlatformContext } from "@/lib/tenancy/context";
import {
  PLATFORM_SETTING_KEYS,
  PLATFORM_SETTING_LABELS,
  SETTING_VALUE_MAX,
  SubscriptionActionError,
  getPlatformSettings,
  updatePlatformSettings,
  type PlatformSettingKey,
} from "@/server/services/subscriptions";

export const runtime = "nodejs";

/** Four short values and nothing else; a request larger than this is not a settings form. */
const BODY_LIMIT = 8_192;

/**
 * Every key optional, and a key nobody sent is a key nobody meant to change.
 *
 * Not one schema with four required fields: the screen posts the whole form, but an operator
 * clearing the notice must not be told the support telephone number is required, and a
 * partial save must not wipe a value the caller did not mention. Each message is a sentence
 * about the field rather than about the schema, for the reason the subscriptions route
 * states at length.
 */
const settingsSchema = z.object({
  REGISTRATION_OPEN: z.union([z.boolean(), z.string().trim().max(10)], "Registration is either open or closed.").optional(),
  REGISTRATION_NOTICE: z
    .string({ error: `A notice is ${SETTING_VALUE_MAX} characters or fewer.` })
    .trim()
    .max(SETTING_VALUE_MAX, `A notice is ${SETTING_VALUE_MAX} characters or fewer.`)
    .optional(),
  SUPPORT_EMAIL: z
    .string({ error: "An email address is 254 characters or fewer." })
    .trim()
    .max(254, "An email address is 254 characters or fewer.")
    .optional(),
  SUPPORT_PHONE: z
    .string({ error: "A phone number is 24 characters or fewer." })
    .trim()
    .max(24, "A phone number is 24 characters or fewer.")
    .optional(),
});

/**
 * The field a refusal names, in the words the screen uses for it.
 *
 * A key is not a name anybody reads, so "Check the REGISTRATION_NOTICE" is a sentence about a
 * column while "Check the notice on the registration screen" is a sentence about the form in
 * front of the operator. Anything that is not one of the four keys — a body that was not an
 * object at all — is the form as a whole.
 */
function fieldOf(key: unknown): string {
  if (typeof key !== "string" || !(PLATFORM_SETTING_KEYS as readonly string[]).includes(key)) return "the form";
  const label = PLATFORM_SETTING_LABELS[key as PlatformSettingKey];
  return `the ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

async function platformSession() {
  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) return null;
  return session.user.id;
}

export async function GET() {
  const actorUserId = await platformSession();
  if (!actorUserId) return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  try {
    const settings = await withPlatformContext(actorUserId, (tx) => getPlatformSettings(tx));
    return NextResponse.json({ ...settings, keys: PLATFORM_SETTING_KEYS });
  } catch (error) {
    console.error("Platform settings read failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not read the platform settings." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const actorUserId = await platformSession();
  if (!actorUserId) return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > BODY_LIMIT) {
    return NextResponse.json({ error: `That request is too large. Four settings fit in ${BODY_LIMIT} bytes.` }, { status: 413 });
  }

  const parsed = settingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: `Check ${fieldOf(issue?.path[0])}: ${issue?.message ?? "something is missing or too long."}` },
      { status: 400 },
    );
  }

  try {
    const result = await withPlatformContext(actorUserId, async (tx) => {
      const saved = await updatePlatformSettings(tx, {
        actorUserId,
        // A boolean arrives as `true` from a select and as a word from a hand-posted form;
        // `settingValueOf` accepts both and stores one of two words.
        values: Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)),
      });
      const settings = await getPlatformSettings(tx);
      return { ...saved, settings };
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof SubscriptionActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Platform settings save failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not save the platform settings. Try again." }, { status: 500 });
  }
}
