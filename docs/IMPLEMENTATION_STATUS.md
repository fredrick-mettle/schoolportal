# Implementation status

## Phase 1 — Authentication, tenancy, registration, and dashboard shell

**Built**

- Next.js App Router, TypeScript, Tailwind, Lucide, Recharts, Auth.js/NextAuth credentials, PostgreSQL/Prisma, and Zod foundation.
- Public SchoolDesk landing page, privacy-notice draft, school registration, and staff sign-in.
- Bcrypt password hashing, rate-limited login/registration, same-origin registration guard, and registration privacy-consent timestamp.
- School memberships and role grants, Super Admin bootstrap, transaction-local tenant context, PostgreSQL RLS, and audit records for school registration/status changes.
- Super Admin school directory with activation/suspension controls.
- Role-aware school dashboard: administrators/headteachers get school overview, bursars get finance-only summary data, and teachers see their assigned class/subject groups without finance data. Parents cannot access the staff dashboard.
- Ghana Cedi/date formatting, demo badge, loading states, and responsive shell. Seed data is clearly marked and does not send messages or move money.

## Phase 2 — School profile, calendar, classes, and teacher setup

**Built**

- A school- and role-protected `/dashboard/setup` workspace for School Admins and Headteachers. Server queries and writes use the authenticated tenant context; the browser cannot select its own school ID.
- School profile updates for school name, address, phone, motto, and headteacher/school-lead name.
- Academic-year and term creation with calendar-date validation and term dates constrained to the selected academic year. Admins can set a term active; the previous active term/year is marked completed in the same database transaction.
- PostgreSQL partial unique indexes permit at most one `ACTIVE` academic year and one `ACTIVE` term per school while allowing each tenant to have its own active records.
- Class and subject creation plus archive/restore controls. Historical records remain; archived items are excluded from new teacher assignments.
- Teacher account/profile creation with a school membership and `TEACHER` role, Ghana phone normalization, bcrypt password hashing, a database-backed forced password change at first sign-in, and class/subject/academic-year assignments.
- All setup mutations validate server-side, reject cross-origin requests, require an active school and an administrator/headteacher role, and write a school audit record. Duplicate records return a conflict rather than being silently overwritten.
- Setup states and progress, current academic year/term, active class/subject counts, teacher/assignment lists, responsive navigation, and honest provider/credential-delivery warnings.

**Operational/security limitation**

Teacher accounts are created with an initial password chosen by the administrator and are required to change it at first sign-in before opening the school workspace. SchoolDesk does **not** send invitations or deliver credentials by email/SMS/WhatsApp. Share the initial password through a school-approved secure channel; do not send it in plain text. Password reset/recovery and a delivery provider are not implemented yet. SchoolDesk also does not record a teacher's own privacy-notice acknowledgment when an administrator creates the account; the school remains responsible for its staff notice and lawful basis. No delivery is simulated.

## Phase 3 — Student records and guardian contacts

**Built**

- A role-protected `/dashboard/students` directory, available to School Admins and Headteachers only. Search by name/admission number is POSTed rather than placed in the URL; results are capped at 100 per response.
- Create and update student profiles with school-unique admission numbers, name, optional date of birth/gender, and current enrollment in an active class/year. Date-of-birth and enrollment range validation run server-side.
- Mark a student as having left or archive their profile. Current enrollment is closed, while historical student/enrollment records are retained; there is no hard delete.
- Link up to four parent/guardian contacts during student creation, normalize Ghana phone numbers, capture relationship/optional email, and select exactly one primary contact. A PostgreSQL partial unique index enforces at most one primary guardian per student.
- Guardian links create or reuse a matching invited parent membership/profile. Invited contacts have no sign-in credentials; the parent portal is not enabled and no OTP or message is sent. Incompatible account collisions return a conflict for review.
- Server-derived school context, administrator/headteacher authorization, same-origin checks, RLS-scoped reads/writes, audit records, responsive directory/cards, privacy messaging, and setup navigation.

**Not included in this phase**

Class transfers/re-enrollment, editing or removing guardians after creation, student/guardian bulk import, file/photo uploads, student roster access for teachers, and parent login/OTP are not implemented. Guardian consent is not captured; schools must establish authority, deliver their privacy notices, and obtain any required consent before entering child records.

## Phase 4 — Fee structures, invoices, and recorded payments

**Built**

- A finance workspace at `/dashboard/fees`, restricted to School Admins, Headteachers, and Bursars. Teachers and parents cannot open the route or view fee-navigation links.
- Create class-and-term fee structures with required and optional line items. Required amounts use integer-cent arithmetic, amounts are bounded to PostgreSQL precision, and optional items are not automatically billed.
- Edit fee structures only before invoices exist; row locks serialize edits against invoice generation. Generated invoice lines are immutable snapshots of required fee items.
- Generate missing invoices for active students with a current enrollment in the structure's class and term academic year. Generation is idempotent: existing student/term invoices are skipped and historical invoices are never overwritten. A class batch is limited to 500 active enrollments.
- Search invoices by invoice number, admission number, or student name through POST requests; results are tenant-scoped and capped at 100.
- Record verified cash, mobile-money, or bank-transfer receipts against one invoice, including partial instalments. Non-cash entries require a transaction reference. Amounts are compared in integer cents, invoice rows are locked during payment, overpayment is rejected, receipt request IDs support safe retry, and payments are allocated atomically while invoice balances/statuses update.
- Financial mutations write school audit records. The database migration enforces positive fee/payment/line-item amounts, valid invoice bounds, and status/paid-amount consistency.
- Bursar navigation, dashboard links, fee and invoice summaries, recent receipts, user guidance, and explicit provider/immutability limitations.

**Not included in this phase**

No payment gateway, bank or mobile-money verification, online checkout, parent billing access, SMS/email receipts, printable PDF receipts, discounts, scholarships, refunds, reversals, payment editing/deletion, fee waivers, or detailed finance exports are implemented. A school must verify that money has been received before recording it. Because the app has no correction workflow, staff should carefully review the invoice, amount, method, and reference before submission and follow the school's manual reconciliation process for any mistake.

## Phase 5 — Daily attendance

**Built**

- A role-protected `/dashboard/attendance` workspace for School Admins, Headteachers, and Teachers. Leaders can mark any active class; Teachers only see and write attendance for their own class assignments in the active academic year. Bursars and Parents cannot access it.
- Rosters are built from active students with a current enrollment in the selected class and active academic year that covers the attendance date. Each student starts unmarked; staff can record Present, Absent, Late, or Excused. Partial saves leave blank students unchanged, and an explicit “Mark all present” control is available.
- Attendance can only be entered within the active term, for today or the previous `attendanceLockDays` calendar days (default 3), with no future dates. Locked/out-of-term selections are read-only. The lock setting is not configurable in the current UI.
- Server-side assignment/enrollment validation, bounded batches (500 students), same-origin checks, tenant RLS, atomic upserts, and an audit entry for each saved class/date batch. The dashboard attendance totals and seven-day chart now reflect records entered here.
- Optional brief notes are supported; the UI warns against entering sensitive health/personal details. No parent alerts or messages are sent.

**Not included in this phase**

Historical attendance entry outside the lock window, lock overrides, attendance deletion/unmarking, term-wide attendance reports/exports, absence alerts, parent notifications, offline capture/sync, and SMS/WhatsApp delivery are not implemented. Marks can be corrected within the open window by choosing the correct status; the app cannot currently clear a saved record.

## Phase 6 — Assessment score entry

**Built**

- A protected `/dashboard/results` workspace for School Admins, Headteachers, and Teachers. School leaders see active class/subject assignments for the current year; Teachers see only their assigned pairs. Bursars and Parents cannot access the workspace.
- Create a titled assessment for a class/subject in the active term, with a date inside the term and a school-chosen maximum score from 0.01 to 1,000. Assessment titles are unique within that class, subject, and term.
- Record student marks as exact decimal values with up to two decimal places. Marks must be between zero and the assessment maximum. Rosters include only active students whose current enrollment in the class covers the assessment date; classes over 500 students are not editable.
- Partial saves leave blank marks unchanged. Existing marks can be corrected while the term and year remain active; individual marks cannot be cleared or deleted. Mutations are tenant-scoped, use same-origin checks, and write aggregate audit entries without copying marks into the audit details.
- The Phase 6 migration creates tenant-protected Assessment and AssessmentScore tables with same-school foreign keys, RLS, exact numeric storage, uniqueness constraints, and database checks preventing scores above an assessment's maximum.

**Not included in this phase**

Per-assessment grade bands and mark-to-grade calculation are added in Phase 8. Phase 9 adds a non-persisted equal-weight term-result preview. Phase 10 adds persisted finalized snapshots. Configurable assessment weights, teacher comments, headteacher sign-off, assessment moderation, report-card generation, result publication, parent access, and messaging remain unimplemented. No grading scale is assumed; schools define their own grade labels and thresholds.

Raw assessment export boundaries and the CSV contents are documented under Phase 7.

## Phase 7 — Raw assessment exports

**Built**

- Authorized School Admins and Headteachers can export an assessment's roster and marks; Teachers can export only assessments for class/subject pairs assigned to them for that academic year. Bursars and Parents cannot export marks.
- CSV rows include school/year/term, class/stream, subject, assessment title/date/maximum, student admission number/name, and raw score. Students enrolled in the class on the assessment date are included even when no mark is recorded; their score cell is blank.
- The server rechecks tenant, school status, and teacher assignment, caps exports at 500 students, prevents spreadsheet formula injection, sends private/no-store headers, and logs an aggregate export audit entry without storing the exported marks in the log.

**Not included in this phase**

Cross-assessment/term-wide exports, aggregate grades/averages, report cards, or parent access are not implemented.

## Phase 8 — School-configurable per-assessment grades

**Built**

- School Admins and Headteachers configure grade labels and inclusive minimum-percentage thresholds for the active academic year. Up to 20 bands are allowed; labels and thresholds must be unique, and one band must start at 0%. No default scale is assumed or seeded.
- Each individual mark is normalized as `score ÷ assessment maximum × 100`, rounded half-up to the nearest 0.01 percentage point with integer arithmetic. The highest configured threshold at or below the resulting percentage supplies the derived grade; correcting a mark recalculates it.
- Teachers can view and use the configured scale but cannot change it. Once a scale exists and any mark has been saved in that academic year, the scale is locked for the rest of that year. If no scale exists yet, its first configuration may be applied to already-recorded raw marks.
- Grade-scale changes are same-origin, school- and role-authorized, audited, tenant-isolated with RLS, and serialized against score saves for the academic year. Database constraints enforce valid thresholds and uniqueness.

**Not included in this phase**

Term-result preview behavior is added in Phase 9 and finalization in Phase 10. Configurable assessment weighting, teacher comments, moderation, headteacher sign-off, report cards, result publication, parent access, and messaging are not implemented. The CSV export remains a raw-mark export, not a grade/results export.

## Phase 9 — Equal-weight term-result preview

**Built**

- For the selected class/subject in the active term, school leadership and assigned Teachers can view a draft result for each currently active student eligible for at least one assessment date.
- Each eligible assessment contributes equally after its raw score is normalized to a percentage rounded half-up to 0.01%. The average of those percentage points is also rounded half-up to 0.01%; the active academic year's configured grade bands label a complete average when available.
- Assessments for which a student was not enrolled on the assessment date are excluded. If any eligible assessment has no saved score, the student's term preview is **Incomplete**; missing marks are not silently treated as zero. A complete preview requires a mark for every eligible assessment.
- Previews are recalculated from saved raw marks but are not stored, finalized, exported, or published. Mark corrections affect the preview after saving. Results access follows the existing School Admin, Headteacher, and assigned Teacher authorization and tenant context.
- Calculation is capped at 100 assessments and 500 eligible students per course/term; it is disabled rather than returning a partial result above those limits. This phase adds no database migration.

**Not included in this phase**

Configurable assessment weights/categories, marks for excused/absent students, class rankings, report cards, review/sign-off, parent access, result publication, and notifications are not implemented.

## Phase 10 — Finalized term-result snapshots

**Built**

- School Admins, Headteachers, and the assigned teacher can finalize one class and subject in the active term. Finalization persists a frozen snapshot using the same equal-weight calculation and date-based eligibility as the preview, including incomplete students with their incomplete status preserved.
- A finalized snapshot blocks new assessments and score changes for that class, subject, and term at both the API and database-trigger levels. Only a School Admin or Headteacher can reopen it; teachers cannot reopen. Finalization and reopening are audited in `SchoolAuditLog` without storing marks in the audit details.
- Reopening removes the finalization freeze but does not reactivate a completed term or academic year. Score corrections still require the term and academic year to be active, preserving the existing active-term/year rule. Re-finalizing after a reopen replaces the snapshot entries in the same transaction.
- The Phase 10 migration creates tenant-protected `TermResultFinalization` and `TermResultFinalizationEntry` tables with same-school foreign keys, RLS, uniqueness per class/subject/term, and checks that complete entries have an average while incomplete entries have no average or grade.

**Not included in this phase**

Configurable assessment weights/categories, teacher comments, moderation, headteacher sign-off, report cards, result publication, parent access, notifications, and historical-term result browsing are not implemented. Finalized results are internal staff snapshots only.

## Phase 11 — Weighted results, remarks, sign-off, fee corrections, and student photos

**Built**

- Each assessment stores a term weight from 0.01 to 10.00 (1.00 by default) as integer basis points. The term preview and finalization average each assessment's percentage by its weight and round half-up to 0.01%, so a 0.5-weighted quiz counts half as much as a 2-weighted examination. Weights are set at creation and may be corrected on the assessment screen while results are not finalized; a finalized class/subject snapshot blocks both.
- A finalized snapshot carries per-student remarks: the assigned teacher's remark, an optional moderation comment, and an optional headteacher comment. A School Admin or Headteacher signs the snapshot off — blocked until every student has a teacher remark — and may then publish it or unpublish it again. Reopening a snapshot withdraws sign-off and publication. Comments may be corrected but not emptied; finalizing, signing off, publishing, and reopening are all audit-logged without copying mark data into the audit row.
- Report cards render the frozen snapshot for one student and term across every visible subject: class, marks recorded, weighted average, grade, the teacher remark, moderation and headteacher comments, and whether the snapshot is finalized, signed off, or published — plus the overall average and the term attendance roll-up. They print through the browser (app chrome hidden) and export to formula-safe CSV with private/no-store headers. A snapshot ledger under the picker lists each visible finalization with its complete/incomplete counts and whether it still needs sign-off or publication. Teachers only see subjects assigned to them; school leadership sees the whole school. Viewing and exporting are audit-logged.
- Invoices accept a discount or waiver that reduces the amount due, with a required reason (2–300 characters), a positive remaining balance, and a status recalculation. A discount can never fall below the amount already paid, and `0.00` clears it. Database checks keep `amountPaid` and invoice status consistent with the discounted total.
- A wrong receipt is reversed instead of edited or deleted: the allocation amount returns to the student balance, the invoice status recalculates, and the payment row stays on file with `REVERSED` status plus the reason, actor, and timestamp. Triggers reject changing a payment's amount, receipt number, student, method, or date, and reject deleting payments or allocations, so the audit trail stays intact. Recorded-versus-reversed totals are separated in the fee workspace.
- Each student may hold one private profile photograph (JPEG, PNG, or WebP, sniffed from the file's bytes, at most 2 MB) stored as `bytea` in Postgres under tenant row-level security. School Admins and Headteachers upload, replace, or remove photos; School Admins, Headteachers, and Teachers may view them; Bursars and Parents may not. The photo endpoint is same-origin-only, rejects oversized bodies before reading them, rate-limits rejected uploads, serves `private, max-age=300` bytes with `nosniff`, and audit-logs both the upload and the removal without storing image data.

**Not included in this phase**

No result, remark, or report card reaches a family: parent OTP sign-in, email/SMS/WhatsApp delivery, and notification queues are still unimplemented, so "published" is a school-workspace readiness flag only. Provider-confirmed refunds, bulk result import, class rankings, attendance term reports/exports and absence alerts, guardian editing/import, subscriptions, and Super Admin billing remain future phases.

## Verification performed for the current Phase 11 tree

- `npm run test` — passed: 9 test files, 80 tests. The PGlite integration suite applies all migrations and covers tenant reads/writes, student, fee-structure, attendance, assessment-score, grade-band, and finalized-snapshot isolation, financial amount/status constraints, the Phase 11 additions (assessment-weight range, discount reason and net-balance checks, payment immutability and reversal-field checks, delete blocking, sign-off/publication field pairing, comment length checks, and `StudentPhoto` tenant isolation with its size/format/one-photo constraints), date-based term-result eligibility, authentication lookup scoping, password-change flag persistence, platform context, active-year/term constraints, and the one-primary-guardian constraint. Unit tests cover attendance date-lock rules, exact money arithmetic, assessment mark parsing, assessment-weight parsing/formatting and weighted term arithmetic (including missing-weight fallback, incomplete handling, and out-of-range rejection), school-configured assessment grades, spreadsheet-safe CSV output, and student-photo format sniffing/size limits.
- `npm run lint` — passed with no warnings.
- `git diff --check` — passed.
- `npm run typecheck` — the only remaining errors are downstream of the absent generated Prisma Client (`@prisma/client` does not export `Prisma`/`PrismaClient`, which makes every `tx` callback parameter implicitly typed); project files that do not depend on the generated client type-check cleanly. `npm run db:generate` and `npm run build` — both stop before Next.js compilation because Prisma cannot download its schema engine from `binaries.prisma.sh` in this sandbox. Re-run `npm run db:generate && npm run typecheck && npm run build` in an environment with access to the Prisma engine mirror before merging.
- Phase 11 adds the `20261201050000_phase11_remaining_workflows` migration. A real PostgreSQL instance is not configured in this workspace; PGlite verifies migration/RLS behavior in an embedded PostgreSQL-compatible test environment but does not replace deployment-provider testing. Photo upload, report-card printing, and CSV download still need one manual pass against a real browser and object storage-free deployment.

## Not yet implemented

Guardian editing/import, attendance term reports/exports and absence alerts, result notification queues, announcements and outbound messaging, parent OTP portal and parent-facing result/photo viewing, online payment integrations, provider-confirmed refunds, bulk result/report import, finance CSV exports beyond the report card, subscriptions, Super Admin billing, off-database (S3/CDN) photo storage, production backup automation, and full deployment hardening remain future phases. Buttons and navigation do not claim these workflows are live.
