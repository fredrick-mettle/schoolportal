export const ASSESSMENT_MARK_PATTERN = /^(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/;
export const MAX_ASSESSMENT_MARK_HUNDREDTHS = 100_000n;

/** Parse a mark into exact hundredths; scores are never compared as floating-point numbers. */
export function parseAssessmentMark(value: string) {
  const normalized = value.trim();
  if (!ASSESSMENT_MARK_PATTERN.test(normalized)) {
    throw new Error("Enter a non-negative mark with up to two decimal places.");
  }
  const [whole = "0", fraction = ""] = normalized.split(".");
  const hundredths = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  if (hundredths > MAX_ASSESSMENT_MARK_HUNDREDTHS) {
    throw new Error("Assessment marks cannot be greater than 1,000.");
  }
  return hundredths;
}

export function assessmentMarkToDecimal(hundredths: bigint) {
  if (hundredths < 0n || hundredths > MAX_ASSESSMENT_MARK_HUNDREDTHS) {
    throw new Error("Assessment mark is outside the supported range.");
  }
  const whole = hundredths / 100n;
  const fraction = (hundredths % 100n).toString().padStart(2, "0");
  return `${whole}.${fraction}`;
}
