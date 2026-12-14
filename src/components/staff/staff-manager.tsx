"use client";

import type { FormEvent, ReactNode } from "react";
import type { SchoolEntitlement } from "@/server/services/subscriptions";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpenCheck,
  CircleAlert,
  CircleUserRound,
  KeyRound,
  LoaderCircle,
  Pause,
  Pencil,
  Play,
  ShieldCheck,
  TriangleAlert,
  UserRoundX,
  UsersRound,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate } from "@/lib/format";
import { ROLE_LABELS } from "@/lib/roles";
import { STAFF_ASSIGNABLE_ROLES, type StaffMember, type StaffWorkspaceData } from "@/server/services/staff";

/**
 * Who works at this school, what they teach, and the things that have to happen to a
 * member of staff after the day they were hired.
 *
 * School setup creates accounts and assignments. This screen is the other half: pausing
 * somebody who left, correcting a staff number, moving a course between teachers, taking
 * a course away, and issuing a new initial password to a teacher who never signed in.
 *
 * Two refusals are shown on the screen rather than discovered by pressing a button,
 * because both are the kind of thing that looks like a bug until it is explained: you
 * cannot pause the last leadership account that can sign in, and you cannot reset another
 * administrator's password. The button is absent and the reason is written down.
 */

type Tab = "staff" | "classes";

type Pending =
  | { kind: "pause"; member: StaffMember }
  | { kind: "reactivate"; member: StaffMember }
  | { kind: "edit"; member: StaffMember }
  | { kind: "password"; member: StaffMember }
  | { kind: "roles"; member: StaffMember }
  | { kind: "remove"; member: StaffMember }
  | { kind: "remove-course"; assignmentId: string; label: string; teacherName: string; teacherProfileId: string | null }
  | { kind: "reassign-course"; assignmentId: string; label: string; teacherName: string; teacherProfileId: string | null }
  | null;

/**
 * What each role is for, in the words the role editor explains itself with.
 *
 * The *names* come from `ROLE_LABELS` rather than being written out here a second time: an
 * audit sentence, a refusal and a pill on the same card that called the same role by two
 * different names would be three places to keep in step and one place to find out they had
 * drifted. What is here is the part no sentence needs — what ticking the box lets somebody do.
 */
const ROLE_HELP: Record<string, string> = {
  SCHOOL_ADMIN: "Everything in this workspace, including staff, setup and publishing results.",
  HEADTEACHER: "Everything in this workspace, including signing off and publishing results.",
  BURSAR: "Fees, invoices and receipts — and the registers and results screens.",
  TEACHER: "Their own courses: attendance, marks and the directory.",
};

function Card({ icon: Icon, title, description, children }: { icon: typeof UsersRound; title: string; description?: string; children: ReactNode }) {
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

export function StaffManager({ data, entitlement = null }: { data: StaffWorkspaceData; entitlement?: SchoolEntitlement | null }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("staff");
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [reason, setReason] = useState("");
  const [staffNumber, setStaffNumber] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [initialPassword, setInitialPassword] = useState("");
  const [nextTeacherId, setNextTeacherId] = useState("");
  // The roles the editor will save. A `PARENT` role is never in it: that access belongs to
  // the pupil's record, and the service keeps it whether or not this list mentions it.
  const [chosenRoles, setChosenRoles] = useState<string[]>([]);

  // Only staff who can sign in and who have a teacher profile can be handed a course.
  const assignableTeachers = data.staff.filter((member) => member.teacherProfileId && member.canSignIn);

  function openPending(next: Pending) {
    setPending(next);
    setNotice(null);
    setError(null);
    setReason("");
    setInitialPassword("");
    setNextTeacherId("");
    if (next?.kind === "edit") {
      setStaffNumber(next.member.staffNumber ?? "");
      setJobTitle(next.member.jobTitle ?? "");
    }
    if (next?.kind === "roles") {
      setChosenRoles(next.member.roles.filter((role) => role !== "PARENT"));
    }
  }

  async function submit(event: FormEvent, payload: Record<string, unknown>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/school/staff", {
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

  const gaps = data.counts.orphanedCourses + data.counts.classesWithNoTeacher;

  return (
    <div className="mx-auto max-w-[1500px] px-4 py-6 sm:px-7 sm:py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="eyebrow">School workspace</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Staff &amp; classes</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">
            {data.canManage
              ? "Who works at this school, what they teach, and what to do when that changes: pause an account, correct a staff number, move a course between teachers, or issue a new initial password."
              : "Who teaches what at this school. Contact details and account controls are available to a school administrator or headteacher."}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {data.canManage && (
            <Link href="/dashboard/setup" className={buttonClassName("secondary", "min-h-10 text-xs")}>
              <UsersRound size={15} /> Add a teacher in School setup
            </Link>
          )}
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">
            <ShieldCheck size={15} className="text-blue-600" /> {data.canManage ? "Leadership can make changes" : "Read-only directory"}
          </span>
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Metric label="Members of staff" value={data.counts.staff.toLocaleString("en-GH")} tone="text-navy-900" />
        <Metric label="Can sign in" value={data.counts.canSignIn.toLocaleString("en-GH")} tone="text-teal-700" />
        <Metric label="Paused" value={data.counts.paused.toLocaleString("en-GH")} tone={data.counts.paused ? "text-amber-700" : "text-slate-400"} />
        <Metric label="Teaching assignments" value={data.counts.assignments.toLocaleString("en-GH")} tone="text-blue-700" />
        <Metric label="Courses needing attention" value={gaps ? gaps.toLocaleString("en-GH") : "None"} tone={gaps ? "text-red-700" : "text-teal-700"} />
      </div>

      {/*
        The plan's seat limit, on the screen where a seat is freed or taken. Pausing an
        account and bringing one back are both seat decisions, so this says how many are
        left before anybody clicks — and when there are none left it says what to do, in the
        same words the refusal will use. A school with no subscription gets no line at all,
        because it has no limit to be told about.
      */}
      {entitlement && (
        <p
          className={`mt-3 rounded-xl border px-4 py-3 text-xs leading-5 ${
            entitlement.seatHeadroom === 0 ? "border-rose-200 bg-rose-50 text-rose-900" : "border-slate-200 bg-slate-50 text-slate-600"
          }`}
        >
          <strong>
            {entitlement.seatCount} of {entitlement.seatLimit} staff seats filled
          </strong>{" "}
          on the {entitlement.planName} plan.
          {entitlement.seatsOver > 0
            ? ` This school is ${entitlement.seatsOver} over what its plan allows, which is the platform's to put right: ask them to move it to a larger plan. Nothing already here is removed by being over, but no account can be brought back until a seat is free — pausing or removing somebody who has left frees one.`
            : entitlement.seatHeadroom === 0
              ? " There is no room for another teacher account: ask the platform team to move the school to a larger plan, or free a seat by pausing or removing the account of somebody who has left."
              : ` Room for ${entitlement.seatHeadroom} more. Pausing or removing the account of somebody who has left frees one, and bringing an account back takes one.`}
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

      {gaps > 0 && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-4 sm:px-6">
          <h2 className="flex items-center gap-2 text-sm font-bold text-amber-900"><TriangleAlert size={16} /> Courses that look covered and are not</h2>
          <p className="mt-1 text-xs leading-5 text-amber-800">
            A course whose teacher cannot sign in still counts as assigned, so it looks covered on every list while nobody marks it. Each one needs a teacher, or needs removing.
          </p>
          <ul className="mt-3 space-y-1.5">
            {data.orphanedCourses.map((course) => (
              <li key={course.assignmentId} className="text-xs text-amber-900">
                <strong>{course.className}{course.classStream ? ` ${course.classStream}` : ""} {course.subjectName}</strong> — assigned to {course.teacherName}, who cannot sign in.
              </li>
            ))}
            {data.classesWithNoTeacher.map((row) => (
              <li key={row.classId} className="text-xs text-amber-900">
                <strong>{row.className}{row.classStream ? ` ${row.classStream}` : ""}</strong> has no subject assigned in {data.activeYear?.name ?? "the active academic year"}.
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-6 flex flex-wrap gap-2">
        {([["staff", "Staff", UsersRound], ["classes", "Classes & subjects", BookOpenCheck]] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => { setTab(id); setPending(null); }}
            className={`inline-flex min-h-10 items-center gap-2 rounded-xl px-4 text-xs font-semibold transition ${tab === id ? "bg-navy-900 text-white" : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>

      {tab === "staff" && (
        <div className="mt-4 space-y-4">
          {pending && pending.kind !== "remove-course" && pending.kind !== "reassign-course" && (
            <Card
              icon={
                pending.kind === "password"
                  ? KeyRound
                  : pending.kind === "edit"
                    ? Pencil
                    : pending.kind === "roles"
                      ? ShieldCheck
                      : pending.kind === "remove"
                        ? UserRoundX
                        : pending.kind === "pause"
                          ? Pause
                          : Play
              }
              title={`${pending.member.fullName}`}
              description={describePending(pending)}
            >
              {pending.kind === "pause" && (
                <form className="grid gap-3" onSubmit={(event) => submit(event, { action: "set-staff-status", membershipId: pending.member.membershipId, status: "SUSPENDED", reason })}>
                  <Field label="Why is this account being paused?" htmlFor="pause-reason" hint={`At least ${data.limits.reasonMin} characters, up to ${data.limits.reasonMax}. It is kept with the account and shown in the activity log, because the person asking may not be the person pausing.`}>
                    <textarea id="pause-reason" rows={2} className="field-control text-xs" required minLength={data.limits.reasonMin} maxLength={data.limits.reasonMax} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} placeholder="Left the school at the end of the Michaelmas term." />
                  </Field>
                  <p className="text-[11px] leading-5 text-slate-500">Pausing stops sign-in to this school only. Every record this person wrote — marks, registers, payments — is kept and still names them.</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy || reason.trim().length < data.limits.reasonMin} className={buttonClassName("danger", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Pause size={15} />} Pause this account</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
              {pending.kind === "reactivate" && (
                <form className="grid gap-3" onSubmit={(event) => submit(event, { action: "set-staff-status", membershipId: pending.member.membershipId, status: "ACTIVE" })}>
                  <p className="text-xs leading-5 text-slate-600">
                    {pending.member.fullName} will be able to sign in to this school again. The reason recorded for the pause
                    {pending.member.statusReason ? ` — “${pending.member.statusReason}”` : ""} is kept, so the record still says what happened.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Play size={15} />} Reactivate this account</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
              {pending.kind === "roles" && (
                <form
                  className="grid gap-3"
                  onSubmit={(event) => submit(event, { action: "set-staff-roles", membershipId: pending.member.membershipId, roles: chosenRoles })}
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    {STAFF_ASSIGNABLE_ROLES.map((role) => (
                      <label key={role} htmlFor={`role-${role}`} className="flex items-start gap-2.5 rounded-xl border border-slate-200 px-3 py-2.5">
                        <input
                          id={`role-${role}`}
                          type="checkbox"
                          className="mt-0.5 h-4 w-4 shrink-0"
                          disabled={busy}
                          checked={chosenRoles.includes(role)}
                          onChange={(event) =>
                            setChosenRoles((current) => (event.target.checked ? [...current, role] : current.filter((held) => held !== role)))
                          }
                        />
                        <span className="min-w-0">
                          <span className="block text-xs font-bold text-slate-800">{ROLE_LABELS[role]}</span>
                          <span className="mt-0.5 block text-[10px] leading-4 text-slate-500">{ROLE_HELP[role]}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  {pending.member.isGuardianToo && (
                    <p className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-[11px] leading-5 text-blue-900">
                      This person is also a parent or guardian of a pupil at this school. That access belongs to the pupil&apos;s record, so it is
                      kept whatever is chosen here and cannot be taken away from this screen.
                    </p>
                  )}
                  <p className="text-[11px] leading-5 text-slate-500">
                    Roles decide what this person can open and change. Taking School administrator and Headteacher away from the last leadership
                    account that can sign in is refused, because a workspace nobody can administer cannot be recovered from inside itself — bring
                    somebody else up first, or ask the platform operator.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy || chosenRoles.length === 0} className={buttonClassName("primary", "min-h-10 text-xs")}>
                      {busy ? <LoaderCircle size={15} className="animate-spin" /> : <ShieldCheck size={15} />} Save these roles
                    </button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                  {chosenRoles.length === 0 && (
                    <p className="text-[10px] font-semibold text-amber-700">Choose at least one role: an account with no roles can sign in and see nothing.</p>
                  )}
                </form>
              )}
              {pending.kind === "remove" && (
                <form className="grid gap-3" onSubmit={(event) => submit(event, { action: "remove-staff", membershipId: pending.member.membershipId, reason })}>
                  <Field
                    label="Why is this person being removed?"
                    htmlFor="remove-reason"
                    hint={`At least ${data.limits.reasonMin} characters, up to ${data.limits.reasonMax}. There will be no membership row left to hold it, so this reason in the activity log is the only record of why.`}
                  >
                    <textarea id="remove-reason" rows={2} className="field-control text-xs" required minLength={data.limits.reasonMin} maxLength={data.limits.reasonMax} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} placeholder="Created in error: this person never worked here." />
                  </Field>
                  <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[11px] leading-5 text-red-900">
                    <p className="font-bold">Removing is not pausing.</p>
                    <p className="mt-1">
                      The membership goes, so this person can no longer sign in to this school, and their teacher record goes with it. Their account
                      is kept — the activity log still names them, and they may be a member of another school.
                    </p>
                    <p className="mt-1">
                      It is refused if they hold a course, if they are also a pupil&apos;s parent or guardian, or if anything they wrote here still names
                      them — a receipt, a mark, a finalized result, a photo, an imported file. Those records are kept and cannot be un-written, so for
                      somebody who worked here, <strong>pause the account instead</strong>.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy || reason.trim().length < data.limits.reasonMin} className={buttonClassName("danger", "min-h-10 text-xs")}>
                      {busy ? <LoaderCircle size={15} className="animate-spin" /> : <UserRoundX size={15} />} Remove from this school
                    </button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
              {pending.kind === "edit" && (
                <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => submit(event, { action: "update-staff-profile", teacherProfileId: pending.member.teacherProfileId, staffNumber, jobTitle })}>
                  <Field label="Staff number" htmlFor="edit-staff-number" hint="Unique in this school. Leave it empty to remove it.">
                    <input id="edit-staff-number" className="field-control" maxLength={32} value={staffNumber} disabled={busy} onChange={(event) => setStaffNumber(event.target.value)} placeholder="STF-01" />
                  </Field>
                  <Field label="Job title" htmlFor="edit-job-title" hint="Shown on the directory and on report cards where a signature block names the teacher.">
                    <input id="edit-job-title" className="field-control" required maxLength={80} value={jobTitle} disabled={busy} onChange={(event) => setJobTitle(event.target.value)} placeholder="Class Teacher" />
                  </Field>
                  <div className="flex flex-wrap gap-2 sm:col-span-2">
                    <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Pencil size={15} />} Save details</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
              {pending.kind === "password" && (
                <form className="grid gap-3" onSubmit={(event) => submit(event, { action: "reset-staff-password", membershipId: pending.member.membershipId, initialPassword })}>
                  <Field label="New initial password" htmlFor="reset-password" hint={`At least ${data.limits.passwordMin} characters. They must change it at first sign-in.`}>
                    <input id="reset-password" type="password" className="field-control" required minLength={data.limits.passwordMin} maxLength={72} autoComplete="new-password" value={initialPassword} disabled={busy} onChange={(event) => setInitialPassword(event.target.value)} />
                  </Field>
                  <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                    SchoolDesk does not send this to anybody. Share it through a channel your school approves, and never in a plain-text message. Any password-recovery link already issued to this person is revoked at the same moment, so there are never two ways in.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy || initialPassword.length < data.limits.passwordMin} className={buttonClassName("primary", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <KeyRound size={15} />} Set the new password</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
            </Card>
          )}

          {pending && (pending.kind === "remove-course" || pending.kind === "reassign-course") && (
            <Card icon={pending.kind === "remove-course" ? UserRoundX : BookOpenCheck} title={pending.label} description={pending.kind === "remove-course" ? `Remove this course from ${pending.teacherName}.` : `Move this course from ${pending.teacherName} to another teacher.`}>
              {pending.kind === "remove-course" && (
                <form className="grid gap-3" onSubmit={(event) => submit(event, { action: "remove-assignment", assignmentId: pending.assignmentId })}>
                  <p className="text-xs leading-5 text-slate-600">
                    Marks already saved for this course are kept, and so is every assessment. What is removed is who may add to them: afterwards, nobody teaches this course until a teacher is assigned to it again in School setup.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy} className={buttonClassName("danger", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <UserRoundX size={15} />} Remove this assignment</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
              {pending.kind === "reassign-course" && (
                <form className="grid gap-3" onSubmit={(event) => submit(event, { action: "reassign-course", assignmentId: pending.assignmentId, teacherProfileId: nextTeacherId })}>
                  <Field label="Hand this course to" htmlFor="reassign-teacher" hint="Only teachers who can sign in to this school are listed.">
                    <select id="reassign-teacher" className="field-control" required value={nextTeacherId} disabled={busy} onChange={(event) => setNextTeacherId(event.target.value)}>
                      <option value="">Choose a teacher…</option>
                      {assignableTeachers
                        .filter((member) => member.teacherProfileId !== pending.teacherProfileId)
                        .map((member) => (
                          <option key={member.teacherProfileId} value={member.teacherProfileId ?? ""}>{member.fullName}{member.jobTitle ? ` · ${member.jobTitle}` : ""}{member.staffNumber ? ` · ${member.staffNumber}` : ""}</option>
                        ))}
                    </select>
                  </Field>
                  <p className="text-[11px] leading-5 text-slate-500">The course keeps its assessments and every mark already saved. Only who may add to them changes.</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy || !nextTeacherId} className={buttonClassName("primary", "min-h-10 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <BookOpenCheck size={15} />} Move this course</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClassName("ghost", "min-h-10 text-xs")}>Cancel</button>
                  </div>
                </form>
              )}
            </Card>
          )}

          <Card icon={UsersRound} title="Members of staff" description={data.canManage ? "Accounts belonging to this school, and what each one teaches." : "Who teaches what. Ask a school administrator or headteacher to change an account."}>
            {data.staff.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500">No staff accounts yet. Add a teacher under School setup.</p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {data.staff.map((member) => (
                  <article key={member.membershipId} className="rounded-xl border border-slate-200 p-3.5">
                    <div className="flex items-start gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-bold text-teal-800">
                        <CircleUserRound size={18} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-xs font-bold text-slate-800">{member.fullName}{member.isSelf && <span className="ml-1.5 text-[10px] font-semibold text-slate-400">(you)</span>}</p>
                          {member.canSignIn ? <Pill tone="teal">Can sign in</Pill> : <Pill tone="amber">Paused</Pill>}
                          {member.mustChangePassword && <Pill tone="blue">Must change password</Pill>}
                          {member.roles.map((role) => <Pill key={role} tone="slate">{ROLE_LABELS[role] ?? role}</Pill>)}
                        </div>
                        <p className="mt-1 truncate text-[10px] text-slate-500">
                          {member.jobTitle || "Teacher"}{member.staffNumber ? ` · Staff no. ${member.staffNumber}` : ""}
                        </p>
                        {data.showsContactDetails && (
                          <p className="mt-0.5 truncate text-[10px] text-slate-400">{member.email || "No email"} · {member.phone || "No phone"}</p>
                        )}
                        {member.statusChangedOn && (
                          <p className="mt-1 text-[10px] leading-4 text-slate-500">
                            {member.membershipStatus === "SUSPENDED" ? "Paused" : "Reactivated"} on {formatGhanaDate(member.statusChangedOn)}
                            {member.statusReason ? ` — “${member.statusReason}”` : ""}
                          </p>
                        )}
                        {member.courses.length > 0 && (
                          <ul className="mt-2 space-y-1">
                            {member.courses.map((course) => (
                              <li key={course.assignmentId} className="flex flex-wrap items-center gap-2 text-[10px] text-slate-600">
                                <BookOpenCheck size={12} className="text-slate-400" />
                                <span>{course.className}{course.classStream ? ` ${course.classStream}` : ""} — {course.subjectName}</span>
                                <span className="text-slate-400">{course.academicYearName}{course.yearActive ? "" : " · past year"}</span>
                                {data.canManage && (
                                  <span className="flex gap-1.5">
                                    <button type="button" disabled={busy} onClick={() => openPending({ kind: "reassign-course", assignmentId: course.assignmentId, label: `${course.className}${course.classStream ? ` ${course.classStream}` : ""} — ${course.subjectName}`, teacherName: member.fullName, teacherProfileId: member.teacherProfileId })} className="rounded-lg border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50">Move</button>
                                    <button type="button" disabled={busy} onClick={() => openPending({ kind: "remove-course", assignmentId: course.assignmentId, label: `${course.className}${course.classStream ? ` ${course.classStream}` : ""} — ${course.subjectName}`, teacherName: member.fullName, teacherProfileId: member.teacherProfileId })} className="rounded-lg border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-red-700 hover:bg-red-50">Remove</button>
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                        {member.courses.length === 0 && (
                          <p className="mt-2 text-[10px] text-slate-400">Teaches no class in any academic year.</p>
                        )}
                        {data.canManage && (
                          <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
                            {member.canPause && member.canSignIn && (
                              <button type="button" disabled={busy} onClick={() => openPending({ kind: "pause", member })} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><Pause size={12} /> Pause account</button>
                            )}
                            {member.canPause && !member.canSignIn && (
                              <button type="button" disabled={busy} onClick={() => openPending({ kind: "reactivate", member })} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><Play size={12} /> Reactivate</button>
                            )}
                            {member.teacherProfileId && (
                              <button type="button" disabled={busy} onClick={() => openPending({ kind: "edit", member })} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><Pencil size={12} /> Edit details</button>
                            )}
                            {member.canResetPassword && (
                              <button type="button" disabled={busy} onClick={() => openPending({ kind: "password", member })} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><KeyRound size={12} /> New password</button>
                            )}
                            {member.canChangeRoles && (
                              <button type="button" disabled={busy} onClick={() => openPending({ kind: "roles", member })} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><ShieldCheck size={12} /> Change roles</button>
                            )}
                            {member.canRemove && (
                              <button type="button" disabled={busy} onClick={() => openPending({ kind: "remove", member })} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><UserRoundX size={12} /> Remove</button>
                            )}
                            {(!member.canPause || !member.canRemove || !member.canChangeRoles) && member.blockedReason && (
                              <p className="flex items-start gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[10px] leading-4 text-slate-500">
                                <ShieldCheck size={12} className="mt-0.5 shrink-0" /> {member.blockedReason}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === "classes" && (
        <div className="mt-4 space-y-4">
          <Card icon={BookOpenCheck} title="Classes and who teaches them" description={`Pupil counts are today's active enrolments. Courses are listed for every academic year; ${data.activeYear?.name ?? "no active year"} is the current one.`}>
            {data.classes.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500">No classes yet. Create them under School setup.</p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {data.classes.map((row) => (
                  <article key={row.classId} className="rounded-xl border border-slate-200 p-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs font-bold text-slate-800">{row.className}{row.classStream ? ` ${row.classStream}` : ""}</p>
                      {row.isActive ? <Pill tone="teal">Active</Pill> : <Pill tone="slate">Archived</Pill>}
                      <span className="text-[10px] text-slate-500">{row.pupilCount} {row.pupilCount === 1 ? "pupil" : "pupils"} enrolled</span>
                    </div>
                    {row.courses.length === 0 ? (
                      <p className="mt-2 text-[10px] text-slate-400">No subject assigned to this class in any academic year.</p>
                    ) : (
                      <ul className="mt-2 space-y-1.5">
                        {row.courses.map((course, index) => (
                          <li key={`${row.classId}-${course.subjectName}-${index}`} className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                            <span className="text-slate-600"><strong className="font-semibold text-slate-700">{course.subjectName}</strong> · {course.academicYearName}</span>
                            <span className="flex items-center gap-1.5">
                              <span className={course.teacherActive ? "text-slate-500" : "font-semibold text-red-700"}>{course.teacherName}</span>
                              {!course.teacherActive && <Pill tone="red">Cannot sign in</Pill>}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                ))}
              </div>
            )}
          </Card>

          <Card icon={BookOpenCheck} title="Subjects" description="Archived subjects are hidden from new assignments; existing courses and their marks are kept.">
            {data.subjects.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500">No subjects yet. Create them under School setup.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {data.subjects.map((subject) => (
                  <span key={subject.id} className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-[11px] font-semibold ${subject.isActive ? "border-slate-200 bg-white text-slate-700" : "border-slate-100 bg-slate-50 text-slate-400"}`}>
                    {subject.name}{subject.code ? <span className="text-[10px] font-normal text-slate-400">{subject.code}</span> : null}
                    {!subject.isActive && <Pill tone="slate">Archived</Pill>}
                  </span>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

function describePending(pending: Pending) {
  if (!pending || pending.kind === "remove-course" || pending.kind === "reassign-course") return "";
  switch (pending.kind) {
    case "pause":
      return "Stop this person signing in to this school. Their records stay, and so does their name on everything they wrote.";
    case "reactivate":
      return "Let this person sign in to this school again.";
    case "edit":
      return "Correct the details the directory and the report cards show.";
    case "password":
      return "Issue a new initial password. They must change it at first sign-in.";
    case "roles":
      return "What this person may open and change in this school. Their access as a parent or guardian is not changed here.";
    case "remove":
      return "Take this person out of the school altogether. For somebody who worked here, pause the account instead.";
  }
}
