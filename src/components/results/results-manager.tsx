"use client";

import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  BookOpenCheck,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  LoaderCircle,
  Lock,
  Plus,
  Scale,
  ScrollText,
  ShieldCheck,
  Unlock,
  Upload,
  Trash2,
  UsersRound,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatAssessmentWeight, formatGradePercent, calculateAssessmentGrade } from "@/lib/grading";
import { formatGhanaDate } from "@/lib/format";
import type { ResultsWorkspaceData } from "@/server/services/results";

type ResultPayload = { error?: string; message?: string; assessmentId?: string; savedCount?: number };
type Mutation = Record<string, unknown>;
type EditableGradeBand = { label: string; minimumPercent: string };

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return <div><label htmlFor={htmlFor} className="field-label">{label}</label>{children}{hint && <p className="mt-1 text-[10px] leading-4 text-slate-500">{hint}</p>}</div>;
}

function decimalForInput(value: string) {
  if (!value) return "";
  const normalized = value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return normalized || "0";
}

export function ResultsManager({ data }: { data: ResultsWorkspaceData }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [title, setTitle] = useState("");
  const [assessmentDate, setAssessmentDate] = useState(data.defaultAssessmentDate);
  const [maxScore, setMaxScore] = useState("100");
  const [weight, setWeight] = useState("1");
  const [weightDraft, setWeightDraft] = useState<string | null>(null);
  const [commentStudentId, setCommentStudentId] = useState("");
  const [teacherComment, setTeacherComment] = useState("");
  const [moderationComment, setModerationComment] = useState("");
  const [headteacherComment, setHeadteacherComment] = useState("");
  const [signOffNote, setSignOffNote] = useState("");
  const [scores, setScores] = useState<Record<string, string>>(() => Object.fromEntries(data.students.map((student) => [student.id, decimalForInput(student.score)])));
  const [gradeBands, setGradeBands] = useState<EditableGradeBand[]>(() => data.gradeBands.map((band) => ({
    label: band.label,
    minimumPercent: formatGradePercent(band.minimumBasisPoints),
  })));

  const courseValue = data.selectedClassId && data.selectedSubjectId ? `${data.selectedClassId}:${data.selectedSubjectId}` : "";
  const markedStudents = data.students.filter((student) => (scores[student.id] ?? "").trim() !== "");
  const isFinalized = data.isFinalized;
  const canCreate = Boolean(data.activeTerm && courseValue && !data.workspaceMessage && !isFinalized);
  const canSaveScores = Boolean(data.activeTerm && data.selectedAssessment && !data.tooManyStudents && data.students.length && !busy && !isFinalized);
  const canFinalize = Boolean(data.activeTerm && data.selectedClassId && data.selectedSubjectId && !isFinalized && !data.termResultsMessage && data.termResults.length && !busy);
  const canReopen = Boolean(data.isSchoolLeader && data.finalization?.status === "FINALIZED" && !busy);
  const canEditGradeScale = Boolean(data.activeYear && data.isSchoolLeader && !data.gradeScaleLocked && !busy);
  const canSaveGradeScale = Boolean(canEditGradeScale && gradeBands.length > 0);
  const canComment = Boolean(isFinalized && (data.isSchoolLeader || data.isTeacher));
  const missingTeacherComments = isFinalized ? data.termResults.filter((result) => !result.teacherComment).length : 0;
  const canSignOff = Boolean(canComment && data.isSchoolLeader && !data.finalization?.signedOffAt && !busy && missingTeacherComments === 0);
  const canPublish = Boolean(data.isSchoolLeader && isFinalized && data.finalization?.signedOffAt && !data.finalization?.publishedAt && !busy);
  const canUnpublish = Boolean(data.isSchoolLeader && data.finalization?.publishedAt && !busy);
  const selectedMaxScore = data.selectedAssessment?.maxScore ?? "0";

  async function post(payload: Mutation): Promise<ResultPayload | null> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/results", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({})) as ResultPayload;
      if (!response.ok) {
        setError(result.error || "The assessment request could not be completed.");
        return null;
      }
      setNotice(result.message || "Assessment marks saved.");
      return result;
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function createAssessment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data.selectedClassId || !data.selectedSubjectId) return;
    const result = await post({
      action: "create-assessment",
      classId: data.selectedClassId,
      subjectId: data.selectedSubjectId,
      title,
      assessmentDate,
      maxScore,
      weight: weight.trim() || "1",
    });
    if (result?.assessmentId) {
      router.push(`/dashboard/results?course=${encodeURIComponent(courseValue)}&assessmentId=${encodeURIComponent(result.assessmentId)}`);
    }
  }

  async function saveScores(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data.selectedAssessment || !markedStudents.length) return;
    const result = await post({
      action: "save-scores",
      assessmentId: data.selectedAssessment.id,
      scores: markedStudents.map((student) => ({ studentId: student.id, score: scores[student.id]!.trim() })),
    });
    if (result) {
      setScores((current) => Object.fromEntries(data.students.map((student) => [
        student.id,
        current[student.id]?.trim() ? current[student.id]! : decimalForInput(student.score),
      ])));
      router.refresh();
    }
  }

  async function saveGradeScale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data.activeYear || !canSaveGradeScale) return;
    const result = await post({
      action: "save-grade-scale",
      bands: gradeBands.map((band) => ({ label: band.label, minimumPercent: band.minimumPercent })),
    });
    if (result) router.refresh();
  }

  async function finalizeResults() {
    if (!data.selectedClassId || !data.selectedSubjectId || !canFinalize) return;
    if (!window.confirm("Finalize these term results? The snapshot will be frozen and marks will be locked until a School Admin or Headteacher reopens them.")) return;
    const result = await post({ action: "finalize-results", classId: data.selectedClassId, subjectId: data.selectedSubjectId });
    if (result) router.refresh();
  }

  async function reopenResults() {
    if (!data.selectedClassId || !data.selectedSubjectId || !canReopen) return;
    if (!window.confirm("Reopen these finalized results? Marks can then be corrected while the term and academic year remain active. This action is audited.")) return;
    const result = await post({ action: "reopen-results", classId: data.selectedClassId, subjectId: data.selectedSubjectId });
    if (result) router.refresh();
  }

  async function saveResultComments(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data.finalization || !commentStudentId) return;
    const payload: Mutation = { action: "save-result-comments", finalizationId: data.finalization.id, studentId: commentStudentId };
    if (teacherComment.trim()) payload.teacherComment = teacherComment.trim();
    if (data.isSchoolLeader && moderationComment.trim()) payload.moderationComment = moderationComment.trim();
    if (data.isSchoolLeader && headteacherComment.trim()) payload.headteacherComment = headteacherComment.trim();
    if (!payload.teacherComment && !payload.moderationComment && !payload.headteacherComment) {
      setError("Type a comment before saving.");
      return;
    }
    const result = await post(payload);
    if (result) router.refresh();
  }

  async function signOffResults() {
    if (!data.finalization || !canSignOff) return;
    if (!window.confirm("Sign off these finalized results? Every student needs a teacher comment, and signed-off results can then be published to parents.")) return;
    const result = await post({ action: "sign-off-results", finalizationId: data.finalization.id, note: signOffNote.trim() });
    if (result) {
      setSignOffNote("");
      router.refresh();
    }
  }

  async function changePublication(publish: boolean) {
    if (!data.finalization) return;
    const action = publish ? "publish-results" : "unpublish-results";
    if (publish && !window.confirm("Publish these signed-off results? Parents with an approved school link will be able to view them.")) return;
    if (!publish && !window.confirm("Unpublish these results? Parents will no longer be able to view them until they are published again.")) return;
    const result = await post({ action, finalizationId: data.finalization.id });
    if (result) router.refresh();
  }

  async function saveAssessmentWeight(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data.selectedAssessment || weightDraft === null) return;
    const result = await post({ action: "update-assessment-weight", assessmentId: data.selectedAssessment.id, weight: weightDraft.trim() || "1" });
    if (result) {
      setWeightDraft(null);
      router.refresh();
    }
  }

  function selectCommentStudent(studentId: string) {
    setCommentStudentId(studentId);
    const entry = data.termResults.find((result) => result.studentId === studentId);
    setTeacherComment(entry?.teacherComment ?? "");
    setModerationComment(entry?.moderationComment ?? "");
    setHeadteacherComment(entry?.headteacherComment ?? "");
  }

  function addGradeBand() {
    setGradeBands((current) => [...current, { label: "", minimumPercent: current.length ? "" : "0" }]);
  }

  function updateGradeBand(index: number, key: keyof EditableGradeBand, value: string) {
    setGradeBands((current) => current.map((band, bandIndex) => bandIndex === index ? { ...band, [key]: value } : band));
  }

  function removeGradeBand(index: number) {
    setGradeBands((current) => current.filter((_, bandIndex) => bandIndex !== index));
  }

  function updateScore(studentId: string, value: string) {
    setScores((current) => ({ ...current, [studentId]: value }));
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">Academic workspace</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Assessment marks</h1><p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">Create class and subject assessments, record exact marks, preview weighted term results, finalize a frozen snapshot, and add comments, sign-off, and publication for the active term.</p></div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Link href="/dashboard/results/import" className={buttonClassName("secondary", "min-h-10 text-xs")}><FileSpreadsheet size={15} /> Import a mark book</Link>
          <div className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"><ShieldCheck size={15} className="text-blue-600" /> Leadership and assigned teachers</div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Metric icon={BookOpenCheck} label="Available class subjects" value={data.courses.length.toLocaleString("en-GH")} tone="bg-blue-50 text-blue-700" />
        <Metric icon={FileText} label="Assessments this term" value={data.tooManyAssessments ? "100+" : data.assessments.length.toLocaleString("en-GH")} tone="bg-violet-50 text-violet-700" />
        <Metric icon={UsersRound} label="Students on roster" value={data.students.length.toLocaleString("en-GH")} tone="bg-teal-50 text-teal-700" />
      </div>

      {(error || notice) && <div aria-live="polite" className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-teal-200 bg-teal-50 text-teal-900"}`}>{error ? <AlertTriangle size={17} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={17} className="mt-0.5 shrink-0" />}<p>{error || notice}</p></div>}

      <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-900"><ShieldCheck size={16} className="mt-0.5 shrink-0" /><p><strong>Mark controls.</strong> Teachers can only enter scores for assigned class and subject pairs in the active academic year. Scores must be from zero to the assessment maximum, with up to two decimal places. Blank students are left unchanged. Saved marks can be corrected while the term is active; they cannot be deleted. Finalized results are frozen until a School Admin or Headteacher reopens them; reopening does not reactivate a completed term or year, and it also withdraws any sign-off and publication. Weights may be changed while results are not finalized. Comments, sign-off, and publication stay inside the school workspace — no parent portal or message delivery is connected.</p></div>

      {data.activeYear && <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-sm font-bold text-navy-900">Assessment grade scale · {data.activeYear.name}</h2><p className="mt-1 max-w-3xl text-[11px] leading-5 text-slate-500">Set your school’s own grade labels and minimum percentages. Each mark becomes `(score ÷ maximum) × 100`, rounded half-up to 0.01%; the highest threshold not greater than that percentage determines its grade.</p></div>
          <span className="rounded-xl bg-violet-50 p-2 text-violet-700"><ClipboardCheck size={17} /></span>
        </div>
        <p className="mt-3 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2.5 text-[10px] leading-5 text-blue-900">This scale grades individual assessment percentages and complete term-average previews; it does not create a report card. Thresholds are inclusive, and a 0% band is required. The first scale can be configured after marks exist and will apply to them; once a scale and saved marks both exist, the scale is locked for the academic year.</p>

        {data.gradeScaleLocked && <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[10px] leading-5 text-amber-900"><ShieldCheck size={14} className="mt-0.5 shrink-0" /><p>This grade scale is read-only because assessment marks have been saved for this academic year.</p></div>}
        {!data.isSchoolLeader && !data.gradeBands.length && <p className="mt-3 rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-600">School leadership has not configured a grade scale for this academic year. Marks remain raw until a scale is set.</p>}

        {data.isSchoolLeader && !data.gradeScaleLocked ? <form onSubmit={saveGradeScale} className="mt-4">
          <div className="space-y-3">
            {gradeBands.map((band, index) => <div key={index} className="grid gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
              <Field label={`Grade label ${index + 1}`} htmlFor={`grade-band-label-${index}`} hint="For example, use the label defined by your school."><input id={`grade-band-label-${index}`} type="text" maxLength={20} required className="field-control min-h-9 py-2 text-xs" value={band.label} disabled={!canEditGradeScale} onChange={(event) => updateGradeBand(index, "label", event.target.value)} placeholder="e.g. A1" /></Field>
              <Field label="Minimum percentage" htmlFor={`grade-band-minimum-${index}`} hint="Inclusive threshold, from 0 to 100."><input id={`grade-band-minimum-${index}`} type="number" inputMode="decimal" min="0" max="100" step="0.01" required className="field-control min-h-9 py-2 text-xs" value={band.minimumPercent} disabled={!canEditGradeScale} onChange={(event) => updateGradeBand(index, "minimumPercent", event.target.value)} placeholder="e.g. 80" /></Field>
              <button type="button" onClick={() => removeGradeBand(index)} disabled={!canEditGradeScale} aria-label={`Remove grade band ${index + 1}`} className={buttonClassName("secondary", "min-h-9 px-3 text-xs text-rose-700")}><Trash2 size={14} /> Remove</button>
            </div>)}
          </div>
          <div className="mt-3 flex flex-wrap justify-between gap-3">
            <button type="button" onClick={addGradeBand} disabled={!canEditGradeScale || gradeBands.length >= 20} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}><Plus size={14} /> Add grade band</button>
            <button type="submit" disabled={!canSaveGradeScale} className={buttonClassName("primary", "min-h-9 px-4 text-xs")}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : <ClipboardCheck size={14} />} Save grade scale</button>
          </div>
          {!gradeBands.length && <p className="mt-2 text-[10px] leading-5 text-slate-500">Add at least one band and include a 0% minimum threshold before saving.</p>}
        </form> : data.gradeBands.length > 0 && <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{data.gradeBands.map((band) => <div key={`${band.label}-${band.minimumBasisPoints}`} className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5"><span className="text-xs font-bold text-navy-900">{band.label}</span><span className="text-[10px] font-medium text-slate-500">≥ {formatGradePercent(band.minimumBasisPoints)}%</span></div>)}</div>}
      </section>}

      {data.workspaceMessage && <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><div><p className="font-semibold">Assessment entry is unavailable for this selection.</p><p className="mt-1">{data.workspaceMessage}</p>{(!data.activeTerm || !data.courses.length) && <Link href="/dashboard/setup" className="mt-2 inline-flex font-bold text-blue-700">Open school setup →</Link>}</div></div>}

      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">Choose a class and subject</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">{data.activeTerm ? `Active term: ${data.activeTerm.name} · ${data.activeTerm.academicYearName} (${formatGhanaDate(data.activeTerm.startsOn)}–${formatGhanaDate(data.activeTerm.endsOn)})` : "An active academic term is required."}</p></div><span className="rounded-xl bg-blue-50 p-2 text-blue-700"><GraduationCap size={17} /></span></div>
        <form action="/dashboard/results" method="get" className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Field label="Assigned class and subject" htmlFor="results-course"><select id="results-course" name="course" required defaultValue={courseValue} disabled={!data.courses.length} className="field-control">
            {data.courses.length ? data.courses.map((course) => <option key={`${course.classId}:${course.subjectId}`} value={`${course.classId}:${course.subjectId}`}>{course.className}{course.classStream ? ` · ${course.classStream}` : ""} — {course.subjectName}</option>) : <option value="">No class-subject assignments</option>}
          </select></Field>
          <button type="submit" disabled={!data.courses.length} className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}><BookOpenCheck size={14} /> View course</button>
        </form>
      </section>

      {data.courses.length > 0 && <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">Assessments</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">{data.tooManyAssessments ? "More than 100 assessments exist for this class, subject, and active term. Only the 100 most recent are listed, and the term preview is disabled above this calculation limit." : data.assessments.length ? `${data.assessments.length} assessment${data.assessments.length === 1 ? "" : "s"} for this class, subject, and active term.` : "No assessment has been created for this course in the active term."}</p></div><CalendarDays size={18} className="text-blue-600" /></div>
        <form action="/dashboard/results" method="get" className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <input type="hidden" name="course" value={courseValue} />
          <Field label="Select an assessment" htmlFor="results-assessment"><select id="results-assessment" name="assessmentId" defaultValue={data.selectedAssessment?.id ?? ""} className="field-control">
            <option value="">Create a new assessment…</option>
            {data.assessments.map((assessment) => <option key={assessment.id} value={assessment.id}>{assessment.title} · {formatGhanaDate(assessment.assessmentDate)} · max {assessment.maxScore} · weight {formatAssessmentWeight(assessment.weightBasisPoints)} · {assessment.scoreCount} marks</option>)}
          </select></Field>
          <button type="submit" className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}><FileText size={14} /> Open assessment</button>
        </form>
      </section>}

      {data.courses.length > 0 && <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">{isFinalized ? "Finalized term results" : "Term result preview"}</h2><p className="mt-1 max-w-3xl text-[11px] leading-5 text-slate-500">Each assessment contributes by its term weight (1 by default), so a quiz weighted 0.5 counts half as much as an examination weighted 2. Assessment percentages are computed against their own maximum first. Only assessments where a student was enrolled on the assessment date are included; any missing eligible score makes that student’s result incomplete.</p></div><span className={`rounded-xl p-2 ${isFinalized ? "bg-amber-50 text-amber-700" : "bg-teal-50 text-teal-700"}`}>{isFinalized ? <Lock size={17} /> : <GraduationCap size={17} />}</span></div>
        {isFinalized && data.finalization ? <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[10px] leading-5 text-amber-900"><p><strong>Finalized snapshot.</strong> {data.finalization.studentCount} students · {data.finalization.completeCount} complete · {data.finalization.incompleteCount} incomplete · finalized {formatGhanaDate(data.finalization.finalizedAt)}. Marks and assessments are locked for this class and subject.</p><span className="flex flex-wrap items-center gap-2">{data.finalization.publishedAt && <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 font-semibold text-blue-700">Published {formatGhanaDate(data.finalization.publishedAt)}</span>}{data.finalization.signedOffAt && !data.finalization.publishedAt && <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 font-semibold text-teal-700">Signed off {formatGhanaDate(data.finalization.signedOffAt)}</span>}<Link href="/dashboard/report-cards" className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"><ScrollText size={13} /> Report cards</Link>{canReopen && <button type="button" onClick={reopenResults} disabled={busy} className={buttonClassName("secondary", "min-h-9 px-3 text-[10px] text-amber-900")}><Unlock size={13} /> Reopen results</button>}</span></div>
          : data.finalization?.status === "REOPENED" ? <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-[10px] leading-5 text-blue-900"><strong>Reopened.</strong> These results were reopened by school leadership. The live preview below recalculates from current marks; finalize again to freeze a new snapshot.</div>
            : <p className="mt-3 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2.5 text-[10px] leading-5 text-blue-900">Draft calculation—results are recalculated from saved marks until finalized. Complete results use the active academic year’s grade bands when configured. Partial marks are reported as incomplete, with no average or grade.</p>}
        {data.termResultsMessage ? <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-center"><p className="text-xs font-semibold text-slate-700">Term results unavailable</p><p className="mt-1 text-[11px] leading-5 text-slate-500">{data.termResultsMessage}</p></div>
          : <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[640px] text-left text-xs"><thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="pb-3 font-semibold">Student</th><th className="pb-3 font-semibold">Assessment marks</th><th className="pb-3 font-semibold">Term average</th><th className="pb-3 font-semibold">Grade</th>{isFinalized && <th className="pb-3 font-semibold">Teacher remark</th>}</tr></thead><tbody>{data.termResults.map((student) => <tr key={student.studentId} className="border-b border-slate-50 last:border-0"><td className="py-3 pr-4"><p className="font-semibold text-slate-800">{student.fullName}</p><p className="mt-0.5 text-[10px] text-slate-400">{student.admissionNumber}</p></td><td className="py-3 pr-4"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${student.status === "COMPLETE" ? "bg-teal-50 text-teal-700" : "bg-amber-50 text-amber-800"}`}>{student.completedCount} of {student.assessmentCount} recorded</span></td><td className="py-3 pr-4 font-bold text-navy-900">{student.averagePercentage ? `${student.averagePercentage}%` : <span className="font-semibold text-amber-700">Incomplete</span>}</td><td className="py-3 font-semibold text-slate-700">{student.gradeLabel ?? (student.status === "COMPLETE" ? <span className="font-normal text-slate-400">Scale not configured</span> : "—")}</td>{isFinalized && <td className="py-3 pr-4 text-[10px] leading-5 text-slate-500">{student.teacherComment || <span className="text-slate-400">Not added</span>}</td>}</tr>)}</tbody></table></div>}
        {!isFinalized && <div className="mt-4 flex flex-col justify-between gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center"><p className="max-w-2xl text-[10px] leading-5 text-slate-500">Finalizing saves a frozen snapshot for this class and subject in the active term, including incomplete students. School Admins, Headteachers, and the assigned teacher may finalize. Only a School Admin or Headteacher may reopen.</p><button type="button" onClick={finalizeResults} disabled={!canFinalize} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Lock size={15} />} Finalize term results</button></div>}
      </section>}

      {isFinalized && data.finalization && <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-4 sm:px-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">Comments, sign-off, and publication</h2><p className="mt-1 max-w-3xl text-[11px] leading-5 text-slate-500">Add a remark for each student, let a Headteacher sign off the frozen snapshot, then publish it for parent viewing. Published results stay visible until unpublished or reopened.</p></div><span className="flex flex-wrap items-center gap-2 text-[10px] font-semibold"><span className={`rounded-full px-2.5 py-1 ${data.finalization.signedOffAt ? "bg-teal-50 text-teal-700" : "bg-slate-100 text-slate-600"}`}>{data.finalization.signedOffAt ? `Signed off ${formatGhanaDate(data.finalization.signedOffAt)}` : "Awaiting sign-off"}</span><span className={`rounded-full px-2.5 py-1 ${data.finalization.publishedAt ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-600"}`}>{data.finalization.publishedAt ? `Published ${formatGhanaDate(data.finalization.publishedAt)}` : "Not published"}</span></span></div></div>
        <div className="p-4 sm:p-6">
          {data.finalization.signOffNote && <p className="mb-4 rounded-xl border border-teal-100 bg-teal-50 px-3 py-2.5 text-[10px] leading-5 text-teal-900"><strong>Sign-off note.</strong> {data.finalization.signOffNote}</p>}
          {canComment && <form onSubmit={saveResultComments} className="grid gap-3 sm:grid-cols-2">
            <Field label="Student" htmlFor="result-comment-student" hint="Only students in this finalized snapshot appear here."><select id="result-comment-student" className="field-control" required value={commentStudentId} disabled={busy} onChange={(event) => selectCommentStudent(event.target.value)}>
              <option value="">Choose a student…</option>
              {data.termResults.map((result) => <option key={result.studentId} value={result.studentId}>{result.fullName} · {result.admissionNumber}{result.teacherComment ? " · remark saved" : ""}</option>)}
            </select></Field>
            <Field label="Teacher remark" htmlFor="result-teacher-comment" hint="Required for every student before sign-off.">{data.isTeacher || data.isSchoolLeader ? <textarea id="result-teacher-comment" rows={2} maxLength={2000} className="field-control text-xs" value={teacherComment} disabled={!commentStudentId || busy} onChange={(event) => setTeacherComment(event.target.value)} placeholder="e.g. Works consistently; should attempt every question in the examination." /> : <p className="text-[10px] text-slate-500">Only the assigned teacher can edit this remark.</p>}</Field>
            {data.isSchoolLeader && <><Field label="Moderation comment" htmlFor="result-moderation-comment" hint="Optional note from moderation review."><textarea id="result-moderation-comment" rows={2} maxLength={2000} className="field-control text-xs" value={moderationComment} disabled={!commentStudentId || busy} onChange={(event) => setModerationComment(event.target.value)} placeholder="Optional" /></Field><Field label="Headteacher comment" htmlFor="result-headteacher-comment" hint="Optional note shown on the report card."><textarea id="result-headteacher-comment" rows={2} maxLength={2000} className="field-control text-xs" value={headteacherComment} disabled={!commentStudentId || busy} onChange={(event) => setHeadteacherComment(event.target.value)} placeholder="Optional" /></Field></>}
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2"><button type="submit" disabled={!commentStudentId || busy} className={buttonClassName("primary", "min-h-9 px-4 text-xs")}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : <ClipboardCheck size={14} />} Save comments</button>{commentStudentId ? <button type="button" onClick={() => selectCommentStudent("")} disabled={busy} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>Clear</button> : <span className="text-[10px] text-slate-500">Select a student to add or correct their remarks. Comments already saved cannot be deleted.</span>}</div>
          </form>}
          {!data.isSchoolLeader && !data.isTeacher && <p className="text-[10px] leading-5 text-slate-500">Only the assigned teacher and school leadership can edit comments on this snapshot.</p>}
          <div className="mt-4 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <Field label="Sign-off note" htmlFor="result-sign-off-note" hint="Optional note recorded with the sign-off, up to 2,000 characters."><input id="result-sign-off-note" type="text" maxLength={2000} className="field-control text-xs" value={signOffNote} disabled={!canSignOff} onChange={(event) => setSignOffNote(event.target.value)} placeholder="e.g. Moderated with the assessment panel on 5 December." /></Field>
            <div className="flex flex-wrap gap-2">
              {data.isSchoolLeader && !data.finalization.signedOffAt && <button type="button" onClick={signOffResults} disabled={!canSignOff} className={buttonClassName("primary", "min-h-9 px-4 text-xs")}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Sign off results</button>}
              {canPublish && <button type="button" onClick={() => changePublication(true)} className={buttonClassName("primary", "min-h-9 px-4 text-xs")}><Upload size={14} /> Publish to parents</button>}
              {canUnpublish && <button type="button" onClick={() => changePublication(false)} className={buttonClassName("secondary", "min-h-9 px-4 text-xs")}><Download size={14} className="rotate-180" /> Unpublish</button>}
            </div>
          </div>
          {data.isSchoolLeader && !data.finalization.signedOffAt && missingTeacherComments > 0 && <p className="mt-2 text-[10px] leading-5 text-amber-800">Sign-off is blocked until a teacher remark exists for every student. {missingTeacherComments} student{missingTeacherComments === 1 ? "" : "s"} still need one.</p>}
        </div>
      </section>}

      {data.courses.length > 0 && !data.selectedAssessment && <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-4 sm:px-6"><h2 className="text-sm font-bold text-navy-900">Create an assessment</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">Use the assessment date, a short title, and the maximum mark set by your school. Maximum marks are limited to 1,000.</p></div>
        <form onSubmit={createAssessment} className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
          <Field label="Assessment title" htmlFor="assessment-title" hint="For example: Mathematics quiz 1 or Term 1 examination."><input id="assessment-title" className="field-control" required minLength={2} maxLength={80} value={title} disabled={!canCreate || busy} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Mathematics quiz 1" /></Field>
          <Field label="Maximum score" htmlFor="assessment-max-score" hint="Enter a value from 0.01 to 1,000, up to two decimal places."><input id="assessment-max-score" type="number" inputMode="decimal" min="0.01" max="1000" step="0.01" className="field-control" required value={maxScore} disabled={!canCreate || busy} onChange={(event) => setMaxScore(event.target.value)} /></Field>
          <Field label="Term weight" htmlFor="assessment-weight" hint="How much this assessment counts toward the term average. 1 counts normally; 2 counts twice; 0.5 counts half. Range 0.01–10.00."><input id="assessment-weight" type="number" inputMode="decimal" min="0.01" max="10" step="0.01" className="field-control" required value={weight} disabled={!canCreate || busy} onChange={(event) => setWeight(event.target.value)} /></Field>
          <Field label="Assessment date" htmlFor="assessment-date" hint="The date must fall within the active term."><input id="assessment-date" type="date" min={data.activeTerm?.startsOn} max={data.activeTerm?.endsOn} className="field-control" required value={assessmentDate} disabled={!canCreate || busy} onChange={(event) => setAssessmentDate(event.target.value)} /></Field>
          <div className="flex items-end justify-end"><button type="submit" disabled={!canCreate || busy || !title.trim() || !maxScore} className={buttonClassName("primary", "min-h-10 w-full px-4 text-xs sm:w-auto")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <FileText size={15} />} Create assessment</button></div>
          <p className="sm:col-span-2 text-[10px] leading-5 text-slate-400">Assessment titles must be unique within a class, subject, and term. Weights can be changed later from the assessment screen while the term results are not finalized. Saved marks feed an automatically recalculated weighted term preview until the results are finalized.</p>
        </form>
      </section>}

      {data.selectedAssessment && <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:px-6"><div><p className="eyebrow">{data.selectedAssessment.title}</p><h2 className="mt-1 text-sm font-bold text-navy-900">{data.courses.find((course) => course.classId === data.selectedClassId && course.subjectId === data.selectedSubjectId)?.className} · {data.courses.find((course) => course.classId === data.selectedClassId && course.subjectId === data.selectedSubjectId)?.subjectName}</h2><p className="mt-1 text-[11px] text-slate-500">{formatGhanaDate(data.selectedAssessment.assessmentDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · Max score {data.selectedAssessment.maxScore} · Term weight {formatAssessmentWeight(data.selectedAssessment.weightBasisPoints)} · {data.selectedAssessment.scoreCount} marks already saved</p></div><div className="flex flex-wrap items-center gap-2">{!isFinalized && data.activeTerm && <form onSubmit={saveAssessmentWeight} className="flex items-end gap-1.5">{weightDraft === null ? <button type="button" onClick={() => setWeightDraft(formatAssessmentWeight(data.selectedAssessment!.weightBasisPoints))} className={buttonClassName("secondary", "min-h-9 px-3 text-[10px]")}><Scale size={13} /> Change weight</button> : <><label htmlFor="assessment-weight-edit" className="sr-only">New term weight for this assessment</label><input id="assessment-weight-edit" type="number" inputMode="decimal" min="0.01" max="10" step="0.01" required autoFocus className="field-control min-h-9 w-24 py-1.5 text-[11px]" value={weightDraft ?? ""} disabled={busy} onChange={(event) => setWeightDraft(event.target.value)} /><button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-9 px-2.5 text-[10px]")}>{busy ? <LoaderCircle size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} Save</button><button type="button" onClick={() => setWeightDraft(null)} disabled={busy} className={buttonClassName("ghost", "min-h-9 px-2 text-[10px]")}>Cancel</button></>}</form>}<a href={`/api/school/results/export?assessmentId=${encodeURIComponent(data.selectedAssessment.id)}`} className={buttonClassName("secondary", "min-h-9 px-3 text-[10px]")}><Download size={14} /> Export CSV</a><span className="inline-flex w-fit items-center gap-2 rounded-xl bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-700"><ClipboardCheck size={15} /> {data.gradeBands.length ? "Per-assessment grade" : "Raw scores; no grade scale"}</span></div></div>
        {data.tooManyStudents ? <div className="m-4 rounded-xl border border-amber-200 bg-amber-50 p-5 text-center sm:m-6"><UsersRound className="mx-auto text-amber-700" size={26} /><h3 className="mt-3 text-sm font-bold text-amber-900">Roster exceeds the safe batch limit</h3><p className="mt-1 text-xs leading-5 text-amber-800">This class has more than 500 currently enrolled students. No marks are shown or saved until the roster is reviewed.</p></div>
          : !data.students.length ? <div className="m-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 p-7 text-center sm:m-6"><UsersRound className="mx-auto text-slate-300" size={25} /><h3 className="mt-3 text-sm font-bold text-slate-700">No active students on this assessment date</h3><p className="mt-1 text-xs leading-5 text-slate-500">Only currently active students enrolled in this class on the assessment date are listed.</p></div>
            : <form onSubmit={saveScores} className="divide-y divide-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6"><p className="text-[11px] text-slate-500">{markedStudents.length} of {data.students.length} students have a score entered in this form.</p><p className="text-[10px] text-slate-400">Blank marks are not saved.</p></div>
              {data.students.map((student, index) => <article key={student.id} className="grid gap-3 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_180px] sm:items-center sm:px-6">
                <div className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[10px] font-bold text-blue-700">{String(index + 1).padStart(2, "0")}</span><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800">{student.fullName}</p><p className="mt-0.5 text-[10px] text-slate-400">{student.admissionNumber}</p></div></div>
                <div><Field label={`Score out of ${selectedMaxScore}`} htmlFor={`score-${student.id}`} hint={student.score ? "Saved marks cannot be cleared; blank leaves this score unchanged." : "Blank means no score has been entered yet."}><input id={`score-${student.id}`} type="number" inputMode="decimal" min="0" max={selectedMaxScore} step="0.01" className="field-control min-h-9 py-2 text-xs" value={scores[student.id] ?? ""} disabled={busy || !canSaveScores} onChange={(event) => updateScore(student.id, event.target.value)} placeholder="Not entered" /></Field><GradePreview score={scores[student.id] ?? ""} maximum={selectedMaxScore} bands={data.gradeBands} /></div>
              </article>)}
              <div className="flex flex-col justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-4 py-4 sm:flex-row sm:items-center sm:px-6"><p className="max-w-2xl text-[10px] leading-5 text-slate-500">Marks and derived assessment grades are visible only to authorized school staff. A correction updates the mark and derived grade. When term results are finalized, this form is locked until a School Admin or Headteacher reopens them.</p><button type="submit" disabled={!canSaveScores || markedStudents.length === 0} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <ClipboardCheck size={15} />} Save {markedStudents.length || "student"} mark{markedStudents.length === 1 ? "" : "s"}</button></div>
            </form>}
      </section>}
    </div>
  );
}

function Metric({ icon: Icon, label, value, tone }: { icon: typeof FileText; label: string; value: string; tone: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-navy-900">{value}</p></div><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tone}`}><Icon size={17} /></span></div></article>;
}

function GradePreview({ score, maximum, bands }: { score: string; maximum: string; bands: ResultsWorkspaceData["gradeBands"] }) {
  if (!score.trim() || !bands.length) return null;
  let result: ReturnType<typeof calculateAssessmentGrade>;
  try {
    result = calculateAssessmentGrade(score, maximum, bands);
  } catch {
    return null;
  }
  if (!result) return null;
  return <p className="mt-1.5 text-[10px] font-medium text-violet-700">Grade preview: {result.percentage}% · {result.gradeLabel ?? "No matching band"}</p>;
}
