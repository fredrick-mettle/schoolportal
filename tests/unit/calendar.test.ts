import { describe, expect, it } from "vitest";
import {
  CALENDAR_CATEGORIES,
  CALENDAR_MAX_SPAN_DAYS,
  CALENDAR_ROLES,
  CATEGORY_LABELS,
  calendarChangesOf,
  calendarCsvRows,
  calendarDatesOf,
  closureDaysWithin,
  dayKeysBetween,
  eventDatesLabelOf,
  eventWindowOf,
  isDateKey,
  termForDate,
} from "@/server/services/calendar";
import type { CalendarEventRow } from "@/server/services/calendar";

/**
 * The rules that turn what a form says into two timestamps, and back into words.
 *
 * Pinned here rather than only through the route because these are the answers a
 * headteacher reads on screen before saving: a Ghana school day is a whole day, a holiday
 * run has an inclusive last day, and an event that ends before it starts is refused in
 * words rather than stored as a negative duration.
 */

function eventRow(overrides: Partial<CalendarEventRow> = {}): CalendarEventRow {
  return {
    id: "evt-1",
    title: "Independence Day",
    description: null,
    category: "HOLIDAY",
    categoryLabel: "Public holiday",
    allDay: true,
    startDate: "2027-03-06",
    endDate: null,
    startTime: null,
    endTime: null,
    dayCount: 1,
    datesLabel: "Sat, 06 Mar 2027",
    classId: null,
    className: null,
    classStream: "",
    audienceLabel: "Whole school",
    termName: "Lent term",
    academicYearName: "2026/2027",
    isToday: false,
    isUpcoming: true,
    isPast: false,
    ...overrides,
  };
}

describe("date keys", () => {
  it("accepts a real day and refuses one that only looks like a day", () => {
    expect(isDateKey("2026-12-09")).toBe(true);
    expect(isDateKey("2026-02-29")).toBe(false); // 2026 is not a leap year
    expect(isDateKey("2028-02-29")).toBe(true);
    expect(isDateKey("2026-13-01")).toBe(false);
    expect(isDateKey("2026-12-9")).toBe(false);
    expect(isDateKey("9 December 2026")).toBe(false);
    expect(isDateKey("")).toBe(false);
  });

  it("counts the whole days between two keys, inclusive of both", () => {
    expect(dayKeysBetween("2026-12-09", "2026-12-09")).toEqual(["2026-12-09"]);
    expect(dayKeysBetween("2026-12-09", "2026-12-11")).toEqual(["2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(dayKeysBetween("2026-12-31", "2027-01-02")).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(dayKeysBetween("2026-12-11", "2026-12-09")).toEqual([]);
    // A window nobody asked for cannot run away: the list stops at the cap.
    expect(dayKeysBetween("1900-01-01", "2100-01-01", 10)).toHaveLength(11);
  });
});

describe("event dates", () => {
  it("stores a whole day at midnight and keeps any clock time out of it", () => {
    const result = calendarDatesOf({ allDay: true, startDate: "2026-12-09" });
    expect(result).toMatchObject({ ok: true, startsAt: new Date("2026-12-09T00:00:00.000Z"), endsAt: null, endDate: null, startTime: null, endTime: null, dayCount: 1 });
  });

  it("keeps a whole-day run inclusive of the last day", () => {
    const result = calendarDatesOf({ allDay: true, startDate: "2026-12-21", endDate: "2027-01-05" });
    expect(result).toMatchObject({ ok: true, endsAt: new Date("2027-01-05T00:00:00.000Z"), dayCount: 16 });
  });

  it("ignores a clock time sent with a whole day", () => {
    // The form disables those fields; a stale tab must not turn into a refusal.
    const result = calendarDatesOf({ allDay: true, startDate: "2026-12-09", startTime: "15:00", endTime: "17:00" });
    expect(result).toMatchObject({ ok: true, startsAt: new Date("2026-12-09T00:00:00.000Z"), startTime: null, endTime: null });
  });

  it("requires a start time for a timed event and keeps the end optional", () => {
    expect(calendarDatesOf({ allDay: false, startDate: "2026-12-09" })).toEqual({ ok: false, error: "Say what time it starts (24-hour, for example 15:00), or mark it as a whole day." });
    const openEnded = calendarDatesOf({ allDay: false, startDate: "2026-12-09", startTime: "07:30" });
    expect(openEnded).toMatchObject({ ok: true, startsAt: new Date("2026-12-09T07:30:00.000Z"), endsAt: null });
    const closed = calendarDatesOf({ allDay: false, startDate: "2026-12-09", startTime: "07:30", endTime: "08:00" });
    expect(closed).toMatchObject({ ok: true, endsAt: new Date("2026-12-09T08:00:00.000Z") });
  });

  it("refuses a timed event that ends before it starts", () => {
    expect(calendarDatesOf({ allDay: false, startDate: "2026-12-09", startTime: "15:00", endTime: "14:30" })).toEqual({
      ok: false,
      error: "It cannot end before it starts.",
    });
    expect(calendarDatesOf({ allDay: false, startDate: "2026-12-09", startTime: "15:00", endTime: "15:00" })).toMatchObject({ ok: false });
  });

  it("refuses the last day before the first", () => {
    expect(calendarDatesOf({ allDay: true, startDate: "2026-12-09", endDate: "2026-12-08" })).toEqual({ ok: false, error: "The last day cannot be before the first." });
  });

  it("refuses a date nobody means and one too far out to be a plan", () => {
    expect(calendarDatesOf({ allDay: true, startDate: "2026-02-31" })).toEqual({ ok: false, error: "Choose the day the event starts." });
    expect(calendarDatesOf({ allDay: true, startDate: "  " })).toEqual({ ok: false, error: "Choose the day the event starts." });
    expect(calendarDatesOf({ allDay: true, startDate: "1850-06-01" })).toMatchObject({ ok: false });
    expect(calendarDatesOf({ allDay: true, startDate: "2150-06-01" })).toMatchObject({ ok: false });
  });

  it("refuses an event longer than the ceiling and says why", () => {
    const result = calendarDatesOf({ allDay: true, startDate: "2027-01-01", endDate: "2028-01-01" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(`${CALENDAR_MAX_SPAN_DAYS} days`);
    // One day inside the ceiling is still fine.
    expect(calendarDatesOf({ allDay: true, startDate: "2027-01-01", endDate: "2027-04-01" })).toMatchObject({ ok: true, dayCount: 91 });
  });
});

describe("how an event reads", () => {
  it("turns stored timestamps back into the days and times a school would write", () => {
    expect(eventWindowOf({ allDay: true, startsAt: new Date("2026-12-09T00:00:00.000Z"), endsAt: null })).toEqual({
      startDate: "2026-12-09",
      endDate: null,
      startTime: null,
      endTime: null,
      dayCount: 1,
    });
    expect(eventWindowOf({ allDay: true, startsAt: new Date("2026-12-21T00:00:00.000Z"), endsAt: new Date("2026-12-23T00:00:00.000Z") })).toMatchObject({ dayCount: 3 });
    expect(eventWindowOf({ allDay: false, startsAt: new Date("2026-12-09T07:30:00.000Z"), endsAt: new Date("2026-12-09T08:15:00.000Z") })).toEqual({
      startDate: "2026-12-09",
      endDate: "2026-12-09",
      startTime: "07:30",
      endTime: "08:15",
      dayCount: 1,
    });
  });

  it("says a single day, a run of days, and a clock time differently", () => {
    expect(eventDatesLabelOf({ startDate: "2026-12-09", endDate: null, startTime: null, endTime: null, dayCount: 1 })).toBe("Wed, 09 Dec 2026");
    expect(eventDatesLabelOf({ startDate: "2026-12-21", endDate: "2026-12-23", startTime: null, endTime: null, dayCount: 3 })).toBe("Mon, 21 Dec 2026 – 23 Dec 2026 (3 days)");
    expect(eventDatesLabelOf({ startDate: "2026-12-09", endDate: null, startTime: "07:30", endTime: null, dayCount: 1 })).toBe("Wed, 09 Dec 2026, 07:30");
    expect(eventDatesLabelOf({ startDate: "2026-12-09", endDate: "2026-12-09", startTime: "07:30", endTime: "08:15", dayCount: 1 })).toBe("Wed, 09 Dec 2026, 07:30 – 08:15");
    expect(eventDatesLabelOf({ startDate: "2026-12-09", endDate: "2026-12-11", startTime: "09:00", endTime: "16:00", dayCount: 3 })).toBe("Wed, 09 Dec 2026 – 11 Dec 2026, until 16:00 (3 days)");
  });

  it("gives every category a label a school would recognise", () => {
    expect(CALENDAR_CATEGORIES).toEqual(["HOLIDAY", "EXAM", "MEETING", "INSET", "SPORTS", "OTHER"]);
    for (const category of CALENDAR_CATEGORIES) expect(CATEGORY_LABELS[category].length).toBeGreaterThan(2);
    expect(CATEGORY_LABELS.HOLIDAY).toBe("Public holiday");
    expect(CALENDAR_ROLES).toEqual(["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"]);
  });
});

describe("days the school is closed", () => {
  const term = { startsOn: "2026-11-02", endsOn: "2026-12-18" };

  it("counts only whole-school holidays, and counts an overlapping pair once", () => {
    const events = [
      { category: "HOLIDAY" as const, allDay: true, classId: null, startDate: "2026-12-07", endDate: "2026-12-08" },
      { category: "HOLIDAY" as const, allDay: true, classId: null, startDate: "2026-12-08", endDate: "2026-12-09" },
      { category: "MEETING" as const, allDay: true, classId: null, startDate: "2026-12-10", endDate: null },
      { category: "HOLIDAY" as const, allDay: false, classId: null, startDate: "2026-12-11", endDate: null },
      { category: "HOLIDAY" as const, allDay: true, classId: "class-9", startDate: "2026-12-14", endDate: null },
    ];
    expect(closureDaysWithin(term.startsOn, term.endsOn, events)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
  });

  it("leaves out the part of a holiday that falls in the vacation", () => {
    const events = [{ category: "HOLIDAY" as const, allDay: true, classId: null, startDate: "2026-12-17", endDate: "2026-12-22" }];
    expect(closureDaysWithin(term.startsOn, term.endsOn, events)).toEqual(["2026-12-17", "2026-12-18"]);
  });

  it("finds nothing to count when the holiday misses the term entirely", () => {
    const events = [{ category: "HOLIDAY" as const, allDay: true, classId: null, startDate: "2027-01-10", endDate: null }];
    expect(closureDaysWithin(term.startsOn, term.endsOn, events)).toEqual([]);
  });

  it("labels an event with the term that contains its first day, and none when no term does", () => {
    const terms = [
      { name: "Michaelmas", startsOn: "2026-09-08", endsOn: "2026-12-18" },
      { name: "Lent", startsOn: "2027-01-05", endsOn: "2027-04-02" },
    ];
    expect(termForDate(terms, "2026-12-09")?.name).toBe("Michaelmas");
    expect(termForDate(terms, "2027-01-05")?.name).toBe("Lent");
    expect(termForDate(terms, "2026-12-25")).toBeNull();
  });
});

describe("what changed in an edit", () => {
  const before = {
    title: "Speech Day",
    description: null,
    category: "OTHER" as const,
    allDay: true,
    startsAt: new Date("2026-12-11T00:00:00.000Z"),
    endsAt: null,
    classId: null,
  };

  it("names every field that moved", () => {
    const after = {
      ...before,
      title: "Speech and Prize-Giving Day",
      description: "Prize-giving in the assembly hall.",
      category: "MEETING" as const,
      startsAt: new Date("2026-12-12T00:00:00.000Z"),
      endsAt: new Date("2026-12-13T00:00:00.000Z"),
      classId: "class-9",
    };
    const changes = calendarChangesOf(before, after, { className: "Basic 4 A", previousClassName: null });
    expect(changes).toEqual([
      expect.stringContaining("Speech and Prize-Giving Day"),
      "details",
      "kind Other → Meeting",
      expect.stringContaining("Fri, 11 Dec 2026 → Sat, 12 Dec 2026 – 13 Dec 2026 (2 days)"),
      "audience whole school → Basic 4 A",
    ]);
  });

  it("says the audience in words, both ways", () => {
    expect(calendarChangesOf(before, { ...before, classId: "class-9" }, { className: "Basic 4 A", previousClassName: null })).toEqual([
      "audience whole school → Basic 4 A",
    ]);
    expect(calendarChangesOf({ ...before, classId: "class-9" }, before, { className: null, previousClassName: "Basic 4 A" })).toEqual([
      "audience Basic 4 A → whole school",
    ]);
  });

  it("lists nothing when a form is submitted unchanged, so the route can refuse it", () => {
    expect(calendarChangesOf(before, { ...before }, { className: null, previousClassName: null })).toEqual([]);
    // A blank description and no description are the same description.
    expect(calendarChangesOf(before, { ...before, description: "   " }, { className: null, previousClassName: null })).toEqual([]);
    // A timed event moved by one minute is a change even when the days are the same.
    const timed = { ...before, allDay: false, startsAt: new Date("2026-12-11T09:00:00.000Z") };
    expect(calendarChangesOf(timed, { ...timed, startsAt: new Date("2026-12-11T09:30:00.000Z") }, { className: null, previousClassName: null })).toHaveLength(1);
  });
});

describe("the calendar CSV", () => {
  it("writes a header row and one row per event in the order given", () => {
    const rows = calendarCsvRows([
      eventRow(),
      eventRow({ id: "evt-2", title: "Mock exams", category: "EXAM", categoryLabel: "Examination", startDate: "2026-12-14", endDate: "2026-12-18", dayCount: 5, audienceLabel: "Basic 4 A", termName: null, academicYearName: null, description: "Whole school." }),
    ]);
    expect(rows[0]).toEqual(["Start date", "End date", "Start time", "End time", "Days", "Event", "Kind", "Audience", "Term", "Academic year", "Details"]);
    expect(rows[1]).toEqual(["2027-03-06", null, null, null, 1, "Independence Day", "Public holiday", "Whole school", "Lent term", "2026/2027", null]);
    expect(rows[2]).toEqual(["2026-12-14", "2026-12-18", null, null, 5, "Mock exams", "Examination", "Basic 4 A", null, null, "Whole school."]);
    expect(calendarCsvRows([])).toHaveLength(1);
  });
});
