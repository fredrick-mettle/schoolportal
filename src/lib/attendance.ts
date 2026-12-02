import { dateOnlyUtc } from "@/lib/format";

export type AttendanceLockReason = "INVALID_DATE" | "FUTURE_DATE" | "OUTSIDE_ACTIVE_TERM" | "LOCKED";

function isDateKey(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = dateOnlyUtc(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function earliestEditableAttendanceDate(todayKey: string, lockDays: number) {
  const normalizedDays = Number.isFinite(lockDays) ? Math.max(0, Math.floor(lockDays)) : 0;
  const earliest = dateOnlyUtc(todayKey);
  earliest.setUTCDate(earliest.getUTCDate() - normalizedDays);
  return earliest.toISOString().slice(0, 10);
}

export function getAttendanceLockReason({
  attendanceDate,
  today,
  termStartsOn,
  termEndsOn,
  lockDays,
}: {
  attendanceDate: string;
  today: string;
  termStartsOn: string;
  termEndsOn: string;
  lockDays: number;
}): AttendanceLockReason | null {
  if (![attendanceDate, today, termStartsOn, termEndsOn].every(isDateKey)) return "INVALID_DATE";
  if (attendanceDate > today) return "FUTURE_DATE";
  if (attendanceDate < termStartsOn || attendanceDate > termEndsOn) return "OUTSIDE_ACTIVE_TERM";
  if (attendanceDate < earliestEditableAttendanceDate(today, lockDays)) return "LOCKED";
  return null;
}

export type AttendanceCounts = {
  presentDays: number;
  absentDays: number;
  lateDays: number;
  excusedDays: number;
};

export type AttendanceSummary = AttendanceCounts & {
  /** Every day on which this student has any saved mark. */
  markedDays: number;
  /** Percentage points × 100 of marked days where the student was in school (present or late). */
  presenceRateBasisPoints: number | null;
  /** Percentage points × 100 of marked days recorded as an unexcused absence. */
  absenceRateBasisPoints: number | null;
};

/**
 * Term roll-up maths for attendance reports. Presence counts a late arrival as
 * attended (the student was in school), while excused days are removed from the
 * absence rate so a child with a doctor's note is not treated as truant.
 */
export function summarizeAttendance(counts: AttendanceCounts): AttendanceSummary {
  const safe = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  const presentDays = safe(counts.presentDays);
  const absentDays = safe(counts.absentDays);
  const lateDays = safe(counts.lateDays);
  const excusedDays = safe(counts.excusedDays);
  const markedDays = presentDays + absentDays + lateDays + excusedDays;
  if (!markedDays) {
    return { presentDays, absentDays, lateDays, excusedDays, markedDays, presenceRateBasisPoints: null, absenceRateBasisPoints: null };
  }
  const rate = (numerator: number) => Number((BigInt(numerator * 10_000) + BigInt(markedDays) / 2n) / BigInt(markedDays));
  return {
    presentDays,
    absentDays,
    lateDays,
    excusedDays,
    markedDays,
    presenceRateBasisPoints: rate(presentDays + lateDays),
    absenceRateBasisPoints: rate(absentDays),
  };
}

export function formatAttendanceRate(basisPoints: number | null) {
  if (basisPoints === null) return "No marks yet";
  return `${(basisPoints / 100).toFixed(2)}%`;
}

export function attendanceLockMessage(reason: AttendanceLockReason) {
  switch (reason) {
    case "INVALID_DATE": return "Choose a valid attendance date.";
    case "FUTURE_DATE": return "Attendance cannot be marked for a future date.";
    case "OUTSIDE_ACTIVE_TERM": return "Attendance can only be edited for dates within the active term.";
    case "LOCKED": return "This attendance date is locked. Marks can only be added or corrected within the school’s attendance lock window.";
  }
}
