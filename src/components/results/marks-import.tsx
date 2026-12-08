"use client";

import type { ChangeEvent, FormEvent } from "react";
import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, CircleSlash, Download, FileSpreadsheet, LoaderCircle, Table2, TriangleAlert } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate, formatGhanaRelative } from "@/lib/format";
import type { MarksImportWorkspaceData } from "@/server/services/imports";

/**
 * A mark book, arriving as a spreadsheet.
 *
 * Built on the same rule as the pupil import: nothing is written until the person
 * uploading has seen what the file will do. "Check the file first" runs the whole import
 * inside a transaction that is rolled back, so the preview is the real result rather than
 * an estimate, and the Import button stays locked until the file and the assessment are
 * still the ones that were previewed.
 *
 * Two things this screen refuses to make convenient, on purpose. The assessment is never
 * defaulted — a marks file poured into the wrong assessment is a mistake that looks like
 * success on every row — and the file cannot be chosen until one is picked. And a row
 * whose `Student Name` disagrees with the admission number beside it is refused rather
 * than saved, because the alternative is a mark against the wrong child.
 */

type Outcome = {
  rowNumber: number;
  status: "CREATED" | "SKIPPED" | "FAILED";
  message: string;
  label: string;
  studentId: string | null;
};

type MarksReport = {
  message: string;
  mode: "dry-run" | "commit";
  jobId: string | null;
  fileName: string;
  rowCount: number;
  created: number;
  skipped: number;
  failed: number;
  unlisted: number;
  stillBlank: number;
  assessment: {
    id: string;
    title: string;
    classLabel: string;
    subjectName: string;
    termName: string;
    assessmentDate: string;
    maxScore: string;
    rosterCount: number;
    recordedCount: number;
  };
  ignoredColumns: string[];
  outcomes: Outcome[];
};

type JobSummary = MarksImportWorkspaceData["jobs"][number];

type JobDetailRow = { rowNumber: number; status: Outcome["status"]; message: string | null; label: string | null };

const STATUS_TONES: Record<Outcome["status"], string> = {
  CREATED: "bg-teal-50 text-teal-700",
  SKIPPED: "bg-amber-50 text-amber-800",
  FAILED: "bg-rose-50 text-rose-700",
};

const STATUS_WORDS: Record<Outcome["status"], string> = {
  CREATED: "Saved",
  SKIPPED: "Left alone",
  FAILED: "Not saved",
};

const JOB_TONES: Record<string, string> = {
  COMPLETED: "bg-teal-50 text-teal-700",
  FAILED: "bg-rose-50 text-rose-700",
  RUNNING: "bg-blue-50 text-blue-700",
  PENDING: "bg-slate-100 text-slate-600",
  CANCELLED: "bg-slate-100 text-slate-500",
};

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type Props = { data: MarksImportWorkspaceData };

export function MarksImport({ data }: Props) {
  const router = useRouter();
  const [file, setFile] = useState<{ name: string; size: number; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [report, setReport] = useState<MarksReport | null>(null);
  const [previewedSignature, setPreviewedSignature] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>(data.jobs);
  const [openJobId, setOpenJobId] = useState<string | null>(null);
  const [openJobRows, setOpenJobRows] = useState<JobDetailRow[] | null>(null);
  const [loadingJob, setLoadingJob] = useState(false);

  const courseValue = data.selectedCourse ? `${data.selectedCourse.classId}:${data.selectedCourse.subjectId}` : "";
  const assessmentId = data.selectedAssessment?.id ?? "";

  /** What a preview was of. Change the file or the assessment and it no longer applies. */
  const signature = useMemo(
    () => (file && assessmentId ? `${file.name}:${file.size}:${assessmentId}` : null),
    [file, assessmentId],
  );
  const previewStillApplies = signature !== null && signature === previewedSignature;
  const readyToImport = previewStillApplies && report?.mode === "dry-run" && (report.created > 0 || report.skipped > 0 || report.failed > 0);

  const canImport = Boolean(data.activeTerm) && Boolean(data.selectedCourse) && Boolean(data.selectedAssessment)
    && !data.resultsFinalized && !data.rosterTooLarge && data.rosterCount > 0;

  const blocked = !data.activeTerm
    ? "There is no active term in this school, so there is nothing to import marks into. Activate a year and term under School setup first."
    : data.courses.length === 0
      ? `No class and subject is assigned to you in the ${data.activeTerm.name} term, so there are no marks you may import. A school administrator assigns classes under School setup.`
      : !data.selectedCourse
        ? "Choose the class and subject these marks belong to."
        : data.assessments.length === 0
          ? `${data.selectedCourse.classLabel} ${data.selectedCourse.subjectName} has no assessment in the ${data.activeTerm.name} term yet. Create one on the Assessment marks screen, then import into it.`
          : !data.selectedAssessment
            ? "Choose which assessment this file belongs to. It is never guessed: a mark saved into the wrong assessment looks correct on every row."
            : data.resultsFinalized
              ? `Term results are finalized for ${data.selectedCourse.classLabel} ${data.selectedCourse.subjectName}. A school leader must reopen them before a file can change these marks.`
              : data.rosterTooLarge
                ? `More than ${data.limits.maxRows} pupils sat this assessment, which is more than one import can save.`
                : data.rosterCount === 0 && data.selectedAssessment
                  ? `No pupil was enrolled in ${data.selectedCourse.classLabel} on ${formatGhanaDate(data.selectedAssessment.assessmentDate)}, so there is nobody to mark.`
                  : null;

  function chooseCourse(value: string) {
    setReport(null);
    setPreviewedSignature(null);
    setError(null);
    router.push(`/dashboard/results/import?course=${encodeURIComponent(value)}`);
  }

  function chooseAssessment(value: string) {
    setReport(null);
    setPreviewedSignature(null);
    setError(null);
    router.push(
      `/dashboard/results/import?course=${encodeURIComponent(courseValue)}&assessmentId=${encodeURIComponent(value)}`,
    );
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    setFileError(null);
    setReport(null);
    setPreviewedSignature(null);
    setError(null);
    if (!chosen) {
      setFile(null);
      return;
    }
    if (chosen.size > data.limits.maxBytes) {
      setFile(null);
      setFileError(`That file is ${formatBytes(chosen.size)}. The limit is ${formatBytes(data.limits.maxBytes)} — import one assessment at a time.`);
      event.target.value = "";
      return;
    }
    setReading(true);
    try {
      const text = await chosen.text();
      setFile({ name: chosen.name, size: chosen.size, text });
    } catch {
      setFile(null);
      setFileError("That file could not be read as text. Save it as CSV (UTF-8) and try again.");
    } finally {
      setReading(false);
      event.target.value = "";
    }
  }

  async function send(mode: "dry-run" | "commit"): Promise<MarksReport | null> {
    if (!file || !assessmentId) return null;
    setBusy(mode === "commit" ? "commit" : "preview");
    setError(null);
    try {
      const response = await fetch("/api/school/imports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: mode === "commit" ? "run-marks-import" : "preview-marks-import",
          fileName: file.name,
          fileText: file.text,
          assessmentId,
        }),
      });
      const result = (await response.json().catch(() => null)) as (MarksReport & { error?: string }) | null;
      if (!response.ok || !result) {
        setError(result?.error ?? `The request failed with status ${response.status}. No mark was written.`);
        return null;
      }
      return result;
    } catch {
      setError("The network did not answer. No mark was written; try again.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await send("dry-run");
    if (!result) return;
    setReport(result);
    setPreviewedSignature(signature);
  }

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await send("commit");
    if (!result) return;
    setReport(result);
    setPreviewedSignature(null);
    setFile(null);
    // The assessment's own mark count has changed, and so has the history.
    router.refresh();
    try {
      const response = await fetch("/api/school/imports?kind=marks");
      const history = (await response.json().catch(() => null)) as { jobs?: JobSummary[] } | null;
      if (response.ok && history?.jobs) setJobs(history.jobs);
    } catch {
      // A stale history list is a smaller problem than an import that succeeded.
    }
  }

  const openJob = useCallback(
    async (jobId: string) => {
      if (openJobId === jobId) {
        setOpenJobId(null);
        setOpenJobRows(null);
        return;
      }
      setOpenJobId(jobId);
      setOpenJobRows(null);
      setLoadingJob(true);
      try {
        const response = await fetch(`/api/school/imports/${jobId}`);
        const result = (await response.json().catch(() => null)) as { job?: { rows: JobDetailRow[] }; error?: string } | null;
        if (!response.ok || !result?.job) {
          setError(result?.error ?? "That import could not be read.");
          setOpenJobId(null);
          return;
        }
        setOpenJobRows(result.job.rows);
      } catch {
        setError("The network did not answer, so that import could not be read.");
        setOpenJobId(null);
      } finally {
        setLoadingJob(false);
      }
    },
    [openJobId],
  );

  const selected = data.selectedAssessment;

  return (
    <div className="space-y-5">
      <header className="space-y-2">
        <a href="/dashboard/results" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800">
          <ArrowLeft size={14} /> Back to assessment marks
        </a>
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-blue-600">Assessment marks</p>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Import marks from a spreadsheet</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-600">
          One file, one assessment. Check it first: nothing is written until you have seen, line by line, what the import
          will do. A mark already recorded is left alone rather than rewritten, and a row that cannot be saved is
          reported with its line number from the spreadsheet while the rest of the file carries on.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-blue-50 p-2 text-blue-700">
              <FileSpreadsheet size={18} />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">Choose the assessment, then a file</h2>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                CSV, up to {formatBytes(data.limits.maxBytes)} and {data.limits.maxRows} pupils at a time. Only the
                classes and subjects assigned to you are listed.
              </p>
            </div>
          </div>

          <form className="mt-4 space-y-4" onSubmit={preview}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Class and subject</span>
                <select
                  value={courseValue}
                  onChange={(event) => chooseCourse(event.target.value)}
                  disabled={busy !== null || data.courses.length === 0}
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                >
                  {data.courses.length === 0 ? <option value="">Nothing assigned to you</option> : null}
                  {data.courses.map((course) => (
                    <option key={`${course.classId}:${course.subjectId}`} value={`${course.classId}:${course.subjectId}`}>
                      {course.classLabel} — {course.subjectName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Assessment</span>
                <select
                  value={assessmentId}
                  onChange={(event) => chooseAssessment(event.target.value)}
                  disabled={busy !== null || data.assessments.length === 0}
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                >
                  <option value="">
                    {data.assessments.length === 0 ? "No assessment in this term yet" : "Choose an assessment"}
                  </option>
                  {data.assessments.map((assessment) => (
                    <option key={assessment.id} value={assessment.id}>
                      {assessment.title} · {formatGhanaDate(assessment.assessmentDate)} · out of {assessment.maxScore}
                      {assessment.scoreCount > 0 ? ` · ${assessment.scoreCount} saved` : ""}
                    </option>
                  ))}
                </select>
                {data.tooManyAssessments ? (
                  <span className="text-[11px] text-amber-700">
                    This course has more than 100 assessments, so only the 100 newest are listed.
                  </span>
                ) : null}
              </label>
            </div>

            {selected ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                <p className="font-semibold text-slate-900">{selected.title}</p>
                <p className="mt-0.5">
                  {data.selectedCourse?.classLabel} · {data.selectedCourse?.subjectName} ·{" "}
                  {data.activeTerm ? `${data.activeTerm.name}, ${data.activeTerm.academicYearName}` : null}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  Taken {formatGhanaDate(selected.assessmentDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} ·
                  marks are out of {selected.maxScore} · {data.rosterCount} pupil{data.rosterCount === 1 ? "" : "s"} sat it ·{" "}
                  {data.recordedCount} already have a mark.
                </p>
              </div>
            ) : null}

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Marks file</span>
              <input
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={chooseFile}
                disabled={reading || busy !== null || !assessmentId || !canImport}
                className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-700 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-50"
              />
              {file ? (
                <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <Table2 size={12} /> {file.name} — {formatBytes(file.size)}
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">
                  {assessmentId ? "No file chosen yet." : "Choose an assessment first — the file is checked against it."}
                </span>
              )}
            </label>

            {fileError ? (
              <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-800">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                <span>{fileError}</span>
              </p>
            ) : null}

            {blocked ? (
              <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                <span>{blocked}</span>
              </p>
            ) : null}

            {error ? (
              <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-800">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={!file || !assessmentId || !canImport || busy !== null} className={buttonClassName("primary")}>
                {busy === "preview" ? <LoaderCircle size={16} className="animate-spin" /> : <Table2 size={16} />}
                Check the file first
              </button>
              <a href="/api/school/imports/template?kind=marks" className={buttonClassName("secondary")} download>
                <Download size={16} /> Download the template
              </a>
            </div>
          </form>

          <form className="mt-4 border-t border-slate-100 pt-4" onSubmit={run}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-md text-xs leading-5 text-slate-600">
                {readyToImport
                  ? `Ready to save ${report?.created ?? 0} mark${report?.created === 1 ? "" : "s"} into ${report?.assessment.title ?? "this assessment"}. Skipped and refused rows are listed beside.`
                  : "Check the file first. The import button unlocks once you have seen what this exact file and assessment will do."}
              </p>
              <button type="submit" disabled={!readyToImport || busy !== null} className={buttonClassName("primary")}>
                {busy === "commit" ? <LoaderCircle size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                Import the marks
              </button>
            </div>
          </form>

          <details className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <summary className="cursor-pointer text-xs font-semibold text-slate-700">What each column accepts</summary>
            <ul className="mt-2 space-y-1 text-[11px] leading-5 text-slate-600">
              <li>
                <strong className="text-slate-800">Admission Number</strong> — required, and the only key. It must belong
                to a pupil who sat this assessment: enrolled in this class on{" "}
                {selected ? formatGhanaDate(selected.assessmentDate) : "the assessment date"}. Case is ignored.
              </li>
              <li>
                <strong className="text-slate-800">Student Name</strong> — optional, and a cross-check rather than a key.
                When it is there and it does not match the pupil that admission number belongs to, the row is refused
                instead of saved.
              </li>
              <li>
                <strong className="text-slate-800">Score</strong> — a plain number from 0 up to{" "}
                {selected ? selected.maxScore : "the assessment maximum"}, with at most two decimal places. An empty cell
                leaves that pupil&rsquo;s mark exactly as it is; it does not clear one.
              </li>
              <li>
                Any other column is ignored, and the screen tells you which ones. That includes the nine context columns
                in this app&rsquo;s own marks download, so you can export an assessment, fill the score column in offline
                and upload the same file back.
              </li>
              <li>One file fills one assessment. A term&rsquo;s worth of marks is one upload per assessment.</li>
            </ul>
          </details>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-slate-100 p-2 text-slate-700">
              <CircleSlash size={18} />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {report ? (report.mode === "dry-run" ? "What this file would do" : "What this file did") : "Nothing checked yet"}
              </h2>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                {report
                  ? report.message
                  : "Choose an assessment and a file, then check it. Every row is listed with the line number it came from, so a refusal can be found in the spreadsheet."}
              </p>
            </div>
          </div>

          {report ? (
            <div className="mt-4 space-y-3">
              {report.mode === "dry-run" ? (
                <p role="status" className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs leading-5 text-blue-900">
                  <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                  <span>No mark has been written. This is the same run the import will do, rolled back.</span>
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                {[
                  { label: "Rows read", value: report.rowCount, tone: "bg-slate-100 text-slate-700" },
                  { label: report.mode === "dry-run" ? "Would be saved" : "Saved", value: report.created, tone: STATUS_TONES.CREATED },
                  { label: "Left alone", value: report.skipped, tone: STATUS_TONES.SKIPPED },
                  { label: "Not saved", value: report.failed, tone: STATUS_TONES.FAILED },
                ].map((chip) => (
                  <span key={chip.label} className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${chip.tone}`}>
                    {chip.value} {chip.label}
                  </span>
                ))}
              </div>

              {report.unlisted > 0 || report.stillBlank > 0 ? (
                <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] leading-5 text-slate-700">
                  {report.unlisted > 0
                    ? `${report.unlisted} pupil${report.unlisted === 1 ? "" : "s"} who sat ${report.assessment.title} had no row in this file.`
                    : ""}
                  {report.unlisted > 0 && report.stillBlank > 0 ? " " : ""}
                  {report.stillBlank > 0
                    ? `${report.stillBlank} pupil${report.stillBlank === 1 ? "" : "s"} still ${report.stillBlank === 1 ? "has" : "have"} no mark for it.`
                    : ""}
                </p>
              ) : null}

              {report.ignoredColumns.length > 0 ? (
                <p className="text-[11px] leading-5 text-slate-500">Columns ignored: {report.ignoredColumns.join(", ")}.</p>
              ) : null}

              <div className="max-h-[26rem] overflow-y-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Line</th>
                      <th className="px-3 py-2 font-semibold">Pupil</th>
                      <th className="px-3 py-2 font-semibold">What happened</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.outcomes.map((outcome) => (
                      <tr key={outcome.rowNumber} className="align-top">
                        <td className="px-3 py-2 font-semibold text-slate-500">{outcome.rowNumber}</td>
                        <td className="px-3 py-2 text-slate-800">{outcome.label}</td>
                        <td className="px-3 py-2">
                          <span className={`mb-1 inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES[outcome.status]}`}>
                            {STATUS_WORDS[outcome.status]}
                          </span>
                          <span className="block leading-5 text-slate-600">{outcome.message}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </section>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-bold text-slate-900">Recent marks files</h2>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          Every marks file uploaded in this school, and which assessment it went into.
        </p>

        {jobs.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500">
            No marks file has been uploaded in this school yet.
          </p>
        ) : (
          <ul className="mt-4 space-y-2">
            {jobs.map((job) => (
              <li key={job.id} className="rounded-xl border border-slate-200">
                <button
                  type="button"
                  onClick={() => void openJob(job.id)}
                  aria-expanded={openJobId === job.id}
                  className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-slate-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-slate-800">{job.fileName}</span>
                    <span className="block truncate text-[11px] text-slate-500">
                      {job.assessmentLabel ?? "Assessment no longer available"} · {formatGhanaRelative(job.createdAt)} ·{" "}
                      {job.startedBy} · {job.rowCount} row{job.rowCount === 1 ? "" : "s"} read
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    {job.status === "COMPLETED" ? (
                      <>
                        <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES.CREATED}`}>{job.createdCount} saved</span>
                        {job.skippedCount > 0 ? <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES.SKIPPED}`}>{job.skippedCount} left alone</span> : null}
                        {job.failedCount > 0 ? <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES.FAILED}`}>{job.failedCount} not saved</span> : null}
                      </>
                    ) : (
                      <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${JOB_TONES[job.status] ?? JOB_TONES.PENDING}`}>{job.status}</span>
                    )}
                  </span>
                </button>

                {job.error ? <p className="border-t border-slate-100 px-3 py-2 text-[11px] leading-5 text-rose-700">{job.error}</p> : null}

                {openJobId === job.id ? (
                  <div className="border-t border-slate-100 px-3 py-2">
                    {loadingJob ? (
                      <p className="flex items-center gap-2 text-[11px] text-slate-500">
                        <LoaderCircle size={13} className="animate-spin" /> Reading the rows…
                      </p>
                    ) : openJobRows && openJobRows.length > 0 ? (
                      <ul className="space-y-1">
                        {openJobRows.map((row) => (
                          <li key={row.rowNumber} className="flex flex-wrap items-baseline gap-2 text-[11px] leading-5">
                            <span className="font-semibold text-slate-500">Line {row.rowNumber}</span>
                            <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES[row.status]}`}>
                              {STATUS_WORDS[row.status]}
                            </span>
                            {row.label ? <span className="font-semibold text-slate-700">{row.label}</span> : null}
                            <span className="text-slate-600">{row.message}</span>
                          </li>
                        ))}
                      </ul>
                    ) : openJobRows ? (
                      <p className="text-[11px] text-slate-500">No rows were read from that file.</p>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
