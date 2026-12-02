# Deployment notes — Phases 1–9

## Local development

Requirements: Node.js 20.19+ (Node 22 recommended), npm, and PostgreSQL 14+.

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to a PostgreSQL runtime connection using a role that is **not** a superuser and has `NOBYPASSRLS`.
3. Set `DIRECT_URL` to a direct (non-pooled) migration connection. In local development, it may equal `DATABASE_URL`.
4. Set a random `AUTH_SECRET` and `AUTH_URL=http://localhost:3000`.
5. Run `npm install`, `npm run db:generate`, `npm run db:migrate`, then `npm run dev`.
6. To seed a development Super Admin and clearly labeled demo school, configure the seed variables in `.env.example`, set `ALLOW_DEMO_SEED=true` only locally, and run `npm run db:seed`.

Phases 2–9 add no provider credentials or new environment variables; fees, attendance, raw assessment marks, assessment CSV exports, school-configured individual assessment grades, and draft term-result previews are available to authorized school staff. `npm run build` invokes Prisma Client generation before the Next.js build. Do not commit `.env`, credentials, database exports, or backups. Never set `ALLOW_DEMO_SEED=true` in production.

## Runtime database role and RLS

PostgreSQL superusers and roles with `BYPASSRLS` ignore row-level security, even when tables use `FORCE ROW LEVEL SECURITY`. Do not use a Supabase service role or a superuser as the app's runtime identity. Create separate restricted runtime and migration credentials where the provider permits. The migration role may create/alter schema; the runtime role needs only the application's required table privileges and must have `NOBYPASSRLS`.

Verify the runtime role before production:

```sql
SELECT rolname, rolsuper, rolbypassrls
FROM pg_roles
WHERE rolname = current_user;
```

The app sets school context with transaction-local `set_config` calls. Do not change these to connection-level settings; pooled connections must not retain tenant context between requests. School setup is server-authorized for administrators/headteachers, additionally filtered by tenant RLS, and audited.

## Vercel + managed PostgreSQL

1. Provision PostgreSQL on Neon or Supabase and create separate migration/runtime credentials where supported.
2. Add `DATABASE_URL`, `DIRECT_URL`, `AUTH_SECRET`, and `AUTH_URL` in Vercel Project Settings. `AUTH_URL` must match the public deployment origin.
3. Configure Vercel to build with `npm run build`. Apply migrations as a controlled release step with `npm run db:deploy` using the migration connection.
4. Verify the runtime role is not a superuser and does not have `BYPASSRLS`. Run the RLS suite against the chosen provider before accepting real school, student, attendance, assessment, or financial records.
5. Configure managed daily backups, retention, and a tested restore process. Do not store database exports/backups in Git. A provider backup plan is guidance only; automated backup and restore orchestration is not implemented in the app.
6. Configure monitoring, TLS, rate limits at the edge, and an incident process before public launch.

The current app does not have external SMS, WhatsApp, payment, queue, or private file-storage credentials configured. Parent OTP, messages, online payment, and private uploads are not enabled. Do not enable them until provider credentials, delivery/error handling, and webhook verification are implemented. SchoolDesk does not report a provider delivery or payment success unless a real configured integration confirms it.

## Migration history warning

The migration history includes partial unique indexes for one active academic year and term per school and one primary guardian per student, staff first-login password-change support, the tenant-scoped school-update RLS policy, and Phase 4 financial amount/status check constraints. The Phase 1 core migration already creates `AttendanceRecord` with same-school foreign keys and indexes and includes it in the tenant RLS policy, so Phase 5 required no additional attendance schema migration. Phase 6 adds `Assessment` and `AssessmentScore` through its own migration, including tenant RLS, same-school foreign keys, and database enforcement of score maxima. Phase 8 adds school-year `GradeBand` rows with tenant RLS, same-school academic-year foreign keys, threshold checks, and uniqueness constraints. Phase 9 adds no database migration; term previews are computed from existing assessments, enrollments, marks, and grade bands. The migrations were originally exercised only in PGlite (the embedded PostgreSQL the test suite replays them into). They have since been applied in order, unmodified, to a real managed PostgreSQL 17.12 instance by `prisma migrate deploy` — see the hosted-preview section below — which also produced the `_prisma_migrations` history through Prisma rather than by hand. A second production database still needs the same normal deployment workflow, and the RLS suite must be re-run against it before real school records are accepted. If an older version of the core migration has already been applied to a real database, **do not edit or replay that applied migration**. Preserve its recorded history, create appropriate follow-up migrations for any missing Phase 2/3 schema changes, and apply the Phase 4 fee-check, Phase 6 assessment, and Phase 8 grade-band migrations as separate migrations.

## Hosted preview (Supabase + Vercel)

Provisioned on 2026-12-01 for a clickable preview of `main`: a Supabase Postgres project (`schoolportal-preview`, `eu-west-1`, PostgreSQL 17.12) and a Vercel project (`schoolportal`) connected to `fredrick-mettle/schoolportal` with `main` as the production branch and a build command of `npm run db:deploy && npm run build`, so migrations run through Prisma before the Next.js build.

**Connection strings.** A Supabase database created today resolves `db.<project-ref>.supabase.co` to an AAAA record only, and both Vercel build containers and Vercel functions have IPv4 egress. The result is `P1001: Can't reach database server` — not an authentication failure. The preview therefore points `DATABASE_URL` and `DIRECT_URL` at Supabase's pooler hostname, which is IPv4-reachable:

- Both URLs use **session mode** (`:5432`), not transaction mode (`:6543`). `prisma migrate deploy` takes an advisory lock and prepared statements, which transaction pooling is not safe for. This is a deliberate deviation from the "direct, non-pooled migration connection" advice above; revisit it if the project gets the IPv4 add-on for the direct host, and prefer the direct host for migrations when it is reachable.
- Pooler usernames carry the project ref (`postgres.<ref>` / `schooldesk_runtime.<ref>`).
- Do not compose the pooler hostname from the region. `aws-0-eu-west-1.pooler.supabase.com` failed for this project with `FATAL: (ENOTFOUND) tenant/user postgres.<ref> not found` while `aws-1-eu-west-1.pooler.supabase.com` connected; the tenant is registered per pooler cluster. Read the host from the dashboard's Connect dialog (or the provider's pooler-config API) instead of guessing the `aws-N` prefix.

**Roles.** `DATABASE_URL` uses a dedicated runtime role (`schooldesk_runtime`: `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, `NOBYPASSRLS`, connection limit, and a validity date); `DIRECT_URL` uses the owner role for migrations only. `ALTER DEFAULT PRIVILEGES IN SCHEMA public` for tables and sequences was set for the owner role *before* the migrations ran, so every table the migrations create is granted to the runtime role automatically (36 tables verified) — objects created outside that default, or by another role, still need explicit grants.

**Verified against that provider.** All seven migrations applied in order and unmodified via `prisma migrate deploy`, creating the `_prisma_migrations` history through Prisma. Row-level security is enabled and forced on the 30 tenant tables with 35 policies. Connecting as the runtime role (using `GRANT schooldesk_runtime TO postgres` plus `SET LOCAL ROLE`, which makes this check repeatable — revoke it again when you are done): no tenant GUC → `SELECT` on `"Student"` returns 0 rows; the school's own `app.current_school_id` → 24 pupils, 24 invoices, 677 attendance rows; a foreign school id → 0 rows; `app.is_platform_admin = 'true'` → cross-tenant rows, the documented Super Admin override. Nothing in this list is enforced by hiding rows in application code.

**Not verified by this preview.** No browser click-through was possible from the development sandbox (its network allowlist cannot reach the deployment host), so screen-by-screen confirmation is still a human step. The demo dataset is inserted as SQL with the owner role rather than through the application's write paths, which exercises reads, aggregations, check constraints, and unique indexes, but not the forms. No backup schedule, no monitoring, no rate limiting, and no staging/production separation were configured. Vercel's deployment protection is left at the project default (Vercel authentication for every `*.vercel.app` URL except custom domains), so the preview link asks for a Vercel sign-in; turn it down under Project Settings → Authentication or attach a custom domain before sharing it with non-admins.

**Demo data.** The preview holds one labeled demo school: 24 pupils in two classes, a Michaelmas register of 677 marks (625 present, 32 absent, 12 late, 8 excused) carrying four streaks of three days or more, 24 invoices of which three carry waivers, 18 receipts including one part-payment and one reversal, consent on file for 22 pupils, 25 guardian contacts, and deliberately imperfect households — one pupil with no contact, one with two contacts and no primary, one enrolled but never marked. `FeeStructure`, `TeacherProfile`, and `ClassSubjectAssignment` rows exist so the setup screens read as configured; `GradeBand`, `Assessment`, photos, and audit rows are intentionally empty so the results, upload, and audit surfaces show their warning states.

The dataset is produced and applied by two scripts, and the preview database has been rebuilt from them, so what is live is exactly what the committed code emits:

```bash
npm run demo:seed:sql -- --hash "$DEMO_PASSWORD_HASH" -o /tmp/demo-seed.sql   # print the SQL
npm run demo:seed:apply -- --replace                                          # apply it, self-verified
```

`--replace` is guarded three ways: it does nothing unless `DEMO_RESEED=akosua-demo` is set in the environment; it refuses any database that holds a school other than the demo one, so it cannot truncate real records by pointing at the wrong connection string; and it runs as one transaction that is rolled back unless a census of the freshly written rows agrees with the generator key for key. That last guard is not theoretical — it fired on the first attempt (`FeePayment.number` instead of `receiptNumber` in the census), and the database still held the previous workspace afterwards. The reseed itself was run from the deployment build container, the only environment with a route to the database, by adding `DEMO_RESEED=akosua-demo npx tsx scripts/demo/apply-seed.ts --replace` between `db:deploy` and `build` for one push and removing it on the next; `vercel.json` now carries the build command so that knob is a reviewable file rather than a dashboard setting. It also means the digest of the shared demo password never appears in a command, an env file, or a commit: `--replace` reads it back from the rows it is about to drop, so the accounts you were handed sign in to the rebuilt workspace unchanged.

Nothing is verified here by the app's own write paths: applying SQL exercises reads, aggregations, check constraints, unique indexes, and the receipt-immutability triggers, but no form. Two facts are worth knowing about the shape. Ids live in a reserved `5eed…` family — entities under `5eed0000-0000-4000-8000-…`, register rows under `5eed0700-…` so a `row_number()`-derived id can never collide with a hand-written one — and every account carries a phone number in the canonical twelve-digit form `normalizeGhanaPhone` returns, so the school-setup and staff forms accept the value they display; both are asserted by `tests/integration/demo-seed.test.ts`, which applies all seven migrations to PGlite, runs the generated SQL, checks the counts, the streaks, and invoice-to-allocation consistency, confirms the rows stay invisible to the runtime role until `app.current_school_id` names the school, and asserts the seed refuses to run twice. Against the real server the same isolation was confirmed again after the reseed by temporarily granting `schooldesk_runtime` to `postgres`: 0 pupils with no tenant context, 24 pupils / 677 marks / 18 receipts with the demo school's id, 0 rows with a foreign id, and the second-run guard raising `refusing to seed twice`. The grant was revoked immediately afterwards, as it must be.

The follow-up list is worth stating precisely, because the data and the rule are different things. The register lays absences out in four consecutive runs (5, 3, 6 and 3 marked days for pupils 003, 004, 008 and 014), but `getAttendanceReportWorkspace` flags a pupil on *total* absences inside the selected term reaching `absenceAlertDays` (3), per class. So the screen shows three pupils in Basic 3 A — 6, 5 and 3 days — and one in Basic 4 A, with 3; all four have a primary contact and consent on file, so the row is complete rather than blank. `tests/integration/demo-seed.test.ts` asserts both readings, the streaks and the flagged list, so neither can drift away from this paragraph unnoticed.

All seeded staff accounts share one bcrypt (cost 12) demo password that is handed over with the preview link and never committed. `ALLOW_DEMO_SEED` remains unset — that flag belongs to `prisma/seed.ts`, which creates a Super Admin and a small labeled demo school through Prisma instead.

## Current sandbox limitation

This development environment can reach npm but cannot reach Prisma's binary download host. `npm run typecheck`, `npm run lint`, `npm run test`, `npm audit`, direct Prisma schema WASM validation, and embedded PostgreSQL migration/RLS checks are run separately. Standard Prisma CLI generation/migration-engine commands and the final `npm run build` (which invokes Prisma engine generation) need a runtime with the Prisma engine host reachable and a configured PostgreSQL database. `npx next build` can validate the Next.js compilation independently of Prisma generation. Because `prisma generate` cannot run here, anything only the Prisma validator catches survives undetected until a hosted build runs it: `StudentPhoto.data` carried a redundant `@db.Bytea` native attribute that PostgreSQL accepts in the migration DDL but Prisma 7 rejects with `P1012`, and it was removed only after the preview build failed on it. Treat `npm run db:generate && npm run typecheck && npm run build` on a runtime with the engine host reachable as part of verifying any schema change.
