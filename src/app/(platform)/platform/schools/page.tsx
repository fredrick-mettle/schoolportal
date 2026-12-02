import { Building2, Search } from "lucide-react";
import { PlatformAppShell } from "@/components/platform/app-shell";
import { SchoolStatusButton } from "@/components/platform/school-status-button";
import { requirePlatformContext } from "@/lib/auth/context";
import { withPlatformContext } from "@/lib/tenancy/context";
import { formatGhanaDate } from "@/lib/format";

export const metadata = { title: "Schools" };

export default async function PlatformSchoolsPage() {
  const context = await requirePlatformContext();
  type PlatformSchoolRow = {
    id: string;
    name: string;
    slug: string;
    status: "ACTIVE" | "SUSPENDED";
    isDemo: boolean;
    createdAt: Date;
    _count: { students: number; memberships: number };
  };
  const schools = await withPlatformContext(context.userId, (tx) => tx.school.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { _count: { select: { students: true, memberships: true } } },
  }) as Promise<PlatformSchoolRow[]>) as PlatformSchoolRow[];

  return (
    <PlatformAppShell email={context.email}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end"><div><p className="eyebrow">Platform directory</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Schools</h1><p className="mt-1.5 text-sm text-slate-500">Activate or suspend school workspaces. Student data is not shown in this directory.</p></div><div className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500"><Building2 size={15} /> {schools.length} {schools.length === 1 ? "school" : "schools"}</div></div>
      <section className="mt-6 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-4 sm:px-5"><div><h2 className="text-sm font-bold text-navy-900">School workspaces</h2><p className="mt-1 text-[11px] text-slate-400">Showing up to 100 most recently registered schools.</p></div><span className="hidden items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-400 sm:inline-flex"><Search size={14} /> Search will be added with pagination</span></div>
        {schools.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead><tr className="border-b border-slate-100 bg-slate-50/70 text-[10px] uppercase tracking-wider text-slate-400"><th className="px-5 py-3 font-semibold">School</th><th className="px-4 py-3 font-semibold">Registered</th><th className="px-4 py-3 font-semibold">Students</th><th className="px-4 py-3 font-semibold">Members</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-5 py-3 text-right font-semibold">Action</th></tr></thead><tbody>{schools.map((school) => <tr key={school.id} className="border-b border-slate-50 last:border-0"><td className="px-5 py-4"><div className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Building2 size={17} /></span><div><p className="font-bold text-slate-800">{school.name}{school.isDemo && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">Demo</span>}</p><p className="mt-0.5 text-[10px] text-slate-400">{school.slug}</p></div></div></td><td className="px-4 py-4 text-slate-500">{formatGhanaDate(school.createdAt)}</td><td className="px-4 py-4 font-semibold text-slate-700">{school._count.students.toLocaleString("en-GH")}</td><td className="px-4 py-4 text-slate-600">{school._count.memberships.toLocaleString("en-GH")}</td><td className="px-4 py-4"><span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${school.status === "ACTIVE" ? "bg-teal-50 text-teal-700" : "bg-rose-50 text-rose-700"}`}><span className={`h-1.5 w-1.5 rounded-full ${school.status === "ACTIVE" ? "bg-teal-500" : "bg-rose-500"}`} />{school.status === "ACTIVE" ? "Active" : "Suspended"}</span></td><td className="px-5 py-4 text-right"><SchoolStatusButton schoolId={school.id} currentStatus={school.status} /></td></tr>)}</tbody></table></div> : <div className="px-6 py-16 text-center"><Building2 className="mx-auto text-slate-300" size={28} /><h3 className="mt-3 text-sm font-bold text-navy-900">No registered schools yet</h3><p className="mt-1 text-xs text-slate-500">A school workspace will appear here after registration.</p></div>}
      </section>
    </PlatformAppShell>
  );
}
