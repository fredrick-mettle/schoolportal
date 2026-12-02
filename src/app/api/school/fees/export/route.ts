import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { withTenantContext } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const MAX_EXPORT_ROWS = 1000;
const uuid = z.string().uuid();
const querySchema = z.object({ type: z.enum(["invoices", "payments"]).default("invoices"), termId: uuid.optional() });

type InvoiceRow = {
  invoiceNumber: string;
  admissionNumber: string;
  studentName: string;
  className: string;
  classStream: string;
  academicYearName: string;
  termName: string;
  totalAmount: string;
  discountAmount: string;
  discountReason: string | null;
  amountPaid: string;
  outstandingAmount: string;
  status: string;
  dueDate: string | null;
  createdAt: string;
};

type PaymentRow = {
  receiptNumber: string;
  paidAt: string;
  admissionNumber: string;
  studentName: string;
  method: string;
  providerReference: string | null;
  amount: string;
  status: string;
  reversedAt: string | null;
  reversalReason: string | null;
  invoiceCount: number | null;
  invoiceNumber: string | null;
  recordedBy: string | null;
};

function methodLabel(method: string) {
  if (method === "MOMO") return "Mobile money";
  if (method === "BANK_TRANSFER") return "Bank transfer";
  return "Cash";
}

/**
 * Finance CSV export for the school's own records (invoices with discounts and
 * balances, or receipts with reversal state). This is a bookkeeping export: no
 * payment provider is contacted, and the file is audit-logged like every other
 * export in the product.
 */
export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "BURSAR")) {
    return NextResponse.json({ error: "Finance exports are available to school leadership and the bursar." }, { status: 403 });
  }

  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Choose invoices or payments to export." }, { status: 400 });
  const { type, termId } = parsed.data;

  try {
    const exported = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { name: true, status: true } });
      if (!school || school.status !== "ACTIVE") throw new Error("SCHOOL_ACCESS_PAUSED");

      if (type === "payments") {
        // Allocations are summarised first: one receipt that covered three
        // invoices must stay one row in the file, not three.
        const rows = await tx.$queryRaw<PaymentRow[]>`
          WITH allocation_summary AS (
            SELECT allocation."paymentId",
                   COUNT(*)::int AS "invoiceCount",
                   MIN(invoice."invoiceNumber") AS "invoiceNumber"
            FROM "PaymentAllocation" AS allocation
            JOIN "StudentInvoice" AS invoice ON invoice."id" = allocation."invoiceId" AND invoice."schoolId" = allocation."schoolId"
            WHERE allocation."schoolId" = ${context.schoolId}::uuid
            GROUP BY allocation."paymentId"
          )
          SELECT
            payment."receiptNumber",
            to_char(payment."paidAt", 'YYYY-MM-DD') AS "paidAt",
            student."admissionNumber",
            student."fullName" AS "studentName",
            payment."method"::text AS "method",
            payment."providerReference",
            payment."amount"::text AS "amount",
            payment."status"::text AS "status",
            to_char(payment."reversedAt", 'YYYY-MM-DD') AS "reversedAt",
            payment."reversalReason",
            summary."invoiceCount",
            summary."invoiceNumber",
            recorder_user."fullName" AS "recordedBy"
          FROM "FeePayment" AS payment
          JOIN "Student" AS student ON student."id" = payment."studentId" AND student."schoolId" = payment."schoolId"
          LEFT JOIN allocation_summary AS summary ON summary."paymentId" = payment."id"
          LEFT JOIN "SchoolMembership" AS recorder ON recorder."id" = payment."recordedByMembershipId" AND recorder."schoolId" = payment."schoolId"
          LEFT JOIN "User" AS recorder_user ON recorder_user."id" = recorder."userId"
          WHERE payment."schoolId" = ${context.schoolId}::uuid
            AND (${termId ?? null}::uuid IS NULL OR EXISTS (
              SELECT 1
              FROM "PaymentAllocation" AS scoped
              JOIN "StudentInvoice" AS scoped_invoice
                ON scoped_invoice."id" = scoped."invoiceId" AND scoped_invoice."schoolId" = scoped."schoolId"
              WHERE scoped."paymentId" = payment."id"
                AND scoped."schoolId" = payment."schoolId"
                AND scoped_invoice."termId" = ${termId ?? null}::uuid
            ))
          ORDER BY payment."paidAt" DESC, payment."createdAt" DESC
          LIMIT ${MAX_EXPORT_ROWS + 1}
        `;
        return {
          schoolName: school.name,
          truncated: rows.length > MAX_EXPORT_ROWS,
          payments: rows.slice(0, MAX_EXPORT_ROWS),
          invoices: [] as InvoiceRow[],
        };
      }

      const rows = await tx.$queryRaw<InvoiceRow[]>`
        SELECT
          invoice."invoiceNumber",
          student."admissionNumber",
          student."fullName" AS "studentName",
          school_class."name" AS "className",
          school_class."stream" AS "classStream",
          year."name" AS "academicYearName",
          term."name" AS "termName",
          invoice."totalAmount"::text AS "totalAmount",
          invoice."discountAmount"::text AS "discountAmount",
          invoice."discountReason",
          invoice."amountPaid"::text AS "amountPaid",
          (invoice."totalAmount" - invoice."discountAmount" - invoice."amountPaid")::text AS "outstandingAmount",
          invoice."status"::text AS "status",
          to_char(invoice."dueDate", 'YYYY-MM-DD') AS "dueDate",
          to_char(invoice."createdAt", 'YYYY-MM-DD') AS "createdAt"
        FROM "StudentInvoice" AS invoice
        JOIN "Student" AS student ON student."id" = invoice."studentId" AND student."schoolId" = invoice."schoolId"
        JOIN "SchoolClass" AS school_class ON school_class."id" = invoice."classId" AND school_class."schoolId" = invoice."schoolId"
        JOIN "Term" AS term ON term."id" = invoice."termId" AND term."schoolId" = invoice."schoolId"
        JOIN "AcademicYear" AS year ON year."id" = term."academicYearId" AND year."schoolId" = term."schoolId"
        WHERE invoice."schoolId" = ${context.schoolId}::uuid
          AND invoice."status" <> 'VOID'
          AND (${termId ?? null}::uuid IS NULL OR invoice."termId" = ${termId ?? null}::uuid)
        ORDER BY year."startsOn" DESC, term."startsOn" DESC, student."fullName", invoice."invoiceNumber"
        LIMIT ${MAX_EXPORT_ROWS + 1}
      `;
      return {
        schoolName: school.name,
        truncated: rows.length > MAX_EXPORT_ROWS,
        invoices: rows.slice(0, MAX_EXPORT_ROWS),
        payments: [] as PaymentRow[],
      };
    });

    const decimal = (value: string) => {
      const number = Number(value);
      return Number.isFinite(number) ? number.toFixed(2) : value;
    };

    let rows: Array<Array<string | number>>;
    if (type === "payments") {
      const recorded = exported.payments.filter((payment) => payment.status === "RECORDED");
      const reversed = exported.payments.filter((payment) => payment.status === "REVERSED");
      const sum = (list: typeof exported.payments) => list.reduce((total, payment) => total + Number(payment.amount || 0), 0);
      rows = [
        ["School", "Report", "Scope", "Rows in file", "Recorded receipts", "Reversed receipts", "Recorded total (GH₵)", "Reversed total (GH₵)"],
        [exported.schoolName, "Finance payment export", termId ? "One term" : "All terms", exported.payments.length, recorded.length, reversed.length, decimal(String(sum(recorded))), decimal(String(sum(reversed)))],
        [""],
        ["Receipt number", "Paid on", "Admission number", "Student", "Method", "Provider reference", "Amount (GH₵)", "Status", "Reversed on", "Reversal reason", "Invoice(s) covered", "Recorded by"],
        ...exported.payments.map((payment) => [
          payment.receiptNumber,
          payment.paidAt,
          payment.admissionNumber,
          payment.studentName,
          methodLabel(payment.method),
          payment.providerReference ?? "",
          decimal(payment.amount),
          payment.status === "REVERSED" ? "Reversed" : "Recorded",
          payment.reversedAt ?? "",
          payment.reversalReason ?? "",
          payment.invoiceNumber ? `${payment.invoiceNumber}${(payment.invoiceCount ?? 0) > 1 ? ` (+${(payment.invoiceCount ?? 1) - 1} more)` : ""}` : "Not allocated",
          payment.recordedBy ?? "Not recorded",
        ]),
        [""],
        ["Note", "SchoolDesk records what authorised staff entered; it does not verify a transaction with a bank or mobile-money provider, and a reversed receipt was never moved by the platform."],
      ];
    } else {
      const total = (key: "totalAmount" | "discountAmount" | "amountPaid" | "outstandingAmount") => decimal(String(exported.invoices.reduce((sum, invoice) => sum + Number(invoice[key] || 0), 0)));
      rows = [
        ["School", "Report", "Scope", "Rows in file", "Billed (GH₵)", "Discounts (GH₵)", "Paid (GH₵)", "Outstanding (GH₵)"],
        [exported.schoolName, "Finance invoice export", termId ? "One term" : "All terms", exported.invoices.length, total("totalAmount"), total("discountAmount"), total("amountPaid"), total("outstandingAmount")],
        [""],
        ["Invoice number", "Admission number", "Student", "Class", "Stream", "Academic year", "Term", "Billed (GH₵)", "Discount (GH₵)", "Discount reason", "Paid (GH₵)", "Outstanding (GH₵)", "Status", "Due date", "Created"],
        ...exported.invoices.map((invoice) => [
          invoice.invoiceNumber,
          invoice.admissionNumber,
          invoice.studentName,
          invoice.className,
          invoice.classStream,
          invoice.academicYearName,
          invoice.termName,
          decimal(invoice.totalAmount),
          decimal(invoice.discountAmount),
          invoice.discountReason ?? "",
          decimal(invoice.amountPaid),
          decimal(invoice.outstandingAmount),
          invoice.status,
          invoice.dueDate ?? "",
          invoice.createdAt,
        ]),
        [""],
        ["Note", "Outstanding is the billed total minus the recorded discount and payments. This file reports the school's own records; no payment provider was contacted."],
      ];
    }

    if (exported.truncated) {
      rows.push(["Warning", `Only the first ${MAX_EXPORT_ROWS} rows are included. Narrow the export with a term to get a complete file.`]);
    }

    await withTenantContext(context.schoolId, async (tx) => {
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "FINANCE_EXPORTED",
          entityType: type === "payments" ? "FeePayment" : "StudentInvoice",
          entityId: termId ?? context.schoolId,
          details: {
            source: "finance_export",
            recordType: type,
            rowCount: type === "payments" ? exported.payments.length : exported.invoices.length,
            truncated: exported.truncated,
            ...(termId ? { termId } : {}),
          },
        },
      });
    });

    const fileName = `schooldesk-finance-${type}${termId ? `-${termId.slice(0, 8)}` : ""}.csv`;
    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${fileName}"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "SCHOOL_ACCESS_PAUSED") return NextResponse.json({ error: "This school workspace is suspended." }, { status: 403 });
    console.error("Finance export failed.", message || "Unknown error");
    return NextResponse.json({ error: "The finance export could not be generated. Try again or contact support." }, { status: 500 });
  }
}
