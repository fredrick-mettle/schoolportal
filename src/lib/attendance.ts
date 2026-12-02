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

export function attendanceLockMessage(reason: AttendanceLockReason) {
  switch (reason) {
    case "INVALID_DATE": return "Choose a valid attendance date.";
    case "FUTURE_DATE": return "Attendance cannot be marked for a future date.";
    case "OUTSIDE_ACTIVE_TERM": return "Attendance can only be edited for dates within the active term.";
    case "LOCKED": return "This attendance date is locked. Marks can only be added or corrected within the school’s attendance lock window.";
  }
}
