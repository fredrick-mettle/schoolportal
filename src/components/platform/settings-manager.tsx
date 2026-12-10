"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, LoaderCircle, Radio, Save, Settings2, ShieldCheck } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { PLATFORM_SETTING_HELP, type PlatformSettingsView } from "@/server/services/subscriptions";

/**
 * The four things an operator can change while the product runs, and a read-only account of
 * what this deployment is configured to do.
 *
 * The split matters and the screen keeps it visible. A setting is a row: closing public
 * registration takes effect on the next request, with no rebuild and no redeploy, which is
 * the only reason it is here rather than in the environment. An environment variable is
 * baked in when the deployment is built, so the panel below *reports* those and offers no
 * control that would pretend otherwise — and reports whether a provider exists at all, never
 * a key, a secret or a connection string, because the answer to "are messages actually going
 * out?" is a yes or a no and does not need a credential to give it.
 */

function Fact({ label, value, tone }: { label: string; value: string; tone: "ok" | "warn" | "flat" }) {
  const tones = {
    ok: "text-teal-700",
    warn: "text-amber-700",
    flat: "text-slate-500",
  } as const;
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-slate-50 py-1.5 last:border-0">
      <span className="text-[11px] text-slate-500">{label}</span>
      <span className={`text-[11px] font-bold ${tones[tone]}`}>{value}</span>
    </div>
  );
}

export function SettingsManager({ settings: initialSettings }: { settings: PlatformSettingsView }) {
  const router = useRouter();
  const [settings, setSettings] = useState<PlatformSettingsView>(initialSettings);
  const [form, setForm] = useState<Record<string, string>>({
    REGISTRATION_OPEN: initialSettings.registrationOpen ? "true" : "false",
    REGISTRATION_NOTICE: initialSettings.notice,
    SUPPORT_EMAIL: initialSettings.supportEmail,
    SUPPORT_PHONE: initialSettings.supportPhone,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/platform/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const result = (await response.json().catch(() => null)) as
        | { message?: string; error?: string; settings?: PlatformSettingsView }
        | null;
      if (!response.ok || !result?.message) {
        setError(result?.error ?? `The request failed with status ${response.status}. Nothing was changed.`);
        return;
      }
      setMessage(result.message);
      if (result.settings) {
        setSettings(result.settings);
        setForm({
          REGISTRATION_OPEN: result.settings.registrationOpen ? "true" : "false",
          REGISTRATION_NOTICE: result.settings.notice,
          SUPPORT_EMAIL: result.settings.supportEmail,
          SUPPORT_PHONE: result.settings.supportPhone,
        });
      }
      router.refresh();
    } catch {
      setError("The network did not answer, so nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  const help = Object.fromEntries(settings.rows.map((row) => [row.key, row]));
  const deployment = settings.deployment;
  const savedAt = settings.rows.filter((row) => row.storedAtLabel).map((row) => row.storedAtLabel as string).sort().pop() ?? null;
  const savedBy = settings.rows.find((row) => row.updatedBy)?.updatedBy ?? null;

  return (
    <div>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="eyebrow">Platform control</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">Settings</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-500">
            What this platform does when a school it has never met asks to join, and who that school can reach when the answer is no. These
            four are stored in the database, so they change while the product runs.
          </p>
        </div>
        <div className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
          <Settings2 size={15} /> Super Admin only
        </div>
      </div>

      {!settings.openValueRecognised && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span>
            The stored registration value (“{settings.storedOpenValue}”) is not one this screen writes, so it is being read as open. Save the
            form to replace it with a plain true or false.
          </span>
        </p>
      )}

      {message && (
        <p className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-xs font-semibold text-teal-800">{message}</p>
      )}
      {error && <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">{error}</p>}

      <section className="mt-5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-navy-900">Registration and support</h2>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${
              settings.registrationOpen ? "bg-teal-50 text-teal-700" : "bg-rose-50 text-rose-700"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${settings.registrationOpen ? "bg-teal-500" : "bg-rose-500"}`} />
            {settings.registrationOpen ? "Registration open" : "Registration closed"}
          </span>
        </div>

        <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={save}>
          <label className="block">
            <span className="field-label">Public registration</span>
            <select
              className="field-control"
              value={form.REGISTRATION_OPEN}
              disabled={busy}
              onChange={(event) => setForm({ ...form, REGISTRATION_OPEN: event.target.value })}
            >
              <option value="true">Open — a school can register itself</option>
              <option value="false">Closed — the form is replaced by a panel</option>
            </select>
            <span className="mt-1 block text-[11px] leading-5 text-slate-400">{help.REGISTRATION_OPEN?.help ?? PLATFORM_SETTING_HELP.REGISTRATION_OPEN}</span>
          </label>

          <label className="block">
            <span className="field-label">Support phone</span>
            <input
              className="field-control"
              value={form.SUPPORT_PHONE}
              disabled={busy}
              inputMode="tel"
              maxLength={24}
              onChange={(event) => setForm({ ...form, SUPPORT_PHONE: event.target.value })}
              placeholder="0302 000 000"
            />
            <span className="mt-1 block text-[11px] leading-5 text-slate-400">
              {help.SUPPORT_PHONE?.help ?? PLATFORM_SETTING_HELP.SUPPORT_PHONE} Stored as{" "}
              {settings.supportPhone ? settings.supportPhone : "nothing yet"}.
            </span>
          </label>

          <label className="block sm:col-span-2">
            <span className="field-label">Support email</span>
            <input
              className="field-control"
              value={form.SUPPORT_EMAIL}
              disabled={busy}
              inputMode="email"
              maxLength={254}
              onChange={(event) => setForm({ ...form, SUPPORT_EMAIL: event.target.value })}
              placeholder="support@example.com"
            />
            <span className="mt-1 block text-[11px] leading-5 text-slate-400">{help.SUPPORT_EMAIL?.help ?? PLATFORM_SETTING_HELP.SUPPORT_EMAIL}</span>
          </label>

          <label className="block sm:col-span-2">
            <span className="field-label">Notice on the registration screen</span>
            <input
              className="field-control"
              value={form.REGISTRATION_NOTICE}
              disabled={busy}
              maxLength={300}
              onChange={(event) => setForm({ ...form, REGISTRATION_NOTICE: event.target.value })}
              placeholder="Onboarding schools in Greater Accra first; have your school code ready."
            />
            <span className="mt-1 block text-[11px] leading-5 text-slate-400">
              {help.REGISTRATION_NOTICE?.help ?? PLATFORM_SETTING_HELP.REGISTRATION_NOTICE}
            </span>
          </label>

          <div className="flex items-center gap-3 sm:col-span-2">
            <button type="submit" disabled={busy} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>
              {busy ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />} Save these settings
            </button>
            <span className="text-[11px] text-slate-400">
              {savedAt ? `Last saved ${savedAt}${savedBy ? ` by ${savedBy}` : ""}.` : "Nothing has been saved yet: every value is still its default."}
            </span>
          </div>
        </form>

        <p className="mt-4 border-t border-slate-100 pt-3 text-[11px] leading-5 text-slate-400">
          {settings.supportLine
            ? `A school that is turned away is told to ${settings.supportLine}.`
            : "No support contact is stored, so a school that is turned away is told only that registration is closed. An address or a number is worth having before the first refusal."}
        </p>
      </section>

      <section className="mt-5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2">
          <ShieldCheck size={16} className="text-slate-400" />
          <h2 className="text-sm font-bold text-navy-900">How this deployment is configured</h2>
        </div>
        <p className="mt-1 text-[11px] leading-5 text-slate-400">
          Read from the environment, not editable here: these are set when the deployment is built, and changing one means redeploying. Only
          whether something is configured is shown — never a key, a secret or a connection string.
        </p>
        <div className="mt-3 grid gap-x-8 sm:grid-cols-2">
          <Fact
            label="Outbound messages"
            value={deployment.notificationProvider === "webhook" ? `Signed webhook${deployment.webhookSigned ? "" : " (unsigned)"}` : "Recorded, never sent"}
            tone={deployment.notificationProvider === "webhook" ? "ok" : "warn"}
          />
          <Fact
            label="Password reset links"
            value={deployment.passwordResetBaseUrl ? "Absolute, from a configured base" : "Root-relative on purpose"}
            tone={deployment.passwordResetBaseUrl ? "ok" : "flat"}
          />
          <Fact label="SMS provider" value={deployment.smsProvider ? "Connected" : "None"} tone={deployment.smsProvider ? "ok" : "warn"} />
          <Fact label="WhatsApp" value={deployment.whatsappConfigured ? "Connected" : "None"} tone={deployment.whatsappConfigured ? "ok" : "warn"} />
          <Fact
            label="Payment provider"
            value={deployment.paymentProvider ? "Connected" : "None — nothing is charged"}
            tone={deployment.paymentProvider ? "ok" : "warn"}
          />
          <Fact
            label="Pupil photos and files"
            value={deployment.storageProvider === "database" ? "Stored in the database" : "External storage"}
            tone={deployment.storageProvider === "database" ? "flat" : "ok"}
          />
          <Fact label="Demo seeding" value={deployment.demoSeedArmed ? "Armed — local only" : "Off"} tone={deployment.demoSeedArmed ? "warn" : "ok"} />
          <Fact label="Sign-in base URL" value={deployment.authUrl ? "Set" : "Not set"} tone={deployment.authUrl ? "ok" : "warn"} />
        </div>
        <p className="mt-3 flex items-start gap-2 border-t border-slate-100 pt-3 text-[11px] leading-5 text-slate-500">
          <Radio size={14} className="mt-0.5 shrink-0 text-slate-400" />
          <span>
            Where a provider is missing, SchoolDesk writes the message down instead of sending it, and the recorded-messages console is where
            an operator hands it to a person. Nothing on this screen changes that: it reports it.
          </span>
        </p>
      </section>
    </div>
  );
}
