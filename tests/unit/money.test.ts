import { describe, expect, it } from "vitest";
import { GHS_AMOUNT_PATTERN, ghsCentsToDecimal, MAX_GHS_CENTS, parseGhsCents } from "@/lib/money";

describe("Ghana cedi decimal arithmetic", () => {
  it("parses and formats decimal amounts without floating-point rounding", () => {
    expect(parseGhsCents("1200")).toBe(120000n);
    expect(parseGhsCents("0.5")).toBe(50n);
    expect(parseGhsCents("0.09")).toBe(9n);
    expect(ghsCentsToDecimal(120050n)).toBe("1200.50");
    expect(ghsCentsToDecimal(-5n)).toBe("-0.05");
  });

  it("bounds accepted invoice/payment inputs to the database precision", () => {
    expect(GHS_AMOUNT_PATTERN.test("9999999999.99")).toBe(true);
    expect(GHS_AMOUNT_PATTERN.test("10000000000.00")).toBe(false);
    expect(GHS_AMOUNT_PATTERN.test("01.00")).toBe(true);
    expect(parseGhsCents("01.00")).toBe(100n);
    expect(parseGhsCents("9999999999.99")).toBe(MAX_GHS_CENTS);
  });

  it("rejects signs, exponent notation, and more than two decimal places", () => {
    expect(() => parseGhsCents("-1.00")).toThrow();
    expect(() => parseGhsCents("1e3")).toThrow();
    expect(() => parseGhsCents("1.001")).toThrow();
  });
});
