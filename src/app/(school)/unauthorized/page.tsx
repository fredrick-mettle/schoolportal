import Link from "next/link";
import { ShieldAlert } from "lucide-react";

export default function UnauthorizedPage() {
  return <main className="grid min-h-screen place-items-center bg-[#f7f9fc] px-5"><div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-soft"><span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600"><ShieldAlert size={22} /></span><h1 className="mt-4 text-xl font-bold text-navy-900">Access not available</h1><p className="mt-2 text-sm leading-6 text-slate-500">Your account does not have permission to view this area. Contact your school administrator if you think this is a mistake.</p><Link href="/dashboard" className="mt-5 inline-flex rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white">Return to overview</Link></div></main>;
}
