"use client";

import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  BadgePercent,
  CheckCircle2,
  Download,
  FileText,
  LoaderCircle,
  Plus,
  ReceiptText,
  Search,
  ShieldCheck,
  Trash2,
  Undo2,
  Wallet,
} from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { formatGhanaDate, formatGhs } from "@/lib/format";
import { ghsCentsToDecimal, parseGhsCents } from "@/lib/money";
import type { FeeManagementData } from "@/server/services/fees";

type InvoiceData = FeeManagementData["invoices"][number];
type FeeItemDraft = { key: string; name: string; amount: string; isOptional: boolean };
type ActionResult = { error?: string; message?: string; structureId?: string; invoices?: InvoiceData[]; totalInvoices?: number };
type Mutation = Record<string, unknown>;

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return <div><label htmlFor={htmlFor} className="field-label">{label}</label>{children}{hint && <p className="mt-1 text-[10px] leading-4 text-slate-500">{hint}</p>}</div>;
}

function newItem(key: string): FeeItemDraft {
  return { key, name: "", amount: "", isOptional: false };
}

function balanceCents(invoice: InvoiceData) {
  const balance = parseGhsCents(invoice.totalAmount) - parseGhsCents(invoice.discountAmount) - parseGhsCents(invoice.amountPaid);
  return balance > 0n ? balance : 0n;
}

function InvoiceStatus({ status }: { status: string }) {
  const style = status === "PAID" ? "bg-teal-50 text-teal-700" : status === "PARTIAL" ? "bg-amber-50 text-amber-800" : status === "VOID" ? "bg-slate-100 text-slate-500" : "bg-blue-50 text-blue-700";
  const label = status === "PARTIAL" ? "Part paid" : status.charAt(0) + status.slice(1).toLowerCase();
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[9px] font-bold ${style}`}>{label}</span>;
}

export function FeeManager({ data }: { data: FeeManagementData }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedStructureId, setSelectedStructureId] = useState("");
  const [structureForm, setStructureForm] = useState({
    classId: data.classes.find((schoolClass) => schoolClass.isActive)?.id ?? "",
    termId: data.terms.find((term) => term.status === "ACTIVE" && term.academicYearStatus !== "COMPLETED")?.id ?? data.terms.find((term) => term.status === "PLANNED" && term.academicYearStatus !== "COMPLETED")?.id ?? "",
    name: "",
    items: [newItem("fee-item-0")],
  });
  const [invoiceQuery, setInvoiceQuery] = useState("");
  const [searchedInvoices, setSearchedInvoices] = useState<{ invoices: InvoiceData[]; totalInvoices: number } | null>(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [paymentProvider, setPaymentProvider] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentNote, setPaymentNote] = useState("");
  const [paymentRequestId, setPaymentRequestId] = useState("");
  const [discountInvoiceId, setDiscountInvoiceId] = useState("");
  const [discountAmount, setDiscountAmount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [reversalPaymentId, setReversalPaymentId] = useState("");
  const [reversalReason, setReversalReason] = useState("");

  const selectedStructure = data.feeStructures.find((structure) => structure.id === selectedStructureId);
  const canDefineFees = data.classes.some((schoolClass) => schoolClass.isActive) && data.terms.some((term) => term.status !== "COMPLETED" && term.academicYearStatus !== "COMPLETED");
  const structureLocked = Boolean(selectedStructure && (selectedStructure.invoiceCount > 0 || selectedStructure.termStatus === "COMPLETED" || selectedStructure.academicYearStatus === "COMPLETED"));
  const visibleInvoices = searchedInvoices?.invoices ?? data.invoices;
  const visibleInvoiceTotal = searchedInvoices?.totalInvoices ?? data.totalInvoiceCount;
  const payableInvoices = visibleInvoices.filter((invoice) => (invoice.status === "UNPAID" || invoice.status === "PARTIAL") && balanceCents(invoice) > 0n);
  const selectedInvoice = payableInvoices.find((invoice) => invoice.id === selectedInvoiceId) ?? payableInvoices[0];
  const selectedBalance = selectedInvoice ? balanceCents(selectedInvoice) : 0n;
  const discountCandidates = visibleInvoices.filter((invoice) => invoice.status !== "VOID");
  const discountInvoice = discountCandidates.find((invoice) => invoice.id === discountInvoiceId) ?? discountCandidates[0];
  const reversalPayment = data.recentPayments.find((payment) => payment.id === reversalPaymentId) ?? data.recentPayments.find((payment) => payment.status === "RECORDED");

  async function post(payload: Mutation): Promise<ActionResult | null> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/fees", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({})) as ActionResult;
      if (!response.ok) {
        setError(result.error || "The fee request could not be completed.");
        return null;
      }
      setNotice(result.message || "Fee record saved.");
      setSearchedInvoices(null);
      setInvoiceQuery("");
      router.refresh();
      return result;
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  function chooseStructure(value: string) {
    setSelectedStructureId(value);
    const structure = data.feeStructures.find((candidate) => candidate.id === value);
    if (!structure) {
      setStructureForm({
        classId: data.classes.find((schoolClass) => schoolClass.isActive)?.id ?? "",
        termId: data.terms.find((term) => term.status === "ACTIVE" && term.academicYearStatus !== "COMPLETED")?.id ?? data.terms.find((term) => term.status === "PLANNED" && term.academicYearStatus !== "COMPLETED")?.id ?? "",
        name: "",
        items: [newItem("fee-item-0")],
      });
      return;
    }
    setStructureForm({
      classId: structure.classId,
      termId: structure.termId,
      name: structure.name,
      items: structure.items.map((item) => ({ key: item.id, name: item.name, amount: item.amount, isOptional: item.isOptional })),
    });
  }

  async function saveStructure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const feeItems = structureForm.items.map(({ name, amount, isOptional }) => ({ name, amount, isOptional }));
    const result = await post(selectedStructureId
      ? { action: "update-fee-structure", structureId: selectedStructureId, name: structureForm.name, items: feeItems }
      : { action: "create-fee-structure", classId: structureForm.classId, termId: structureForm.termId, name: structureForm.name, items: feeItems });
    if (result && !selectedStructureId) chooseStructure("");
  }

  function addFeeItem() {
    setStructureForm((current) => ({
      ...current,
      items: [...current.items, newItem(`fee-item-${Date.now()}-${current.items.length}`)],
    }));
  }

  function updateFeeItem(key: string, field: keyof Omit<FeeItemDraft, "key">, value: string | boolean) {
    setStructureForm((current) => ({
      ...current,
      items: current.items.map((item) => item.key === key ? { ...item, [field]: value } : item),
    }));
  }

  async function generateInvoices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedStructure) return;
    const result = await post({ action: "generate-invoices", structureId: selectedStructure.id, dueDate: dueDate || null });
    if (result) setDueDate("");
  }

  async function searchInvoices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/school/fees", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "search-fees", query: invoiceQuery }),
      });
      const result = await response.json().catch(() => ({})) as ActionResult;
      if (!response.ok) {
        setError(result.error || "Invoice search could not be completed.");
        return;
      }
      setSearchedInvoices({ invoices: result.invoices ?? [], totalInvoices: result.totalInvoices ?? 0 });
      setSelectedInvoiceId("");
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function clearInvoiceSearch() {
    setInvoiceQuery("");
    setSearchedInvoices(null);
    setSelectedInvoiceId("");
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedInvoice) return;
    const requestId = paymentRequestId || globalThis.crypto.randomUUID();
    if (!paymentRequestId) setPaymentRequestId(requestId);
    const result = await post({
      action: "record-payment",
      requestId,
      invoiceId: selectedInvoice.id,
      amount: paymentAmount,
      method: paymentMethod,
      provider: paymentProvider,
      providerReference: paymentReference,
      note: paymentNote,
    });
    if (result) {
      setPaymentRequestId("");
      setPaymentAmount("");
      setPaymentProvider("");
      setPaymentReference("");
      setPaymentNote("");
    }
  }

  async function applyDiscount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!discountInvoice || !discountAmount.trim()) {
      setError("Enter the discount amount before saving.");
      return;
    }
    const result = await post({
      action: "apply-discount",
      invoiceId: discountInvoice.id,
      discountAmount: discountAmount.trim(),
      discountReason: discountReason.trim(),
    });
    if (result) {
      setDiscountAmount("");
      setDiscountReason("");
    }
  }

  async function reversePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reversalPayment) {
      setError("Choose a recorded payment to reverse.");
      return;
    }
    if (reversalReason.trim().length < 2) {
      setError("Enter why this payment is being reversed, such as a duplicate entry or a bounced transfer.");
      return;
    }
    if (!window.confirm(`Reverse receipt ${reversalPayment.receiptNumber}? The amount goes back to the student balance. Cash and mobile-money refunds are handled outside the portal.`)) return;
    const result = await post({
      action: "reverse-payment",
      paymentId: reversalPayment.id,
      reason: reversalReason.trim(),
    });
    if (result) {
      setReversalPaymentId("");
      setReversalReason("");
    }
  }

  function selectInvoiceForPayment(invoice: InvoiceData) {
    if (invoice.status === "PAID" || invoice.status === "VOID") return;
    setSelectedInvoiceId(invoice.id);
    document.getElementById("fee-payment")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p className="eyebrow">Finance workspace</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl">School fees</h1><p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-500">Set class and term fees, issue student invoices, apply discounts or waivers, and record verified payments. Receipts can be reversed when an entry is wrong. No payment provider is connected.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"><ShieldCheck size={15} className="text-blue-600" /> Bursar and school leadership only</span>
          <a href="/api/school/fees/export?type=invoices" className={buttonClassName("secondary", "min-h-10 px-3 text-xs")}><Download size={14} /> Invoice CSV</a>
          <a href="/api/school/fees/export?type=payments" className={buttonClassName("secondary", "min-h-10 px-3 text-xs")}><ReceiptText size={14} /> Receipt CSV</a>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric icon={Wallet} label="Payments recorded" value={formatGhs(data.collectedTotal)} tone="bg-indigo-50 text-indigo-700" />
        <Metric icon={FileText} label="Outstanding balance" value={formatGhs(data.outstandingTotal)} tone="bg-amber-50 text-amber-700" />
        <Metric icon={BadgePercent} label="Discounts applied" value={formatGhs(data.discountTotal)} tone="bg-teal-50 text-teal-700" />
        <Metric icon={ReceiptText} label="Open invoices" value={data.openInvoiceCount.toLocaleString("en-GH")} tone="bg-blue-50 text-blue-700" />
        <Metric icon={FileText} label="Fee structures" value={data.feeStructureCount.toLocaleString("en-GH")} tone="bg-teal-50 text-teal-700" />
      </div>

      {(error || notice) && <div aria-live="polite" className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-teal-200 bg-teal-50 text-teal-900"}`}>{error ? <AlertTriangle size={17} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={17} className="mt-0.5 shrink-0" />}<p>{error || notice}</p></div>}

      <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-900"><ShieldCheck size={16} className="mt-0.5 shrink-0" /><p><strong>Financial record controls.</strong> Invoices are created from current active enrollments, optional fee lines are not billed automatically, and payments are allocated to a single invoice. Payment amounts are immutable — a wrong entry is reversed, which restores the student balance and keeps the receipt for audit. Discounts reduce the amount due on one invoice and require a reason. This workspace does not process or verify money with a bank or mobile-money provider.</p></div>

      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6"><div><h2 className="text-sm font-bold text-navy-900">Fee structures and invoices</h2><p className="mt-1 max-w-3xl text-[11px] leading-5 text-slate-500">Create one structure per class and term. A structure can be edited until invoices have been generated; invoices retain their own fee-line snapshots.</p></div><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><FileText size={17} /></span></div>
        {!canDefineFees && <div className="mx-4 mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 sm:mx-6"><p className="font-semibold">Add an active class and a planned or active term before setting fees.</p><Link href="/dashboard/setup" className="mt-2 inline-flex items-center font-bold text-blue-700">Open school setup →</Link></div>}
        <div className="grid gap-6 p-4 sm:p-6 xl:grid-cols-[1.1fr_0.9fr]">
          <form onSubmit={saveStructure} className="space-y-4">
            <Field label="Fee structure" htmlFor="fee-structure-select" hint="Select an existing structure to review or edit it, or start a new one.">
              <select id="fee-structure-select" className="field-control" value={selectedStructureId} disabled={busy} onChange={(event) => chooseStructure(event.target.value)}>
                <option value="">Create a new fee structure…</option>
                {data.feeStructures.map((structure) => <option key={structure.id} value={structure.id}>{structure.className}{structure.classStream ? ` · ${structure.classStream}` : ""} / {structure.termName} {structure.academicYearName}{structure.invoiceCount ? ` · ${structure.invoiceCount} invoices (locked)` : ""}</option>)}
              </select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Class" htmlFor="fee-class"><select id="fee-class" className="field-control" required value={structureForm.classId} disabled={busy || Boolean(selectedStructureId)} onChange={(event) => setStructureForm((current) => ({ ...current, classId: event.target.value }))}>{data.classes.map((schoolClass) => <option key={schoolClass.id} value={schoolClass.id} disabled={!schoolClass.isActive && !selectedStructure}>{schoolClass.name}{schoolClass.stream ? ` · ${schoolClass.stream}` : ""}{schoolClass.isActive ? "" : " · Archived"}</option>)}</select></Field>
              <Field label="Term" htmlFor="fee-term"><select id="fee-term" className="field-control" required value={structureForm.termId} disabled={busy || Boolean(selectedStructureId)} onChange={(event) => setStructureForm((current) => ({ ...current, termId: event.target.value }))}>{data.terms.map((term) => <option key={term.id} value={term.id} disabled={(term.status === "COMPLETED" || term.academicYearStatus === "COMPLETED") && !selectedStructure}>{term.name} · {term.academicYearName}{term.status === "ACTIVE" ? " · Active" : term.status === "PLANNED" ? " · Planned" : " · Completed"}</option>)}</select></Field>
            </div>
            <Field label="Structure name" htmlFor="fee-name"><input id="fee-name" className="field-control" required minLength={2} maxLength={100} placeholder="e.g. Primary 4 · Term 1 fees" value={structureForm.name} disabled={busy || structureLocked} onChange={(event) => setStructureForm((current) => ({ ...current, name: event.target.value }))} /></Field>

            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:p-4">
              <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="text-xs font-bold text-navy-900">Fee items</h3><p className="mt-1 text-[10px] leading-4 text-slate-500">Required items are included in generated invoices. Optional items are saved for reference, not auto-billed.</p></div><button type="button" onClick={addFeeItem} disabled={busy || structureLocked || structureForm.items.length >= 30} className={buttonClassName("secondary", "min-h-8 px-2.5 text-[10px]")}><Plus size={13} /> Add item</button></div>
              {structureForm.items.map((item, index) => <div key={item.key} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-[minmax(0,1fr)_130px_auto_auto] sm:items-end">
                <Field label={`Item ${index + 1}`} htmlFor={`fee-item-name-${item.key}`}><input id={`fee-item-name-${item.key}`} className="field-control min-h-9 py-2 text-xs" required minLength={2} maxLength={80} placeholder="Tuition, PTA levy…" value={item.name} disabled={busy || structureLocked} onChange={(event) => updateFeeItem(item.key, "name", event.target.value)} /></Field>
                <Field label="Amount (GH₵)" htmlFor={`fee-item-amount-${item.key}`}><input id={`fee-item-amount-${item.key}`} type="text" inputMode="decimal" className="field-control min-h-9 py-2 text-xs" required maxLength={13} placeholder="0.00" value={item.amount} disabled={busy || structureLocked} onChange={(event) => updateFeeItem(item.key, "amount", event.target.value)} /></Field>
                <label className="flex min-h-9 items-center gap-2 text-[10px] font-semibold text-slate-600"><input type="checkbox" checked={item.isOptional} disabled={busy || structureLocked} onChange={(event) => updateFeeItem(item.key, "isOptional", event.target.checked)} className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500" /> Optional</label>
                <button type="button" aria-label={`Remove fee item ${index + 1}`} title="Remove fee item" disabled={busy || structureLocked || structureForm.items.length <= 1} onClick={() => setStructureForm((current) => ({ ...current, items: current.items.filter((candidate) => candidate.key !== item.key) }))} className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40"><Trash2 size={15} /></button>
              </div>)}
            </div>

            {selectedStructure && selectedStructure.invoiceCount > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] leading-5 text-amber-900">This structure is locked to preserve historical invoices. Fee lines cannot be changed after billing has started.</p>}
            {selectedStructure && selectedStructure.invoiceCount === 0 && structureLocked && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] leading-5 text-amber-900">Completed-term or academic-year structures are read-only.</p>}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="max-w-xl text-[10px] leading-5 text-slate-400">Fee amounts are recorded in Ghana cedis. Double-check your school&apos;s approved fee schedule before saving.</p><button type="submit" disabled={busy || !canDefineFees || !structureForm.classId || !structureForm.termId || structureLocked} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <FileText size={15} />} {selectedStructureId ? "Save fee changes" : "Save fee structure"}</button></div>
          </form>

          <div className="space-y-4 rounded-xl border border-slate-100 bg-slate-50/60 p-4 sm:p-5">
            <div><h3 className="text-sm font-bold text-navy-900">Generate invoices</h3><p className="mt-1 text-[11px] leading-5 text-slate-500">The selected structure is applied to active students currently enrolled in its class for the term&apos;s academic year. Existing invoices are skipped.</p></div>
            {selectedStructure ? <>
              <div className="rounded-lg border border-slate-200 bg-white p-3"><p className="text-xs font-bold text-navy-900">{selectedStructure.name}</p><p className="mt-1 text-[10px] text-slate-500">{selectedStructure.className}{selectedStructure.classStream ? ` · ${selectedStructure.classStream}` : ""} · {selectedStructure.termName} {selectedStructure.academicYearName}</p><ul className="mt-2 space-y-1 border-t border-slate-100 pt-2">{selectedStructure.items.map((item) => <li key={item.id} className="flex justify-between gap-3 text-[10px]"><span className="text-slate-600">{item.name}{item.isOptional ? " · optional" : ""}</span><span className="font-semibold text-slate-800">{formatGhs(item.amount)}</span></li>)}</ul></div>
              <form onSubmit={generateInvoices} className="space-y-3">
                <Field label="Due date (optional)" htmlFor="invoice-due-date" hint="If set, choose a date within the selected term."><input id="invoice-due-date" type="date" className="field-control" min={data.terms.find((term) => term.id === selectedStructure.termId)?.startsOn} max={data.terms.find((term) => term.id === selectedStructure.termId)?.endsOn} value={dueDate} disabled={busy || selectedStructure.termStatus === "COMPLETED" || selectedStructure.academicYearStatus === "COMPLETED"} onChange={(event) => setDueDate(event.target.value)} /></Field>
                {(selectedStructure.termStatus === "COMPLETED" || selectedStructure.academicYearStatus === "COMPLETED") && <p className="text-[10px] font-semibold text-amber-800">Invoice generation is closed for completed terms or academic years.</p>}
                <button type="submit" disabled={busy || selectedStructure.termStatus === "COMPLETED" || selectedStructure.academicYearStatus === "COMPLETED" || !selectedStructure.isActive} className={buttonClassName("primary", "min-h-10 w-full text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <ReceiptText size={15} />} Generate missing invoices</button>
              </form>
            </> : <div className="rounded-lg border border-dashed border-slate-200 bg-white px-4 py-8 text-center"><FileText className="mx-auto text-slate-300" size={24} /><p className="mt-2 text-xs font-semibold text-slate-700">Save a fee structure first</p><p className="mt-1 text-[10px] text-slate-500">Invoice generation becomes available after fee lines are set up.</p></div>}
            <p className="text-[10px] leading-5 text-slate-400">Invoices are not emailed or sent to parents. The parent portal is not enabled.</p>
          </div>
        </div>
      </section>

      <section id="fee-payment" className="grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-4 py-4 sm:px-6"><h2 className="text-sm font-bold text-navy-900">Record a payment</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">Record a received instalment against one open invoice. The outstanding amount is checked again on the server.</p></div>
          <form onSubmit={recordPayment} className="space-y-4 p-4 sm:p-6">
            <Field label="Open invoice" htmlFor="payment-invoice">
              <select id="payment-invoice" className="field-control" required value={selectedInvoice?.id ?? ""} disabled={busy || !payableInvoices.length} onChange={(event) => setSelectedInvoiceId(event.target.value)}>
                <option value="">No open invoice in the current list</option>
                {payableInvoices.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.studentName} · {invoice.admissionNumber} · {invoice.invoiceNumber} · balance {formatGhs(ghsCentsToDecimal(balanceCents(invoice)))}</option>)}
              </select>
            </Field>
            {selectedInvoice && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2.5 text-[10px] text-blue-900"><span><strong>{selectedInvoice.invoiceNumber}</strong> · {selectedInvoice.studentName} · outstanding <strong>{formatGhs(ghsCentsToDecimal(selectedBalance))}</strong></span><button type="button" onClick={() => setPaymentAmount(ghsCentsToDecimal(selectedBalance))} className="font-bold text-blue-700 underline underline-offset-2">Use full balance</button></div>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Amount received (GH₵)" htmlFor="payment-amount"><input id="payment-amount" type="text" inputMode="decimal" className="field-control" required maxLength={13} placeholder="0.00" value={paymentAmount} disabled={busy || !selectedInvoice} onChange={(event) => setPaymentAmount(event.target.value)} /></Field>
              <Field label="Payment method" htmlFor="payment-method"><select id="payment-method" className="field-control" value={paymentMethod} disabled={busy || !selectedInvoice} onChange={(event) => { const method = event.target.value; setPaymentMethod(method); if (method === "CASH") { setPaymentProvider(""); setPaymentReference(""); } }}><option value="CASH">Cash</option><option value="MOMO">Mobile money</option><option value="BANK_TRANSFER">Bank transfer</option></select></Field>
              {paymentMethod !== "CASH" && <>
                <Field label="Provider / bank (optional)" htmlFor="payment-provider"><input id="payment-provider" className="field-control" maxLength={80} placeholder={paymentMethod === "MOMO" ? "e.g. MTN MoMo" : "e.g. GCB Bank"} value={paymentProvider} disabled={busy} onChange={(event) => setPaymentProvider(event.target.value)} /></Field>
                <Field label="Transaction reference" htmlFor="payment-reference" hint="Required for mobile-money and bank-transfer records."><input id="payment-reference" className="field-control" required maxLength={120} value={paymentReference} disabled={busy} onChange={(event) => setPaymentReference(event.target.value)} /></Field>
              </>}
            </div>
            <Field label="Internal note (optional)" htmlFor="payment-note"><textarea id="payment-note" className="field-control min-h-20 resize-y" maxLength={300} value={paymentNote} disabled={busy} onChange={(event) => setPaymentNote(event.target.value)} placeholder="Internal reconciliation note; do not enter sensitive personal details." /></Field>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="max-w-sm text-[10px] leading-5 text-slate-400">Only record funds already received and verified by the school. This action creates an immutable payment record and receipt number.</p><button type="submit" disabled={busy || !selectedInvoice} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Wallet size={15} />} Record payment</button></div>
          </form>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
          <div className="flex flex-col justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:px-6"><div><h2 className="text-sm font-bold text-navy-900">Invoices</h2><p className="mt-1 text-[11px] text-slate-500">Showing {visibleInvoices.length} of {visibleInvoiceTotal} records · search older invoices by student or number.</p></div>
            <form onSubmit={searchInvoices} className="flex w-full gap-2 sm:max-w-sm"><label htmlFor="invoice-search" className="sr-only">Search invoices by student or invoice number</label><div className="relative min-w-0 flex-1"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input id="invoice-search" maxLength={100} value={invoiceQuery} onChange={(event) => setInvoiceQuery(event.target.value)} placeholder="Student or invoice number" className="field-control min-h-10 py-2 pl-9 text-xs" /></div><button type="submit" disabled={busy} className={buttonClassName("secondary", "min-h-10 px-3 text-xs")}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : "Search"}</button>{searchedInvoices && <button type="button" onClick={clearInvoiceSearch} className="inline-flex min-h-10 items-center px-2 text-[10px] font-semibold text-slate-500">Clear</button>}</form>
          </div>
          <div className="max-h-[560px] space-y-2 overflow-y-auto p-4 sm:p-5">{visibleInvoices.length ? visibleInvoices.map((invoice) => <InvoiceCard key={invoice.id} invoice={invoice} onRecord={() => selectInvoiceForPayment(invoice)} onDiscount={() => { setDiscountInvoiceId(invoice.id); document.getElementById("fee-adjustments")?.scrollIntoView({ behavior: "smooth", block: "center" }); }} />) : <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center"><FileText className="mx-auto text-slate-300" size={24} /><p className="mt-2 text-xs font-semibold text-slate-700">No invoices found</p><p className="mt-1 text-[10px] text-slate-500">Generate invoices from an active fee structure or adjust your search.</p></div>}</div>
        </div>
      </section>

      <section id="fee-adjustments" className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-4 py-4 sm:px-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">Discounts and waivers</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">Reduce the amount due on one invoice — a scholarship, sibling discount, or fee waiver. A reason is required and the change is audited.</p></div><BadgePercent size={17} className="text-teal-600" /></div></div>
          {discountCandidates.length ? <form onSubmit={applyDiscount} className="space-y-4 p-4 sm:p-6">
            <Field label="Invoice" htmlFor="discount-invoice">
              <select id="discount-invoice" className="field-control" required value={discountInvoice?.id ?? ""} disabled={busy} onChange={(event) => { setDiscountInvoiceId(event.target.value); setDiscountAmount(""); }}>
                {discountCandidates.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.studentName} · {invoice.admissionNumber} · {invoice.invoiceNumber} · {invoice.discountAmount === "0.00" ? `billed ${formatGhs(invoice.totalAmount)}` : `discount ${formatGhs(invoice.discountAmount)} of ${formatGhs(invoice.totalAmount)}`}</option>)}
              </select>
            </Field>
            {discountInvoice && <div className="rounded-lg border border-teal-100 bg-teal-50 px-3 py-2.5 text-[10px] leading-5 text-teal-900"><strong>{discountInvoice.invoiceNumber}</strong> · billed {formatGhs(discountInvoice.totalAmount)} · current discount {formatGhs(discountInvoice.discountAmount)} · paid {formatGhs(discountInvoice.amountPaid)} · balance {formatGhs(ghsCentsToDecimal(balanceCents(discountInvoice)))}. A discount cannot drop below the amount already paid.</div>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="New total discount (GH₵)" htmlFor="discount-amount" hint="Total discount on this invoice, not an extra amount. Enter 0.00 to remove it."><input id="discount-amount" type="text" inputMode="decimal" className="field-control" required maxLength={13} placeholder="0.00" value={discountAmount} disabled={busy || !discountInvoice} onChange={(event) => setDiscountAmount(event.target.value)} /></Field>
              <Field label="Reason" htmlFor="discount-reason" hint="Shown to finance staff and stored with the invoice."><input id="discount-reason" type="text" className="field-control" maxLength={300} placeholder="e.g. Scholarship round 2" value={discountReason} disabled={busy || !discountInvoice} onChange={(event) => setDiscountReason(event.target.value)} /></Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="max-w-md text-[10px] leading-5 text-slate-500">{discountInvoice && discountAmount.trim() ? `The student would owe ${formatGhs(ghsCentsToDecimal(parseGhsCents(discountInvoice.totalAmount) - parseGhsCents(discountAmount.trim())))} on this invoice.` : "The server re-checks the discount against payments already recorded."}</p><button type="submit" disabled={busy || !discountInvoice || !discountAmount.trim()} className={buttonClassName("primary", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <BadgePercent size={15} />} Apply discount</button></div>
          </form> : <div className="p-4 sm:p-6"><div className="rounded-xl bg-slate-50 px-4 py-7 text-center"><BadgePercent className="mx-auto text-slate-300" size={24} /><p className="mt-2 text-xs font-semibold text-slate-700">No invoices to adjust</p><p className="mt-1 text-[10px] text-slate-500">Generate invoices from a fee structure before applying a discount or waiver.</p></div></div>}
        </div>
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-4 py-4 sm:px-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-navy-900">Reverse a payment</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">Use this when a receipt was entered twice, the amount was wrong, or a transfer bounced. The amount returns to the student balance; the receipt stays on file. Currently {data.reversedPaymentCount.toLocaleString("en-GH")} reversed payment{data.reversedPaymentCount === 1 ? "" : "s"} on record.</p></div><Undo2 size={17} className="text-rose-600" /></div></div>
          {data.recentPayments.some((payment) => payment.status === "RECORDED") ? <form onSubmit={reversePayment} className="space-y-4 p-4 sm:p-6">
            <Field label="Recorded payment" htmlFor="reversal-payment">
              <select id="reversal-payment" className="field-control" required value={reversalPayment?.id ?? ""} disabled={busy} onChange={(event) => setReversalPaymentId(event.target.value)}>
                {data.recentPayments.filter((payment) => payment.status === "RECORDED").map((payment) => <option key={payment.id} value={payment.id}>{payment.receiptNumber} · {payment.studentName} · {formatGhs(payment.amount)} · {formatGhanaDate(payment.paidAt)}</option>)}
              </select>
            </Field>
            {reversalPayment && <div className="rounded-lg border border-rose-100 bg-rose-50 px-3 py-2.5 text-[10px] leading-5 text-rose-900">Reversing removes {formatGhs(reversalPayment.amount)} from {reversalPayment.invoiceNumber ? `invoice ${reversalPayment.invoiceNumber}` : "the student’s payments"} and marks receipt {reversalPayment.receiptNumber} as reversed. Refund the payer separately.</div>}
            <Field label="Why is this payment being reversed?" htmlFor="reversal-reason" hint="Required, up to 300 characters."><input id="reversal-reason" type="text" className="field-control" required minLength={2} maxLength={300} placeholder="e.g. Receipt entered twice for the same transfer" value={reversalReason} disabled={busy} onChange={(event) => setReversalReason(event.target.value)} /></Field>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="max-w-md text-[10px] leading-5 text-slate-500">Reversals are audited against your account and cannot be undone from this screen; record a new payment instead.</p><button type="submit" disabled={busy || !reversalPayment || reversalReason.trim().length < 2} className={buttonClassName("danger", "min-h-10 px-4 text-xs")}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Undo2 size={15} />} Reverse payment</button></div>
          </form> : <div className="p-4 sm:p-6"><div className="rounded-xl bg-slate-50 px-4 py-7 text-center"><Undo2 className="mx-auto text-slate-300" size={24} /><p className="mt-2 text-xs font-semibold text-slate-700">Nothing to reverse</p><p className="mt-1 text-[10px] text-slate-500">Recorded payments appear here for correction. Payments already reversed are kept in the receipt list for audit.</p></div></div>}
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-4 sm:px-6"><h2 className="text-sm font-bold text-navy-900">Recent payments and receipts</h2><p className="mt-1 text-[11px] text-slate-500">Latest 20 payments recorded by this school. A wrong entry can be reversed below; the payment row and receipt number stay in the audit trail, and money is refunded to the payer outside the portal.</p></div>
        {data.recentPayments.length ? <div className="overflow-x-auto p-4 sm:p-6"><table className="w-full min-w-[680px] text-left text-xs"><thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400"><th className="pb-3 font-semibold">Student</th><th className="pb-3 font-semibold">Receipt / reference</th><th className="pb-3 font-semibold">Method</th><th className="pb-3 font-semibold">Date</th><th className="pb-3 font-semibold">Status</th><th className="pb-3 text-right font-semibold">Amount</th></tr></thead><tbody>{data.recentPayments.map((payment) => <tr key={payment.id} className="border-b border-slate-50 last:border-0"><td className="py-3 pr-2"><p className="font-semibold text-slate-800">{payment.studentName}</p><p className="mt-0.5 text-[10px] text-slate-400">{payment.admissionNumber}</p></td><td className="py-3 pr-2"><p className="font-semibold text-slate-600">{payment.receiptNumber}</p>{payment.invoiceNumber && <p className="mt-0.5 text-[10px] text-slate-400">Invoice: {payment.invoiceNumber}</p>}{payment.providerReference && <p className="mt-0.5 max-w-48 truncate text-[10px] text-slate-400">Ref: {payment.providerReference}</p>}</td><td className="py-3 text-slate-500">{payment.method === "MOMO" ? `Mobile money${payment.provider ? ` · ${payment.provider}` : ""}` : payment.method === "BANK_TRANSFER" ? `Bank transfer${payment.provider ? ` · ${payment.provider}` : ""}` : "Cash"}</td><td className="py-3 text-slate-500">{formatGhanaDate(payment.paidAt)}</td><td className="py-3 pr-2">{payment.status === "REVERSED" ? <span className="inline-flex rounded-full bg-rose-50 px-2.5 py-1 text-[9px] font-bold text-rose-700">Reversed</span> : <span className="inline-flex rounded-full bg-teal-50 px-2.5 py-1 text-[9px] font-bold text-teal-700">Recorded</span>}{payment.reversalReason && <p className="mt-0.5 max-w-48 text-[9px] text-slate-400">{payment.reversalReason}</p>}</td><td className="py-3 text-right font-bold text-navy-900">{payment.status === "REVERSED" ? <span className="text-slate-400 line-through">{formatGhs(payment.amount)}</span> : formatGhs(payment.amount)}</td></tr>)}</tbody></table></div> : <div className="p-4 sm:p-6"><div className="rounded-xl bg-slate-50 px-4 py-7 text-center"><ReceiptText className="mx-auto text-slate-300" size={24} /><p className="mt-2 text-xs font-semibold text-slate-700">No payments recorded yet</p><p className="mt-1 text-[10px] text-slate-500">Receipts appear here after the bursar records a payment against an invoice.</p></div></div>}
      </section>
    </div>
  );
}

function netCents(invoice: InvoiceData) {
  const net = parseGhsCents(invoice.totalAmount) - parseGhsCents(invoice.discountAmount);
  return net > 0n ? net : 0n;
}

function InvoiceCard({ invoice, onRecord, onDiscount }: { invoice: InvoiceData; onRecord: () => void; onDiscount: () => void }) {
  const balance = balanceCents(invoice);
  return <article className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm sm:p-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-xs font-bold text-navy-900">{invoice.invoiceNumber}</h3><InvoiceStatus status={invoice.status} /></div><p className="mt-1 truncate text-[11px] font-semibold text-slate-700">{invoice.studentName} <span className="font-normal text-slate-400">· {invoice.admissionNumber}</span></p><p className="mt-1 text-[10px] text-slate-500">{invoice.className}{invoice.classStream ? ` · ${invoice.classStream}` : ""} · {invoice.termName} {invoice.academicYearName}</p></div>
      <div className="text-left sm:text-right"><p className="text-xs font-bold text-navy-900">{formatGhs(ghsCentsToDecimal(netCents(invoice)))}</p>{invoice.discountAmount !== "0.00" && <p className="mt-0.5 text-[9px] text-teal-700">Billed {formatGhs(invoice.totalAmount)} less {formatGhs(invoice.discountAmount)} discount</p>}<p className="mt-1 text-[10px] text-slate-500">Paid {formatGhs(invoice.amountPaid)} · Balance {formatGhs(ghsCentsToDecimal(balance))}</p>{invoice.dueDate && <p className="mt-1 text-[9px] text-slate-400">Due {formatGhanaDate(invoice.dueDate)}</p>}{invoice.discountReason && <p className="mt-1 max-w-64 text-[9px] text-slate-400">Reason: {invoice.discountReason}</p>}</div></div>
    <div className="mt-3 flex flex-wrap gap-2">
      {balance > 0n && invoice.status !== "VOID" && <button type="button" onClick={onRecord} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-blue-200 px-2.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-50"><Wallet size={13} /> Record payment</button>}
      {invoice.status !== "VOID" && <button type="button" onClick={onDiscount} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-teal-200 px-2.5 text-[10px] font-semibold text-teal-700 hover:bg-teal-50"><BadgePercent size={13} /> {invoice.discountAmount === "0.00" ? "Add discount or waiver" : "Change discount"}</button>}
    </div>
  </article>;
}

function Metric({ icon: Icon, label, value, tone }: { icon: typeof Wallet; label: string; value: string; tone: string }) {
  return <article className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-medium text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-navy-900">{value}</p></div><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tone}`}><Icon size={17} /></span></div></article>;
}
