import { describe, expect, it } from "vitest";
import {
  attendanceLockMessage,
  earliestEditableAttendanceDate,
  formatAttendanceRate,
  getAttendanceLockReason,
  summarizeAttendance,
} from "@/lib/attendance";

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

describe("summarizeAttendance", () => {
  it("counts only the days that were marked", () => {
    const summary = summarizeAttendance({ presentDays: 18, absentDays: 2, lateDays: 1, excusedDays: 1 });
    expect(summary.markedDays).toBe(22);
    expect(summary.presentDays).toBe(18);
    expect(summary.absentDays).toBe(2);
    expect(summary.lateDays).toBe(1);
    expect(summary.excusedDays).toBe(1);
  });

  it("treats a late arrival as attended for the presence rate", () => {
    const summary = summarizeAttendance({ presentDays: 8, absentDays: 1, lateDays: 1, excusedDays: 0 });
    expect(summary.presenceRateBasisPoints).toBe(9000);
    expect(summary.absenceRateBasisPoints).toBe(1000);
  });

  it("does not let excused days count as unexcused absences", () => {
    const summary = summarizeAttendance({ presentDays: 5, absentDays: 0, lateDays: 0, excusedDays: 5 });
    expect(summary.absenceRateBasisPoints).toBe(0);
    expect(summary.presenceRateBasisPoints).toBe(5000);
  });

  it("rounds half-up to hundredths of a percent", () => {
    // 1 of 3 marked days present: 33.3333% -> 3333 bp, absence 66.6667% -> 6667 bp.
    const summary = summarizeAttendance({ presentDays: 1, absentDays: 2, lateDays: 0, excusedDays: 0 });
    expect(summary.presenceRateBasisPoints).toBe(3333);
    expect(summary.absenceRateBasisPoints).toBe(6667);
    // 2 of 3: 66.6667% -> 6667 bp.
    expect(summarizeAttendance({ presentDays: 2, absentDays: 1, lateDays: 0, excusedDays: 0 }).presenceRateBasisPoints).toBe(6667);
  });

  it("reports a full term and an empty term correctly", () => {
    expect(summarizeAttendance({ presentDays: 10, absentDays: 0, lateDays: 0, excusedDays: 0 }).presenceRateBasisPoints).toBe(10000);
    const nothingMarked = summarizeAttendance({ presentDays: 0, absentDays: 0, lateDays: 0, excusedDays: 0 });
    expect(nothingMarked.markedDays).toBe(0);
    // An unregistered term must not read as a 0% or 100% rate.
    expect(nothingMarked.presenceRateBasisPoints).toBeNull();
    expect(nothingMarked.absenceRateBasisPoints).toBeNull();
  });

  it("clamps junk input instead of producing NaN rates", () => {
    const summary = summarizeAttendance({ presentDays: -4, absentDays: Number.NaN, lateDays: 2, excusedDays: Number.POSITIVE_INFINITY });
    expect(summary.presentDays).toBe(0);
    expect(summary.absentDays).toBe(0);
    expect(summary.lateDays).toBe(2);
    expect(summary.excusedDays).toBe(0);
    expect(summary.markedDays).toBe(2);
    expect(summary.presenceRateBasisPoints).toBe(10000);
  });

  it("adds up when class totals are summed before one roll-up", () => {
    const rows = [
      { presentDays: 10, absentDays: 1, lateDays: 0, excusedDays: 1 },
      { presentDays: 5, absentDays: 4, lateDays: 1, excusedDays: 0 },
    ];
    const totals = summarizeAttendance(
      rows.reduce(
        (accumulator, row) => ({
          presentDays: accumulator.presentDays + row.presentDays,
          absentDays: accumulator.absentDays + row.absentDays,
          lateDays: accumulator.lateDays + row.lateDays,
          excusedDays: accumulator.excusedDays + row.excusedDays,
        }),
        { presentDays: 0, absentDays: 0, lateDays: 0, excusedDays: 0 },
      ),
    );
    expect(totals.markedDays).toBe(22);
    expect(totals.absentDays).toBe(5);
    // 16 of 22 days present or late.
    expect(totals.presenceRateBasisPoints).toBe(7273);
  });
});

describe("formatAttendanceRate", () => {
  it("says so when nothing was registered", () => {
    expect(formatAttendanceRate(null)).toBe("No marks yet");
  });

  it("prints two decimals and whole percentages without trailing zeros", () => {
    expect(formatAttendanceRate(10000)).toBe("100.00%");
    expect(formatAttendanceRate(9000)).toBe("90.00%");
    expect(formatAttendanceRate(3333)).toBe("33.33%");
    expect(formatAttendanceRate(0)).toBe("0.00%");
  });
});
