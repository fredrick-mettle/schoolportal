# SchoolDesk user guide — Phases 1–11

## School administrator / headteacher

### Register and sign in

1. Open the SchoolDesk homepage and choose **Get started**.
2. Enter the school name, administrator name, email, Ghana phone number, password, and privacy consent.
3. SchoolDesk creates an active school workspace and displays its school code on the sign-in link.
4. Sign in with the administrator email and password. Use the school code if requested.

### Set up the school workspace

1. From **Overview**, choose **School setup**. Only a School Admin or Headteacher can open this page.
2. In **School profile**, add the contact/address details and headteacher name, then save.
3. In **Academic calendar**, create an academic year (for example, `2026/2027`) and add its terms. Term dates must fall inside the academic-year dates.
4. Select **Set active** on the current term. This also activates that term's academic year and marks the previously active term/year completed. A school may have at most one active year and one active term.
5. In **Classes & subjects**, add each class (for example, KG 1, Primary 4, or JHS 2), optional stream/level, and subjects. Archive a class/subject instead of deleting it; historical records are retained.
6. In **Teachers & assignments**, create a teacher account, then assign the teacher to an active class and subject for an academic year.

Teacher accounts use an initial password set by the administrator. At first sign-in, the teacher must choose a new password before opening the school workspace; SchoolDesk then signs them out, and they sign in again with that new password. SchoolDesk does **not** email, SMS, or WhatsApp credentials. Share the initial password through a secure school-approved channel; it is not sent or shown by any provider. Password reset/recovery and provider-backed invitations are not implemented yet. SchoolDesk does not record a teacher's privacy-notice acknowledgment, so the school must provide its staff privacy notice and determine the appropriate lawful basis for entering staff details.

All profile, calendar, class, subject, teacher, and assignment changes are validated on the server, scoped to the signed-in school, and written to the school audit log. Do not share a staff login between people.

### Manage students and guardian contacts

1. Open **Students** from the school workspace. The directory is restricted to School Admins and Headteachers.
2. If the school has no active academic year or class, finish those steps in **School setup** first.
3. Enter a unique admission number, student name, optional date of birth/gender, class, active academic year, and enrollment start date.
4. Optionally add up to four guardian contacts with a Ghana phone number, relationship, optional email, and one primary contact. Duplicate contact details already tied to an incompatible account are rejected for review.
5. Search by name or admission number; search terms are sent in the request body and are not added to the page URL. Edit a student profile or mark a student as left/archive the record. These actions close any current enrollment but retain history; records are not hard-deleted.

An active student record may carry one private profile photograph. Open the student’s details and use **Student photo** to upload a JPEG, PNG, or WebP image of at most 2 MB, replace the stored image, or remove it. Photos are stored inside the school’s own database records, are visible only to School Admins, Headteachers, and Teachers, and can only be changed by a School Admin or Headteacher; uploads and removals are audit-logged. Photographs are still not shown to parents because parent access is not enabled. Obtain the school’s required parental consent before attaching a child’s image.

Guardian contacts are stored as invited school memberships for future parent access. They cannot sign in yet; no OTP, SMS, WhatsApp message, or invitation is sent. Parent access is not enabled. Class transfers, re-enrollment, guardian editing after creation, bulk import, and guardian-consent recording are not implemented. Before entering child data, the school must verify its lawful authority, provide required privacy notices, and obtain any required parent/guardian consent; the current form does not capture consent.

### Manage class fees and invoices

School Admins and Headteachers can use **School fees**, as can the Bursar. Teachers and parents cannot access the finance workspace.

1. In **Fee structures and invoices**, create one fee structure for a class and planned/active term. Add a name and one or more fee items with amounts in Ghana cedis. Mark an item optional when it should not be included in the standard invoice.
2. Review the required lines and save. You may edit a structure until invoices have been generated. After that, its fee items are locked to preserve the invoice history.
3. Select the saved structure and choose an optional due date within the term. **Generate missing invoices** applies required fee lines to active students who have a current enrollment in that class for the term's academic year. Optional items are not automatically billed. Students who already have an invoice for that term are skipped; rerunning generation does not create duplicates or overwrite invoices.
4. Search invoices by invoice number, admission number, or student name. Search is sent in the request body rather than included in the page URL. The page returns at most 100 matches at a time.
5. To enter a payment, select an open invoice and record the amount received. Cash is available without a provider reference; MoMo and bank-transfer entries require a transaction reference. A payment may be a partial instalment, but cannot exceed the invoice balance. Each receipt is allocated to that one invoice.
6. Check the receipt number in the recent payment list. Repeated submission with the same request ID is protected against creating a duplicate.

Only record money the school has received and verified. This screen records the school's report of a payment; it does not connect to a bank, verify MoMo, process online checkout, or send a receipt to a parent.

**Discounts and waivers.** Under **Discounts and waivers**, choose the invoice, enter the *total* discount you want on that invoice (not an extra amount), and give a reason such as a scholarship or partial waiver. A discount lowers the amount due, cannot remove the whole invoice balance, and cannot fall below what the student has already paid. Enter `0.00` to remove an existing discount. The invoice status and school totals recalculate, and every change is audit-logged.

**Reversing a payment.** Under **Reverse a payment**, choose the recorded receipt and explain why (for example, a duplicate entry or a transfer that bounced). The receipt amount returns to the student balance, the invoice status recalculates, and the payment row stays on file marked as reversed with your reason and the time of the correction. Payment amounts, receipt numbers, and allocations can never be edited or deleted — reverse the entry and record a new payment instead. Reversing does not move money: refund the payer through the school's normal process and keep their proof of the reversal. Provider-backed refunds and online checkout are not enabled.

### Mark daily attendance

1. Open **Attendance**. School Admins and Headteachers can choose any active class. Teachers can only see classes assigned to them for the active academic year; Bursars and Parents cannot access the page.
2. Choose a class and a date within the active term. Future dates and dates outside the active term are not editable. The roster includes active students enrolled in that class on the selected date.
3. Select **Present**, **Absent**, **Late**, or **Excused** for each student. New rows start unmarked, and saving leaves unmarked students unchanged. **Mark all present** is an explicit shortcut if the whole class is present.
4. Save marks. The default school lock window allows changes for today and the previous three calendar days. Older dates are read-only; the lock window cannot currently be changed in the UI. Existing marks can be corrected within the open window by selecting the right status, but cannot be cleared/deleted.
5. Optional notes should be brief. Do not enter sensitive health or personal details. Attendance changes are recorded in the school audit log. No parent alerts or messages are sent.

The school overview's attendance totals and seven-day chart update from saved attendance records. Attendance does not currently produce term reports or exports.

### Enter marks and configure assessment grades

1. Open **Results**. School Admins and Headteachers can work with active class/subject assignments for the current academic year. Teachers can only use class/subject pairs assigned to them; Bursars and Parents cannot access the workspace.
2. Before or after entering raw marks, a School Admin or Headteacher can configure **Assessment grade scale** for the active academic year. Add the grade labels and minimum percentage thresholds approved by the school; SchoolDesk supplies no default grading policy. Include one 0% threshold. Thresholds are inclusive, and the highest threshold less than or equal to a student's percentage applies.
3. Choose a class and subject, then create an assessment with a short title, a date inside the active term, and a maximum mark from 0.01 to 1,000. Assessment titles must be unique within that class, subject, and term.
4. Enter each student's mark from zero up to the assessment maximum, using at most two decimal places. The roster includes active students whose current class enrollment covers the assessment date. A class roster over 500 students is not editable. If a scale is configured, the page previews the derived grade for that assessment mark.
5. Save the entered marks. Blank students are left unchanged. Existing marks can be corrected while the term and year remain active, but cannot be cleared or deleted. Changes are recorded in the school audit log.
6. Choose **Export CSV** to download the selected assessment roster and raw marks. Students enrolled on the assessment date are included; a blank score means no mark was entered. The export remains raw marks (not grade results), is audit-logged, and is limited to 500 students.

A per-assessment percentage is calculated as `score ÷ maximum × 100`, rounded half-up to the nearest 0.01 percentage point. A mark correction updates its derived grade. The first scale may be configured after marks exist and then applies to those marks. Once any grade scale exists and at least one mark has been saved in that academic year, the scale becomes read-only for that year.

Every assessment carries a **term weight** (1 by default) that decides how strongly it counts. Set it when creating the assessment, or use **Change weight** on the assessment screen while results are not finalized; a weight of 0.5 counts half as much as 1 and a weight of 2 counts twice. Percentages are computed against each assessment's own maximum first, so a 12.5 out of 25 quiz and a 40 out of 80 test contribute the same percentage at equal weight.

The **Term result preview** for the selected class/subject combines eligible assessments by those weights. A student is eligible for an assessment only when currently enrolled in that class on its date. If any eligible assessment mark is missing, the preview shows **Incomplete**—it does not assume zero. Complete averages are rounded half-up to 0.01% and use the configured grade bands when available. The preview recalculates from saved marks until results are finalized. Parent access and result notifications are not enabled.

To finalize, choose **Finalize term results** for the selected class and subject in the active term. School Admins, Headteachers, and the assigned teacher may finalize; incomplete students are included with their incomplete status preserved. Finalization saves a frozen snapshot and locks assessments and marks for that class and subject. Only a School Admin or Headteacher can choose **Reopen results**; reopening is audited and allows corrections only while the term and academic year remain active. Reopening does not reactivate a completed term or year. Finalized results are internal staff snapshots until a parent portal exists.

### Add comments, sign off, and publish finalized results

1. After finalizing a class and subject, open **Comments, sign-off, and publication** on the **Results** page. Choose a student and save a **teacher remark**; School Admins and Headteachers may also add a **moderation comment** and a **headteacher comment**. Comments may be corrected but not emptied, and every save is audit-logged.
2. A School Admin or Headteacher may then **Sign off results**, optionally with a sign-off note (for example, the moderation meeting and date). Sign-off is blocked until every student in the snapshot has a teacher remark, so no student is published without a comment.
3. Once signed off, choose **Publish to parents** to mark the snapshot published. **Unpublish** withdraws it again. Reopening finalized results also withdraws the sign-off and publication.
4. Publication is a readiness flag inside SchoolDesk in this build: no parent portal, email, or SMS delivery exists yet, so nothing is sent or shown to families.

### Print or export a report card

1. Open **Report cards**. School Admins, Headteachers, and assigned Teachers can use it; Bursars and Parents cannot.
2. Choose a student and a term that has finalized snapshots, then **Load report card**. The card lists every subject the student has a finalized snapshot for — class, marks recorded, weighted average, grade, the teacher remark, moderation and headteacher comments, and whether the snapshot is finalized, signed off, or published — plus the overall average and the term attendance roll-up.
3. Use **Print report card** for a paper or PDF copy (the app chrome is hidden when printing) or **Download CSV** for a spreadsheet copy. A teacher only sees subjects assigned to them; school leadership sees all subjects in the school.
4. The **finalized snapshot** list under the picker shows every snapshot you may see with its student count, complete/incomplete count, and whether it still needs sign-off or publication. It is a progress checklist for leadership — nothing is sent to families from this page.
4. Both the view and the CSV export are audit-logged and stay inside the school tenant. Report cards are staff documents while the parent portal remains unimplemented.

### Dashboard

The school overview shows live student, teacher, attendance, and fee totals already present in the database. A new school shows empty states for modules that are not enabled; the overview does not create sample data.

## Super Admin

1. Create the initial Super Admin through the documented controlled seed process or database bootstrap.
2. Sign in with that account to open `/platform`.
3. Open **Schools** to review workspace summaries and activate/suspend school access.

The current console does not bill schools or calculate platform revenue. It does not show individual student records.

## Bursar / accountant

The dashboard is finance-scoped: it shows recorded school-fee totals, discounts applied, outstanding invoices, and recent payments. Use **School fees** to manage fee structures, generate invoices, apply a discount or waiver with a reason, search balances, record verified cash/MoMo/bank-transfer payments, and reverse a wrongly entered receipt. It does not show attendance or academic-result information. Reversals correct the school's own record — money is never moved by SchoolDesk. Payment-provider verification, provider-backed refunds, and online checkout are not enabled.

## Teacher

Teacher-only accounts see assigned classes and subjects and do not see school fee totals. Use **Attendance** to mark assigned classes and **Results** to enter marks for class/subject pairs assigned to you in the active academic year. When school leadership has configured grade bands, Results previews the derived grade for each assessment mark and the complete weighted term average; teachers cannot change the grade scale. Teachers may set or change an assessment weight and finalize term results for their own class and subject, and may add the teacher remark on a finalized snapshot, but only school leadership may moderate or add headteacher comments, sign off, publish, or reopen finalized results. **Report cards** shows the finalized subjects assigned to you for printing or CSV export. Parent sharing is not enabled.

## Parent / guardian

The parent OTP portal is not enabled. Parent sign-in, linked-child views, published reports, photographs, and SMS delivery are planned for later phases. A published result snapshot is a flag inside the school workspace only — it does not send or display anything to a family yet.

## Demo data

Demo records are marked with a **Demo data** badge. They are illustrative, not a real school's records. Seeded payment rows are fictional; no money moved, and no SMS or WhatsApp messages were sent.
