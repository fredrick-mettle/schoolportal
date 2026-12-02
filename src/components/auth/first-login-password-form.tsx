"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { signOut } from "next-auth/react";
import { KeyRound, LoaderCircle, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";

export function FirstLoginPasswordForm() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (newPassword !== confirmPassword) {
      setError("The new password and confirmation do not match.");
      return;
    }
    if (currentPassword === newPassword) {
      setError("Choose a new password that is different from the initial password.");
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/account/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        setError(result.error || "Your password could not be changed. Try again.");
        setBusy(false);
        return;
      }
      await signOut({ callbackUrl: "/login?password-updated=1" });
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#f5f8fc] px-4 py-8 sm:px-6">
      <div className="w-full max-w-lg">
        <div className="mb-6 flex justify-center"><Brand /></div>
        <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft">
          <div className="bg-navy-900 px-6 py-6 text-white sm:px-8">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-300/10 text-teal-200"><KeyRound size={21} /></span>
            <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.14em] text-teal-200">First sign-in security</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">Choose your own password</h1>
            <p className="mt-2 text-sm leading-6 text-blue-100/75">Your school administrator created your account. Before opening SchoolDesk, replace the initial password with one only you know.</p>
          </div>
          <form onSubmit={onSubmit} className="space-y-5 p-6 sm:p-8">
            <div>
              <label htmlFor="current-password" className="field-label">Initial password</label>
              <input id="current-password" type="password" autoComplete="current-password" className="field-control" required maxLength={72} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
            </div>
            <div>
              <label htmlFor="new-password" className="field-label">New password</label>
              <input id="new-password" type="password" autoComplete="new-password" className="field-control" required minLength={12} maxLength={72} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
              <p className="mt-1.5 text-[11px] leading-5 text-slate-500">Use at least 12 characters. Passwords are limited to 72 UTF-8 bytes.</p>
            </div>
            <div>
              <label htmlFor="confirm-password" className="field-label">Confirm new password</label>
              <input id="confirm-password" type="password" autoComplete="new-password" className="field-control" required minLength={12} maxLength={72} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
            </div>
            {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
            <button type="submit" disabled={busy} className={buttonClassName("primary", "w-full py-3 text-sm")}>
              {busy ? <LoaderCircle size={17} className="animate-spin" /> : <ShieldCheck size={17} />}
              Set password and continue
            </button>
            <p className="text-center text-[11px] leading-5 text-slate-400">You will be signed out after this change. Sign in again with your new password.</p>
          </form>
        </section>
      </div>
    </main>
  );
}
