"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlarmClock, Inbox, LoaderCircle, Megaphone, Send, TriangleAlert } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDateTime, formatGhanaRelative } from "@/lib/format";
import type { NotificationChannel } from "@/lib/notify/provider";
import type { AnnouncementAudience, MessagesWorkspaceData } from "@/server/services/messages";

/**
 * What a school says to the people who do not sign in to it.
 *
 * Two actions, one record. An announcement reaches every guardian in the school or
 * in one class — or every member of staff — and an absence alert reaches the
 * guardian of each pupil the term report has already flagged. Both write into the
 * same outbox the operator console reads, so there is one place where "what did we
 * tell parents, and when" can be answered.
 *
 * The screen says *recorded*, never *sent*, unless a provider is configured and
 * answered. On a deployment with no provider — every deployment today — each
 * message waits for a Super Admin to carry it the last mile from Platform →
 * Recorded messages, exactly as a password reset link does. Claiming a delivery
 * nobody confirmed is how a school ends up believing parents were told.
 */

const STATUS_TONES: Record<string, string> = {
  RECORDED: "bg-amber-50 text-amber-800",
  SENT: "bg-teal-50 text-teal-700",
  FAILED: "bg-rose-50 text-rose-700",
};

const ANNOUNCEMENT_STATUS_TONES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-600",
  PUBLISHED: "bg-teal-50 text-teal-700",
  ARCHIVED: "bg-slate-100 text-slate-500",
};

type ActionState = { busy: boolean; message?: string; error?: string };

type Props = {
  data: MessagesWorkspaceData;
  /** Where the pager navigates to. */
  basePath: string;
};

export function MessagesView({ data, basePath }: Props) {
  const router = useRouter();
  const { alerts, announcements, messages, total, page, totalPages, limits, audiences, guardianChannels, notes } = data;

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState<AnnouncementAudience>("GUARDIANS");
  const [classId, setClassId] = useState("");
  const [channel, setChannel] = useState<NotificationChannel>("SMS");
  const [publish, setPublish] = useState<ActionState>({ busy: false });

  const [alertClassId, setAlertClassId] = useState(alerts.classes[0]?.id ?? "");
  const [alert, setAlert] = useState<ActionState>({ busy: false });

  const [archiving, setArchiving] = useState<Record<string, ActionState>>({});

  async function post(url: string, payload: unknown): Promise<{ ok: boolean; message?: string; error?: string }> {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
      if (!response.ok) return { ok: false, error: result?.error ?? `Request failed with status ${response.status}.` };
      return { ok: true, message: result?.message ?? "Done." };
    } catch {
      return { ok: false, error: "The network did not answer. Nothing was recorded; try again." };
    }
  }

  async function publishAnnouncement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPublish({ busy: true });
    const result = await post("/api/school/messages/announcements", {
      action: "publish-announcement",
      title,
      body,
      audience,
      classId: audience === "GUARDIANS" && classId ? classId : null,
      ...(audience === "GUARDIANS" ? { channel } : {}),
    });
    setPublish({ busy: false, message: result.message, error: result.error });
    if (result.ok) {
      setTitle("");
      setBody("");
      router.refresh();
    }
  }

  async function recordAlerts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!alertClassId) {
      setAlert({ busy: false, error: "Choose a class first." });
      return;
    }
    setAlert({ busy: true });
    const result = await post("/api/school/messages/absence-alerts", {
      action: "record-absence-alerts",
      classId: alertClassId,
      termId: null,
    });
    setAlert({ busy: false, message: result.message, error: result.error });
    if (result.ok) router.refresh();
  }

  async function archiveAnnouncement(id: string) {
    setArchiving((current) => ({ ...current, [id]: { busy: true } }));
    const result = await post(`/api/school/messages/announcements/${id}`, { action: "archive-announcement" });
    setArchiving((current) => ({ ...current, [id]: { busy: false, error: result.error } }));
    if (result.ok) router.refresh();
  }

  function goToPage(nextPage: number) {
    router.push(nextPage > 1 ? `${basePath}?page=${nextPage}` : basePath);
  }

  const bodyLength = body.trim().length;
  const titleLength = title.trim().length;

  return (
    <div className="space-y-5">
      <header className="space-y-2">
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-blue-600">Communications</p>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Messages</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-600">
          Publish an announcement to guardians or staff, and turn the term report&rsquo;s absence follow-up list into a
          message per guardian. Everything recorded here is also listed for a Super Admin under Platform &rarr; Recorded
          messages.
        </p>
      </header>

      {notes.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4" data-provider={data.provider.id}>
          {notes.map((note) => (
            <p key={note} role="status" className="flex items-start gap-2 text-xs leading-5 text-amber-900">
              <TriangleAlert size={15} className="mt-0.5 shrink-0" />
              <span>{note}</span>
            </p>
          ))}
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-blue-50 p-2 text-blue-700"><Megaphone size={18} /></span>
            <div>
              <h2 className="text-base font-bold text-slate-900">Publish an announcement</h2>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                Guardians are texted on the number the office recorded; staff are emailed on the address they sign in
                with. One message per person, recorded once.
              </p>
            </div>
          </div>

          <form className="mt-4 space-y-4" onSubmit={publishAnnouncement}>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Title</span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={limits.titleMax}
                required
                placeholder="PTA meeting moved to Thursday"
                className="min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
              />
              <span className="text-[11px] text-slate-500">
                {titleLength}/{limits.titleMax} characters
              </span>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Message</span>
              <textarea
                value={body}
                onChange={(event) => setBody(event.target.value)}
                maxLength={limits.bodyMax}
                required
                rows={5}
                placeholder="The PTA meeting moves to Thursday at 4pm in the school hall. Please come with the term's fee receipt."
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm leading-6 text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
              />
              <span className={`text-[11px] ${bodyLength > limits.bodyMax ? "text-rose-600" : "text-slate-500"}`}>
                {bodyLength}/{limits.bodyMax} characters — about {Math.max(1, Math.ceil(bodyLength / 160))} SMS segment
                {Math.max(1, Math.ceil(bodyLength / 160)) === 1 ? "" : "s"}
              </span>
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Audience</span>
                <select
                  value={audience}
                  onChange={(event) => setAudience(event.target.value as AnnouncementAudience)}
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                >
                  {audiences.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              {audience === "GUARDIANS" ? (
                <>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700">Class</span>
                    <select
                      value={classId}
                      onChange={(event) => setClassId(event.target.value)}
                      className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                    >
                      <option value="">Whole school</option>
                      {alerts.classes.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700">Channel</span>
                    <select
                      value={channel}
                      onChange={(event) => setChannel(event.target.value as NotificationChannel)}
                      className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                    >
                      {guardianChannels.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : (
                <p className="self-end rounded-xl bg-slate-50 px-3 py-2.5 text-[11px] leading-5 text-slate-600">
                  Staff are emailed on the address they sign in with. A class does not narrow a staff announcement.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={publish.busy} className={buttonClassName("primary")}>
                {publish.busy ? <LoaderCircle size={16} className="animate-spin" /> : <Send size={16} />}
                {publish.busy ? "Recording…" : "Publish announcement"}
              </button>
              <span className="text-[11px] text-slate-500">At most {limits.maxMessages} messages per action.</span>
            </div>

            {publish.message ? (
              <p role="status" data-publish-result className="rounded-xl bg-teal-50 px-3 py-2.5 text-xs leading-5 text-teal-800">
                {publish.message}
              </p>
            ) : null}
            {publish.error ? (
              <p role="alert" data-publish-error className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs leading-5 text-rose-700">
                {publish.error}
              </p>
            ) : null}
          </form>
        </section>

        <section className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-start gap-3">
              <span className="rounded-xl bg-amber-50 p-2 text-amber-700"><AlarmClock size={18} /></span>
              <div>
                <h2 className="text-base font-bold text-slate-900">Absence alerts</h2>
                <p className="mt-1 text-xs leading-5 text-slate-600">
                  {alerts.enabled
                    ? `One text per pupil in ${alerts.activeTermName ?? "the active term"} who has reached ${alerts.thresholdDays} absent day${
                        alerts.thresholdDays === 1 ? "" : "s"
                      } — the same list the term report shows.`
                    : "Absence alerts are switched off for this school. Turn them on in School setup."}
                </p>
              </div>
            </div>

            <form className="mt-4 space-y-3" onSubmit={recordAlerts}>
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Class</span>
                <select
                  value={alertClassId}
                  onChange={(event) => setAlertClassId(event.target.value)}
                  disabled={!alerts.enabled}
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400"
                >
                  {alerts.classes.length === 0 ? <option value="">No active class</option> : null}
                  {alerts.classes.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" disabled={alert.busy || !alerts.enabled || !alertClassId} className={buttonClassName("secondary")}>
                  {alert.busy ? <LoaderCircle size={16} className="animate-spin" /> : <AlarmClock size={16} />}
                  {alert.busy ? "Recording…" : "Record absence alerts"}
                </button>
                <a
                  href={`/dashboard/attendance/report${alertClassId ? `?classId=${alertClassId}` : ""}`}
                  className="text-xs font-semibold text-blue-700 underline-offset-2 hover:underline"
                >
                  See the follow-up list first
                </a>
              </div>

              <p className="text-[11px] leading-5 text-slate-500">
                Recorded once per pupil per day, so pressing this twice does not text a parent twice.
              </p>

              {alert.message ? (
                <p role="status" data-alert-result className="rounded-xl bg-teal-50 px-3 py-2.5 text-xs leading-5 text-teal-800">
                  {alert.message}
                </p>
              ) : null}
              {alert.error ? (
                <p role="alert" data-alert-error className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs leading-5 text-rose-700">
                  {alert.error}
                </p>
              ) : null}
            </form>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-bold text-slate-900">Announcements</h2>
            {announcements.length === 0 ? (
              <p className="mt-3 text-xs leading-5 text-slate-600">Nothing published yet.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {announcements.map((entry) => (
                  <li key={entry.id} data-announcement-id={entry.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">{entry.title}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {entry.audienceLabel}
                          {entry.className ? ` · ${entry.className}` : " · whole school"} · {entry.messageCount} message
                          {entry.messageCount === 1 ? "" : "s"} recorded
                          {entry.publishedAt ? ` · ${formatGhanaRelative(entry.publishedAt)}` : ""}
                          {entry.publishedByName ? ` · by ${entry.publishedByName}` : ""}
                        </p>
                      </div>
                      <span
                        className={`rounded-lg px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${
                          ANNOUNCEMENT_STATUS_TONES[entry.status] ?? "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {entry.statusLabel}
                      </span>
                    </div>
                    <p className="mt-2 whitespace-pre-line text-xs leading-5 text-slate-600">{entry.body}</p>
                    {entry.status === "PUBLISHED" ? (
                      <div className="mt-3 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => archiveAnnouncement(entry.id)}
                          disabled={archiving[entry.id]?.busy}
                          className={buttonClassName("ghost", "min-h-9 px-3 py-1.5 text-xs")}
                        >
                          {archiving[entry.id]?.busy ? <LoaderCircle size={14} className="animate-spin" /> : null}
                          Withdraw
                        </button>
                        <span className="text-[11px] text-slate-500">Messages already recorded are kept.</span>
                      </div>
                    ) : null}
                    {archiving[entry.id]?.error ? (
                      <p role="alert" className="mt-2 text-[11px] text-rose-700">
                        {archiving[entry.id]?.error}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm" data-message-total={total}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="rounded-xl bg-slate-100 p-2 text-slate-600"><Inbox size={18} /></span>
            <div>
              <h2 className="text-base font-bold text-slate-900">Recorded messages</h2>
              <p className="text-[11px] text-slate-500">
                {total} message{total === 1 ? "" : "s"} this school has recorded, newest first.
              </p>
            </div>
          </div>
          {totalPages > 1 ? (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <button
                type="button"
                onClick={() => goToPage(page - 1)}
                disabled={page <= 1}
                className={buttonClassName("secondary", "min-h-9 px-3 py-1.5 text-xs")}
              >
                Previous
              </button>
              <span>
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => goToPage(page + 1)}
                disabled={page >= totalPages}
                className={buttonClassName("secondary", "min-h-9 px-3 py-1.5 text-xs")}
              >
                Next
              </button>
            </div>
          ) : null}
        </div>

        {messages.length === 0 ? (
          <p className="mt-4 text-xs leading-5 text-slate-600">Nothing recorded yet.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {messages.map((row) => (
              <li key={row.id} data-outbox-id={row.id} className="rounded-xl border border-slate-200 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">
                      {row.kindLabel}
                      {row.aboutDetail ? <span className="font-normal text-slate-500"> · {row.aboutDetail}</span> : null}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {row.personName ? `${row.personName} · ` : ""}
                      {row.recipient} · {row.channel} · {formatGhanaDateTime(row.createdAt)}
                    </p>
                  </div>
                  <span
                    className={`rounded-lg px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${
                      STATUS_TONES[row.status] ?? "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {row.statusLabel}
                  </span>
                </div>
                {row.subject ? <p className="mt-2 text-xs font-semibold text-slate-700">{row.subject}</p> : null}
                <p className="mt-1 whitespace-pre-line text-xs leading-5 text-slate-600">{row.body}</p>
                {row.failureReason ? (
                  <p className="mt-2 text-[11px] text-rose-700">Delivery failed: {row.failureReason}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
