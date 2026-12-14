import type { Prisma } from "@prisma/client";
import { accraDateKey, dateOnlyUtc, formatGhanaDate, formatGhs } from "@/lib/format";
import { normalizeGhanaPhone } from "@/lib/phone";
import type { TransactionClient } from "@/lib/tenancy/context";

/**
 * What each school is entitled to, what has been recorded as paid for it, and the four
 * settings the platform can change while the product runs.
 *
 * Two stances run through every line here, and both follow from what this deployment is.
 *
 * **Nothing is charged here.** There is no payment provider on any SchoolDesk deployment,
 * so a payment is a record somebody wrote down after money moved elsewhere — a bank
 * transfer, a mobile-money payment, a cheque on a desk. Every message therefore says
 * *recorded* and never *paid*, *charged* or *collected by us*, and a refund has no
 * representation at all: it is a different thing, and pretending a negative amount is one
 * would be the ledger lying about itself.
 *
 * **Nothing expires by itself.** There is no scheduler in this product, so no row is
 * changed at midnight when a period runs out. Whether a subscription has lapsed is
 * *computed*, from the dates stored and the date the reader asked about, in `periodOf`.
 * That is why there is no stored `EXPIRED` status: storing one would claim something ran.
 *
 * ## The module boundary this file has to respect
 *
 * Both platform screens are client components that take their labels, enums and limits
 * from here, so everything in this file is bundled for a browser. Nothing in it may import
 * the Prisma client, a server-only module, or anything that reaches for `pg`: the two
 * reads that need the global client live in `platform-settings.ts` instead, and the
 * functions here take a transaction as their first argument rather than finding one.
 */

// ── The vocabulary ──────────────────────────────────────────────────────────────────────

export const SUBSCRIPTION_STATUSES = ["TRIAL", "ACTIVE", "PAST_DUE", "CANCELLED"] as const;
export type SubscriptionStatusValue = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * What a status is called on a screen. "Past due" rather than "overdue" or "delinquent":
 * the platform is waiting for money, the school is not a debtor in a collection agency, and
 * the word an operator says out loud to a headteacher is the one that belongs on the row.
 */
export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatusValue, string> = {
  TRIAL: "Trial",
  ACTIVE: "Active",
  PAST_DUE: "Past due",
  CANCELLED: "Cancelled",
};

export const SUBSCRIPTION_PAYMENT_METHODS = ["BANK_TRANSFER", "MOBILE_MONEY", "CASH", "CHEQUE", "OTHER"] as const;
export type SubscriptionPaymentMethodValue = (typeof SUBSCRIPTION_PAYMENT_METHODS)[number];

/** How money reached the platform, in the words the person who received it would use. */
export const SUBSCRIPTION_PAYMENT_METHOD_LABELS: Record<SubscriptionPaymentMethodValue, string> = {
  BANK_TRANSFER: "Bank transfer",
  MOBILE_MONEY: "Mobile money",
  CASH: "Cash",
  CHEQUE: "Cheque",
  OTHER: "Other",
};

export const PLATFORM_SETTING_KEYS = ["REGISTRATION_OPEN", "REGISTRATION_NOTICE", "SUPPORT_EMAIL", "SUPPORT_PHONE"] as const;
export type PlatformSettingKey = (typeof PLATFORM_SETTING_KEYS)[number];

/**
 * What each setting does, written for the person about to change it rather than for a
 * schema. Each one says what happens *elsewhere* as a result, because that is the part an
 * operator cannot see from this screen: closing registration changes a page somebody else
 * is looking at and an endpoint somebody else is calling.
 */
export const PLATFORM_SETTING_HELP: Record<PlatformSettingKey, string> = {
  REGISTRATION_OPEN: "While registration is closed the public form is replaced by a panel, and the API refuses a new school.",
  REGISTRATION_NOTICE: "Shown above the registration form while it is open, and inside the panel when it is not.",
  SUPPORT_EMAIL: "Where a school that is turned away is told to write. Leave it empty and no address is offered.",
  SUPPORT_PHONE: "Where a school that is turned away is told to call. Stored as a Ghana number.",
};

// ── The limits, in one place ────────────────────────────────────────────────────────────
// Each of these is also a CHECK in the migration that created the table. They are repeated
// on purpose: the service refuses in words an operator can act on, and the database refuses
// anything that got past the service, including a row written by hand.

export const PLAN_CODE_MAX = 24;
export const PLAN_NAME_MAX = 80;
export const PLAN_DESCRIPTION_MAX = 300;
/** A month of a plan, in cedis. Zero is allowed and means free. */
export const PLAN_AMOUNT_MAX = 100_000;
export const PLAN_PUPIL_LIMIT_MAX = 100_000;
export const PLAN_SEAT_LIMIT_MAX = 10_000;
export const PLAN_TRIAL_DAYS_MAX = 365;
/** One recorded payment. A school paying a decade up front is a conversation, not a row. */
export const PAYMENT_AMOUNT_MAX = 10_000_000;
export const PAYMENT_REFERENCE_MAX = 80;
export const SUBSCRIPTION_NOTES_MAX = 300;
export const SETTING_VALUE_MAX = 300;
/** Ceiling on one read of the ledger, so a platform with a thousand schools stays one request. */
export const MAX_SUBSCRIPTION_ROWS = 500;
/** Payment numbers read `SUB-2026-0001`: a year and a sequence, quoted out loud. */
export const PAYMENT_NUMBER_PREFIX = "SUB";

const PLAN_CODE_SHAPE = /^[A-Z0-9][A-Z0-9_-]{1,23}$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Words that close registration. Anything else, including nonsense, leaves it open. */
const FALSEY = new Set(["false", "no", "off", "0"]);

/**
 * A refusal with the status it deserves.
 *
 * The routes behind this service answer with `error.message` and `error.status` and nothing
 * else, so every sentence written here is a sentence an operator reads. A message that
 * describes a schema, a column or a driver is a message that has to be re-typed by whoever
 * is on the other end of it.
 */
export class SubscriptionActionError extends Error {
  readonly status: number;
  /** The field the sentence is about, so a caller can point a browser at it. */
  readonly field: string | null;

  constructor(message: string, status = 400, field: string | null = null) {
    super(message);
    this.name = "SubscriptionActionError";
    this.status = status;
    this.field = field;
  }
}

/**
 * The plan says this school is full.
 *
 * Its own class because the caller is a school route, not the platform's: a headteacher who
 * cannot add a pupil needs the plan named and the way out stated, and the route needs to
 * answer `409` rather than the `400` a bad form would get.
 */
export class PlanLimitError extends SubscriptionActionError {
  constructor(message: string) {
    super(message, 409, "pupilLimit");
    this.name = "PlanLimitError";
  }
}

// ── Small pure rules ────────────────────────────────────────────────────────────────────
// Everything below this line until the workspace read takes values in and hands words or
// numbers back, touches no database, and is pinned by `tests/unit/subscriptions.test.ts`.

function sentenceCase(value: string) {
  return value.length === 0 ? value : `${value[0].toUpperCase()}${value.slice(1)}`;
}

/** "15 Mar 2027" — the shape a person writes a date in, with no leading zero on the day. */
const shortDate = (key: string) => formatGhanaDate(dateOnlyUtc(key), { day: "2-digit", month: "short", year: "numeric" });

export function isDateKey(value: string) {
  if (!DATE_KEY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * A date as the form sends it, refused in words when it is not one.
 *
 * `2027-02-30` passes a shape check and is not a day anybody can be entitled to, so the
 * calendar has to agree with the pattern before the value is stored.
 */
export function dateKeyOf(value: unknown, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!DATE_KEY.test(text)) throw new SubscriptionActionError(`Choose ${field}, as YYYY-MM-DD.`, 400, field);
  if (!isDateKey(text)) throw new SubscriptionActionError(`${sentenceCase(field)} is not a day that exists: ${text}.`, 400, field);
  return text;
}

/**
 * A stored `DATE` comes back as a `Date` at midnight UTC, not as the key it was written
 * with. Comparing that to a form's `YYYY-MM-DD` string compares a timestamp to a word, so
 * every stored date is turned back into its key before anything is decided about it.
 */
export function dateKeyFromDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function shiftDays(dateKey: string, days: number): string {
  const date = dateOnlyUtc(dateKey);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Whole days from one key to another; negative when `to` is in the past. */
function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((dateOnlyUtc(toKey).getTime() - dateOnlyUtc(fromKey).getTime()) / 86_400_000);
}

/**
 * Text from a form: trimmed, optional unless it is not, and refused with the field's name
 * in the sentence.
 */
export function textOf(
  value: unknown,
  { field, max, min = 0, required = false }: { field: string; max: number; min?: number; required?: boolean },
): string {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (text === "") {
    if (required) throw new SubscriptionActionError(`Enter the ${field}.`, 400, field);
    return "";
  }
  if (min > 0 && text.length < min) {
    throw new SubscriptionActionError(`${sentenceCase(field)} is at least ${min} characters.`, 400, field);
  }
  if (text.length > max) {
    throw new SubscriptionActionError(`${sentenceCase(field)} is ${max} characters or fewer.`, 400, field);
  }
  return text;
}

/** A whole number from a form, where a form sends words and sometimes a decimal point. */
export function wholeNumberOf(value: unknown, { field, min, max }: { field: string; min: number; max: number }): number {
  const text = typeof value === "number" ? String(value) : value === null || value === undefined ? "" : String(value).trim();
  if (!/^\d{1,7}$/.test(text)) throw new SubscriptionActionError(`${sentenceCase(field)} has to be a whole number.`, 400, field);
  const parsed = Number(text);
  if (parsed < min || parsed > max) {
    throw new SubscriptionActionError(`${sentenceCase(field)} has to be between ${min} and ${max}.`, 400, field);
  }
  return parsed;
}

/**
 * An amount in cedis, as two decimal places of text.
 *
 * A form sends `"1,200.00"`, `"1200.5"` or the number `1200`, and all three are the same
 * amount. What is never accepted is a negative: this ledger records money that arrived, and
 * a refund is a different thing that it does not have, so a minus sign is refused as the
 * mistake it usually is rather than stored as a row that quietly reduces what a school paid.
 *
 * `allowZero` is for a plan's monthly amount, where zero means free — an arrangement the
 * platform really does make with a school it is not charging yet.
 */
export function amountOf(value: unknown, { field, max, allowZero = false }: { field: string; max: number; allowZero?: boolean }): string {
  const text =
    typeof value === "number"
      ? Number.isFinite(value)
        ? String(value)
        : ""
      : value === null || value === undefined
        ? ""
        : String(value).trim().replace(/,/g, "");
  const shape = /^-?\d+(?:\.\d+)?$/;
  if (text === "" || !shape.test(text) || (text.split(".")[1] ?? "").length > 2) {
    throw new SubscriptionActionError(`${sentenceCase(field)} has to be an amount in cedis, to at most two decimal places.`, 400, field);
  }
  const numeric = Number(text);
  if (numeric < 0 || (numeric === 0 && !allowZero)) {
    const sentence = allowZero
      ? `${sentenceCase(field)} cannot be a negative amount.`
      : `${sentenceCase(field)} has to be more than zero. A refund is not a payment, and this ledger records payments.`;
    throw new SubscriptionActionError(sentence, 400, field);
  }
  if (numeric > max) {
    throw new SubscriptionActionError(`${sentenceCase(field)} cannot be more than ${formatGhs(max)}.`, 400, field);
  }
  return numeric.toFixed(2);
}

/** A plan's monthly amount, where nothing entered means a plan nobody is charged for. */
export function monthlyAmountOf(value: unknown): string {
  const blank = value === null || value === undefined || (typeof value === "string" && value.trim() === "");
  return amountOf(blank ? 0 : value, { field: "monthly amount", max: PLAN_AMOUNT_MAX, allowZero: true });
}

/**
 * A plan code, stored in the one shape it is read in.
 *
 * The code is what the ledger, the activity log and every sentence about a plan quote, so
 * two plans differing only by case or a trailing space would be two plans an operator
 * cannot tell apart in a CSV. The database CHECK holds the same line.
 */
export function planCodeOf(value: unknown): string {
  const code = textOf(value, { field: "plan code", max: PLAN_CODE_MAX, min: 2, required: true }).toUpperCase();
  if (!PLAN_CODE_SHAPE.test(code)) {
    throw new SubscriptionActionError(
      `A plan code is 2 to ${PLAN_CODE_MAX} letters, numbers, hyphens or underscores, and starts with a letter or number.`,
      400,
      "code",
    );
  }
  return code;
}

export function subscriptionStatusOf(value: unknown): SubscriptionStatusValue {
  const text = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(SUBSCRIPTION_STATUSES as readonly string[]).includes(text)) {
    throw new SubscriptionActionError(
      `Choose one of: ${SUBSCRIPTION_STATUSES.map((status) => SUBSCRIPTION_STATUS_LABELS[status]).join(", ")}.`,
      400,
      "status",
    );
  }
  return text as SubscriptionStatusValue;
}

export function paymentMethodOf(value: unknown): SubscriptionPaymentMethodValue {
  const text = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(SUBSCRIPTION_PAYMENT_METHODS as readonly string[]).includes(text)) {
    throw new SubscriptionActionError(
      `Choose how it reached the platform: ${SUBSCRIPTION_PAYMENT_METHODS.map((method) => SUBSCRIPTION_PAYMENT_METHOD_LABELS[method]).join(", ")}.`,
      400,
      "method",
    );
  }
  return text as SubscriptionPaymentMethodValue;
}

export type PeriodFacts = {
  /**
   * Whole days from today to the date that currently decides access: the period end while
   * the period is still running, and the grace once it is the only thing holding the
   * subscription open. Negative once both have gone by.
   */
  daysRemaining: number;
  /** Today has gone past the period and past any grace that extended it. */
  isLapsed: boolean;
  /** The grace is what is still holding the subscription open: the period itself has gone by. */
  isInGrace: boolean;
  stateLabel: string;
  /** The date that decides everything above: the grace, but only when it extends. */
  effectiveEndsAt: string;
};

/**
 * Whether a subscription has run out, worked out when it is read rather than stored.
 *
 * A grace counts only when it *extends* the period. A grace earlier than the period it was
 * written beside would be a second, earlier end date, and the two readings of "when does
 * this school stop" would disagree in the one place that matters: the decision to let the
 * school in. The database CHECK agrees.
 *
 * A cancelled subscription says so whatever the dates do. Cancelling is a decision somebody
 * made, and reading "12 days left" on a row a person cancelled would quietly undo it.
 */
export function periodOf(input: {
  status: SubscriptionStatusValue;
  currentPeriodEndsAt: string;
  graceEndsAt?: string | null;
  today?: string;
}): PeriodFacts {
  const today = input.today ?? accraDateKey();
  const grace = input.graceEndsAt && isDateKey(input.graceEndsAt) ? input.graceEndsAt : null;
  const effectiveEndsAt = grace && grace > input.currentPeriodEndsAt ? grace : input.currentPeriodEndsAt;
  // While the period is still running, the grace is not worth counting: it is a buffer that
  // has not started doing anything, and "104 days left" beside a form that says the period
  // ends on 1 March is two answers to one question. Once the period has gone by, the grace
  // is the only date that decides anything, so from then on that is the one counted.
  const countedEndsAt = today <= input.currentPeriodEndsAt ? input.currentPeriodEndsAt : effectiveEndsAt;
  const daysRemaining = daysBetween(today, countedEndsAt);
  const isInGrace = grace !== null && grace > input.currentPeriodEndsAt && input.currentPeriodEndsAt < today && today <= grace;
  const isLapsed = today > effectiveEndsAt;

  let stateLabel =
    input.status === "CANCELLED"
      ? "Cancelled"
      : daysRemaining > 0
        ? `${daysRemaining} day${daysRemaining === 1 ? "" : "s"} left`
        : daysRemaining === 0
          ? "Period ends today"
          : `Period ended ${-daysRemaining} day${daysRemaining === -1 ? "" : "s"} ago`;
  if (isInGrace && input.status !== "CANCELLED") stateLabel += ` (in grace until ${shortDate(effectiveEndsAt)})`;

  return { daysRemaining, isLapsed, isInGrace, stateLabel, effectiveEndsAt };
}

/**
 * The next payment number for a year: `SUB-<year>-<sequence>`, four digits, counting the
 * highest one already stored.
 *
 * Numbers that do not match this year's shape are ignored rather than parsed generously —
 * a legacy `INV-42` in the table must not become the basis of this year's sequence. Gaps
 * are never filled: a number that appears twice in one year is a reconciliation somebody
 * has to do by hand, and a gap is only a payment that was refused or a row that was rolled
 * back.
 */
export function nextPaymentNumber(existingNumbers: string[], year: number): string {
  const pattern = new RegExp(`^${PAYMENT_NUMBER_PREFIX}-${year}-(\\d{4})$`);
  const highest = existingNumbers.reduce((highestSoFar, value) => {
    const match = pattern.exec(String(value).trim());
    return match ? Math.max(highestSoFar, Number(match[1])) : highestSoFar;
  }, 0);
  return `${PAYMENT_NUMBER_PREFIX}-${year}-${String(highest + 1).padStart(4, "0")}`;
}

/**
 * Whether registration is open, from whatever is stored.
 *
 * Missing, empty and unrecognised all read as **open**, and only the four words in `FALSEY`
 * close it. Closing the door is the destructive act — it stops a school joining — so it is
 * the one that has to be said plainly; a typo in a setting must not silence a registration
 * form nobody meant to close. The settings screen reports a value it does not recognise
 * rather than hiding it, so the operator can put it right.
 */
export function registrationOpenOf(value: string | null | undefined): boolean {
  const text = (value ?? "").trim().toLowerCase();
  if (text === "") return true;
  return !FALSEY.has(text);
}

/** A stored E.164 number read back the way somebody in Ghana would say it. */
function spokenPhoneOf(value: string): string {
  const digits = value.replace(/\D/g, "");
  const local = digits.startsWith("233") ? `0${digits.slice(3)}` : digits;
  if (local.length !== 10) return value.trim();
  return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
}

/**
 * How a school that is turned away can reach a person: "email X or call Y", one of the two,
 * or nothing at all. A refusal with no way to reach anybody is a dead end, which is why the
 * settings screen warns when both are empty.
 */
export function supportLineOf({ supportEmail, supportPhone }: { supportEmail: string; supportPhone: string }): string | null {
  const email = (supportEmail ?? "").trim();
  const phone = spokenPhoneOf((supportPhone ?? "").trim());
  if (email && phone) return `email ${email} or call ${phone}`;
  if (email) return `email ${email}`;
  if (phone) return `call ${phone}`;
  return null;
}

/** The settings a caller with no account may be told. */
export type PublicPlatformSettings = {
  registrationOpen: boolean;
  notice: string;
  supportEmail: string;
  supportPhone: string;
  /** "email X or call Y", or null when the platform has stored no way to reach it. */
  supportLine: string | null;
};

/**
 * One setting's value, stored in the shape it is read in.
 *
 * Each key has its own idea of what a value is, so the check lives here rather than in the
 * route: a switch is two words, an address has to be one a school could write to, and a
 * telephone number is normalised so that "0302 000 000", "+233302000000" and
 * "0302000000" are stored as the same thing and read back as the same sentence.
 */
export function settingValueOf(key: PlatformSettingKey, raw: unknown): string {
  switch (key) {
    case "REGISTRATION_OPEN": {
      // A checkbox posts a boolean and a hand-posted form posts a word; both are the same
      // answer, and refusing the one a form actually sends would make the switch unusable.
      if (typeof raw === "boolean") return raw ? "true" : "false";
      const text = textOf(raw, { field: "value", max: 10 });
      const normalized = text.toLowerCase();
      if (["true", "false", "on", "off", "yes", "no", "1", "0"].includes(normalized)) {
        return FALSEY.has(normalized) ? "false" : "true";
      }
      throw new SubscriptionActionError('Registration is either open or closed. Store "true" or "false".', 400, "REGISTRATION_OPEN");
    }
    case "REGISTRATION_NOTICE":
      return textOf(raw, { field: "notice", max: SETTING_VALUE_MAX });
    case "SUPPORT_EMAIL": {
      const email = textOf(raw, { field: "support email", max: 254 }).toLowerCase();
      if (email === "") return "";
      if (!EMAIL_SHAPE.test(email)) throw new SubscriptionActionError("That is not an email address a school could write to.", 400, "SUPPORT_EMAIL");
      return email;
    }
    case "SUPPORT_PHONE": {
      const phone = textOf(raw, { field: "support phone", max: 24 });
      if (phone === "") return "";
      try {
        return normalizeGhanaPhone(phone);
      } catch (error) {
        throw new SubscriptionActionError(
          error instanceof Error ? error.message : "That is not a Ghana phone number.",
          400,
          "SUPPORT_PHONE",
        );
      }
    }
  }
}

/**
 * A plan's fields, read from whatever a form sent.
 *
 * The same function validates a new plan and an edited one, so the two cannot drift: a
 * limit tightened in one path and not the other is a plan that exists in two shapes.
 */
export function planFieldsOf(input: Record<string, unknown>) {
  return {
    code: planCodeOf(input.code),
    name: textOf(input.name, { field: "name", max: PLAN_NAME_MAX, min: 2, required: true }),
    description: textOf(input.description, { field: "description", max: PLAN_DESCRIPTION_MAX }) || null,
    monthlyAmount: monthlyAmountOf(input.monthlyAmount),
    pupilLimit: wholeNumberOf(input.pupilLimit, { field: "pupil limit", min: 1, max: PLAN_PUPIL_LIMIT_MAX }),
    staffSeatLimit: wholeNumberOf(input.staffSeatLimit, { field: "staff seat limit", min: 1, max: PLAN_SEAT_LIMIT_MAX }),
    trialDays: wholeNumberOf(input.trialDays ?? 30, { field: "trial length", min: 0, max: PLAN_TRIAL_DAYS_MAX }),
    sortOrder: wholeNumberOf(input.sortOrder ?? 0, { field: "sort order", min: 0, max: 999 }),
  };
}

function quotedChange(label: string, before: string, after: string): [string, string] | null {
  return before === after ? null : [label, `“${before}” → “${after}”`];
}

function plainChange(label: string, before: string | number, after: string | number): [string, string] | null {
  return String(before) === String(after) ? null : [label, `${before} → ${after}`];
}

/**
 * What moved on a plan, as the sentences an operator reads back.
 *
 * `[]` when nothing did, which is not the same as a change nobody described: the write is
 * refused rather than logged, because an activity log full of edits that changed nothing is
 * a log nobody reads.
 */
export function planChangesOf(
  before: ReturnType<typeof planFieldsOf> & { isActive: boolean },
  after: ReturnType<typeof planFieldsOf> & { isActive?: boolean },
): string[] {
  const changes: Array<[string, string] | null> = [
    quotedChange("name", before.name, after.name),
    quotedChange("code", before.code, after.code),
    quotedChange("description", before.description ?? "", after.description ?? ""),
    plainChange("monthly amount", formatGhs(before.monthlyAmount), formatGhs(after.monthlyAmount)),
    plainChange("pupil limit", before.pupilLimit, after.pupilLimit),
    plainChange("staff seats", before.staffSeatLimit, after.staffSeatLimit),
    plainChange("trial days", before.trialDays, after.trialDays),
    plainChange("order", before.sortOrder, after.sortOrder),
    after.isActive === undefined
      ? null
      : plainChange("availability", before.isActive ? "active" : "deactivated", after.isActive ? "active" : "deactivated"),
  ];
  return changes.filter((change): change is [string, string] => change !== null).map(([label, change]) => `${label} ${change}`);
}

/** Money is added in cents and rendered once, so a total is never a float accumulation. */
function centsOf(amount: string | number): number {
  return Math.round(Number(amount) * 100);
}

function ghsOf(cents: number): string {
  return (cents / 100).toFixed(2);
}

// ── The ledger, as one screen reads it ──────────────────────────────────────────────────

type StoredPlan = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  monthlyAmount: Prisma.Decimal;
  pupilLimit: number;
  staffSeatLimit: number;
  trialDays: number;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
};

type StoredSubscription = {
  id: string;
  schoolId: string;
  planId: string;
  status: SubscriptionStatusValue;
  startedAt: Date;
  currentPeriodEndsAt: Date;
  graceEndsAt: Date | null;
  notes: string | null;
};

type StoredPayment = {
  id: string;
  subscriptionId: string;
  number: string;
  amount: Prisma.Decimal;
  method: SubscriptionPaymentMethodValue;
  reference: string | null;
  coversFrom: Date;
  coversTo: Date;
  note: string | null;
  recordedAt: Date;
};

export type SubscriptionPlanView = ReturnType<typeof planFieldsOf> & {
  id: string;
  isActive: boolean;
  /** How many schools are on it, including the ones that stayed when it was retired. */
  schoolsOnIt: number;
  monthlyAmountLabel: string;
  createdAtLabel: string;
};

export type SubscriptionPaymentView = {
  id: string;
  number: string;
  amountLabel: string;
  method: SubscriptionPaymentMethodValue;
  methodLabel: string;
  reference: string | null;
  coversLabel: string;
  note: string | null;
  /** The day it was recorded, as a key: sortable, and what a downloaded statement orders by. */
  recordedAt: string;
  recordedAtLabel: string;
};

export type SchoolSubscriptionView = {
  id: string;
  status: SubscriptionStatusValue;
  statusLabel: string;
  planId: string;
  planCode: string;
  planName: string;
  monthlyAmountLabel: string;
  pupilLimit: number;
  staffSeatLimit: number;
  startedAt: string;
  periodEndsAt: string;
  periodEndsAtLabel: string;
  graceEndsAt: string | null;
  daysRemaining: number;
  isLapsed: boolean;
  isInGrace: boolean;
  stateLabel: string;
  notes: string | null;
  /** Everything recorded against this subscription, newest first. */
  recordedTotalLabel: string;
  payments: SubscriptionPaymentView[];
};

export type SubscriptionSchoolView = {
  schoolId: string;
  schoolName: string;
  slug: string;
  schoolStatus: string;
  isDemo: boolean;
  pupilCount: number;
  staffSeatCount: number;
  /** Places left on the plan, or null when the school has no subscription and so no limit. */
  pupilHeadroom: number | null;
  seatHeadroom: number | null;
  subscription: SchoolSubscriptionView | null;
};

export type SubscriptionWorkspace = {
  today: string;
  plans: SubscriptionPlanView[];
  schools: SubscriptionSchoolView[];
  counts: {
    schools: number;
    subscribed: number;
    unsubscribed: number;
    onTrial: number;
    pastDue: number;
    cancelled: number;
    /** Period gone by, computed at read time. A cancelled subscription is not also lapsed. */
    lapsed: number;
    activePlans: number;
    payments: number;
  };
  totals: {
    /** What the subscriptions the platform is actually owed come to each month. */
    monthlyRecurring: string;
    monthlyRecurringLabel: string;
    /** What those same plans would come to if every trial decided to stay. Kept apart
     *  from the figure above, because a free month is not revenue. */
    onTrialMonthly: string;
    onTrialMonthlyLabel: string;
    recordedThisYear: string;
    recordedThisYearLabel: string;
    recordedAllTime: string;
    recordedAllTimeLabel: string;
  };
  /** The plan a newly registered school would start on, or null when the catalogue has none. */
  planForNewSchools: { id: string; code: string; name: string; trialDays: number } | null;
  limits: { maxRows: number };
  /** The ledger was longer than one response, so the school list was cut. */
  truncated: boolean;
};

/** A stored plan's fields, in the same shape a form's, so the two can be compared. */
function storedPlanFields(plan: StoredPlan) {
  return planFieldsOf(plan as unknown as Record<string, unknown>);
}

function paymentViewOf(payment: StoredPayment): SubscriptionPaymentView {
  const coversFrom = dateKeyFromDate(payment.coversFrom) ?? "";
  const coversTo = dateKeyFromDate(payment.coversTo) ?? "";
  return {
    id: payment.id,
    number: payment.number,
    amountLabel: formatGhs(payment.amount.toFixed(2)),
    method: payment.method,
    methodLabel: SUBSCRIPTION_PAYMENT_METHOD_LABELS[payment.method],
    reference: payment.reference,
    coversLabel: coversFrom === coversTo ? shortDate(coversFrom) : `${shortDate(coversFrom)} to ${shortDate(coversTo)}`,
    note: payment.note,
    recordedAt: dateKeyFromDate(payment.recordedAt) ?? "",
    recordedAtLabel: formatGhanaDate(payment.recordedAt, { day: "2-digit", month: "short", year: "numeric" }),
  };
}

/**
 * Everything the subscriptions screen shows, in one read.
 *
 * Runs inside a platform context, so every school's row is visible; the pupil and seat
 * counts come from the same transaction, which is what makes "24 of 600 pupils" a statement
 * about one moment rather than two queries that could disagree.
 */
export async function getSubscriptionWorkspace(
  tx: TransactionClient,
  { today = accraDateKey() }: { today?: string } = {},
): Promise<SubscriptionWorkspace> {
  const [plans, schools, subscriptions, payments, pupilCounts, seatCounts] = await Promise.all([
    tx.subscriptionPlan.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: { _count: { select: { subscriptions: true } } },
    }),
    tx.school.findMany({
      orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      select: { id: true, name: true, slug: true, status: true, isDemo: true },
    }),
    tx.schoolSubscription.findMany({ orderBy: { createdAt: "asc" } }),
    tx.subscriptionPayment.findMany({ orderBy: { recordedAt: "desc" } }),
    tx.student.groupBy({ by: ["schoolId"], where: { status: "ACTIVE" }, _count: { _all: true } }),
    tx.schoolMembership.groupBy({ by: ["schoolId"], where: { status: "ACTIVE" }, _count: { _all: true } }),
  ]);

  const planById = new Map(plans.map((plan) => [plan.id, plan]));
  const subscriptionBySchool = new Map(subscriptions.map((subscription) => [subscription.schoolId, subscription]));
  const pupilsBySchool = new Map(pupilCounts.map((row) => [row.schoolId, row._count._all]));
  const seatsBySchool = new Map(seatCounts.map((row) => [row.schoolId, row._count._all]));
  const paymentsBySubscription = new Map<string, StoredPayment[]>();
  for (const payment of payments) {
    const rows = paymentsBySubscription.get(payment.subscriptionId) ?? [];
    rows.push(payment);
    paymentsBySubscription.set(payment.subscriptionId, rows);
  }

  const year = Number(today.slice(0, 4));
  const truncated = schools.length > MAX_SUBSCRIPTION_ROWS;
  const listedSchools = truncated ? schools.slice(0, MAX_SUBSCRIPTION_ROWS) : schools;

  const schoolViews: SubscriptionSchoolView[] = listedSchools.map((school) => {
    const subscription: StoredSubscription | null = subscriptionBySchool.get(school.id) ?? null;
    const plan = subscription ? planById.get(subscription.planId) ?? null : null;
    const pupilCount = pupilsBySchool.get(school.id) ?? 0;
    const staffSeatCount = seatsBySchool.get(school.id) ?? 0;
    const rows = subscription ? paymentsBySubscription.get(subscription.id) ?? [] : [];
    const period = subscription
      ? periodOf({
          status: subscription.status,
          currentPeriodEndsAt: dateKeyFromDate(subscription.currentPeriodEndsAt) ?? today,
          graceEndsAt: dateKeyFromDate(subscription.graceEndsAt),
          today,
        })
      : null;
    const startedAt = subscription ? dateKeyFromDate(subscription.startedAt) ?? today : today;
    const periodEndsAt = subscription ? dateKeyFromDate(subscription.currentPeriodEndsAt) ?? today : today;

    return {
      schoolId: school.id,
      schoolName: school.name,
      slug: school.slug,
      schoolStatus: school.status,
      isDemo: school.isDemo,
      pupilCount,
      staffSeatCount,
      pupilHeadroom: plan ? Math.max(plan.pupilLimit - pupilCount, 0) : null,
      seatHeadroom: plan ? Math.max(plan.staffSeatLimit - staffSeatCount, 0) : null,
      subscription:
        subscription && plan && period
          ? {
              id: subscription.id,
              status: subscription.status,
              statusLabel: SUBSCRIPTION_STATUS_LABELS[subscription.status],
              planId: plan.id,
              planCode: plan.code,
              planName: plan.name,
              monthlyAmountLabel: formatGhs(plan.monthlyAmount.toFixed(2)),
              pupilLimit: plan.pupilLimit,
              staffSeatLimit: plan.staffSeatLimit,
              startedAt,
              periodEndsAt,
              periodEndsAtLabel: shortDate(periodEndsAt),
              graceEndsAt: dateKeyFromDate(subscription.graceEndsAt),
              daysRemaining: period.daysRemaining,
              isLapsed: period.isLapsed,
              isInGrace: period.isInGrace,
              stateLabel: period.stateLabel,
              notes: subscription.notes,
              recordedTotalLabel: formatGhs(ghsOf(rows.reduce((total, row) => total + centsOf(row.amount.toFixed(2)), 0))),
              payments: rows.map(paymentViewOf),
            }
          : null,
    };
  });

  const planViews: SubscriptionPlanView[] = plans.map((plan) => ({
    ...storedPlanFields(plan),
    id: plan.id,
    isActive: plan.isActive,
    schoolsOnIt: plan._count.subscriptions,
    monthlyAmountLabel: formatGhs(plan.monthlyAmount.toFixed(2)),
    createdAtLabel: formatGhanaDate(plan.createdAt, { day: "2-digit", month: "short", year: "numeric" }),
  }));

  // Money owed counts the subscriptions the platform is owed it: a trial is free while it
  // runs and a cancelled one is not coming back, so both stay out of the monthly figure and
  // the trials are reported beside it instead, where an operator can decide what they mean.
  const owedStatuses = new Set<SubscriptionStatusValue>(["ACTIVE", "PAST_DUE"]);
  let owedCents = 0;
  let trialCents = 0;
  let onTrial = 0;
  let pastDue = 0;
  let cancelled = 0;
  let lapsed = 0;
  for (const school of schoolViews) {
    const subscription = school.subscription;
    if (!subscription) continue;
    const monthlyCents = centsOf(subscription.monthlyAmountLabel.replace(/[^\d.]/g, ""));
    if (owedStatuses.has(subscription.status)) owedCents += monthlyCents;
    if (subscription.status === "TRIAL") {
      trialCents += monthlyCents;
      onTrial += 1;
    }
    if (subscription.status === "PAST_DUE") pastDue += 1;
    if (subscription.status === "CANCELLED") cancelled += 1;
    if (subscription.isLapsed && subscription.status !== "CANCELLED") lapsed += 1;
  }

  let recordedThisYearCents = 0;
  let recordedAllTimeCents = 0;
  for (const payment of payments) {
    const cents = centsOf(payment.amount.toFixed(2));
    recordedAllTimeCents += cents;
    const recordedYear = new Date(payment.recordedAt).getUTCFullYear();
    if (recordedYear === year) recordedThisYearCents += cents;
  }

  const firstActivePlan = plans.find((plan) => plan.isActive) ?? null;

  return {
    today,
    plans: planViews,
    schools: schoolViews,
    counts: {
      schools: schools.length,
      subscribed: subscriptions.length,
      unsubscribed: Math.max(schools.length - subscriptions.length, 0),
      onTrial,
      pastDue,
      cancelled,
      lapsed,
      activePlans: plans.filter((plan) => plan.isActive).length,
      payments: payments.length,
    },
    totals: {
      monthlyRecurring: ghsOf(owedCents),
      monthlyRecurringLabel: formatGhs(ghsOf(owedCents)),
      onTrialMonthly: ghsOf(trialCents),
      onTrialMonthlyLabel: formatGhs(ghsOf(trialCents)),
      recordedThisYear: ghsOf(recordedThisYearCents),
      recordedThisYearLabel: formatGhs(ghsOf(recordedThisYearCents)),
      recordedAllTime: ghsOf(recordedAllTimeCents),
      recordedAllTimeLabel: formatGhs(ghsOf(recordedAllTimeCents)),
    },
    planForNewSchools: firstActivePlan
      ? { id: firstActivePlan.id, code: firstActivePlan.code, name: firstActivePlan.name, trialDays: firstActivePlan.trialDays }
      : null,
    limits: { maxRows: MAX_SUBSCRIPTION_ROWS },
    truncated,
  };
}

/**
 * The ledger as one file: what is for sale, who is on what, and what has been received.
 *
 * Built from the same workspace the screen reads, so a download cannot disagree with what an
 * operator has just looked at — the rule every other export in the product follows. Three
 * sections rather than one table, because the three questions have different shapes and a
 * file that flattened them would repeat a plan's limits on every receipt row and a school's
 * name on every one of its receipts.
 *
 * The receipts are ordered newest first across every school, which needs a sortable day and
 * is why a payment view carries `recordedAt` as a key beside its label.
 */
export function subscriptionLedgerCsvRows(input: {
  workspace: SubscriptionWorkspace;
  heading: string;
  exportedBy: string;
}) {
  const { workspace, heading, exportedBy } = input;
  const receipts = workspace.schools
    .flatMap((school) => (school.subscription?.payments ?? []).map((payment) => ({ payment, schoolName: school.schoolName })))
    .sort((one, two) => two.payment.recordedAt.localeCompare(one.payment.recordedAt) || two.payment.number.localeCompare(one.payment.number));

  const rows: Array<Array<string | number>> = [
    [heading],
    ["Downloaded by", exportedBy],
    ["Read on", shortDate(workspace.today)],
    ["Schools in this file", workspace.counts.schools],
    ["On a plan", workspace.counts.subscribed],
    ["Receipts in this file", workspace.counts.payments],
    ["Owed each month", workspace.totals.monthlyRecurringLabel],
    ["On trial each month", workspace.totals.onTrialMonthlyLabel],
    ["Recorded this year", workspace.totals.recordedThisYearLabel],
    ["Recorded in all", workspace.totals.recordedAllTimeLabel],
    [
      "Charged by SchoolDesk",
      "Nothing. No payment provider is connected to this deployment, so every amount here is the record of money that moved elsewhere.",
    ],
    ...(workspace.truncated ? [["Cut off", `the first ${workspace.limits.maxRows} schools only`] as Array<string | number>] : []),
    [],
    ["Schools"],
    [
      "School",
      "School code",
      "Workspace",
      "Plan",
      "Plan code",
      "Subscription",
      "Period ends",
      "State",
      "Grace until",
      "Monthly amount",
      "Pupils on roll",
      "Pupils allowed",
      "Staff seats filled",
      "Staff seats allowed",
      "Recorded in all",
      "Receipts",
      "Latest receipt",
      "Notes",
    ],
    ...workspace.schools.map((school) => {
      const subscription = school.subscription;
      return [
        school.schoolName,
        school.slug,
        school.schoolStatus === "ACTIVE" ? "Active" : "Paused",
        subscription ? subscription.planName : "Not on a plan",
        subscription?.planCode ?? "",
        subscription?.statusLabel ?? "",
        subscription?.periodEndsAtLabel ?? "",
        subscription?.stateLabel ?? "",
        subscription?.graceEndsAt ? shortDate(subscription.graceEndsAt) : "",
        subscription?.monthlyAmountLabel ?? "",
        school.pupilCount,
        subscription ? subscription.pupilLimit : "no limit",
        school.staffSeatCount,
        subscription ? subscription.staffSeatLimit : "no limit",
        subscription?.recordedTotalLabel ?? "",
        subscription?.payments.length ?? 0,
        subscription?.payments[0]?.number ?? "",
        subscription?.notes ?? "",
      ] as Array<string | number>;
    }),
    [],
    ["Receipts"],
    ["Receipt number", "Recorded on", "School", "Amount", "Method", "Reference", "Covers", "Note"],
    ...receipts.map(({ payment, schoolName }) => [
      payment.number,
      payment.recordedAtLabel,
      schoolName,
      payment.amountLabel,
      payment.methodLabel,
      payment.reference ?? "",
      payment.coversLabel,
      payment.note ?? "",
    ] as Array<string | number>),
    [],
    ["Plans"],
    ["Plan", "Code", "Monthly amount", "Pupils allowed", "Staff seats allowed", "Trial days", "In the catalogue", "Schools on it", "What it includes", "Added on"],
    ...workspace.plans.map((plan) => [
      plan.name,
      plan.code,
      plan.monthlyAmountLabel,
      plan.pupilLimit,
      plan.staffSeatLimit,
      plan.trialDays,
      plan.isActive ? "Yes" : "Retired",
      plan.schoolsOnIt,
      plan.description ?? "",
      plan.createdAtLabel,
    ] as Array<string | number>),
  ];
  return rows;
}

// ── What a school is entitled to, read from its own side ────────────────────────────────

export type SchoolEntitlement = {
  planName: string;
  planCode: string;
  status: SubscriptionStatusValue;
  statusLabel: string;
  /** Whether the period has gone by, in the words the platform's own ledger uses. */
  stateLabel: string;
  isLapsed: boolean;
  isInGrace: boolean;
  daysRemaining: number;
  periodEndsAtLabel: string;
  monthlyAmountLabel: string;
  pupilCount: number;
  pupilLimit: number;
  pupilHeadroom: number;
  seatCount: number;
  seatLimit: number;
  seatHeadroom: number;
  recordedTotalLabel: string;
  latestPayment: { number: string; coversLabel: string } | null;
  /**
   * How far the school is over its plan, when it is.
   *
   * Headroom above is floored at zero because a screen that says "room for -7 pupils" is not
   * a sentence anybody can act on; the overflow is kept separately so the school can still be
   * told that it is over rather than merely that it is full. The two are computed from the
   * same counts in the same transaction, so they cannot disagree.
   */
  pupilsOver: number;
  seatsOver: number;
  isOverLimit: boolean;
  /** `null` when the school fits its plan. */
  overLimitSentence: string | null;
  /** One sentence for the school's own screen, written from the facts above. */
  sentence: string;
};

/**
 * A school's own view of its entitlement.
 *
 * The platform's ledger above is read in a platform context and sees every school; this is
 * read in the school's own tenant context and sees one, which is what row-level security
 * allows it to see (`subscription_tenant_read`, `plan_own_subscription_read`,
 * `payment_tenant_read`). Both are built from the same `periodOf` and the same labels, so a
 * school and an operator reading the same subscription on the same day are told the same
 * thing about it — the alternative is a headteacher whose screen says "trial, 9 days left"
 * while the platform's says "past due".
 *
 * `null` when the school has no subscription: nothing to show, and nothing to enforce.
 */
export async function getSchoolEntitlement(
  tx: TransactionClient,
  schoolId: string,
  { today = accraDateKey() }: { today?: string } = {},
): Promise<SchoolEntitlement | null> {
  const subscription = await tx.schoolSubscription.findUnique({
    where: { schoolId },
    include: { plan: true, payments: { orderBy: { recordedAt: "desc" }, take: 1 }, school: { select: { name: true } } },
  });
  if (!subscription) return null;

  // Counted in the same transaction as the subscription, so "24 of 600 pupils" is a
  // statement about one moment. The total recorded is an aggregate rather than a sum of the
  // rows above: only the latest payment is read here, and a ledger of 40 rows should not be
  // fetched to add up a figure the database can add up.
  const [pupilCount, seatCount, totals] = await Promise.all([
    tx.student.count({ where: { schoolId, status: "ACTIVE" } }),
    tx.schoolMembership.count({ where: { schoolId, status: "ACTIVE" } }),
    tx.subscriptionPayment.aggregate({ where: { schoolId }, _sum: { amount: true } }),
  ]);

  const plan = subscription.plan;
  const periodEndsAt = dateKeyFromDate(subscription.currentPeriodEndsAt) ?? today;
  const period = periodOf({
    status: subscription.status,
    currentPeriodEndsAt: periodEndsAt,
    graceEndsAt: dateKeyFromDate(subscription.graceEndsAt),
    today,
  });
  const latest = subscription.payments[0] ?? null;
  const recorded = totals._sum.amount?.toFixed(2) ?? "0.00";
  const pupilHeadroom = Math.max(plan.pupilLimit - pupilCount, 0);
  const seatHeadroom = Math.max(plan.staffSeatLimit - seatCount, 0);
  const statusLabel = SUBSCRIPTION_STATUS_LABELS[subscription.status];
  const fit = planFitOf({
    schoolName: subscription.school.name,
    planName: plan.name,
    pupilCount,
    pupilLimit: plan.pupilLimit,
    seatCount,
    seatLimit: plan.staffSeatLimit,
  });

  // The sentence is assembled from the same facts the numbers are, so it can never disagree
  // with them. A trial that is running says how long it has; a period that has gone by says
  // who to ask, because a school that cannot add a pupil and does not know why will assume
  // the product has broken.
  const sentence = period.isLapsed
    ? `Your ${statusLabel.toLowerCase()} period ended ${period.stateLabel.replace(/^Period ended /, "").toLowerCase() || "already"}, so the platform team needs to record a payment or move you to another plan before anything new can be added.`
    : subscription.status === "TRIAL"
      ? `You are on the ${plan.name} plan, on trial until ${shortDate(periodEndsAt)} — ${period.daysRemaining} day${period.daysRemaining === 1 ? "" : "s"} of it left, with room for ${pupilHeadroom.toLocaleString("en-GH")} more pupils.`
      : `You are on the ${plan.name} plan until ${shortDate(periodEndsAt)}${period.isInGrace ? `, and the platform has given you until ${shortDate(dateKeyFromDate(subscription.graceEndsAt) ?? periodEndsAt)} to settle it` : ""}. Room for ${pupilHeadroom.toLocaleString("en-GH")} more pupils and ${seatHeadroom} more staff seats.`;

  // A school that is over its plan is told so, and told who can move it. Without this the
  // screen reads "room for 0 more pupils", which is true and useless: the headteacher cannot
  // tell whether the school is full or the plan is too small, and only the platform can
  // change the second one.
  const overLimitSentence = fit.fits
    ? null
    : `${plan.name} is smaller than this school right now — ${
        fit.pupilsOver > 0 ? `${fit.pupilCount.toLocaleString("en-GH")} active pupils where the plan allows ${fit.pupilLimit.toLocaleString("en-GH")}` : ""
      }${fit.pupilsOver > 0 && fit.seatsOver > 0 ? ", and " : ""}${
        fit.seatsOver > 0 ? `${fit.seatCount} active staff where the plan allows ${fit.seatLimit}` : ""
      }. Nothing here is locked: what you have already recorded stays, and pupils and staff already in are not removed. Ask the platform team to move this school to a plan that fits, and until then no new pupil or staff seat can be added.`;

  return {
    planName: plan.name,
    planCode: plan.code,
    status: subscription.status,
    statusLabel,
    stateLabel: period.stateLabel,
    isLapsed: period.isLapsed,
    isInGrace: period.isInGrace,
    daysRemaining: period.daysRemaining,
    periodEndsAtLabel: shortDate(periodEndsAt),
    monthlyAmountLabel: formatGhs(plan.monthlyAmount.toFixed(2)),
    pupilCount,
    pupilLimit: plan.pupilLimit,
    pupilHeadroom,
    seatCount,
    seatLimit: plan.staffSeatLimit,
    seatHeadroom,
    pupilsOver: fit.pupilsOver,
    seatsOver: fit.seatsOver,
    isOverLimit: !fit.fits,
    overLimitSentence,
    recordedTotalLabel: formatGhs(recorded),
    latestPayment: latest
      ? {
          number: latest.number,
          coversLabel:
            dateKeyFromDate(latest.coversFrom) === dateKeyFromDate(latest.coversTo)
              ? shortDate(dateKeyFromDate(latest.coversFrom) ?? today)
              : `${shortDate(dateKeyFromDate(latest.coversFrom) ?? today)} to ${shortDate(dateKeyFromDate(latest.coversTo) ?? today)}`,
        }
      : null,
    sentence,
  };
}

/** How far a school is over what its plan allows, in words the operator and the school share. */
export type PlanFit = {
  pupilCount: number;
  pupilLimit: number;
  seatCount: number;
  seatLimit: number;
  /** Zero when the school fits; positive by however much it does not. */
  pupilsOver: number;
  seatsOver: number;
  fits: boolean;
  /** `null` when the school fits, so nothing has to be said. */
  sentence: string | null;
};

/**
 * Whether a school fits a plan, in numbers and in one sentence.
 *
 * Pure, because the same question is asked in three places that must not disagree: when an
 * operator moves a school between plans, when the platform directory lists every school, and
 * when a school reads its own entitlement. One function, one wording.
 *
 * A school that does not fit is not locked out and nothing here says it should be. A
 * subscription is the platform's business, so a plan too small for the school it was given is
 * the platform's omission, and the answer is to move the school or raise the plan — not to
 * stop a headteacher recording a payment. What this does is make the mismatch visible at the
 * moment it is created rather than later, as a refusal that blames the school.
 */
export function planFitOf(input: {
  schoolName: string;
  planName: string;
  pupilCount: number;
  pupilLimit: number;
  seatCount: number;
  seatLimit: number;
}): PlanFit {
  const pupilsOver = Math.max(input.pupilCount - input.pupilLimit, 0);
  const seatsOver = Math.max(input.seatCount - input.seatLimit, 0);
  const parts: string[] = [];
  if (pupilsOver > 0) {
    parts.push(
      `${input.pupilCount.toLocaleString("en-GH")} active pupils where the plan allows ${input.pupilLimit.toLocaleString("en-GH")}`,
    );
  }
  if (seatsOver > 0) {
    parts.push(`${input.seatCount} active staff where the plan allows ${input.seatLimit}`);
  }
  return {
    pupilCount: input.pupilCount,
    pupilLimit: input.pupilLimit,
    seatCount: input.seatCount,
    seatLimit: input.seatLimit,
    pupilsOver,
    seatsOver,
    fits: parts.length === 0,
    sentence:
      parts.length === 0
        ? null
        : `${input.schoolName} does not fit ${input.planName}: ${parts.join(", and ")}. ` +
          "Nothing is locked out by this, so raise the plan's limits or move the school to a plan that fits.",
  };
}

/** The counts a fit is judged on, read in the caller's transaction so they cannot disagree with it. */
async function activeCountsOf(tx: TransactionClient, schoolId: string) {
  const [pupilCount, seatCount] = await Promise.all([
    tx.student.count({ where: { schoolId, status: "ACTIVE" } }),
    tx.schoolMembership.count({ where: { schoolId, status: "ACTIVE" } }),
  ]);
  return { pupilCount, seatCount };
}

/** One row of the platform's school directory, with what the school is entitled to. */
export type PlatformSchoolDirectoryRow = {
  id: string;
  name: string;
  slug: string;
  status: "ACTIVE" | "SUSPENDED";
  isDemo: boolean;
  createdAt: Date;
  /** Every membership, including paused ones and guardians: how many people belong here. */
  membershipCount: number;
  /** Active memberships: the number a plan's seat limit is measured against. */
  seatCount: number;
  pupilCount: number;
  planId: string | null;
  planName: string | null;
  planCode: string | null;
  /** `null` when there is no subscription, which is the platform's omission, not a lockout. */
  periodEndsAtLabel: string | null;
  stateLabel: string | null;
  isLapsed: boolean;
  fit: PlanFit | null;
};

/**
 * Every school, what it is on, and whether it fits.
 *
 * Read in a platform context, so all schools are visible at once; four queries however many
 * schools there are, because a directory of 100 schools must not cost 100 sets of counts. The
 * counts are grouped per school rather than read per row, and the fit is then computed by the
 * same `planFitOf` a hand-move uses — so the warning an operator sees before moving a school
 * and the one they see in the directory afterwards are the same sentence about the same
 * numbers.
 */
export async function getPlatformSchoolDirectory(
  tx: TransactionClient,
  { today = accraDateKey() }: { today?: string } = {},
): Promise<PlatformSchoolDirectoryRow[]> {
  const schools = await tx.school.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      isDemo: true,
      createdAt: true,
      subscription: { select: { planId: true, status: true, currentPeriodEndsAt: true, graceEndsAt: true, plan: { select: { name: true, code: true, pupilLimit: true, staffSeatLimit: true } } } },
    },
  });
  const ids = schools.map((school) => school.id);
  if (ids.length === 0) return [];

  const [pupilGroups, seatGroups, memberGroups] = await Promise.all([
    tx.student.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: "ACTIVE" }, _count: { _all: true } }),
    tx.schoolMembership.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: "ACTIVE" }, _count: { _all: true } }),
    tx.schoolMembership.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids } }, _count: { _all: true } }),
  ]);
  const countOf = (groups: { schoolId: string; _count: { _all: number } }[], schoolId: string) =>
    groups.find((group) => group.schoolId === schoolId)?._count._all ?? 0;

  return schools.map((school) => {
    const pupilCount = countOf(pupilGroups, school.id);
    const seatCount = countOf(seatGroups, school.id);
    const subscription = school.subscription;
    const plan = subscription?.plan ?? null;
    const periodEndsAt = subscription ? (dateKeyFromDate(subscription.currentPeriodEndsAt) ?? today) : null;
    const period = subscription
      ? periodOf({
          status: subscription.status,
          currentPeriodEndsAt: periodEndsAt ?? today,
          graceEndsAt: dateKeyFromDate(subscription.graceEndsAt),
          today,
        })
      : null;
    return {
      id: school.id,
      name: school.name,
      slug: school.slug,
      status: school.status,
      isDemo: school.isDemo,
      createdAt: school.createdAt,
      membershipCount: countOf(memberGroups, school.id),
      seatCount,
      pupilCount,
      planId: subscription?.planId ?? null,
      planName: plan?.name ?? null,
      planCode: plan?.code ?? null,
      periodEndsAtLabel: periodEndsAt ? shortDate(periodEndsAt) : null,
      stateLabel: period?.stateLabel ?? null,
      isLapsed: period?.isLapsed ?? false,
      fit: plan
        ? planFitOf({
            schoolName: school.name,
            planName: plan.name,
            pupilCount,
            pupilLimit: plan.pupilLimit,
            seatCount,
            seatLimit: plan.staffSeatLimit,
          })
        : null,
    };
  });
}

// ── The platform's record of its own decisions ──────────────────────────────────────────

/**
 * A row in the platform's activity log.
 *
 * `actorUserId` is nullable for one reason: a school that registers itself is given a
 * subscription by the act of registering, and there is no signed-in person to attribute it
 * to. That is still a change to what a school is entitled to, so it is recorded — as the
 * system's, with `source: "registration"` saying where it came from.
 */
export async function writePlatformAudit(
  tx: TransactionClient,
  input: {
    actorUserId: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    details?: Record<string, unknown>;
    /** Only the registration write carries one: it is the only change with no actor. */
    source?: string;
  },
): Promise<void> {
  const details = { ...(input.details ?? {}), ...(input.source ? { source: input.source } : {}) };
  await tx.platformAuditLog.create({
    data: {
      actorUserId: input.actorUserId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      // A `Json` column will not take `null` as an input, and an empty object is the honest
      // value for "this action has nothing to add".
      details: (Object.keys(details).length > 0 ? details : {}) as Prisma.InputJsonValue,
    },
  });
}

// ── The catalogue ───────────────────────────────────────────────────────────────────────

export async function createPlan(
  tx: TransactionClient,
  input: { actorUserId: string; fields: Record<string, unknown> },
): Promise<{ planId: string; message: string }> {
  const fields = planFieldsOf(input.fields);
  const taken = await tx.subscriptionPlan.findFirst({ where: { code: fields.code }, select: { name: true } });
  if (taken) {
    throw new SubscriptionActionError(
      `A plan called ${taken.name} already uses the code ${fields.code}. Change one of them: the code is what the ledger quotes.`,
      409,
      "code",
    );
  }
  const plan = await tx.subscriptionPlan.create({ data: { ...fields, createdById: input.actorUserId } });
  await writePlatformAudit(tx, {
    actorUserId: input.actorUserId,
    action: "SUBSCRIPTION_PLAN_CREATED",
    entityType: "SubscriptionPlan",
    entityId: plan.id,
    details: { code: plan.code, name: plan.name, monthlyAmount: fields.monthlyAmount, pupilLimit: fields.pupilLimit },
  });
  return {
    planId: plan.id,
    message: `${plan.name} (${plan.code}) was added to the catalogue at ${formatGhs(fields.monthlyAmount)} a month, for up to ${fields.pupilLimit} pupils and ${fields.staffSeatLimit} staff seats.`,
  };
}

export async function updatePlan(
  tx: TransactionClient,
  input: { actorUserId: string; planId: string; fields: Record<string, unknown> },
): Promise<{ planId: string; message: string }> {
  const plan = await tx.subscriptionPlan.findUnique({
    where: { id: input.planId },
    include: { _count: { select: { subscriptions: true } } },
  });
  if (!plan) throw new SubscriptionActionError("That plan is not in the catalogue.", 404, "planId");

  const fields = planFieldsOf(input.fields);
  const taken = await tx.subscriptionPlan.findFirst({ where: { code: fields.code, NOT: { id: plan.id } }, select: { name: true } });
  if (taken) {
    throw new SubscriptionActionError(
      `A plan called ${taken.name} already uses the code ${fields.code}. Change one of them: the code is what the ledger quotes.`,
      409,
      "code",
    );
  }

  const changes = planChangesOf({ ...storedPlanFields(plan), isActive: plan.isActive }, fields);
  if (changes.length === 0) throw new SubscriptionActionError(`Nothing to save: ${plan.name} already says that.`, 409, "plan");

  const updated = await tx.subscriptionPlan.update({ where: { id: plan.id }, data: fields });
  await writePlatformAudit(tx, {
    actorUserId: input.actorUserId,
    action: "SUBSCRIPTION_PLAN_UPDATED",
    entityType: "SubscriptionPlan",
    entityId: updated.id,
    details: { code: updated.code, name: updated.name, changes: changes.join("; ").slice(0, 500) },
  });

  // Only the terms a school actually feels are worth the second sentence: renaming a plan
  // changes nothing for the schools on it, while a pupil limit or an amount changes what
  // they are entitled to at their next period.
  const affectsTerms = changes.some((change) => /^(monthly amount|pupil limit|staff seats|trial days) /.test(change));
  const onIt = plan._count.subscriptions;
  // Singular and plural, because "the 1 school on it keep what they were given" is a sentence
  // an operator reads twice and then stops trusting the rest of the screen.
  const reach =
    onIt > 0 && affectsTerms
      ? onIt === 1
        ? " The 1 school on it keeps what it was given until its next period."
        : ` The ${onIt} schools on it keep what they were given until their next period.`
      : "";
  return { planId: updated.id, message: `${updated.name} was updated: ${changes.join(", ")}.${reach}` };
}

/**
 * Retiring a plan is deactivating it, never deleting it.
 *
 * The foreign key from a school's subscription is `ON DELETE RESTRICT`, so a plan with
 * schools on it cannot be removed anyway — and a plan with none still should not be,
 * because the payments recorded against it quote it and an activity log that names a
 * deleted plan is a log with a hole in it.
 */
export async function setPlanAvailability(
  tx: TransactionClient,
  input: { actorUserId: string; planId: string; isActive: boolean },
): Promise<{ planId: string; message: string }> {
  const plan = await tx.subscriptionPlan.findUnique({
    where: { id: input.planId },
    include: { _count: { select: { subscriptions: true } } },
  });
  if (!plan) throw new SubscriptionActionError("That plan is not in the catalogue.", 404, "planId");
  if (plan.isActive === input.isActive) {
    throw new SubscriptionActionError(`Nothing to save: ${plan.name} is already ${input.isActive ? "active" : "deactivated"}.`, 409, "isActive");
  }

  const updated = await tx.subscriptionPlan.update({ where: { id: plan.id }, data: { isActive: input.isActive } });
  const onIt = plan._count.subscriptions;
  await writePlatformAudit(tx, {
    actorUserId: input.actorUserId,
    action: input.isActive ? "SUBSCRIPTION_PLAN_REACTIVATED" : "SUBSCRIPTION_PLAN_DEACTIVATED",
    entityType: "SubscriptionPlan",
    entityId: updated.id,
    details: { code: updated.code, name: updated.name, schoolsOnPlan: onIt },
  });

  if (input.isActive) return { planId: updated.id, message: `${updated.name} is active again and can be chosen for a school.` };
  const kept =
    onIt === 0
      ? "No school is on it."
      : `${onIt} school${onIt === 1 ? "" : "s"} still on it keep${onIt === 1 ? "s" : ""} the terms they were given; moving them is a separate decision.`;
  return { planId: updated.id, message: `${updated.name} was deactivated and cannot be chosen for a school. ${kept}` };
}

// ── One school's entitlement ────────────────────────────────────────────────────────────

export type PutSchoolOnPlanInput = {
  actorUserId: string;
  schoolId: string;
  planId: string;
  status?: SubscriptionStatusValue;
  startedAt?: string;
  currentPeriodEndsAt?: string;
  /** `null` or `""` both mean "no grace", which is what a cleared form field sends. */
  graceEndsAt?: string | null;
  notes?: string | null;
};

/**
 * Put a school on a plan, or change the plan and period it is on.
 *
 * A field the caller did not send is carried over rather than defaulted, so an operator who
 * changes one date does not silently reset the other two. The dates are carried as keys, not
 * as the `Date` objects they are stored as, because a stored `DATE` read back and compared
 * to a form's `YYYY-MM-DD` is a timestamp compared to a word.
 */
export async function putSchoolOnPlan(
  tx: TransactionClient,
  input: PutSchoolOnPlanInput,
): Promise<{ subscriptionId: string; message: string; fit: PlanFit }> {
  const school = await tx.school.findUnique({ where: { id: input.schoolId }, select: { id: true, name: true } });
  if (!school) throw new SubscriptionActionError("That school is not on this platform.", 404, "schoolId");

  const plan = await tx.subscriptionPlan.findUnique({ where: { id: input.planId } });
  if (!plan) throw new SubscriptionActionError("That plan is not in the catalogue.", 404, "planId");

  const existing = await tx.schoolSubscription.findUnique({ where: { schoolId: school.id } });
  if (!plan.isActive && existing?.planId !== plan.id) {
    throw new SubscriptionActionError(
      `${plan.name} is deactivated, so a school cannot be put on it. Reactivate the plan first, or choose another one.`,
      409,
      "planId",
    );
  }

  const startedAt =
    input.startedAt === undefined
      ? (existing ? dateKeyFromDate(existing.startedAt) : null) ?? accraDateKey()
      : dateKeyOf(input.startedAt, "the start date");
  /**
   * The period end: what the operator sent, else what is stored, else the plan's own trial
   * length from the start date.
   *
   * That last case is why this is not simply `?? startedAt`. A subscription written with no
   * dates is one an operator expects to run, and a period ending on the day it was written has
   * already run out: the school would be lapsed before anybody had told it anything.
   * `trialDays` is the only period length a plan states, so it is the one used — the same
   * number `subscribeNewSchool` gives a school that registers itself, which keeps the two ways
   * a subscription starts in agreement. The reply quotes the resulting state ("30 days left"),
   * so the operator is told the period they just made rather than left to work it out.
   */
  const currentPeriodEndsAt =
    input.currentPeriodEndsAt === undefined
      ? (existing ? dateKeyFromDate(existing.currentPeriodEndsAt) : null) ?? shiftDays(startedAt, plan.trialDays)
      : dateKeyOf(input.currentPeriodEndsAt, "the period end date");
  if (currentPeriodEndsAt < startedAt) {
    throw new SubscriptionActionError(
      `The period cannot end on ${shortDate(currentPeriodEndsAt)}, before it started on ${shortDate(startedAt)}.`,
      400,
      "currentPeriodEndsAt",
    );
  }

  const graceEndsAt =
    input.graceEndsAt === undefined
      ? dateKeyFromDate(existing?.graceEndsAt)
      : input.graceEndsAt === null || input.graceEndsAt === ""
        ? null
        : dateKeyOf(input.graceEndsAt, "the grace date");
  if (graceEndsAt && graceEndsAt < currentPeriodEndsAt) {
    throw new SubscriptionActionError(
      `Grace cannot end on ${shortDate(graceEndsAt)}, before the period it extends ends on ${shortDate(currentPeriodEndsAt)}.`,
      400,
      "graceEndsAt",
    );
  }

  const notes = textOf(input.notes ?? existing?.notes ?? "", { field: "notes", max: SUBSCRIPTION_NOTES_MAX }) || null;
  const status = input.status === undefined ? (existing?.status ?? "TRIAL") : subscriptionStatusOf(input.status);

  const data = {
    planId: plan.id,
    status,
    startedAt: dateOnlyUtc(startedAt),
    currentPeriodEndsAt: dateOnlyUtc(currentPeriodEndsAt),
    graceEndsAt: graceEndsAt ? dateOnlyUtc(graceEndsAt) : null,
    notes,
  };

  /**
   * Whether the school fits the plan it is about to be given, counted in this transaction.
   *
   * Counted, not enforced. A move to a plan too small is a mistake an operator can make and
   * must be able to undo, and refusing it would mean a school that has outgrown its plan
   * cannot be moved down to one that is cheaper — which is a decision the platform is
   * entitled to make. So the move happens and the reply says plainly what the school is now
   * over, naming both counts, so the operator hears it at the moment of the click rather
   * than from a headteacher whose seat reactivation is refused a week later.
   */
  const counts = await activeCountsOf(tx, school.id);
  const fit = planFitOf({
    schoolName: school.name,
    planName: plan.name,
    pupilCount: counts.pupilCount,
    pupilLimit: plan.pupilLimit,
    seatCount: counts.seatCount,
    seatLimit: plan.staffSeatLimit,
  });
  const fitDetails = fit.fits ? {} : { pupilsOver: fit.pupilsOver, seatsOver: fit.seatsOver };

  if (existing) {
    // The plan it was on is named as well as the one it is moving to, which needs a second
    // read: the change is the interesting part, and "plan → Standard" says nothing about
    // what the school had before.
    const previousPlanName = existing.planId === plan.id ? plan.name : ((await planNameOf(tx, existing.planId)) ?? "the previous plan");
    const changes = [
      existing.planId === plan.id ? null : `plan ${previousPlanName} → ${plan.name}`,
      existing.status === status ? null : `status ${SUBSCRIPTION_STATUS_LABELS[existing.status]} → ${SUBSCRIPTION_STATUS_LABELS[status]}`,
      dateKeyFromDate(existing.startedAt) === startedAt ? null : `started ${shortDate(dateKeyFromDate(existing.startedAt) ?? startedAt)} → ${shortDate(startedAt)}`,
      dateKeyFromDate(existing.currentPeriodEndsAt) === currentPeriodEndsAt
        ? null
        : `period ends ${shortDate(dateKeyFromDate(existing.currentPeriodEndsAt) ?? currentPeriodEndsAt)} → ${shortDate(currentPeriodEndsAt)}`,
      dateKeyFromDate(existing.graceEndsAt) === graceEndsAt
        ? null
        : `grace ${existing.graceEndsAt ? shortDate(dateKeyFromDate(existing.graceEndsAt) ?? "") : "none"} → ${graceEndsAt ? shortDate(graceEndsAt) : "none"}`,
      (existing.notes ?? null) === notes ? null : "notes",
    ].filter((change): change is string => change !== null);
    if (changes.length === 0) {
      throw new SubscriptionActionError(`Nothing to save: ${school.name} is already on ${plan.name} with those dates.`, 409, "plan");
    }
    await tx.schoolSubscription.update({ where: { id: existing.id }, data });
    await writePlatformAudit(tx, {
      actorUserId: input.actorUserId,
      action: "SCHOOL_SUBSCRIPTION_CHANGED",
      entityType: "SchoolSubscription",
      entityId: existing.id,
      details: { school: school.name, planCode: plan.code, changes: changes.join("; ").slice(0, 500), ...fitDetails },
    });
    return {
      subscriptionId: existing.id,
      message: `${school.name} was updated: ${changes.join(", ")}.${fit.sentence ? ` ${fit.sentence}` : ""}`,
      fit,
    };
  }

  const created = await tx.schoolSubscription.create({ data: { ...data, schoolId: school.id, createdById: input.actorUserId } });
  const period = periodOf({ status, currentPeriodEndsAt, graceEndsAt });
  await writePlatformAudit(tx, {
    actorUserId: input.actorUserId,
    action: "SCHOOL_SUBSCRIPTION_STARTED",
    entityType: "SchoolSubscription",
    entityId: created.id,
    details: { school: school.name, planCode: plan.code, status, periodEndsAt: currentPeriodEndsAt, ...fitDetails },
  });
  return {
    subscriptionId: created.id,
    message: `${school.name} was put on ${plan.name} (${plan.code}) as ${SUBSCRIPTION_STATUS_LABELS[status].toLowerCase()}, ${period.stateLabel.toLowerCase()}.${fit.sentence ? ` ${fit.sentence}` : ""}`,
    fit,
  };
}

/** The plan a subscription pointed at before it was moved, so the change can name both. */
async function planNameOf(tx: TransactionClient, planId: string): Promise<string | null> {
  const plan = await tx.subscriptionPlan.findUnique({ where: { id: planId }, select: { name: true } });
  return plan?.name ?? null;
}

export type RecordPaymentInput = {
  actorUserId: string;
  schoolId: string;
  amount: unknown;
  method: unknown;
  reference?: unknown;
  coversFrom: unknown;
  coversTo: unknown;
  note?: unknown;
};

/**
 * Record that money arrived.
 *
 * Three decisions are worth stating, because each one is a place a ledger could quietly
 * start lying:
 *
 *   * **the period moves to the later of the two dates, never backwards.** A payment
 *     covering a period that has already run is a payment for the past, and shortening a
 *     school's entitlement because somebody typed an old date would lock a school out for
 *     money it sent.
 *   * **a grace the new period covers is cleared.** It was there while the payment was on
 *     its way; once the period runs past it, keeping it would store a grace earlier than the
 *     period it extends, which the database refuses.
 *   * **a cancelled subscription stays cancelled.** Recording money is not the same decision
 *     as re-opening a school, and the second one belongs to an operator on the subscriptions
 *     screen with the school's history in front of them.
 *
 * The period covered is stated by the operator and never derived by dividing the amount by
 * the monthly figure: a school that paid GH₵4,000 against a GH₵850 plan may have paid five
 * months at a discount, and the arithmetic would say four and a half.
 */
export async function recordSubscriptionPayment(
  tx: TransactionClient,
  input: RecordPaymentInput,
): Promise<{ paymentId: string; number: string; message: string }> {
  const subscription = await tx.schoolSubscription.findUnique({
    where: { schoolId: input.schoolId },
    include: { school: { select: { id: true, name: true } }, plan: { select: { id: true, code: true, name: true } } },
  });
  if (!subscription) {
    throw new SubscriptionActionError(
      "That school has no subscription to record a payment against. Put it on a plan first.",
      409,
      "schoolId",
    );
  }

  const amount = amountOf(input.amount, { field: "amount", max: PAYMENT_AMOUNT_MAX });
  const method = paymentMethodOf(input.method);
  const reference = textOf(input.reference ?? "", { field: "reference", max: PAYMENT_REFERENCE_MAX }) || null;
  const note = textOf(input.note ?? "", { field: "note", max: SUBSCRIPTION_NOTES_MAX }) || null;
  const coversFrom = dateKeyOf(input.coversFrom, "the first day this payment covers");
  const coversTo = dateKeyOf(input.coversTo, "the last day this payment covers");
  if (coversTo < coversFrom) {
    throw new SubscriptionActionError(
      `A payment cannot cover ${shortDate(coversFrom)} to ${shortDate(coversTo)}: the last day is before the first.`,
      400,
      "coversTo",
    );
  }

  // The sequence is the platform's, not the school's: two schools paying in the same year
  // must not both be handed SUB-2026-0001. The year is the one the payment was recorded in,
  // which is the year an accountant looks for it in, not the year it covers.
  const today = accraDateKey();
  const year = Number(today.slice(0, 4));
  const thisYear = await tx.subscriptionPayment.findMany({
    where: { number: { startsWith: `${PAYMENT_NUMBER_PREFIX}-${year}-` } },
    select: { number: true },
  });
  const number = nextPaymentNumber(
    thisYear.map((row) => row.number),
    year,
  );

  const storedPeriodEndsAt = dateKeyFromDate(subscription.currentPeriodEndsAt) ?? today;
  const newPeriodEndsAt = coversTo > storedPeriodEndsAt ? coversTo : storedPeriodEndsAt;
  const storedGraceEndsAt = dateKeyFromDate(subscription.graceEndsAt);
  const graceEndsAt = storedGraceEndsAt !== null && storedGraceEndsAt > newPeriodEndsAt ? storedGraceEndsAt : null;
  const status: SubscriptionStatusValue =
    subscription.status === "TRIAL" || subscription.status === "PAST_DUE" ? "ACTIVE" : subscription.status;

  const payment = await tx.subscriptionPayment.create({
    data: {
      subscriptionId: subscription.id,
      schoolId: subscription.schoolId,
      number,
      amount,
      method,
      reference,
      coversFrom: dateOnlyUtc(coversFrom),
      coversTo: dateOnlyUtc(coversTo),
      note,
      recordedById: input.actorUserId,
    },
  });
  await tx.schoolSubscription.update({
    where: { id: subscription.id },
    data: { status, currentPeriodEndsAt: dateOnlyUtc(newPeriodEndsAt), graceEndsAt: graceEndsAt ? dateOnlyUtc(graceEndsAt) : null },
  });
  await writePlatformAudit(tx, {
    actorUserId: input.actorUserId,
    action: "SUBSCRIPTION_PAYMENT_RECORDED",
    entityType: "SubscriptionPayment",
    entityId: payment.id,
    details: { amount, covers: `${coversFrom} to ${coversTo}`, method, number, school: subscription.school.name, status },
  });

  const moved =
    newPeriodEndsAt === storedPeriodEndsAt
      ? ""
      : ` The period now runs to ${shortDate(newPeriodEndsAt)}; it ran to ${shortDate(storedPeriodEndsAt)}.`;
  const graceCleared =
    storedGraceEndsAt !== null && graceEndsAt === null
      ? ` The grace to ${shortDate(storedGraceEndsAt)} is gone: it was there while this payment was on its way.`
      : "";
  const settled =
    subscription.status === "TRIAL"
      ? ` The trial is over: ${subscription.school.name} is active to ${shortDate(newPeriodEndsAt)}.`
      : subscription.status === "PAST_DUE"
        ? ` It was past due and is active again to ${shortDate(newPeriodEndsAt)}.`
        : "";
  const stillCancelled =
    subscription.status === "CANCELLED"
      ? " The subscription stays cancelled: recording money does not re-open a school, which is a decision to make on the subscriptions screen."
      : "";

  return {
    paymentId: payment.id,
    number,
    message:
      `${formatGhs(amount)} was recorded for ${subscription.school.name} against ${number}, covering ${shortDate(coversFrom)} to ${shortDate(coversTo)}.` +
      `${moved}${graceCleared}${settled}${stillCancelled} Nothing was charged by SchoolDesk: this is the record of money that moved elsewhere.`,
  };
}

// ── The limit a plan actually means ─────────────────────────────────────────────────────

export type PupilCapacity = { planName: string; pupilLimit: number; pupilCount: number };

/**
 * How many pupils a school's plan allows, and how many it has.
 *
 * `null` when the school has no subscription at all. That is a deliberate asymmetry: a
 * missing subscription is the *platform's* omission, and a school must not be locked out of
 * enrolling a child because an operator has not got round to putting it on a plan. A plan
 * that says 600 pupils is a limit; no plan is no limit.
 *
 * Counted on pupils on roll (`status = ACTIVE`), so a pupil marked as having left frees a
 * place — which is the number a headteacher means by "how many pupils we have".
 */
export async function pupilCapacityOf(tx: TransactionClient, schoolId: string): Promise<PupilCapacity | null> {
  const subscription = await tx.schoolSubscription.findUnique({
    where: { schoolId },
    select: { plan: { select: { name: true, pupilLimit: true } } },
  });
  if (!subscription) return null;
  const pupilCount = await tx.student.count({ where: { schoolId, status: "ACTIVE" } });
  return { planName: subscription.plan.name, pupilLimit: subscription.plan.pupilLimit, pupilCount };
}

/**
 * The sentence a school gets when its plan is full.
 *
 * It names the plan, both numbers, and the two ways out — ask the platform to move the
 * school, or mark the pupils who have left — because "limit reached" leaves a headteacher
 * with a pupil standing in the office and nothing to do about it.
 */
export function capacityMessageOf(capacity: PupilCapacity, wanted: number): string {
  const { planName, pupilLimit, pupilCount } = capacity;
  const room = wanted === 1 ? "one more pupil" : `${wanted} more pupils`;
  return (
    `The ${planName} plan allows ${pupilLimit} pupil${pupilLimit === 1 ? "" : "s"} on roll and this school already has ${pupilCount}, ` +
    `so there is no room for ${room}. Ask the platform team to move the school to a larger plan, or mark the pupils who have left.`
  );
}

/** Refuse a write that would take a school past the pupil limit its plan allows. */
export async function assertPlanAllowsPupils(tx: TransactionClient, schoolId: string, wanted = 1): Promise<void> {
  const capacity = await pupilCapacityOf(tx, schoolId);
  if (!capacity) return;
  if (capacity.pupilCount + wanted <= capacity.pupilLimit) return;
  throw new PlanLimitError(capacityMessageOf(capacity, wanted));
}

export type StaffSeatCapacity = { planName: string; staffSeatLimit: number; staffSeatCount: number };

/**
 * How many staff seats a school's plan allows, and how many are filled.
 *
 * `null` when the school has no subscription, for the reason `pupilCapacityOf` gives: a
 * missing subscription is the platform's omission, and a school must not be stopped from
 * hiring because an operator has not got round to putting it on a plan.
 *
 * Counted on memberships that can sign in (`status = ACTIVE`), so pausing an account frees a
 * seat — which is the number the ledger screen shows, and the two have to be the same number
 * or the screen is advertising a limit the write path does not enforce. Invited guardians are
 * not counted: they hold no seat, cannot sign in, and are not staff.
 */
export async function staffSeatCapacityOf(tx: TransactionClient, schoolId: string): Promise<StaffSeatCapacity | null> {
  const subscription = await tx.schoolSubscription.findUnique({
    where: { schoolId },
    select: { plan: { select: { name: true, staffSeatLimit: true } } },
  });
  if (!subscription) return null;
  const staffSeatCount = await tx.schoolMembership.count({ where: { schoolId, status: "ACTIVE" } });
  return { planName: subscription.plan.name, staffSeatLimit: subscription.plan.staffSeatLimit, staffSeatCount };
}

/**
 * The sentence a school gets when its plan's staff seats are full.
 *
 * Same shape as the pupil one, and for the same reason: it names the plan, both numbers, and
 * the two ways out, because "limit reached" leaves a headteacher with a new teacher in the
 * office and nothing to do about it. Pausing is the staff version of marking a pupil as left,
 * and it is a thing the school can do itself from **Staff & classes**.
 */
export function seatCapacityMessageOf(capacity: StaffSeatCapacity, wanted: number): string {
  const { planName, staffSeatLimit, staffSeatCount } = capacity;
  const room = wanted === 1 ? "one more member of staff" : `${wanted} more members of staff`;
  return (
    `The ${planName} plan allows ${staffSeatLimit} staff seat${staffSeatLimit === 1 ? "" : "s"} and this school already has ${staffSeatCount} of them filled, ` +
    `so there is no room for ${room}. Ask the platform team to move the school to a larger plan, or pause the accounts of the staff who have left.`
  );
}

/** Refuse a write that would take a school past the staff-seat limit its plan allows. */
export async function assertPlanAllowsStaffSeats(tx: TransactionClient, schoolId: string, wanted = 1): Promise<void> {
  const capacity = await staffSeatCapacityOf(tx, schoolId);
  if (!capacity) return;
  if (capacity.staffSeatCount + wanted <= capacity.staffSeatLimit) return;
  throw new PlanLimitError(seatCapacityMessageOf(capacity, wanted));
}

// ── What this deployment is configured to do ────────────────────────────────────────────

/**
 * Whether each provider exists, and never what it is.
 *
 * Booleans and three short labels, nothing else. An operator asking "are messages actually
 * going out?" needs a yes or no; a screen that echoed `NOTIFICATION_WEBHOOK_SECRET` or a
 * connection string would be a credential in a browser, and the answer to the question does
 * not need one.
 */
export function deploymentFacts(env: NodeJS.ProcessEnv = process.env) {
  const configured = (value: string | undefined) => (value ?? "").trim() !== "";
  const webhookNamed = (env.NOTIFICATION_PROVIDER ?? "").trim().toLowerCase() === "webhook";
  const webhookReady = webhookNamed && configured(env.NOTIFICATION_WEBHOOK_URL) && configured(env.NOTIFICATION_WEBHOOK_SECRET);
  return {
    notificationProvider: webhookReady ? ("webhook" as const) : ("record-only" as const),
    webhookSigned: webhookReady,
    passwordResetBaseUrl: configured(env.PASSWORD_RESET_BASE_URL) || configured(env.AUTH_URL),
    smsProvider: configured(env.SMS_PROVIDER) || configured(env.SMS_API_KEY),
    whatsappConfigured: configured(env.WHATSAPP_PROVIDER) || configured(env.WHATSAPP_TOKEN),
    paymentProvider: configured(env.PAYMENT_PROVIDER) || configured(env.PAYMENT_API_KEY),
    storageProvider: configured(env.STORAGE_PROVIDER) || configured(env.BLOB_READ_WRITE_TOKEN) ? ("external" as const) : ("database" as const),
    demoSeedArmed: (env.ALLOW_DEMO_SEED ?? "").trim().toLowerCase() === "true" || configured(env.DEMO_RESEED),
    authUrl: configured(env.AUTH_URL),
  };
}

// ── The four settings ───────────────────────────────────────────────────────────────────

export type PlatformSettingsView = PublicPlatformSettings & {
  /** What is actually stored for the switch, so a value this screen did not write can be reported. */
  storedOpenValue: string | null;
  /** Whether that value is one of the two this screen writes. */
  openValueRecognised: boolean;
  rows: Array<{
    key: PlatformSettingKey;
    label: string;
    value: string;
    help: string;
    storedAtLabel: string | null;
    updatedBy: string | null;
  }>;
  deployment: ReturnType<typeof deploymentFacts>;
};

/**
 * The four settings in the words the screen uses for them.
 *
 * Exported because a refusal has to name the field the operator got wrong, and a key is not a
 * name anybody reads: "Check the REGISTRATION_NOTICE" is a sentence about a column, while
 * "Check the notice on the registration screen" is a sentence about the form in front of them.
 */
export const PLATFORM_SETTING_LABELS: Record<PlatformSettingKey, string> = {
  REGISTRATION_OPEN: "Public registration",
  REGISTRATION_NOTICE: "Notice on the registration screen",
  SUPPORT_EMAIL: "Support email",
  SUPPORT_PHONE: "Support phone",
};

/** The settings screen's own read: the four values, who last touched them, and the facts. */
export async function getPlatformSettings(tx: TransactionClient): Promise<PlatformSettingsView> {
  const rows = await tx.platformSetting.findMany({
    include: { updatedBy: { select: { fullName: true, email: true } } },
    orderBy: { key: "asc" },
  });
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const valueOf = (key: PlatformSettingKey) => byKey.get(key)?.value ?? "";
  const storedOpenValue = byKey.get("REGISTRATION_OPEN")?.value ?? null;
  const supportEmail = valueOf("SUPPORT_EMAIL");
  const supportPhone = valueOf("SUPPORT_PHONE");
  return {
    registrationOpen: registrationOpenOf(storedOpenValue),
    storedOpenValue,
    // An unrecognised value is read as open, and said so out loud rather than quietly
    // replaced: the screen reports it, the operator saves the form, and only then is it one
    // of the two words this product writes.
    openValueRecognised: storedOpenValue === null || ["true", "false"].includes(storedOpenValue.trim().toLowerCase()),
    notice: valueOf("REGISTRATION_NOTICE"),
    supportEmail,
    supportPhone,
    supportLine: supportLineOf({ supportEmail, supportPhone }),
    rows: PLATFORM_SETTING_KEYS.map((key) => ({
      key,
      label: PLATFORM_SETTING_LABELS[key],
      value: valueOf(key),
      help: PLATFORM_SETTING_HELP[key],
      storedAtLabel: byKey.get(key)
        ? formatGhanaDate(byKey.get(key)!.updatedAt, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
        : null,
      updatedBy: byKey.get(key)?.updatedBy ? (byKey.get(key)!.updatedBy!.fullName ?? byKey.get(key)!.updatedBy!.email ?? null) : null,
    })),
    deployment: deploymentFacts(),
  };
}

/**
 * Save the settings somebody sent, one upsert per key.
 *
 * Per key rather than one write of all four, so that a key nobody mentioned keeps the
 * `updatedById` and `updatedAt` of the person who really last changed it. "Last saved by
 * Kwame" is only worth showing if it is true of the row being pointed at.
 */
export async function updatePlatformSettings(
  tx: TransactionClient,
  input: { actorUserId: string; values: Record<string, unknown> },
): Promise<{ message: string; registrationOpen: boolean }> {
  const stored = new Map(
    (await tx.platformSetting.findMany({ select: { key: true, value: true } })).map((row) => [row.key as PlatformSettingKey, row.value]),
  );

  const writes: Array<{ key: PlatformSettingKey; value: string }> = [];
  for (const key of PLATFORM_SETTING_KEYS) {
    if (!(key in input.values) || input.values[key] === undefined) continue;
    writes.push({ key, value: settingValueOf(key, input.values[key]) });
  }

  const changes: string[] = [];
  for (const write of writes) {
    const before = stored.get(write.key) ?? "";
    if (before === write.value) continue;
    changes.push(settingChangeSentence(write.key, before, write.value));
  }
  if (changes.length === 0) {
    throw new SubscriptionActionError("Nothing to save: the settings already say that.", 409, "settings");
  }

  for (const write of writes) {
    await tx.platformSetting.upsert({
      where: { key: write.key },
      create: { key: write.key, value: write.value, updatedById: input.actorUserId },
      update: { value: write.value, updatedById: input.actorUserId },
    });
  }
  await writePlatformAudit(tx, {
    actorUserId: input.actorUserId,
    action: "PLATFORM_SETTINGS_UPDATED",
    entityType: "PlatformSetting",
    entityId: null,
    details: { keys: writes.map((write) => write.key).join(","), changes: changes.join("; ").slice(0, 500) },
  });

  const openNow = registrationOpenOf(writes.find((write) => write.key === "REGISTRATION_OPEN")?.value ?? stored.get("REGISTRATION_OPEN"));
  return {
    message: `Platform settings saved: ${changes.join(", ")}.${
      openNow ? "" : " Public registration is now closed, so the registration screen says so and the API refuses a new school."
    }`,
    registrationOpen: openNow,
  };
}

/** One setting's change, in the words the activity log and the reply both use. */
function settingChangeSentence(key: PlatformSettingKey, before: string, after: string): string {
  const quoted = (value: string) => (value.trim() === "" ? "not set" : `“${value.trim()}”`);
  switch (key) {
    case "REGISTRATION_OPEN":
      return `public registration ${registrationOpenOf(before) ? "open" : "closed"} → ${registrationOpenOf(after) ? "open" : "closed"}`;
    case "REGISTRATION_NOTICE":
      return `notice on the registration screen ${quoted(before)} → ${quoted(after)}`;
    case "SUPPORT_EMAIL":
      return `support email ${quoted(before)} → ${quoted(after)}`;
    case "SUPPORT_PHONE":
      return `support phone ${before.trim() === "" ? "not set" : spokenPhoneOf(before)} → ${after.trim() === "" ? "not set" : spokenPhoneOf(after)}`;
  }
}

// ── What a school gets when it registers itself ─────────────────────────────────────────

/**
 * The plan a newly registered school starts on, and the trial it gets.
 *
 * The first active plan in catalogue order, then by age — an ordering rather than a flag, so
 * two plans cannot both claim to be the default and turning one off is enough to change the
 * answer. `null` when the platform has no active plan at all, which is a real state rather
 * than an error: registration still works, and the school simply has no subscription until
 * somebody puts it on one.
 */
export async function planForNewSchool(tx: TransactionClient): Promise<StoredPlan | null> {
  return tx.subscriptionPlan.findFirst({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Give a school that has just registered itself its first subscription.
 *
 * Called inside the registration transaction, where the caller has no account yet and the
 * row-level security admits exactly one write: a trial, for the school being registered.
 * The audit row is written with no actor because there is nobody to name — the school
 * registered itself — and `source: "registration"` says where the change came from, so an
 * operator reading the log can tell it from a plan somebody chose for the school later.
 *
 * Returns `null` when the catalogue has no active plan. That is not a failure and must not
 * become one: refusing to register a school because the platform has not priced a plan yet
 * would be the platform's gap closing a school's door.
 */
export async function subscribeNewSchool(
  tx: TransactionClient,
  input: { schoolId: string; schoolName: string },
): Promise<{ planName: string; trialDays: number } | null> {
  const plan = await planForNewSchool(tx);
  if (!plan) return null;

  const today = accraDateKey();
  const periodEndsAt = shiftDays(today, plan.trialDays);
  const created = await tx.schoolSubscription.create({
    data: {
      schoolId: input.schoolId,
      planId: plan.id,
      status: "TRIAL",
      startedAt: dateOnlyUtc(today),
      currentPeriodEndsAt: dateOnlyUtc(periodEndsAt),
      graceEndsAt: null,
      notes: null,
      createdById: null,
    },
  });
  await writePlatformAudit(tx, {
    actorUserId: null,
    action: "SCHOOL_SUBSCRIPTION_STARTED",
    entityType: "SchoolSubscription",
    entityId: created.id,
    source: "registration",
    details: {
      school: input.schoolName,
      planCode: plan.code,
      status: "TRIAL",
      trialDays: plan.trialDays,
      periodEndsAt,
    },
  });

  return { planName: plan.name, trialDays: plan.trialDays };
}
