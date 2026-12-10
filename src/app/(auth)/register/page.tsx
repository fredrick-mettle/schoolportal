import type { Metadata } from "next";
import { RegisterForm } from "@/components/auth/register-form";
import { RegistrationClosed } from "@/components/auth/registration-closed";
import { planForNewSchools, registrationGate } from "@/server/services/platform-settings";

export const metadata: Metadata = { title: "Register your school" };

/**
 * The gate is read on every request, which is why this page is not allowed to be static.
 *
 * Without `dynamic = "force-dynamic"` Next builds the page once and serves the cached copy,
 * so closing registration would not take effect until the next deploy — and the platform
 * switch is in the database precisely so that it does not need one. Only `next build` catches
 * this: `tsc`, `eslint` and the test suite all pass with a page that serves a stale answer.
 */
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const gate = await registrationGate();
  if (!gate.open) return <RegistrationClosed {...gate.settings} />;
  // Read only once the gate has opened: a school that is being turned away is not told what
  // it would have started on.
  const plan = await planForNewSchools();
  return <RegisterForm notice={gate.settings.notice} plan={plan} />;
}
