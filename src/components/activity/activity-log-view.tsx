"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarDays,
  Download,
  FileWarning,
  Filter,
  History,
  ScrollText,
  UserRound,
  UsersRound,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate, formatGhanaDateTime, formatGhanaRelative } from "@/lib/format";
import type { ActivityLogFilters, ActivityLogWorkspaceData } from "@/server/services/activity-log";

/** Tone per area, so a long list can be scanned by colour. */
const GROUP_TONES: Record<string, string> = {
  setup: "bg-slate-100 text-slate-700",
  students: "bg-blue-50 text-blue-700",
  attendance: "bg-teal-50 text-teal-700",
  fees: "bg-amber-50 text-amber-800",
  results: "bg-indigo-50 text-indigo-700",
  exports: "bg-rose-50 text-rose-700",
  access: "bg-teal-50 text-teal-800",
  platform: "bg-navy-900/10 text-navy-900",
};

type Props = {
  data: ActivityLogWorkspaceData;
  filterMessage: string | null;
  /** Where the filter form and pager navigate to. */
  basePath: string;
  heading: string;
  eyebrow: string;
  description: string;
  badge: string;
  /** `null` hides the download button (the log is still on screen). */
  exportPath: string | null;
};

export function ActivityLogView({ data, filterMessage, basePath, heading, eyebrow, description, badge, exportPath }: Props) {
  const router = useRouter();
  const { entries, filters, total, unfilteredTotal, page, totalPages, groups, entityTypes, actors, range } = data;
  const [draft, setDraft] = useState<ActivityLogFilters>(filters);

  function update<K extends keyof ActivityLogFilters>(key: K, value: ActivityLogFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function queryStringFor(source: ActivityLogFilters) {
    const params = new URLSearchParams();
    if (source.query) params.set("query", source.query);
    if (source.group) params.set("group", source.group);
    if (source.action) params.set("action", source.action);
    if (source.entityType) params.set("entityType", source.entityType);
    if (source.actorUserId) params.set("actorUserId", source.actorUserId);
    if (source.from) params.set("from", source.from);
    if (source.to) params.set("to", source.to);
    return params.toString();
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    router.push(`${basePath}?${queryStringFor({ ...draft, page: 1 })}`);
  }

  function clearFilters() {
    const blank: ActivityLogFilters = { query: "", group: null, action: "", entityType: "", actorUserId: "", from: "", to: "", page: 1 };
    setDraft(blank);
    router.push(basePath);
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams(queryStringFor(filters));
    if (nextPage > 1) params.set("page", String(nextPage));
    router.push(`${basePath}${params.toString() ? `?${params.toString()}` : ""}`);
  }

  const filtersAreActive = Boolean(filters.query || filters.group || filters.action || filters.entityType || filters.actorUserId || filters.from || filters.to);
  const exportHref = exportPath ? `${exportPath}${queryStringFor(filters) ? `?${queryStringFor(filters)}` : ""}` : null;
  const periodLabel = range.oldestAt
    ? `${formatGhanaDate(range.oldestAt)} – ${range.newestAt ? formatGhanaDate(range.newestAt) : formatGhanaDate(new Date())}`
    : "No entries recorded yet";
  const notice = filterMessage ?? data.message;

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">{heading}</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">{description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">
            <ScrollText size={15} className="text-blue-600" /> {badge}
          </span>
          {exportHref && (
            <a href={exportHref} className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}>
              <Download size={14} /> Download CSV
            </a>
          )}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 print:hidden">
        <Summary icon={History} label="Entries in this log" value={unfilteredTotal.toLocaleString("en-GH")} hint={periodLabel} />
        <Summary
          icon={Filter}
          label="Matching your filters"
          value={total.toLocaleString("en-GH")}
          hint={filtersAreActive ? `${Math.max(0, unfilteredTotal - total).toLocaleString("en-GH")} hidden by the filters` : "No filters applied"}
        />
        <Summary icon={UsersRound} label="Staff who made changes" value={actors.length.toLocaleString("en-GH")} hint={actors.length === 1 ? actors[0].label : "Named on every entry"} />
        <Summary
          icon={CalendarDays}
          label="Most recent entry"
          value={range.newestAt ? formatGhanaRelative(range.newestAt) : "—"}
          hint={range.newestAt ? formatGhanaDateTime(range.newestAt) : "Nothing has been recorded yet"}
        />
      </div>

      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm print:hidden">
        <form onSubmit={applyFilters} className="grid gap-3 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <label htmlFor="activity-search" className="field-label">Search</label>
            <input
              id="activity-search"
              className="field-control"
              type="search"
              maxLength={100}
              placeholder="A person’s name, email, or part of an action"
              value={draft.query}
              onChange={(event) => update("query", event.target.value)}
            />
          </div>
          <div>
            <label htmlFor="activity-group" className="field-label">Area</label>
            <select id="activity-group" className="field-control" value={draft.group ?? ""} onChange={(event) => update("group", (event.target.value || null) as ActivityLogFilters["group"])}>
              <option value="">All areas</option>
              {groups.map((entry) => (
                <option key={entry.group} value={entry.group}>
                  {entry.label} · {entry.count.toLocaleString("en-GH")}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="activity-actor" className="field-label">Person</label>
            <select id="activity-actor" className="field-control" value={draft.actorUserId} onChange={(event) => update("actorUserId", event.target.value)}>
              <option value="">Anyone</option>
              {actors.map((actor) => (
                <option key={actor.userId} value={actor.userId}>{actor.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="activity-entity" className="field-label">Record type</label>
            <select id="activity-entity" className="field-control" value={draft.entityType} onChange={(event) => update("entityType", event.target.value)}>
              <option value="">Any record</option>
              {entityTypes.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label} · {entry.count.toLocaleString("en-GH")}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="activity-from" className="field-label">From</label>
            <input id="activity-from" className="field-control" type="date" value={draft.from} onChange={(event) => update("from", event.target.value)} />
          </div>
          <div>
            <label htmlFor="activity-to" className="field-label">To</label>
            <input id="activity-to" className="field-control" type="date" value={draft.to} onChange={(event) => update("to", event.target.value)} />
          </div>
          <div className="flex flex-wrap items-end gap-2 lg:col-span-2">
            <button type="submit" className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>Apply filters</button>
            <button type="button" onClick={clearFilters} className={buttonClassName("secondary", "min-h-10 px-3 text-xs")} disabled={!filtersAreActive}>
              Clear
            </button>
            <p className="text-[10px] leading-5 text-slate-500">
              Dates are Ghana time and include the end day. The download respects the same filters.
            </p>
          </div>
        </form>
      </section>

      {notice && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-6 text-amber-900">
          <FileWarning size={15} className="mt-1 shrink-0" />
          <p>{notice}</p>
        </div>
      )}

      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div>
            <h2 className="text-sm font-bold text-navy-900">Recorded changes</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Newest first · showing {entries.length.toLocaleString("en-GH")} of {total.toLocaleString("en-GH")} matching entries
            </p>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-2 print:hidden">
              <button type="button" onClick={() => goToPage(page - 1)} disabled={page <= 1} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>
                Newer
              </button>
              <span className="text-[11px] font-semibold text-slate-500">Page {page} of {totalPages}</span>
              <button type="button" onClick={() => goToPage(page + 1)} disabled={page >= totalPages} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>
                Older
              </button>
            </div>
          )}
        </header>

        {entries.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <ScrollText size={26} className="mx-auto text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-slate-700">
              {unfilteredTotal === 0 ? "Nothing has been recorded in this workspace yet" : "No entry matches these filters"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-6 text-slate-500">
              {unfilteredTotal === 0
                ? "Entries appear as soon as staff create records, save a register, take a payment, or download a report."
                : "Widen the date range or clear a filter to see more of the log."}
            </p>
          </div>
        ) : (
          <ol className="divide-y divide-slate-100">
            {entries.map((entry) => (
              <li key={entry.id} className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-bold text-navy-900">{entry.actionLabel}</p>
                      <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${entry.group ? (GROUP_TONES[entry.group] ?? "bg-slate-100 text-slate-600") : "bg-rose-50 text-rose-700"}`}>
                        {entry.groupLabel}
                      </span>
                      {!entry.known && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700" title={`Stored as ${entry.action}`}>
                          Unrecognised action
                        </span>
                      )}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1"><UserRound size={12} /> {entry.actorName ?? "System"}</span>
                      {entry.actorEmail && <span className="text-slate-400">{entry.actorEmail}</span>}
                      <span className="text-slate-300">·</span>
                      <span>{entry.entityTypeLabel}{entry.subjectLabel ? ` — ${entry.subjectLabel}` : ""}</span>
                      {entry.entityId && <span className="font-mono text-[10px] text-slate-400">{entry.entityId.slice(0, 8)}</span>}
                    </p>
                    {entry.details.length > 0 && (
                      <ul className="mt-2 flex flex-wrap gap-1.5">
                        {entry.details.map((detail) => (
                          <li key={detail.label} className="rounded-lg bg-slate-50 px-2 py-1 text-[10px] leading-4 text-slate-600">
                            <span className="font-semibold text-slate-500">{detail.label}:</span> {detail.value}
                          </li>
                        ))}
                        {entry.detailsOmitted > 0 && (
                          <li className="rounded-lg bg-slate-50 px-2 py-1 text-[10px] leading-4 text-slate-400">and {entry.detailsOmitted} more</li>
                        )}
                      </ul>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xs font-semibold text-slate-700">{formatGhanaDateTime(entry.createdAt)}</p>
                    <p className="mt-0.5 text-[10px] text-slate-400">{formatGhanaRelative(entry.createdAt)}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <p className="max-w-3xl text-[11px] leading-5 text-slate-400">
        This log is append-only. SchoolDesk records an entry when a change is committed and offers no way to edit or delete
        one afterwards, so what is shown here is what happened. Entries store counts, identifiers, and the wording staff
        typed into comment fields; passwords and other credentials are never written to it, and anything that looks like a
        secret is withheld when displayed.
      </p>
    </div>
  );
}

function Summary({ icon: Icon, label, value, hint }: { icon: React.ElementType; label: string; value: string; hint: string }) {
  return (
    <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">{label}</p>
          <p className="mt-2 truncate text-2xl font-bold text-navy-900">{value}</p>
        </div>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon size={19} /></span>
      </div>
      <p className="mt-3 text-[11px] leading-5 text-slate-400">{hint}</p>
    </article>
  );
}
