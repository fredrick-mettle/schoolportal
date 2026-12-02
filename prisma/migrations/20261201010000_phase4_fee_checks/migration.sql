-- Phase 4 financial invariants: keep fee and payment amounts positive and
-- keep invoice status, paid amount, and total amount consistent.
ALTER TABLE "FeeStructureItem"
  ADD CONSTRAINT "FeeStructureItem_amount_positive_check" CHECK ("amount" > 0);

ALTER TABLE "InvoiceLineItem"
  ADD CONSTRAINT "InvoiceLineItem_amount_positive_check" CHECK ("amount" > 0);

ALTER TABLE "StudentInvoice"
  ADD CONSTRAINT "StudentInvoice_amount_bounds_check"
    CHECK ("totalAmount" > 0 AND "amountPaid" >= 0 AND "amountPaid" <= "totalAmount"),
  ADD CONSTRAINT "StudentInvoice_status_amount_check"
    CHECK (
      "status" = 'VOID'
      OR ("status" = 'UNPAID' AND "amountPaid" = 0)
      OR ("status" = 'PARTIAL' AND "amountPaid" > 0 AND "amountPaid" < "totalAmount")
      OR ("status" = 'PAID' AND "amountPaid" = "totalAmount")
    );

ALTER TABLE "FeePayment"
  ADD CONSTRAINT "FeePayment_amount_positive_check" CHECK ("amount" > 0);

ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_amount_positive_check" CHECK ("amount" > 0);
