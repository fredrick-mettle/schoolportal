import { ArrowRight, Building2, GraduationCap, ShieldCheck, UserRoundCheck } from "lucide-react";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { requirePlatformContext } from "@/lib/auth/context";
import { withPlatformContext } from "@/lib/tenancy/context";
import { formatGhanaDate } from "@/lib/format";

export const metadata = { title: "Platform overview" };

export default async function PlatformOverviewPage() {
  const context = await requirePlatformContext();
  const stats = await withPlatformContext(context.userId, async (tx) => {
    const [schools, activeSchools, suspendedSchools, students] = await Promise.all([
      tx.school.count(),
      tx.school.count({ where: { status: "ACTIVE" } }),
      tx.school.count({ where: { status: "SUSPENDED" } }),
      tx.student.count({ where: { status: "ACTIVE" } }),
    ]);
    return { schools, activeSchools, suspendedSchools, students };
  });

  return (
    <PlatformAppShell email={context.email}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end"><div><p className="eyebrow">Platform overview</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Good day, Super Admin</h1><p className="mt-1.5 text-sm text-slate-500">A high-level view of schools using SchoolDesk · {formatGhanaDate(new Date(), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p></div><a href="/platform/schools" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700">Manage schools <ArrowRight size={16} /></a></div>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Registered schools" value={stats.schools.toLocaleString("en-GH")} note="All platform workspaces" icon={Building2} tone="bg-blue-50 text-blue-700" />
        <Metric label="Active schools" value={stats.activeSchools.toLocaleString("en-GH")} note="School workspaces enabled" icon={ShieldCheck} tone="bg-teal-50 text-teal-700" />
        <Metric label="Suspended schools" value={stats.suspendedSchools.toLocaleString("en-GH")} note="Access paused by platform admin" icon={UserRoundCheck} tone="bg-amber-50 text-amber-700" />
        <Metric label="Active students" value={stats.students.toLocaleString("en-GH")} note="Across school tenants" icon={GraduationCap} tone="bg-indigo-50 text-indigo-700" />
      </div>
      <section className="mt-5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6"><div className="flex items-start gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><ShieldCheck size={19} /></span><div><h2 className="text-sm font-bold text-navy-900">Platform billing and revenue are not enabled yet</h2><p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">This phase provides school registration, tenant access controls and basic school activation/suspension. Per-term subscription invoices, payments, grace periods and revenue reporting are scheduled for the subscription phase. No revenue values are estimated or fabricated.</p></div></div></section>
      <section className="mt-5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm"><div className="flex items-center justify-between"><div><h2 className="text-sm font-bold text-navy-900">Recently registered schools</h2><p className="mt-1 text-[11px] text-slate-400">Review school status from the schools list.</p></div><a href="/platform/schools" className="text-xs font-bold text-blue-700 hover:text-blue-800">View all <span aria-hidden="true">→</span></a></div><div className="mt-8 rounded-xl bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">Open the schools list to manage registrations and activation status.</div></section>
    </PlatformAppShell>
  );
}

function Metric({ label, value, note, icon: Icon, tone }: { label: string; value: string; note: string; icon: React.ElementType; tone: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5"><div className="flex items-start justify-between"><div><p className="text-xs font-medium text-slate-500">{label}</p><p className="mt-2 text-2xl font-bold text-navy-900">{value}</p></div><span className={`flex h-10 w-10 items-center justify-center rounded-xl ${tone}`}><Icon size={19} /></span></div><p className="mt-3 text-[11px] text-slate-400">{note}</p></article>;
}
