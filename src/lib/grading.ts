import { parseAssessmentMark } from "@/lib/assessment-marks";

export const MINIMUM_GRADE_PERCENT_PATTERN = /^(?:100(?:\.\d{1,2})?|(?:0|[1-9]\d?)(?:\.\d{1,2})?)$/;
export const MAX_GRADE_PERCENT_BASIS_POINTS = 10_000;

export type GradeBand = {
  label: string;
  minimumBasisPoints: number;
};

export type TermAssessmentMark = {
  score: string | null;
  maximum: string;
  weightBasisPoints?: number;
};

export const DEFAULT_ASSESSMENT_WEIGHT_BASIS_POINTS = 10_000;
export const MAX_ASSESSMENT_WEIGHT_BASIS_POINTS = 100_000;
export const MIN_ASSESSMENT_WEIGHT_BASIS_POINTS = 100;
export const ASSESSMENT_WEIGHT_PATTERN = /^(?:10(?:\.0{1,2})?|(?:0\.\d{1,2}|[1-9](?:\.\d{1,2})?))$/;

export function parseAssessmentWeight(value: string) {
  const normalized = value.trim();
  if (!ASSESSMENT_WEIGHT_PATTERN.test(normalized)) {
    throw new Error("Enter an assessment weight from 0.01 to 10.00.");
  }
  const [whole = "0", fraction = ""] = normalized.split(".");
  const basisPoints = Number(BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4)));
  if (!Number.isInteger(basisPoints) || basisPoints < MIN_ASSESSMENT_WEIGHT_BASIS_POINTS || basisPoints > MAX_ASSESSMENT_WEIGHT_BASIS_POINTS) {
    throw new Error("Enter an assessment weight from 0.01 to 10.00.");
  }
  return basisPoints;
}

export function formatAssessmentWeight(basisPoints: number) {
  if (!Number.isInteger(basisPoints) || basisPoints < MIN_ASSESSMENT_WEIGHT_BASIS_POINTS || basisPoints > MAX_ASSESSMENT_WEIGHT_BASIS_POINTS) {
    throw new Error("Assessment weight is outside the supported range.");
  }
  const whole = Math.floor(basisPoints / 10_000);
  const fraction = String(basisPoints % 10_000).padStart(4, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export function parseMinimumGradePercent(value: string) {
  const normalized = value.trim();
  if (!MINIMUM_GRADE_PERCENT_PATTERN.test(normalized)) {
    throw new Error("Enter a minimum percentage from 0 to 100, with up to two decimal places.");
  }
  const [whole = "0", fraction = ""] = normalized.split(".");
  const basisPoints = Number(BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2)));
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > MAX_GRADE_PERCENT_BASIS_POINTS) {
    throw new Error("Minimum percentage must be from 0 to 100.");
  }
  return basisPoints;
}

export function formatGradePercent(basisPoints: number) {
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > MAX_GRADE_PERCENT_BASIS_POINTS) {
    throw new Error("Percentage is outside the supported range.");
  }
  const whole = Math.floor(basisPoints / 100);
  const fraction = String(basisPoints % 100).padStart(2, "0");
  return `${whole}.${fraction}`;
}

/** Normalize one raw mark to a percentage rounded half-up to the nearest 0.01%. */
export function assessmentPercentBasisPoints(score: string, maximum: string) {
  const scoreHundredths = parseAssessmentMark(score);
  const maximumHundredths = parseAssessmentMark(maximum);
  if (maximumHundredths <= 0n || scoreHundredths > maximumHundredths) {
    throw new Error("Score must be between zero and the assessment maximum.");
  }
  return Number((scoreHundredths * 10_000n + maximumHundredths / 2n) / maximumHundredths);
}

function gradeLabelForPercentage(percentageBasisPoints: number, bands: GradeBand[]) {
  return [...bands]
    .filter((band) => band.minimumBasisPoints <= percentageBasisPoints)
    .sort((left, right) => right.minimumBasisPoints - left.minimumBasisPoints)[0]?.label ?? null;
}

/** Convert one raw assessment mark to a normalized percentage and configured grade. */
export function calculateAssessmentGrade(score: string, maximum: string, bands: GradeBand[]) {
  if (!score.trim()) return null;
  const percentageBasisPoints = assessmentPercentBasisPoints(score, maximum);
  return {
    percentageBasisPoints,
    percentage: formatGradePercent(percentageBasisPoints),
    gradeLabel: gradeLabelForPercentage(percentageBasisPoints, bands),
  };
}

/**
 * Calculate a term result from marks for the assessments a student was
 * eligible to take. Any missing eligible mark makes the result incomplete.
 * Individual assessment percentages are rounded to 0.01% before averaging;
 * the average is then rounded half-up to 0.01% and graded with the same
 * school scale. Assessments default to equal weight (1.0) unless a school
 * sets a per-assessment weight.
 */
export function calculateWeightedTermResult(marks: TermAssessmentMark[], bands: GradeBand[]) {
  if (!marks.length) return null;

  let completedCount = 0;
  let missingCount = 0;
  let weightedTotal = 0n;
  let weightTotal = 0n;
  for (const mark of marks) {
    const weight = mark.weightBasisPoints ?? DEFAULT_ASSESSMENT_WEIGHT_BASIS_POINTS;
    if (!Number.isInteger(weight) || weight < MIN_ASSESSMENT_WEIGHT_BASIS_POINTS || weight > MAX_ASSESSMENT_WEIGHT_BASIS_POINTS) {
      throw new Error("Assessment weight is outside the supported range.");
    }
    if (mark.score === null || !mark.score.trim()) {
      missingCount += 1;
      continue;
    }
    weightedTotal += BigInt(assessmentPercentBasisPoints(mark.score, mark.maximum)) * BigInt(weight);
    weightTotal += BigInt(weight);
    completedCount += 1;
  }

  const assessmentCount = marks.length;
  if (missingCount > 0) {
    return {
      status: "INCOMPLETE" as const,
      assessmentCount,
      completedCount,
      missingCount,
      averageBasisPoints: null,
      averagePercentage: null,
      gradeLabel: null,
    };
  }

  const averageBasisPoints = Number((weightedTotal + weightTotal / 2n) / weightTotal);
  return {
    status: "COMPLETE" as const,
    assessmentCount,
    completedCount,
    missingCount: 0,
    averageBasisPoints,
    averagePercentage: formatGradePercent(averageBasisPoints),
    gradeLabel: gradeLabelForPercentage(averageBasisPoints, bands),
  };
}

/** Equal-weight term result: every eligible assessment counts the same. */
export function calculateEqualWeightTermResult(marks: TermAssessmentMark[], bands: GradeBand[]) {
  return calculateWeightedTermResult(
    marks.map((mark) => ({ ...mark, weightBasisPoints: DEFAULT_ASSESSMENT_WEIGHT_BASIS_POINTS })),
    bands,
  );
}
