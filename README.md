# SchoolDesk

SchoolDesk is a multi-tenant school management and parent portal for private basic schools in Ghana. This repository began as a README-only project and is being developed in verified phases.

## Current status

Phases 1–12 are implemented: staff authentication and onboarding, tenant-scoped school setup, student records with editable guardian contacts and recorded guardian consent, private profile photographs, termly fee structures and invoices with discounts/waivers and audited payment reversals, school-recorded payment receipts, daily class attendance with term reports and an in-school absence follow-up list, raw assessment score entry and CSV export, school-configured assessment grades, configurable per-assessment term weights, weighted term-result previews with incomplete-mark handling, frozen finalized term-result snapshots with per-student comments, headteacher sign-off, publication state, and audited reopening, plus printable/CSV-exportable student report cards and CSV exports of invoices and receipts. Attendance, scores, exports, and derived results are available to School Admins, Headteachers, and assigned Teachers; only School Admins and Headteachers can configure grade bands, sign off or publish results, or reopen finalized results. Fees are available to School Admins, Headteachers, and Bursars. No parent portal, SMS/WhatsApp delivery, or payment provider is connected, so nothing is sent to families — publishing a snapshot only marks it ready inside the school workspace, and an absence alert is a worklist for the school office rather than a message to a guardian. See:

- [Implementation status](docs/IMPLEMENTATION_STATUS.md)
- [User guide](docs/USER_GUIDE.md)
- [Deployment notes](docs/DEPLOYMENT.md)

## Hosted preview

A preview of the current `main` runs on Vercel against a dedicated Supabase PostgreSQL database (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#hosted-preview-supabase--vercel) for the provisioning steps, the runtime role, and the connection-string constraints). It holds one fixed demo workspace, *Akosua Model Basic School (demo)*: 24 pupils across Basic 3 and Basic 4, a Michaelmas register including three unexplained absence streaks, 24 invoices (three with discounts), 18 receipts (one part-payment, one reversed), consent recorded for 22 pupils with two outstanding, and guardian contacts that deliberately include one pupil with no contact and one with two contacts but no primary, so the warning states are visible. The preview URL and the shared demo password are handed out with the preview and are not stored in this repository.

The preview is not a different product: nothing is sent to families, no payment provider settles a receipt, photos stay in the database rather than object storage, and the audit trail is write-only in this build — server actions record it, and no screen or read endpoint exposes it. Because Vercel's deployment protection is on by default, the `*.vercel.app` preview URL asks for a Vercel sign-in unless protection is turned down for the project.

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

For Vercel and managed PostgreSQL setup, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Bulk import of students, guardians, results, and report cards, result notifications, the parent OTP portal, online payment integrations and provider-confirmed refunds, subscriptions and Super Admin billing, off-database (S3/CDN) photo storage, and production backup automation remain future work and are not presented as enabled features.
