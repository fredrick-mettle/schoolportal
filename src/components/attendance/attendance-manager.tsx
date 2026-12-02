"use client";

import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  LoaderCircle,
  ShieldCheck,
  UserCheck,
  UsersRound,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate } from "@/lib/format";
import type { AttendanceWorkspaceData } from "@/server/services/attendance";

type AttendanceStudent = AttendanceWorkspaceData["students"][number];
type AttendanceStatus = "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";
type Draft = { status: AttendanceStatus | ""; note: string };
type ApiResult = { message?: string; error?: string; markedCount?: number };

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return <div><label htmlFor={htmlFor} className="field-label">{label}</label>{children}</div>;
}

function StatusPill({ status }: { status: AttendanceStatus | "" }) {
  if (!status) return <span className="rounded-full bg-slate-100 px-2 py-1 text-[9px] font-bold text-slate-500">Not marked</span>;
  const style = status === "PRESENT" ? "bg-teal-50 text-teal-700" : status === "ABSENT" ? "bg-rose-50 text-rose-700" : status === "LATE" ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-blue-700";
  const label = status === "PRESENT" ? "Present" : status === "ABSENT" ? "Absent" : status === "LATE" ? "Late" : "Excused";
  return <span className={`rounded-full px-2 py-1 text-[9px] font-bold ${style}`}>{label}</span>;
}

export function AttendanceManager({ data }: { data: AttendanceWorkspaceData }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(data.students.map((student) => [student.id, {
    status: (student.status ?? "") as AttendanceStatus | "",
    note: student.note,
  }])));

  const markedStudents = data.students.filter((student) => Boolean(drafts[student.id]?.status));
  const counts = data.students.reduce((summary, student) => {
    const status = drafts[student.id]?.status;
    if (status === "PRESENT") summary.present += 1;
    if (status === "ABSENT") summary.absent += 1;
    if (status === "LATE") summary.late += 1;
    if (status === "EXCUSED") summary.excused += 1;
    return summary;
  }, { present: 0, absent: 0, late: 0, excused: 0 });
  const editable = !data.lockReason && !data.tooManyStudents && data.students.length > 0;

  async function saveAttendance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data.selectedClassId || !markedStudents.length) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/attendance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "save-attendance",
          classId: data.selectedClassId,
          attendanceDate: data.attendanceDate,
          records: markedStudents.map((student) => ({
            studentId: student.id,
            status: drafts[student.id]!.status,
            note: drafts[student.id]!.note,
          })),
        }),
      });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok) {
        setError(result.error || "Attendance could not be saved.");
        return;
      }
      setNotice(result.message || "Attendance saved. Unsubmitted students were left unchanged.");
      router.refresh();
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function setStudentStatus(studentId: string, status: AttendanceStatus | "") {
    setDrafts((current) => ({ ...current, [studentId]: { status, note: current[studentId]?.note ?? "" } }));
  }

  function setStudentNote(studentId: string, note: string) {
    setDrafts((current) => ({ ...current, [studentId]: { status: current[studentId]?.status ?? "", note } }));
  }

  function markAllPresent() {
    setDrafts((current) => Object.fromEntries(data.students.map((student) => [student.id, {
      status: "PRESENT" as const,
      note: current[student.id]?.note ?? "",
    }])));
  }

  const classLabel = data.classes.find((schoolClass) => schoolClass.id === data.selectedClassId);

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">Classroom workflow</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Daily attendance</h1><p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">Mark present, absent, late, or excused for students currently enrolled in the selected class.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"><ShieldCheck size={15} className="text-blue-600" /> Leadership and assigned teachers</span>
          <Link href="/dashboard/attendance/report" className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}><ClipboardCheck size={14} /> Term report</Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Metric icon={UsersRound} label="Class roster" value={data.students.length.toLocaleString("en-GH")} tone="bg-blue-50 text-blue-700" />
        <Metric icon={ClipboardCheck} label="Marked" value={`${markedStudents.length} / ${data.students.length}`} tone="bg-violet-50 text-violet-700" />
        <Metric icon={UserCheck} label="Present" value={counts.present.toLocaleString("en-GH")} tone="bg-teal-50 text-teal-700" />
        <Metric icon={AlertTriangle} label="Absent" value={counts.absent.toLocaleString("en-GH")} tone="bg-rose-50 text-rose-700" />
        <Metric icon={CalendarDays} label="Late / excused" value={`${counts.late} / ${counts.excused}`} tone="bg-amber-50 text-amber-800" />
      </div>

      {(error || notice) && <div aria-live="polite" className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-teal-200 bg-teal-50 text-teal-900"}`}>{error ? <AlertTriangle size={17} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={17} className="mt-0.5 shrink-0" />}<p>{error || notice}</p></div>}

      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">Choose class and date</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">{data.activeTerm ? `Active term: ${data.activeTerm.name} · ${data.activeTerm.academicYearName} (${formatGhanaDate(data.activeTerm.startsOn)}–${formatGhanaDate(data.activeTerm.endsOn)})` : "An active academic term is required."}</p></div><span className="rounded-xl bg-blue-50 p-2 text-blue-700"><CalendarDays size={17} /></span></div>
        <form action="/dashboard/attendance" method="get" className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_auto] sm:items-end">
          <Field label="Class" htmlFor="attendance-class"><select id="attendance-class" name="classId" required defaultValue={data.selectedClassId} disabled={!data.classes.length} className="field-control">
            {data.classes.length ? data.classes.map((schoolClass) => <option key={schoolClass.id} value={schoolClass.id}>{schoolClass.name}{schoolClass.stream ? ` · ${schoolClass.stream}` : ""}</option>) : <option value="">No assigned classes</option>}
          </select></Field>
          <Field label="Attendance date" htmlFor="attendance-date"><input id="attendance-date" type="date" name="date" required defaultValue={data.attendanceDate} className="field-control" /></Field>
          <button type="submit" disabled={!data.classes.length} className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}><CalendarDays size={14} /> View roster</button>
        </form>
      </section>

      <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-900"><ShieldCheck size={16} className="mt-0.5 shrink-0" /><p><strong>Attendance controls.</strong> Teachers can only mark classes assigned to them for the active academic year. Marks can be added or corrected for today and the previous {data.attendanceLockDays} calendar day(s); future and older dates are read-only. Blank students remain unmarked and are never automatically marked absent.</p></div>

      {data.lockReason && <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><div><p className="font-semibold">Attendance is read-only for this selection.</p><p className="mt-1">{data.lockReason}</p>{!data.activeTerm && <Link href="/dashboard/setup" className="mt-2 inline-flex font-bold text-blue-700">Open school setup →</Link>}</div></div>}

      {data.tooManyStudents ? <section className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center"><UsersRound className="mx-auto text-amber-700" size={27} /><h2 className="mt-3 text-sm font-bold text-amber-900">Roster exceeds the safe batch limit</h2><p className="mt-1 text-xs leading-5 text-amber-800">This class has more than 500 currently enrolled students. No attendance marks are shown or saved until the roster is reviewed.</p></section>
        : !data.students.length ? <section className="rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center"><UsersRound className="mx-auto text-slate-300" size={27} /><h2 className="mt-3 text-sm font-bold text-slate-700">{classLabel ? "No active students in this class" : "No classes available"}</h2><p className="mt-1 text-xs leading-5 text-slate-500">{classLabel ? "Active student enrollments for the term will appear here." : "Set up an active class or ask your school administrator to assign your classes."}</p></section>
        : <form onSubmit={saveAttendance} className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
          <div className="flex flex-col justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:px-6"><div><h2 className="text-sm font-bold text-navy-900">{classLabel?.name}{classLabel?.stream ? ` · ${classLabel.stream}` : ""} roster</h2><p className="mt-1 text-[11px] text-slate-500">{formatGhanaDate(data.attendanceDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · {markedStudents.length} of {data.students.length} students marked</p></div><button type="button" disabled={!editable || busy} onClick={markAllPresent} className={buttonClassName("secondary", "min-h-9 px-3 text-[10px]")}><UserCheck size={14} /> Mark all present</button></div>
          <div className="divide-y divide-slate-100">{data.students.map((student, index) => <StudentAttendanceRow key={student.id} student={student} index={index} draft={drafts[student.id] ?? { status: "", note: "" }} disabled={!editable || busy} setStatus={setStudentStatus} setNote={setStudentNote} />)}</div>
          <div className="flex flex-col justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-4 py-4 sm:flex-row sm:items-center sm:px-6"><p className="max-w-2xl text-[10px] leading-5 text-slate-500">Only students with a selected status are saved. Notes are optional; keep them brief and do not include sensitive personal or health details.</p><button type="submit" disabled={!editable || busy || markedStudents.length === 0} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <ClipboardCheck size={15} />} Save {markedStudents.length || "attendance"} mark{markedStudents.length === 1 ? "" : "s"}</button></div>
        </form>}
    </div>
  );
}

function StudentAttendanceRow({ student, index, draft, disabled, setStatus, setNote }: {
  student: AttendanceStudent;
  index: number;
  draft: Draft;
  disabled: boolean;
  setStatus: (studentId: string, status: AttendanceStatus | "") => void;
  setNote: (studentId: string, note: string) => void;
}) {
  return <article className="grid gap-3 px-4 py-3.5 sm:grid-cols-[minmax(0,1.1fr)_160px_minmax(0,0.9fr)] sm:items-center sm:px-6">
    <div className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[10px] font-bold text-blue-700">{String(index + 1).padStart(2, "0")}</span><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800">{student.fullName}</p><p className="mt-0.5 text-[10px] text-slate-400">{student.admissionNumber}</p></div><span className="ml-auto hidden sm:inline-flex"><StatusPill status={draft.status} /></span></div>
    <div><label htmlFor={`attendance-status-${student.id}`} className="sr-only">Attendance status for {student.fullName}</label><select id={`attendance-status-${student.id}`} className="field-control min-h-9 py-2 text-xs" value={draft.status} disabled={disabled} onChange={(event) => setStatus(student.id, event.target.value as AttendanceStatus | "")}><option value="" disabled={Boolean(student.status)}>Choose status…</option><option value="PRESENT">Present</option><option value="ABSENT">Absent</option><option value="LATE">Late</option><option value="EXCUSED">Excused</option></select></div>
    <div><label htmlFor={`attendance-note-${student.id}`} className="sr-only">Optional note for {student.fullName}</label><input id={`attendance-note-${student.id}`} className="field-control min-h-9 py-2 text-xs" maxLength={240} placeholder="Optional note (brief)" value={draft.note} disabled={disabled} onChange={(event) => setNote(student.id, event.target.value)} /></div>
  </article>;
}

function Metric({ icon: Icon, label, value, tone }: { icon: typeof CalendarDays; label: string; value: string; tone: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-navy-900">{value}</p></div><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tone}`}><Icon size={17} /></span></div></article>;
}
