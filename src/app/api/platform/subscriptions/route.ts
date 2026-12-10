import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { isMissingRecord, isUniqueConflict } from "@/lib/db/errors";
import { withPlatformContext } from "@/lib/tenancy/context";
import {
  MAX_SUBSCRIPTION_ROWS,
  PAYMENT_AMOUNT_MAX,
  PLAN_AMOUNT_MAX,
  PLAN_CODE_MAX,
  PLAN_DESCRIPTION_MAX,
  PLAN_NAME_MAX,
  SUBSCRIPTION_NOTES_MAX,
  SUBSCRIPTION_PAYMENT_METHODS,
  SUBSCRIPTION_STATUSES,
  SubscriptionActionError,
  createPlan,
  getSubscriptionWorkspace,
  putSchoolOnPlan,
  recordSubscriptionPayment,
  setPlanAvailability,
  updatePlan,
} from "@/server/services/subscriptions";

export const runtime = "nodejs";

/** Largest request this route accepts: one plan, one subscription or one payment. No file. */
const BODY_LIMIT = 16_384;

/**
 * Every refusal this route can give is a sentence about the field that was wrong.
 *
 * zod's own messages describe a schema ("Too small: expected string to have >=2
 * characters"), which is a sentence about this file rather than about the form somebody
 * filled in, so each field carries its own. They are carried twice on the required strings,
 * because zod reports a missing value as a different kind of problem ("Invalid input:
 * expected string, received undefined") and a form that left the name blank deserves the
 * same answer as one that typed a single letter into it.
 *
 * The shape check here is also the coarse one: the service behind it re-reads every value
 * and refuses them for the reasons that matter, so a message here only has to name the
 * field in words an operator recognises.
 */
const planIdMessage = "Choose the plan from the catalogue.";
const schoolIdMessage = "Choose the school from the list.";
const dateMessage = "Choose a date, as YYYY-MM-DD.";
const codeTooShort = "A plan code is at least 2 characters.";
const nameTooShort = "A plan name is at least 2 characters.";

const planId = z.string({ error: planIdMessage }).uuid(planIdMessage);
const schoolId = z.string({ error: schoolIdMessage }).uuid(schoolIdMessage);
const dateField = z.string({ error: dateMessage }).trim().max(10, dateMessage);
const amountField = (what: string) => z.union([z.string(), z.number()], `Enter ${what} in cedis.`);
const wholeField = (what: string) => z.union([z.string(), z.number()], `Enter ${what}.`);
const statusField = z.enum(SUBSCRIPTION_STATUSES, "Choose one of: Trial, Active, Past due, Cancelled.");
const methodField = z.enum(
  SUBSCRIPTION_PAYMENT_METHODS,
  `Choose how it reached the platform: ${["Bank transfer", "Mobile money", "Cash", "Cheque", "Other"].join(", ")}.`,
);

const createPlanSchema = z.object({
  action: z.literal("create-plan"),
  code: z.string({ error: codeTooShort }).trim().min(2, codeTooShort).max(PLAN_CODE_MAX, `A plan code is ${PLAN_CODE_MAX} characters or fewer.`),
  name: z.string({ error: nameTooShort }).trim().min(2, nameTooShort).max(PLAN_NAME_MAX, `A plan name is ${PLAN_NAME_MAX} characters or fewer.`),
  description: z.string().trim().max(PLAN_DESCRIPTION_MAX, `A plan description is ${PLAN_DESCRIPTION_MAX} characters or fewer.`).optional(),
  monthlyAmount: amountField("the monthly amount").optional(),
  pupilLimit: wholeField("how many pupils the plan allows"),
  staffSeatLimit: wholeField("how many staff seats the plan allows"),
  trialDays: wholeField("the trial length in days").optional(),
  sortOrder: wholeField("where the plan sits in the catalogue").optional(),
});

const updatePlanSchema = createPlanSchema.extend({
  action: z.literal("update-plan"),
  planId,
  isActive: z.union([z.boolean(), z.string()], "Say whether the plan is active or deactivated.").optional(),
});

const availabilitySchema = z.object({
  action: z.literal("set-plan-availability"),
  planId,
  isActive: z.boolean("Say whether the plan is active or deactivated."),
});

const schoolPlanSchema = z.object({
  action: z.literal("put-school-on-plan"),
  schoolId,
  planId,
  status: statusField.optional(),
  startedAt: dateField.optional(),
  currentPeriodEndsAt: dateField.optional(),
  // `""` and `null` both mean "no grace", which is what a cleared form field sends.
  graceEndsAt: z.union([dateField, z.null()]).optional(),
  notes: z.union([z.string().trim().max(SUBSCRIPTION_NOTES_MAX, `Notes are ${SUBSCRIPTION_NOTES_MAX} characters or fewer.`), z.null()]).optional(),
});

const paymentSchema = z.object({
  action: z.literal("record-payment"),
  schoolId,
  amount: amountField("the amount"),
  method: methodField,
  reference: z.string().trim().max(80, "A reference is 80 characters or fewer.").optional(),
  coversFrom: dateField,
  coversTo: dateField,
  note: z.string().trim().max(SUBSCRIPTION_NOTES_MAX, `A note is ${SUBSCRIPTION_NOTES_MAX} characters or fewer.`).optional(),
});

/**
 * Read `action` off the raw body first, then parse with that action's own schema.
 *
 * A zod union reports the branch that matched least badly, so a payment form missing a date
 * is told that its `action` is not one of five strings — an answer about the wrong field.
 * One schema per action, chosen by a string, gives the caller the refusal that belongs to
 * the field they actually got wrong.
 */
const ACTIONS = ["create-plan", "update-plan", "set-plan-availability", "put-school-on-plan", "record-payment"] as const;
type SubscriptionAction = (typeof ACTIONS)[number];

function isAction(value: unknown): value is SubscriptionAction {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value);
}

/** A refusal from the per-action schema, in words rather than a zod issue path. */
class BadFormError extends Error {}

function parseOrFail<T extends z.ZodTypeAny>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.filter((part) => part !== "action").join(".") || "form";
    throw new BadFormError(`Check the ${field}: ${issue?.message ?? "something is missing or too long."}`);
  }
  return parsed.data;
}

/**
 * The platform administrator this request came from, or nothing.
 *
 * `mustChangePassword` is refused here as well as in the page: an operator who has not
 * chosen their own password is not yet somebody whose decisions about money are theirs.
 */
async function platformSession() {
  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) return null;
  return session.user.id;
}

export async function GET() {
  const actorUserId = await platformSession();
  if (!actorUserId) return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  try {
    const workspace = await withPlatformContext(actorUserId, (tx) => getSubscriptionWorkspace(tx));
    return NextResponse.json(workspace);
  } catch (error) {
    console.error("Subscription workspace read failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not read the subscription ledger." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const actorUserId = await platformSession();
  if (!actorUserId) return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > BODY_LIMIT) {
    return NextResponse.json(
      { error: `That request is too large. This route takes one plan, one subscription or one payment, and nothing over ${BODY_LIMIT} bytes.` },
      { status: 413 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Send a valid form." }, { status: 400 });
  }
  const action = typeof body === "object" && body !== null && "action" in body ? (body as { action: unknown }).action : null;
  if (!isAction(action)) {
    return NextResponse.json({ error: "Choose a catalogue change, a school's plan, or a payment to record." }, { status: 400 });
  }

  try {
    const result = await withPlatformContext(actorUserId, async (tx) => {
      switch (action) {
        case "create-plan": {
          const payload = parseOrFail(createPlanSchema, body);
          return { status: 201 as const, body: await createPlan(tx, { actorUserId, fields: payload as unknown as Record<string, unknown> }) };
        }
        case "update-plan": {
          const payload = parseOrFail(updatePlanSchema, body);
          return {
            status: 200 as const,
            body: await updatePlan(tx, { actorUserId, planId: payload.planId, fields: payload as unknown as Record<string, unknown> }),
          };
        }
        case "set-plan-availability": {
          const payload = parseOrFail(availabilitySchema, body);
          return { status: 200 as const, body: await setPlanAvailability(tx, { actorUserId, planId: payload.planId, isActive: payload.isActive }) };
        }
        case "put-school-on-plan": {
          const payload = parseOrFail(schoolPlanSchema, body);
          return {
            status: 200 as const,
            body: await putSchoolOnPlan(tx, {
              actorUserId,
              schoolId: payload.schoolId,
              planId: payload.planId,
              status: payload.status,
              startedAt: payload.startedAt,
              currentPeriodEndsAt: payload.currentPeriodEndsAt,
              graceEndsAt: payload.graceEndsAt,
              notes: payload.notes,
            }),
          };
        }
        case "record-payment": {
          const payload = parseOrFail(paymentSchema, body);
          return {
            status: 201 as const,
            body: await recordSubscriptionPayment(tx, {
              actorUserId,
              schoolId: payload.schoolId,
              amount: payload.amount,
              method: payload.method,
              reference: payload.reference,
              coversFrom: payload.coversFrom,
              coversTo: payload.coversTo,
              note: payload.note,
            }),
          };
        }
      }
    });
    // Re-read after the change, in a transaction of its own: the screen refreshes from one
    // answer rather than from the action's reply plus a second request that could disagree
    // with it. A write reply and a read reply are therefore different shapes, and the tests
    // say which one they mean.
    const workspace = await withPlatformContext(actorUserId, (tx) => getSubscriptionWorkspace(tx));
    return NextResponse.json(
      { ...result.body, workspace, limits: { maxRows: MAX_SUBSCRIPTION_ROWS, maxAmount: PAYMENT_AMOUNT_MAX, maxMonthly: PLAN_AMOUNT_MAX } },
      { status: result.status },
    );
  } catch (error) {
    if (error instanceof SubscriptionActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (isUniqueConflict(error)) {
      return NextResponse.json({ error: "That code, or that payment number, is already in the ledger. Reload and try again." }, { status: 409 });
    }
    if (isMissingRecord(error)) return NextResponse.json({ error: "That plan or school is not on this platform." }, { status: 404 });
    if (error instanceof BadFormError) return NextResponse.json({ error: error.message }, { status: 400 });
    // Nothing else is repeated to the caller. A Prisma error quotes the source lines around
    // the failing call, so it leaks file paths, and a database failure is a 500 with a
    // sentence of its own rather than whatever the driver said.
    console.error("Subscription change failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "Could not save that change. Try again." }, { status: 500 });
  }
}
