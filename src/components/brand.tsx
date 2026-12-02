import Link from "next/link";
import { GraduationCap } from "lucide-react";

export function Brand({ light = false, href = "/" }: { light?: boolean; href?: string }) {
  return (
    <Link href={href} aria-label="SchoolDesk home" className="inline-flex items-center gap-2.5">
      <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${light ? "bg-white/10 text-white" : "bg-blue-600 text-white"}`}>
        <GraduationCap size={22} strokeWidth={2.2} aria-hidden="true" />
      </span>
      <span className={`text-lg font-extrabold tracking-tight ${light ? "text-white" : "text-navy-900"}`}>
        School<span className={light ? "text-teal-300" : "text-blue-600"}>Desk</span>
      </span>
    </Link>
  );
}
