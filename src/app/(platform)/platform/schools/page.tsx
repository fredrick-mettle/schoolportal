import type { Metadata } from "next";
import Link from "next/link";
import { Building2, Search, TriangleAlert } from "lucide-react";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { SchoolStaffPanel } from "@/components/platform/school-staff-panel";
import { SchoolStatusButton } from "@/components/platform/school-status-button";
import { requirePlatformContext } from "@/lib/auth/context";
import { withPlatformContext } from "@/lib/tenancy/context";
import { formatGhanaDate } from "@/lib/format";
import { getPlatformSchoolDirectory } from "@/server/services/subscriptions";

export const metadata: Metadata = { title: "Schools" };

/**
 * Every school on this platform, what it is entitled to, and whether that entitlement fits it.
 *
 * The directory used to say how many people belonged to a school and whether it could sign in.
 * That is half of what an operator is asked about: the other half is which plan the school is
 * on, how far into it the school has grown, and whether the two still agree. A headteacher
 * whose seat reactivation was refused is told to ask the platform team — and this is the screen
 * the platform team opens first, so it now carries the numbers that decide the answer.
 *
 * Nothing is changed here. Suspend and restore stay (they are about access, and belong beside
 * the school), and moving a school between plans stays where a subscription is changed, in the
 * ledger: one write path for money and entitlement, reached from here rather than duplicated.
 * The counts come from `getPlatformSchoolDirectory`, which reads all of them in four queries
 * however many schools there are, and judges the fit with the same `planFitOf` the hand-move
 * itself uses — so a warning here and the one an operator gets after moving the school are the
 * same sentence about the same numbers.
 */
export default async function PlatformSchoolsPage() {
  const context = await requirePlatformContext();
  const schools = await withPlatformContext(context.userId, (tx) => getPlatformSchoolDirectory(tx));

  const unplanned = schools.filter((school) => school.planId === null).length;
  const overLimit = schools.filter((school) => school.fit !== null && !school.fit.fits).length;

  return (
    <PlatformAppShell email={context.email}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="eyebrow">Platform directory</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Schools</h1>
          <p className="mt-1.5 text-sm text-slate-500">
            What every school is on, how far into it it has grown, and whether it can sign in. Pupil records are not shown here.
          </p>
        </div>
        <div className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
          <Building2 size={15} /> {schools.length} {schools.length === 1 ? "school" : "schools"}
        </div>
      </div>

      {unplanned > 0 || overLimit > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
          <TriangleAlert size={15} className="shrink-0" />
          <span>
            {unplanned > 0 && (
              <>
                {unplanned} {unplanned === 1 ? "school has" : "schools have"} no subscription, so no limit is being enforced for{" "}
                {unplanned === 1 ? "it" : "them"} — that is this platform&apos;s omission, not the school&apos;s.{" "}
              </>
            )}
            {overLimit > 0 && (
              <>
                {overLimit} {overLimit === 1 ? "school is" : "schools are"} over what its plan allows, so it cannot add a pupil or
                reactivate a staff seat until the plan is raised or the school is moved.
              </>
            )}
            Nothing here locks a school out of what it has already recorded.
          </span>
        </div>
      ) : null}

      <section className="mt-6 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-4 sm:px-5">
          <div>
            <h2 className="text-sm font-bold text-navy-900">School workspaces</h2>
            <p className="mt-1 text-[11px] text-slate-400">
              Showing up to 100 most recently registered schools. Pupils and staff seats are counted active today.
            </p>
          </div>
          <span className="hidden items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-400 sm:inline-flex">
            <Search size={14} /> Search will be added with pagination
          </span>
        </div>

        {schools.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[10px] uppercase tracking-wider text-slate-400">
                  <th className="px-5 py-3 font-semibold">School</th>
                  <th className="px-4 py-3 font-semibold">Registered</th>
                  <th className="px-4 py-3 font-semibold">Pupils</th>
                  <th className="px-4 py-3 font-semibold">Staff seats</th>
                  <th className="px-4 py-3 font-semibold">Plan</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-5 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {schools.map((school) => {
                  const fits = school.fit?.fits ?? true;
                  return (
                    <tr key={school.id} className="border-b border-slate-50 align-top last:border-0">
                      <td className="px-5 py-4">
                        <div className="flex items-start gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
                            <Building2 size={17} />
                          </span>
                          <div className="min-w-0">
                            <p className="font-bold text-slate-800">
                              {school.name}
                              {school.isDemo && (
                                <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">
                                  Demo
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 text-[10px] text-slate-400">{school.slug}</p>
                            <p className="mt-0.5 text-[10px] text-slate-400">
                              {school.membershipCount.toLocaleString("en-GH")} {school.membershipCount === 1 ? "membership" : "memberships"} in all
                            </p>
                            {!fits && school.fit ? (
                              <p className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1.5 text-[10px] leading-4 text-amber-900">
                                <TriangleAlert size={12} className="mt-0.5 shrink-0" /> {school.fit.sentence}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-slate-500">{formatGhanaDate(school.createdAt)}</td>
                      <td className="px-4 py-4">
                        <span className="font-semibold text-slate-700">{school.pupilCount.toLocaleString("en-GH")}</span>
                        {school.fit ? (
                          <span className={school.fit.pupilsOver > 0 ? "ml-1 font-semibold text-amber-700" : "ml-1 text-slate-400"}>
                            of {school.fit.pupilLimit.toLocaleString("en-GH")}
                          </span>
                        ) : (
                          <span className="ml-1 text-slate-400">no plan</span>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <span className="font-semibold text-slate-700">{school.seatCount}</span>
                        {school.fit ? (
                          <span className={school.fit.seatsOver > 0 ? "ml-1 font-semibold text-amber-700" : "ml-1 text-slate-400"}>
                            of {school.fit.seatLimit}
                          </span>
                        ) : (
                          <span className="ml-1 text-slate-400">no plan</span>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        {school.planName ? (
                          <span className="min-w-0">
                            <span className="block font-semibold text-slate-700">{school.planName}</span>
                            <span className="mt-0.5 block text-[10px] text-slate-400">
                              {school.stateLabel}
                              {school.periodEndsAtLabel ? ` · to ${school.periodEndsAtLabel}` : ""}
                            </span>
                          </span>
                        ) : (
                          <span className="block text-[10px] font-semibold text-amber-700">No subscription</span>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                            school.status === "ACTIVE" ? "bg-teal-50 text-teal-700" : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${school.status === "ACTIVE" ? "bg-teal-500" : "bg-rose-500"}`} />
                          {school.status === "ACTIVE" ? "Active" : "Suspended"}
                        </span>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-col items-end gap-2">
                          <SchoolStatusButton schoolId={school.id} currentStatus={school.status} />
                          <Link
                            href={`/platform/subscriptions?school=${school.id}`}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
                          >
                            {school.planName ? "Move plan" : "Put on a plan"}
                          </Link>
                          {/* The change a school is refused for itself lives here, beside the
                              suspend button the refusal also points at. */}
                          <SchoolStaffPanel schoolId={school.id} schoolName={school.name} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-6 py-16 text-center">
            <Building2 className="mx-auto text-slate-300" size={28} />
            <h3 className="mt-3 text-sm font-bold text-navy-900">No registered schools yet</h3>
            <p className="mt-1 text-xs text-slate-500">A school workspace will appear here after registration.</p>
          </div>
        )}
      </section>
    </PlatformAppShell>
  );
}
