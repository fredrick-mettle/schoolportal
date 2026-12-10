"use client";

import { signOut } from "next-auth/react";
import { usePathname } from "next/navigation";
import { Activity, Building2, CreditCard, LayoutDashboard, LogOut, MessagesSquare, Settings2, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";

const links = [
  { href: "/platform", label: "Overview", icon: LayoutDashboard, ready: true },
  { href: "/platform/schools", label: "Schools", icon: Building2, ready: true },
  { href: "/platform/subscriptions", label: "Subscriptions", icon: CreditCard, ready: true },
  { href: "/platform/notifications", label: "Recorded messages", icon: MessagesSquare, ready: true },
  { href: "/platform/activity", label: "System activity", icon: Activity, ready: true },
  { href: "/platform/settings", label: "Settings", icon: Settings2, ready: true },
];

export function PlatformAppShell({ children, email }: { children: React.ReactNode; email: string | null }) {
  const pathname = usePathname();
  return (
    <div className="min-h-screen bg-[#f5f7fb]">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[250px] flex-col border-r border-slate-200 bg-white px-4 py-5 lg:flex">
        <div className="px-2"><Brand /></div>
        <div className="mt-8 rounded-xl bg-navy-900 px-3 py-3 text-white"><div className="flex items-center gap-2 text-xs font-bold"><ShieldCheck size={15} className="text-teal-300" />Platform control</div><p className="mt-1 text-[10px] text-blue-100/65">Super Admin workspace</p></div>
        <p className="mb-2 mt-8 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Platform</p>
        <nav className="space-y-1" aria-label="Platform dashboard">
          {links.map(({ href, label, icon: Icon, ready }) => {
            const active = ready && pathname === href;
            if (!ready) return <div key={label} aria-disabled="true" className="flex min-h-10 cursor-not-allowed items-center justify-between rounded-xl px-3 text-sm text-slate-400"><span className="flex items-center gap-3"><Icon size={17} />{label}</span><span className="text-[9px] font-medium uppercase">Soon</span></div>;
            return <a key={label} href={href} className={`flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm font-semibold ${active ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"}`}><Icon size={17} />{label}</a>;
          })}
        </nav>
        <div className="mt-auto px-3 text-[10px] leading-5 text-slate-400">Nothing is charged here: a subscription payment is a record of money that moved elsewhere, not an instruction to move it.</div>
      </aside>
      <div className="lg:pl-[250px]">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="flex h-[68px] items-center justify-between gap-4 px-4 sm:px-7">
            <div className="flex items-center gap-3 lg:hidden"><Brand /><span className="rounded-full bg-navy-900 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-white">Super Admin</span></div>
            <p className="hidden text-sm font-semibold text-navy-900 lg:block">Platform operations</p>
            <div className="flex items-center gap-3"><span className="hidden max-w-52 truncate text-xs text-slate-500 sm:block">{email}</span><button type="button" onClick={() => signOut({ callbackUrl: "/login" })} className={buttonClassName("ghost", "min-h-9 px-3 text-xs")}><LogOut size={15} /> Sign out</button></div>
          </div>
        </header>
        <main className="mx-auto max-w-[1500px] px-4 py-6 sm:px-7 sm:py-8">{children}</main>
      </div>
    </div>
  );
}
