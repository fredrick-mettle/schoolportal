"use client";

import type { ChangeEvent, FormEvent } from "react";
import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, CircleSlash, Download, FileSpreadsheet, LoaderCircle, Table2, TriangleAlert } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate, formatGhanaRelative } from "@/lib/format";
import type { ImportWorkspaceData } from "@/server/services/imports";

/**
 * The pupil register, arriving as a spreadsheet.
 *
 * The screen is built around one rule: nothing is written until the person uploading has
 * seen what the file will do. "Check the file first" runs the whole import inside a
 * transaction that is rolled back, so the preview is the real result and not an estimate
 * — and the Import button stays locked until the file, the class and the enrolment date
 * are still the ones that were previewed. Change any of them and the preview is thrown
 * away rather than trusted.
 *
 * Rows are reported one by one, with the line number from the spreadsheet, because the
 * useful question after an import is never "did it work" but "which three pupils do I
 * still have to add by hand".
 */

type Outcome = {
  rowNumber: number;
  status: "CREATED" | "SKIPPED" | "FAILED";
  message: string;
  label: string;
  studentId: string | null;
};

type ImportReport = {
  message: string;
  mode: "dry-run" | "commit";
  jobId: string | null;
  fileName: string;
  rowCount: number;
  created: number;
  skipped: number;
  failed: number;
  ignoredColumns: string[];
  outcomes: Outcome[];
};

type JobSummary = ImportWorkspaceData["jobs"][number];

type JobDetailRow = { rowNumber: number; status: Outcome["status"]; message: string | null; label: string | null };

const STATUS_TONES: Record<Outcome["status"], string> = {
  CREATED: "bg-teal-50 text-teal-700",
  SKIPPED: "bg-amber-50 text-amber-800",
  FAILED: "bg-rose-50 text-rose-700",
};

const STATUS_WORDS: Record<Outcome["status"], string> = {
  CREATED: "Added",
  SKIPPED: "Skipped",
  FAILED: "Not added",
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

type Props = { data: ImportWorkspaceData };

export function StudentImport({ data }: Props) {
  const router = useRouter();
  const [file, setFile] = useState<{ name: string; size: number; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [classId, setClassId] = useState(data.classes[0]?.id ?? "");
  const [startsOn, setStartsOn] = useState(data.today);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [previewedSignature, setPreviewedSignature] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>(data.jobs);
  const [openJobId, setOpenJobId] = useState<string | null>(null);
  const [openJobRows, setOpenJobRows] = useState<JobDetailRow[] | null>(null);
  const [loadingJob, setLoadingJob] = useState(false);

  /** What a preview was of. If any part of it changes, the preview no longer applies. */
  const signature = useMemo(
    () => (file ? `${file.name}:${file.size}:${classId}:${startsOn}` : null),
    [file, classId, startsOn],
  );
  const previewStillApplies = signature !== null && signature === previewedSignature;
  const readyToImport = previewStillApplies && report?.mode === "dry-run" && (report.created > 0 || report.skipped > 0 || report.failed > 0);

  const yearHint = data.academicYear
    ? `The ${data.academicYear.name} academic year runs from ${formatGhanaDate(data.academicYear.startsOn)} to ${formatGhanaDate(data.academicYear.endsOn)}.`
    : "This school has no active academic year yet. Create one under School setup before importing.";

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
      setFileError(`That file is ${formatBytes(chosen.size)}. The limit is ${formatBytes(data.limits.maxBytes)} — import one class at a time.`);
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

  async function send(mode: "dry-run" | "commit"): Promise<ImportReport | null> {
    if (!file) return null;
    setBusy(mode === "commit" ? "commit" : "preview");
    setError(null);
    try {
      const response = await fetch("/api/school/imports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: mode === "commit" ? "run-student-import" : "preview-student-import",
          fileName: file.name,
          fileText: file.text,
          classId,
          startsOn,
        }),
      });
      const result = (await response.json().catch(() => null)) as (ImportReport & { error?: string }) | null;
      if (!response.ok || !result) {
        setError(result?.error ?? `The request failed with status ${response.status}. Nothing was written.`);
        return null;
      }
      return result;
    } catch {
      setError("The network did not answer. Nothing was written; try again.");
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
    // The pupil list this screen came from has just changed, and so has the history.
    router.refresh();
    try {
      const response = await fetch("/api/school/imports?kind=students");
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

  return (
    <div className="space-y-5">
      <header className="space-y-2">
        <a href="/dashboard/students" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800">
          <ArrowLeft size={14} /> Back to pupils and guardians
        </a>
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-blue-600">Pupil records</p>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Import pupils from a spreadsheet</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-600">
          One line per pupil. Check the file first: nothing is written until you have seen, line by line, what the import
          will do. A row that cannot be imported is reported with its line number from the spreadsheet, and the rest of
          the file carries on.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-blue-50 p-2 text-blue-700">
              <FileSpreadsheet size={18} />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">Choose a file</h2>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                CSV, up to {formatBytes(data.limits.maxBytes)} and {data.limits.maxRows} pupils at a time. The class you
                pick here is where every pupil in the file is enrolled, unless a row names a different class.
              </p>
            </div>
          </div>

          <form className="mt-4 space-y-4" onSubmit={preview}>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Register file</span>
              <input
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={chooseFile}
                disabled={reading || busy !== null}
                className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-700 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
              />
              {file ? (
                <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <Table2 size={12} /> {file.name} — {formatBytes(file.size)}
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">No file chosen yet.</span>
              )}
            </label>

            {fileError ? (
              <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-800">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                <span>{fileError}</span>
              </p>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Class these pupils join</span>
                <select
                  value={classId}
                  onChange={(event) => {
                    setClassId(event.target.value);
                    setReport(null);
                    setPreviewedSignature(null);
                  }}
                  required
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                >
                  {data.classes.length === 0 ? <option value="">No active class yet</option> : null}
                  {data.classes.map((schoolClass) => (
                    <option key={schoolClass.id} value={schoolClass.id}>
                      {schoolClass.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Enrolment date</span>
                <input
                  type="date"
                  value={startsOn}
                  min={data.academicYear?.startsOn}
                  max={data.academicYear?.endsOn}
                  onChange={(event) => {
                    setStartsOn(event.target.value);
                    setReport(null);
                    setPreviewedSignature(null);
                  }}
                  required
                  className="min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-blue-400 focus:outline-none focus:ring-4 focus:ring-blue-100"
                />
                <span className="text-[11px] text-slate-500">{yearHint}</span>
              </label>
            </div>

            {error ? (
              <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-800">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={!file || !classId || busy !== null || data.classes.length === 0}
                className={buttonClassName("primary")}
              >
                {busy === "preview" ? <LoaderCircle size={16} className="animate-spin" /> : <Table2 size={16} />}
                Check the file first
              </button>
              <a href="/api/school/imports/template" className={buttonClassName("secondary")} download>
                <Download size={16} /> Download the template
              </a>
            </div>
          </form>

          <form className="mt-4 border-t border-slate-100 pt-4" onSubmit={run}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-md text-xs leading-5 text-slate-600">
                {readyToImport
                  ? `Ready to write ${report?.created ?? 0} pupil${report?.created === 1 ? "" : "s"}. Skipped and refused rows are listed above.`
                  : "Check the file first. The import button unlocks once you have seen what this exact file, class and date will do."}
              </p>
              <button type="submit" disabled={!readyToImport || busy !== null} className={buttonClassName("primary")}>
                {busy === "commit" ? <LoaderCircle size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                Import the pupils
              </button>
            </div>
          </form>

          <details className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <summary className="cursor-pointer text-xs font-semibold text-slate-700">What each column accepts</summary>
            <ul className="mt-2 space-y-1 text-[11px] leading-5 text-slate-600">
              <li><strong className="text-slate-800">Admission Number</strong> — required, and unique in this school. Case is ignored, so adm-14 and ADM-14 are the same pupil.</li>
              <li><strong className="text-slate-800">Full Name</strong> — required, 2 to 120 characters.</li>
              <li><strong className="text-slate-800">Gender</strong> — Female, Male or empty.</li>
              <li><strong className="text-slate-800">Date of Birth</strong> — dd/mm/yyyy or yyyy-mm-dd. Empty is allowed.</li>
              <li><strong className="text-slate-800">Class</strong> — optional. Names one of this school&rsquo;s active classes, for a file that mixes several registers.</li>
              <li>
                <strong className="text-slate-800">Guardian 1 to {data.limits.guardiansPerRow}</strong> — name, relationship and a Ghana phone number.
                Guardian 1 becomes the primary contact. Leave the later slots empty; a guardian with a phone number that
                already belongs to a member of staff is refused, not re-assigned.
              </li>
              <li>Any other column is ignored, and the screen tells you which ones.</li>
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
                  : "Choose a file and check it. Every row is listed with the line number it came from, so a refusal can be found in the spreadsheet."}
              </p>
            </div>
          </div>

          {report ? (
            <div className="mt-4 space-y-3">
              {report.mode === "dry-run" ? (
                <p role="status" className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs leading-5 text-blue-900">
                  <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                  <span>Nothing has been written. This is the same run the import will do, rolled back.</span>
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                {[
                  { label: "Rows read", value: report.rowCount, tone: "bg-slate-100 text-slate-700" },
                  { label: report.mode === "dry-run" ? "Would be added" : "Added", value: report.created, tone: STATUS_TONES.CREATED },
                  { label: "Skipped", value: report.skipped, tone: STATUS_TONES.SKIPPED },
                  { label: "Not added", value: report.failed, tone: STATUS_TONES.FAILED },
                ].map((chip) => (
                  <span key={chip.label} className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${chip.tone}`}>
                    {chip.value} {chip.label}
                  </span>
                ))}
              </div>

              {report.ignoredColumns.length > 0 ? (
                <p className="text-[11px] leading-5 text-slate-500">
                  Columns ignored: {report.ignoredColumns.join(", ")}.
                </p>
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
        <h2 className="text-base font-bold text-slate-900">Recent imports</h2>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          Every pupil file this school uploaded, and what came of it. {data.pupilCount} pupil
          {data.pupilCount === 1 ? "" : "s"} are on the register today.
        </p>

        {jobs.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500">
            No pupil file has been uploaded in this school yet.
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
                    <span className="block text-[11px] text-slate-500">
                      {formatGhanaRelative(job.createdAt)} · {job.startedBy} · {job.rowCount} row{job.rowCount === 1 ? "" : "s"} read
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    {job.status === "COMPLETED" ? (
                      <>
                        <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES.CREATED}`}>{job.createdCount} added</span>
                        {job.skippedCount > 0 ? <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES.SKIPPED}`}>{job.skippedCount} skipped</span> : null}
                        {job.failedCount > 0 ? <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${STATUS_TONES.FAILED}`}>{job.failedCount} not added</span> : null}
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
