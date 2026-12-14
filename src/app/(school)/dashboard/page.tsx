import type { Metadata } from "next";
import { CalendarDays, CheckCircle2, CircleHelp, Clock3, CreditCard, GraduationCap, UsersRound, Wallet, BookOpenCheck } from "lucide-react";
import { AppShell } from "@/components/dashboard/app-shell";
import { AttendanceChart, CollectionChart } from "@/components/dashboard/charts";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { auth } from "@/lib/auth";
import { formatGhanaDate, formatGhs } from "@/lib/format";
import { getBursarDashboardData, getDashboardData, getTeacherDashboardData } from "@/server/services/dashboard";
import { getSchoolEntitlement } from "@/server/services/subscriptions";
import { withTenantContext } from "@/lib/tenancy/context";

export const metadata: Metadata = { title: "School overview" };

function StatCard({ label, value, hint, icon: Icon, tone }: { label: string; value: string; hint: string; icon: React.ElementType; tone: string }) {
  return (
    <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-medium text-slate-500">{label}</p><p className="mt-2 text-2xl font-bold tracking-tight text-navy-900">{value}</p></div><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}><Icon size={19} /></span></div>
      <p className="mt-3 text-[11px] text-slate-400">{hint}</p>
    </article>
  );
}

function Panel({ title, subtitle, children, action }: { title: string; subtitle?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5"><div className="mb-4 flex items-start justify-between gap-4"><div><h2 className="text-sm font-bold text-navy-900">{title}</h2>{subtitle && <p className="mt-1 text-[11px] text-slate-400">{subtitle}</p>}</div>{action}</div>{children}</section>;
}

export default async function DashboardPage() {
  const context = await requireActiveSchoolContext(["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"]);
  const session = await auth();
  const firstName = session?.user?.name || "School user";
  const isSchoolAdmin = context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER");

  /**
   * What this school is entitled to, read in its own tenant context.
   *
   * Shown to everybody who signs in, in the sidebar, and spelled out for leadership here —
   * because the first time a headteacher hears about a plan should not be the refusal that
   * stops them adding a pupil. A school with no plan on record gets nothing: no plan is no
   * limit, and a blank space is more honest than a panel explaining an omission of the
   * platform's own.
   */
  const entitlement = await withTenantContext(context.schoolId, (tx) => getSchoolEntitlement(tx, context.schoolId));

  if (!isSchoolAdmin) {
    const [finance, teaching] = await Promise.all([
      context.roles.includes("BURSAR") ? getBursarDashboardData(context.schoolId) : Promise.resolve(null),
      context.roles.includes("TEACHER") ? getTeacherDashboardData(context.schoolId, context.membershipId) : Promise.resolve(null),
    ]);
    return <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={firstName} roles={context.roles} entitlement={entitlement}><RoleDashboard firstName={firstName} finance={finance} teaching={teaching} /></AppShell>;
  }

  const dashboard = await getDashboardData(context.schoolId);

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={firstName} roles={context.roles} entitlement={entitlement}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">School overview</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Good day, {firstName.split(" ")[0]}</h1><p className="mt-1.5 text-sm text-slate-500">Here’s your school snapshot for {formatGhanaDate(new Date(), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.</p></div>
        <div className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"><CalendarDays size={15} className="text-blue-600" /> Current term: <span className="text-navy-900">{dashboard.currentTerm}</span></div>
      </div>

      {entitlement && (
        <div className={`mt-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${entitlement.isLapsed ? "border-rose-200 bg-rose-50 text-rose-900" : "border-slate-200 bg-white text-slate-600"}`}>
          <CreditCard size={17} className={`mt-0.5 shrink-0 ${entitlement.isLapsed ? "text-rose-600" : "text-blue-600"}`} />
          <p className="leading-6">
            <span className="font-bold">Your plan.</span> {entitlement.sentence} {entitlement.pupilCount.toLocaleString("en-GH")} of {entitlement.pupilLimit.toLocaleString("en-GH")} pupils and {entitlement.seatCount} of {entitlement.seatLimit} staff seats are in use.
            {entitlement.latestPayment && <> The latest payment the platform recorded is {entitlement.latestPayment.number}, covering {entitlement.latestPayment.coversLabel}; {entitlement.recordedTotalLabel} in all.</>}
            {entitlement.overLimitSentence && <span className="mt-1 block font-semibold text-rose-900">{entitlement.overLimitSentence}</span>}
          </p>
        </div>
      )}

      {context.isDemo && <div className="mt-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><CircleHelp size={17} className="mt-0.5 shrink-0" /><p><span className="font-bold">Demo workspace.</span> These records are sample data for product evaluation and are not a real school’s records.</p></div>}

      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total students" value={dashboard.totalStudents.toLocaleString("en-GH")} hint="Active student records" icon={GraduationCap} tone="bg-blue-50 text-blue-700" />
        <StatCard label="Total teachers" value={dashboard.totalTeachers.toLocaleString("en-GH")} hint="Active teacher accounts" icon={UsersRound} tone="bg-teal-50 text-teal-700" />
        <StatCard label="Present today" value={dashboard.presentToday.toLocaleString("en-GH")} hint={`${dashboard.absentToday} absent · ${dashboard.lateToday} late`} icon={CheckCircle2} tone="bg-emerald-50 text-emerald-700" />
        <StatCard label="Absent today" value={dashboard.absentToday.toLocaleString("en-GH")} hint="From attendance recorded today" icon={Clock3} tone="bg-rose-50 text-rose-700" />
        <StatCard label="Fees collected" value={formatGhs(dashboard.collectedTotal)} hint="Recorded school fee payments" icon={CreditCard} tone="bg-indigo-50 text-indigo-700" />
        <StatCard label="Outstanding fees" value={formatGhs(dashboard.outstandingTotal)} hint="Across non-void invoices" icon={Wallet} tone="bg-amber-50 text-amber-700" />
        <StatCard label="Active classes" value={dashboard.activeClasses.toLocaleString("en-GH")} hint="School class groups" icon={GraduationCap} tone="bg-cyan-50 text-cyan-700" />
        <StatCard label="Academic term" value={dashboard.currentTerm.split(" · ")[0]} hint={dashboard.currentTerm.includes(" · ") ? dashboard.currentTerm.split(" · ")[1] : "Create a year and term during setup"} icon={CalendarDays} tone="bg-violet-50 text-violet-700" />
      </div>

      <div className="mt-5 grid gap-4 xl:grid-cols-2">
        <Panel title="Attendance overview" subtitle="Daily marks over the last seven days"><AttendanceChart data={dashboard.attendanceTrend} /></Panel>
        <Panel title="Fee collection" subtitle="Recorded school fee payments over the last seven days"><CollectionChart data={dashboard.collectionTrend} /></Panel>
      </div>

      <div className="mt-5 grid gap-4 xl:grid-cols-2">
        <Panel title="Recent payments" subtitle="Latest fee payments recorded by your school">
          {dashboard.recentPayments.length ? <div className="overflow-x-auto"><table className="w-full min-w-[480px] text-left text-xs"><thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="pb-3 font-semibold">Student</th><th className="pb-3 font-semibold">Receipt</th><th className="pb-3 font-semibold">Date</th><th className="pb-3 text-right font-semibold">Amount</th></tr></thead><tbody>{dashboard.recentPayments.map((payment) => <tr key={payment.id} className="border-b border-slate-50 last:border-0"><td className="py-3 pr-2"><p className="font-semibold text-slate-800">{payment.studentName}</p><p className="mt-0.5 text-[10px] text-slate-400">{payment.admissionNumber}</p></td><td className="py-3 text-slate-500">{payment.receiptNumber}</td><td className="py-3 text-slate-500">{formatGhanaDate(payment.paidAt)}</td><td className="py-3 text-right font-bold text-navy-900">{formatGhs(payment.amount)}</td></tr>)}</tbody></table></div> : <EmptyState title="No payments recorded" text="Recorded school fee payments will appear here." />}
        </Panel>
        <Panel title="Recent student registrations" subtitle="Newest student profiles added to the school">
          {dashboard.recentStudents.length ? <div className="space-y-3">{dashboard.recentStudents.map((student) => <div key={student.id} className="flex items-center justify-between gap-3 border-b border-slate-50 pb-3 last:border-0 last:pb-0"><div className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-xs font-bold text-blue-700">{student.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800">{student.fullName}</p><p className="mt-0.5 truncate text-[10px] text-slate-400">{student.admissionNumber} · {student.className}{student.stream ? ` ${student.stream}` : ""}</p></div></div><span className="shrink-0 text-[10px] text-slate-400">{formatGhanaDate(student.createdAt)}</span></div>)}</div> : <EmptyState title="No students yet" text="Add students during the student-management phase." />}
        </Panel>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        <Panel title="Upcoming school events" subtitle="Academic calendar"><div className="space-y-3">{dashboard.upcomingEvents.length ? dashboard.upcomingEvents.map((event) => <div key={event.id} className="rounded-xl bg-slate-50 p-3"><p className="text-xs font-semibold text-navy-900">{event.title}</p><p className="mt-1 text-[10px] text-slate-500">{formatGhanaDate(event.startsAt, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p></div>) : <EmptyState title="Calendar is quiet" text="Upcoming events will show once your school calendar is set up." />}</div></Panel>
        <Panel title="Recent announcements" subtitle="Published to your school"><div className="space-y-3">{dashboard.announcements.length ? dashboard.announcements.map((item) => <div key={item.id} className="rounded-xl bg-slate-50 p-3"><p className="text-xs font-semibold text-navy-900">{item.title}</p>{item.publishedAt && <p className="mt-1 text-[10px] text-slate-500">{formatGhanaDate(item.publishedAt)}</p>}</div>) : <EmptyState title="No announcements yet" text="Published school notices will appear here." />}</div></Panel>
        <Panel title="Getting started" subtitle="Your next setup steps"><div className="space-y-3 text-xs text-slate-600"><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700"><CheckCircle2 size={13} /></span><span>School workspace created</span></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">2</span></span><a href="/dashboard/setup" className="font-semibold text-blue-700 hover:text-blue-900">Complete school setup: profile, calendar, classes and teachers <span className="text-slate-400">· in progress</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">3</span></span><a href="/dashboard/students" className="font-semibold text-blue-700 hover:text-blue-900">Add student and parent/guardian records <span className="text-slate-400">· in progress</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">4</span></span><a href="/dashboard/fees" className="font-semibold text-blue-700 hover:text-blue-900">Set class fees, generate invoices and record payments <span className="text-slate-400">· available</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">5</span></span><a href="/dashboard/attendance" className="font-semibold text-blue-700 hover:text-blue-900">Mark daily class attendance <span className="text-slate-400">· available</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">6</span></span><a href="/dashboard/results" className="font-semibold text-blue-700 hover:text-blue-900">Enter and export assessment marks <span className="text-slate-400">· available</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">7</span></span><a href="/dashboard/results" className="font-semibold text-blue-700 hover:text-blue-900">Configure school grade bands for individual marks <span className="text-slate-400">· available</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">8</span></span><a href="/dashboard/results" className="font-semibold text-blue-700 hover:text-blue-900">Weight assessments, finalize, comment, and sign off term results <span className="text-slate-400">· available</span></a></div><div className="flex gap-2.5"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><span className="text-[10px]">9</span></span><a href="/dashboard/report-cards" className="font-semibold text-blue-700 hover:text-blue-900">Print or export student report cards <span className="text-slate-400">· available</span></a></div></div></Panel>
      </div>
    </AppShell>
  );
}

function RoleDashboard({
  firstName,
  finance,
  teaching,
}: {
  firstName: string;
  finance: Awaited<ReturnType<typeof getBursarDashboardData>> | null;
  teaching: Awaited<ReturnType<typeof getTeacherDashboardData>> | null;
}) {
  return (
    <>
      <div><p className="eyebrow">Your workspace</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Good day, {firstName.split(" ")[0]}</h1><p className="mt-1.5 text-sm text-slate-500">Your dashboard only shows information allowed for your school role.</p></div>
      {finance && <section className="mt-6"><div className="mb-3 flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-bold text-navy-900">Finance overview</h2><a href="/dashboard/fees" className="text-xs font-semibold text-blue-700 hover:text-blue-900">Manage fee records →</a></div><div className="grid gap-3 sm:grid-cols-3"><StatCard label="Fees collected" value={formatGhs(finance.collectedTotal)} hint="Recorded student-fee payments" icon={CreditCard} tone="bg-indigo-50 text-indigo-700" /><StatCard label="Outstanding fees" value={formatGhs(finance.outstandingTotal)} hint="Across non-void invoices" icon={Wallet} tone="bg-amber-50 text-amber-700" /><StatCard label="Open invoices" value={finance.openInvoices.toLocaleString("en-GH")} hint="Unpaid or partially paid" icon={Clock3} tone="bg-blue-50 text-blue-700" /></div><Panel title="Recent payments" subtitle="Latest payments recorded for school invoices"><PaymentTable payments={finance.recentPayments} /></Panel></section>}
      {teaching && <section className="mt-6"><h2 className="mb-3 text-sm font-bold text-navy-900">Teaching assignments</h2><Panel title="Assigned classes and subjects" subtitle="Only your assigned teaching groups are shown" action={<div className="flex gap-3"><a href="/dashboard/attendance" className="text-[10px] font-semibold text-blue-700 hover:text-blue-900">Mark attendance →</a><a href="/dashboard/results" className="text-[10px] font-semibold text-blue-700 hover:text-blue-900">Enter marks →</a></div>}>{teaching.classes.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{teaching.classes.map((item) => <article key={item.id} className="rounded-xl border border-slate-200 bg-white p-4"><div className="flex items-start justify-between gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><BookOpenCheck size={17} /></span><span className="rounded-full bg-teal-50 px-2 py-1 text-[10px] font-bold text-teal-700">{item.studentCount} learners</span></div><h3 className="mt-4 text-sm font-bold text-navy-900">{item.className}{item.stream ? ` ${item.stream}` : ""}</h3><p className="mt-1 text-xs text-slate-500">{item.subject} · {item.academicYear}</p></article>)}</div> : <EmptyState title="No teaching assignments yet" text="Your school administrator will assign classes and subjects during school setup." />}</Panel></section>}
    </>
  );
}

function PaymentTable({ payments }: { payments: Array<{ id: string; studentName: string; admissionNumber: string; amount: string; method: string; receiptNumber: string; paidAt: Date }> }) {
  if (!payments.length) return <EmptyState title="No payments recorded" text="Recorded school fee payments will appear here." />;
  return <div className="overflow-x-auto"><table className="w-full min-w-[480px] text-left text-xs"><thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="pb-3 font-semibold">Student</th><th className="pb-3 font-semibold">Receipt</th><th className="pb-3 font-semibold">Date</th><th className="pb-3 text-right font-semibold">Amount</th></tr></thead><tbody>{payments.map((payment) => <tr key={payment.id} className="border-b border-slate-50 last:border-0"><td className="py-3 pr-2"><p className="font-semibold text-slate-800">{payment.studentName}</p><p className="mt-0.5 text-[10px] text-slate-400">{payment.admissionNumber}</p></td><td className="py-3 text-slate-500">{payment.receiptNumber}</td><td className="py-3 text-slate-500">{formatGhanaDate(payment.paidAt)}</td><td className="py-3 text-right font-bold text-navy-900">{formatGhs(payment.amount)}</td></tr>)}</tbody></table></div>;
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return <div className="rounded-xl bg-slate-50 px-4 py-5 text-center"><p className="text-xs font-semibold text-slate-700">{title}</p><p className="mt-1 text-[11px] leading-5 text-slate-500">{text}</p></div>;
}
