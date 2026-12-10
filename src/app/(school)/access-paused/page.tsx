import { Mail, PhoneCall } from "lucide-react";
import { signOut } from "@/lib/auth";
import { buttonClassName } from "@/components/ui/button";
import { publicPlatformSettings } from "@/server/services/platform-settings";

export const dynamic = "force-dynamic";

/**
 * What a school's staff see when the platform has paused their workspace.
 *
 * Paused is not deleted, and the screen says so: the fear this page has to answer is not
 * "what do I do now" but "have we lost the register, the marks, the invoices". Nobody here
 * can fix the pause — it is the platform's decision, recorded in `School.status` — so the
 * useful thing the page can do is name the person who can, using the contact the platform
 * itself publishes rather than a support address written into this file.
 *
 * Read at request time, which is why the page is not allowed to be static: the support
 * contact is a row, and a cached copy would keep pointing at whoever answered the phone when
 * this page was built.
 */
export default async function AccessPausedPage() {
  const settings = await publicPlatformSettings();
  return (
    <main className="grid min-h-screen place-items-center bg-[#f7f9fc] px-5 py-10">
      <div className="max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-soft">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-2xl font-bold text-amber-700">!</span>
        <h1 className="mt-4 text-xl font-bold text-navy-900">School access is paused</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          The platform team has paused this school workspace, so nothing can be added or changed in it while the pause is on. Your sign-in
          still works, and you can still read what is already here.
        </p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          Nothing has been deleted. Pupils, marks, invoices, attendance and messages are all still stored against this school and come back
          the moment the workspace is reopened.
        </p>

        <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-left">
          <h2 className="text-xs font-bold text-navy-900">To have it reopened</h2>
          {settings.supportLine ? (
            <p className="mt-1 text-xs leading-5 text-slate-500">{settings.supportLine}. Have your school name and school code ready.</p>
          ) : (
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Contact the SchoolDesk administrator. No support contact has been published on this platform yet, so use whoever onboarded your
              school.
            </p>
          )}
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {settings.supportPhone && (
              <a href={`tel:${settings.supportPhone}`} className={buttonClassName("primary", "min-h-9 px-3 text-xs")}>
                <PhoneCall size={14} /> {settings.supportPhone}
              </a>
            )}
            {settings.supportEmail && (
              <a
                href={`mailto:${settings.supportEmail}?subject=${encodeURIComponent("School workspace paused")}`}
                className={buttonClassName("secondary", "min-h-9 px-3 text-xs")}
              >
                <Mail size={14} /> {settings.supportEmail}
              </a>
            )}
          </div>
        </div>

        <form
          action={async () => {
            "use server";
            await signOut({ redirectTo: "/login" });
          }}
          className="mt-5"
        >
          <button className={buttonClassName("ghost", "min-h-10 px-4 text-sm")}>Sign out</button>
        </form>
      </div>
    </main>
  );
}
