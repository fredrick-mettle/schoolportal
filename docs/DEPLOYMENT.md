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

The migration history includes partial unique indexes for one active academic year and term per school and one primary guardian per student, staff first-login password-change support, the tenant-scoped school-update RLS policy, and Phase 4 financial amount/status check constraints. The Phase 1 core migration already creates `AttendanceRecord` with same-school foreign keys and indexes and includes it in the tenant RLS policy, so Phase 5 required no additional attendance schema migration. Phase 6 adds `Assessment` and `AssessmentScore` through its own migration, including tenant RLS, same-school foreign keys, and database enforcement of score maxima. Phase 8 adds school-year `GradeBand` rows with tenant RLS, same-school academic-year foreign keys, threshold checks, and uniqueness constraints. Phase 9 adds no database migration; term previews are computed from existing assessments, enrollments, marks, and grade bands. No real PostgreSQL database is configured for this repository; all migrations and RLS constraints have been exercised in PGlite only. Before production, apply every pending migration through Prisma's normal deployment workflow and verify it on the chosen provider. If an older version of the core migration has already been applied to a real database, **do not edit or replay that applied migration**. Preserve its recorded history, create appropriate follow-up migrations for any missing Phase 2/3 schema changes, and apply the Phase 4 fee-check, Phase 6 assessment, and Phase 8 grade-band migrations as separate migrations.

## Current sandbox limitation

This development environment can reach npm but cannot reach Prisma's binary download host. `npm run typecheck`, `npm run lint`, `npm run test`, `npm audit`, direct Prisma schema WASM validation, and embedded PostgreSQL migration/RLS checks are run separately. Standard Prisma CLI generation/migration-engine commands and the final `npm run build` (which invokes Prisma engine generation) need a runtime with the Prisma engine host reachable and a configured PostgreSQL database. `npx next build` can validate the Next.js compilation independently of Prisma generation.
