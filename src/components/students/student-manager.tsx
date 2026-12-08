"use client";

import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Camera,
  CircleCheck,
  GraduationCap,
  LoaderCircle,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserRound,
  UsersRound,
  FileSpreadsheet,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate } from "@/lib/format";

type StudentData = {
  id: string;
  admissionNumber: string;
  fullName: string;
  dateOfBirth: Date | string | null;
  gender: string;
  status: string;
  enrollments: Array<{ schoolClass: { name: string; stream: string }; academicYear: { name: string } }>;
  photos?: Array<{ id: string; updatedAt: Date | string }>;
  guardians: Array<{
    id: string;
    relationship: string;
    isPrimary: boolean;
    parentProfile: { membership: { user: { fullName: string; email: string | null; phoneE164: string | null; status: string } } };
  }>;
  consentMethod?: string | null;
  consentCollectedAt?: Date | string | null;
  consentReference?: string | null;
  consentBy?: { user: { fullName: string } } | null;
};

const CONSENT_METHODS = [
  { value: "SIGNED_FORM", label: "Signed consent form" },
  { value: "VERBAL", label: "Verbal statement (staff witnessed)" },
  { value: "WHATSAPP_OR_SMS_REPLY", label: "WhatsApp or SMS reply" },
  { value: "EMAIL", label: "Email" },
  { value: "OTHER", label: "Other documented method" },
] as const;

const consentLabel = (method?: string | null) => CONSENT_METHODS.find((entry) => entry.value === method)?.label ?? null;

type StudentManagerData = {
  classes: Array<{ id: string; name: string; stream: string; level: number | null }>;
  academicYears: Array<{ id: string; name: string; startsOn: Date; endsOn: Date }>;
  students: StudentData[];
  totalStudents: number;
};

type Mutation = Record<string, unknown>;
type GuardianDraft = { key: string; fullName: string; phone: string; email: string; relationship: string; isPrimary: boolean };

function asDate(value: Date | string | null | undefined) {
  return value ? new Date(value).toISOString().slice(0, 10) : "";
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return <div><label htmlFor={htmlFor} className="field-label">{label}</label>{children}{hint && <p className="mt-1 text-[10px] leading-4 text-slate-500">{hint}</p>}</div>;
}

function StatusPill({ status }: { status: string }) {
  const style = status === "ACTIVE" ? "bg-teal-50 text-teal-700" : status === "LEFT" ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-600";
  const label = status === "ACTIVE" ? "Active" : status === "LEFT" ? "Left school" : "Archived";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold ${style}`}>{label}</span>;
}

export function StudentManager({ data, defaultEnrollmentDate }: { data: StudentManagerData; defaultEnrollmentDate: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchedData, setSearchedData] = useState<{ students: StudentData[]; totalStudents: number } | null>(null);
  const [studentForm, setStudentForm] = useState({
    admissionNumber: "",
    fullName: "",
    dateOfBirth: "",
    gender: "UNSPECIFIED",
    classId: data.classes[0]?.id ?? "",
    academicYearId: data.academicYears[0]?.id ?? "",
    startsOn: defaultEnrollmentDate,
  });
  const [guardians, setGuardians] = useState<GuardianDraft[]>([]);
  const currentYear = data.academicYears[0];
  const displayStudents = searchedData?.students ?? data.students;
  const displayTotalStudents = searchedData?.totalStudents ?? data.totalStudents;

  async function mutate(payload: Mutation) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/students", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok) {
        setError(result.error || "The student record could not be saved.");
        return false;
      }
      setNotice(result.message || "Student record saved.");
      setSearchedData(null);
      setSearchQuery("");
      router.refresh();
      return true;
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function searchStudents(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/students", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "search-students", query: searchQuery }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string; students?: StudentData[]; totalStudents?: number };
      if (!response.ok) {
        setError(result.error || "The student search could not be completed.");
        return;
      }
      setSearchedData({ students: result.students ?? [], totalStudents: result.totalStudents ?? 0 });
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function createStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const guardianPayload = guardians.map((guardian) => ({
      fullName: guardian.fullName,
      phone: guardian.phone,
      email: guardian.email,
      relationship: guardian.relationship,
      isPrimary: guardian.isPrimary,
    }));
    const saved = await mutate({
      action: "create-student",
      ...studentForm,
      dateOfBirth: studentForm.dateOfBirth || null,
      guardians: guardianPayload,
    });
    if (saved) {
      setStudentForm((current) => ({ ...current, admissionNumber: "", fullName: "", dateOfBirth: "", gender: "UNSPECIFIED" }));
      setGuardians([]);
    }
  }

  function addGuardian() {
    setGuardians((current) => current.length >= 4 ? current : [...current, {
      key: `${Date.now()}-${Math.random()}`,
      fullName: "",
      phone: "",
      email: "",
      relationship: "Parent",
      isPrimary: current.length === 0,
    }]);
  }

  function removeGuardian(key: string) {
    setGuardians((current) => {
      const remaining = current.filter((guardian) => guardian.key !== key);
      if (remaining.length && !remaining.some((guardian) => guardian.isPrimary)) remaining[0] = { ...remaining[0]!, isPrimary: true };
      return remaining;
    });
  }

  function updateGuardian(key: string, field: keyof Omit<GuardianDraft, "key">, value: string | boolean) {
    setGuardians((current) => current.map((guardian) => guardian.key === key ? { ...guardian, [field]: value } : guardian));
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">Student records</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Students and guardians</h1><p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">Manage student profiles and current class placements. Parent contacts are linked to the student; parent sign-in is not enabled yet.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/dashboard/students/import" className={buttonClassName("secondary", "min-h-10 text-xs")}><FileSpreadsheet size={15} /> Import a register</Link>
          <Link href="/dashboard/setup" className={buttonClassName("secondary", "min-h-10 text-xs")}><CalendarDays size={15} /> School setup</Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Metric icon={GraduationCap} label="Student records" value={data.totalStudents.toLocaleString("en-GH")} tone="bg-blue-50 text-blue-700" />
        <Metric icon={UsersRound} label="Active classes" value={data.classes.length.toLocaleString("en-GH")} tone="bg-teal-50 text-teal-700" />
        <Metric icon={CalendarDays} label="Active academic year" value={currentYear?.name ?? "Not set"} tone="bg-violet-50 text-violet-700" />
      </div>

      <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-900"><ShieldCheck size={16} className="mt-0.5 shrink-0" /><p><strong>Private student records.</strong> This page is limited to school administrators and headteachers. Guardian memberships are created as invited contacts; no OTP, SMS, or parent portal access is issued from this screen.</p></div>
      {(error || notice) && <div aria-live="polite" className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-teal-200 bg-teal-50 text-teal-900"}`}>{error ? <AlertTriangle size={17} className="mt-0.5 shrink-0" /> : <CircleCheck size={17} className="mt-0.5 shrink-0" />}<p>{error || notice}</p></div>}

      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6"><div><h2 className="text-sm font-bold text-navy-900">Add a student</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">A current class placement needs an active academic year and class. Student names and admission numbers are school-specific.</p></div><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Plus size={17} /></span></div>
        {!currentYear || !data.classes.length ? <div className="p-4 sm:p-6"><div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p className="font-semibold">Finish school setup before enrolling students.</p><p className="mt-1 text-xs leading-5">Create an active academic year and at least one active class to begin.</p><Link href="/dashboard/setup" className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-blue-700">Open school setup <ArrowRight size={14} /></Link></div></div> : <form onSubmit={createStudent} className="space-y-5 p-4 sm:p-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Admission number" htmlFor="student-admission" hint="Unique within this school."><input id="student-admission" className="field-control" required maxLength={32} placeholder="e.g. SD-2026-001" value={studentForm.admissionNumber} onChange={(event) => setStudentForm((current) => ({ ...current, admissionNumber: event.target.value }))} /></Field>
            <div className="sm:col-span-2"><Field label="Student full name" htmlFor="student-name"><input id="student-name" className="field-control" required minLength={2} maxLength={120} autoComplete="name" placeholder="Student full name" value={studentForm.fullName} onChange={(event) => setStudentForm((current) => ({ ...current, fullName: event.target.value }))} /></Field></div>
            <Field label="Date of birth (optional)" htmlFor="student-dob"><input id="student-dob" type="date" className="field-control" value={studentForm.dateOfBirth} onChange={(event) => setStudentForm((current) => ({ ...current, dateOfBirth: event.target.value }))} /></Field>
            <Field label="Gender" htmlFor="student-gender"><select id="student-gender" className="field-control" value={studentForm.gender} onChange={(event) => setStudentForm((current) => ({ ...current, gender: event.target.value }))}><option value="UNSPECIFIED">Prefer not to specify</option><option value="FEMALE">Female</option><option value="MALE">Male</option></select></Field>
            <Field label="Class" htmlFor="student-class"><select id="student-class" className="field-control" required value={studentForm.classId} onChange={(event) => setStudentForm((current) => ({ ...current, classId: event.target.value }))}>{data.classes.map((schoolClass) => <option key={schoolClass.id} value={schoolClass.id}>{schoolClass.name}{schoolClass.stream ? ` · ${schoolClass.stream}` : ""}</option>)}</select></Field>
            <Field label="Academic year" htmlFor="student-year"><select id="student-year" className="field-control" required value={studentForm.academicYearId} onChange={(event) => setStudentForm((current) => ({ ...current, academicYearId: event.target.value }))}>{data.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</select></Field>
            <Field label="Enrollment starts" htmlFor="student-starts"><input id="student-starts" type="date" className="field-control" required value={studentForm.startsOn} onChange={(event) => setStudentForm((current) => ({ ...current, startsOn: event.target.value }))} /></Field>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xs font-bold text-navy-900">Parent / guardian contacts <span className="font-normal text-slate-400">· optional, up to 4</span></h3><p className="mt-1 max-w-2xl text-[10px] leading-5 text-slate-500">Phone numbers are normalized to Ghana format. One guardian can be marked primary. No parent invitation or OTP is sent.</p></div><button type="button" onClick={addGuardian} disabled={busy || guardians.length >= 4} className={buttonClassName("secondary", "min-h-9 px-3 text-[10px]")}><Plus size={14} /> Add guardian</button></div>
            {guardians.length ? <div className="mt-4 grid gap-3 lg:grid-cols-2">{guardians.map((guardian, index) => <article key={guardian.key} className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="mb-3 flex items-center justify-between gap-3"><div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-50 text-teal-700"><UserRound size={14} /></span><p className="text-xs font-bold text-slate-800">Guardian {index + 1}</p></div><button type="button" onClick={() => removeGuardian(guardian.key)} disabled={busy} className="text-[10px] font-semibold text-rose-600 hover:text-rose-800">Remove</button></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Full name" htmlFor={`guardian-name-${guardian.key}`}><input id={`guardian-name-${guardian.key}`} className="field-control" required minLength={2} maxLength={120} value={guardian.fullName} onChange={(event) => updateGuardian(guardian.key, "fullName", event.target.value)} /></Field>
                <Field label="Ghana phone" htmlFor={`guardian-phone-${guardian.key}`}><input id={`guardian-phone-${guardian.key}`} className="field-control" required inputMode="tel" maxLength={24} placeholder="024 123 4567" value={guardian.phone} onChange={(event) => updateGuardian(guardian.key, "phone", event.target.value)} /></Field>
                <Field label="Relationship" htmlFor={`guardian-relationship-${guardian.key}`}><input id={`guardian-relationship-${guardian.key}`} className="field-control" required minLength={2} maxLength={40} placeholder="Parent, aunt, guardian" value={guardian.relationship} onChange={(event) => updateGuardian(guardian.key, "relationship", event.target.value)} /></Field>
                <Field label="Email (optional)" htmlFor={`guardian-email-${guardian.key}`}><input id={`guardian-email-${guardian.key}`} type="email" className="field-control" maxLength={254} value={guardian.email} onChange={(event) => updateGuardian(guardian.key, "email", event.target.value)} /></Field>
              </div>
              <label className="mt-3 flex items-center gap-2 text-[11px] font-semibold text-slate-700"><input type="radio" name="primary-guardian" checked={guardian.isPrimary} onChange={() => setGuardians((current) => current.map((item) => ({ ...item, isPrimary: item.key === guardian.key })))} className="h-4 w-4 border-slate-300 text-blue-600 focus:ring-blue-500" /> Primary contact</label>
            </article>)}</div> : <div className="mt-4 rounded-lg border border-dashed border-slate-200 bg-white px-3 py-4 text-center text-[11px] text-slate-500">No guardian contact added yet. A guardian can be linked later when the parent module is available.</div>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="max-w-xl text-[10px] leading-5 text-slate-400">Student and guardian records are private school data. Confirm your school has authority to enter them and has provided the required privacy notice.</p><button type="submit" disabled={busy || !data.classes.length || !data.academicYears.length} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Save student record</button></div>
        </form>}
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:px-6"><div><h2 className="text-sm font-bold text-navy-900">Student directory</h2><p className="mt-1 text-[11px] text-slate-500">Showing {displayStudents.length} of {displayTotalStudents} records{displayTotalStudents > 100 ? " · search to narrow the list" : ""}. Search terms stay out of the page URL.</p></div>
          <form onSubmit={searchStudents} className="flex w-full gap-2 sm:max-w-sm"><label htmlFor="student-search" className="sr-only">Search students by name or admission number</label><div className="relative min-w-0 flex-1"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input id="student-search" maxLength={100} value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Name or admission number" className="field-control min-h-10 py-2 pl-9 text-xs" /></div><button type="submit" disabled={busy} className={buttonClassName("secondary", "min-h-10 px-3 text-xs")}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : "Search"}</button>{searchQuery && <button type="button" onClick={() => { setSearchQuery(""); setSearchedData(null); }} className="inline-flex min-h-10 items-center px-2 text-[10px] font-semibold text-slate-500">Clear</button>}</form>
        </div>
        <div className="p-4 sm:p-6">{displayStudents.length ? <div className="space-y-3">{displayStudents.map((student) => <StudentCard key={student.id} student={student} busy={busy} mutate={mutate} />)}</div> : <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-10 text-center"><GraduationCap className="mx-auto text-slate-300" size={27} /><p className="mt-3 text-sm font-semibold text-slate-700">{searchQuery ? "No students match this search" : "No student records yet"}</p><p className="mt-1 text-xs text-slate-500">{searchQuery ? "Try a different name or admission number." : "Use the form above to add a student and optional guardian contacts."}</p></div>}</div>
      </section>
    </div>
  );
}

function StudentCard({ student, busy, mutate }: { student: StudentData; busy: boolean; mutate: (payload: Mutation) => Promise<boolean> }) {
  const [draft, setDraft] = useState({
    admissionNumber: student.admissionNumber,
    fullName: student.fullName,
    dateOfBirth: asDate(student.dateOfBirth),
    gender: student.gender,
  });
  const enrollment = student.enrollments[0];
  const primary = student.guardians.find((guardian) => guardian.isPrimary);

  async function updateStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await mutate({ action: "update-student", studentId: student.id, ...draft, dateOfBirth: draft.dateOfBirth || null });
  }

  async function changeStatus(status: "LEFT" | "ARCHIVED") {
    const message = status === "LEFT" ? "Mark this student as having left the school? Current enrollment will be closed; historical records will remain." : "Archive this student? Current enrollment will be closed; historical records will remain.";
    if (!window.confirm(message)) return;
    await mutate({ action: "set-student-status", studentId: student.id, status });
  }

  return (
    <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 items-start gap-3"><StudentPhoto studentId={student.id} photo={student.photos?.[0]} name={student.fullName} /><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-sm font-bold text-navy-900">{student.fullName}</h3><StatusPill status={student.status} /></div><p className="mt-1 text-[10px] text-slate-500">{student.admissionNumber}{enrollment ? ` · ${enrollment.schoolClass.name}${enrollment.schoolClass.stream ? ` ${enrollment.schoolClass.stream}` : ""} · ${enrollment.academicYear.name}` : " · No current class placement"}</p></div></div>
        <div className="shrink-0 text-left sm:text-right"><p className="text-[10px] font-semibold text-slate-500">Primary guardian</p>{primary ? <><p className="mt-0.5 text-xs font-semibold text-slate-700">{primary.parentProfile.membership.user.fullName}</p><p className="mt-0.5 text-[10px] text-slate-500">{primary.parentProfile.membership.user.phoneE164 || "No phone"}</p></> : <p className="mt-1 text-[10px] text-slate-400">Not recorded</p>}</div>
      </div>
      <details className="mt-4 border-t border-slate-100 pt-3">
        <summary className="cursor-pointer list-none text-[11px] font-semibold text-blue-700 hover:text-blue-900">View student details, guardians, and record actions</summary>
        <div className="mt-4 grid gap-5 xl:grid-cols-[0.9fr_1.1fr]">
          <div>
            <h4 className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Student photo</h4>
            <PhotoManager studentId={student.id} photo={student.photos?.[0]} name={student.fullName} busy={busy} />
          </div>
          <GuardianPanel student={student} busy={busy} mutate={mutate} />
          <div>
            <h4 className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Update student profile</h4>
            <form onSubmit={updateStudent} className="mt-2 grid gap-3 sm:grid-cols-2">
              <Field label="Admission number" htmlFor={`edit-admission-${student.id}`}><input id={`edit-admission-${student.id}`} className="field-control" required maxLength={32} value={draft.admissionNumber} onChange={(event) => setDraft((current) => ({ ...current, admissionNumber: event.target.value }))} /></Field>
              <Field label="Full name" htmlFor={`edit-name-${student.id}`}><input id={`edit-name-${student.id}`} className="field-control" required minLength={2} maxLength={120} value={draft.fullName} onChange={(event) => setDraft((current) => ({ ...current, fullName: event.target.value }))} /></Field>
              <Field label="Date of birth" htmlFor={`edit-dob-${student.id}`}><input id={`edit-dob-${student.id}`} type="date" className="field-control" value={draft.dateOfBirth} onChange={(event) => setDraft((current) => ({ ...current, dateOfBirth: event.target.value }))} /></Field>
              <Field label="Gender" htmlFor={`edit-gender-${student.id}`}><select id={`edit-gender-${student.id}`} className="field-control" value={draft.gender} onChange={(event) => setDraft((current) => ({ ...current, gender: event.target.value }))}><option value="UNSPECIFIED">Prefer not to specify</option><option value="FEMALE">Female</option><option value="MALE">Male</option></select></Field>
              <button type="submit" disabled={busy} className={buttonClassName("secondary", "min-h-9 text-[10px] sm:col-span-2")}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : null} Save profile changes</button>
            </form>
            {student.status === "ACTIVE" && <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3"><button type="button" disabled={busy} onClick={() => void changeStatus("LEFT")} className="min-h-9 rounded-xl border border-amber-200 px-3 text-[10px] font-semibold text-amber-800 hover:bg-amber-50">Mark as left</button><button type="button" disabled={busy} onClick={() => void changeStatus("ARCHIVED")} className="min-h-9 rounded-xl border border-rose-200 px-3 text-[10px] font-semibold text-rose-700 hover:bg-rose-50">Archive record</button></div>}
            <p className="mt-2 text-[10px] leading-5 text-slate-400">Class transfers and re-enrolments use a separate enrollment-history workflow and are not available yet.</p>
          </div>
        </div>
      </details>
    </article>
  );
}

function GuardianPanel({ student, busy, mutate }: { student: StudentData; busy: boolean; mutate: (payload: Mutation) => Promise<boolean> }) {
  const [mode, setMode] = useState<"view" | "add" | "edit">("view");
  const [form, setForm] = useState({ guardianId: "", fullName: "", phone: "", email: "", relationship: "Guardian", isPrimary: false });
  const [consentForm, setConsentForm] = useState({ method: student.consentMethod ?? "", collectedOn: asDate(student.consentCollectedAt), reference: student.consentReference ?? "" });
  const [consentOpen, setConsentOpen] = useState(false);
  const guardians = student.guardians;
  const hasPrimary = guardians.some((guardian) => guardian.isPrimary);
  const canAdd = guardians.length < 4;

  function closeForm() {
    setMode("view");
    setForm({ guardianId: "", fullName: "", phone: "", email: "", relationship: "Guardian", isPrimary: false });
  }

  function startAdd() {
    setForm({ guardianId: "", fullName: "", phone: "", email: "", relationship: "Guardian", isPrimary: !hasPrimary });
    setMode("add");
  }

  function startEdit(guardian: StudentData["guardians"][number]) {
    setForm({
      guardianId: guardian.id,
      fullName: guardian.parentProfile.membership.user.fullName,
      phone: guardian.parentProfile.membership.user.phoneE164 ?? "",
      email: guardian.parentProfile.membership.user.email ?? "",
      relationship: guardian.relationship,
      isPrimary: guardian.isPrimary,
    });
    setMode("edit");
  }

  async function saveGuardian(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload: Mutation = {
      action: "save-guardian",
      studentId: student.id,
      fullName: form.fullName.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      relationship: form.relationship.trim(),
      isPrimary: form.isPrimary,
    };
    if (form.guardianId) payload.guardianId = form.guardianId;
    if (await mutate(payload)) closeForm();
  }

  async function removeGuardian(guardianId: string) {
    if (!window.confirm("Unlink this guardian from this student? The guardian account, their other children, and all history stay in the school records.")) return;
    await mutate({ action: "remove-guardian", studentId: student.id, guardianId });
  }

  async function saveConsent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await mutate({
      action: "save-consent",
      studentId: student.id,
      consentMethod: consentForm.method,
      consentCollectedAt: consentForm.collectedOn,
      consentReference: consentForm.reference.trim(),
    });
    if (ok) setConsentOpen(false);
  }

  async function clearConsent() {
    if (!window.confirm("Clear the recorded consent for this student? The directory will then show no consent on file, which blocks nothing but is visible on audits.")) return;
    await mutate({ action: "save-consent", studentId: student.id, clearConsent: true });
  }

  return <div>
    <h4 className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Parent / guardian contacts</h4>
    {guardians.length ? <div className="mt-2 space-y-2">{guardians.map((guardian) => <div key={guardian.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="text-xs font-semibold text-slate-800">{guardian.parentProfile.membership.user.fullName}</p>{guardian.isPrimary ? <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[9px] font-bold text-teal-700">Primary</span> : null}<span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-semibold text-slate-500">{guardian.parentProfile.membership.user.status === "ACTIVE" ? "Account active" : "Invite pending"}</span></div>
          <p className="mt-1 text-[10px] text-slate-500">{guardian.relationship} · {guardian.parentProfile.membership.user.phoneE164 || "No phone"}{guardian.parentProfile.membership.user.email ? ` · ${guardian.parentProfile.membership.user.email}` : ""}</p>
        </div>
        <div className="flex shrink-0 gap-1.5"><button type="button" disabled={busy} onClick={() => startEdit(guardian)} className="min-h-8 rounded-lg border border-slate-200 bg-white px-2 text-[10px] font-semibold text-slate-600 hover:bg-slate-100">Edit</button><button type="button" disabled={busy} onClick={() => void removeGuardian(guardian.id)} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 text-[10px] font-semibold text-rose-700 hover:bg-rose-50"><Trash2 size={12} /> Unlink</button></div>
      </div>
    </div>)}</div> : <p className="mt-2 rounded-lg bg-slate-50 px-3 py-4 text-[11px] leading-5 text-slate-500">No guardian linked yet. Add at least one contact so the school holds a verified emergency number for this child.</p>}
    {!hasPrimary && guardians.length > 0 && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[10px] leading-5 text-amber-900">No primary contact is set. Choose one so the office knows who to call first.</p>}

    {mode === "view" ? <button type="button" disabled={busy || !canAdd} onClick={startAdd} className={buttonClassName("secondary", "mt-3 min-h-9 w-full px-3 text-[10px]")}>{canAdd ? <><Plus size={13} /> Add a guardian contact</> : "Remove a contact to add another (maximum four)"}</button>
      : <form onSubmit={saveGuardian} className="mt-3 grid gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 sm:col-span-2">{mode === "add" ? "New guardian contact" : "Edit guardian contact"}</p>
        <Field label="Full name" htmlFor={`guardian-name-${student.id}`}><input id={`guardian-name-${student.id}`} className="field-control" required minLength={2} maxLength={120} value={form.fullName} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, fullName: event.target.value }))} /></Field>
        <Field label="Ghana phone" htmlFor={`guardian-phone-${student.id}`} hint="The phone number identifies the guardian account; reusing a number links the same person."><input id={`guardian-phone-${student.id}`} className="field-control" required inputMode="tel" maxLength={24} placeholder="024 123 4567" value={form.phone} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))} /></Field>
        <Field label="Relationship" htmlFor={`guardian-relationship-${student.id}`}><input id={`guardian-relationship-${student.id}`} className="field-control" required minLength={2} maxLength={40} value={form.relationship} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, relationship: event.target.value }))} /></Field>
        <Field label="Email (optional)" htmlFor={`guardian-email-${student.id}`}><input id={`guardian-email-${student.id}`} type="email" className="field-control" maxLength={254} value={form.email} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))} /></Field>
        <label className="flex items-start gap-2 text-[10px] font-semibold text-slate-600 sm:col-span-2"><input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600" checked={form.isPrimary} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, isPrimary: event.target.checked }))} /> Set as the primary contact for {student.fullName}</label>
        <div className="flex flex-wrap gap-2 sm:col-span-2"><button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-9 px-3 text-[10px]")}>{busy ? <LoaderCircle size={13} className="animate-spin" /> : <CircleCheck size={13} />} Save contact</button><button type="button" disabled={busy} onClick={closeForm} className={buttonClassName("ghost", "min-h-9 px-3 text-[10px]")}>Cancel</button></div>
        <p className="text-[10px] leading-5 text-slate-400 sm:col-span-2">Name and email live on the guardian’s SchoolDesk account, so they can only be changed here while that account belongs to this school alone. A pending contact cannot sign in: no OTP, invitation, or message is sent.</p>
      </form>}

    <h4 className="mt-5 text-[10px] font-bold uppercase tracking-wide text-slate-400">Guardian consent</h4>
    {student.consentMethod ? <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-[11px] font-bold text-teal-900">{consentLabel(student.consentMethod)}</p><p className="mt-1 text-[10px] leading-5 text-teal-900/80">Collected {asDate(student.consentCollectedAt) ? formatGhanaDate(student.consentCollectedAt!) : "date not recorded"}{student.consentReference ? ` · reference ${student.consentReference}` : ""}{student.consentBy ? ` · recorded by ${student.consentBy.user.fullName}` : ""}</p></div><div className="flex shrink-0 gap-1.5"><button type="button" disabled={busy} onClick={() => setConsentOpen((current) => !current)} className="min-h-8 rounded-lg border border-teal-200 bg-white px-2 text-[10px] font-semibold text-teal-800 hover:bg-teal-50">{consentOpen ? "Close" : "Correct"}</button><button type="button" disabled={busy} onClick={() => void clearConsent()} className="min-h-8 rounded-lg border border-slate-200 bg-white px-2 text-[10px] font-semibold text-slate-600 hover:bg-slate-100">Clear</button></div></div>
      <p className="mt-2 text-[10px] leading-5 text-teal-900/70">This records the school’s own consent decision for processing child data. It is not a legal opinion; keep the signed form on file.</p>
    </div> : <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[10px] leading-5 text-amber-900">No consent recorded. The student directory can still hold records, but the school should document the lawful basis before adding more child or finance data.</p>}
    {(consentOpen || !student.consentMethod) && <form onSubmit={saveConsent} className="mt-3 grid gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2">
      <Field label="How consent was collected" htmlFor={`consent-method-${student.id}`}><select id={`consent-method-${student.id}`} className="field-control" required value={consentForm.method} disabled={busy} onChange={(event) => setConsentForm((current) => ({ ...current, method: event.target.value }))}><option value="" disabled>Choose a method…</option>{CONSENT_METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}</select></Field>
      <Field label="Date collected" htmlFor={`consent-date-${student.id}`}><input id={`consent-date-${student.id}`} type="date" className="field-control" required max={new Date().toISOString().slice(0, 10)} value={consentForm.collectedOn} disabled={busy} onChange={(event) => setConsentForm((current) => ({ ...current, collectedOn: event.target.value }))} /></Field>
      <Field label="Reference (optional)" htmlFor={`consent-reference-${student.id}`} hint="Form number or file reference, 2–80 characters."><input id={`consent-reference-${student.id}`} className="field-control" maxLength={80} placeholder="e.g. CONSENT-2026-014" value={consentForm.reference} disabled={busy} onChange={(event) => setConsentForm((current) => ({ ...current, reference: event.target.value }))} /></Field>
      <div className="flex items-end"><button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-9 w-full px-3 text-[10px]")}>{busy ? <LoaderCircle size={13} className="animate-spin" /> : <ShieldCheck size={13} />} Record consent</button></div>
    </form>}
    <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2.5 text-[10px] leading-5 text-blue-900">Parent access is not enabled. No OTP has been sent, and a contact link does not grant portal sign-in.</div>
  </div>;
}

function PhotoImage({ src, alt, className, size }: { src: string; alt: string; className: string; size: number }) {
  // An <img> element is deliberate here: the photo is an authenticated, tenant-scoped
  // binary served by our own route with a private cache header, so next/image adds nothing.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} width={size} height={size} className={className} />;
}

function photoSrc(studentId: string, photo: { updatedAt: Date | string } | undefined) {
  if (!photo) return null;
  const stamp = new Date(photo.updatedAt).getTime();
  return `/api/school/students/${studentId}/photo?v=${Number.isFinite(stamp) ? stamp : 0}`;
}

function StudentPhoto({ studentId, photo, name }: { studentId: string; photo?: { id: string; updatedAt: Date | string }; name: string }) {
  const src = photoSrc(studentId, photo);
  const initials = name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
  if (!src) return <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-sm font-bold text-blue-700">{initials}</span>;
  return <PhotoImage src={src} alt={`Photo of ${name}`} size={40} className="h-10 w-10 shrink-0 rounded-xl border border-slate-200 bg-blue-50 object-cover" />;
}

function PhotoManager({ studentId, photo, name, busy }: { studentId: string; photo?: { id: string; updatedAt: Date | string }; name: string; busy: boolean }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const src = photoSrc(studentId, photo);
  const pending = uploading || busy;

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setIsError(true);
      setMessage("Choose a JPEG, PNG, or WebP photo first.");
      return;
    }
    setUploading(true);
    setMessage("");
    try {
      const form = new FormData();
      form.append("photo", file);
      const response = await fetch(`/api/school/students/${studentId}/photo`, { method: "PUT", body: form });
      const result = await response.json().catch(() => ({})) as { message?: string; error?: string };
      setIsError(!response.ok);
      setMessage(result.error || result.message || "The photo could not be saved.");
      if (response.ok) {
        setFile(null);
        router.refresh();
      }
    } catch {
      setIsError(true);
      setMessage("We could not reach the server. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  }

  async function remove() {
    if (!window.confirm("Remove this student photo? The file is deleted for everyone; this action is audited.")) return;
    setUploading(true);
    setMessage("");
    try {
      const response = await fetch(`/api/school/students/${studentId}/photo`, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as { message?: string; error?: string };
      setIsError(!response.ok);
      setMessage(result.error || result.message || "The photo could not be removed.");
      if (response.ok) router.refresh();
    } catch {
      setIsError(true);
      setMessage("We could not reach the server. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  }

  return <div className="mt-2 rounded-lg border border-slate-100 bg-slate-50 p-3">
    <div className="flex flex-wrap items-center gap-3">
      {src ? <PhotoImage src={src} alt={`Photo of ${name}`} size={56} className="h-14 w-14 rounded-xl border border-slate-200 bg-white object-cover" /> : <span className="flex h-14 w-14 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-white text-slate-400"><Camera size={18} /></span>}
      <div className="min-w-0">
        <p className="text-[10px] leading-5 text-slate-500">Photos are private to this school: leadership and teachers can view them, and only an administrator or headteacher can change them. JPEG, PNG, or WebP up to 2 MB.</p>
        {photo && <p className="mt-1 text-[10px] text-slate-400">Last updated {new Date(photo.updatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</p>}
      </div>
    </div>
    <form onSubmit={upload} className="mt-3 flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1"><label htmlFor={`photo-file-${studentId}`} className="field-label">Photo file</label><input id={`photo-file-${studentId}`} type="file" accept="image/jpeg,image/png,image/webp" disabled={pending} className="field-control min-h-9 py-1.5 text-[10px] file:mr-2 file:rounded-md file:border-0 file:bg-blue-50 file:px-2 file:py-1 file:text-[10px] file:font-semibold file:text-blue-700" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setMessage(""); }} /></div>
      <button type="submit" disabled={pending || !file} className={buttonClassName("secondary", "min-h-9 px-3 text-[10px]")}>{uploading ? <LoaderCircle size={13} className="animate-spin" /> : <Camera size={13} />} {photo ? "Replace photo" : "Upload photo"}</button>
      {photo && <button type="button" onClick={remove} disabled={pending} className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-rose-200 px-3 text-[10px] font-semibold text-rose-700 hover:bg-rose-50"><Trash2 size={13} /> Remove</button>}
    </form>
    {message && <p className={`mt-2 text-[10px] leading-5 ${isError ? "text-rose-700" : "text-teal-800"}`} aria-live="polite">{message}</p>}
  </div>;
}

function Metric({ icon: Icon, label, value, tone }: { icon: typeof GraduationCap; label: string; value: string; tone: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-navy-900">{value}</p></div><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tone}`}><Icon size={17} /></span></div></article>;
}
