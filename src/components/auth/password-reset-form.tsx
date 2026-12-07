"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, KeyRound, LoaderCircle, MailQuestion, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";
import type { ResetTokenInspection } from "@/server/services/password-reset";

/**
 * Both halves of password recovery.
 *
 * The wording never claims a message was sent, because on a deployment with no
 * provider configured it was not: the link is recorded for an administrator or the
 * operator to pass on. Saying "check your email" here would be a lie in the
 * default configuration, and the person would wait for something that never
 * arrives.
 */

const REQUEST_ENDPOINT = "/api/auth/password-reset/request";
const CONFIRM_ENDPOINT = "/api/auth/password-reset/confirm";

const DEAD_LINK_MESSAGES: Record<string, string> = {
  expired: "That reset link has expired. Links stop working after an hour — ask for a new one below.",
  used: "That reset link has already been used, or was replaced by a newer one. Ask for a new link below.",
  unknown: "That reset link is not valid on this deployment. Check the address was copied whole, or ask for a new one below.",
};

export function PasswordResetForm({ token, inspection }: { token: string | null; inspection: ResetTokenInspection | null }) {
  const router = useRouter();
  const usableToken = token && inspection?.state === "valid" ? token : null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requested, setRequested] = useState<{ message: string } | null>(null);

  async function onRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const response = await fetch(REQUEST_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!response.ok) {
        setError(result.error || "A reset link could not be issued. Try again.");
        return;
      }
      setRequested({ message: result.message || "If that address has a SchoolDesk account, a reset link has been issued for it." });
      setEmail("");
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function onConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password !== confirmPassword) {
      setError("The new password and confirmation do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(CONFIRM_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: usableToken, password }),
      });
      const result = (await response.json().catch(() => ({}))) as { message?: string; error?: string; redirectTo?: string };
      if (!response.ok) {
        setError(result.error || "Your password could not be reset. Try again.");
        return;
      }
      router.replace(result.redirectTo || "/login?password-updated=1");
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#f5f8fc] px-4 py-8 sm:px-6">
      <div className="w-full max-w-lg">
        <div className="mb-6 flex justify-center"><Brand /></div>
        <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft">
          <div className="bg-navy-900 px-6 py-6 text-white sm:px-8">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-300/10 text-teal-200">
              {usableToken ? <KeyRound size={21} /> : <MailQuestion size={21} />}
            </span>
            <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.14em] text-teal-200">Account recovery</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">{usableToken ? "Choose a new password" : "Reset your password"}</h1>
            <p className="mt-2 text-sm leading-6 text-blue-100/75">
              {usableToken
                ? `This link belongs to ${inspection?.emailHint ?? "your account"} and expires at the time shown. Choosing a new password does not sign you in — you will be sent to the sign-in screen.`
                : "Enter the email address you sign in with. If it has a SchoolDesk account, a reset link will be issued for it."}
            </p>
          </div>

          <div className="space-y-5 p-6 sm:p-8">
            {usableToken ? (
              <form onSubmit={onConfirm} className="space-y-5">
                <div>
                  <label htmlFor="reset-new-password" className="field-label">New password</label>
                  <input
                    id="reset-new-password"
                    type="password"
                    autoComplete="new-password"
                    className="field-control"
                    required
                    minLength={12}
                    maxLength={72}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <p className="mt-1.5 text-[11px] leading-5 text-slate-500">At least 12 characters, and no more than 72 UTF-8 bytes. It cannot be the password this account already uses.</p>
                </div>
                <div>
                  <label htmlFor="reset-confirm-password" className="field-label">Confirm new password</label>
                  <input
                    id="reset-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    className="field-control"
                    required
                    minLength={12}
                    maxLength={72}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                  />
                </div>
                {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
                <button type="submit" disabled={busy} className={buttonClassName("primary", "w-full py-3 text-sm")}>
                  {busy ? <LoaderCircle size={17} className="animate-spin" /> : <ShieldCheck size={17} />}
                  Set new password
                </button>
              </form>
            ) : (
              <>
                {token && inspection && (
                  <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
                    {DEAD_LINK_MESSAGES[inspection.state] ?? DEAD_LINK_MESSAGES.unknown}
                  </p>
                )}
                {requested && (
                  <div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm leading-6 text-teal-900">
                    <p className="font-semibold">{requested.message}</p>
                    <p className="mt-1 text-[11px] leading-5 text-teal-800/80">
                      SchoolDesk sends nothing by itself unless this deployment has a messaging provider connected. If no message
                      arrives, ask your school administrator or the SchoolDesk operator for the link — it is held for them.
                    </p>
                  </div>
                )}
                <form onSubmit={onRequest} className="space-y-5">
                  <div>
                    <label htmlFor="reset-email" className="field-label">Email address</label>
                    <input
                      id="reset-email"
                      type="email"
                      autoComplete="email"
                      className="field-control"
                      required
                      maxLength={254}
                      placeholder="you@school.edu.gh"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </div>
                  {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
                  <button type="submit" disabled={busy} className={buttonClassName("primary", "w-full py-3 text-sm")}>
                    {busy ? <LoaderCircle size={17} className="animate-spin" /> : <MailQuestion size={17} />}
                    Request a reset link
                  </button>
                </form>
              </>
            )}

            <button type="button" onClick={() => router.push("/login")} className={buttonClassName("ghost", "w-full py-2 text-xs")}>
              <ArrowLeft size={14} /> Back to sign in
            </button>
            <p className="text-center text-[11px] leading-5 text-slate-400">
              A reset link works once and expires after an hour. Requesting a new one cancels the last.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
