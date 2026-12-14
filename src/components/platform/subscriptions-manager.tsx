"use client";

import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, CalendarClock, CreditCard, Download, LoaderCircle, Pencil, Plus, ShieldCheck, Wallet } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import {
  planFitOf,
  SUBSCRIPTION_PAYMENT_METHODS,
  SUBSCRIPTION_PAYMENT_METHOD_LABELS,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUS_LABELS,
  type SubscriptionSchoolView,
  type SubscriptionWorkspace,
} from "@/server/services/subscriptions";

/**
 * The platform's ledger: what each school is entitled to, what has been recorded as paid for
 * it, and the catalogue those entitlements come from.
 *
 * Three decisions this screen makes visible rather than leaving to whoever is reading it.
 *
 * **Nothing is charged here.** The header says so, and every reply about a payment says
 * *recorded*. An operator who believes this screen moves money will believe a school has
 * been billed when all that happened is that somebody typed a figure into a form.
 *
 * **A trial is not revenue.** The monthly figure counts the subscriptions the platform is
 * owed, and the trials are named beside it in their own clause, because "GH₵2,550 a month"
 * is a number somebody repeats to somebody else and the free months must not be inside it.
 *
 * **A plan is retired, never deleted.** The button says *Deactivate*, and the row stays in
 * the catalogue with the schools that were given it, because the payments recorded against
 * it quote it and an activity log that names a plan nobody can find is a log with a hole.
 */

const emptyPlanForm = {
  code: "",
  name: "",
  description: "",
  monthlyAmount: "",
  pupilLimit: "",
  staffSeatLimit: "",
  trialDays: "30",
  sortOrder: "0",
};

const emptySchoolForm = { planId: "", status: "TRIAL", startedAt: "", currentPeriodEndsAt: "", graceEndsAt: "", notes: "" };

const emptyPaymentForm = { amount: "", method: "BANK_TRANSFER", reference: "", coversFrom: "", coversTo: "", note: "" };

export function SubscriptionsManager({
  workspace: initialWorkspace,
  initialSchoolId = null,
}: {
  workspace: SubscriptionWorkspace;
  /**
   * A school whose form should already be open when this screen loads.
   *
   * The platform's school directory links here with the school it was looking at, so an
   * operator who started from "this school is over its plan" lands on that school's plan form
   * rather than on a list of 100 rows to find it again in. Read once, on mount: after that the
   * screen is theirs, and re-opening the same form on every refresh would fight them for it.
   */
  initialSchoolId?: string | null;
}) {
  const router = useRouter();
  const [workspace, setWorkspace] = useState<SubscriptionWorkspace>(initialWorkspace);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openPlan, setOpenPlan] = useState<string | "new" | null>(null);
  const [planForm, setPlanForm] = useState(emptyPlanForm);
  const [openSchool, setOpenSchool] = useState<string | null>(null);
  const [schoolForm, setSchoolForm] = useState(emptySchoolForm);
  const [paymentForm, setPaymentForm] = useState(emptyPaymentForm);

  async function submit(payload: Record<string, unknown>, close?: () => void) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/platform/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => null)) as
        | { message?: string; error?: string; workspace?: SubscriptionWorkspace }
        | null;
      if (!response.ok || !result?.message) {
        setError(result?.error ?? `The request failed with status ${response.status}. Nothing was changed.`);
        return;
      }
      setMessage(result.message);
      // The reply carries the ledger as it now is, so the screen shows the consequence of
      // the change rather than waiting for a second read that could disagree with it.
      if (result.workspace) setWorkspace(result.workspace);
      close?.();
      router.refresh();
    } catch {
      setError("The network did not answer, so nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  function editPlan(planId: string | null) {
    const plan = planId ? workspace.plans.find((row) => row.id === planId) ?? null : null;
    setOpenPlan(planId ?? "new");
    setPlanForm(
      plan
        ? {
            code: plan.code,
            name: plan.name,
            description: plan.description ?? "",
            monthlyAmount: plan.monthlyAmount,
            pupilLimit: String(plan.pupilLimit),
            staffSeatLimit: String(plan.staffSeatLimit),
            trialDays: String(plan.trialDays),
            sortOrder: String(plan.sortOrder),
          }
        : { ...emptyPlanForm, sortOrder: String(workspace.plans.length) },
    );
  }

  useEffect(() => {
    if (!initialSchoolId) return;
    const school = workspace.schools.find((row) => row.schoolId === initialSchoolId);
    if (school) openSchoolForms(school);
    // Only on mount, and only for the school the link named.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSchoolId]);

  /** Fill both school forms from the row as it stands, so an edit starts from the truth. */
  function openSchoolForms(school: SubscriptionSchoolView) {
    setOpenSchool(school.schoolId);
    setSchoolForm({
      planId: school.subscription?.planId ?? workspace.planForNewSchools?.id ?? "",
      status: school.subscription?.status ?? "TRIAL",
      startedAt: school.subscription?.startedAt ?? workspace.today,
      currentPeriodEndsAt: school.subscription?.periodEndsAt ?? workspace.today,
      graceEndsAt: school.subscription?.graceEndsAt ?? "",
      notes: school.subscription?.notes ?? "",
    });
    setPaymentForm({
      ...emptyPaymentForm,
      amount: school.subscription ? school.subscription.monthlyAmountLabel.replace(/[^\d.]/g, "") : "",
      coversFrom: school.subscription?.periodEndsAt ?? workspace.today,
      coversTo: school.subscription?.periodEndsAt ?? workspace.today,
    });
  }

  function savePlan(event: FormEvent) {
    event.preventDefault();
    const payload = { ...planForm, monthlyAmount: planForm.monthlyAmount === "" ? undefined : planForm.monthlyAmount };
    if (openPlan === "new") {
      void submit({ action: "create-plan", ...payload }, () => setOpenPlan(null));
      return;
    }
    void submit({ action: "update-plan", planId: openPlan, ...payload });
  }

  /**
   * What the ledger comes to, in one sentence rather than a fifth tile.
   *
   * The two totals are read together because on their own each is misleading: the monthly
   * figure says nothing about the schools still deciding, and the trial figure is not money
   * anybody has. One sentence keeps them from being quoted apart.
   */
  const trials = workspace.counts.onTrial;
  const trialClause =
    trials === 0
      ? "and no school is on trial"
      : `and the ${trials} school${trials === 1 ? "" : "s"} on trial would add ${workspace.totals.onTrialMonthlyLabel} if ${
          trials === 1 ? "it stays" : "they stay"
        }`;
  const monthlySentence = `Subscriptions the platform is owed come to ${workspace.totals.monthlyRecurringLabel} a month, ${trialClause}. ${workspace.totals.recordedAllTimeLabel} has been recorded in total, ${workspace.totals.recordedThisYearLabel} of it this year.`;

  const metrics = [
    { label: "Schools on a plan", value: `${workspace.counts.subscribed} of ${workspace.counts.schools}`, icon: Building2, warn: false },
    { label: "On trial", value: String(workspace.counts.onTrial), icon: CalendarClock, warn: false },
    { label: "Period ended", value: String(workspace.counts.lapsed), icon: CalendarClock, warn: workspace.counts.lapsed > 0 },
    { label: "Recorded this year", value: workspace.totals.recordedThisYearLabel, icon: Wallet, warn: false },
  ];

  return (
    <div>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="eyebrow">Platform ledger</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Subscriptions</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-500">
            What each school is entitled to, and what has been recorded as paid for it. Nothing is charged here: no payment provider is
            connected to this deployment, so a payment is a record of money that moved elsewhere.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <a href="/api/platform/subscriptions/export" className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}>
            <Download size={15} /> Download CSV
          </a>
          <button type="button" onClick={() => editPlan(null)} className={buttonClassName("primary", "min-h-10 w-fit px-4 text-xs")}>
            <Plus size={15} /> New plan
          </button>
        </div>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => (
          <div key={metric.label} className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{metric.label}</p>
              <metric.icon size={15} className={metric.warn ? "text-amber-600" : "text-slate-300"} />
            </div>
            <p className={`mt-2 text-xl font-bold ${metric.warn ? "text-amber-700" : "text-navy-900"}`}>{metric.value}</p>
          </div>
        ))}
      </div>

      <p className="mt-3 text-xs leading-5 text-slate-500">{monthlySentence}</p>

      {message && (
        <p className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-xs font-semibold text-teal-800">{message}</p>
      )}
      {error && <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">{error}</p>}

      {workspace.planForNewSchools ? (
        <p className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
          A school that registers itself starts on <span className="font-bold text-slate-700">{workspace.planForNewSchools.name}</span> for{" "}
          {workspace.planForNewSchools.trialDays} days: the first active plan in catalogue order. Change the order to change that.
        </p>
      ) : (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800">
          No active plan in the catalogue, so a school that registers itself gets no subscription until somebody puts it on one.
          Registration still works; the limits of a plan simply do not apply yet.
        </p>
      )}

      {workspace.truncated && (
        <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800">
          More than {workspace.limits.maxRows} schools are on this platform, so this list stops at {workspace.limits.maxRows}. The counts
          and totals above are of all of them.
        </p>
      )}

      {openPlan && (
        <section className="mt-5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-bold text-navy-900">{openPlan === "new" ? "New plan" : "Change this plan"}</h2>
          <p className="mt-1 text-[11px] leading-5 text-slate-400">
            The code is what the ledger and the activity log quote. Schools already on a plan keep the terms they were given when the plan
            changes; the new ones reach them at their next period.
          </p>
          <form className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" onSubmit={savePlan}>
            <label className="block">
              <span className="field-label">Code</span>
              <input
                className="field-control"
                value={planForm.code}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, code: event.target.value })}
                placeholder="STANDARD"
                required
                maxLength={24}
              />
            </label>
            <label className="block">
              <span className="field-label">Name</span>
              <input
                className="field-control"
                value={planForm.name}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, name: event.target.value })}
                placeholder="Standard"
                required
                maxLength={80}
              />
            </label>
            <label className="block">
              <span className="field-label">Monthly amount (GH₵)</span>
              <input
                className="field-control"
                value={planForm.monthlyAmount}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, monthlyAmount: event.target.value })}
                inputMode="decimal"
                placeholder="850.00 — empty means free"
              />
            </label>
            <label className="block">
              <span className="field-label">Order in the catalogue</span>
              <input
                className="field-control"
                value={planForm.sortOrder}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, sortOrder: event.target.value })}
                inputMode="numeric"
              />
            </label>
            <label className="block">
              <span className="field-label">Pupils on roll</span>
              <input
                className="field-control"
                value={planForm.pupilLimit}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, pupilLimit: event.target.value })}
                inputMode="numeric"
                required
              />
            </label>
            <label className="block">
              <span className="field-label">Staff seats</span>
              <input
                className="field-control"
                value={planForm.staffSeatLimit}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, staffSeatLimit: event.target.value })}
                inputMode="numeric"
                required
              />
            </label>
            <label className="block">
              <span className="field-label">Trial days</span>
              <input
                className="field-control"
                value={planForm.trialDays}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, trialDays: event.target.value })}
                inputMode="numeric"
              />
            </label>
            <label className="block sm:col-span-2 xl:col-span-4">
              <span className="field-label">What it includes</span>
              <input
                className="field-control"
                value={planForm.description}
                disabled={busy}
                onChange={(event) => setPlanForm({ ...planForm, description: event.target.value })}
                placeholder="Everything except parent messaging"
                maxLength={300}
              />
            </label>
            <div className="flex items-center gap-3 sm:col-span-2 xl:col-span-4">
              <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>
                {busy ? <LoaderCircle size={14} className="animate-spin" /> : <CreditCard size={14} />}
                {openPlan === "new" ? "Add this plan" : "Save these changes"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setOpenPlan(null);
                  setPlanForm(emptyPlanForm);
                }}
                className={buttonClassName("ghost", "min-h-10 px-3 text-xs")}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-sm font-bold text-navy-900">The catalogue</h2>
          <p className="mt-1 text-[11px] leading-5 text-slate-400">
            {workspace.counts.activePlans} of {workspace.plans.length} plans active. The first active plan in this order is the one a school
            that registers itself starts on.
          </p>
        </div>
        {workspace.plans.length === 0 ? (
          <p className="px-5 py-10 text-center text-xs text-slate-500">Add the first plan and the schools below can be put on it.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {workspace.plans.map((plan) => (
              <li key={plan.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-bold text-slate-800">
                    {plan.name}
                    <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-500">
                      {plan.code}
                    </span>
                    {!plan.isActive && (
                      <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">
                        Deactivated
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 max-w-xl text-[11px] text-slate-400">{plan.description || "No description"}</p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {plan.monthlyAmountLabel} a month · {plan.pupilLimit.toLocaleString("en-GH")} pupils · {plan.staffSeatLimit} staff seats ·{" "}
                    {plan.trialDays}-day trial · {plan.schoolsOnIt === 0 ? "no school on it" : `${plan.schoolsOnIt} on it`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button type="button" onClick={() => editPlan(plan.id)} disabled={busy} className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}>
                    <Pencil size={13} /> Change
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submit({ action: "set-plan-availability", planId: plan.id, isActive: !plan.isActive })}
                    className={buttonClassName(plan.isActive ? "secondary" : "primary", "min-h-9 px-3 text-xs")}
                  >
                    {plan.isActive ? "Deactivate" : "Reactivate"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-sm font-bold text-navy-900">Schools</h2>
          <p className="mt-1 text-[11px] leading-5 text-slate-400">
            What each school is on, how much of its plan it is using, and what has been recorded against it. A school with no plan on record
            is not locked out of anything: the limits of a plan only apply once there is one.
          </p>
        </div>
        {workspace.schools.length === 0 ? (
          <p className="px-5 py-10 text-center text-xs text-slate-500">A school that registers itself appears here.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {workspace.schools.map((school) => {
              const open = openSchool === school.schoolId;
              return (
                <li key={school.schoolId} className="px-5 py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800">
                        {school.schoolName}
                        {school.isDemo && (
                          <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">
                            Demo
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        {school.slug}
                        {school.schoolStatus === "SUSPENDED" ? " · access paused" : ""}
                      </p>
                    </div>
                    <div className="grid shrink-0 gap-x-6 gap-y-1 text-[11px] sm:grid-cols-3">
                      <div>
                        <p className="text-slate-400">Plan</p>
                        {school.subscription ? (
                          <>
                            <p className="font-semibold text-slate-700">{school.subscription.planName}</p>
                            <p className="mt-0.5 text-[10px] text-slate-400">
                              {school.subscription.statusLabel} · {school.subscription.monthlyAmountLabel} a month
                            </p>
                          </>
                        ) : (
                          <p className="text-[11px] font-semibold text-amber-700">No plan on record</p>
                        )}
                      </div>
                      <div>
                        <p className="text-slate-400">Period</p>
                        {school.subscription ? (
                          <>
                            <p className="text-slate-600">to {school.subscription.periodEndsAtLabel}</p>
                            <p
                              className={`mt-0.5 text-[10px] font-bold ${
                                school.subscription.isLapsed ? "text-rose-600" : school.subscription.isInGrace ? "text-amber-700" : "text-teal-700"
                              }`}
                            >
                              {school.subscription.stateLabel}
                            </p>
                          </>
                        ) : (
                          <p className="text-[11px] text-slate-400">—</p>
                        )}
                      </div>
                      <div>
                        <p className="text-slate-400">Pupils and seats</p>
                        <p className="text-slate-600">
                          {school.pupilCount.toLocaleString("en-GH")}
                          {school.subscription ? ` of ${school.subscription.pupilLimit.toLocaleString("en-GH")}` : ""} pupils ·{" "}
                          {school.staffSeatCount}
                          {school.subscription ? ` of ${school.subscription.staffSeatLimit}` : ""} seats
                        </p>
                        {school.subscription &&
                        (school.pupilCount > school.subscription.pupilLimit ||
                          school.staffSeatCount > school.subscription.staffSeatLimit) ? (
                          // Over, not full. The distinction matters because the fix is different:
                          // a full school has grown into its plan and can be moved up, while an
                          // over school is on a plan somebody gave it that does not fit, and it
                          // stays over until the platform changes that.
                          <p className="mt-0.5 text-[10px] font-bold text-rose-600">
                            Over its plan:{" "}
                            {planFitOf({
                              schoolName: school.schoolName,
                              planName: school.subscription.planName,
                              pupilCount: school.pupilCount,
                              pupilLimit: school.subscription.pupilLimit,
                              seatCount: school.staffSeatCount,
                              seatLimit: school.subscription.staffSeatLimit,
                            }).sentence}
                          </p>
                        ) : school.pupilHeadroom === 0 ? (
                          <p className="mt-0.5 text-[10px] font-bold text-rose-600">Full: no pupil can be added</p>
                        ) : school.seatHeadroom === 0 ? (
                          <p className="mt-0.5 text-[10px] font-bold text-rose-600">Every staff seat is taken</p>
                        ) : (
                          <p className="mt-0.5 text-[10px] text-slate-400">room for {school.pupilHeadroom ?? "any number of"} more</p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                    <span>
                      Recorded against this school:{" "}
                      <span className="font-semibold text-slate-700">{school.subscription?.recordedTotalLabel ?? "—"}</span>
                    </span>
                    {school.subscription?.payments[0] && (
                      <span className="text-slate-400">
                        latest {school.subscription.payments[0].number} · {school.subscription.payments[0].coversLabel} ·{" "}
                        {school.subscription.payments[0].methodLabel}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => (open ? setOpenSchool(null) : openSchoolForms(school))}
                      className={buttonClassName("ghost", "ml-auto min-h-8 px-3 text-[11px]")}
                    >
                      {open ? "Close" : school.subscription ? "Change plan or record a payment" : "Put this school on a plan"}
                    </button>
                  </div>

                  {open && (
                    <div className="mt-4 grid gap-5 rounded-xl border border-slate-100 bg-slate-50/60 p-4 lg:grid-cols-2">
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submit({
                            action: "put-school-on-plan",
                            schoolId: school.schoolId,
                            planId: schoolForm.planId,
                            status: schoolForm.status,
                            startedAt: schoolForm.startedAt,
                            currentPeriodEndsAt: schoolForm.currentPeriodEndsAt,
                            graceEndsAt: schoolForm.graceEndsAt === "" ? null : schoolForm.graceEndsAt,
                            notes: schoolForm.notes,
                          });
                        }}
                      >
                        <h3 className="text-xs font-bold text-navy-900">What this school is entitled to</h3>
                        <p className="mt-1 text-[11px] leading-5 text-slate-400">
                          A grace only extends a period: it is time given while a payment is on its way, and it cannot end before the period
                          it extends does.
                        </p>
                        {(() => {
                          // The fit of the plan actually chosen, not of the one this school is
                          // on: an operator moving a school down is the one case where the
                          // warning has to appear before the click, because after it the school
                          // is already over and a headteacher is the next person to find out.
                          const chosen = workspace.plans.find((plan) => plan.id === schoolForm.planId) ?? null;
                          if (!chosen) return null;
                          const fit = planFitOf({
                            schoolName: school.schoolName,
                            planName: chosen.name,
                            pupilCount: school.pupilCount,
                            pupilLimit: chosen.pupilLimit,
                            seatCount: school.staffSeatCount,
                            seatLimit: chosen.staffSeatLimit,
                          });
                          if (fit.fits) {
                            return (
                              <p className="mt-2 rounded-lg border border-teal-100 bg-teal-50 px-3 py-2 text-[11px] leading-5 text-teal-900">
                                {chosen.name} fits this school today: {school.pupilCount.toLocaleString("en-GH")} of{" "}
                                {chosen.pupilLimit.toLocaleString("en-GH")} pupils and {school.staffSeatCount} of {chosen.staffSeatLimit}{" "}
                                staff seats.
                              </p>
                            );
                          }
                          return (
                            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                              <span className="font-bold">This move will put the school over its plan.</span> {fit.sentence} It is
                              allowed — a school is never locked out by its own subscription — but raise the limits on {chosen.name} or
                              choose a larger plan if that was not intended.
                            </p>
                          );
                        })()}
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <label className="block">
                            <span className="field-label">Plan</span>
                            <select
                              className="field-control"
                              value={schoolForm.planId}
                              disabled={busy}
                              onChange={(event) => setSchoolForm({ ...schoolForm, planId: event.target.value })}
                              required
                            >
                              <option value="">Choose a plan</option>
                              {workspace.plans.map((plan) => (
                                <option key={plan.id} value={plan.id} disabled={!plan.isActive}>
                                  {plan.name} ({plan.code}){plan.isActive ? "" : " — deactivated"}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block">
                            <span className="field-label">Status</span>
                            <select
                              className="field-control"
                              value={schoolForm.status}
                              disabled={busy}
                              onChange={(event) => setSchoolForm({ ...schoolForm, status: event.target.value })}
                            >
                              {SUBSCRIPTION_STATUSES.map((status) => (
                                <option key={status} value={status}>
                                  {SUBSCRIPTION_STATUS_LABELS[status]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block">
                            <span className="field-label">Started</span>
                            <input
                              type="date"
                              className="field-control"
                              value={schoolForm.startedAt}
                              disabled={busy}
                              onChange={(event) => setSchoolForm({ ...schoolForm, startedAt: event.target.value })}
                              required
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">Period ends</span>
                            <input
                              type="date"
                              className="field-control"
                              value={schoolForm.currentPeriodEndsAt}
                              disabled={busy}
                              min={schoolForm.startedAt}
                              onChange={(event) => setSchoolForm({ ...schoolForm, currentPeriodEndsAt: event.target.value })}
                              required
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">Grace until</span>
                            <input
                              type="date"
                              className="field-control"
                              value={schoolForm.graceEndsAt}
                              disabled={busy}
                              min={schoolForm.currentPeriodEndsAt}
                              onChange={(event) => setSchoolForm({ ...schoolForm, graceEndsAt: event.target.value })}
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">Notes</span>
                            <input
                              className="field-control"
                              value={schoolForm.notes}
                              disabled={busy}
                              maxLength={300}
                              onChange={(event) => setSchoolForm({ ...schoolForm, notes: event.target.value })}
                              placeholder="Paid six months to 1 March 2027."
                            />
                          </label>
                        </div>
                        <button type="submit" disabled={busy} className={buttonClassName("primary", "mt-4 min-h-10 px-4 text-xs")}>
                          {busy ? <LoaderCircle size={14} className="animate-spin" /> : <ShieldCheck size={14} />} Save this entitlement
                        </button>
                      </form>

                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submit({
                            action: "record-payment",
                            schoolId: school.schoolId,
                            amount: paymentForm.amount,
                            method: paymentForm.method,
                            reference: paymentForm.reference,
                            coversFrom: paymentForm.coversFrom,
                            coversTo: paymentForm.coversTo,
                            note: paymentForm.note,
                          });
                        }}
                      >
                        <h3 className="text-xs font-bold text-navy-900">Record money that arrived</h3>
                        <p className="mt-1 text-[11px] leading-5 text-slate-400">
                          Say which period it covers. It is never worked out by dividing the amount by the monthly figure, because a school
                          that paid five months at a discount paid for five months. A recorded payment cannot be edited or deleted: the note
                          is the only column that can be changed later.
                        </p>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <label className="block">
                            <span className="field-label">Amount (GH₵)</span>
                            <input
                              className="field-control"
                              value={paymentForm.amount}
                              disabled={busy}
                              inputMode="decimal"
                              onChange={(event) => setPaymentForm({ ...paymentForm, amount: event.target.value })}
                              required
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">How it reached the platform</span>
                            <select
                              className="field-control"
                              value={paymentForm.method}
                              disabled={busy}
                              onChange={(event) => setPaymentForm({ ...paymentForm, method: event.target.value })}
                            >
                              {SUBSCRIPTION_PAYMENT_METHODS.map((method) => (
                                <option key={method} value={method}>
                                  {SUBSCRIPTION_PAYMENT_METHOD_LABELS[method]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block">
                            <span className="field-label">Covers from</span>
                            <input
                              type="date"
                              className="field-control"
                              value={paymentForm.coversFrom}
                              disabled={busy}
                              onChange={(event) => setPaymentForm({ ...paymentForm, coversFrom: event.target.value })}
                              required
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">Covers to</span>
                            <input
                              type="date"
                              className="field-control"
                              value={paymentForm.coversTo}
                              disabled={busy}
                              min={paymentForm.coversFrom}
                              onChange={(event) => setPaymentForm({ ...paymentForm, coversTo: event.target.value })}
                              required
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">Their reference</span>
                            <input
                              className="field-control"
                              value={paymentForm.reference}
                              disabled={busy}
                              maxLength={80}
                              onChange={(event) => setPaymentForm({ ...paymentForm, reference: event.target.value })}
                              placeholder="GTB/2026/090841"
                            />
                          </label>
                          <label className="block">
                            <span className="field-label">Note</span>
                            <input
                              className="field-control"
                              value={paymentForm.note}
                              disabled={busy}
                              maxLength={300}
                              onChange={(event) => setPaymentForm({ ...paymentForm, note: event.target.value })}
                              placeholder="Cheque cleared on the 14th"
                            />
                          </label>
                        </div>
                        <button type="submit" disabled={busy} className={buttonClassName("primary", "mt-4 min-h-10 px-4 text-xs")}>
                          {busy ? <LoaderCircle size={14} className="animate-spin" /> : <Wallet size={14} />} Record this payment
                        </button>
                      </form>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="mt-4 text-[11px] leading-5 text-slate-400">
        Every change here is written to the platform&apos;s system activity log with the person who made it, the plan or school it was about, and
        what moved. A recorded payment is never deleted and never edited except for its note, so the ledger keeps saying what was received
        before anybody corrected anything.
      </p>
    </div>
  );
}
