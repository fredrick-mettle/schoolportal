"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, LoaderCircle, ShieldCheck, UserRoundX, X } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import type { PlatformStaffView } from "@/server/services/staff";

/**
 * The platform's one change to a school's staff: who holds which role.
 *
 * Read on demand rather than with the directory, because the directory is a list of up to 100
 * schools and a staff list for each of them is a hundred reads nobody asked for. Opening the
 * panel is the request.
 *
 * The panel is a dialog rather than a row in the table for a dull reason: a school's staff are
 * a list of their own, and a table cell wide enough to hold role checkboxes is not a table
 * anybody wants to scroll sideways through.
 *
 * **What is deliberately not here.** No removal, and no pausing. Taking a person out of a
 * school is that school's decision about its own staff; the platform's answer to a school that
 * cannot administer itself is to suspend the workspace, which is the button beside this one.
 * What the platform may do is the thing every school-side refusal points at — change a role,
 * including the change the school is refused for itself, because the platform has a way back
 * in that a school does not.
 */
export function SchoolStaffPanel({ schoolId, schoolName }: { schoolId: string; schoolName: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [view, setView] = useState<PlatformStaffView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The roles a member's form currently holds, keyed by membership id. */
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});

  async function openPanel() {
    setOpen(true);
    setNotice(null);
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/platform/schools/${schoolId}/staff`);
      // The refusal's `error` is required, not optional: an optional one would leave
      // TypeScript unable to exclude the error shape from the branch that has no error, and
      // the panel would then be reading `staff` off a body that is a sentence.
      const result = (await response.json().catch(() => null)) as PlatformStaffView | { error: string } | null;
      if (!result) {
        setError(`The request failed with status ${response.status}.`);
        return;
      }
      if ("error" in result) {
        setError(result.error);
        return;
      }
      if (!response.ok) {
        setError(`The request failed with status ${response.status}.`);
        return;
      }
      setView(result);
      setDrafts(
        Object.fromEntries(
          // A `PARENT` role is not offered here and is never in a draft: that access belongs to
          // the pupil's record, and the service keeps it whether or not this list mentions it.
          result.staff.map((member) => [member.membershipId, member.roles.filter((role) => role !== "PARENT")]),
        ),
      );
    } catch {
      setError("The network did not answer, so nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  async function save(membershipId: string) {
    const roles = drafts[membershipId] ?? [];
    if (roles.length === 0) {
      setError("Choose at least one role: an account with no roles can sign in and see nothing.");
      return;
    }
    setSaving(membershipId);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/platform/schools/${schoolId}/staff`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ membershipId, roles }),
      });
      const result = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
      if (!response.ok || !result?.message) {
        setError(result?.error ?? `The request failed with status ${response.status}. Nothing was changed.`);
        return;
      }
      setNotice(result.message);
      // Re-read rather than patch the state by hand: the counts the panel shows — how many
      // leadership accounts can still sign in — are computed from every row, so updating one
      // row locally would leave them disagreeing with what was just written.
      const refreshed = await fetch(`/api/platform/schools/${schoolId}/staff`);
      const nextView = (await refreshed.json().catch(() => null)) as PlatformStaffView | { error: string } | null;
      if (refreshed.ok && nextView && !("error" in nextView)) {
        setView(nextView);
        setDrafts(
          Object.fromEntries(nextView.staff.map((member) => [member.membershipId, member.roles.filter((role) => role !== "PARENT")])),
        );
      }
      router.refresh();
    } catch {
      setError("The network did not answer, so nothing was changed.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void openPanel()}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
      >
        <ShieldCheck size={12} /> Staff roles
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`${schoolName}: staff roles`}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="my-8 w-full max-w-3xl rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Platform administration</p>
                <h2 className="mt-1 text-base font-bold text-slate-900">{schoolName}: who holds which role</h2>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">
                  {view
                    ? `${view.counts.members} ${view.counts.members === 1 ? "membership" : "memberships"}, ${view.counts.canSignIn} able to sign in, ${view.counts.activeLeaders} of them leadership.`
                    : "Reading this school's staff."}
                </p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-50 hover:text-slate-600">
                <X size={16} />
              </button>
            </div>

            <div className="px-5 py-4">
              {busy && (
                <p className="flex items-center gap-2 py-6 text-xs text-slate-500">
                  <LoaderCircle size={15} className="animate-spin" /> Reading this school&apos;s staff…
                </p>
              )}

              {!busy && error && (
                <p className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-5 text-rose-900">
                  <CircleAlert size={15} className="mt-0.5 shrink-0" /> {error}
                </p>
              )}

              {!busy && notice && (
                <p className="mb-3 flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-xs leading-5 text-teal-900">
                  <ShieldCheck size={15} className="mt-0.5 shrink-0" /> {notice}
                </p>
              )}

              {!busy && view && view.staff.length === 0 && (
                <p className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500">
                  Nobody belongs to this school yet. Its own workspace creates the first accounts under School setup.
                </p>
              )}

              {!busy && view && view.staff.length > 0 && (
                <ul className="grid gap-3">
                  {view.staff.map((member) => {
                    const draft = drafts[member.membershipId] ?? [];
                    // A set of words rather than of roles: the draft is what a checkbox list
                    // holds, which is strings, and comparing the two needs one type.
                    const held = new Set<string>(member.roles);
                    const changed = draft.some((role) => !held.has(role)) || member.roles.some((role) => role !== "PARENT" && !draft.includes(role));
                    // The change this form would make, and whether it is the one a school is
                    // refused for itself. Named before the click, because an operator who
                    // strands a school by accident will otherwise learn about it from the reply.
                    const demotesLastLeader =
                      member.isLastActiveLeader && !draft.includes("SCHOOL_ADMIN") && !draft.includes("HEADTEACHER");
                    return (
                      <li key={member.membershipId} className="rounded-xl border border-slate-200 p-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-xs font-bold text-slate-800">{member.fullName}</p>
                          {member.canSignIn ? (
                            <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-teal-700">Can sign in</span>
                          ) : (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-500">
                              {member.membershipStatus === "SUSPENDED" ? "Membership paused" : member.membershipStatus === "INVITED" ? "Never signed in" : "Account disabled"}
                            </span>
                          )}
                          {member.isGuardianToo && (
                            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-blue-700">Also a guardian</span>
                          )}
                          {member.email && <span className="text-[10px] text-slate-400">{member.email}</span>}
                        </div>

                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {view.assignableRoles.map(({ role, label }) => (
                            <label key={role} htmlFor={`${member.membershipId}-${role}`} className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[10px] font-semibold text-slate-600">
                              <input
                                id={`${member.membershipId}-${role}`}
                                type="checkbox"
                                className="h-3.5 w-3.5"
                                disabled={saving === member.membershipId}
                                checked={draft.includes(role)}
                                onChange={(event) =>
                                  setDrafts((current) => ({
                                    ...current,
                                    [member.membershipId]: event.target.checked
                                      ? [...(current[member.membershipId] ?? []), role]
                                      : (current[member.membershipId] ?? []).filter((held) => held !== role),
                                  }))
                                }
                              />
                              {label}
                            </label>
                          ))}
                        </div>

                        {member.isGuardianToo && (
                          <p className="mt-2 text-[10px] leading-4 text-slate-500">
                            Also a parent or guardian here. That access belongs to the pupil&apos;s record, so it is kept whatever is chosen and
                            cannot be taken away from this screen.
                          </p>
                        )}
                        {demotesLastLeader && (
                          <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[10px] leading-4 text-amber-900">
                            <UserRoundX size={12} className="mt-0.5 shrink-0" />
                            This is the only leadership account at {schoolName} that can sign in, and the school is refused this change for
                            itself. Saving it leaves the school with nobody who can administer its own workspace: promote somebody else first,
                            or be ready to suspend the school.
                          </p>
                        )}

                        {changed && (
                          <div className="mt-2.5 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={saving === member.membershipId || draft.length === 0}
                              onClick={() => void save(member.membershipId)}
                              className={buttonClassName("primary", "min-h-8 px-3 text-[10px]")}
                            >
                              {saving === member.membershipId ? <LoaderCircle size={12} className="animate-spin" /> : <ShieldCheck size={12} />} Save these roles
                            </button>
                            <button
                              type="button"
                              disabled={saving === member.membershipId}
                              onClick={() => setDrafts((current) => ({ ...current, [member.membershipId]: member.roles.filter((role) => role !== "PARENT") }))}
                              className={buttonClassName("ghost", "min-h-8 px-3 text-[10px]")}
                            >
                              Undo
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="border-t border-slate-100 px-5 py-3 text-[10px] leading-4 text-slate-400">
              Every change here is written to this school&apos;s own activity log as the platform&apos;s, and to the platform&apos;s log with your
              name against it.
            </div>
          </div>
        </div>
      )}
    </>
  );
}
