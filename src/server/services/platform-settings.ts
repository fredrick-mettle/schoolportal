import { prisma } from "@/lib/db/prisma";
import { planForNewSchool, registrationOpenOf, supportLineOf, type PublicPlatformSettings } from "@/server/services/subscriptions";

/**
 * The two reads of the platform's settings that happen with no transaction to hand.
 *
 * They live apart from `subscriptions.ts` rather than inside it because of who imports what:
 * both platform screens are client components that take their labels, enums and limits from
 * that service, so everything in it has to be safe to bundle for a browser. These two read
 * through the global Prisma client, which pulls in `pg`, which has no browser build — one
 * import of them there and the client bundle stops compiling, which `tsc`, `eslint` and the
 * test suite all pass and only `next build` catches.
 *
 * Both are read by callers who have nothing else: the registration screen is read by people
 * with no account at all, and a refusal has to be able to name somebody to reach.
 */

/**
 * The settings a signed-out caller may read.
 *
 * No tenant and no platform context, because the caller has neither. Row-level security
 * admits the whole of `PlatformSetting` to anybody (`setting_public_read`), which is safe
 * only while every key in that table is a public one — and the migration's publicity CHECK
 * is what keeps it that way.
 */
export async function publicPlatformSettings(): Promise<PublicPlatformSettings> {
  const rows = await prisma.platformSetting.findMany({ select: { key: true, value: true } });
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const contacts = {
    supportEmail: values.get("SUPPORT_EMAIL") ?? "",
    supportPhone: values.get("SUPPORT_PHONE") ?? "",
  };
  return {
    registrationOpen: registrationOpenOf(values.get("REGISTRATION_OPEN")),
    notice: values.get("REGISTRATION_NOTICE") ?? "",
    ...contacts,
    supportLine: supportLineOf(contacts),
  };
}

/**
 * Whether a new school may register, and the sentence to refuse it with.
 *
 * Read outside any tenant: the caller has no school yet, which is the whole point. The
 * message is assembled here rather than in the route so that the screen and the API refuse
 * in the same words — a school turned away by a form and a school turned away by an
 * endpoint are the same school, and two different explanations would be two different
 * answers to the same question.
 */
export async function registrationGate(): Promise<{ open: boolean; message: string | null; settings: PublicPlatformSettings }> {
  const settings = await publicPlatformSettings();
  if (settings.registrationOpen) return { open: true, message: null, settings };
  const reach = settings.supportLine ? ` To be added by hand, ${settings.supportLine}.` : "";
  return {
    open: false,
    message: `SchoolDesk is not registering new schools at the moment.${settings.notice ? ` ${settings.notice}` : ""}${reach}`,
    settings,
  };
}

/**
 * The plan a school that registers itself would start on.
 *
 * Shown on the registration form before anybody fills it in, so the answer to "what am I
 * signing up for?" is on the screen rather than in a reply they have to earn by submitting.
 * Read through a transaction of its own, because this happens with no caller context: the
 * person reading it has no school and no account, and `plan_registration_read` admits the
 * catalogue to a registration precisely so that this read works.
 */
export async function planForNewSchools(): Promise<{ name: string; trialDays: number; pupilLimit: number } | null> {
  return prisma.$transaction(async (tx) => {
    const plan = await planForNewSchool(tx);
    return plan ? { name: plan.name, trialDays: plan.trialDays, pupilLimit: plan.pupilLimit } : null;
  });
}
