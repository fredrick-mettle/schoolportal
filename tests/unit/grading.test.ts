import { describe, expect, it } from "vitest";
import {
  calculateAssessmentGrade,
  calculateEqualWeightTermResult,
  formatGradePercent,
  parseMinimumGradePercent,
  type GradeBand,
} from "@/lib/grading";

const bands: GradeBand[] = [
  { label: "Pass", minimumBasisPoints: 0 },
  { label: "Merit", minimumBasisPoints: 6_000 },
  { label: "Distinction", minimumBasisPoints: 8_000 },
];

describe("school-configured assessment grades", () => {
  it("parses percentage thresholds exactly to basis points", () => {
    expect(parseMinimumGradePercent("0")).toBe(0);
    expect(parseMinimumGradePercent("66.67")).toBe(6_667);
    expect(parseMinimumGradePercent("100.00")).toBe(10_000);
    expect(formatGradePercent(8_025)).toBe("80.25");
  });

  it.each(["-1", "100.01", "1.234", "1e2", "  ", "01.5"])("rejects an invalid grade threshold %j", (value) => {
    expect(() => parseMinimumGradePercent(value)).toThrow();
  });

  it("uses the highest inclusive threshold at an exact boundary", () => {
    expect(calculateAssessmentGrade("80", "100", bands)).toEqual({
      percentageBasisPoints: 8_000,
      percentage: "80.00",
      gradeLabel: "Distinction",
    });
    expect(calculateAssessmentGrade("79.99", "100", bands)?.gradeLabel).toBe("Merit");
    expect(calculateAssessmentGrade("60", "100", bands)?.gradeLabel).toBe("Merit");
    expect(calculateAssessmentGrade("0", "100", bands)?.gradeLabel).toBe("Pass");
  });

  it("normalizes different maximum marks and rounds to the nearest hundredth", () => {
    expect(calculateAssessmentGrade("12.34", "20", bands)).toMatchObject({
      percentageBasisPoints: 6_170,
      percentage: "61.70",
      gradeLabel: "Merit",
    });
    expect(calculateAssessmentGrade("2", "3", [
      { label: "Upper", minimumBasisPoints: 6_667 },
      { label: "Lower", minimumBasisPoints: 0 },
    ])).toMatchObject({ percentage: "66.67", gradeLabel: "Upper" });
  });

  it("leaves blank marks ungraded and rejects a score above the maximum", () => {
    expect(calculateAssessmentGrade("", "100", bands)).toBeNull();
    expect(() => calculateAssessmentGrade("100.01", "100", bands)).toThrow();
  });

  it("averages normalized assessment percentages equally and grades the average", () => {
    expect(calculateEqualWeightTermResult([
      { score: "8", maximum: "10" },
      { score: "40", maximum: "100" },
    ], bands)).toEqual({
      status: "COMPLETE",
      assessmentCount: 2,
      completedCount: 2,
      missingCount: 0,
      averageBasisPoints: 6_000,
      averagePercentage: "60.00",
      gradeLabel: "Merit",
    });
  });

  it("rounds individual percentages before taking the equal-weight average", () => {
    const result = calculateEqualWeightTermResult([
      { score: "1", maximum: "3" },
      { score: "2", maximum: "3" },
    ], bands);
    expect(result).toMatchObject({
      status: "COMPLETE",
      averageBasisPoints: 5_000,
      averagePercentage: "50.00",
    });
  });

  it("rounds an exact half-hundredth average upward before grading", () => {
    expect(calculateEqualWeightTermResult([
      { score: "0", maximum: "100" },
      { score: "0.01", maximum: "100" },
    ], [
      { label: "At least 0.01", minimumBasisPoints: 1 },
      { label: "Zero", minimumBasisPoints: 0 },
    ])).toMatchObject({
      status: "COMPLETE",
      averageBasisPoints: 1,
      averagePercentage: "0.01",
      gradeLabel: "At least 0.01",
    });
  });

  it("marks a term result incomplete when any eligible assessment mark is missing", () => {
    expect(calculateEqualWeightTermResult([
      { score: "80", maximum: "100" },
      { score: null, maximum: "20" },
      { score: "", maximum: "10" },
    ], bands)).toEqual({
      status: "INCOMPLETE",
      assessmentCount: 3,
      completedCount: 1,
      missingCount: 2,
      averageBasisPoints: null,
      averagePercentage: null,
      gradeLabel: null,
    });
  });

  it("returns no term result when the student was eligible for no assessments", () => {
    expect(calculateEqualWeightTermResult([], bands)).toBeNull();
  });
});
