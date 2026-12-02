# SchoolDesk

SchoolDesk is a multi-tenant school management and parent portal for private basic schools in Ghana. This repository began as a README-only project and is being developed in verified phases.

## Current status

Phases 1–10 are implemented: staff authentication and onboarding, tenant-scoped school setup, student and guardian records, termly fee structures and invoices, school-recorded payment receipts, daily class attendance, raw assessment score entry and CSV export, school-configured assessment grades, equal-weight term-result previews with incomplete-mark handling, and frozen finalized term-result snapshots with audited reopening. Attendance, scores, exports, and derived results are available to School Admins, Headteachers, and assigned Teachers; only School Admins and Headteachers can configure grade bands or reopen finalized results. Fees are available to School Admins, Headteachers, and Bursars. Report cards and parent publishing are not enabled, and no payment provider or parent OTP portal is connected. See:

- [Implementation status](docs/IMPLEMENTATION_STATUS.md)
- [User guide](docs/USER_GUIDE.md)
- [Deployment notes](docs/DEPLOYMENT.md)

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

For Vercel and managed PostgreSQL setup, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Configurable assessment weighting, report cards, attendance exports/alerts, SMS/WhatsApp delivery, parent OTP access, online payment integrations, refunds/reversals, subscriptions, and production backup automation remain future work and are not presented as enabled features.
