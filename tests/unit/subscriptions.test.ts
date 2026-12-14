import { describe, expect, it } from "vitest";
import {
  MAX_SUBSCRIPTION_ROWS,
  PAYMENT_NUMBER_PREFIX,
  PLATFORM_SETTING_HELP,
  PLATFORM_SETTING_KEYS,
  PLAN_AMOUNT_MAX,
  PLAN_CODE_MAX,
  PLAN_NAME_MAX,
  SUBSCRIPTION_PAYMENT_METHOD_LABELS,
  SUBSCRIPTION_STATUS_LABELS,
  amountOf,
  capacityMessageOf,
  monthlyAmountOf,
  dateKeyFromDate,
  dateKeyOf,
  nextPaymentNumber,
  periodOf,
  planChangesOf,
  planCodeOf,
  planFieldsOf,
  planFitOf,
  registrationOpenOf,
  seatCapacityMessageOf,
  settingValueOf,
  supportLineOf,
  textOf,
  wholeNumberOf,
} from "@/server/services/subscriptions";
import { SubscriptionActionError } from "@/server/services/subscriptions";

/**
 * The rules that decide what a school is entitled to, and the words they are refused in.
 *
 * Pinned here rather than only through the routes because these are the answers an operator
 * reads before saving, and because three of them are the difference between a ledger and a
 * list of numbers: a period that has gone by is *computed* rather than stored, a payment
 * number is a sequence nobody else can be handed, and a trial is not counted as money owed.
 *
 * Nothing in this file touches a database. The service it tests is imported by two client
 * components, so it is bundled for a browser, and a test that needed `pg` to run would be a
 * test of the wrong thing.
 */

/** A refusal's message and the status it arrives with, in one assertion. */
function refusalOf(run: () => unknown): { message: string; status: number } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SubscriptionActionError);
    const actionError = error as SubscriptionActionError;
    return { message: actionError.message, status: actionError.status };
  }
  throw new Error("expected a refusal and got a result");
}

describe("subscription vocabulary", () => {
  it("calls the statuses what an operator says out loud", () => {
    expect(SUBSCRIPTION_STATUS_LABELS.TRIAL).toBe("Trial");
    expect(SUBSCRIPTION_STATUS_LABELS.ACTIVE).toBe("Active");
    expect(SUBSCRIPTION_STATUS_LABELS.PAST_DUE).toBe("Past due");
    expect(SUBSCRIPTION_STATUS_LABELS.CANCELLED).toBe("Cancelled");
    expect(SUBSCRIPTION_PAYMENT_METHOD_LABELS.MOBILE_MONEY).toBe("Mobile money");
    expect(SUBSCRIPTION_PAYMENT_METHOD_LABELS.BANK_TRANSFER).toBe("Bank transfer");
  });

  it("explains each setting by what happens somewhere else, not by its column", () => {
    expect(PLATFORM_SETTING_KEYS).toEqual(["REGISTRATION_OPEN", "REGISTRATION_NOTICE", "SUPPORT_EMAIL", "SUPPORT_PHONE"]);
    for (const key of PLATFORM_SETTING_KEYS) {
      expect(PLATFORM_SETTING_HELP[key].length).toBeGreaterThan(20);
      expect(PLATFORM_SETTING_HELP[key]).not.toMatch(/column|enum|key|value/i);
    }
    // The help for the switch talks about registration. It must not read as an instruction
    // to register, which is the other thing a sentence containing "register" can be.
    expect(PLATFORM_SETTING_HELP.REGISTRATION_OPEN).toMatch(/registration/i);
    expect(PLATFORM_SETTING_HELP.REGISTRATION_OPEN).not.toMatch(/register\b/i);
  });

  it("keeps its ceilings where the migration's CHECK constraints keep them", () => {
    expect(PLAN_CODE_MAX).toBe(24);
    expect(PLAN_NAME_MAX).toBe(80);
    expect(PLAN_AMOUNT_MAX).toBe(100_000);
    expect(MAX_SUBSCRIPTION_ROWS).toBe(500);
    expect(PAYMENT_NUMBER_PREFIX).toBe("SUB");
  });
});

describe("periodOf", () => {
  it("counts the days a subscription has left, and says one day as one day", () => {
    expect(periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2027-03-01", today: "2026-12-01" }).stateLabel).toBe("90 days left");
    expect(periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2026-12-02", today: "2026-12-01" }).stateLabel).toBe("1 day left");
    expect(periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2026-12-01", today: "2026-12-01" }).stateLabel).toBe("Period ends today");
  });

  it("counts a period that has gone by instead of storing a status for it", () => {
    const period = periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2026-11-01", today: "2026-12-01" });
    expect(period.stateLabel).toBe("Period ended 30 days ago");
    expect(period.isLapsed).toBe(true);
    expect(period.daysRemaining).toBe(-30);
  });

  it("reads a grace as a grace only while it is what is holding the period open", () => {
    // The period has gone by and the grace has not: this is the only moment "in grace" is
    // true, and the only moment the date that extends the entitlement is worth naming.
    const inGrace = periodOf({ status: "PAST_DUE", currentPeriodEndsAt: "2027-03-01", graceEndsAt: "2027-03-15", today: "2027-03-05" });
    expect(inGrace.isInGrace).toBe(true);
    expect(inGrace.isLapsed).toBe(false);
    expect(inGrace.stateLabel).toBe("10 days left (in grace until 15 Mar 2027)");
    expect(inGrace.effectiveEndsAt).toBe("2027-03-15");

    // Before the period ends the grace changes nothing anybody would say out loud.
    const early = periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2027-03-01", graceEndsAt: "2027-03-15", today: "2026-12-01" });
    expect(early.isInGrace).toBe(false);
    expect(early.stateLabel).toBe("90 days left");
  });

  it("ignores a grace that does not extend the period, and one that has gone by", () => {
    // A grace earlier than its period is a second, earlier end date; the database refuses
    // to store one and the read refuses to believe one.
    const backwards = periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2027-03-15", graceEndsAt: "2027-03-01", today: "2026-12-01" });
    expect(backwards.effectiveEndsAt).toBe("2027-03-15");
    expect(backwards.isInGrace).toBe(false);

    const gone = periodOf({ status: "ACTIVE", currentPeriodEndsAt: "2027-03-01", graceEndsAt: "2027-03-15", today: "2027-03-20" });
    expect(gone.isLapsed).toBe(true);
    expect(gone.isInGrace).toBe(false);
    expect(gone.stateLabel).toBe("Period ended 5 days ago");
  });

  it("says a cancelled subscription is cancelled whatever its dates do", () => {
    const cancelled = periodOf({ status: "CANCELLED", currentPeriodEndsAt: "2027-12-01", graceEndsAt: "2028-01-01", today: "2026-12-01" });
    expect(cancelled.stateLabel).toBe("Cancelled");
    expect(cancelled.isInGrace).toBe(false);
  });
});

describe("nextPaymentNumber", () => {
  it("follows the highest number stored for that year", () => {
    expect(nextPaymentNumber(["SUB-2026-0001", "SUB-2026-0007"], 2026)).toBe("SUB-2026-0008");
    expect(nextPaymentNumber([], 2026)).toBe("SUB-2026-0001");
    expect(nextPaymentNumber(["SUB-2026-0009"], 2026)).toBe("SUB-2026-0010");
  });

  it("ignores numbers from another year and numbers of another shape", () => {
    // A legacy receipt number in the table must not become this year's sequence, and last
    // year's 0042 must not become this year's 0043.
    expect(nextPaymentNumber(["SUB-2025-0042", "RCP-2026-0009", "INV-42", ""], 2026)).toBe("SUB-2026-0001");
  });
});

describe("amountOf", () => {
  it("reads the three ways a form sends one amount", () => {
    expect(amountOf("1,200.00", { field: "amount", max: 10_000_000 })).toBe("1200.00");
    expect(amountOf(1200, { field: "amount", max: 10_000_000 })).toBe("1200.00");
    expect(amountOf("1200.5", { field: "amount", max: 10_000_000 })).toBe("1200.50");
  });

  it("refuses a negative as the refund it is, and says why this ledger has none", () => {
    const refusal = refusalOf(() => amountOf("-150", { field: "amount", max: 10_000_000 }));
    expect(refusal.status).toBe(400);
    expect(refusal.message).toBe("Amount has to be more than zero. A refund is not a payment, and this ledger records payments.");
  });

  it("refuses nothing, three decimal places, words and a ceiling", () => {
    expect(refusalOf(() => amountOf("0", { field: "amount", max: 10_000_000 })).message).toMatch(/has to be more than zero/);
    expect(refusalOf(() => amountOf("12.345", { field: "amount", max: 10_000_000 })).message).toMatch(/at most two decimal places/);
    expect(refusalOf(() => amountOf("twelve", { field: "amount", max: 10_000_000 })).message).toMatch(/at most two decimal places/);
    expect(refusalOf(() => amountOf("", { field: "amount", max: 10_000_000 })).message).toMatch(/at most two decimal places/);
    const over = refusalOf(() => amountOf("10000001", { field: "amount", max: 10_000_000 }));
    expect(over.message).toBe("Amount cannot be more than GH₵10,000,000.00.");
  });

  it("lets a plan be free without letting it be negative", () => {
    // A form that leaves the amount blank is a plan nobody is charged for, which is an
    // arrangement the platform really makes; a payment of nothing is not.
    expect(monthlyAmountOf(undefined)).toBe("0.00");
    expect(monthlyAmountOf("")).toBe("0.00");
    expect(amountOf("0", { field: "monthly amount", max: PLAN_AMOUNT_MAX, allowZero: true })).toBe("0.00");
    expect(refusalOf(() => amountOf("-1", { field: "monthly amount", max: PLAN_AMOUNT_MAX, allowZero: true })).message).toBe(
      "Monthly amount cannot be a negative amount.",
    );
  });
});

describe("planFieldsOf", () => {
  it("stores a code in the one shape it is quoted in", () => {
    expect(planCodeOf(" standard ")).toBe("STANDARD");
    expect(planCodeOf("sub_plan-2")).toBe("SUB_PLAN-2");
    expect(refusalOf(() => planCodeOf("-leading")).message).toMatch(/starts with a letter or number/);
    expect(refusalOf(() => planCodeOf("has a space")).message).toMatch(/hyphens or underscores/);
  });

  it("refuses a code that is too long with the sentence about length, not about shape", () => {
    // `textOf` runs first, so an over-long code is told it is over-long rather than being
    // told it has the wrong characters in it — the mistake the operator can see.
    expect(refusalOf(() => planCodeOf("A".repeat(PLAN_CODE_MAX + 1))).message).toBe(`Plan code is ${PLAN_CODE_MAX} characters or fewer.`);
    expect(refusalOf(() => planCodeOf("A")).message).toBe("Plan code is at least 2 characters.");
    expect(refusalOf(() => planCodeOf("")).message).toBe("Enter the plan code.");
  });

  it("reads a whole plan, defaults a trial and an order nobody mentioned, and bounds the rest", () => {
    const fields = planFieldsOf({ code: "standard", name: " Standard ", pupilLimit: "600", staffSeatLimit: 10, monthlyAmount: "850" });
    expect(fields).toEqual({
      code: "STANDARD",
      name: "Standard",
      description: null,
      monthlyAmount: "850.00",
      pupilLimit: 600,
      staffSeatLimit: 10,
      trialDays: 30,
      sortOrder: 0,
    });
    expect(refusalOf(() => planFieldsOf({ ...fields, pupilLimit: 0 })).message).toBe("Pupil limit has to be between 1 and 100000.");
    expect(refusalOf(() => planFieldsOf({ ...fields, staffSeatLimit: "ten" })).message).toBe("Staff seat limit has to be a whole number.");
    expect(refusalOf(() => planFieldsOf({ ...fields, trialDays: 400 })).message).toBe("Trial length has to be between 0 and 365.");
    expect(refusalOf(() => planFieldsOf({ ...fields, name: "" })).message).toBe("Enter the name.");
    expect(refusalOf(() => wholeNumberOf("1.5", { field: "sort order", min: 0, max: 999 })).message).toBe("Sort order has to be a whole number.");
    expect(refusalOf(() => textOf("x".repeat(301), { field: "notes", max: 300 })).message).toBe("Notes is 300 characters or fewer.");
  });
});

describe("planChangesOf", () => {
  const before = {
    ...planFieldsOf({ code: "STANDARD", name: "Standard", pupilLimit: 600, staffSeatLimit: 10, monthlyAmount: "850" }),
    isActive: true,
  };

  it("names every field that moved, in the words the screen quotes back", () => {
    expect(planChangesOf(before, { ...before, name: "Standard Plus" })).toEqual(["name “Standard” → “Standard Plus”"]);
    expect(planChangesOf(before, { ...before, monthlyAmount: "900.00" })).toEqual(["monthly amount GH₵850.00 → GH₵900.00"]);
    expect(planChangesOf(before, { ...before, isActive: false })).toEqual(["availability active → deactivated"]);
    expect(planChangesOf(before, { ...before, pupilLimit: 900, sortOrder: 2 })).toEqual(["pupil limit 600 → 900", "order 0 → 2"]);
  });

  it("says nothing when nothing moved, which is why the write is refused instead", () => {
    expect(planChangesOf(before, { ...before })).toEqual([]);
    // A description of only spaces is no description at all, so clearing one that was empty
    // is not a change either. The comparison is of parsed fields, which is what the write
    // path hands it: `planFieldsOf` turns spaces into nothing before anything is compared.
    expect(planChangesOf(before, planFieldsOf({ ...before, description: "   " }))).toEqual([]);
  });
});

describe("dateKeyOf", () => {
  it("refuses a day that does not exist, and a shape that is not a day", () => {
    expect(dateKeyOf("2027-03-01", "the start date")).toBe("2027-03-01");
    expect(refusalOf(() => dateKeyOf("2027-02-30", "the start date")).message).toBe("The start date is not a day that exists: 2027-02-30.");
    // A leap day that exists is a day, and the check is the calendar's rather than a guess.
    expect(dateKeyOf("2028-02-29", "the start date")).toBe("2028-02-29");
    expect(refusalOf(() => dateKeyOf("2027-02-29", "the start date")).message).toMatch(/not a day that exists/);
    expect(refusalOf(() => dateKeyOf("01/03/2027", "the grace date")).message).toBe("Choose the grace date, as YYYY-MM-DD.");
    expect(refusalOf(() => dateKeyOf(undefined, "the grace date")).message).toBe("Choose the grace date, as YYYY-MM-DD.");
  });

  it("reads a stored DATE back as the key it was written with", () => {
    expect(dateKeyFromDate(new Date("2027-03-01T00:00:00.000Z"))).toBe("2027-03-01");
    expect(dateKeyFromDate(null)).toBeNull();
    expect(dateKeyFromDate(undefined)).toBeNull();
  });
});

describe("registration and support", () => {
  it("reads registration as open unless somebody plainly closed it", () => {
    expect(registrationOpenOf(null)).toBe(true);
    expect(registrationOpenOf("")).toBe(true);
    expect(registrationOpenOf("perhaps")).toBe(true);
    for (const closed of ["false", "FALSE", " no ", "off", "0"]) expect(registrationOpenOf(closed)).toBe(false);
  });

  it("accepts the boolean a checkbox posts and the word a hand-posted form sends", () => {
    expect(settingValueOf("REGISTRATION_OPEN", true)).toBe("true");
    expect(settingValueOf("REGISTRATION_OPEN", false)).toBe("false");
    expect(settingValueOf("REGISTRATION_OPEN", "off")).toBe("false");
    expect(refusalOf(() => settingValueOf("REGISTRATION_OPEN", "perhaps")).message).toBe(
      'Registration is either open or closed. Store "true" or "false".',
    );
    // An empty switch is not an answer, even though an empty *stored* value reads as open:
    // a row nobody wrote is a default, while a form posted with nothing in it is somebody
    // not answering the question.
    expect(refusalOf(() => settingValueOf("REGISTRATION_OPEN", "")).message).toBe(
      'Registration is either open or closed. Store "true" or "false".',
    );
  });

  it("normalises a support number and refuses an address nobody could write to", () => {
    expect(settingValueOf("SUPPORT_PHONE", "0302 000 000")).toBe("+233302000000");
    expect(settingValueOf("SUPPORT_PHONE", "+233 302 000 000")).toBe("+233302000000");
    expect(settingValueOf("SUPPORT_PHONE", "")).toBe("");
    expect(refusalOf(() => settingValueOf("SUPPORT_PHONE", "12345")).message).toBe("Enter a valid Ghana phone number, for example 024 123 4567.");
    expect(settingValueOf("SUPPORT_EMAIL", " Support@Example.COM ")).toBe("support@example.com");
    expect(refusalOf(() => settingValueOf("SUPPORT_EMAIL", "not-an-address")).message).toBe("That is not an email address a school could write to.");
  });

  it("builds the one line that tells a turned-away school who to reach", () => {
    expect(supportLineOf({ supportEmail: "support@example.com", supportPhone: "+233302000000" })).toBe(
      "email support@example.com or call 0302 000 000",
    );
    expect(supportLineOf({ supportEmail: "support@example.com", supportPhone: "" })).toBe("email support@example.com");
    expect(supportLineOf({ supportEmail: "", supportPhone: "+233244123987" })).toBe("call 0244 123 987");
    expect(supportLineOf({ supportEmail: "", supportPhone: "" })).toBeNull();
  });
});

describe("capacityMessageOf", () => {
  it("names the plan, both numbers, and the two ways out", () => {
    expect(capacityMessageOf({ planName: "Standard", pupilLimit: 600, pupilCount: 600 }, 1)).toBe(
      "The Standard plan allows 600 pupils on roll and this school already has 600, so there is no room for one more pupil. " +
        "Ask the platform team to move the school to a larger plan, or mark the pupils who have left.",
    );
    expect(capacityMessageOf({ planName: "Starter", pupilLimit: 1, pupilCount: 1 }, 24)).toMatch(/allows 1 pupil on roll/);
    expect(capacityMessageOf({ planName: "Starter", pupilLimit: 20, pupilCount: 18 }, 5)).toMatch(/no room for 5 more pupils/);
  });
});

describe("seatCapacityMessageOf", () => {
  it("names the plan, both numbers, and the two ways out", () => {
    expect(seatCapacityMessageOf({ planName: "Standard", staffSeatLimit: 10, staffSeatCount: 10 }, 1)).toBe(
      "The Standard plan allows 10 staff seats and this school already has 10 of them filled, so there is no room for one more member of staff. " +
        "Ask the platform team to move the school to a larger plan, or pause the accounts of the staff who have left.",
    );
    // One seat reads as one seat, not as "1 staff seats".
    expect(seatCapacityMessageOf({ planName: "Starter", staffSeatLimit: 1, staffSeatCount: 1 }, 1)).toMatch(/allows 1 staff seat and/);
    expect(seatCapacityMessageOf({ planName: "Starter", staffSeatLimit: 1, staffSeatCount: 1 }, 3)).toMatch(/no room for 3 more members of staff/);
  });
});

/**
 * Whether a school fits the plan it is on, or is being given.
 *
 * One function answers this in four places — the hand-move that creates the mismatch, the
 * platform's directory, the platform's ledger before the click, and the school's own screen
 * afterwards — so the wording is pinned here once rather than tested four times over and
 * left free to drift between them.
 */
describe("planFitOf", () => {
  const school = { schoolName: "Akosoa Model Basic School", planName: "Standard" };

  it("says nothing at all when the school fits", () => {
    // `null` rather than an empty string: three of the four places this is read decide
    // whether to render a warning at all, and a blank string is a warning with no words in it.
    expect(planFitOf({ ...school, pupilCount: 24, pupilLimit: 600, seatCount: 4, seatLimit: 10 })).toEqual({
      pupilCount: 24,
      pupilLimit: 600,
      seatCount: 4,
      seatLimit: 10,
      pupilsOver: 0,
      seatsOver: 0,
      fits: true,
      sentence: null,
    });
  });

  it("counts a school exactly at its limit as fitting, because it is", () => {
    expect(planFitOf({ ...school, pupilCount: 600, pupilLimit: 600, seatCount: 10, seatLimit: 10 }).fits).toBe(true);
  });

  it("names the school, the plan, both numbers, and who can put it right", () => {
    const fit = planFitOf({ ...school, pupilCount: 27, pupilLimit: 20, seatCount: 4, seatLimit: 10 });
    expect(fit.pupilsOver).toBe(7);
    expect(fit.seatsOver).toBe(0);
    expect(fit.fits).toBe(false);
    expect(fit.sentence).toBe(
      "Akosoa Model Basic School does not fit Standard: 27 active pupils where the plan allows 20. " +
        "Nothing is locked out by this, so raise the plan's limits or move the school to a plan that fits.",
    );
  });

  it("names both counts when the school is over on both", () => {
    const fit = planFitOf({ ...school, pupilCount: 601, pupilLimit: 600, seatCount: 12, seatLimit: 10 });
    expect(fit.pupilsOver).toBe(1);
    expect(fit.seatsOver).toBe(2);
    expect(fit.sentence).toMatch(/601 active pupils where the plan allows 600, and 12 active staff where the plan allows 10/);
  });

  it("says the seats are over when only the seats are", () => {
    const fit = planFitOf({ ...school, pupilCount: 3, pupilLimit: 600, seatCount: 11, seatLimit: 10 });
    expect(fit.pupilsOver).toBe(0);
    expect(fit.sentence).toMatch(/11 active staff where the plan allows 10/);
    expect(fit.sentence).not.toMatch(/pupils where the plan allows/);
  });

  it("never reports a negative overflow, however far under the school is", () => {
    // The overflow is what a screen shows next to "0 more"; a negative one would read as a
    // count of pupils the school is short of rather than of places it has left.
    const fit = planFitOf({ ...school, pupilCount: 0, pupilLimit: 600, seatCount: 0, seatLimit: 10 });
    expect(fit.pupilsOver).toBe(0);
    expect(fit.seatsOver).toBe(0);
    expect(fit.fits).toBe(true);
  });

  it("never says a school is locked out, because it is not", () => {
    // The standing rule this deployment runs on: nothing is charged, and a subscription is the
    // platform's business, so being over one is the platform's omission to put right rather
    // than a reason to stop a headteacher recording a payment they took.
    const fit = planFitOf({ ...school, pupilCount: 900, pupilLimit: 20, seatCount: 40, seatLimit: 10 });
    expect(fit.sentence).toMatch(/Nothing is locked out/);
    expect(fit.sentence).not.toMatch(/suspend|locked out of|cannot sign in/i);
  });

  it("writes large pupil numbers the way the rest of the product writes them", () => {
    expect(planFitOf({ ...school, pupilCount: 12500, pupilLimit: 12000, seatCount: 1, seatLimit: 10 }).sentence).toMatch(
      /12,500 active pupils where the plan allows 12,000/,
    );
  });
});
