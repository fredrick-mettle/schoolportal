"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlarmClock,
  Check,
  Copy,
  Filter,
  Inbox,
  KeyRound,
  LoaderCircle,
  MailWarning,
  TriangleAlert,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDateTime, formatGhanaRelative } from "@/lib/format";
import type { OutboxFilters, OutboxWorkspaceData, RevealedMessage } from "@/server/services/notification-outbox";

/**
 * The outbox an operator reads when SchoolDesk has no delivery provider — which is
 * every deployment today.
 *
 * Links are the reason this screen is careful. A password reset link is a working
 * credential for somebody else's account, so the list shows only that a link
 * exists and whether it still works; reading one is a deliberate act, fetched per
 * row, and recorded against the person who fetched it in System activity. Nothing
 * is rendered until it is asked for, so a screen left open, a screenshot, or a
 * browser cache does not carry live links.
 */

const STATUS_TONES: Record<string, string> = {
  RECORDED: "bg-amber-50 text-amber-800",
  SENT: "bg-teal-50 text-teal-700",
  FAILED: "bg-rose-50 text-rose-700",
};

const LINK_STATE_LABELS: Record<string, string> = {
  live: "Still usable",
  used: "Already used or replaced",
  expired: "Expired",
  unknown: "Cannot be checked",
};

type Props = {
  data: OutboxWorkspaceData;
  filterMessage: string | null;
  /** Where the filter form and pager navigate to. */
  basePath: string;
  /** Where a per-row reveal is fetched from. */
  apiBasePath?: string;
};

type RevealState = { busy: boolean; message?: RevealedMessage; error?: string };

export function NotificationOutboxView({ data, filterMessage, basePath, apiBasePath = "/api/platform/notifications" }: Props) {
  const router = useRouter();
  const { entries, filters, total, unfilteredTotal, page, totalPages, pageSize, statuses, kinds, channels, range } = data;
  const [draft, setDraft] = useState<OutboxFilters>(filters);
  const [revealed, setRevealed] = useState<Record<string, RevealState>>({});
  const [copied, setCopied] = useState<string | null>(null);

  const recordedCount = statuses.find((status) => status.value === "RECORDED")?.count ?? 0;

  function update<K extends keyof OutboxFilters>(key: K, value: OutboxFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function queryStringFor(source: OutboxFilters) {
    const params = new URLSearchParams();
    if (source.query) params.set("query", source.query);
    if (source.status) params.set("status", source.status);
    if (source.kind) params.set("kind", source.kind);
    if (source.channel) params.set("channel", source.channel);
    if (source.page > 1) params.set("page", String(source.page));
    const query = params.toString();
    return query ? `?${query}` : "";
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    router.push(`${basePath}${queryStringFor({ ...draft, page: 1 })}`);
  }

  function goToPage(nextPage: number) {
    router.push(`${basePath}${queryStringFor({ ...filters, page: nextPage })}`);
  }

  async function reveal(id: string) {
    setRevealed((current) => ({ ...current, [id]: { busy: true } }));
    try {
      const response = await fetch(`${apiBasePath}/${id}/link`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: RevealedMessage; error?: string };
      if (!response.ok || !payload.message) {
        setRevealed((current) => ({ ...current, [id]: { busy: false, error: payload.error || "Could not read this message." } }));
        return;
      }
      setRevealed((current) => ({ ...current, [id]: { busy: false, message: payload.message } }));
    } catch {
      setRevealed((current) => ({ ...current, [id]: { busy: false, error: "Could not reach the server." } }));
    }
  }

  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied((current) => (current === key ? null : current)), 2_000);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="eyebrow">Platform operations</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Recorded messages</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">
            Every message SchoolDesk wanted to send, and what became of it: what a school published to its guardians and
            staff, the absence alerts it recorded, and the password reset links it issued. With no delivery provider
            connected, each one waits here for you to hand over — the same way a teacher&apos;s initial password is handed
            over today.
          </p>
        </div>
        <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">
          <Inbox size={15} className="text-amber-600" /> Super Admin only
        </span>
      </div>

      <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-6 text-amber-900">
        <MailWarning size={17} className="mt-0.5 shrink-0" />
        <p>
          {recordedCount > 0 ? (
            <>
              <strong className="font-bold">{recordedCount.toLocaleString("en-GH")}</strong> message
              {recordedCount === 1 ? "" : "s"} are recorded and were <strong className="font-bold">not sent</strong>: this
              deployment has no provider configured. Set <code className="font-mono text-[11px]">NOTIFICATION_PROVIDER</code> to
              deliver them automatically — see the README. Nothing is ever marked sent unless a provider said so.
            </>
          ) : (
            <>
              Nothing is waiting to be handed over. Messages appear here as soon as a school publishes an announcement,
              records an absence alert, or somebody asks to recover a password.
            </>
          )}
        </p>
      </div>

      {filterMessage && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-6 text-blue-900">
          <Filter size={16} className="mt-0.5 shrink-0" />
          <p>{filterMessage}</p>
        </div>
      )}

      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
        <form onSubmit={applyFilters} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <label className="field-label" htmlFor="outbox-query">Search</label>
            <input
              id="outbox-query"
              className="field-control"
              placeholder="Recipient, person, subject, or reference"
              value={draft.query}
              maxLength={120}
              onChange={(event) => update("query", event.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="outbox-status">Status</label>
            <select id="outbox-status" className="field-control" value={draft.status} onChange={(event) => update("status", event.target.value)}>
              <option value="">Any status</option>
              {statuses.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label} ({status.count.toLocaleString("en-GH")})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="outbox-kind">Message</label>
            <select id="outbox-kind" className="field-control" value={draft.kind} onChange={(event) => update("kind", event.target.value)}>
              <option value="">Any kind</option>
              {kinds.map((kind) => (
                <option key={kind.value} value={kind.value}>
                  {kind.label} ({kind.count.toLocaleString("en-GH")})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="outbox-channel">Channel</label>
            <select id="outbox-channel" className="field-control" value={draft.channel} onChange={(event) => update("channel", event.target.value)}>
              <option value="">Any channel</option>
              {channels.map((channel) => (
                <option key={channel.value} value={channel.value}>
                  {channel.label} ({channel.count.toLocaleString("en-GH")})
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-5">
            <button type="submit" className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>
              <Filter size={15} /> Apply filters
            </button>
            <button
              type="button"
              onClick={() => router.push(basePath)}
              className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}
              disabled={!filters.query && !filters.status && !filters.kind && !filters.channel && filters.page === 1}
            >
              Clear
            </button>
            <p className="ml-auto text-[11px] text-slate-400">
              {unfilteredTotal.toLocaleString("en-GH")} recorded in total
              {range.newestAt ? ` · newest ${formatGhanaRelative(range.newestAt)}` : ""}
            </p>
          </div>
        </form>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div>
            <h2 className="text-sm font-bold text-navy-900">Outbox</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Newest first · showing {entries.length.toLocaleString("en-GH")} of {total.toLocaleString("en-GH")} matching messages · {pageSize} a page
            </p>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => goToPage(page - 1)} disabled={page <= 1} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>
                Newer
              </button>
              <span className="text-[11px] font-semibold text-slate-500">
                Page {page} of {totalPages}
              </span>
              <button type="button" onClick={() => goToPage(page + 1)} disabled={page >= totalPages} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>
                Older
              </button>
            </div>
          )}
        </header>

        {entries.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <Inbox size={26} className="mx-auto text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-slate-700">
              {unfilteredTotal === 0 ? "No message has been recorded yet" : "No message matches these filters"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-6 text-slate-500">
              {unfilteredTotal === 0
                ? "A message is recorded when somebody asks to recover a password. Later phases add absence alerts, consent requests, and receipts — all of which will land here first."
                : "Clear a filter to see the rest of the outbox."}
            </p>
          </div>
        ) : (
          <ol className="divide-y divide-slate-100">
            {entries.map((entry) => {
              const state = revealed[entry.id];
              return (
                <li key={entry.id} data-notification-id={entry.id} className="px-4 py-3.5 sm:px-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-navy-900">{entry.kindLabel}</p>
                        <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${STATUS_TONES[entry.status] ?? "bg-slate-100 text-slate-600"}`}>
                          {entry.statusLabel}
                        </span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-600">{entry.channel}</span>
                        {entry.linkState && (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                              entry.linkState === "live" ? "bg-teal-50 text-teal-700" : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {LINK_STATE_LABELS[entry.linkState] ?? entry.linkState}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-xs font-semibold text-slate-700">{entry.recipient}</p>
                      <p className="mt-0.5 text-[11px] leading-5 text-slate-500">
                        {entry.personName ? `${entry.personName} · ` : ""}
                        {entry.subject ?? "No subject"} · provider <span className="font-mono">{entry.provider}</span>
                        {entry.providerReference ? ` · reference ${entry.providerReference}` : ""}
                      </p>
                      {entry.failureReason && (
                        <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-5 text-rose-700">
                          <TriangleAlert size={13} className="mt-0.5 shrink-0" />
                          {entry.failureReason}
                        </p>
                      )}
                      <p className="mt-1 text-[11px] text-slate-400">
                        {formatGhanaDateTime(entry.createdAt)} · {formatGhanaRelative(entry.createdAt)}
                        {entry.sentAt ? ` · sent ${formatGhanaDateTime(entry.sentAt)}` : ""}
                        {entry.linkExpiresAt ? ` · link expires ${formatGhanaDateTime(entry.linkExpiresAt)}` : ""}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      {entry.hasLink ? (
                        <button
                          type="button"
                          onClick={() => reveal(entry.id)}
                          disabled={state?.busy}
                          className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}
                        >
                          {state?.busy ? <LoaderCircle size={14} className="animate-spin" /> : <KeyRound size={14} />}
                          {state?.message ? "Show again" : "Hand over link"}
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">No link</span>
                      )}
                    </div>
                  </div>

                  {state?.error && (
                    <p role="alert" className="mt-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
                      {state.error}
                    </p>
                  )}

                  {state?.message && (
                    <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                      {state.message.linkState !== "live" && (
                        <p className="flex items-start gap-1.5 text-[11px] leading-5 text-amber-800">
                          <AlarmClock size={13} className="mt-0.5 shrink-0" />
                          This link is {LINK_STATE_LABELS[state.message.linkState]?.toLowerCase() ?? state.message.linkState}. Handing it
                          over will not let anybody in — ask the person to request a new one instead.
                        </p>
                      )}
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Link</p>
                        <p className="mt-1 break-all font-mono text-[11px] leading-5 text-navy-900">{state.message.absoluteLink ?? state.message.link}</p>
                        {!state.message.absoluteLink && (
                          <p className="mt-1 text-[11px] leading-5 text-slate-500">
                            This deployment has no <code className="font-mono text-[10px]">PASSWORD_RESET_BASE_URL</code> or{" "}
                            <code className="font-mono text-[10px]">AUTH_URL</code>, so the link is a path: it opens on this
                            deployment&apos;s own address. Say which address that is when you hand it over.
                          </p>
                        )}
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Message</p>
                        <pre className="mt-1 max-h-48 overflow-auto rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] leading-5 whitespace-pre-wrap text-slate-700">
                          {state.message.body}
                        </pre>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => copy(state.message?.absoluteLink ?? state.message?.link ?? "", `${entry.id}-link`)}
                          className={buttonClassName("secondary", "min-h-8 px-3 text-[11px]")}
                        >
                          {copied === `${entry.id}-link` ? <Check size={13} /> : <Copy size={13} />}
                          {copied === `${entry.id}-link` ? "Link copied" : "Copy link"}
                        </button>
                        <button
                          type="button"
                          onClick={() => copy(state.message?.body ?? "", `${entry.id}-body`)}
                          className={buttonClassName("secondary", "min-h-8 px-3 text-[11px]")}
                        >
                          {copied === `${entry.id}-body` ? <Check size={13} /> : <Copy size={13} />}
                          {copied === `${entry.id}-body` ? "Message copied" : "Copy message"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRevealed((current) => ({ ...current, [entry.id]: { busy: false } }))}
                          className={buttonClassName("ghost", "min-h-8 px-3 text-[11px]")}
                        >
                          Hide
                        </button>
                      </div>
                      <p className="text-[11px] leading-5 text-slate-500">
                        Revealing a link is recorded against you in System activity. Send it through a channel the school
                        trusts, and never by plain text message to a number you have not confirmed.
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
