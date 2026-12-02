"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, BellOff, CalendarDays, ClipboardCheck, Download, Printer, ShieldCheck, UsersRound } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatAttendanceRate } from "@/lib/attendance";
import { formatGhanaDate } from "@/lib/format";
import type { AttendanceReportWorkspaceData } from "@/server/services/attendance-reports";

type Props = {
  data: AttendanceReportWorkspaceData;
  selectedClassId: string;
  selectedTermId: string;
};

export function AttendanceReportView({ data, selectedClassId, selectedTermId }: Props) {
  const router = useRouter();
  const [classId, setClassId] = useState(selectedClassId);
  const [termId, setTermId] = useState(selectedTermId);
  const { selectedClass, selectedTerm, students, totals, followUp, coverage, alerts } = data;
  const unmarkedRosterSize = students.filter((student) => student.markedDays === 0).length;

  function submitSelection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    if (classId) params.set("classId", classId);
    if (termId) params.set("termId", termId);
    router.push(`/dashboard/attendance/report${params.toString() ? `?${params.toString()}` : ""}`);
  }

  const exportQuery = selectedClass && selectedTerm
    ? `?classId=${encodeURIComponent(selectedClass.id)}&termId=${encodeURIComponent(selectedTerm.id)}`
    : "";

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">Academic workspace</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Attendance reports</h1><p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">Roll up a class’s saved attendance registers for a term: days present, absent, late, and excused per student, presence rates, and the in-school follow-up list.</p></div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"><ShieldCheck size={15} className="text-blue-600" /> Staff-only report</span>
          {students.length > 0 && <><a href={`/api/school/attendance/export${exportQuery}`} className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}><Download size={14} /> Download CSV</a><button type="button" onClick={() => window.print()} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}><Printer size={14} /> Print report</button></>}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
        <Summary icon={CalendarDays} label="Days marked this term" value={`${coverage.markedSessions.toLocaleString("en-GH")} session${coverage.markedSessions === 1 ? "" : "s"}`} hint={coverage.firstMarkedOn ? `${formatGhanaDate(coverage.firstMarkedOn)} – ${formatGhanaDate(coverage.lastMarkedOn ?? coverage.firstMarkedOn)}` : "No marks saved yet"} />
        <Summary icon={UsersRound} label="Students on this report" value={students.length.toLocaleString("en-GH")} hint={unmarkedRosterSize ? `${unmarkedRosterSize} with no mark on any day` : "Every student has at least one saved mark"} />
        <Summary icon={ClipboardCheck} label="Class presence rate" value={formatAttendanceRate(totals.presenceRateBasisPoints)} hint={`Present ${totals.presentDays} · Late ${totals.lateDays} across ${totals.markedDays.toLocaleString("en-GH")} student-days`} />
        <Summary icon={AlertTriangle} label="Unexcused absences" value={totals.absentDays.toLocaleString("en-GH")} hint={alerts.enabled ? `${followUp.length} student${followUp.length === 1 ? "" : "s"} at or above the ${alerts.thresholdDays}-day follow-up threshold` : "Follow-up list is off — turn it on in school setup"} />
      </div>

      {data.classes.length > 0 && data.terms.length > 0 && <div className="rounded-2xl border border-slate-200/80 bg-white p-4 text-xs shadow-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end print:hidden">
        <form onSubmit={submitSelection} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <div>
            <label htmlFor="attendance-report-class" className="field-label">Class</label>
            <select id="attendance-report-class" className="field-control" value={classId} onChange={(event) => setClassId(event.target.value)}>
              {data.classes.map((schoolClass) => <option key={schoolClass.id} value={schoolClass.id}>{schoolClass.label} · current enrollment</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="attendance-report-term" className="field-label">Term</label>
            <select id="attendance-report-term" className="field-control" value={termId} onChange={(event) => setTermId(event.target.value)}>
              {data.terms.map((term) => <option key={term.id} value={term.id}>{term.name} · {term.academicYearName}{term.status === "ACTIVE" ? " · Active" : ""}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap gap-2"><button type="submit" className={buttonClassName("primary", "min-h-9 px-4 text-xs")}>Load report</button>{data.selectedClass && data.selectedTerm && <a href={`/dashboard/attendance${classId ? `?classId=${encodeURIComponent(classId)}` : ""}`} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>Mark attendance</a>}</div>
          <p className="text-[10px] leading-5 text-slate-500 sm:col-span-3">Reports count only days saved on the attendance screen, so an unregistered day is never assumed present. Teachers see the classes assigned to them for the term’s academic year; school leadership sees every active class.</p>
        </form>
      </div>}

      {data.message && <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900 print:hidden"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><p>{data.message}</p></div>}

      {selectedClass && selectedTerm && students.length > 0 && <div className="space-y-4">
        {alerts.enabled && <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
            <div><h2 className="text-sm font-bold text-navy-900">Absence follow-up list</h2><p className="mt-1 max-w-2xl text-[11px] leading-5 text-slate-500">Students with {alerts.thresholdDays} or more days marked absent in {selectedTerm.name}. {followUp.length ? "Work this list through the class teacher and the school’s own contact process." : "No student has reached the threshold this term."}</p></div>
            <span className="inline-flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-[10px] font-semibold text-slate-600"><BellOff size={14} /> No message is sent automatically</span>
          </div>
          {followUp.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-xs"><thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="px-4 pb-2 font-semibold sm:px-6">Student</th><th className="pb-2 font-semibold">Absent days</th><th className="pb-2 font-semibold">Last absent</th><th className="pb-2 font-semibold">Presence rate</th><th className="px-4 pb-2 font-semibold sm:px-6">Excused days</th></tr></thead><tbody>{followUp.map((student) => <tr key={student.studentId} className="border-b border-slate-50 last:border-0"><td className="px-4 py-2.5 pr-3 sm:px-6"><p className="font-semibold text-slate-800">{student.fullName}</p><p className="mt-0.5 text-[10px] text-slate-400">{student.admissionNumber}</p></td><td className="py-2.5 pr-3 font-bold text-amber-800">{student.absentDays}</td><td className="py-2.5 pr-3 text-slate-600">{student.lastAbsentOn ? formatGhanaDate(student.lastAbsentOn) : "—"}</td><td className="py-2.5 pr-3 text-slate-600">{formatAttendanceRate(student.presenceRateBasisPoints)}</td><td className="px-4 py-2.5 sm:px-6">{student.excusedDays}</td></tr>)}</tbody></table></div>}
        </section>}

        <article className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm print:border-0 print:shadow-none">
          <header className="border-b border-slate-100 px-4 py-4 sm:px-6 print:px-0">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><p className="text-sm font-bold text-navy-900">{data.schoolName}</p><p className="mt-0.5 text-[10px] uppercase tracking-wide text-slate-500">Term attendance report</p></div>
              <div className="text-left sm:text-right"><p className="text-[10px] font-semibold text-slate-500">{selectedClass.name}{selectedClass.stream ? ` ${selectedClass.stream}` : ""} · {selectedTerm.name} · {selectedTerm.academicYearName}</p><p className="mt-0.5 text-[10px] text-slate-400">{formatGhanaDate(selectedTerm.startsOn)} – {formatGhanaDate(selectedTerm.endsOn)}</p><p className="mt-0.5 text-[10px] text-slate-400">{coverage.markedSessions} day{coverage.markedSessions === 1 ? "" : "s"} marked · generated {formatGhanaDate(new Date().toISOString())}</p></div>
            </div>
          </header>
          <div className="overflow-x-auto px-4 py-4 sm:px-6 print:px-0">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="pb-2 font-semibold">Student</th><th className="pb-2 font-semibold">Present</th><th className="pb-2 font-semibold">Absent</th><th className="pb-2 font-semibold">Late</th><th className="pb-2 font-semibold">Excused</th><th className="pb-2 font-semibold">Days marked</th><th className="pb-2 font-semibold">Presence rate</th><th className="pb-2 font-semibold">Last absent</th></tr></thead>
              <tbody>
                {students.map((student) => <tr key={student.id} className="border-b border-slate-50 last:border-0">
                  <td className="py-2.5 pr-3"><p className="font-semibold text-slate-800">{student.fullName}</p><p className="mt-0.5 text-[10px] text-slate-400">{student.admissionNumber}</p></td>
                  <td className="py-2.5 pr-3 text-slate-700">{student.presentDays}</td>
                  <td className={`py-2.5 pr-3 font-semibold ${student.absentDays ? "text-amber-800" : "text-slate-500"}`}>{student.absentDays}</td>
                  <td className="py-2.5 pr-3 text-slate-700">{student.lateDays}</td>
                  <td className="py-2.5 pr-3 text-slate-700">{student.excusedDays}</td>
                  <td className="py-2.5 pr-3 text-slate-700">{student.markedDays || <span className="text-[10px] font-semibold text-amber-700">No marks</span>}</td>
                  <td className="py-2.5 pr-3 font-bold text-navy-900">{student.markedDays ? formatAttendanceRate(student.presenceRateBasisPoints) : "—"}</td>
                  <td className="py-2.5 text-slate-600">{student.lastAbsentOn ? formatGhanaDate(student.lastAbsentOn) : "—"}</td>
                </tr>)}
              </tbody>
              <tfoot><tr className="border-t border-slate-200 text-[11px] font-bold text-navy-900"><td className="py-3 pr-3">Class totals</td><td className="py-3 pr-3">{totals.presentDays}</td><td className="py-3 pr-3">{totals.absentDays}</td><td className="py-3 pr-3">{totals.lateDays}</td><td className="py-3 pr-3">{totals.excusedDays}</td><td className="py-3 pr-3">{totals.markedDays}</td><td className="py-3 pr-3">{formatAttendanceRate(totals.presenceRateBasisPoints)}</td><td className="py-3 text-slate-400">{followUp.length ? `${followUp.length} to follow up` : "—"}</td></tr></tfoot>
            </table>
          </div>
          <footer className="grid gap-3 border-t border-slate-100 bg-slate-50 px-4 py-4 text-[10px] leading-5 text-slate-600 sm:grid-cols-3 sm:px-6 print:bg-transparent">
            <div><p className="font-semibold text-slate-700">How rates are calculated</p><p className="mt-1">Presence rate = (present + late) ÷ days marked, rounded half-up to 0.01%. A late arrival still counts as attended. Excused days count as marked but are not unexcused absences.</p></div>
            <div><p className="font-semibold text-slate-700">Coverage</p><p className="mt-1">{coverage.markedSessions} of the {selectedTerm.name} school days were registered for this class; {coverage.markedStudents} student{coverage.markedStudents === 1 ? "" : "s"} appear in at least one saved mark.</p></div>
            <div><p className="font-semibold text-slate-700">Distribution</p><p className="mt-1">Staff copy. SchoolDesk sends no SMS or WhatsApp alerts, so contact families through the school’s own process and keep this report inside the school.</p></div>
          </footer>
        </article>
      </div>}
    </div>
  );
}

function Summary({ icon: Icon, label, value, hint }: { icon: typeof CalendarDays; label: string; value: string; hint: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-navy-900">{value}</p><p className="mt-1 text-[10px] leading-4 text-slate-400">{hint}</p></div><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon size={17} /></span></div></article>;
}
