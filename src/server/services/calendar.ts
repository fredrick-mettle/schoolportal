import { accraDateKey, formatGhanaDate } from "@/lib/format";
import type { SchoolRole } from "@/lib/roles";
import type { TransactionClient } from "@/lib/tenancy/context";

/**
 * Who may open the calendar. Every role the school employs: a teacher needs to know that
 * Friday is a public holiday before they plan a register around it, and a bursar needs to
 * know when the PTA meets. The controls are what leadership owns, not the page.
 */
export const CALENDAR_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"];
/** Who may add, change or remove an event: the calendar is the headteacher's notice board. */
export const CALENDAR_MANAGE_ROLES: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];

export const CALENDAR_TITLE_MAX = 120;
export const CALENDAR_DESCRIPTION_MAX = 600;
/** Largest request the calendar route accepts; it carries no file and no batch. */
export const CALENDAR_BODY_LIMIT = 16_384;
/**
 * Longest single event, in days. A term is already on the calendar as a term, and a
 * closure longer than this is either a mistake or a year, which is not an event.
 */
export const CALENDAR_MAX_SPAN_DAYS = 120;
/** Ceiling on one window read, so a school with a decade of events stays one request. */
export const MAX_CALENDAR_ROWS = 500;
/** What the screen reads when it is asked for no window of its own. */
export const CALENDAR_DAYS_BEFORE = 30;
export const CALENDAR_DAYS_AHEAD = 365;

export const CALENDAR_CATEGORIES = ["HOLIDAY", "EXAM", "MEETING", "INSET", "SPORTS", "OTHER"] as const;
export type CalendarCategory = (typeof CALENDAR_CATEGORIES)[number];

/**
 * What a category means to somebody reading the list, in the words a school uses rather
 * than the enum's. "Inset" alone is a word English schools use and Ghanaian ones
 * recognise, but it is never the whole answer on a screen.
 */
export const CATEGORY_LABELS: Record<CalendarCategory, string> = {
  HOLIDAY: "Public holiday",
  EXAM: "Examination",
  MEETING: "Meeting",
  INSET: "Staff / inset day",
  SPORTS: "Sports & culture",
  OTHER: "Other",
};

/** The date a calendar accepts at either end: no event is a hundred years away. */
const EARLIEST_DATE_KEY = "1990-01-01";
const LATEST_DATE_KEY = "2100-01-01";

/**
 * "November 2026" for a `YYYY-MM` key.
 *
 * Not `formatGhanaDate` with the month widened: that helper pins a two-digit day and an
 * options spread cannot remove one, so a month heading would read "01 November 2026" and
 * say a day nobody meant. The key is a year and a month with no hour in it, so UTC is the
 * honest zone to format it in — there is no instant here to convert.
 */
const MONTH_LABEL = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type CalendarEventRow = {
  id: string;
  title: string;
  description: string | null;
  category: CalendarCategory;
  categoryLabel: string;
  allDay: boolean;
  /** `YYYY-MM-DD`, the first day. */
  startDate: string;
  /** `YYYY-MM-DD`, the last day, or null for a single day. Inclusive: a holiday from
   *  Monday to Friday covers Friday. */
  endDate: string | null;
  /** `HH:MM` in Ghana, or null for a whole day. */
  startTime: string | null;
  endTime: string | null;
  /** How many whole days the event covers; 1 for a single day. */
  dayCount: number;
  /** How it reads on one line of a list or a CSV. */
  datesLabel: string;
  classId: string | null;
  className: string | null;
  classStream: string;
  /** Whole school, or the class it belongs to. */
  audienceLabel: string;
  /** The term whose dates contain the first day, or null when no term does. */
  termName: string | null;
  academicYearName: string | null;
  isToday: boolean;
  isUpcoming: boolean;
  isPast: boolean;
};

export type CalendarTermRow = {
  id: string;
  name: string;
  academicYearId: string;
  academicYearName: string;
  startsOn: string;
  endsOn: string;
  isActive: boolean;
  /**
   * Whole days inside this term that the school has marked as closed, counted from every
   * whole-school holiday on the calendar rather than from the window being read.
   */
  closureDays: string[];
};

export type CalendarWorkspaceData = {
  canManage: boolean;
  today: string;
  range: { from: string; to: string };
  /** Chronological, inside the window. */
  events: CalendarEventRow[];
  /** Grouped for the screen: one entry per month that holds an event. */
  months: Array<{ key: string; label: string; events: CalendarEventRow[] }>;
  /** The next few events, whatever month they fall in. */
  nextUp: CalendarEventRow[];
  terms: CalendarTermRow[];
  activeTerm: { id: string; name: string; academicYearName: string; startsOn: string; endsOn: string } | null;
  classes: Array<{ id: string; name: string; stream: string }>;
  categories: Array<{ value: CalendarCategory; label: string }>;
  counts: {
    inWindow: number;
    upcoming: number;
    thisMonth: number;
    holidaysAhead: number;
    closureDaysInActiveTerm: number;
    outsideAnyTerm: number;
  };
  limits: { titleMax: number; descriptionMax: number; maxSpanDays: number };
  /** True when the window holds more events than one response carries. */
  truncated: boolean;
};

function isLeadership(roles: SchoolRole[]) {
  return roles.some((role) => CALENDAR_MANAGE_ROLES.includes(role));
}

/** `YYYY-MM-DD` that is also a real date: `2026-02-31` matches the pattern and is not a day. */
export function isDateKey(value: string) {
  if (!DATE_KEY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function atUtc(dateKey: string, time: string | null) {
  return new Date(`${dateKey}T${time ?? "00:00"}:00.000Z`);
}

function accraTimeOf(value: Date) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Accra", hour: "2-digit", minute: "2-digit", hour12: false }).format(value);
}

function shiftDays(dateKey: string, days: number) {
  const date = atUtc(dateKey, null);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Every whole day from `startKey` to `endKey` inclusive.
 *
 * Capped rather than trusted: an event spanning a century would otherwise ask for 36 000
 * keys to compute a closure count nobody reads.
 */
export function dayKeysBetween(startKey: string, endKey: string, cap = 400): string[] {
  if (endKey < startKey) return [];
  const keys: string[] = [];
  for (let index = 0; index <= cap; index += 1) {
    const key = shiftDays(startKey, index);
    keys.push(key);
    if (key >= endKey) break;
  }
  return keys;
}

export type CalendarWindow = {
  startDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  dayCount: number;
};

/** What a stored event means on a calendar: which days, which clock times, how long. */
export function eventWindowOf(row: { allDay: boolean; startsAt: Date; endsAt: Date | null }): CalendarWindow {
  const startDate = accraDateKey(row.startsAt);
  const endDate = row.endsAt ? accraDateKey(row.endsAt) : null;
  const startTime = row.allDay ? null : accraTimeOf(row.startsAt);
  // An end time only exists when there is an end to put it on. A timed event with no
  // `endsAt` is "Assembly, 07:30" and needs no invented finishing hour.
  const endTime = row.allDay || !row.endsAt ? null : accraTimeOf(row.endsAt);
  return { startDate, endDate, startTime, endTime, dayCount: dayKeysBetween(startDate, endDate ?? startDate).length };
}

/** One line, the way a notice board would write it. */
export function eventDatesLabelOf(window: CalendarWindow) {
  const first = formatGhanaDate(`${window.startDate}T00:00:00.000Z`, { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
  if (!window.endDate || window.endDate === window.startDate) {
    return window.startTime ? `${first}, ${window.startTime}${window.endTime ? ` – ${window.endTime}` : ""}` : first;
  }
  const last = formatGhanaDate(`${window.endDate}T00:00:00.000Z`, { day: "2-digit", month: "short", year: "numeric" });
  return `${first} – ${last}${window.endTime ? `, until ${window.endTime}` : ""} (${window.dayCount} days)`;
}

export type CalendarDateInput = {
  allDay: boolean;
  startDate: string;
  endDate?: string | null;
  startTime?: string | null;
  endTime?: string | null;
};

export type CalendarDateResult =
  // Carries the same shape `eventWindowOf` returns, so the caller can hand it straight to
  // `eventDatesLabelOf` for a confirmation message without building a second object.
  | ({ ok: true; startsAt: Date; endsAt: Date | null } & CalendarWindow)
  | { ok: false; error: string };

/**
 * Turns what a form sent into the two timestamps that get stored, or says why it cannot.
 *
 * One function because the answer has to be the same everywhere: the create action, the
 * update action and the tests all ask this, and a rule that lives only in a schema would
 * be a rule the screen cannot explain before somebody presses save.
 */
export function calendarDatesOf(input: CalendarDateInput): CalendarDateResult {
  const startDate = input.startDate.trim();
  if (!isDateKey(startDate)) return { ok: false, error: "Choose the day the event starts." };
  if (startDate < EARLIEST_DATE_KEY || startDate > LATEST_DATE_KEY) {
    return { ok: false, error: "Keep the date between 1990 and 2100: that looks like a typo rather than a plan." };
  }

  const endDate = input.endDate?.trim() ? input.endDate.trim() : null;
  if (endDate && !isDateKey(endDate)) return { ok: false, error: "Choose the day the event ends, or leave it as a single day." };
  if (endDate && endDate < startDate) return { ok: false, error: "The last day cannot be before the first." };

  const dayCount = dayKeysBetween(startDate, endDate ?? startDate).length;
  if (dayCount > CALENDAR_MAX_SPAN_DAYS) {
    return { ok: false, error: `An event may not span more than ${CALENDAR_MAX_SPAN_DAYS} days. A term or a vacation belongs in the academic calendar, not here.` };
  }

  // A whole day ignores any clock time it was sent: the form disables those fields, and
  // refusing the request instead would punish somebody for a stale tab.
  if (input.allDay) {
    return { ok: true, startsAt: atUtc(startDate, null), endsAt: endDate ? atUtc(endDate, null) : null, startDate, endDate, startTime: null, endTime: null, dayCount };
  }

  const startTime = input.startTime?.trim() ?? "";
  if (!CLOCK_TIME.test(startTime)) {
    return { ok: false, error: "Say what time it starts (24-hour, for example 15:00), or mark it as a whole day." };
  }
  const endTime = input.endTime?.trim() ? input.endTime.trim() : null;
  if (endTime && !CLOCK_TIME.test(endTime)) return { ok: false, error: "Say what time it ends (24-hour, for example 17:00), or leave it open." };
  // A closing time only has to be after the opening one on the same day; an event that
  // runs into the next day ends whenever it ends.
  if (endTime && !endDate && endTime <= startTime) return { ok: false, error: "It cannot end before it starts." };

  return {
    ok: true,
    startsAt: atUtc(startDate, startTime),
    endsAt: endDate ? atUtc(endDate, endTime) : endTime ? atUtc(startDate, endTime) : null,
    startDate,
    endDate,
    startTime,
    endTime,
    dayCount,
  };
}

/**
 * The whole days inside a term that the school has marked as closed.
 *
 * Only whole-school holidays count: one class's trip is that class's business, and a
 * timed meeting closes nothing. Deduplicated and sorted, because two overlapping
 * holidays are still one day off.
 */
export function closureDaysWithin(
  termStartsOn: string,
  termEndsOn: string,
  events: Array<{ category: CalendarCategory; allDay: boolean; classId: string | null; startDate: string; endDate: string | null }>,
): string[] {
  const days = new Set<string>();
  for (const event of events) {
    if (event.category !== "HOLIDAY" || !event.allDay || event.classId) continue;
    for (const key of dayKeysBetween(event.startDate, event.endDate ?? event.startDate)) {
      if (key >= termStartsOn && key <= termEndsOn) days.add(key);
    }
  }
  return [...days].sort();
}

/**
 * The term whose dates contain a day, or null when the day falls in a vacation.
 *
 * Generic over the row so the caller keeps whatever else it carried — an event is labelled
 * with the term's name *and* its academic year, and a function that returned only the name
 * would send the caller back to look the year up a second time.
 */
export function termForDate<Term extends { startsOn: string; endsOn: string }>(terms: Term[], dateKey: string): Term | null {
  return terms.find((term) => dateKey >= term.startsOn && dateKey <= term.endsOn) ?? null;
}

/** The rows of the calendar CSV, in the order the screen lists them. */
export function calendarCsvRows(events: CalendarEventRow[]): Array<Array<string | number | null>> {
  return [
    ["Start date", "End date", "Start time", "End time", "Days", "Event", "Kind", "Audience", "Term", "Academic year", "Details"],
    ...events.map((event) => [
      event.startDate,
      event.endDate,
      event.startTime,
      event.endTime,
      event.dayCount,
      event.title,
      event.categoryLabel,
      event.audienceLabel,
      event.termName,
      event.academicYearName,
      event.description,
    ]),
  ];
}

/**
 * Reads the calendar for a window.
 *
 * Runs inside the caller's tenant transaction, so row-level security has already decided
 * which school's rows exist; the filter by school is what the query needs, not what makes
 * it safe. Events are matched by overlap rather than by start, so a holiday that began
 * before the window and ends inside it is still in the window — which is the difference
 * between a calendar and a list of anniversaries.
 */
export async function getCalendarWorkspace({
  tx,
  schoolId,
  roles,
  from,
  to,
  classId,
  category,
}: {
  tx: TransactionClient;
  schoolId: string;
  roles: SchoolRole[];
  /** `YYYY-MM-DD`; defaults to a month behind today. */
  from?: string | null;
  /** `YYYY-MM-DD`; defaults to a year ahead. */
  to?: string | null;
  /** Narrow to one class, `"whole-school"` for events with no class, or null for both. */
  classId?: string | null;
  category?: CalendarCategory | null;
}): Promise<CalendarWorkspaceData> {
  const today = accraDateKey();
  const rangeFrom = from && isDateKey(from) ? from : shiftDays(today, -CALENDAR_DAYS_BEFORE);
  const rangeTo = to && isDateKey(to) && to >= rangeFrom ? to : shiftDays(today, CALENDAR_DAYS_AHEAD);

  const [eventRows, termRows, classRows, holidayRows] = await Promise.all([
    tx.calendarEvent.findMany({
      where: {
        schoolId,
        startsAt: { lte: atUtc(rangeTo, "23:59") },
        OR: [{ startsAt: { gte: atUtc(rangeFrom, null) } }, { endsAt: { gte: atUtc(rangeFrom, null) } }],
        ...(category ? { category } : {}),
        ...(classId === "whole-school" ? { classId: null } : classId ? { classId } : {}),
      },
      include: { schoolClass: { select: { name: true, stream: true, isActive: true } } },
      orderBy: [{ startsAt: "asc" }, { title: "asc" }],
      take: MAX_CALENDAR_ROWS + 1,
    }),
    // Every term rather than only the overlapping ones: a school holds a handful, the
    // active one is needed even when the window sits in a vacation, and deciding overlap
    // in one place keeps the labels and the closure counts agreeing with each other.
    tx.term.findMany({
      where: { schoolId },
      include: { academicYear: { select: { name: true, status: true } } },
      orderBy: [{ startsOn: "asc" }, { termNumber: "asc" }],
      take: 60,
    }),
    tx.schoolClass.findMany({
      where: { schoolId, isActive: true },
      select: { id: true, name: true, stream: true },
      orderBy: [{ level: "asc" }, { name: "asc" }],
      take: MAX_CALENDAR_ROWS,
    }),
    /**
     * Every whole-school holiday the calendar holds, read separately from the window.
     *
     * The days a term is closed are a fact about the term, not about the slice of the
     * calendar somebody happens to be looking at: a headteacher who narrows to November
     * still needs to know that the term has seven days off in it, and a count that quietly
     * fell to two because the window started late would be read as the truth. The same
     * goes for the category and class filters — asking for meetings only does not make the
     * holidays stop closing the school.
     */
    tx.calendarEvent.findMany({
      where: { schoolId, category: "HOLIDAY", allDay: true, classId: null },
      select: { startsAt: true, endsAt: true },
      orderBy: { startsAt: "asc" },
      take: MAX_CALENDAR_ROWS,
    }),
  ]);

  const holidayWindows = holidayRows.map((row) => ({
    category: "HOLIDAY" as const,
    allDay: true,
    classId: null,
    ...eventWindowOf({ allDay: true, startsAt: row.startsAt, endsAt: row.endsAt }),
  }));

  const truncated = eventRows.length > MAX_CALENDAR_ROWS;
  const termWindows = termRows.map((term) => ({
    id: term.id,
    name: term.name,
    academicYearId: term.academicYearId,
    academicYearName: term.academicYear.name,
    startsOn: accraDateKey(term.startsOn),
    endsOn: accraDateKey(term.endsOn),
    isActive: term.status === "ACTIVE" && term.academicYear.status === "ACTIVE",
  }));

  const events: CalendarEventRow[] = eventRows.slice(0, MAX_CALENDAR_ROWS).map((row) => {
    const window = eventWindowOf({ allDay: row.allDay, startsAt: row.startsAt, endsAt: row.endsAt });
    const term = termForDate(termWindows, window.startDate);
    return {
      id: row.id,
      title: row.title,
      description: row.description?.trim() ? row.description.trim() : null,
      category: row.category,
      categoryLabel: CATEGORY_LABELS[row.category] ?? row.category,
      allDay: row.allDay,
      ...window,
      datesLabel: eventDatesLabelOf(window),
      classId: row.classId,
      className: row.schoolClass?.name ?? null,
      classStream: row.schoolClass?.stream ?? "",
      audienceLabel: row.schoolClass ? `${row.schoolClass.name}${row.schoolClass.stream ? ` ${row.schoolClass.stream}` : ""}` : "Whole school",
      termName: term?.name ?? null,
      academicYearName: term?.academicYearName ?? null,
      isToday: window.startDate <= today && (window.endDate ?? window.startDate) >= today,
      isUpcoming: window.startDate > today,
      isPast: (window.endDate ?? window.startDate) < today,
    };
  });

  const activeTerm = termWindows.find((term) => term.isActive) ?? null;
  const terms: CalendarTermRow[] = termWindows
    // Only terms that touch the window are worth rendering beside it, but the closure
    // count belongs to whichever term is active, so it is computed for every one.
    .filter((term) => term.endsOn >= rangeFrom && term.startsOn <= rangeTo)
    .map((term) => ({ ...term, closureDays: closureDaysWithin(term.startsOn, term.endsOn, holidayWindows) }));

  const months = new Map<string, CalendarEventRow[]>();
  for (const event of events) {
    const key = event.startDate.slice(0, 7);
    const list = months.get(key);
    if (list) list.push(event);
    else months.set(key, [event]);
  }

  const monthLabel = (key: string) => MONTH_LABEL.format(new Date(`${key}-01T00:00:00.000Z`));

  return {
    canManage: isLeadership(roles),
    today,
    range: { from: rangeFrom, to: rangeTo },
    events,
    months: [...months].map(([key, list]) => ({ key, label: monthLabel(key), events: list })),
    nextUp: events.filter((event) => event.isToday || event.isUpcoming).slice(0, 6),
    terms,
    activeTerm,
    classes: classRows,
    categories: CALENDAR_CATEGORIES.map((value) => ({ value, label: CATEGORY_LABELS[value] })),
    counts: {
      inWindow: events.length,
      upcoming: events.filter((event) => event.isUpcoming).length,
      thisMonth: events.filter((event) => event.startDate.startsWith(today.slice(0, 7))).length,
      holidaysAhead: events.filter((event) => event.category === "HOLIDAY" && (event.isUpcoming || event.isToday)).length,
      closureDaysInActiveTerm: activeTerm ? closureDaysWithin(activeTerm.startsOn, activeTerm.endsOn, holidayWindows).length : 0,
      outsideAnyTerm: events.filter((event) => !event.termName).length,
    },
    limits: { titleMax: CALENDAR_TITLE_MAX, descriptionMax: CALENDAR_DESCRIPTION_MAX, maxSpanDays: CALENDAR_MAX_SPAN_DAYS },
    truncated,
  };
}

/**
 * The changes an edit makes, in words, for the audit row and the confirmation message.
 *
 * Compared field by field so that a form submitted unchanged is refused rather than
 * logged: "Calendar event changed" with nothing changed teaches a headteacher to distrust
 * the log, and a school's calendar is exactly the kind of record people argue from later.
 */
export function calendarChangesOf(
  before: { title: string; description: string | null; category: CalendarCategory; allDay: boolean; startsAt: Date; endsAt: Date | null; classId: string | null },
  after: { title: string; description: string | null; category: CalendarCategory; allDay: boolean; startsAt: Date; endsAt: Date | null; classId: string | null },
  labels: { className: string | null; previousClassName: string | null },
): string[] {
  const changes: string[] = [];
  const beforeWindow = eventWindowOf(before);
  const afterWindow = eventWindowOf(after);
  // Trimmed here as well as by the caller: a description of only spaces is no description,
  // and calling that a change would refuse a form that in fact said the same thing.
  const beforeDetails = before.description?.trim() ?? "";
  const afterDetails = after.description?.trim() ?? "";
  if (before.title !== after.title) changes.push(`title “${before.title}” → “${after.title}”`);
  if (beforeDetails !== afterDetails) changes.push("details");
  if (before.category !== after.category) changes.push(`kind ${CATEGORY_LABELS[before.category] ?? before.category} → ${CATEGORY_LABELS[after.category] ?? after.category}`);
  if (beforeWindow.startDate !== afterWindow.startDate || beforeWindow.endDate !== afterWindow.endDate || beforeWindow.startTime !== afterWindow.startTime || beforeWindow.endTime !== afterWindow.endTime) {
    changes.push(`dates ${eventDatesLabelOf(beforeWindow)} → ${eventDatesLabelOf(afterWindow)}`);
  }
  if (before.classId !== after.classId) {
    changes.push(`audience ${labels.previousClassName ?? "whole school"} → ${labels.className ?? "whole school"}`);
  }
  return changes;
}
