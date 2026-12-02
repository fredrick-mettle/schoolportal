import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { accraDateKey } from "@/lib/format";
import { GHS_AMOUNT_PATTERN, ghsCentsToDecimal, MAX_GHS_CENTS, parseGhsCents } from "@/lib/money";
import { withTenantContext, type TransactionClient } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const uuid = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date.");
const positiveAmount = z.string().trim().regex(GHS_AMOUNT_PATTERN, "Enter a GHS amount with up to two decimal places.").refine((value) => {
  try { return parseGhsCents(value) > 0n; } catch { return false; }
}, "Amount must be greater than zero.");

const feeItemsSchema = z.array(z.object({
  name: z.string().trim().min(2).max(80),
  amount: positiveAmount,
  isOptional: z.boolean(),
})).min(1, "Add at least one fee item.").max(30, "A fee structure can contain up to 30 items.").superRefine((items, issues) => {
  const seenNames = new Set<string>();
  items.forEach((item, index) => {
    const normalizedName = item.name.toLowerCase();
    if (seenNames.has(normalizedName)) issues.addIssue({ code: "custom", path: [index, "name"], message: "Fee item names must be unique within a structure." });
    seenNames.add(normalizedName);
  });
  if (items.every((item) => item.isOptional)) {
    issues.addIssue({ code: "custom", path: [], message: "Add at least one required fee item before saving the structure." });
  }
  const requiredTotal = items.reduce((total, item) => {
    if (item.isOptional) return total;
    try { return total + parseGhsCents(item.amount); } catch { return total; }
  }, 0n);
  if (requiredTotal > MAX_GHS_CENTS) issues.addIssue({ code: "custom", path: [], message: "Required fees exceed the maximum invoice amount." });
});

const createStructureSchema = z.object({
  action: z.literal("create-fee-structure"),
  classId: uuid,
  termId: uuid,
  name: z.string().trim().min(2).max(100),
  items: feeItemsSchema,
});
const updateStructureSchema = z.object({
  action: z.literal("update-fee-structure"),
  structureId: uuid,
  name: z.string().trim().min(2).max(100),
  items: feeItemsSchema,
});
const generateInvoicesSchema = z.object({
  action: z.literal("generate-invoices"),
  structureId: uuid,
  dueDate: dateOnly.nullable().optional(),
});
const searchFeesSchema = z.object({ action: z.literal("search-fees"), query: z.string().trim().max(100) });
const recordPaymentSchema = z.object({
  action: z.literal("record-payment"),
  requestId: uuid,
  invoiceId: uuid,
  amount: positiveAmount,
  method: z.enum(["CASH", "MOMO", "BANK_TRANSFER"]),
  provider: z.string().trim().max(80).optional().default(""),
  providerReference: z.string().trim().max(120).optional().default(""),
  note: z.string().trim().max(300).optional().default(""),
}).superRefine((payload, issues) => {
  if (payload.method !== "CASH" && payload.providerReference.length < 2) {
    issues.addIssue({ code: "custom", path: ["providerReference"], message: "Enter the MoMo or bank transaction reference for this payment." });
  }
});
const nonNegativeAmount = z.string().trim().regex(GHS_AMOUNT_PATTERN, "Enter a GHS amount with up to two decimal places.").refine((value) => {
  try { return parseGhsCents(value) >= 0n; } catch { return false; }
}, "Amount cannot be negative.");
const applyDiscountSchema = z.object({
  action: z.literal("apply-discount"),
  invoiceId: uuid,
  discountAmount: nonNegativeAmount,
  discountReason: z.string().trim().max(300).optional().default(""),
}).superRefine((payload, issues) => {
  try {
    if (parseGhsCents(payload.discountAmount) > 0n && payload.discountReason.length < 2) {
      issues.addIssue({ code: "custom", path: ["discountReason"], message: "Enter a short reason for the discount, such as a scholarship or fee waiver." });
    }
  } catch {
    // The amount format is reported by the field-level validation above.
  }
});
const reversePaymentSchema = z.object({
  action: z.literal("reverse-payment"),
  paymentId: uuid,
  reason: z.string().trim().min(2).max(300, "Reversal reasons are limited to 300 characters."),
});
const payloadSchema = z.discriminatedUnion("action", [
  searchFeesSchema,
  createStructureSchema,
  updateStructureSchema,
  generateInvoicesSchema,
  recordPaymentSchema,
  applyDiscountSchema,
  reversePaymentSchema,
]);

type PaymentPayload = z.infer<typeof recordPaymentSchema>;

type ExistingPayment = {
  id: string;
  studentId: string;
  amount: Prisma.Decimal;
  method: string;
  provider: string | null;
  providerReference: string | null;
  note: string | null;
  receiptNumber: string;
  allocations: Array<{ invoiceId: string; amount: Prisma.Decimal }>;
};

class FeeActionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function dateAtUtcMidnight(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function isPrismaConflict(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}

async function writeAudit(
  tx: TransactionClient,
  schoolId: string,
  actorUserId: string,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, string | number | boolean | null>,
) {
  await tx.schoolAuditLog.create({
    data: { schoolId, actorUserId, action, entityType, entityId, details },
  });
}

function paymentReceiptNumber(requestId: string) {
  return `RCP-${requestId.toUpperCase()}`;
}

function matchesPaymentReplay(
  existing: ExistingPayment,
  payload: PaymentPayload,
  invoiceId: string,
  amountCents: bigint,
) {
  const provider = payload.method === "CASH" ? null : payload.provider || null;
  const providerReference = payload.method === "CASH" ? null : payload.providerReference || null;
  const note = payload.note || null;
  return existing.method === payload.method
    && existing.provider === provider
    && existing.providerReference === providerReference
    && existing.note === note
    && parseGhsCents(existing.amount.toString()) === amountCents
    && existing.allocations.length === 1
    && existing.allocations[0]?.invoiceId === invoiceId
    && parseGhsCents(existing.allocations[0].amount.toString()) === amountCents;
}

async function resolvePaymentReplay(
  tx: TransactionClient,
  schoolId: string,
  payload: PaymentPayload,
) {
  const receiptNumber = paymentReceiptNumber(payload.requestId);
  const existing = await tx.feePayment.findFirst({
    where: { schoolId, receiptNumber },
    include: { allocations: true },
  }) as ExistingPayment | null;
  if (!existing) return null;
  const amountCents = parseGhsCents(payload.amount);
  const invoiceId = payload.invoiceId;
  if (matchesPaymentReplay(existing, payload, invoiceId, amountCents)) {
    return {
      message: `Payment was already recorded. No duplicate was created. Receipt ${existing.receiptNumber}.`,
      paymentId: existing.id,
      receiptNumber: existing.receiptNumber,
      replayed: true,
    };
  }
  throw new FeeActionError(409, "This payment request has already been used for a different payment. Check the receipt history before trying again.");
}

async function searchInvoices(tx: TransactionClient, schoolId: string, query: string) {
  const where = {
    schoolId,
    status: { not: "VOID" as const },
    ...(query ? {
      OR: [
        { invoiceNumber: { contains: query, mode: "insensitive" as const } },
        { student: { is: { fullName: { contains: query, mode: "insensitive" as const } } } },
        { student: { is: { admissionNumber: { contains: query, mode: "insensitive" as const } } } },
      ],
    } : {}),
  };
  const [invoices, totalInvoices] = await Promise.all([
    tx.studentInvoice.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        student: { select: { fullName: true, admissionNumber: true } },
        schoolClass: { select: { name: true, stream: true } },
        term: { include: { academicYear: { select: { name: true } } } },
      },
    }),
    tx.studentInvoice.count({ where }),
  ]);
  return {
    invoices: invoices.map((invoice) => ({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      totalAmount: invoice.totalAmount.toString(),
      discountAmount: invoice.discountAmount.toString(),
      discountReason: invoice.discountReason,
      amountPaid: invoice.amountPaid.toString(),
      status: invoice.status,
      dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null,
      createdAt: invoice.createdAt.toISOString(),
      studentName: invoice.student.fullName,
      admissionNumber: invoice.student.admissionNumber,
      className: invoice.schoolClass.name,
      classStream: invoice.schoolClass.stream,
      termName: invoice.term.name,
      academicYearName: invoice.term.academicYear.name,
    })),
    totalInvoices,
  };
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 });
  if (!context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "BURSAR")) {
    return NextResponse.json({ error: "Only school administrators, headteachers, or the bursar can manage school fees." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > 65_536) return NextResponse.json({ error: "Fee request is too large." }, { status: 413 });
  let bodyText: string;
  try { bodyText = await request.text(); } catch { return NextResponse.json({ error: "Send a valid fee form." }, { status: 400 }); }
  if (Buffer.byteLength(bodyText, "utf8") > 65_536) return NextResponse.json({ error: "Fee request is too large." }, { status: 413 });
  let rawBody: unknown;
  try { rawBody = JSON.parse(bodyText); } catch { return NextResponse.json({ error: "Send a valid fee form." }, { status: 400 }); }
  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the fee fields." }, { status: 400 });
  const payload = parsed.data;

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new FeeActionError(403, "This school workspace is suspended.");

      switch (payload.action) {
        case "search-fees":
          return searchInvoices(tx, context.schoolId, payload.query);

        case "create-fee-structure": {
          const [schoolClass, term] = await Promise.all([
            tx.schoolClass.findFirst({ where: { id: payload.classId, schoolId: context.schoolId, isActive: true } }),
            tx.term.findFirst({ where: { id: payload.termId, schoolId: context.schoolId }, include: { academicYear: { select: { status: true } } } }),
          ]);
          if (!schoolClass) throw new FeeActionError(400, "Choose an active class from this school.");
          if (!term || term.status === "COMPLETED" || term.academicYear.status === "COMPLETED") throw new FeeActionError(400, "Choose a term in a planned or active academic year from this school.");
          const structure = await tx.feeStructure.create({
            data: {
              schoolId: context.schoolId,
              classId: schoolClass.id,
              termId: term.id,
              name: payload.name,
            },
          });
          await tx.feeStructureItem.createMany({
            data: payload.items.map((item) => ({
              schoolId: context.schoolId,
              feeStructureId: structure.id,
              name: item.name,
              amount: new Prisma.Decimal(item.amount),
              isOptional: item.isOptional,
            })),
          });
          await writeAudit(tx, context.schoolId, context.userId, "FEE_STRUCTURE_CREATED", "FeeStructure", structure.id, {
            source: "fee_management",
            classId: schoolClass.id,
            termId: term.id,
            itemCount: payload.items.length,
          });
          return { message: "Fee structure saved.", structureId: structure.id };
        }

        case "update-fee-structure": {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "FeeStructure"
            WHERE "id" = ${payload.structureId}::uuid AND "schoolId" = ${context.schoolId}::uuid
            FOR UPDATE
          `;
          if (!locked.length) throw new FeeActionError(404, "Fee structure not found in this school.");
          const structure = await tx.feeStructure.findFirst({
            where: { id: payload.structureId, schoolId: context.schoolId },
            include: { term: { include: { academicYear: { select: { status: true } } } } },
          });
          if (!structure) throw new FeeActionError(404, "Fee structure not found in this school.");
          if (structure.term.status === "COMPLETED" || structure.term.academicYear.status === "COMPLETED") throw new FeeActionError(409, "Completed-year fee structures are locked.");
          const invoiceCount = await tx.studentInvoice.count({ where: { schoolId: context.schoolId, feeStructureId: structure.id } });
          if (invoiceCount > 0) throw new FeeActionError(409, "This fee structure is locked because invoices have already been generated from it.");
          await tx.feeStructureItem.deleteMany({ where: { schoolId: context.schoolId, feeStructureId: structure.id } });
          await tx.feeStructure.update({ where: { id: structure.id }, data: { name: payload.name, isActive: true } });
          await tx.feeStructureItem.createMany({
            data: payload.items.map((item) => ({
              schoolId: context.schoolId,
              feeStructureId: structure.id,
              name: item.name,
              amount: new Prisma.Decimal(item.amount),
              isOptional: item.isOptional,
            })),
          });
          await writeAudit(tx, context.schoolId, context.userId, "FEE_STRUCTURE_UPDATED", "FeeStructure", structure.id, {
            source: "fee_management",
            itemCount: payload.items.length,
          });
          return { message: "Fee structure updated.", structureId: structure.id };
        }

        case "generate-invoices": {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "FeeStructure"
            WHERE "id" = ${payload.structureId}::uuid AND "schoolId" = ${context.schoolId}::uuid
            FOR UPDATE
          `;
          if (!locked.length) throw new FeeActionError(404, "Fee structure not found in this school.");
          const structure = await tx.feeStructure.findFirst({
            where: { id: payload.structureId, schoolId: context.schoolId },
            include: {
              schoolClass: { select: { id: true, isActive: true } },
              term: { include: { academicYear: { select: { id: true, status: true } } } },
              items: { orderBy: { name: "asc" } },
            },
          });
          if (!structure || !structure.isActive) throw new FeeActionError(400, "This fee structure is not active.");
          if (!structure.schoolClass.isActive) throw new FeeActionError(400, "The class for this fee structure is archived.");
          if (structure.term.status === "COMPLETED" || structure.term.academicYear.status === "COMPLETED") throw new FeeActionError(400, "Invoices can only be generated for planned or active academic years.");
          const requiredItems = structure.items.filter((item) => !item.isOptional);
          if (!requiredItems.length) throw new FeeActionError(400, "Add at least one required fee item before generating invoices.");
          const totalCents = requiredItems.reduce((sum, item) => sum + parseGhsCents(item.amount.toString()), 0n);
          if (totalCents <= 0n || totalCents > MAX_GHS_CENTS) throw new FeeActionError(400, "The required fees do not form a valid invoice total.");
          const dueDateKey = payload.dueDate ?? null;
          const termStartsOn = structure.term.startsOn.toISOString().slice(0, 10);
          const termEndsOn = structure.term.endsOn.toISOString().slice(0, 10);
          if (dueDateKey && (dueDateKey < termStartsOn || dueDateKey > termEndsOn)) {
            throw new FeeActionError(400, "Invoice due date must fall within the selected term.");
          }

          const enrollments = await tx.studentEnrollment.findMany({
            where: {
              schoolId: context.schoolId,
              classId: structure.classId,
              academicYearId: structure.term.academicYearId,
              status: "ACTIVE",
              isCurrent: true,
              student: { is: { status: "ACTIVE" } },
            },
            orderBy: { student: { fullName: "asc" } },
            take: 501,
            include: { student: { select: { id: true, admissionNumber: true } } },
          });
          if (!enrollments.length) throw new FeeActionError(400, "No active students are currently enrolled in this class and academic year.");
          if (enrollments.length > 500) throw new FeeActionError(400, "This class exceeds the 500-student invoice batch limit. No invoices were created; contact support before proceeding.");

          const existingInvoices = await tx.studentInvoice.findMany({
            where: {
              schoolId: context.schoolId,
              termId: structure.termId,
              studentId: { in: enrollments.map((enrollment) => enrollment.student.id) },
            },
            select: { studentId: true },
          });
          const alreadyInvoiced = new Set(existingInvoices.map((invoice) => invoice.studentId));
          let createdCount = 0;
          for (const enrollment of enrollments) {
            const student = enrollment.student;
            if (alreadyInvoiced.has(student.id)) continue;
            const invoice = await tx.studentInvoice.create({
              data: {
                schoolId: context.schoolId,
                studentId: student.id,
                classId: structure.classId,
                termId: structure.termId,
                feeStructureId: structure.id,
                invoiceNumber: `INV-${accraDateKey().replaceAll("-", "")}-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`,
                totalAmount: new Prisma.Decimal(ghsCentsToDecimal(totalCents)),
                amountPaid: new Prisma.Decimal("0.00"),
                status: "UNPAID",
                dueDate: dueDateKey ? dateAtUtcMidnight(dueDateKey) : null,
              },
            });
            await tx.invoiceLineItem.createMany({
              data: requiredItems.map((item) => ({
                schoolId: context.schoolId,
                invoiceId: invoice.id,
                name: item.name,
                amount: item.amount,
              })),
            });
            createdCount += 1;
          }
          const skippedCount = enrollments.length - createdCount;
          if (createdCount > 0) {
            await writeAudit(tx, context.schoolId, context.userId, "FEE_INVOICES_GENERATED", "FeeStructure", structure.id, {
              source: "fee_management",
              classId: structure.classId,
              termId: structure.termId,
              createdCount,
              skippedCount,
              totalAmount: ghsCentsToDecimal(totalCents),
            });
          }
          return {
            message: createdCount
              ? `${createdCount} invoice${createdCount === 1 ? "" : "s"} generated; ${skippedCount} existing invoice${skippedCount === 1 ? " was" : "s were"} left unchanged.`
              : "All eligible students already have an invoice for this term. No duplicates were created.",
            createdCount,
            skippedCount,
          };
        }

        case "record-payment": {
          const amountCents = parseGhsCents(payload.amount);
          const receiptNumber = paymentReceiptNumber(payload.requestId);
          const replay = await resolvePaymentReplay(tx, context.schoolId, payload);
          if (replay) return replay;

          const invoices = await tx.$queryRaw<Array<{
            id: string;
            studentId: string;
            status: string;
            totalAmount: string;
            discountAmount: string;
            amountPaid: string;
          }>>`
            SELECT "id", "studentId", "status"::text AS "status",
              "totalAmount"::text AS "totalAmount", "discountAmount"::text AS "discountAmount",
              "amountPaid"::text AS "amountPaid"
            FROM "StudentInvoice"
            WHERE "id" = ${payload.invoiceId}::uuid AND "schoolId" = ${context.schoolId}::uuid
            FOR UPDATE
          `;
          const invoice = invoices[0];
          if (!invoice) throw new FeeActionError(404, "Invoice not found in this school.");
          const replayAfterLock = await resolvePaymentReplay(tx, context.schoolId, payload);
          if (replayAfterLock) return replayAfterLock;
          if (invoice.status === "VOID") throw new FeeActionError(409, "Voided invoices cannot receive payments.");

          const totalCents = parseGhsCents(invoice.totalAmount) - parseGhsCents(invoice.discountAmount);
          const paidCents = parseGhsCents(invoice.amountPaid);
          const balanceCents = totalCents - paidCents;
          if (balanceCents <= 0n) throw new FeeActionError(409, "This invoice is already fully paid.");
          if (amountCents > balanceCents) throw new FeeActionError(400, `Payment exceeds the outstanding balance of GH₵${ghsCentsToDecimal(balanceCents)}.`);

          const provider = payload.method === "CASH" ? null : payload.provider || null;
          const providerReference = payload.method === "CASH" ? null : payload.providerReference || null;
          const note = payload.note || null;
          const payment = await tx.feePayment.create({
            data: {
              schoolId: context.schoolId,
              studentId: invoice.studentId,
              amount: new Prisma.Decimal(ghsCentsToDecimal(amountCents)),
              method: payload.method,
              provider,
              providerReference,
              receiptNumber,
              note,
              recordedByMembershipId: context.membershipId,
            },
          });
          const newPaidCents = paidCents + amountCents;
          const newStatus = newPaidCents === totalCents ? "PAID" : "PARTIAL";
          await tx.paymentAllocation.create({
            data: {
              schoolId: context.schoolId,
              paymentId: payment.id,
              invoiceId: invoice.id,
              amount: new Prisma.Decimal(ghsCentsToDecimal(amountCents)),
            },
          });
          await tx.studentInvoice.update({
            where: { id: invoice.id },
            data: { amountPaid: new Prisma.Decimal(ghsCentsToDecimal(newPaidCents)), status: newStatus },
          });
          await writeAudit(tx, context.schoolId, context.userId, "FEE_PAYMENT_RECORDED", "FeePayment", payment.id, {
            source: "fee_management",
            receiptNumber,
            invoiceId: invoice.id,
            amount: ghsCentsToDecimal(amountCents),
            method: payload.method,
          });
          return {
            message: `Payment recorded. Receipt ${receiptNumber}.`,
            paymentId: payment.id,
            receiptNumber,
            invoiceStatus: newStatus,
            amountPaid: ghsCentsToDecimal(newPaidCents),
            outstandingBalance: ghsCentsToDecimal(totalCents - newPaidCents),
            replayed: false,
          };
        }

        case "apply-discount": {
          const discountCents = parseGhsCents(payload.discountAmount);
          const reason = payload.discountReason.trim() || null;
          const rows = await tx.$queryRaw<Array<{ id: string; studentId: string; status: string; totalAmount: string; discountAmount: string; amountPaid: string }>>`
            SELECT "id", "studentId", "status"::text AS "status",
              "totalAmount"::text AS "totalAmount", "discountAmount"::text AS "discountAmount",
              "amountPaid"::text AS "amountPaid"
            FROM "StudentInvoice"
            WHERE "id" = ${payload.invoiceId}::uuid AND "schoolId" = ${context.schoolId}::uuid
            FOR UPDATE
          `;
          const invoice = rows[0];
          if (!invoice) throw new FeeActionError(404, "Invoice not found in this school.");
          if (invoice.status === "VOID") throw new FeeActionError(409, "Voided invoices cannot carry discounts.");
          const totalCents = parseGhsCents(invoice.totalAmount);
          const currentDiscountCents = parseGhsCents(invoice.discountAmount);
          const paidCents = parseGhsCents(invoice.amountPaid);
          const netCents = totalCents - discountCents;
          if (discountCents === 0n && currentDiscountCents === 0n) throw new FeeActionError(400, "This invoice has no discount to remove.");
          if (netCents <= 0n) throw new FeeActionError(400, `A discount must leave at least GH₵0.01 due on the invoice. The billed total is GH₵${ghsCentsToDecimal(totalCents)}.`);
          if (paidCents > netCents) throw new FeeActionError(409, `Payments of GH₵${ghsCentsToDecimal(paidCents)} already exceed the discounted total of GH₵${ghsCentsToDecimal(netCents)}. Reverse the overpayment first.`);
          const newStatus = paidCents === netCents ? "PAID" : paidCents > 0n ? "PARTIAL" : "UNPAID";
          if (discountCents > 0n && !reason) throw new FeeActionError(400, "Enter a short reason for the discount.");
          await tx.studentInvoice.update({
            where: { id: invoice.id },
            data: {
              discountAmount: new Prisma.Decimal(ghsCentsToDecimal(discountCents)),
              discountReason: discountCents === 0n ? null : reason,
              status: newStatus as "PAID" | "PARTIAL" | "UNPAID",
            },
          });
          await writeAudit(tx, context.schoolId, context.userId, "FEE_INVOICE_DISCOUNT_APPLIED", "StudentInvoice", invoice.id, {
            source: "fee_management",
            studentId: invoice.studentId,
            discountAmount: ghsCentsToDecimal(discountCents),
            amountDue: ghsCentsToDecimal(netCents),
            status: newStatus,
          });
          return {
            message: discountCents === 0n
              ? `Discount removed. The student now owes the full billed amount of GH₵${ghsCentsToDecimal(netCents)}.`
              : `Discount of GH₵${ghsCentsToDecimal(discountCents)} applied. The student now owes GH₵${ghsCentsToDecimal(netCents)}.`,
            invoiceId: invoice.id,
            discountAmount: ghsCentsToDecimal(discountCents),
            amountDue: ghsCentsToDecimal(netCents),
            outstandingBalance: ghsCentsToDecimal(netCents - paidCents),
            invoiceStatus: newStatus,
          };
        }

        case "reverse-payment": {
          const paymentRows = await tx.$queryRaw<Array<{ id: string; studentId: string; status: string; amount: string; receiptNumber: string }>>`
            SELECT "id", "studentId", "status"::text AS "status", "amount"::text AS "amount", "receiptNumber"
            FROM "FeePayment"
            WHERE "id" = ${payload.paymentId}::uuid AND "schoolId" = ${context.schoolId}::uuid
            FOR UPDATE
          `;
          const payment = paymentRows[0];
          if (!payment) throw new FeeActionError(404, "Payment not found in this school.");
          if (payment.status !== "RECORDED") throw new FeeActionError(409, "This payment has already been reversed.");
          const allocations = await tx.$queryRaw<Array<{ invoiceId: string; amount: string }>>`
            SELECT allocation."invoiceId"::text AS "invoiceId", allocation."amount"::text AS "amount"
            FROM "PaymentAllocation" AS allocation
            WHERE allocation."schoolId" = ${context.schoolId}::uuid
              AND allocation."paymentId" = ${payment.id}::uuid
            ORDER BY allocation."createdAt"
          `;
          if (!allocations.length) throw new FeeActionError(409, "This payment has no invoice allocation to reverse.");
          let reversedCents = 0n;
          for (const allocation of allocations) {
            const invoiceRows = await tx.$queryRaw<Array<{ id: string; status: string; totalAmount: string; discountAmount: string; amountPaid: string }>>`
              SELECT invoice."id", invoice."status"::text AS "status",
                invoice."totalAmount"::text AS "totalAmount", invoice."discountAmount"::text AS "discountAmount",
                invoice."amountPaid"::text AS "amountPaid"
              FROM "StudentInvoice" AS invoice
              WHERE invoice."id" = ${allocation.invoiceId}::uuid AND invoice."schoolId" = ${context.schoolId}::uuid
              FOR UPDATE
            `;
            const invoice = invoiceRows[0];
            if (!invoice) throw new FeeActionError(409, "The invoice allocated to this payment is no longer available.");
            const allocatedCents = parseGhsCents(allocation.amount);
            const paidCents = parseGhsCents(invoice.amountPaid);
            const netCents = parseGhsCents(invoice.totalAmount) - parseGhsCents(invoice.discountAmount);
            if (allocatedCents > paidCents) throw new FeeActionError(409, "The invoice no longer shows this payment as received, so it cannot be reversed.");
            const newPaidCents = paidCents - allocatedCents;
            const newStatus = invoice.status === "VOID" ? "VOID" : newPaidCents <= 0n ? "UNPAID" : newPaidCents >= netCents ? "PAID" : "PARTIAL";
            await tx.studentInvoice.update({
              where: { id: invoice.id },
              data: {
                amountPaid: new Prisma.Decimal(ghsCentsToDecimal(newPaidCents < 0n ? 0n : newPaidCents)),
                status: newStatus as "PAID" | "PARTIAL" | "UNPAID" | "VOID",
              },
            });
            reversedCents += allocatedCents;
          }
          await tx.feePayment.update({
            where: { id: payment.id },
            data: {
              status: "REVERSED",
              reversedAt: new Date(),
              reversedByMembershipId: context.membershipId,
              reversalReason: payload.reason,
            },
          });
          await writeAudit(tx, context.schoolId, context.userId, "FEE_PAYMENT_REVERSED", "FeePayment", payment.id, {
            source: "fee_management",
            receiptNumber: payment.receiptNumber,
            amount: ghsCentsToDecimal(reversedCents),
            reasonLength: payload.reason.length,
          });
          return {
            message: `Receipt ${payment.receiptNumber} reversed. GH₵${ghsCentsToDecimal(reversedCents)} is outstanding again; refund the payer outside the portal and keep their proof of the reversal.`,
            paymentId: payment.id,
            reversedAmount: ghsCentsToDecimal(reversedCents),
          };
        }

      }
    });
    return NextResponse.json(result, { status: payload.action === "create-fee-structure" ? 201 : 200 });
  } catch (error) {
    if (error instanceof FeeActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (isPrismaConflict(error)) {
      if (payload.action === "record-payment") {
        try {
          const replay = await withTenantContext(context.schoolId, (tx) => resolvePaymentReplay(tx, context.schoolId, payload));
          if (replay) return NextResponse.json(replay);
        } catch (replayError) {
          if (replayError instanceof FeeActionError) return NextResponse.json({ error: replayError.message }, { status: replayError.status });
        }
      }
      return NextResponse.json({ error: "A record or payment reference with those details already exists. Check the fee history before retrying." }, { status: 409 });
    }
    console.error("Fee management request failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The fee request could not be completed. Try again or contact support." }, { status: 500 });
  }
}
