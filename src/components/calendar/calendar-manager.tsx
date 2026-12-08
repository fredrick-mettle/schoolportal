"use client";

import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarDays,
  CalendarPlus,
  CircleAlert,
  Download,
  LoaderCircle,
  Pencil,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate } from "@/lib/format";
import type { CalendarCategory, CalendarEventRow, CalendarWorkspaceData } from "@/server/services/calendar";

/**
 * The school calendar: what happens inside the academic year, and which of those days
 * close the school.
 *
 * Two things this screen is for that a list of dates is not. The first is the day a
 * teacher is about to plan around: a public holiday means no register is expected, and the
 * screen says how many of those days fall in the term that is running. The second is the
 * event that falls outside every term, which is either a vacation activity or a term
 * nobody has created yet — both worth seeing rather than discovering in April.
 *
 * Leadership writes it; everybody the school employs reads it. A teacher who cannot change
 * the calendar is told so on the screen instead of being shown a button that fails.
 */

type Pending = { kind: "create" } | { kind: "edit"; event: CalendarEventRow } | { kind: "delete"; event: CalendarEventRow } | null;

function Card({ icon: Icon, title, description, children }: { icon: typeof CalendarDays; title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon size={17} /></span>
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          {description && <p className="mt-1 text-xs leading-5 text-slate-500">{description}</p>}
        </div>
      </div>
      <div className="px-4 py-4 sm:px-6">{children}</div>
    </section>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{label}</p>
      <p className={`mt-1.5 text-xl font-bold ${tone}`}>{value}</p>
    </div>
  );
}

const categoryTones: Record<CalendarCategory, "teal" | "amber" | "slate" | "red" | "blue"> = {
  HOLIDAY: "amber",
  EXAM: "red",
  MEETING: "blue",
  INSET: "teal",
  SPORTS: "teal",
  OTHER: "slate",
};

function Pill({ tone, children }: { tone: "teal" | "amber" | "slate" | "red" | "blue"; children: ReactNode }) {
  const tones = {
    teal: "bg-teal-50 text-teal-700",
    amber: "bg-amber-50 text-amber-800",
    slate: "bg-slate-100 text-slate-600",
    red: "bg-red-50 text-red-700",
    blue: "bg-blue-50 text-blue-700",
  } as const;
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${tones[tone]}`}>{children}</span>;
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block">
      <span className="block text-[11px] font-bold text-slate-700">{label}</span>
      <span className="mt-1.5 block">{children}</span>
      {hint && <span className="mt-1 block text-[10px] leading-4 text-slate-500">{hint}</span>}
    </label>
  );
}

export function CalendarManager({
  data,
  filters,
  filterMessage,
}: {
  data: CalendarWorkspaceData;
  /** What the page actually applied, so the filter controls show the truth rather than a default. */
  filters: { category: string | null; classId: string | null };
  filterMessage: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<CalendarCategory>("HOLIDAY");
  const [allDay, setAllDay] = useState(true);
  const [startDate, setStartDate] = useState(data.today);
  const [endDate, setEndDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [classId, setClassId] = useState("");
  const [description, setDescription] = useState("");

  const [filterKind, setFilterKind] = useState(filters.category ?? "");
  const [filterAudience, setFilterAudience] = useState(filters.classId ?? "");
  const [filterFrom, setFilterFrom] = useState(data.range.from);
  const [filterTo, setFilterTo] = useState(data.range.to);

  function openPending(next: Pending) {
    setPending(next);
    setNotice(null);
    setError(null);
    if (next?.kind === "edit") {
      setTitle(next.event.title);
      setCategory(next.event.category);
      setAllDay(next.event.allDay);
      setStartDate(next.event.startDate);
      setEndDate(next.event.endDate ?? "");
      setStartTime(next.event.startTime ?? "");
      setEndTime(next.event.endTime ?? "");
      setClassId(next.event.classId ?? "");
      setDescription(next.event.description ?? "");
      return;
    }
    if (next?.kind === "create") {
      setTitle("");
      setCategory("HOLIDAY");
      setAllDay(true);
      setStartDate(data.today);
      setEndDate("");
      setStartTime("");
      setEndTime("");
      setClassId("");
      setDescription("");
    }
  }

  async function submit(event: FormEvent, payload: Record<string, unknown>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/school/calendar", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
      if (!response.ok || !result?.message) {
        setError(result?.error ?? `The request failed with status ${response.status}. Nothing was changed.`);
        return;
      }
      setNotice(result.message);
      setPending(null);
      router.refresh();
    } catch {
      setError("The network did not answer, so nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  /** The event form, shared by adding and editing: one shape, so the two cannot drift. */
  function eventFields(payloadAction: "create-event" | "update-event", eventId?: string) {
    const payload: Record<string, unknown> = {
      action: payloadAction,
      title,
      category,
      allDay,
      startDate,
      // An empty string is not a date and not a time, so it is left out rather than sent:
      // the schema would refuse it and the refusal would be about a field nobody filled in.
      ...(endDate ? { endDate } : {}),
      ...(allDay ? {} : startTime ? { startTime } : {}),
      ...(allDay ? {} : endTime ? { endTime } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(classId ? { classId } : {}),
      ...(eventId ? { eventId } : {}),
    };
    return payload;
  }

  function queryStringFor(source: { from: string; to: string; category: string; classId: string }) {
    const params = new URLSearchParams();
    if (source.from) params.set("from", source.from);
    if (source.to) params.set("to", source.to);
    if (source.category) params.set("category", source.category);
    if (source.classId) params.set("classId", source.classId);
    return params.toString();
  }

  const appliedQuery = queryStringFor({ from: data.range.from, to: data.range.to, category: filters.category ?? "", classId: filters.classId ?? "" });
  const exportHref = `/api/school/calendar/export${appliedQuery ? `?${appliedQuery}` : ""}`;

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    router.push(`/dashboard/calendar?${queryStringFor({ from: filterFrom, to: filterTo, category: filterKind, classId: filterAudience })}`);
  }

  const activeTermRow = data.terms.find((term) => term.id === data.activeTerm?.id) ?? null;
  const closureDays = activeTermRow?.closureDays ?? [];

  return (
    <div className="mx-auto max-w-[1500px] px-4 py-6 sm:px-7 sm:py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="eyebrow">School workspace</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">School calendar</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">
            {data.canManage
              ? "What happens inside the academic year: the holidays that close the school, exam weeks, inset days, speech day, meetings, and one class's excursion. Academic years and terms themselves are set in School setup."
              : "What happens inside the academic year, so you can see the holidays, exam weeks and meetings before you plan a register around them. Adding and changing dates is done by a school administrator or headteacher."}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
          <a href={exportHref} className={buttonClassName("secondary", "min-h-10 text-xs")}>
            <Download size={15} /> Download CSV
          </a>
          {data.canManage && (
            <button type="button" onClick={() => openPending({ kind: "create" })} className={buttonClassName("primary", "min-h-10 text-xs")}>
              <CalendarPlus size={15} /> Add an event
            </button>
          )}
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">
            <ShieldCheck size={15} className="text-blue-600" /> {data.canManage ? "Leadership can make changes" : "Read-only calendar"}
          </span>
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Metric label="In this window" value={data.counts.inWindow.toLocaleString("en-GH")} tone="text-navy-900" />
        <Metric label="Still to come" value={data.counts.upcoming.toLocaleString("en-GH")} tone="text-blue-700" />
        <Metric label="This month" value={data.counts.thisMonth.toLocaleString("en-GH")} tone="text-slate-700" />
        <Metric label="Holidays ahead" value={data.counts.holidaysAhead.toLocaleString("en-GH")} tone={data.counts.holidaysAhead ? "text-amber-700" : "text-slate-400"} />
        <Metric
          label={data.activeTerm ? `Days closed in ${data.activeTerm.name}` : "Days closed this term"}
          value={data.counts.closureDaysInActiveTerm ? data.counts.closureDaysInActiveTerm.toLocaleString("en-GH") : "None"}
          tone={data.counts.closureDaysInActiveTerm ? "text-teal-700" : "text-slate-400"}
        />
      </div>

      {filterMessage && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
          <TriangleAlert size={15} className="mt-0.5 shrink-0" /> {filterMessage}
        </p>
      )}
      {notice && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-xs leading-5 text-teal-900">
          <CircleAlert size={15} className="mt-0.5 shrink-0" /> {notice}
        </p>
      )}
      {error && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs leading-5 text-red-800">
          <TriangleAlert size={15} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {closureDays.length > 0 && data.activeTerm && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-4 sm:px-6">
          <h2 className="flex items-center gap-2 text-sm font-bold text-amber-900"><CalendarDays size={16} /> {closureDays.length} {closureDays.length === 1 ? "day" : "days"} in {data.activeTerm.name} {closureDays.length === 1 ? "is" : "are"} marked as a whole-school holiday</h2>
          <p className="mt-1 text-xs leading-5 text-amber-800">
            No register is expected on these days, and no marks are owed for them. They are counted from every whole-school public holiday on this calendar, not only from the ones in the window below, so narrowing the window does not make a holiday stop closing the school — and taking one off the calendar takes the day off this list.
          </p>
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {closureDays.map((day) => (
              <li key={day} className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[10px] font-semibold text-amber-900">{formatGhanaDate(`${day}T00:00:00.000Z`, { weekday: "short", day: "2-digit", month: "short" })}</li>
            ))}
          </ul>
        </div>
      )}

      {data.counts.outsideAnyTerm > 0 && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600">
          <CircleAlert size={15} className="mt-0.5 shrink-0 text-slate-400" />
          {data.counts.outsideAnyTerm} {data.counts.outsideAnyTerm === 1 ? "event falls" : "events fall"} outside every term on record — usually a vacation activity, or a term that has not been created in School setup yet.
        </p>
      )}

      {pending && (
        <div className="mt-5 space-y-4">
          {pending.kind === "delete" ? (
            <Card icon={Trash2} title="Remove this event from the calendar" description={`${pending.event.title} — ${pending.event.datesLabel}`}>
              <p className="text-xs leading-5 text-slate-600">
                Removing it does not undo anything that happened on the day: registers already saved, marks already recorded and messages already recorded all stay. The removal is written to the activity log with the dates it carried, so the calendar can be argued from later.
              </p>
              <form onSubmit={(event) => submit(event, { action: "delete-event", eventId: pending.event.id })} className="mt-4 flex flex-wrap gap-2">
                <button type="submit" disabled={busy} className={buttonClassName("danger", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Trash2 size={15} />} Remove from the calendar</button>
                <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("secondary", "min-h-10 text-xs")}>Keep it</button>
              </form>
            </Card>
          ) : (
            <Card
              icon={CalendarPlus}
              title={pending.kind === "create" ? "Add an event to the calendar" : `Change ${pending.event.title}`}
              description={pending.kind === "create" ? "A whole day, a run of days, or one event with a clock time. Nothing is sent to anybody from here." : "The calendar keeps no history of its own; the activity log records what changed and who changed it."}
            >
              <form onSubmit={(event) => submit(event, eventFields(pending.kind === "create" ? "create-event" : "update-event", pending.kind === "edit" ? pending.event.id : undefined))} className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="sm:col-span-2">
                    <Field label="What is it called" htmlFor="event-title" hint={`${title.trim().length}/${data.limits.titleMax} characters`}>
                      <input id="event-title" className="field-control" required maxLength={data.limits.titleMax} value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)} placeholder="Independence Day" />
                    </Field>
                  </div>
                  <Field label="Kind of day" htmlFor="event-category">
                    <select id="event-category" className="field-control" value={category} disabled={busy} onChange={(event) => setCategory(event.target.value as CalendarCategory)}>
                      {data.categories.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Who it is for" htmlFor="event-class">
                    <select id="event-class" className="field-control" value={classId} disabled={busy} onChange={(event) => setClassId(event.target.value)}>
                      <option value="">Whole school</option>
                      {data.classes.map((schoolClass) => (
                        <option key={schoolClass.id} value={schoolClass.id}>{schoolClass.name}{schoolClass.stream ? ` ${schoolClass.stream}` : ""}</option>
                      ))}
                    </select>
                  </Field>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label="First day" htmlFor="event-start">
                    <input id="event-start" type="date" className="field-control" required value={startDate} disabled={busy} onChange={(event) => setStartDate(event.target.value)} />
                  </Field>
                  <Field label="Last day" htmlFor="event-end" hint="Leave blank for a single day. The last day is included.">
                    <input id="event-end" type="date" className="field-control" min={startDate} value={endDate} disabled={busy} onChange={(event) => setEndDate(event.target.value)} />
                  </Field>
                  <Field label="Starts at" htmlFor="event-start-time" hint={allDay ? "A whole day has no clock time." : "24-hour, for example 15:00."}>
                    <input id="event-start-time" type="time" className="field-control" value={startTime} disabled={busy || allDay} onChange={(event) => setStartTime(event.target.value)} />
                  </Field>
                  <Field label="Ends at" htmlFor="event-end-time" hint="Optional: an assembly that starts at 07:30 needs no finishing hour.">
                    <input id="event-end-time" type="time" className="field-control" value={endTime} disabled={busy || allDay} onChange={(event) => setEndTime(event.target.value)} />
                  </Field>
                </div>

                <label htmlFor="event-all-day" className="flex w-fit items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700">
                  <input id="event-all-day" type="checkbox" className="h-4 w-4 rounded border-slate-300" checked={allDay} disabled={busy} onChange={(event) => setAllDay(event.target.checked)} />
                  A whole day, or whole days
                </label>

                <Field label="Details" htmlFor="event-description" hint={`${description.trim().length}/${data.limits.descriptionMax} characters. Read on the screen and in the CSV; never sent to anybody.`}>
                  <textarea id="event-description" rows={2} className="field-control text-xs" maxLength={data.limits.descriptionMax} value={description} disabled={busy} onChange={(event) => setDescription(event.target.value)} placeholder="School closed. No register expected." />
                </Field>

                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={busy || !title.trim() || !startDate} className={buttonClassName("primary", "min-h-10 text-xs")}>
                    {busy ? <LoaderCircle size={15} className="animate-spin" /> : pending.kind === "create" ? <CalendarPlus size={15} /> : <Pencil size={15} />}
                    {pending.kind === "create" ? "Add to the calendar" : "Save the changes"}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("secondary", "min-h-10 text-xs")}>Cancel</button>
                </div>
              </form>
            </Card>
          )}
        </div>
      )}

      {data.nextUp.length > 0 && (
        <div className="mt-5">
          <Card icon={CalendarDays} title="Next up" description="The nearest events on this calendar, whichever month they fall in.">
            <ul className="grid gap-2 lg:grid-cols-2">
              {data.nextUp.map((event) => (
                <li key={event.id} className="flex items-start gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-800">{event.title}</span>
                      <Pill tone={categoryTones[event.category] ?? "slate"}>{event.categoryLabel}</Pill>
                      {event.isToday && <Pill tone="teal">Today</Pill>}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-slate-500">{event.datesLabel} · {event.audienceLabel}{event.termName ? ` · ${event.termName}` : " · outside any term"}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <div className="mt-5">
        <Card icon={CalendarDays} title="Narrow the window" description="The calendar reads a month behind today and a year ahead unless you ask for another window.">
          <form onSubmit={applyFilters} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="From" htmlFor="filter-from">
              <input id="filter-from" type="date" className="field-control" value={filterFrom} onChange={(event) => setFilterFrom(event.target.value)} />
            </Field>
            <Field label="To" htmlFor="filter-to">
              <input id="filter-to" type="date" className="field-control" min={filterFrom} value={filterTo} onChange={(event) => setFilterTo(event.target.value)} />
            </Field>
            <Field label="Kind of day" htmlFor="filter-kind">
              <select id="filter-kind" className="field-control" value={filterKind} onChange={(event) => setFilterKind(event.target.value)}>
                <option value="">Every kind</option>
                {data.categories.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </Field>
            <Field label="Who it is for" htmlFor="filter-audience">
              <select id="filter-audience" className="field-control" value={filterAudience} onChange={(event) => setFilterAudience(event.target.value)}>
                <option value="">Whole school and classes</option>
                <option value="whole-school">Whole school only</option>
                {data.classes.map((schoolClass) => (
                  <option key={schoolClass.id} value={schoolClass.id}>{schoolClass.name}{schoolClass.stream ? ` ${schoolClass.stream}` : ""}</option>
                ))}
              </select>
            </Field>
            <div className="flex items-end gap-2">
              <button type="submit" className={buttonClassName("primary", "min-h-10 text-xs")}>Show</button>
              <button type="button" onClick={() => router.push("/dashboard/calendar")} className={buttonClassName("secondary", "min-h-10 text-xs")}>Reset</button>
            </div>
          </form>
        </Card>
      </div>

      <div className="mt-5 space-y-4">
        {data.months.length === 0 ? (
          <Card icon={CalendarDays} title="Nothing on the calendar in this window" description={`${data.range.from} to ${data.range.to}`}>
            <p className="text-xs leading-5 text-slate-600">
              {data.canManage
                ? "Add the holidays, exam weeks and meetings the school already knows about: a calendar nobody filled in is a calendar nobody checks."
                : "Ask a school administrator or headteacher to add the events this school is working to."}
            </p>
          </Card>
        ) : (
          data.months.map((month) => (
            <Card key={month.key} icon={CalendarDays} title={month.label} description={`${month.events.length} ${month.events.length === 1 ? "event" : "events"}`}>
              <ul className="space-y-2">
                {month.events.map((event) => (
                  <li key={event.id} className="rounded-xl border border-slate-200 px-3 py-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-800">
                          {event.title}
                          <Pill tone={categoryTones[event.category] ?? "slate"}>{event.categoryLabel}</Pill>
                          {event.isToday && <Pill tone="teal">Today</Pill>}
                          {event.isPast && <Pill tone="slate">Past</Pill>}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">{event.datesLabel}</p>
                        <p className="mt-0.5 text-[10px] text-slate-400">
                          {event.audienceLabel}{event.termName ? ` · ${event.termName}, ${event.academicYearName}` : " · outside any term on record"}
                        </p>
                        {event.description && <p className="mt-1 text-[11px] leading-4 text-slate-600">{event.description}</p>}
                      </div>
                      {data.canManage && (
                        <div className="flex shrink-0 gap-1.5 print:hidden">
                          <button type="button" disabled={busy} onClick={() => openPending({ kind: "edit", event })} className="rounded-lg border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50">Change</button>
                          <button type="button" disabled={busy} onClick={() => openPending({ kind: "delete", event })} className="rounded-lg border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-red-700 hover:bg-red-50">Remove</button>
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))
        )}
        {data.truncated && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
            This window holds more events than one page carries, so only the first {data.events.length} are listed. Narrow the window to see the rest.
          </p>
        )}
      </div>

      {data.terms.length > 0 && (
        <div className="mt-5">
          <Card icon={CalendarDays} title="Terms in this window" description="Set in School setup. The calendar reads them to say which term an event falls in, and to count the days marked as closed.">
            <ul className="space-y-2">
              {data.terms.map((term) => (
                <li key={term.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-700">
                    {term.name}
                    <Pill tone="slate">{term.academicYearName}</Pill>
                    {term.isActive && <Pill tone="teal">Running now</Pill>}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {formatGhanaDate(`${term.startsOn}T00:00:00.000Z`)} – {formatGhanaDate(`${term.endsOn}T00:00:00.000Z`)}
                    {term.isActive ? ` · ${term.closureDays.length} ${term.closureDays.length === 1 ? "day" : "days"} marked as closed in this window` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </div>
  );
}
