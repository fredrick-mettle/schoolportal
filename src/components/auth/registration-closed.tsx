import Link from "next/link";
import { ArrowLeft, CalendarClock, Mail, PhoneCall } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClassName } from "@/components/ui/button";
import type { PublicPlatformSettings } from "@/server/services/subscriptions";

/**
 * What a school sees when the platform is not registering.
 *
 * This replaces the form rather than sitting above it, for one reason: a form that is still
 * on the screen is a form somebody will fill in, and a school that spends ten minutes on it
 * only to be refused has been given the wrong answer at the worst moment. The refusal comes
 * first, and it comes with a way to reach a person — the support contact is exactly what
 * makes "closed" an answer rather than a dead end.
 *
 * The notice is the platform's own sentence, quoted as stored, so whoever closed registration
 * is the one explaining why. Nothing here is invented: with no notice stored, the panel says
 * only that registration is closed.
 */
export function RegistrationClosed({ notice, supportEmail, supportPhone, supportLine }: PublicPlatformSettings) {
  return (
    <main className="min-h-screen bg-[#f5f8fc] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl">
        <div className="flex items-center justify-between">
          <Brand />
          <Link href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-navy-900">
            <ArrowLeft size={16} /> Back to home
          </Link>
        </div>

        <div className="mx-auto mt-10 max-w-2xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft">
          <div className="bg-navy-900 px-8 py-9 text-white">
            <span className="inline-flex rounded-full bg-teal-400/15 px-3 py-1.5 text-xs font-bold text-teal-200">Registration closed</span>
            <h1 className="mt-5 text-3xl font-bold leading-tight">Registration is closed</h1>
            <p className="mt-3 text-sm leading-6 text-blue-100/80">
              SchoolDesk is not opening new school workspaces at the moment. Nothing you have typed has been lost, and no account was created.
            </p>
          </div>

          <div className="px-8 py-7">
            {notice && (
              <div className="rounded-2xl border border-blue-100 bg-blue-50/70 px-4 py-3">
                <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-blue-700">
                  <CalendarClock size={14} /> From the platform team
                </p>
                <p className="mt-1.5 text-sm leading-6 text-slate-700">{notice}</p>
              </div>
            )}

            {supportLine ? (
              <div className="mt-5">
                <h2 className="text-sm font-bold text-navy-900">To be added by hand</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  The platform team creates workspaces itself while registration is closed. Have your school name, the headteacher&apos;s full
                  name, an email address and a Ghana phone number ready.
                </p>
                <div className="mt-3 flex flex-wrap gap-3">
                  {supportPhone && (
                    <a
                      href={`tel:${supportPhone}`}
                      className={buttonClassName("primary", "min-h-10 px-4 text-xs")}
                    >
                      <PhoneCall size={14} /> {supportPhone}
                    </a>
                  )}
                  {supportEmail && (
                    <a
                      href={`mailto:${supportEmail}?subject=${encodeURIComponent("Request a SchoolDesk workspace")}`}
                      className={buttonClassName("secondary", "min-h-10 px-4 text-xs")}
                    >
                      <Mail size={14} /> {supportEmail}
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-500">
                No support contact has been published on this platform yet. If your school already has a workspace, sign in with the email
                address and school code you were given.
              </p>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-5">
              <Link href="/login" className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>
                Sign in to a school that already exists
              </Link>
              <Link href="/" className={buttonClassName("ghost", "min-h-10 px-3 text-xs")}>
                Back to home
              </Link>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
