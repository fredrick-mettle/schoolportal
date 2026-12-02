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
};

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
 * Calculate an equal-weight term result from marks for the assessments a student
 * was eligible to take. Any missing eligible mark makes the result incomplete.
 * Individual assessment percentages are rounded to 0.01% before averaging; the
 * average is then rounded half-up to 0.01% and graded with the same school scale.
 */
export function calculateEqualWeightTermResult(marks: TermAssessmentMark[], bands: GradeBand[]) {
  if (!marks.length) return null;

  let completedCount = 0;
  let missingCount = 0;
  let percentageBasisPointTotal = 0n;
  for (const mark of marks) {
    if (mark.score === null || !mark.score.trim()) {
      missingCount += 1;
      continue;
    }
    percentageBasisPointTotal += BigInt(assessmentPercentBasisPoints(mark.score, mark.maximum));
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

  const averageBasisPoints = Number(
    (percentageBasisPointTotal + BigInt(assessmentCount) / 2n) / BigInt(assessmentCount),
  );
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
