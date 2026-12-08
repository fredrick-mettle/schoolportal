# SchoolDesk

SchoolDesk is a multi-tenant school management and parent portal for private basic schools in Ghana. This repository began as a README-only project and is being developed in verified phases.

## Current status

Phases 1–19 are implemented: staff authentication and onboarding with self-service password recovery, tenant-scoped school setup, a staff and classes directory where leadership pauses or reactivates an account with a reason that is stored and read back, corrects a staff number, moves a course between teachers or removes one, and issues a fresh initial password that cancels any reset link already out there — with the last leadership account that can sign in protected from being paused, an administrator's password never resettable by a colleague, and courses whose teacher can no longer sign in named as the gap they are — student records with editable guardian contacts and recorded guardian consent, a spreadsheet import that adds a whole class register behind a preview which runs the real import and then rolls it back, a mark book import that pours a spreadsheet into one chosen assessment behind the same preview and obeys the same four guards the results screen enforces, private profile photographs, termly fee structures and invoices with discounts/waivers and audited payment reversals, school-recorded payment receipts, daily class attendance with term reports and an in-school absence follow-up list, raw assessment score entry and CSV export, school-configured assessment grades, configurable per-assessment term weights, weighted term-result previews with incomplete-mark handling, frozen finalized term-result snapshots with per-student comments, headteacher sign-off, publication state, and audited reopening, plus printable/CSV-exportable student report cards, CSV exports of invoices and receipts, and a messages screen where school leadership publishes an announcement to guardians (SMS or WhatsApp, whole school or one class) or to staff (email) and turns the term report's absence follow-up list into one recorded text per guardian, and a school calendar where leadership records the public holidays, exam weeks, inset days, meetings, sports days and one class's excursions that fall inside the academic year — each one a whole day or a run of days or an event with a clock time, for the whole school or for one register — with every event labelled by the term that contains it, the days the running term is closed counted from the whole-school holidays among them, and a CSV of the window on screen. Attendance, scores, exports, and derived results are available to School Admins, Headteachers, and assigned Teachers; only School Admins and Headteachers can configure grade bands, sign off or publish results, or reopen finalized results. The staff directory is readable by every role the school employs — a teacher reads it without colleagues' email addresses or phone numbers, which the API withholds rather than the screen hiding — and writable only by leadership. The calendar is readable by the same four roles, because when the school is closed is not a leadership secret, and writable only by leadership. Fees are available to School Admins, Headteachers, and Bursars. No parent portal, SMS/WhatsApp delivery, or payment provider is connected, so **nothing is sent to families**: publishing a snapshot only marks it ready inside the school workspace, and every message the school records — an announcement, an absence alert, a password reset link — is written to the notification outbox as *Recorded — not sent* for an administrator or the operator to hand over from **Platform → Recorded messages**. Screens say *recorded*, never *sent*, and a message is only marked sent when a provider said so. See:

- [Implementation status](docs/IMPLEMENTATION_STATUS.md)
- [User guide](docs/USER_GUIDE.md)
- [Deployment notes](docs/DEPLOYMENT.md)

## Hosted preview

A preview of the current `main` runs on Vercel against a dedicated Supabase PostgreSQL database (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#hosted-preview-supabase--vercel) for the provisioning steps, the runtime role, and the connection-string constraints). It holds one fixed demo workspace, *Akosua Model Basic School (demo)*: 24 pupils across Basic 3 and Basic 4, a Michaelmas register whose absences put three pupils on Basic 3 A's follow-up list and one on Basic 4 A's, 24 invoices (three with discounts), 18 receipts (one part-payment, one reversed), consent recorded for 22 pupils with two outstanding, guardian contacts that deliberately include one pupil with no contact and one with two contacts but no primary so the warning states are visible, and a year's school calendar — 17 events across the three terms, of which seven whole-school holidays fall inside the running Michaelmas term, one class's excursion belongs to a single register, and one staff day sits in the Christmas vacation inside no term at all, so the screen has something honest to say about every shape an event can take. That dataset is generated by `scripts/demo/generate-seed.ts`, applied by `scripts/demo/apply-seed.ts` (which will not commit unless a census of the database matches what the generator promised), and checked by `tests/integration/demo-seed.test.ts` — so a fresh database can be rebuilt with two commands, and the preview you are shown is what the committed code produces. Rebuilding a workspace that is already there is `DEMO_RESEED=<slug> npm run demo:seed:apply -- --replace`: it truncates the demo school, deletes the reserved account id block, and re-runs the same transaction against the same census. With no `--hash` it keeps the password those accounts already had and prints whose digest it is reusing, so a re-seed neither locks you out of your own preview nor silently gives every demo account the password of whichever account sorts first. The preview URL and the shared demo password are handed out with the preview and are not stored in this repository.

The preview is not a different product: nothing is sent to families, no payment provider settles a receipt, photos stay in the database rather than object storage, and a password reset link is written to the notification outbox rather than delivered — with no provider configured, recovering an account on the preview means reading that link out of the database, which only somebody with the connection string can do. The audit trail is readable in-app at `/dashboard/activity` and `/platform/activity`. Because Vercel's deployment protection is on by default, the `*.vercel.app` preview URL asks for a Vercel sign-in unless protection is turned down for the project.

## Prerequisites

- Node.js 20.19+ (Node 22 recommended)
- PostgreSQL 14+
- npm

## Local setup

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to a runtime database role that is not a superuser and does not have `BYPASSRLS`.
3. Set `DIRECT_URL` to a direct, non-pooled migration connection. For local development, it may equal `DATABASE_URL`.
4. Set `AUTH_SECRET` and `AUTH_URL`.
5. Run `npm install`, `npm run db:generate`, `npm run db:migrate`, and `npm run dev`.
6. To create a local Super Admin and labeled demo school, configure the seed variables in `.env.example`, set `ALLOW_DEMO_SEED=true` only locally, and run `npm run db:seed`.

Open `http://localhost:3000`. Never commit `.env`, provider credentials, database exports, or backups.

## Useful commands

```bash
npm run dev
npm run lint
npm run typecheck
npm run test
npm run build
npm run db:generate
npm run db:migrate
npm run db:deploy
npm run db:seed
```

For Vercel and managed PostgreSQL setup, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Bulk import of report cards, staff, and fee structures (pupils and marks import as of Phases 16 and 17), result notifications, the parent OTP portal, online payment integrations and provider-confirmed refunds, subscriptions and Super Admin billing, off-database (S3/CDN) photo storage, and production backup automation remain future work and are not presented as enabled features.

## Password recovery and outbound messages

Recovery is at `/reset-password`, linked from the sign-in screen as "Forgot your password?". Asking for a link writes a single-use token — 256 bits, stored only as a SHA-256 digest, valid for an hour, and the schema allows one outstanding token per person, so a new request cancels the last. The endpoint answers identically whether or not the address exists, is disabled, or never had a password, and it never returns the link: the response cannot be used to collect links for other people's addresses. Both routes are same-origin-guarded, size-capped, and rate-limited per address and per source.

The link goes into the `NotificationOutbox` table, and a Super Admin hands it over from **Platform → Recorded messages** (`/platform/notifications`), which is where the honest part lives. SchoolDesk ships **no delivery provider**, so with nothing configured the row stays `RECORDED` — never `SENT` — and the operator passes it on from that console, exactly as they already pass on a teacher's initial password. To connect real delivery, implement `NotificationProvider` in `src/lib/notify/provider.ts` and name it in `NOTIFICATION_PROVIDER`, or use the built-in `webhook` provider, which signs a JSON POST with an HMAC-SHA256 (`x-schooldesk-signature`) and can point at SES, Resend, Twilio, Arkesel, Mnify, n8n, or a queue of your own:

```bash
NOTIFICATION_PROVIDER="webhook"
NOTIFICATION_WEBHOOK_URL="https://your-delivery-endpoint.example/notify"
NOTIFICATION_WEBHOOK_SECRET="a-long-random-secret"
```

That console lists every message with its status, provider, and whether its link is still usable, and it deliberately does **not** render links or bodies: a reset link is a working credential for somebody else's account, so reading one is a per-row `POST` that is recorded against the reader in System activity. School staff cannot open it at all. A provider that is named but misconfigured, unreachable, or slow degrades to recording with a warning in the server log; it never throws, and recovery never fails because messaging is broken. Reset links are root-relative unless `PASSWORD_RESET_BASE_URL` (or `AUTH_URL`) is set, because building an absolute link from a request's `Host` header is the classic reset-poisoning attack — set one of them before connecting a real email provider. All four variables are documented in `.env.example`.

## Tests

`npm run test` runs three layers.

- **Unit and SQL suites** (`tests/unit`, plus the PGlite integration suites) need no database server and no generated Prisma Client.
- **Route-level write paths** (`tests/integration/write-paths.test.ts`) call the real `POST`/`GET` handlers — registration, setup, students, attendance, fees, results including finalization and reopening, the three exports, both bulk imports, the staff directory with its five mutations, and the school calendar with its three — against a throwaway PostgreSQL server. `tests/helpers/app-database.ts` starts it with `startPrismaDevServer` from `@prisma/dev` (PGlite speaking the wire protocol, in memory, on ports reserved at runtime) and applies every migration in `prisma/migrations`. Run `npm run db:generate` first: without a generated client the suite reports itself *skipped* rather than failing, because route handlers import `@prisma/client` at module scope.
- **A school's messages** (`tests/integration/messages.test.ts`) boots the same throwaway server and applies the **committed demo seed** to it, then drives the message services and all three route handlers against the pupils, guardians, phone numbers and absence streaks the preview actually shows — so the counts it asserts (25 guardian messages for a whole-school announcement, 12 for one class, three staff emails, three absence alerts for the pupils the term report flags) are the demo workspace's own numbers rather than a fixture invented for the test.
- **Re-seeding a preview** (`tests/integration/demo-reseed.test.ts`) boots the same throwaway server and applies the demo seed to a database that *already holds* the workspace, twice over — the case a fresh database cannot show, and the one an operator meets every time the demo data changes. It needs no generated Prisma Client, because the seed script talks to PostgreSQL directly.

Two things the write-path and message suites do not prove, both deliberate and both stated in the files: the session is faked (`getAuthContext` is replaced, since a real one needs a cookie jar and a NextAuth request context), and row-level security is inert because PGlite authenticates every connection as its own superuser, which PostgreSQL exempts from RLS. The policies are covered by `tests/integration/rls.test.ts` — which runs inside PGlite, where a superuser can `SET ROLE schooldesk_runtime` — and by the hosted preview database, where the application connects as an unprivileged role. That is not a formality: the outbox policies added in Phase 15 hid a defect no other layer could see, because PostgreSQL applies a command's `SELECT` policies to an `UPDATE` as well, so a signed-out caller could record a password-reset message but never write its delivery status back — and a Prisma update that matches nothing throws. It passed every suite and all 66 smoke checks with the bug in place, because PGlite is a superuser.

No PostgreSQL of your own? `npx prisma dev` starts the same throwaway server for `npm run dev` and prints a `DATABASE_URL` for it — it picks its own ports, so copy what it prints into `.env` rather than assuming one, and remember the database is in memory: it is empty on every restart until you migrate and seed it again. Where `binaries.prisma.sh` is unreachable, `npm run db:generate` still works with `PRISMA_SCHEMA_ENGINE_BINARY` pointed at any existing file: Prisma 7 ships the WASM query compiler inside the npm package, and only the CLI's eager fetch of the native schema engine — which `generate` does not use — needs bypassing. **That bypass covers `generate` and `build` only.** `prisma migrate deploy` really does shell out to the schema engine, so with the variable pointed at a stub it reports success and applies nothing. Apply migrations to a local `prisma dev` server through `applyMigrations()` in `tests/helpers/app-database.ts`, or leave the variable unset where the engine host is reachable.

## Continuous integration

`scripts/ci/ci.yml` is the CI workflow: on every push to `main` and every pull request it runs `prisma validate`, `prisma generate`, `eslint . --max-warnings=0`, `tsc --noEmit`, `vitest run`, and `next build`. It needs no database service — the integration suites boot their own throwaway PostgreSQL in-process — and the only environment variable it sets is a `DATABASE_URL` that is never dialled, because `prisma.config.ts` resolves the datasource when it loads.

It is not in `.github/workflows/` yet, and cannot be put there from here: GitHub refuses a push that creates a workflow file unless the credential carries the `workflows` permission, which this repository's GitHub App does not have. Install it with

```bash
mkdir -p .github/workflows && cp scripts/ci/ci.yml .github/workflows/ci.yml
```

and commit the copy — or grant that permission and the move can be made for you. The file's own header repeats this.

One guard in it is worth knowing about: after the tests run, `scripts/ci/check-test-results.mjs` reads Vitest's JSON report and **fails the build if any test was skipped**. The database suites skip themselves rather than fail when no Prisma client exists, which is right for a fresh clone and wrong for CI — a green run that silently exercised nothing would be worse than a red one. If that step ever fails, fix the missing prerequisite; do not silence the check.

## Smoke-testing a running instance

```bash
npm run dev                                        # or any deployed URL
node scripts/dev/smoke.mjs --password "$DEMO_PASSWORD"
```

`scripts/dev/smoke.mjs` signs in over HTTP with the demo accounts and checks what a browser would actually receive — 243 checks at the time of writing: every dashboard screen renders, the sidebar links resolve, a pupil and a register created through the API both land in the activity log, a teacher is turned away from leadership-only screens but still reaches attendance, a Super Admin can pause a school — which locks its staff out — and restore it, an announcement published over the API counts the staff it reached and appears on the school's own screen, absence alerts record three messages for Basic 3 A and none at all on the second press, a teacher is refused both, the platform console can see what the school recorded, a register can be downloaded as a template, previewed with nothing written, imported into the class the file named, read back row by row from the school's import history, and uploaded twice without adding anybody twice, an unreadable file is refused with a reason and still appears in that history, a teacher is turned away from both the screen and the API, a mark book is exported from an assessment, filled in, and uploaded back — previewed with nothing written, imported, read back row by row with its refusals, uploaded twice without saving a mark twice, and refused outright when it carries grades instead of scores — a teacher created in School setup is given a course, paused with a reason the screen then quotes back, really locked out of sign-in, brought back with the reason kept, has a course moved to another teacher and back so that the results gate refuses them the course they no longer hold, has a staff number corrected and then refused as another teacher's, and has a new initial password issued that stops the old one working and is never echoed back, the seeded calendar arrives with its year of dates grouped by month, its excursion told apart from a whole-school holiday and from a timed meeting, its vacation day named as outside every term, and its seven closed days counted the same however narrowly the window is drawn, then a public holiday is added to the school calendar and counted as a day the running term is closed while a four-day break is counted as four days and only the two inside the term as closed and a timed meeting for one class keeps its 15:00 – 17:00 and closes nothing, the calendar narrows to one class, to the whole school, to one kind of day and to a window an event only overlaps, the same event twice on one day is refused naming the one already there, an event is moved with the reply saying exactly what moved and the days closed following it, an unchanged form is refused rather than logged, the download carries the events the screen lists and says that nothing was sent, and every event the run added is taken off again so the workspace is left as it was found — then password recovery is walked end to end: the sign-in screen links to it, a request for a real address and for a made-up one answer identically, a cross-origin caller is refused, and a link nobody issued cannot set a password. It exits non-zero on any failed check and tolerates a log that already has entries, so it can be run repeatedly, against a local `prisma dev` database or against a deployment (`--base https://…`, `--read-only` to leave an instance unwritten). It also walks the recovery round trip the way an operator would: a Super Admin opens the recorded-messages console, reveals the link, and the script then sets a new password through the real form endpoint, signs in with it, confirms the link cannot be used twice, and checks that the console afterwards marks it as used. That changes the demo bursar's password, so it never runs under `--read-only`. Pass `--database-url "$DATABASE_URL"` as well and it checks the stored row too — status `RECORDED`, provider `record-only`, `sentAt` null — independently of any screen. It is deliberately not part of CI, which has no server to point at; it is the check to run before showing the app to anyone.
