"use client";

import { signOut } from "next-auth/react";
import { usePathname } from "next/navigation";
import { Bell, BookOpenCheck, CalendarDays, ClipboardCheck, History, Home, LogOut, MessageCircleMore, ScrollText, Settings2, UsersRound, Wallet } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";
import type { SchoolRole } from "@/lib/roles";
import type { SchoolEntitlement } from "@/server/services/subscriptions";

const navigation = [
  { label: "Overview", icon: Home, href: "/dashboard", ready: true, adminOnly: false },
  { label: "School setup", icon: Settings2, href: "/dashboard/setup", ready: true, adminOnly: true },
  { label: "Students", icon: UsersRound, href: "/dashboard/students", ready: true, adminOnly: true },
  { label: "School fees", icon: Wallet, href: "/dashboard/fees", ready: true, adminOnly: false, roles: ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR"] as SchoolRole[] },
  { label: "Attendance", icon: ClipboardCheck, href: "/dashboard/attendance", ready: true, adminOnly: false, roles: ["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"] as SchoolRole[] },
  { label: "Results", icon: BookOpenCheck, href: "/dashboard/results", ready: true, adminOnly: false, roles: ["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"] as SchoolRole[] },
  { label: "Report cards", icon: ScrollText, href: "/dashboard/report-cards", ready: true, adminOnly: false, roles: ["SCHOOL_ADMIN", "HEADTEACHER", "TEACHER"] as SchoolRole[] },
  { label: "Activity log", icon: History, href: "/dashboard/activity", ready: true, adminOnly: true },
  // Read by every member of staff — who teaches what is not a secret in a school — and
  // written only by leadership, which the service decides rather than the nav.
  { label: "Staff & classes", icon: UsersRound, href: "/dashboard/staff", ready: true, adminOnly: false, roles: ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"] as SchoolRole[] },
  { label: "Messages", icon: MessageCircleMore, href: "/dashboard/messages", ready: true, adminOnly: true },
  // Read by every member of staff — when the school is closed is not a leadership secret —
  // and written only by leadership, which the service decides rather than the nav.
  { label: "Calendar", icon: CalendarDays, href: "/dashboard/calendar", ready: true, adminOnly: false, roles: ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"] as SchoolRole[] },
];

const roleNames: Record<string, string> = {
  SCHOOL_ADMIN: "School administrator",
  HEADTEACHER: "Headteacher",
  BURSAR: "Bursar / accountant",
  TEACHER: "Teacher",
  PARENT: "Parent / guardian",
};

export function AppShell({
  children,
  schoolName,
  isDemo,
  userName,
  roles,
  entitlement = null,
}: {
  children: React.ReactNode;
  schoolName: string;
  isDemo: boolean;
  userName: string;
  roles: SchoolRole[];
  /**
   * What this school is entitled to, or nothing when it has no plan on record.
   *
   * Optional because most pages render this shell and only the ones that have already read
   * the entitlement should pay for it: a school with no subscription gets no line here,
   * rather than a line saying it has none.
   */
  entitlement?: SchoolEntitlement | null;
}) {
  const pathname = usePathname();
  const primaryRole = roles[0] ? roleNames[roles[0]] ?? roles[0] : "School user";
  const canManageSetup = roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");
  const visibleNavigation = navigation.filter((item) => {
    if (item.adminOnly && !canManageSetup) return false;
    if ("roles" in item && item.roles && !item.roles.some((role) => roles.includes(role))) return false;
    return true;
  });
  const currentPage = pathname === "/dashboard/setup" ? "School setup" : pathname.startsWith("/dashboard/students") ? "Students" : pathname.startsWith("/dashboard/fees") ? "School fees" : pathname.startsWith("/dashboard/attendance") ? "Attendance" : pathname.startsWith("/dashboard/results") ? "Assessment marks" : pathname.startsWith("/dashboard/activity") ? "Activity log" : pathname.startsWith("/dashboard/staff") ? "Staff & classes" : pathname.startsWith("/dashboard/calendar") ? "School calendar" : pathname.startsWith("/dashboard/messages") ? "Messages" : "Overview";

  return (
    <div className="min-h-screen bg-[#f5f7fb]">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[250px] flex-col border-r border-slate-200 bg-white px-4 py-5 lg:flex print:hidden">
        <div className="px-2"><Brand /></div>
        <div className="mt-8 rounded-xl bg-slate-50 px-3 py-3">
          <p className="truncate text-sm font-bold text-navy-900">{schoolName}</p>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500"><span className="h-1.5 w-1.5 rounded-full bg-teal-500" /> School workspace</div>
          {entitlement && (
            <div className="mt-2 rounded-lg border border-slate-200 bg-white px-2 py-1.5">
              <p className="truncate text-[11px] font-bold text-navy-900">{entitlement.planName}</p>
              <p className={`mt-0.5 text-[10px] leading-4 ${entitlement.isLapsed ? "font-bold text-rose-600" : "text-slate-500"}`}>
                {entitlement.isLapsed ? entitlement.stateLabel : `${entitlement.statusLabel} · to ${entitlement.periodEndsAtLabel}`}
              </p>
            </div>
          )}
          {isDemo && <span className="mt-2 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-800">Demo data</span>}
        </div>
        <p className="mb-2 mt-8 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Workspace</p>
        <nav className="space-y-1" aria-label="School dashboard">
          {visibleNavigation.map(({ label, icon: Icon, href, ready }) => {
            const active = ready && pathname === href;
            if (!ready) {
              return <div key={label} aria-disabled="true" title={`${label} is scheduled for a later build phase`} className="flex min-h-10 cursor-not-allowed items-center justify-between rounded-xl px-3 text-sm text-slate-400"><span className="flex items-center gap-3"><Icon size={17} />{label}</span><span className="text-[9px] font-medium uppercase tracking-wide">Soon</span></div>;
            }
            return <a key={label} href={href} className={`flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm font-semibold transition ${active ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"}`}><Icon size={17} />{label}</a>;
          })}
        </nav>
        <div className="mt-auto rounded-2xl bg-navy-900 p-4 text-white">
          <p className="text-xs font-semibold">Building a connected school</p>
          <p className="mt-1 text-[11px] leading-5 text-blue-100/70">Core workspace is ready. More modules will appear here as they are completed.</p>
        </div>
      </aside>

      <div className="lg:pl-[250px]">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur print:hidden">
          <div className="mx-auto flex h-[68px] max-w-[1500px] items-center justify-between gap-4 px-4 sm:px-7">
            <div className="flex min-w-0 items-center gap-3 lg:hidden"><Brand /><span className="hidden truncate text-sm font-semibold text-slate-500 sm:block">{schoolName}</span></div>
            <div className="hidden min-w-0 items-center gap-3 lg:flex"><p className="text-xs text-slate-400">School workspace</p><span className="text-slate-300">/</span><p className="truncate text-sm font-semibold text-navy-900">{currentPage}</p>{isDemo && <span className="rounded-full bg-amber-50 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-amber-700">Demo</span>}</div>
            <div className="flex items-center gap-2 sm:gap-3">
              <button type="button" aria-label="Notifications are not enabled yet" title="Notifications are not enabled yet" disabled className="hidden h-10 w-10 cursor-not-allowed items-center justify-center rounded-xl text-slate-300 sm:flex"><Bell size={18} /></button>
              <div className="hidden h-8 w-px bg-slate-200 sm:block" />
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-800">{userName.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}</div>
                <div className="hidden min-w-0 sm:block"><p className="max-w-40 truncate text-xs font-bold text-slate-800">{userName}</p><p className="max-w-40 truncate text-[10px] text-slate-400">{primaryRole}</p></div>
              </div>
              <button type="button" onClick={() => signOut({ callbackUrl: "/login" })} className={buttonClassName("ghost", "min-h-9 px-2.5 text-xs sm:px-3")}><LogOut size={15} /><span className="hidden sm:inline">Sign out</span></button>
            </div>
          </div>
          <nav className="flex gap-1 overflow-x-auto border-t border-slate-100 px-4 py-2 lg:hidden" aria-label="Mobile dashboard navigation">
            {visibleNavigation.filter((item) => item.ready).map(({ label, href }) => <a key={label} href={href} className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold ${pathname === href ? "bg-blue-50 text-blue-700" : "text-slate-500"}`}>{label}</a>)}
            <span className="whitespace-nowrap rounded-lg px-3 py-1.5 text-xs text-slate-400">Other modules coming soon</span>
          </nav>
        </header>
        <main className="mx-auto max-w-[1500px] px-4 py-6 sm:px-7 sm:py-8">{children}</main>
      </div>
    </div>
  );
}
