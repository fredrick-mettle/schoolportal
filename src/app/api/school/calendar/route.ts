import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { isDatabaseError, isUniqueConflict } from "@/lib/db/errors";
import { withTenantContext } from "@/lib/tenancy/context";
import {
  CALENDAR_BODY_LIMIT,
  CALENDAR_CATEGORIES,
  CALENDAR_DESCRIPTION_MAX,
  CALENDAR_MANAGE_ROLES,
  CALENDAR_ROLES,
  CALENDAR_TITLE_MAX,
  calendarChangesOf,
  calendarDatesOf,
  eventDatesLabelOf,
  eventWindowOf,
  getCalendarWorkspace,
} from "@/server/services/calendar";

export const runtime = "nodejs";

/**
 * The school calendar.
 *
 * Read by everybody the school employs, written by leadership: a teacher has to know that
 * Friday is a public holiday, and does not get to decide that it is. The academic years
 * and terms — the shape of the year — stay in School setup; this is what happens inside
 * them, and what closes the school for a day.
 */

const id = z.string().uuid("Choose an event from this school's calendar.");
const dateKey = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date, as YYYY-MM-DD.");
const clockTime = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time, for example 15:00.");
const title = z
  .string()
  .trim()
  .min(1, "Give the event a title somebody can read on a notice board.")
  .max(CALENDAR_TITLE_MAX, `Keep the title under ${CALENDAR_TITLE_MAX} characters.`);
const description = z
  .string()
  .trim()
  .max(CALENDAR_DESCRIPTION_MAX, `Keep the details under ${CALENDAR_DESCRIPTION_MAX} characters.`)
  .optional();
/** An empty string is how the form says "the whole school", and it is not an id. */
const classField = z.union([z.literal(""), z.string().uuid("Choose a class from this school.")]).optional();

const payloadSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create-event"),
    title,
    category: z.enum(CALENDAR_CATEGORIES, { message: "Choose what kind of day this is." }),
    allDay: z.boolean(),
    startDate: dateKey,
    endDate: dateKey.optional(),
    startTime: clockTime.optional(),
    endTime: clockTime.optional(),
    description,
    classId: classField,
  }),
  z.object({
    action: z.literal("update-event"),
    eventId: id,
    title,
    category: z.enum(CALENDAR_CATEGORIES, { message: "Choose what kind of day this is." }),
    allDay: z.boolean(),
    startDate: dateKey,
    endDate: dateKey.optional(),
    startTime: clockTime.optional(),
    endTime: clockTime.optional(),
    description,
    classId: classField,
  }),
  z.object({ action: z.literal("delete-event"), eventId: id }),
]);

type CalendarPayload = z.infer<typeof payloadSchema>;

class CalendarActionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const CALENDAR_ENTITY = "CalendarEvent";

async function writeAudit(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  schoolId: string,
  actorUserId: string,
  action: string,
  entityId: string | null,
  details: Record<string, unknown>,
) {
  await tx.schoolAuditLog.create({
    data: { schoolId, actorUserId, action, entityType: CALENDAR_ENTITY, entityId, details: { source: "school_calendar", ...details } },
  });
}

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => CALENDAR_ROLES.includes(role))) {
    return NextResponse.json({ error: "The school calendar is available to this school's staff." }, { status: 403 });
  }

  const params = new URL(request.url).searchParams;
  const from = params.get("from");
  const to = params.get("to");
  const classId = params.get("classId");
  const category = params.get("category");
  // An unknown filter is refused rather than quietly dropped: a calendar that answers a
  // narrower question with a wider list looks like it worked and is not what was asked for.
  if (category && !CALENDAR_CATEGORIES.includes(category as (typeof CALENDAR_CATEGORIES)[number])) {
    return NextResponse.json({ error: "That is not a kind of event this calendar holds." }, { status: 400 });
  }
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) {
    return NextResponse.json({ error: "Choose a window as two dates, YYYY-MM-DD." }, { status: 400 });
  }
  if (classId && classId !== "whole-school" && !/^[0-9a-f-]{36}$/i.test(classId)) {
    return NextResponse.json({ error: "Choose a class from this school." }, { status: 400 });
  }

  try {
    const data = await withTenantContext(context.schoolId, (tx) =>
      getCalendarWorkspace({
        tx,
        schoolId: context.schoolId,
        roles: context.roles,
        from,
        to,
        classId: classId || null,
        category: (category as (typeof CALENDAR_CATEGORIES)[number]) || null,
      }),
    );
    return NextResponse.json(data);
  } catch (error) {
    console.error("School calendar could not be read.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The school calendar could not be read. Try again or contact support." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => CALENDAR_MANAGE_ROLES.includes(role))) {
    return NextResponse.json({ error: "Only a school administrator or headteacher can change the school calendar." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > CALENDAR_BODY_LIMIT) {
    return NextResponse.json({ error: "That calendar request is too large." }, { status: 413 });
  }
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "Send a valid calendar form." }, { status: 400 });
  }
  if (Buffer.byteLength(bodyText, "utf8") > CALENDAR_BODY_LIMIT) {
    return NextResponse.json({ error: "That calendar request is too large." }, { status: 413 });
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Send a valid calendar form." }, { status: 400 });
  }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the submitted fields." }, { status: 400 });

  const payload: CalendarPayload = parsed.data;

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new CalendarActionError(403, "This school workspace is suspended.");

      if (payload.action === "delete-event") {
        const existing = await tx.calendarEvent.findFirst({
          where: { schoolId: context.schoolId, id: payload.eventId },
          include: { schoolClass: { select: { name: true, stream: true } } },
        });
        if (!existing) throw new CalendarActionError(404, "That event is not on this school's calendar.");

        const window = eventWindowOf({ allDay: existing.allDay, startsAt: existing.startsAt, endsAt: existing.endsAt });
        await tx.calendarEvent.delete({ where: { id: existing.id } });
        // Recorded with everything it said. A date that disappears from a calendar is the
        // kind of thing a school argues about in March, and "somebody removed it" is not
        // an answer; "Mrs Addo removed Speech Day, which was on 5 December" is.
        await writeAudit(tx, context.schoolId, context.userId, "CALENDAR_EVENT_DELETED", existing.id, {
          eventTitle: existing.title,
          eventCategory: existing.category,
          eventDates: eventDatesLabelOf(window),
          ...(existing.schoolClass ? { classLabel: `${existing.schoolClass.name}${existing.schoolClass.stream ? ` ${existing.schoolClass.stream}` : ""}` } : {}),
        });
        return { message: `${existing.title} was taken off the calendar.` };
      }

      const dates = calendarDatesOf({
        allDay: payload.allDay,
        startDate: payload.startDate,
        endDate: payload.endDate ?? null,
        startTime: payload.startTime ?? null,
        endTime: payload.endTime ?? null,
      });
      if (!dates.ok) throw new CalendarActionError(400, dates.error);

      const nextClassId = payload.classId && payload.classId !== "" ? payload.classId : null;
      let className: string | null = null;
      if (nextClassId) {
        const schoolClass = await tx.schoolClass.findFirst({
          where: { schoolId: context.schoolId, id: nextClassId },
          select: { id: true, name: true, stream: true, isActive: true },
        });
        if (!schoolClass) throw new CalendarActionError(404, "Choose a class from this school.");
        // Archiving a class keeps its records and stops new ones: an excursion for a class
        // that no longer runs is a mistake, and this is the cheapest place to catch it.
        if (!schoolClass.isActive) {
          throw new CalendarActionError(409, `${schoolClass.name}${schoolClass.stream ? ` ${schoolClass.stream}` : ""} is archived. Put the event on the whole school, or on a class that still runs.`);
        }
        className = `${schoolClass.name}${schoolClass.stream ? ` ${schoolClass.stream}` : ""}`;
      }

      const nextDescription = payload.description?.trim() ? payload.description.trim() : null;

      if (payload.action === "create-event") {
        // Refused in words before the database refuses it in a constraint: the index sees
        // "Speech Day" and "speech day" as two events, and a school does not.
        const duplicate = await tx.calendarEvent.findFirst({
          where: { schoolId: context.schoolId, startsAt: dates.startsAt },
          select: { id: true, title: true },
        });
        if (duplicate && duplicate.title.trim().toLowerCase() === payload.title.trim().toLowerCase()) {
          throw new CalendarActionError(409, `“${duplicate.title}” is already on the calendar at that date and time. Change it rather than adding it twice.`);
        }

        const created = await tx.calendarEvent.create({
          data: {
            schoolId: context.schoolId,
            title: payload.title.trim(),
            description: nextDescription,
            category: payload.category,
            allDay: payload.allDay,
            startsAt: dates.startsAt,
            endsAt: dates.endsAt,
            classId: nextClassId,
          },
        });
        await writeAudit(tx, context.schoolId, context.userId, "CALENDAR_EVENT_CREATED", created.id, {
          eventTitle: created.title,
          eventCategory: created.category,
          eventDates: eventDatesLabelOf(dates),
          ...(className ? { classLabel: className } : {}),
        });
        return {
          eventId: created.id,
          message: `${created.title} was added to the calendar for ${eventDatesLabelOf(dates)}${className ? `, for ${className}` : ", for the whole school"}.`,
        };
      }

      const existing = await tx.calendarEvent.findFirst({
        where: { schoolId: context.schoolId, id: payload.eventId },
        include: { schoolClass: { select: { name: true, stream: true } } },
      });
      if (!existing) throw new CalendarActionError(404, "That event is not on this school's calendar.");

      const previousClassName = existing.schoolClass ? `${existing.schoolClass.name}${existing.schoolClass.stream ? ` ${existing.schoolClass.stream}` : ""}` : null;
      const changes = calendarChangesOf(
        existing,
        { title: payload.title.trim(), description: nextDescription, category: payload.category, allDay: payload.allDay, startsAt: dates.startsAt, endsAt: dates.endsAt, classId: nextClassId },
        { className, previousClassName },
      );
      if (!changes.length) throw new CalendarActionError(409, "Nothing to save: the calendar already says that.");

      // Moved onto a date another event with the same title already holds? The index
      // would refuse it; this says so in words first and names the event in the way.
      if (existing.startsAt.getTime() !== dates.startsAt.getTime() || existing.title.trim() !== payload.title.trim()) {
        const clash = await tx.calendarEvent.findFirst({
          where: { schoolId: context.schoolId, startsAt: dates.startsAt, id: { not: existing.id } },
          select: { id: true, title: true },
        });
        if (clash && clash.title.trim().toLowerCase() === payload.title.trim().toLowerCase()) {
          throw new CalendarActionError(409, `“${clash.title}” is already on the calendar at that date and time. Change one of them rather than holding both.`);
        }
      }

      const updated = await tx.calendarEvent.update({
        where: { id: existing.id },
        data: {
          title: payload.title.trim(),
          description: nextDescription,
          category: payload.category,
          allDay: payload.allDay,
          startsAt: dates.startsAt,
          endsAt: dates.endsAt,
          classId: nextClassId,
        },
      });
      await writeAudit(tx, context.schoolId, context.userId, "CALENDAR_EVENT_UPDATED", updated.id, {
        eventTitle: updated.title,
        previousDates: eventDatesLabelOf(eventWindowOf(existing)),
        changes: changes.join("; "),
      });
      return { eventId: updated.id, message: `${updated.title} was updated: ${changes.join(", ")}.` };
    });

    return NextResponse.json(result, { status: payload.action === "create-event" ? 201 : 200 });
  } catch (error) {
    if (error instanceof CalendarActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (isUniqueConflict(error)) {
      return NextResponse.json({ error: "That event is already on the calendar at the same date and time." }, { status: 409 });
    }
    // Never repeat a database error: Prisma quotes the source around the failure, which
    // would leak file paths and column names into a message a headteacher reads.
    console.error("Calendar change failed.", error instanceof Error ? error.message : "Unknown error");
    if (isDatabaseError(error)) {
      return NextResponse.json({ error: "The calendar could not be changed. Try again or contact support." }, { status: 500 });
    }
    return NextResponse.json({ error: "The calendar could not be changed. Try again or contact support." }, { status: 500 });
  }
}
