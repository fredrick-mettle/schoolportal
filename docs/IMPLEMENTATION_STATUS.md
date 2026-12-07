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

Class transfers/re-enrollment, student/guardian bulk import, student roster access for teachers, and parent login/OTP were not implemented in this phase (guardian editing, consent recording, and profile photographs were added in Phases 11–12). Schools must still establish authority, deliver their privacy notices, and obtain any required consent before entering child records; Phase 12 records that decision per student but does not deliver a notice or a signature.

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

Historical attendance entry outside the lock window, lock overrides, attendance deletion/unmarking, parent notifications, offline capture/sync, and SMS/WhatsApp delivery are not implemented. Term-wide attendance reports, CSV exports, and an in-school absence follow-up list were added in Phase 12; sending anything to a family from those lists was not. Marks can be corrected within the open window by choosing the correct status; the app cannot currently clear a saved record.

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

## Phase 12 — Attendance term reports, absence follow-up, guardian editing, and finance exports

**Built**

- `/dashboard/attendance/report` rolls up one class and one term: present, absent, late, and excused day counts per student, days marked, the last day marked, presence and absence rates, and a class-total row. Rates are computed by `summarizeAttendance` in integer basis points rounded half-up to 0.01% — a late arrival counts as attended, an excused day is not an unexcused absence, and a term with no saved marks reports "No marks yet" rather than 0%. Only days that were actually registered are counted, so a missing register never becomes an absence; the report states how many days of registers it found and how many students appear in at least one.
- An absence follow-up list is driven by two school settings: `absenceAlertsEnabled` and `absenceAlertDays` (1–20, three days by default, configurable next to the school profile in setup with the attendance lock value). When enabled, students whose recorded absences reach the threshold appear with their last absent day, primary guardian name and phone, and whether consent is recorded. Nothing is sent and no contact attempt is recorded: SchoolDesk has no SMS, WhatsApp, or email delivery, and the screen and the export both say so. Teachers read the list; only School Admins and Headteachers change the threshold.
- Report scope is enforced in SQL, not by hiding rows: School Admins and Headteachers see every active class; Teachers see only classes with a `ClassSubjectAssignment` for their profile in the selected term's academic year. The roster follows the day sheet (current active enrollment in the class), and archived students are excluded. Rosters above 500 students are refused on screen with a pointer to the export, which accepts up to 5,000.
- `GET /api/school/attendance/export?classId=&termId=` builds its CSV from the same service as the screen, so a download cannot drift from what staff looked at. The file carries a scope and totals header, the per-student table with an "on follow-up list" flag, and — only when alerts are on — the follow-up section with contact numbers. `GET /api/school/fees/export?type=invoices|payments[&termId=]` exports the finance records: billed/discount/paid/outstanding per invoice (voided invoices excluded) or one row per receipt with recorded-versus-reversed totals. A receipt allocated to several invoices is summarised once with its invoice count instead of repeating rows. Both endpoints reuse the caller's role checks, quote and formula-guard every cell, cap rows (1,000 for finance, 5,000 students for attendance) with an explicit warning row when truncated, send `private, no-store` plus `nosniff`, and audit-log the download with counts only — never student or payment data.
- Guardian contacts are now editable after creation. Add (up to four), correct, or unlink a contact from the student card: the Ghana phone number resolves to the guardian's existing account, re-linking an already-linked account updates that link instead of violating the unique constraint, exactly one primary contact is maintained (the database partial unique index still enforces it), and unlinking removes only this child's link while the account, their other children, and all history remain. Name/email edits are refused when the account is shared with another school workspace, and every change is audit-logged. No invitation, OTP, or message is sent, and a linked contact still cannot sign in.
- Each student can hold a recorded guardian-consent decision: the collection method (`SIGNED_FORM`, `VERBAL`, `WHATSAPP_OR_SMS_REPLY`, `EMAIL`, `OTHER`), the date collected (never in the future), an optional 2–80 character reference, and the membership that recorded it. A database check requires the fields together or not at all, so a half-recorded decision cannot exist; clearing a record is an explicit action and is audit-logged. The student directory marks who has no consent on file. This records the school's own decision — there is no e-signature document, no delivery of a privacy notice, and no legal assessment.
- The attendance workspace header links to the term report, the fees workspace header links to both finance exports, and the report prints through the browser with the same print styles as report cards.

**Not included in this phase**

Alerts and consent records are inside the school only: no SMS/WhatsApp/email delivery, no notification queue, no record of a call having been made, and no parent portal view. A consent entry is not a signed document. Attendance reports count only saved registers, and marks recorded against another class (before a transfer) are not folded into a class report. Finance exports never claim provider verification, and a reversed receipt is never a platform-issued refund. Bulk student/guardian import, result/report import, object-storage photos, subscriptions, Super Admin billing, and deployment/backup automation remain future phases.

## Verification performed for the current Phase 12 tree

- `npm run test` — passed: 11 test files, 100 tests. New coverage: `summarizeAttendance`/`formatAttendanceRate` unit tests (late counts as attended, excused is not unexcused, half-up basis-point rounding, null rates when nothing is marked, junk/negative clamping, and class totals summed before one roll-up) plus two PGlite integration suites that apply all seven migrations and run the term-report and finance-export SQL against a real PostgreSQL engine — registered-days-only counting, term-window exclusion of a later register, closed-enrollment and other-class exclusion, distinct-day coverage, cross-school isolation, outstanding balance after a discount, voided-invoice exclusion, term narrowing, one row per multi-invoice receipt, and reversed-payment field pairing. The same suites assert the Phase 12 constraints: consent all-or-nothing and reference checks, the `absenceAlertDays` range and the defaults a fresh workspace receives, and the one-primary/duplicate-guardian-link constraints. Existing coverage (tenant RLS, money and status checks, attendance date locks, grading, weights, CSV safety, photo sniffing) still passes unchanged; the pre-existing attendance unit tests were kept alongside the new ones in `tests/unit/attendance.test.ts`.
- `npm run lint` — passed with no warnings. `git diff --check` — passed.
- `npx tsc --noEmit` — the errors in this tree are the known cascade from the absent generated Prisma Client (`@prisma/client` does not export `Prisma`/`PrismaClient`, so every `tx` callback parameter is implicitly typed); the Phase 12 files add only that same implicit-any class of error, and no structural error appears between the report view, its hand-written workspace type, or the export routes. `npm run db:generate` and `npm run build` still cannot run here: Prisma cannot download its schema engine from `binaries.prisma.sh` in this sandbox. Re-run `npm run db:generate && npm run typecheck && npm run build` where the engine mirror is reachable before merging. *(Superseded: all three do run in the sandbox now, and `npx tsc --noEmit` is clean once a client exists — see [Write paths verified through the route handlers](#write-paths-verified-through-the-route-handlers).)*
- The new `20261202060000_phase12_consent_and_attendance_reports` migration applies cleanly and in order under PGlite — that is what the integration suites run — but no managed-PostgreSQL instance or browser session was available here. Before merging, run `npm run db:migrate` against a staging database and click through: toggle absence alerts, load the term report for a class and for a term with no marks, download both the attendance and finance CSVs, print the report, add/edit/unlink a guardian, and record then clear a consent entry.

## Hosted preview provisioning (2026-12-01)

The project now has a real hosted database and deployment, which closed the staging item that the Phase 12 verification note could not cover:

- `prisma migrate deploy` applied all seven migrations, in order and unmodified, to Supabase PostgreSQL 17.12 (project `schoolportal-preview`), writing the `_prisma_migrations` history through Prisma. The tenant `tenant_scope` policies, `FORCE ROW LEVEL SECURITY`, the partial unique indexes, the fee amount/status checks, the payment-immutability triggers, and the Phase 12 consent and `absenceAlertDays` checks therefore exist on a real server, not only in PGlite.
- Tenant isolation was then exercised **as the restricted runtime role on that server**: with no `app.current_school_id` a `SELECT` on `"Student"` returns 0 rows; with the demo school's own id it returns all 24 pupils, 24 invoices, 677 attendance rows and 18 receipts; with a foreign school id it returns 0; with `app.is_platform_admin = 'true'` the cross-tenant override applies. The role is `NOBYPASSRLS`, `NOSUPERUSER`, `NOINHERIT` with a connection limit and a validity date, and it receives table/sequence privileges only through `ALTER DEFAULT PRIVILEGES`.
- Provisioning caught one real schema defect: `StudentPhoto.data` used `@db.Bytea`, which Prisma 7's validator rejects (`P1012`) even though the generated `bytea` column is fine. It was removed; no migration change was needed. This is the class of error PGlite cannot see, because PGlite never runs the Prisma validator.
- Vercel's build container cannot reach an IPv6-only database host, so both connection strings go through Supabase's IPv4 pooler in **session** mode; the pooler cluster hostname must be read from the provider, not composed from the region. Details, and the deviation from the non-pooled migration connection advice, are in [Deployment notes](DEPLOYMENT.md#hosted-preview-supabase--vercel).
- The demo workspace in that database is now generated and applied from the repository: `scripts/demo/generate-seed.ts` emits one run-once, deterministic transaction and `scripts/demo/apply-seed.ts` applies it in a single transaction that rolls itself back unless a live census matches what the generator promised. The preview database was rebuilt through it (24 pupils, 677 register marks — 625 present, 32 absent, 12 late, 8 excused — 24 invoices as 16 paid / 1 part-paid / 7 unpaid with three waivers, 18 receipts including one reversal, 25 guardian contacts, consent on file for 22 pupils), so the rows on the preview are the rows the committed code produces. Four consecutive absence runs are laid out (5, 3, 6 and 3 marked days) and the follow-up list flags pupils on total absences against `absenceAlertDays`, so it shows three pupils in Basic 3 A and one in Basic 4 A; Basic 4 stops after six marked days, one enrolled pupil is never marked, one has no guardian contact, and one household has two contacts and no primary — deliberately imperfect data, so the warning states are demonstrable. It is not seeded through the app's forms; those forms' server-side write paths are now driven by `tests/integration/write-paths.test.ts` (see below), and a browser pass over the deployed screens is still outstanding. See [Deployment notes](DEPLOYMENT.md#hosted-preview-supabase--vercel).
- Two defects that only a real build can catch, both found by provisioning rather than by the sandbox suite: the `@db.Bytea` schema attribute above, and `getAttendanceReportWorkspace` annotating its raw query as `$queryRaw<AttendanceReportWorkspaceData["terms"][]>` when that field type is already an array — which made the term list `TermOption[][]` and failed 12 type checks across the service and one integration test. `next build` type-checks the whole project, so any future change to this tree is verified by a build, not only by `npx vitest run`.

Still open after this step: a browser click-through of the deployed preview screens — the development sandbox has no route to the deployment host, and the production alias answers with Vercel's "Protected Deployment" interstitial, so no served page has been exercised — and the operational items listed in the deployment notes: backups, monitoring, provider-side connection pooling limits, and turning down deployment protection before non-admins are invited to look.

## Write paths verified through the route handlers

Until this step every check either ran SQL directly against PGlite or ran in a build container: the handlers that ship to production had never been called. `tests/integration/write-paths.test.ts` (56 tests) closes that, and it calls the real ones — `POST /api/schools/register`, `/api/school/setup`, `/api/school/students`, `/api/school/attendance`, `/api/school/fees`, `/api/school/results`, and `GET` on the attendance and finance exports — with their own zod schemas, Ghana phone normalization, bcrypt hashing, rate limiting, role checks, same-origin guard, tenant transactions, constraints and audit writes.

- The database is a throwaway PostgreSQL server started by `tests/helpers/app-database.ts` with `startPrismaDevServer` from `@prisma/dev` (PGlite speaking the wire protocol, in memory, on ports reserved at runtime), migrated with every file in `prisma/migrations`. The application builds its own client from `DATABASE_URL` through `@/lib/db/prisma` and reads back through its own `withTenantContext`, so a row only counts as written if the code path that should see it can see it.
- Coverage follows a school's own order: register a workspace, profile, year, term, activation, class, subject, absence-alert threshold, teacher account and assignment; two pupils with guardians and a consent decision; a register saved by the assigned teacher and re-saved the same day; a fee structure, invoice generation (twice, to prove idempotence), a partial receipt, settlement, a discount, a reversal; an assessment, marks, and a grade scale; then the three CSV exports. Negatives sit beside each step: cross-origin, anonymous, wrong role, term that ends before it starts, threshold out of range, duplicate class and admission number, two primary guardians, a consent date in the future, a locked attendance date, an unassigned class, optional-only fee items, a non-cash receipt with no reference, an overpayment, a discount with no reason, a mark above the assessment maximum, the same pupil twice in one save, a grade scale with no 0% band, and an export with no class chosen. A second registered school then sees none of the first school's records through search, and is refused writing to its class, register and invoices.
- Two limits are stated in the test file rather than left implicit. The session is faked — `getAuthContext()` is replaced, because a real session needs a cookie jar and a NextAuth request context that do not exist in a test runner — so this proves everything a signed-in member's request does, not the credential check that admits them. And row-level security is inert: PGlite authenticates every connection as its own `postgres` superuser (measured, including with `options=-c role=…` in the connection string, which it ignores), and PostgreSQL exempts superusers from RLS even under `FORCE ROW LEVEL SECURITY`. Isolation here is therefore the application's own `schoolId` scoping; the policies remain covered by `tests/integration/rls.test.ts`, which runs inside PGlite where a superuser can `SET ROLE schooldesk_runtime`, and by the hosted database. A tripwire test fails if PGlite ever starts honouring the requested role, which is when those assertions belong here too.
- It found one real defect, in `src/app/api/school/students/route.ts`. The handler matched its own validation wording with a substring test on `error.message` *before* checking for a unique violation — and a Prisma 7 message quotes the source lines around the failing call, which contain that very wording. A duplicate admission number therefore answered `400` instead of `409` and echoed the driver's message to the browser, naming a server file and reproducing the query. The conflict check now runs first, and `src/lib/db/errors.ts` centralises what the three other handlers had each implemented slightly differently: `P2002` and the raw `23505` (and `P2010` wrapping it) are one conflict, and `isDatabaseError` marks any error whose message must never be repeated to a caller. `setup` had the same echo pattern behind a correct conflict check and is guarded too.
- The same unlock made local verification real. `npm run db:generate` works in the sandbox with `PRISMA_SCHEMA_ENGINE_BINARY` pointed at any existing file, because Prisma 7 ships the WASM query compiler in the npm package and only the CLI's eager fetch of the *native schema engine* — which `generate` does not use — needs bypassing. With a generated client, `npx tsc --noEmit` reports nothing at all (the implicit-any cascade described under Phase 12 was entirely an artifact of the missing client) and `npm run build` completes locally, emitting all 30 routes. Vercel remains the authority on what deploys; it is no longer the only place a build can be checked.

## Not yet implemented

Bulk import of students, guardians, results, and report cards; result notification queues; announcements and `CalendarEvent` maintenance; outbound messaging of any kind (absence alerts, consent requests, receipt delivery); the parent OTP portal and parent-facing result/photo viewing; online payment integrations and provider-confirmed refunds; report-card letterhead assets (logo and headteacher signature rendering from `SchoolSettings`); subscriptions and Super Admin billing; off-database (S3/CDN) photo storage; production backup automation; and full deployment hardening remain future phases. Buttons and navigation do not claim these workflows are live, and the attendance/finance exports state in the file itself that no message was sent and no provider was contacted.
