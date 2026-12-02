import { describe, expect, it } from "vitest";
import { attendanceLockMessage, earliestEditableAttendanceDate, getAttendanceLockReason } from "@/lib/attendance";

describe("attendance date rules", () => {
  const termStartsOn = "2026-09-01";
  const termEndsOn = "2026-12-18";

  it("allows today and dates inside the configured lock window", () => {
    expect(earliestEditableAttendanceDate("2026-12-01", 3)).toBe("2026-11-28");
    expect(getAttendanceLockReason({ attendanceDate: "2026-11-28", today: "2026-12-01", termStartsOn, termEndsOn, lockDays: 3 })).toBeNull();
    expect(getAttendanceLockReason({ attendanceDate: "2026-12-01", today: "2026-12-01", termStartsOn, termEndsOn, lockDays: 3 })).toBeNull();
  });

  it("locks future dates, dates outside the active term, and older marks", () => {
    expect(getAttendanceLockReason({ attendanceDate: "2026-12-02", today: "2026-12-01", termStartsOn, termEndsOn, lockDays: 3 })).toBe("FUTURE_DATE");
    expect(getAttendanceLockReason({ attendanceDate: "2026-09-30", today: "2026-12-01", termStartsOn: "2026-10-01", termEndsOn, lockDays: 3 })).toBe("OUTSIDE_ACTIVE_TERM");
    expect(getAttendanceLockReason({ attendanceDate: "2026-11-27", today: "2026-12-01", termStartsOn, termEndsOn, lockDays: 3 })).toBe("LOCKED");
    expect(attendanceLockMessage("LOCKED")).toContain("attendance lock window");
  });

  it("rejects impossible calendar dates", () => {
    expect(getAttendanceLockReason({ attendanceDate: "2026-02-30", today: "2026-12-01", termStartsOn, termEndsOn, lockDays: 3 })).toBe("INVALID_DATE");
  });
});
