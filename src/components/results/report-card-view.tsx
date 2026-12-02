"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Lock, Printer, School, ShieldCheck } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate } from "@/lib/format";
import { formatGradePercent } from "@/lib/grading";
import type { FinalizedResultsHistoryData, ReportCardWorkspaceData } from "@/server/services/results";

type Props = {
  data: ReportCardWorkspaceData;
  selectedStudentId: string;
  selectedTermId: string;
  history: FinalizedResultsHistoryData;
};

export function ReportCardView({ data, selectedStudentId, selectedTermId, history }: Props) {
  const router = useRouter();
  const [studentId, setStudentId] = useState(selectedStudentId);
  const [termId, setTermId] = useState(selectedTermId);
  const { selectedStudent, selectedTerm, entries, attendance, overallPercentage } = data;
  const publishedCount = entries.filter((entry) => entry.publishedAt).length;
  const signedOffCount = entries.filter((entry) => entry.signedOffAt).length;
  const awaitingSignOff = history.finalizations.filter((snapshot) => !snapshot.signedOffAt).length;
  const awaitingPublish = history.finalizations.filter((snapshot) => snapshot.signedOffAt && !snapshot.publishedAt).length;

  function submitSelection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    if (studentId) params.set("studentId", studentId);
    if (termId) params.set("termId", termId);
    router.push(`/dashboard/report-cards${params.toString() ? `?${params.toString()}` : ""}`);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">Academic workspace</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Report cards</h1><p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">Print or export the finalized term snapshot for one student: every subject grade, the recorded teacher, moderation, and headteacher remarks, and the term attendance roll-up.</p></div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"><ShieldCheck size={15} className="text-blue-600" /> Staff-only view</span>
          {entries.length > 0 && selectedStudent && selectedTerm && <><a href={`/api/school/report-cards/export?studentId=${encodeURIComponent(selectedStudent.id)}&termId=${encodeURIComponent(selectedTerm.id)}`} className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}>Download CSV</a><button type="button" onClick={() => window.print()} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}><Printer size={14} /> Print report card</button></>}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 print:hidden">
        <Summary label="Subjects on this card" value={entries.length.toLocaleString("en-GH")} />
        <Summary label="Signed off · published" value={`${signedOffCount} · ${publishedCount}`} />
        <Summary label="Term attendance recorded" value={`${attendance.totalDays} day${attendance.totalDays === 1 ? "" : "s"}`} />
      </div>

      <div className="grid gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-xs shadow-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end print:hidden">
        <div>
          <label htmlFor="report-card-student" className="field-label">Student</label>
          <form onSubmit={submitSelection} className="contents">
            <select id="report-card-student" className="field-control" value={studentId} onChange={(event) => setStudentId(event.target.value)}>
              <option value="">Choose a student…</option>
              {data.students.map((student) => <option key={student.id} value={student.id}>{student.fullName} · {student.admissionNumber}{student.className ? ` · ${student.className}${student.classStream ? ` ${student.classStream}` : ""}` : ""}{student.hasResults ? "" : " · no finalized results"}</option>)}
            </select>
            <div className="mt-3">
              <label htmlFor="report-card-term" className="field-label">Term</label>
              <select id="report-card-term" className="field-control" value={termId} onChange={(event) => setTermId(event.target.value)}>
                <option value="">Choose a term…</option>
                {data.terms.map((term) => <option key={term.id} value={term.id}>{term.name} · {term.academicYearName}{term.publishedCount ? ` · ${term.publishedCount} published` : ` · ${term.snapshotCount} finalized`}</option>)}
              </select>
            </div>
            <div className="mt-3 flex flex-wrap gap-2"><button type="submit" className={buttonClassName("primary", "min-h-9 px-4 text-xs")}>Load report card</button>{(studentId || termId) && <button type="button" onClick={() => { setStudentId(""); setTermId(""); router.push("/dashboard/report-cards"); }} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>Reset</button>}</div>
          </form>
        </div>
        <p className="text-[10px] leading-5 text-slate-500 sm:col-span-2">Only snapshots you are allowed to see appear here: School Admins and Headteachers see every class and subject, while a teacher sees the class and subject pairs assigned to them. Publishing a snapshot does not change this card — it marks the snapshot ready for parent viewing once the parent portal is enabled.</p>
      </div>

      {data.message && <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900 print:hidden"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><p>{data.message}</p></div>}

      {history.finalizations.length > 0 && <details className="rounded-2xl border border-slate-200/80 bg-white p-4 text-xs shadow-sm print:hidden" open={!entries.length}>
        <summary className="cursor-pointer list-none text-sm font-bold text-navy-900">{history.finalizations.length.toLocaleString("en-GH")} finalized snapshot{history.finalizations.length === 1 ? "" : "s"} {history.isSchoolLeader ? "in this school" : "in your assigned classes"}
          <span className="mt-1 block text-[10px] font-normal leading-5 text-slate-500">{awaitingSignOff > 0 || awaitingPublish > 0 ? `${awaitingSignOff} waiting for a teacher remark or sign-off · ${awaitingPublish} signed off but not published.` : "Every snapshot visible here is signed off and published."} Reopening a snapshot on the Results page withdraws its sign-off and publication.</span>
        </summary>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-[11px]">
            <thead><tr className="border-b border-slate-100 text-[9px] uppercase tracking-wider text-slate-400"><th className="pb-2 font-semibold">Class · subject</th><th className="pb-2 font-semibold">Term</th><th className="pb-2 font-semibold">Students</th><th className="pb-2 font-semibold">Complete</th><th className="pb-2 font-semibold">State</th></tr></thead>
            <tbody>
              {history.finalizations.map((snapshot) => <tr key={snapshot.id} className="border-b border-slate-50 last:border-0">
                <td className="py-2 pr-3"><p className="font-semibold text-slate-800">{snapshot.subjectName}</p><p className="mt-0.5 text-[10px] text-slate-400">{snapshot.className}{snapshot.classStream ? ` ${snapshot.classStream}` : ""}</p></td>
                <td className="py-2 pr-3 text-slate-600">{snapshot.termName}<p className="mt-0.5 text-[10px] text-slate-400">{snapshot.academicYearName}</p></td>
                <td className="py-2 pr-3 text-slate-600">{snapshot.studentCount.toLocaleString("en-GH")}</td>
                <td className="py-2 pr-3 text-slate-600">{snapshot.completeCount} of {snapshot.studentCount}{snapshot.incompleteCount ? ` · ${snapshot.incompleteCount} incomplete` : ""}</td>
                <td className="py-2"><span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-semibold ${snapshot.publishedAt ? "bg-blue-50 text-blue-700" : snapshot.signedOffAt ? "bg-teal-50 text-teal-700" : "bg-amber-50 text-amber-800"}`}>{snapshot.publishedAt ? "Published" : snapshot.signedOffAt ? "Signed off" : "Needs sign-off"}</span></td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </details>}

      {selectedStudent && selectedTerm && entries.length > 0 && <article className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm print:border-0 print:shadow-none">
        <header className="border-b border-slate-100 px-4 py-4 sm:px-6 print:px-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><School size={18} /></span><div><p className="text-sm font-bold text-navy-900">{data.schoolName}</p><p className="mt-0.5 text-[10px] uppercase tracking-wide text-slate-500">Term report card</p></div></div>
            <div className="text-left sm:text-right print:text-right"><p className="text-[10px] font-semibold text-slate-500">{selectedTerm.name} · {selectedTerm.academicYearName}</p><p className="mt-0.5 text-[10px] text-slate-400">{formatGhanaDate(selectedTerm.startsOn)} – {formatGhanaDate(selectedTerm.endsOn)}</p><p className="mt-0.5 text-[10px] text-slate-400">Generated {formatGhanaDate(new Date().toISOString())}</p></div>
          </div>
          <dl className="mt-4 grid gap-3 rounded-xl bg-slate-50 px-3 py-3 text-[11px] sm:grid-cols-4 print:bg-transparent">
            <div><dt className="text-[9px] uppercase tracking-wide text-slate-400">Student</dt><dd className="mt-0.5 font-semibold text-navy-900">{selectedStudent.fullName}</dd></div>
            <div><dt className="text-[9px] uppercase tracking-wide text-slate-400">Admission number</dt><dd className="mt-0.5 font-semibold text-navy-900">{selectedStudent.admissionNumber}</dd></div>
            <div><dt className="text-[9px] uppercase tracking-wide text-slate-400">Class</dt><dd className="mt-0.5 font-semibold text-navy-900">{selectedStudent.className || "No current placement"}{selectedStudent.classStream ? ` · ${selectedStudent.classStream}` : ""}</dd></div>
            <div><dt className="text-[9px] uppercase tracking-wide text-slate-400">Overall average</dt><dd className="mt-0.5 font-semibold text-navy-900">{overallPercentage ? `${overallPercentage}%` : "Incomplete"}</dd></div>
          </dl>
        </header>
        <div className="overflow-x-auto px-4 py-4 sm:px-6 print:px-0">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="pb-2 font-semibold">Subject</th><th className="pb-2 font-semibold">Marks</th><th className="pb-2 font-semibold">Average</th><th className="pb-2 font-semibold">Grade</th><th className="pb-2 font-semibold">Teacher remark</th><th className="pb-2 font-semibold">Moderation</th><th className="pb-2 font-semibold">Headteacher</th><th className="pb-2 font-semibold">State</th></tr></thead>
            <tbody>
              {entries.map((entry) => <tr key={`${entry.subjectName}-${entry.className}`} className="border-b border-slate-50 align-top last:border-0">
                <td className="py-3 pr-3"><p className="font-semibold text-slate-800">{entry.subjectName}</p><p className="mt-0.5 text-[10px] text-slate-400">{entry.className}{entry.classStream ? ` · ${entry.classStream}` : ""}</p></td>
                <td className="py-3 pr-3 text-[10px] text-slate-500">{entry.completedCount} of {entry.assessmentCount}{entry.missingCount ? ` · ${entry.missingCount} missing` : ""}</td>
                <td className="py-3 pr-3 font-bold text-navy-900">{entry.averageBasisPoints === null ? <span className="text-[10px] font-semibold text-amber-700">Incomplete</span> : `${formatGradePercent(entry.averageBasisPoints)}%`}</td>
                <td className="py-3 pr-3 font-semibold text-slate-700">{entry.gradeLabel ?? "—"}</td>
                <td className="py-3 pr-3 text-[10px] leading-5 text-slate-600">{entry.teacherComment ?? <span className="text-slate-400">Not added</span>}</td>
                <td className="py-3 pr-3 text-[10px] leading-5 text-slate-600">{entry.moderationComment ?? <span className="text-slate-400">—</span>}</td>
                <td className="py-3 pr-3 text-[10px] leading-5 text-slate-600">{entry.headteacherComment ?? <span className="text-slate-400">—</span>}</td>
                <td className="py-3 text-[10px]">
                  {entry.publishedAt ? <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-1 font-semibold text-blue-700"><CheckCircle2 size={11} /> Published</span>
                    : entry.signedOffAt ? <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-1 font-semibold text-teal-700"><CheckCircle2 size={11} /> Signed off</span>
                      : <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1 font-semibold text-slate-600"><Lock size={11} /> Finalized</span>}
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <footer className="grid gap-3 border-t border-slate-100 bg-slate-50 px-4 py-4 text-[10px] leading-5 text-slate-600 sm:grid-cols-3 sm:px-6 print:bg-transparent">
          <div><p className="font-semibold text-slate-700">Attendance this term</p><p className="mt-1">Present {attendance.present} · Absent {attendance.absent} · Late {attendance.late} · Excused {attendance.excused}</p><p className="mt-0.5 text-slate-400">Counted from daily attendance marks between the term start and end dates.</p></div>
          <div><p className="font-semibold text-slate-700">Grading basis</p><p className="mt-1">Each subject average uses the assessment weights your school set, then the active year’s grade scale. Incomplete results never show a guessed average.</p></div>
          <div><p className="font-semibold text-slate-700">Distribution</p><p className="mt-1">This card is a staff copy. Parents receive published snapshots through the parent portal, which is not enabled in this build.</p></div>
        </footer>
      </article>}
    </div>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"><p className="text-[10px] font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-navy-900">{value}</p></article>;
}
