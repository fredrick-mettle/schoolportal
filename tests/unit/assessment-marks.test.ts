import { describe, expect, it } from "vitest";
import { assessmentMarkToDecimal, parseAssessmentMark } from "@/lib/assessment-marks";

describe("assessment mark arithmetic", () => {
  it("parses and formats marks exactly to two decimal places", () => {
    expect(parseAssessmentMark("12.30")).toBe(1230n);
    expect(parseAssessmentMark("0.1")).toBe(10n);
    expect(assessmentMarkToDecimal(parseAssessmentMark("75"))).toBe("75.00");
    expect(assessmentMarkToDecimal(parseAssessmentMark("0.05"))).toBe("0.05");
  });

  it("accepts zero and the supported upper boundary", () => {
    expect(parseAssessmentMark("0")).toBe(0n);
    expect(parseAssessmentMark("1000.00")).toBe(100000n);
  });

  it.each(["-1", "+2", "1.234", "1e2", "1,000", "1000.01", "", "  "])("rejects invalid mark %j", (value) => {
    expect(() => parseAssessmentMark(value)).toThrow();
  });

  it("rejects invalid values when converting back to decimals", () => {
    expect(() => assessmentMarkToDecimal(-1n)).toThrow();
    expect(() => assessmentMarkToDecimal(100001n)).toThrow();
  });
});
