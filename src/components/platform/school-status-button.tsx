"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";

export function SchoolStatusButton({ schoolId, currentStatus }: { schoolId: string; currentStatus: "ACTIVE" | "SUSPENDED" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nextStatus = currentStatus === "ACTIVE" ? "SUSPENDED" : "ACTIVE";

  async function updateStatus() {
    const action = nextStatus === "SUSPENDED" ? "suspend" : "activate";
    if (!window.confirm(`Are you sure you want to ${action} this school?`)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/platform/schools/${schoolId}/status`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "Could not update school status.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="flex flex-col items-end gap-1"><button type="button" onClick={updateStatus} disabled={busy} className={buttonClassName(currentStatus === "ACTIVE" ? "secondary" : "primary", "min-h-9 px-3 text-xs")}>
    {busy ? <LoaderCircle size={14} className="animate-spin" /> : currentStatus === "ACTIVE" ? "Suspend" : "Activate"}
  </button>{error && <span className="max-w-40 text-right text-[10px] text-rose-600">{error}</span>}</div>;
}
