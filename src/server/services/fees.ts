import { parseGhsCents, ghsCentsToDecimal } from "@/lib/money";
import { withTenantContext } from "@/lib/tenancy/context";

function decimalCents(value: { toString(): string } | null) {
  return value ? parseGhsCents(value.toString()) : 0n;
}

export async function getFeeManagementData(schoolId: string) {
  return withTenantContext(schoolId, async (tx) => {
    const [
      classes,
      terms,
      feeStructures,
      feeStructureCount,
      invoiceTotals,
      paymentTotals,
      totalInvoiceCount,
      openInvoiceCount,
      invoiceRows,
      paymentRows,
    ] = await Promise.all([
      tx.schoolClass.findMany({
        where: { schoolId },
        orderBy: [{ level: "asc" }, { name: "asc" }, { stream: "asc" }],
        select: { id: true, name: true, stream: true, isActive: true },
      }),
      tx.term.findMany({
        where: { schoolId },
        orderBy: [{ startsOn: "desc" }, { termNumber: "desc" }],
        take: 60,
        include: { academicYear: { select: { id: true, name: true, status: true } } },
      }),
      tx.feeStructure.findMany({
        where: { schoolId },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          schoolClass: { select: { name: true, stream: true } },
          term: { include: { academicYear: { select: { name: true, status: true } } } },
          items: { orderBy: { name: "asc" } },
          _count: { select: { invoices: true } },
        },
      }),
      tx.feeStructure.count({ where: { schoolId } }),
      tx.studentInvoice.aggregate({
        where: { schoolId, status: { not: "VOID" } },
        _sum: { totalAmount: true, amountPaid: true },
      }),
      tx.feePayment.aggregate({ where: { schoolId }, _sum: { amount: true } }),
      tx.studentInvoice.count({ where: { schoolId, status: { not: "VOID" } } }),
      tx.studentInvoice.count({ where: { schoolId, status: { in: ["UNPAID", "PARTIAL"] } } }),
      tx.studentInvoice.findMany({
        where: { schoolId, status: { not: "VOID" } },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          student: { select: { fullName: true, admissionNumber: true } },
          schoolClass: { select: { name: true, stream: true } },
          term: { include: { academicYear: { select: { name: true } } } },
        },
      }),
      tx.feePayment.findMany({
        where: { schoolId },
        orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
        take: 20,
        include: {
          student: { select: { fullName: true, admissionNumber: true } },
          allocations: { take: 1, include: { invoice: { select: { invoiceNumber: true } } } },
        },
      }),
    ]);

    const totalAmountCents = decimalCents(invoiceTotals._sum.totalAmount);
    const amountPaidCents = decimalCents(invoiceTotals._sum.amountPaid);
    const outstandingCents = totalAmountCents > amountPaidCents ? totalAmountCents - amountPaidCents : 0n;

    return {
      classes,
      activeClassCount: classes.filter((schoolClass) => schoolClass.isActive).length,
      terms: terms.map((term) => ({
        id: term.id,
        name: term.name,
        termNumber: term.termNumber,
        status: term.status,
        startsOn: term.startsOn.toISOString().slice(0, 10),
        endsOn: term.endsOn.toISOString().slice(0, 10),
        academicYearId: term.academicYearId,
        academicYearName: term.academicYear.name,
        academicYearStatus: term.academicYear.status,
      })),
      feeStructures: feeStructures.map((structure) => ({
        id: structure.id,
        classId: structure.classId,
        className: structure.schoolClass.name,
        classStream: structure.schoolClass.stream,
        termId: structure.termId,
        termName: structure.term.name,
        termStatus: structure.term.status,
        academicYearName: structure.term.academicYear.name,
        academicYearStatus: structure.term.academicYear.status,
        name: structure.name,
        isActive: structure.isActive,
        invoiceCount: structure._count.invoices,
        items: structure.items.map((item) => ({
          id: item.id,
          name: item.name,
          amount: item.amount.toString(),
          isOptional: item.isOptional,
        })),
      })),
      feeStructureCount,
      collectedTotal: ghsCentsToDecimal(decimalCents(paymentTotals._sum.amount)),
      outstandingTotal: ghsCentsToDecimal(outstandingCents),
      totalInvoiceCount,
      openInvoiceCount,
      invoices: invoiceRows.map((invoice) => ({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        totalAmount: invoice.totalAmount.toString(),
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
      recentPayments: paymentRows.map((payment) => ({
        id: payment.id,
        receiptNumber: payment.receiptNumber,
        amount: payment.amount.toString(),
        method: payment.method,
        provider: payment.provider,
        providerReference: payment.providerReference,
        paidAt: payment.paidAt.toISOString(),
        studentName: payment.student.fullName,
        admissionNumber: payment.student.admissionNumber,
        invoiceNumber: payment.allocations[0]?.invoice.invoiceNumber ?? null,
      })),

    };
  });
}

export type FeeManagementData = Awaited<ReturnType<typeof getFeeManagementData>>;
