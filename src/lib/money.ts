export const GHS_AMOUNT_PATTERN = /^\d{1,10}(?:\.\d{1,2})?$/;
export const MAX_GHS_CENTS = 999_999_999_999n;

/** Parse a decimal GHS amount without using floating-point arithmetic. */
export function parseGhsCents(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw new Error("Amount must be a non-negative decimal with at most two decimal places.");
  }
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

export function ghsCentsToDecimal(cents: bigint) {
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, "0");
  return `${sign}${whole}.${fraction}`;
}
