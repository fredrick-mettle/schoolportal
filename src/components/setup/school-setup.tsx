"use client";

import type { FormEvent, ReactNode } from "react";
import type { SchoolEntitlement } from "@/server/services/subscriptions";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  BookOpenCheck,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  GraduationCap,
  BellRing,
  LoaderCircle,
  Plus,
  School,
  Settings2,
  ShieldCheck,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";

const tabs = [
  { id: "profile", label: "School profile", icon: School },
  { id: "calendar", label: "Academic calendar", icon: CalendarDays },
  { id: "classes", label: "Classes & subjects", icon: BookOpenCheck },
  { id: "staff", label: "Teachers & assignments", icon: UsersRound },
] as const;
type TabId = (typeof tabs)[number]["id"];

type SetupData = {
  school: { name: string } | null;
  settings: { address: string | null; phone: string | null; motto: string | null; headteacherName: string | null; attendanceLockDays: number; absenceAlertsEnabled: boolean; absenceAlertDays: number } | null;
  academicYears: Array<{
    id: string;
    name: string;
    startsOn: Date;
    endsOn: Date;
    status: string;
    terms: Array<{ id: string; termNumber: number; name: string; startsOn: Date; endsOn: Date; nextTermOpensOn: Date | null; status: string }>;
  }>;
  classes: Array<{ id: string; name: string; level: number | null; stream: string; isActive: boolean }>;
  subjects: Array<{ id: string; name: string; code: string | null; isActive: boolean }>;
  teachers: Array<{
    id: string;
    staffNumber: string | null;
    jobTitle: string | null;
    membership: { status: string; user: { id: string; fullName: string; email: string | null; phoneE164: string | null; status: string } };
  }>;
  assignments: Array<{
    id: string;
    schoolClass: { name: string; stream: string };
    subject: { name: string };
    teacherProfile: { membership: { user: { fullName: string } } };
    academicYear: { name: string; status: string };
  }>;
};

type Mutation = Record<string, string | number | boolean | null | undefined>;

function dateValue(value: Date | null | undefined) {
  return value ? new Date(value).toISOString().slice(0, 10) : "";
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="field-label">{label}</label>
      {children}
      {hint && <p className="mt-1.5 text-[11px] leading-5 text-slate-500">{hint}</p>}
    </div>
  );
}

function StatusPill({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "teal" | "amber" | "blue" }) {
  const tones = {
    slate: "bg-slate-100 text-slate-600",
    teal: "bg-teal-50 text-teal-700",
    amber: "bg-amber-50 text-amber-700",
    blue: "bg-blue-50 text-blue-700",
  };
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${tones[tone]}`}>{children}</span>;
}

function SectionCard({ icon: Icon, title, description, children, id }: { icon: typeof School; title: string; description: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-4 sm:px-6 sm:py-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon size={19} /></span>
        <div><h2 className="text-sm font-bold text-navy-900">{title}</h2><p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">{description}</p></div>
      </div>
      <div className="p-4 sm:p-6">{children}</div>
    </section>
  );
}

export function SchoolSetup({ data, entitlement = null }: { data: SetupData; entitlement?: SchoolEntitlement | null }) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<TabId>("profile");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [profile, setProfile] = useState({
    schoolName: data.school?.name ?? "",
    address: data.settings?.address ?? "",
    phone: data.settings?.phone ?? "",
    motto: data.settings?.motto ?? "",
    headteacherName: data.settings?.headteacherName ?? "",
  });
  const [alerts, setAlerts] = useState({
    absenceAlertsEnabled: data.settings?.absenceAlertsEnabled ?? false,
    absenceAlertDays: String(data.settings?.absenceAlertDays ?? 3),
  });
  const [yearForm, setYearForm] = useState({ name: "", startsOn: "", endsOn: "" });
  const [termForm, setTermForm] = useState({ academicYearId: "", termNumber: "1", startsOn: "", endsOn: "", nextTermOpensOn: "" });
  const [classForm, setClassForm] = useState({ name: "", level: "", stream: "" });
  const [subjectForm, setSubjectForm] = useState({ name: "", code: "" });
  const [teacherForm, setTeacherForm] = useState({ fullName: "", email: "", phone: "", staffNumber: "", jobTitle: "Teacher", initialPassword: "" });
  const [assignmentForm, setAssignmentForm] = useState({ classId: "", subjectId: "", teacherProfileId: "", academicYearId: "" });

  const activeYear = useMemo(() => data.academicYears.find((year) => year.status === "ACTIVE"), [data.academicYears]);
  const activeTerm = useMemo(() => data.academicYears.flatMap((year) => year.terms).find((term) => term.status === "ACTIVE"), [data.academicYears]);
  const profileReady = Boolean(profile.schoolName.trim() && (data.settings?.address || profile.address.trim()) && (data.settings?.phone || profile.phone.trim()));
  const calendarReady = Boolean(activeYear && activeTerm);
  const classesReady = data.classes.some((item) => item.isActive) && data.subjects.some((item) => item.isActive);
  const staffReady = data.teachers.length > 0;
  const steps = [profileReady, calendarReady, classesReady, staffReady];
  const completedSteps = steps.filter(Boolean).length;
  const selectedYearId = termForm.academicYearId || activeYear?.id || data.academicYears[0]?.id || "";
  const assignmentYearId = assignmentForm.academicYearId || activeYear?.id || data.academicYears[0]?.id || "";

  async function mutate(payload: Mutation, afterSuccess?: () => void) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok) {
        setError(result.error || "The change could not be saved. Please try again.");
        return false;
      }
      setNotice(result.message || "Your changes have been saved.");
      afterSuccess?.();
      router.refresh();
      return true;
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>, payload: Mutation, afterSuccess?: () => void) {
    event.preventDefault();
    await mutate(payload, afterSuccess);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/dashboard" className="inline-flex items-center gap-2 text-xs font-semibold text-slate-500 hover:text-blue-700"><ArrowLeft size={15} /> Back to overview</Link>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400"><ShieldCheck size={14} className="text-teal-600" /> Admin and headteacher access only</span>
      </div>

      <section className="overflow-hidden rounded-3xl bg-navy-900 text-white shadow-soft">
        <div className="relative grid gap-7 p-5 sm:p-7 lg:grid-cols-[1fr_290px] lg:items-center lg:p-8">
          <div className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full border-[38px] border-white/[0.035]" />
          <div className="relative">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-300/20 bg-teal-300/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-teal-100"><Settings2 size={12} /> Workspace setup</span>
            <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Make this school yours.</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-blue-100/75">Add the details your staff need to organise classes, the school year, and teaching assignments. Everything here is scoped to {data.school?.name ?? "your school"}.</p>
          </div>
          <div className="relative rounded-2xl border border-white/10 bg-white/[0.06] p-4">
            <div className="flex items-end justify-between"><div><p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-blue-100/60">Setup progress</p><p className="mt-1 text-xl font-bold">{completedSteps}<span className="ml-1 text-sm font-medium text-blue-100/60">of 4 areas</span></p></div><div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-300/10 text-teal-200"><CheckCircle2 size={21} /></div></div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-teal-300 transition-all" style={{ width: `${completedSteps * 25}%` }} /></div>
            <p className="mt-2 text-[10px] leading-4 text-blue-100/60">Your entries save to this school workspace. No messages or payments are sent from setup.</p>
          </div>
        </div>
        <div className="relative grid grid-cols-2 border-t border-white/10 sm:grid-cols-4">
          {[
            ["Profile", profileReady], ["Calendar", calendarReady], ["Classes", classesReady], ["Teachers", staffReady],
          ].map(([label, done], index) => <div key={String(label)} className={`flex items-center gap-2.5 px-4 py-3 ${index > 1 ? "border-t border-white/10 sm:border-t-0" : ""} ${index % 2 === 1 ? "border-l border-white/10" : ""} ${index > 1 ? "sm:border-l" : ""}`}><span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${done ? "bg-teal-300 text-navy-900" : "bg-white/10 text-blue-100/60"}`}>{done ? <Check size={13} /> : <span className="text-[10px] font-bold">{index + 1}</span>}</span><span className="text-xs font-semibold text-blue-50">{label}</span><span className={`ml-auto text-[9px] font-medium ${done ? "text-teal-200" : "text-blue-100/45"}`}>{done ? "Ready" : "Next"}</span></div>)}
        </div>
      </section>

      {(error || notice) && <div aria-live="polite" className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-teal-200 bg-teal-50 text-teal-900"}`}>
        {error ? <CircleAlert size={17} className="mt-0.5 shrink-0" /> : <CircleCheck size={17} className="mt-0.5 shrink-0" />}
        <p>{error || notice}</p>
      </div>}

      <div className="grid items-start gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav className="rounded-2xl border border-slate-200/80 bg-white p-2 shadow-sm" aria-label="School setup sections" role="tablist" aria-orientation="vertical">
          {tabs.map(({ id, label, icon: Icon }, index) => {
            const done = steps[index];
            const selected = activeTab === id;
            return <button key={id} id={`setup-tab-${id}`} type="button" role="tab" aria-selected={selected} aria-controls={`setup-panel-${id}`} onClick={() => setActiveTab(id)} className={`flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-100 ${selected ? "bg-blue-50 text-blue-800" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"}`}>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${selected ? "bg-white text-blue-700 shadow-sm" : "bg-slate-100 text-slate-500"}`}><Icon size={16} /></span>
              <span className="min-w-0 flex-1">{label}</span>
              {done ? <CheckCircle2 size={15} className="text-teal-600" /> : index === tabs.findIndex((tab) => tab.id === activeTab) ? <ChevronRight size={15} /> : null}
            </button>;
          })}
          <div className="mx-2 mt-3 border-t border-slate-100 pt-3 text-[10px] leading-5 text-slate-400">Changes are written to your school database and included in the school audit log.</div>
        </nav>

        <div role="tabpanel" id={`setup-panel-${activeTab}`} aria-labelledby={`setup-tab-${activeTab}`} className="min-w-0 space-y-5">
          {activeTab === "profile" && <SectionCard id="profile" icon={School} title="School profile" description="The name, location and contact information shown in your school workspace.">
            <form className="grid gap-5 sm:grid-cols-2" onSubmit={(event) => submit(event, { action: "save-profile", ...profile })}>
              <div className="sm:col-span-2"><Field label="School name" htmlFor="school-name"><input id="school-name" className="field-control" required minLength={2} maxLength={120} autoComplete="organization" value={profile.schoolName} onChange={(event) => setProfile((current) => ({ ...current, schoolName: event.target.value }))} /></Field></div>
              <Field label="School phone" htmlFor="school-phone" hint="Ghana mobile or landline, saved in +233 format when possible."><input id="school-phone" className="field-control" inputMode="tel" autoComplete="tel" maxLength={24} placeholder="024 123 4567" value={profile.phone} onChange={(event) => setProfile((current) => ({ ...current, phone: event.target.value }))} /></Field>
              <Field label="Headteacher / school lead" htmlFor="headteacher-name"><input id="headteacher-name" className="field-control" maxLength={120} autoComplete="name" placeholder="Full name" value={profile.headteacherName} onChange={(event) => setProfile((current) => ({ ...current, headteacherName: event.target.value }))} /></Field>
              <div className="sm:col-span-2"><Field label="School address" htmlFor="school-address"><textarea id="school-address" className="field-control min-h-24 resize-y" maxLength={240} autoComplete="street-address" placeholder="Street, town or district, region" value={profile.address} onChange={(event) => setProfile((current) => ({ ...current, address: event.target.value }))} /></Field></div>
              <div className="sm:col-span-2"><Field label="School motto (optional)" htmlFor="school-motto"><input id="school-motto" className="field-control" maxLength={160} placeholder="A short motto for your school" value={profile.motto} onChange={(event) => setProfile((current) => ({ ...current, motto: event.target.value }))} /></Field></div>
              <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2"><p className="text-[11px] text-slate-400">School code and timezone are managed by SchoolDesk support.</p><button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />} Save school profile</button></div>
            </form>
            <form className="mt-6 grid gap-4 border-t border-slate-100 pt-6 sm:grid-cols-[minmax(0,1fr)_140px_auto] sm:items-end" onSubmit={(event) => submit(event, { action: "save-absence-alerts", absenceAlertsEnabled: alerts.absenceAlertsEnabled, absenceAlertDays: Number(alerts.absenceAlertDays) })}>
              <div>
                <p className="text-sm font-bold text-navy-900">Absence follow-up list</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">Choose when a student appears on the attendance report’s follow-up list. SchoolDesk sends no SMS or WhatsApp alert — the list is a working list for the class teacher and school office, so keep contact with families inside your own process.</p>
                <label className="mt-3 inline-flex cursor-pointer items-start gap-2.5 text-xs font-semibold text-slate-700"><input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600" checked={alerts.absenceAlertsEnabled} disabled={busy} onChange={(event) => setAlerts((current) => ({ ...current, absenceAlertsEnabled: event.target.checked }))} /> Show the follow-up list on attendance reports</label>
              </div>
              <Field label="Alert after (absent days)" htmlFor="absence-alert-days"><input id="absence-alert-days" type="number" inputMode="numeric" min={1} max={20} step={1} required className="field-control" value={alerts.absenceAlertDays} disabled={busy || !alerts.absenceAlertsEnabled} onChange={(event) => setAlerts((current) => ({ ...current, absenceAlertDays: event.target.value }))} /></Field>
              <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <BellRing size={15} />} Save follow-up settings</button>
              <p className="text-[11px] leading-5 text-slate-400 sm:col-span-3">Attendance marks stay editable for today and the previous {data.settings?.attendanceLockDays ?? 3} calendar day(s); older dates are read-only on the attendance screen.</p>
            </form>
          </SectionCard>}

          {activeTab === "calendar" && <div className="space-y-5">
            <SectionCard icon={CalendarDays} title="Academic years and terms" description="Create the school's academic calendar. Only one term can be active at a time; activating a term also marks its academic year active.">
              <div className="mb-5 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Active academic year</p><p className="mt-1.5 text-sm font-bold text-navy-900">{activeYear?.name ?? "Not set"}</p><p className="mt-1 text-[11px] text-slate-500">{activeYear ? `${dateValue(activeYear.startsOn)} — ${dateValue(activeYear.endsOn)}` : "Create a year and term to begin."}</p></div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Active term</p><p className="mt-1.5 text-sm font-bold text-navy-900">{activeTerm?.name ?? "Not set"}</p><p className="mt-1 text-[11px] text-slate-500">{activeTerm ? `${dateValue(activeTerm.startsOn)} — ${dateValue(activeTerm.endsOn)}` : "No term is active yet."}</p></div>
              </div>

              <div className="grid gap-5 xl:grid-cols-2">
                <form className="rounded-xl border border-slate-200 p-4" onSubmit={(event) => submit(event, { action: "create-year", ...yearForm }, () => setYearForm({ name: "", startsOn: "", endsOn: "" }))}>
                  <div className="mb-4 flex items-center gap-2"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-700"><Plus size={16} /></span><div><h3 className="text-xs font-bold text-navy-900">Add academic year</h3><p className="text-[10px] text-slate-400">Example: 2026/2027</p></div></div>
                  <div className="space-y-3"><Field label="Year name" htmlFor="year-name"><input id="year-name" className="field-control" required minLength={4} maxLength={24} placeholder="2026/2027" value={yearForm.name} onChange={(event) => setYearForm((current) => ({ ...current, name: event.target.value }))} /></Field><div className="grid grid-cols-2 gap-3"><Field label="Starts on" htmlFor="year-start"><input id="year-start" type="date" className="field-control" required value={yearForm.startsOn} onChange={(event) => setYearForm((current) => ({ ...current, startsOn: event.target.value }))} /></Field><Field label="Ends on" htmlFor="year-end"><input id="year-end" type="date" className="field-control" required value={yearForm.endsOn} onChange={(event) => setYearForm((current) => ({ ...current, endsOn: event.target.value }))} /></Field></div><button type="submit" disabled={busy} className={buttonClassName("secondary", "min-h-10 w-full text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Create academic year</button></div>
                </form>

                <form className="rounded-xl border border-slate-200 p-4" onSubmit={(event) => submit(event, { action: "create-term", academicYearId: selectedYearId, termNumber: Number(termForm.termNumber), startsOn: termForm.startsOn, endsOn: termForm.endsOn, nextTermOpensOn: termForm.nextTermOpensOn || null }, () => setTermForm((current) => ({ ...current, startsOn: "", endsOn: "", nextTermOpensOn: "" })))}>
                  <div className="mb-4 flex items-center gap-2"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700"><CalendarDays size={16} /></span><div><h3 className="text-xs font-bold text-navy-900">Add a term</h3><p className="text-[10px] text-slate-400">Dates must fall within the selected year</p></div></div>
                  <div className="space-y-3"><Field label="Academic year" htmlFor="term-year"><select id="term-year" className="field-control" required value={selectedYearId} onChange={(event) => setTermForm((current) => ({ ...current, academicYearId: event.target.value }))}><option value="">Select academic year</option>{data.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.status === "ACTIVE" ? " · active" : ""}</option>)}</select></Field><div className="grid grid-cols-2 gap-3"><Field label="Term" htmlFor="term-number"><select id="term-number" className="field-control" value={termForm.termNumber} onChange={(event) => setTermForm((current) => ({ ...current, termNumber: event.target.value }))}><option value="1">Term 1</option><option value="2">Term 2</option><option value="3">Term 3</option></select></Field><Field label="Next term opens (optional)" htmlFor="next-term-date"><input id="next-term-date" type="date" className="field-control" value={termForm.nextTermOpensOn} onChange={(event) => setTermForm((current) => ({ ...current, nextTermOpensOn: event.target.value }))} /></Field></div><div className="grid grid-cols-2 gap-3"><Field label="Starts on" htmlFor="term-start"><input id="term-start" type="date" className="field-control" required value={termForm.startsOn} onChange={(event) => setTermForm((current) => ({ ...current, startsOn: event.target.value }))} /></Field><Field label="Ends on" htmlFor="term-end"><input id="term-end" type="date" className="field-control" required value={termForm.endsOn} onChange={(event) => setTermForm((current) => ({ ...current, endsOn: event.target.value }))} /></Field></div><button type="submit" disabled={busy || !data.academicYears.length} className={buttonClassName("primary", "min-h-10 w-full text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Create term</button></div>
                </form>
              </div>

              <div className="mt-6"><div className="mb-3 flex items-center justify-between gap-3"><h3 className="text-xs font-bold text-navy-900">Your academic calendar</h3><span className="text-[10px] text-slate-400">{data.academicYears.length} {data.academicYears.length === 1 ? "year" : "years"}</span></div>
                {data.academicYears.length ? <div className="space-y-3">{data.academicYears.map((year) => <article key={year.id} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h4 className="text-sm font-bold text-navy-900">{year.name}</h4><StatusPill tone={year.status === "ACTIVE" ? "teal" : year.status === "COMPLETED" ? "slate" : "blue"}>{year.status.toLowerCase()}</StatusPill></div><p className="mt-1 text-[11px] text-slate-500">{dateValue(year.startsOn)} — {dateValue(year.endsOn)}</p></div><span className="text-[10px] text-slate-400">{year.terms.length} {year.terms.length === 1 ? "term" : "terms"}</span></div>
                  {year.terms.length ? <div className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-100">{year.terms.map((term) => <div key={term.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3"><div><div className="flex items-center gap-2"><span className="text-xs font-semibold text-slate-800">{term.name}</span><StatusPill tone={term.status === "ACTIVE" ? "teal" : term.status === "COMPLETED" ? "slate" : "amber"}>{term.status.toLowerCase()}</StatusPill></div><p className="mt-1 text-[10px] text-slate-500">{dateValue(term.startsOn)} — {dateValue(term.endsOn)}{term.nextTermOpensOn ? ` · Next term ${dateValue(term.nextTermOpensOn)}` : ""}</p></div>{term.status === "ACTIVE" ? <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-teal-700"><CheckCircle2 size={14} /> Current term</span> : <button type="button" onClick={() => void mutate({ action: "activate-term", termId: term.id })} disabled={busy} className={buttonClassName("secondary", "min-h-8 px-3 text-[10px]")}>{busy ? <LoaderCircle size={13} className="animate-spin" /> : <Check size={13} />} Set active</button>}</div>)}</div> : <p className="mt-3 rounded-lg bg-slate-50 px-3 py-3 text-[11px] text-slate-500">No terms added to this academic year yet.</p>}
                </article>)}</div> : <EmptyState icon={CalendarDays} title="No academic years yet" description="Add an academic year above, then create terms and choose the active term." />}
              </div>
            </SectionCard>
          </div>}

          {activeTab === "classes" && <SectionCard icon={BookOpenCheck} title="Classes and subjects" description="Create the classes and curriculum subjects used for student enrolment, teacher assignments, attendance and school reports.">
            <div className="grid gap-5 xl:grid-cols-2">
              <div className="rounded-xl border border-slate-200 p-4">
                <div className="mb-4 flex items-center justify-between"><div><h3 className="text-xs font-bold text-navy-900">Class groups</h3><p className="mt-1 text-[10px] text-slate-400">{data.classes.filter((item) => item.isActive).length} active · {data.classes.length} total</p></div><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-700"><GraduationCap size={16} /></span></div>
                <form className="space-y-3 rounded-xl bg-slate-50 p-3" onSubmit={(event) => submit(event, { action: "create-class", name: classForm.name, level: classForm.level === "" ? null : Number(classForm.level), stream: classForm.stream }, () => setClassForm({ name: "", level: "", stream: "" }))}>
                  <Field label="Class name" htmlFor="class-name" hint="For example, KG 1, Primary 4 or JHS 2."><input id="class-name" className="field-control" required minLength={1} maxLength={48} placeholder="Primary 1" value={classForm.name} onChange={(event) => setClassForm((current) => ({ ...current, name: event.target.value }))} /></Field>
                  <div className="grid grid-cols-2 gap-3"><Field label="Level (optional)" htmlFor="class-level"><input id="class-level" type="number" min={0} max={9} className="field-control" placeholder="e.g. 4" value={classForm.level} onChange={(event) => setClassForm((current) => ({ ...current, level: event.target.value }))} /></Field><Field label="Stream (optional)" htmlFor="class-stream"><input id="class-stream" className="field-control" maxLength={20} placeholder="A" value={classForm.stream} onChange={(event) => setClassForm((current) => ({ ...current, stream: event.target.value }))} /></Field></div>
                  <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 w-full text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Add class</button>
                </form>
                <div className="mt-4 space-y-2">{data.classes.length ? data.classes.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 px-3 py-2.5"><div className="flex min-w-0 items-center gap-2.5"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><GraduationCap size={14} /></span><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800">{item.name}{item.stream ? ` · ${item.stream}` : ""}</p><p className="text-[10px] text-slate-400">{item.level === null ? "Level not set" : `Level ${item.level}`}</p></div></div><div className="flex shrink-0 items-center gap-2"><StatusPill tone={item.isActive ? "teal" : "slate"}>{item.isActive ? "Active" : "Archived"}</StatusPill><button type="button" disabled={busy} onClick={() => void mutate({ action: "set-class-status", classId: item.id, isActive: !item.isActive })} className="text-[10px] font-semibold text-blue-700 hover:text-blue-900">{item.isActive ? "Archive" : "Restore"}</button></div></div>) : <EmptyState icon={GraduationCap} title="No classes yet" description="Add your first class group above." />}</div>
              </div>

              <div className="rounded-xl border border-slate-200 p-4">
                <div className="mb-4 flex items-center justify-between"><div><h3 className="text-xs font-bold text-navy-900">Subjects</h3><p className="mt-1 text-[10px] text-slate-400">{data.subjects.filter((item) => item.isActive).length} active · {data.subjects.length} total</p></div><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700"><BookOpenCheck size={16} /></span></div>
                <form className="space-y-3 rounded-xl bg-slate-50 p-3" onSubmit={(event) => submit(event, { action: "create-subject", ...subjectForm }, () => setSubjectForm({ name: "", code: "" }))}>
                  <Field label="Subject name" htmlFor="subject-name"><input id="subject-name" className="field-control" required minLength={2} maxLength={80} placeholder="English Language" value={subjectForm.name} onChange={(event) => setSubjectForm((current) => ({ ...current, name: event.target.value }))} /></Field>
                  <Field label="Short code (optional)" htmlFor="subject-code"><input id="subject-code" className="field-control" maxLength={16} placeholder="ENG" value={subjectForm.code} onChange={(event) => setSubjectForm((current) => ({ ...current, code: event.target.value }))} /></Field>
                  <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 w-full text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Add subject</button>
                </form>
                <div className="mt-4 space-y-2">{data.subjects.length ? data.subjects.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 px-3 py-2.5"><div className="flex min-w-0 items-center gap-2.5"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><BookOpenCheck size={14} /></span><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800">{item.name}</p><p className="text-[10px] text-slate-400">{item.code || "No subject code"}</p></div></div><div className="flex shrink-0 items-center gap-2"><StatusPill tone={item.isActive ? "teal" : "slate"}>{item.isActive ? "Active" : "Archived"}</StatusPill><button type="button" disabled={busy} onClick={() => void mutate({ action: "set-subject-status", subjectId: item.id, isActive: !item.isActive })} className="text-[10px] font-semibold text-blue-700 hover:text-blue-900">{item.isActive ? "Archive" : "Restore"}</button></div></div>) : <EmptyState icon={BookOpenCheck} title="No subjects yet" description="Add subjects taught by your school." />}</div>
              </div>
            </div>
            <p className="mt-4 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-[11px] leading-5 text-blue-900"><strong>Note:</strong> Archiving a class or subject hides it from new teacher assignments. Existing records and historical assignments are retained.</p>
          </SectionCard>}

          {activeTab === "staff" && <div className="space-y-5">
            <SectionCard icon={UsersRound} title="Teacher accounts" description="Create staff sign-in profiles for this school. Teachers must replace the initial password at first sign-in. SchoolDesk does not send passwords or record staff privacy-notice acknowledgment.">
              {entitlement && (
                <p
                  className={`mb-4 rounded-xl border px-4 py-3 text-[11px] leading-5 ${
                    entitlement.seatHeadroom === 0 ? "border-rose-200 bg-rose-50 text-rose-900" : "border-slate-200 bg-slate-50 text-slate-600"
                  }`}
                >
                  <strong>
                    {entitlement.seatCount} of {entitlement.seatLimit} staff seats filled
                  </strong>{" "}
                  on the {entitlement.planName} plan.
                  {entitlement.seatHeadroom === 0
                    ? " There is no room for another teacher account: ask the platform team to move the school to a larger plan, or pause the account of somebody who has left in Staff & classes."
                    : ` Room for ${entitlement.seatHeadroom} more.`}
                </p>
              )}
              <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => submit(event, { action: "create-teacher", ...teacherForm }, () => setTeacherForm({ fullName: "", email: "", phone: "", staffNumber: "", jobTitle: "Teacher", initialPassword: "" }))}>
                <Field label="Full name" htmlFor="teacher-name"><input id="teacher-name" className="field-control" required minLength={2} maxLength={120} autoComplete="name" placeholder="Teacher full name" value={teacherForm.fullName} onChange={(event) => setTeacherForm((current) => ({ ...current, fullName: event.target.value }))} /></Field>
                <Field label="Email address" htmlFor="teacher-email"><input id="teacher-email" type="email" className="field-control" required maxLength={254} autoComplete="email" placeholder="teacher@school.com" value={teacherForm.email} onChange={(event) => setTeacherForm((current) => ({ ...current, email: event.target.value }))} /></Field>
                <Field label="Ghana phone number" htmlFor="teacher-phone"><input id="teacher-phone" inputMode="tel" className="field-control" required maxLength={24} autoComplete="tel" placeholder="024 123 4567" value={teacherForm.phone} onChange={(event) => setTeacherForm((current) => ({ ...current, phone: event.target.value }))} /></Field>
                <div className="grid grid-cols-2 gap-3"><Field label="Staff number (optional)" htmlFor="teacher-staff-number"><input id="teacher-staff-number" className="field-control" maxLength={32} placeholder="T-001" value={teacherForm.staffNumber} onChange={(event) => setTeacherForm((current) => ({ ...current, staffNumber: event.target.value }))} /></Field><Field label="Job title" htmlFor="teacher-title"><input id="teacher-title" className="field-control" maxLength={80} placeholder="Teacher" value={teacherForm.jobTitle} onChange={(event) => setTeacherForm((current) => ({ ...current, jobTitle: event.target.value }))} /></Field></div>
                <div className="sm:col-span-2"><Field label="Initial password" htmlFor="teacher-password" hint="At least 12 characters. The teacher must change it at first sign-in; do not send it in plain-text messages."><input id="teacher-password" type="password" className="field-control" required minLength={12} maxLength={72} autoComplete="new-password" value={teacherForm.initialPassword} onChange={(event) => setTeacherForm((current) => ({ ...current, initialPassword: event.target.value }))} /></Field></div>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 sm:col-span-2"><div className="flex items-start gap-2.5 text-amber-900"><CircleAlert size={16} className="mt-0.5 shrink-0" /><p className="text-[11px] leading-5"><strong>Credential delivery is not configured.</strong> SchoolDesk will not email or text login details. The teacher must change the initial password at first sign-in; the staff privacy-notice acknowledgment is not recorded.</p></div><button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 shrink-0 px-3 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <UserPlus size={15} />} Create teacher</button></div>
              </form>
              <div className="mt-5"><div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-bold text-navy-900">School teachers</h3><span className="text-[10px] text-slate-400">{data.teachers.length} {data.teachers.length === 1 ? "account" : "accounts"}</span></div>
                {data.teachers.length ? <div className="grid gap-3 sm:grid-cols-2">{data.teachers.map((teacher) => <article key={teacher.id} className="flex items-start gap-3 rounded-xl border border-slate-200 p-3.5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-bold text-teal-800">{teacher.membership.user.fullName.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}</span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="truncate text-xs font-bold text-slate-800">{teacher.membership.user.fullName}</p><StatusPill tone={teacher.membership.status === "ACTIVE" && teacher.membership.user.status === "ACTIVE" ? "teal" : "amber"}>{teacher.membership.status === "ACTIVE" && teacher.membership.user.status === "ACTIVE" ? "Active" : "Paused"}</StatusPill></div><p className="mt-1 truncate text-[10px] text-slate-500">{teacher.membership.user.email || "No email"} · {teacher.jobTitle || "Teacher"}</p><p className="mt-1 text-[10px] text-slate-400">{teacher.staffNumber ? `Staff no. ${teacher.staffNumber} · ` : ""}{teacher.membership.user.phoneE164 || "No phone"}</p></div></article>)}</div> : <EmptyState icon={UsersRound} title="No teachers added yet" description="Create teacher accounts here, then assign their classes and subjects below." />}
              </div>
            </SectionCard>

            <SectionCard icon={UserPlus} title="Class and subject assignments" description="Assign an active teacher to one active class and subject for an academic year. Assignments are scoped to this school.">
              <form className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" onSubmit={(event) => submit(event, { action: "assign-teacher", ...assignmentForm, academicYearId: assignmentYearId })}>
                <Field label="Academic year" htmlFor="assignment-year"><select id="assignment-year" className="field-control" required value={assignmentYearId} onChange={(event) => setAssignmentForm((current) => ({ ...current, academicYearId: event.target.value }))}><option value="">Select a year</option>{data.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.status === "ACTIVE" ? " · active" : ""}</option>)}</select></Field>
                <Field label="Class" htmlFor="assignment-class"><select id="assignment-class" className="field-control" required value={assignmentForm.classId} onChange={(event) => setAssignmentForm((current) => ({ ...current, classId: event.target.value }))}><option value="">Select class</option>{data.classes.filter((item) => item.isActive).map((item) => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}</select></Field>
                <Field label="Subject" htmlFor="assignment-subject"><select id="assignment-subject" className="field-control" required value={assignmentForm.subjectId} onChange={(event) => setAssignmentForm((current) => ({ ...current, subjectId: event.target.value }))}><option value="">Select subject</option>{data.subjects.filter((item) => item.isActive).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
                <Field label="Teacher" htmlFor="assignment-teacher"><select id="assignment-teacher" className="field-control" required value={assignmentForm.teacherProfileId} onChange={(event) => setAssignmentForm((current) => ({ ...current, teacherProfileId: event.target.value }))}><option value="">Select teacher</option>{data.teachers.filter((item) => item.membership.status === "ACTIVE" && item.membership.user.status === "ACTIVE").map((item) => <option key={item.id} value={item.id}>{item.membership.user.fullName}</option>)}</select></Field>
                <button type="submit" disabled={busy || !data.academicYears.length || !data.classes.some((item) => item.isActive) || !data.subjects.some((item) => item.isActive) || !data.teachers.length} className={buttonClassName("primary", "min-h-10 sm:col-span-2 xl:col-span-4")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Save assignment</button>
              </form>
              <div className="mt-6"><div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-bold text-navy-900">Current assignments</h3><span className="text-[10px] text-slate-400">{data.assignments.length} {data.assignments.length === 1 ? "assignment" : "assignments"}</span></div>
                {data.assignments.length ? <div className="overflow-x-auto rounded-xl border border-slate-100"><table className="w-full min-w-[560px] text-left text-xs"><thead><tr className="bg-slate-50 text-[9px] uppercase tracking-wide text-slate-400"><th className="px-3 py-2.5 font-semibold">Class</th><th className="px-3 py-2.5 font-semibold">Subject</th><th className="px-3 py-2.5 font-semibold">Teacher</th><th className="px-3 py-2.5 font-semibold">Academic year</th></tr></thead><tbody>{data.assignments.map((assignment) => <tr key={assignment.id} className="border-t border-slate-100"><td className="px-3 py-3 font-semibold text-slate-700">{assignment.schoolClass.name}{assignment.schoolClass.stream ? ` · ${assignment.schoolClass.stream}` : ""}</td><td className="px-3 py-3 text-slate-600">{assignment.subject.name}</td><td className="px-3 py-3 text-slate-600">{assignment.teacherProfile.membership.user.fullName}</td><td className="px-3 py-3 text-slate-500">{assignment.academicYear.name}{assignment.academicYear.status === "ACTIVE" ? " · active" : ""}</td></tr>)}</tbody></table></div> : <EmptyState icon={BookOpenCheck} title="No assignments yet" description="Create a teacher account, an academic year, classes and subjects to start assigning teaching groups." />}
              </div>
            </SectionCard>
          </div>}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5"><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div className="flex items-start gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700"><ShieldCheck size={17} /></span><div><p className="text-xs font-bold text-navy-900">Keep student and staff information private</p><p className="mt-1 max-w-2xl text-[11px] leading-5 text-slate-500">Only share school workspace access with authorised staff. Teacher access is limited by their school membership and assigned teaching groups.</p></div></div><Link href="/privacy" className="inline-flex min-h-9 shrink-0 items-center gap-1.5 text-xs font-bold text-blue-700 hover:text-blue-900">Read privacy notice <ArrowRight size={14} /></Link></div></div>
    </div>
  );
}

function EmptyState({ icon: Icon, title, description }: { icon: typeof CalendarDays; title: string; description: string }) {
  return <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center"><span className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-white text-slate-400 shadow-sm"><Icon size={17} /></span><p className="mt-2 text-xs font-semibold text-slate-700">{title}</p><p className="mx-auto mt-1 max-w-md text-[11px] leading-5 text-slate-500">{description}</p></div>;
}
