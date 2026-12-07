"use client";

import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { ArrowRight, Eye, EyeOff, LoaderCircle, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";

export function LoginForm({ initialSchoolCode = "", passwordUpdated = false }: { initialSchoolCode?: string; passwordUpdated?: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [schoolCode, setSchoolCode] = useState(initialSchoolCode);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice] = useState(passwordUpdated ? "Password changed. Sign in with your new password." : "");


  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await signIn("credentials", {
      email,
      password,
      schoolCode,
      redirect: false,
    });
    setBusy(false);
    if (result?.error) {
      setError("We could not sign you in. Check your details and school code, or try again later.");
      return;
    }
    router.replace("/dashboard");
    router.refresh();
  }

  return (
    <main className="min-h-screen bg-[#f5f8fc]">
      <div className="grid min-h-screen lg:grid-cols-[1fr_0.92fr]">
        <section className="relative hidden overflow-hidden bg-navy-900 p-12 text-white lg:flex lg:flex-col lg:justify-between xl:p-16">
          <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full border border-white/10" />
          <div className="absolute -right-6 top-20 h-72 w-72 rounded-full border border-white/10" />
          <div className="absolute -bottom-36 -left-28 h-[28rem] w-[28rem] rounded-full bg-blue-600/20 blur-3xl" />
          <Brand light />
          <div className="relative z-10 max-w-xl">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-blue-100">
              <ShieldCheck size={15} /> Built for Ghanaian schools
            </span>
            <h1 className="mt-7 text-4xl font-bold leading-tight tracking-tight xl:text-5xl">Your school day, a little more organized.</h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-blue-100/80">
              Keep school administration, fees, attendance and parent communication moving from one secure workspace.
            </p>
            <div className="mt-10 grid max-w-lg grid-cols-3 gap-3">
              {["One school workspace", "Ghana Cedi ready", "Mobile friendly"].map((item) => (
                <div key={item} className="rounded-xl border border-white/10 bg-white/[0.06] p-3 text-xs leading-5 text-blue-50">
                  {item}
                </div>
              ))}
            </div>
          </div>
          <p className="relative z-10 text-xs text-blue-100/55">Private school information stays scoped to its school and authorized users.</p>
        </section>

        <section className="flex min-h-screen flex-col px-5 py-7 sm:px-10 lg:px-14 xl:px-20">
          <div className="lg:hidden"><Brand /></div>
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
            <div className="mb-8">
              <p className="eyebrow">Welcome back</p>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Sign in to SchoolDesk</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">Use your school staff account. Parents will use phone OTP when the parent portal is enabled.</p>
            </div>

            <form onSubmit={onSubmit} className="space-y-5">
              <div>
                <label className="field-label" htmlFor="login-email">Email address</label>
                <input className="field-control" id="login-email" type="email" autoComplete="username" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@school.com" />
              </div>
              <div>
                <label className="field-label" htmlFor="login-password">Password</label>
                <div className="relative">
                  <input className="field-control pr-12" id="login-password" type={showPassword ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" />
                  <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="school-code">School code <span className="font-normal text-slate-400">(only if you belong to more than one school)</span></label>
                <input className="field-control" id="school-code" type="text" autoComplete="organization" value={schoolCode} onChange={(event) => setSchoolCode(event.target.value)} placeholder="e.g. adom-academy-a1b2" />
              </div>

              {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
              {notice && <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">{notice}</p>}

              <button type="submit" disabled={busy} className={buttonClassName("primary", "w-full py-3 text-base")}>
                {busy ? <LoaderCircle size={18} className="animate-spin" /> : <>Sign in <ArrowRight size={17} /></>}
              </button>
              <div className="text-center text-xs">
                <a href="/reset-password" className="font-semibold text-blue-700 hover:text-blue-800">Forgot your password?</a>
              </div>
              <p className="text-center text-xs leading-5 text-slate-400">Sign-in attempts are rate-limited. Contact your school administrator if your account is locked.</p>
            </form>

            <div className="mt-8 border-t border-slate-200 pt-6 text-center text-sm text-slate-500">
              Registering a school? <a href="/register" className="font-semibold text-blue-700 hover:text-blue-800">Create a school workspace</a>
            </div>
          </div>
          <p className="text-center text-xs text-slate-400">© {new Date().getFullYear()} SchoolDesk · Made for Ghanaian schools</p>
        </section>
      </div>
    </main>
  );
}
