import { parseAssessmentMark } from "@/lib/assessment-marks";

export const MINIMUM_GRADE_PERCENT_PATTERN = /^(?:100(?:\.\d{1,2})?|(?:0|[1-9]\d?)(?:\.\d{1,2})?)$/;
export const MAX_GRADE_PERCENT_BASIS_POINTS = 10_000;

export type GradeBand = {
  label: string;
  minimumBasisPoints: number;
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

/**
 * Convert one raw assessment mark to a percentage rounded half-up to 0.01% and
 * apply the highest inclusive minimum threshold not greater than that percent.
 */
export function calculateAssessmentGrade(score: string, maximum: string, bands: GradeBand[]) {
  if (!score.trim()) return null;
  const scoreHundredths = parseAssessmentMark(score);
  const maximumHundredths = parseAssessmentMark(maximum);
  if (maximumHundredths <= 0n || scoreHundredths > maximumHundredths) {
    throw new Error("Score must be between zero and the assessment maximum.");
  }

  const percentageBasisPoints = Number(
    (scoreHundredths * 10_000n + maximumHundredths / 2n) / maximumHundredths,
  );
  const matchingBand = [...bands]
    .filter((band) => band.minimumBasisPoints <= percentageBasisPoints)
    .sort((left, right) => right.minimumBasisPoints - left.minimumBasisPoints)[0];

  return {
    percentageBasisPoints,
    percentage: formatGradePercent(percentageBasisPoints),
    gradeLabel: matchingBand?.label ?? null,
  };
}
