import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUpRight, BookOpenCheck, Check, ChevronDown, ClipboardCheck, CreditCard, GraduationCap, MessageCircleMore, ShieldCheck, Sparkles, UsersRound } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";

const features = [
  { icon: UsersRound, title: "Student records, in one place", text: "Keep student profiles, class lists and guardian details organized and easy to find." },
  { icon: CreditCard, title: "Clearer fee tracking", text: "Record school-confirmed payments and follow balances across class invoices." },
  { icon: ClipboardCheck, title: "Attendance without the paper chase", text: "Help teachers mark a class quickly and keep an attendance history for the term." },
  { icon: BookOpenCheck, title: "Assessment marks, clearly graded", text: "Enter class and subject marks, apply your school’s own grade bands, and export an authorized raw-score sheet. Draft term-result previews are available; final reports and publishing are planned." },
  { icon: MessageCircleMore, title: "School-to-home communication", text: "Parent access, announcements and SMS/WhatsApp delivery are planned; no messages are sent by the current app." },
  { icon: ShieldCheck, title: "Private school workspaces", text: "Each school’s records are separated, with access based on the person’s school role." },
];

const questions = [
  { q: "Who is SchoolDesk for?", a: "Private basic schools in Ghana, from nursery and KG through primary and JHS, including administrators, teachers, bursars and parents." },
  { q: "How is pricing calculated?", a: "The platform subscription is designed around active student enrolment, at GH₵2–GH₵5 per student per term. School fee collections remain separate." },
  { q: "Can parents see every student in a school?", a: "No. Parent access is designed to be limited to the children linked to that parent account. Published-results and OTP access are being delivered in later implementation phases." },
  { q: "Do SMS and online payments work without provider credentials?", a: "No. External delivery and payment providers must be configured. SchoolDesk will show a clear unconfigured state rather than pretending a message or payment succeeded." },
];

function DashboardPreview() {
  return (
    <div className="relative mx-auto w-full max-w-[620px]">
      <div className="absolute -inset-5 rounded-[2rem] bg-gradient-to-tr from-blue-200/50 via-white to-teal-100/50 blur-2xl" />
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_28px_80px_rgba(15,35,62,0.17)]">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2.5"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white"><GraduationCap size={17} /></span><div><p className="text-xs font-bold text-slate-800">Adom Academy</p><p className="text-[10px] text-slate-400">School overview · preview</p></div></div>
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider text-amber-700">Illustrative demo</span>
        </div>
        <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
          {[["Students", "328", "#"], ["Present today", "301", "#"], ["Collected", "GH₵ 24.8k", "#"], ["Outstanding", "GH₵ 8.2k", "#"]].map(([label, value], index) => (
            <div key={label} className="rounded-xl border border-slate-100 bg-white p-3">
              <div className={`mb-2 h-1 w-8 rounded-full ${["bg-blue-500", "bg-teal-500", "bg-indigo-400", "bg-amber-400"][index]}`} />
              <p className="text-[10px] text-slate-500">{label}</p><p className="mt-1 text-sm font-bold text-slate-800">{value}</p>
            </div>
          ))}
        </div>
        <div className="grid gap-3 px-4 pb-4 sm:grid-cols-[1.4fr_0.9fr]">
          <div className="rounded-xl border border-slate-100 p-3.5">
            <div className="flex items-center justify-between"><p className="text-[11px] font-bold text-slate-700">Attendance overview</p><span className="text-[9px] text-slate-400">This week</span></div>
            <div className="mt-5 flex h-24 items-end gap-2">
              {[48, 67, 58, 82, 72, 92, 76].map((height, i) => <div key={i} className="flex flex-1 flex-col items-center gap-1"><div className="w-full rounded-t-md bg-gradient-to-t from-blue-600 to-teal-400" style={{ height: `${height}%` }} /><span className="text-[8px] text-slate-400">{["M", "T", "W", "T", "F", "S", "M"][i]}</span></div>)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-100 p-3.5">
            <p className="text-[11px] font-bold text-slate-700">Recent payments</p>
            <div className="mt-3 space-y-3">
              {[["Ama Mensah", "GH₵ 450"], ["Kojo Asare", "GH₵ 300"], ["Esi Owusu", "GH₵ 600"]].map(([name, amount], i) => <div key={name} className="flex items-center justify-between gap-2"><div className="flex min-w-0 items-center gap-2"><span className={`h-6 w-6 shrink-0 rounded-full ${["bg-blue-100", "bg-amber-100", "bg-teal-100"][i]}`} /><span className="truncate text-[9px] font-medium text-slate-600">{name}</span></div><span className="whitespace-nowrap text-[9px] font-bold text-slate-800">{amount}</span></div>)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <main className="overflow-hidden bg-white">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
        <Brand />
        <nav className="hidden items-center gap-7 text-sm font-medium text-slate-600 md:flex" aria-label="Main navigation">
          <a href="#features" className="hover:text-blue-700">Features</a>
          <a href="#how-it-works" className="hover:text-blue-700">How it works</a>
          <a href="#pricing" className="hover:text-blue-700">Pricing</a>
          <a href="#faq" className="hover:text-blue-700">FAQs</a>
        </nav>
        <div className="flex items-center gap-2.5">
          <Link href="/login" className="hidden rounded-xl px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 sm:inline-flex">Log in</Link>
          <Link href="/register" className={buttonClassName("primary", "min-h-10 px-3.5 text-xs sm:px-4 sm:text-sm")}>Get started <ArrowUpRight size={15} /></Link>
        </div>
      </header>

      <section className="relative mx-auto grid max-w-7xl items-center gap-12 px-5 pb-20 pt-12 sm:px-8 sm:pt-16 lg:grid-cols-[0.88fr_1.12fr] lg:gap-8 lg:pb-28 lg:pt-20">
        <div className="absolute -left-64 top-5 h-[32rem] w-[32rem] rounded-full bg-blue-50 blur-3xl" />
        <div className="relative z-10">
          <div className="inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50/70 px-3 py-1.5 text-xs font-semibold text-blue-800"><Sparkles size={14} /> Made for Ghanaian basic schools</div>
          <h1 className="mt-6 max-w-2xl text-4xl font-extrabold leading-[1.12] tracking-tight text-navy-900 sm:text-5xl lg:text-[3.7rem]">Simplify School Management. <span className="text-blue-600">Connect Schools and Parents.</span></h1>
          <p className="mt-5 max-w-xl text-base leading-7 text-slate-600 sm:text-lg sm:leading-8">One clear workspace for student records, fees, attendance and raw assessment marks—so school teams spend less time chasing paper and more time supporting learners.</p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link href="/register" className={buttonClassName("primary", "py-3 text-base")}>Create a school workspace <ArrowRight size={18} /></Link>
            <a href="#features" className={buttonClassName("secondary", "py-3 text-base")}>Explore features <ArrowDown size={17} /></a>
          </div>
          <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-medium text-slate-500">
            <span className="inline-flex items-center gap-1.5"><Check size={14} className="text-teal-600" /> Ghana Cedi ready</span>
            <span className="inline-flex items-center gap-1.5"><Check size={14} className="text-teal-600" /> Works on mobile</span>
            <span className="inline-flex items-center gap-1.5"><Check size={14} className="text-teal-600" /> School-level privacy</span>
          </div>
        </div>
        <div className="relative z-10 lg:pl-3"><DashboardPreview /></div>
      </section>

      <section id="features" className="scroll-mt-20 bg-[#f7f9fc] px-5 py-20 sm:px-8 lg:py-24">
        <div className="mx-auto max-w-7xl">
          <div className="mx-auto max-w-2xl text-center"><p className="eyebrow">Everything connected</p><h2 className="mt-3 text-3xl font-bold tracking-tight text-navy-900 sm:text-4xl">The daily essentials, without the admin overload</h2><p className="mt-4 text-base leading-7 text-slate-600">Built around the routines of school offices, classrooms and families in Ghana.</p></div>
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map(({ icon: Icon, title, text }) => <article key={title} className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-soft"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Icon size={21} /></span><h3 className="mt-5 text-base font-bold text-navy-900">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-600">{text}</p></article>)}
          </div>
        </div>
      </section>

      <section id="how-it-works" className="scroll-mt-20 px-5 py-20 sm:px-8 lg:py-24">
        <div className="mx-auto grid max-w-7xl gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:items-center">
          <div><p className="eyebrow">A practical start</p><h2 className="mt-3 text-3xl font-bold tracking-tight text-navy-900 sm:text-4xl">From school setup to a connected school day</h2><p className="mt-4 text-base leading-7 text-slate-600">Start with the information your team already uses. Add modules as your school is ready.</p><Link href="/register" className={buttonClassName("primary", "mt-7")}>Start your school setup <ArrowRight size={17} /></Link></div>
          <div className="space-y-4">
            {[["01", "Create your school workspace", "Register the school and its administrator with a private tenant workspace."], ["02", "Set up classes and students", "Add the academic year, classes, subjects, staff, students and guardians."], ["03", "Keep school records current", "Record fees, attendance and raw marks; apply school-defined grade bands and export authorized scores. Parent sharing is planned."]].map(([number, title, text]) => <div key={number} className="flex gap-4 rounded-2xl border border-slate-200 bg-white p-5"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-sm font-bold text-white">{number}</span><div><h3 className="font-bold text-navy-900">{title}</h3><p className="mt-1 text-sm leading-6 text-slate-600">{text}</p></div></div>)}
          </div>
        </div>
      </section>

      <section id="pricing" className="scroll-mt-20 bg-navy-900 px-5 py-20 text-white sm:px-8 lg:py-24">
        <div className="mx-auto grid max-w-7xl gap-10 lg:grid-cols-[1fr_0.8fr] lg:items-center">
          <div><p className="text-xs font-bold uppercase tracking-[0.15em] text-teal-300">Straightforward school subscription</p><h2 className="mt-3 max-w-xl text-3xl font-bold tracking-tight sm:text-4xl">A simple per-student, per-term model.</h2><p className="mt-4 max-w-xl text-base leading-7 text-blue-100/75">Choose a platform price from GH₵2 to GH₵5 per active student per term. The default is GH₵3. School fee collections remain separate from your SchoolDesk subscription.</p></div>
          <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-6 sm:p-8"><div className="flex items-end justify-between gap-4"><div><p className="text-sm text-blue-100/75">From</p><p className="mt-1 text-4xl font-extrabold">GH₵2<span className="ml-1 text-base font-medium text-blue-100/70">/ student / term</span></p></div><span className="rounded-full bg-teal-400/15 px-3 py-1.5 text-xs font-bold text-teal-200">Default GH₵3</span></div><div className="my-6 h-px bg-white/10"/><ul className="space-y-3 text-sm text-blue-50/90"><li className="flex gap-2"><Check size={17} className="text-teal-300"/> One free trial term for new schools</li><li className="flex gap-2"><Check size={17} className="text-teal-300"/> Subscription invoiced by active enrolment</li><li className="flex gap-2"><Check size={17} className="text-teal-300"/> School payments tracked separately</li></ul><Link href="/register" className={buttonClassName("primary", "mt-7 w-full bg-teal-500 hover:bg-teal-600")}>Register your school <ArrowRight size={17} /></Link></div>
        </div>
      </section>

      <section className="px-5 py-20 sm:px-8 lg:py-24">
        <div className="mx-auto max-w-6xl rounded-3xl border border-blue-100 bg-gradient-to-br from-blue-50 to-white p-7 sm:p-10 lg:flex lg:items-center lg:justify-between lg:gap-10">
          <div className="max-w-2xl"><p className="eyebrow">A better school-home connection</p><h2 className="mt-3 text-3xl font-bold tracking-tight text-navy-900">Give your school team a little more breathing room.</h2><p className="mt-3 text-sm leading-6 text-slate-600">Register a school workspace and build on the essentials one step at a time.</p></div>
          <Link href="/register" className={buttonClassName("primary", "mt-6 shrink-0 lg:mt-0")}>Get started <ArrowRight size={17} /></Link>
        </div>
      </section>

      <section id="faq" className="scroll-mt-20 bg-[#f7f9fc] px-5 py-20 sm:px-8 lg:py-24">
        <div className="mx-auto max-w-3xl"><div className="text-center"><p className="eyebrow">Good to know</p><h2 className="mt-3 text-3xl font-bold tracking-tight text-navy-900">Frequently asked questions</h2></div><div className="mt-9 space-y-3">{questions.map((item) => <details key={item.q} className="group rounded-xl border border-slate-200 bg-white px-5 py-4"><summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-navy-900">{item.q}<ChevronDown size={18} className="shrink-0 text-slate-400 transition group-open:rotate-180" /></summary><p className="mt-3 pr-8 text-sm leading-6 text-slate-600">{item.a}</p></details>)}</div></div>
      </section>

      <footer id="contact" className="bg-[#0b1d33] px-5 py-12 text-white sm:px-8">
        <div className="mx-auto grid max-w-7xl gap-9 sm:grid-cols-2 lg:grid-cols-4">
          <div><Brand light /><p className="mt-4 max-w-xs text-sm leading-6 text-blue-100/65">School administration and parent communication, designed for Ghanaian basic schools.</p></div>
          <div><p className="text-sm font-bold">Explore</p><div className="mt-4 space-y-2.5 text-sm text-blue-100/70"><a className="block hover:text-white" href="#features">Features</a><a className="block hover:text-white" href="#how-it-works">How it works</a><a className="block hover:text-white" href="#pricing">Pricing</a></div></div>
          <div><p className="text-sm font-bold">Get started</p><div className="mt-4 space-y-2.5 text-sm text-blue-100/70"><Link className="block hover:text-white" href="/register">Register a school</Link><Link className="block hover:text-white" href="/login">School sign in</Link><Link className="block hover:text-white" href="/privacy">Privacy notice</Link></div></div>
          <div><p className="text-sm font-bold">Built for local school routines</p><p className="mt-4 text-sm leading-6 text-blue-100/70">Ghana Cedi · Africa/Accra · Ghanaian phone formats</p><p className="mt-3 text-xs text-blue-100/50">External SMS, WhatsApp and payment services require school configuration.</p></div>
        </div>
        <div className="mx-auto mt-10 flex max-w-7xl flex-col justify-between gap-3 border-t border-white/10 pt-5 text-xs text-blue-100/45 sm:flex-row"><span>© {new Date().getFullYear()} SchoolDesk</span><span>Sample dashboard preview is illustrative, not live school data.</span></div>
      </footer>
    </main>
  );
}
