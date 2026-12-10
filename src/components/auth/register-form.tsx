"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CalendarClock, LoaderCircle, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";

/**
 * The plan a school that registers is put on, quoted on the form before it is filled in.
 *
 * Saying it up front is the honest half of a trial: a school that discovers its limits after
 * registering, at the moment it tries to add its 601st pupil, learns about the plan as a
 * refusal rather than as a term. It is also why the number is here rather than in the reply.
 */
export type RegisterPlan = { name: string; trialDays: number; pupilLimit: number };

export function RegisterForm({ notice, plan }: { notice?: string | null; plan?: RegisterPlan | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ schoolName: "", adminName: "", email: "", phone: "", password: "", privacyAccepted: false });

  function update(field: keyof typeof form, value: string | boolean) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/schools/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "Registration could not be completed.");
        setBusy(false);
        return;
      }
      router.push(`/login?school=${encodeURIComponent(result.schoolCode)}`);
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#f5f8fc] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl">
        <div className="flex items-center justify-between">
          <Brand />
          <Link href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-navy-900"><ArrowLeft size={16} /> Back to home</Link>
        </div>
        <div className="mx-auto mt-10 grid max-w-5xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft lg:grid-cols-[0.8fr_1.2fr]">
          <aside className="hidden bg-navy-900 p-10 text-white lg:flex lg:flex-col lg:justify-between">
            <div>
              <span className="inline-flex rounded-full bg-teal-400/15 px-3 py-1.5 text-xs font-bold text-teal-200">Start with the essentials</span>
              <h1 className="mt-6 text-3xl font-bold leading-tight">A calmer way to run your school.</h1>
              <p className="mt-4 text-sm leading-6 text-blue-100/75">Create a secure workspace for your school. Add classes, students and staff as you get started.</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.06] p-5">
              <div className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={18} className="text-teal-300" /> School data is kept separate</div>
              <p className="mt-2 text-xs leading-5 text-blue-100/70">Registration creates a school administrator account. Super Admin access cannot be self-assigned.</p>
              {plan && <p className="mt-2 text-xs leading-5 text-blue-100/70">Your workspace opens on the {plan.name} plan for {plan.trialDays} days, with room for {plan.pupilLimit.toLocaleString("en-GH")} pupils.</p>}
            </div>
          </aside>
          <section className="p-6 sm:p-10">
            <p className="eyebrow">School registration</p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-navy-900">Create your workspace</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">Use a school administrator email and a Ghana phone number. Passwords must be at least 12 characters.</p>
            {notice && (
              <div className="mt-4 rounded-2xl border border-blue-100 bg-blue-50/70 px-4 py-3">
                <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-blue-700"><CalendarClock size={14} /> From the platform team</p>
                <p className="mt-1.5 text-sm leading-6 text-slate-700">{notice}</p>
              </div>
            )}
            {plan && <p className="mt-4 text-xs leading-5 text-slate-500">You will start on <span className="font-bold text-slate-700">{plan.name}</span> for {plan.trialDays} days. Nothing is charged here; no card details are asked for at any point.</p>}

            <form onSubmit={onSubmit} className="mt-7 grid gap-5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="school-name">School name</label>
                <input id="school-name" className="field-control" required minLength={2} maxLength={120} autoComplete="organization" value={form.schoolName} onChange={(e) => update("schoolName", e.target.value)} placeholder="e.g. Adom Academy" />
              </div>
              <div>
                <label className="field-label" htmlFor="admin-name">Administrator full name</label>
                <input id="admin-name" className="field-control" required minLength={2} maxLength={120} autoComplete="name" value={form.adminName} onChange={(e) => update("adminName", e.target.value)} placeholder="Your name" />
              </div>
              <div>
                <label className="field-label" htmlFor="admin-phone">Phone number</label>
                <input id="admin-phone" className="field-control" required inputMode="tel" autoComplete="tel" value={form.phone} onChange={(e) => update("phone", e.target.value)} placeholder="024 123 4567" />
              </div>
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="admin-email">Email address</label>
                <input id="admin-email" className="field-control" type="email" required maxLength={254} autoComplete="email" value={form.email} onChange={(e) => update("email", e.target.value)} placeholder="headteacher@school.com" />
              </div>
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="admin-password">Create password</label>
                <input id="admin-password" className="field-control" type="password" required minLength={12} maxLength={72} autoComplete="new-password" value={form.password} onChange={(e) => update("password", e.target.value)} placeholder="At least 12 characters" />
              </div>
              <label className="sm:col-span-2 flex items-start gap-3 text-sm leading-5 text-slate-600">
                <input type="checkbox" required checked={form.privacyAccepted} onChange={(e) => update("privacyAccepted", e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                <span>I confirm I am authorized to register this school and accept the <a href="/privacy" className="font-semibold text-blue-700 underline underline-offset-2">privacy notice</a> for the information entered.</span>
              </label>
              {error && <p role="alert" className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
              <div className="sm:col-span-2">
                <button type="submit" disabled={busy} className={buttonClassName("primary", "w-full py-3 text-base")}>
                  {busy ? <LoaderCircle size={18} className="animate-spin" /> : <>Create school workspace <ArrowRight size={17} /></>}
                </button>
                <p className="mt-3 text-center text-xs leading-5 text-slate-400">Your password is securely hashed. Never reuse a password from another account.</p>
              </div>
            </form>
          </section>
        </div>
        <p className="mt-6 text-center text-xs text-slate-400">Already have an account? <Link href="/login" className="font-semibold text-blue-700">Sign in</Link></p>
      </div>
    </main>
  );
}
