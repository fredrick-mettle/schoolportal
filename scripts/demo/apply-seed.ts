/**
 * Applies (or re-applies) the hosted preview's demo workspace to a real database,
 * from the generator in `generate-seed.ts`, and refuses to commit unless the
 * resulting rows match what the generator says it emitted.
 *
 * Why this exists: the preview database was first loaded by pasting SQL into the
 * provider's editor, which is neither reviewable nor repeatable, and the
 * development sandbox has no network route to the database. This script is run
 * where a route does exist — the deployment build container — and it is safe to
 * leave in the toolchain because it does nothing unless it is explicitly armed:
 *
 *   DEMO_RESEED=akosua-demo npx tsx scripts/demo/apply-seed.ts --replace
 *
 * `--replace` deletes the existing demo workspace first (`TRUNCATE … CASCADE`, so
 * the receipt-immutability triggers cannot wedge the operation) and keeps the
 * staff password digest by reading it back from the rows it is about to drop —
 * that is why the digest never has to appear in a command line, an env file, or a
 * commit when the preview is rebuilt. On a database with no demo workspace yet,
 * omit `--replace` and pass `--hash <digest>` (or `DEMO_PASSWORD_HASH`).
 *
 * It is destructive to one thing only: rows whose `schoolId` is the demo school,
 * plus the demo accounts. It refuses to run against a database that holds any
 * other school, so it cannot be pointed at real records by accident.
 */

import "dotenv/config";
import { pathToFileURL } from "node:url";
import { Client, type ClientConfig } from "pg";
import { buildDemoSeed, SCHOOL_SLUG, type DemoSeedExpectations } from "./generate-seed";

/** The env var that arms this script. Its value must be the demo school's slug. */
export const ARM_ENV = "DEMO_RESEED";

export type ApplyOptions = {
  connectionString: string;
  /** Omit when `replace` is set: the digest is read back from the rows being
   *  replaced, which is how the preview keeps its shared demo password without
   *  the digest ever appearing in a command, an env file, or a commit. */
  passwordHash?: string;
  /** Drop an existing demo workspace before seeding, and reuse its digest. */
  replace: boolean;
  log?: (line: string) => void;
  /** Test seam. Defaults to a real `pg` client against `connectionString`. */
  makeClient?: (connectionString: string) => SqlClient;
};

export type SeedCensus = Record<keyof DemoSeedExpectations, string>;

/** The slice of `pg` this script needs, so the destructive decision logic can be
 *  driven by a fake in a unit test instead of a live database. */
export type SqlClient = {
  connect(): Promise<void>;
  query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
};

/**
 * The seed SQL opens its own `BEGIN;` and closes with `COMMIT;`. This script owns
 * the transaction instead, so that it can verify the result before committing and
 * roll the whole thing back if the census does not match. Comments are stripped so
 * the script can prove it removed exactly the two statements it means to.
 */
export function seedTransactionBody(sql: string): string {
  const lines = sql.split("\n");
  const begins = lines.filter((line) => line.trim() === "BEGIN;").length;
  const commits = lines.filter((line) => line.trim() === "COMMIT;").length;
  if (begins !== 1 || commits !== 1) {
    throw new Error(
      `the generated seed no longer wraps itself in exactly one BEGIN/COMMIT pair (found ${String(begins)} BEGIN, ${String(commits)} COMMIT)`,
    );
  }
  // Comments and blanks are not statements: the transaction control has to be the
  // first and last thing that actually runs, or stripping it changes the script.
  const statements = lines.map((line, index) => ({ line, index })).filter(({ line }) => {
    const text = line.trim();
    return text !== "" && !text.startsWith("--");
  });
  const open = statements[0];
  const close = statements[statements.length - 1];
  if ((open?.line.trim() ?? "") !== "BEGIN;" || (close?.line.trim() ?? "") !== "COMMIT;") {
    throw new Error("the seed's BEGIN/COMMIT are no longer its first and last statements; refusing to guess what to strip");
  }
  const drop = new Set([open?.index ?? -1, close?.index ?? -1]);
  return lines.filter((_, index) => !drop.has(index)).join("\n");
}

/** Every count and sum the generator promises, as one row of text. Scoped to the
 *  demo school by `schoolId`, so a stray table elsewhere cannot satisfy it. */
export function censusSql(): string {
  return `
    WITH s AS (SELECT "id" FROM "School" WHERE "slug" = $1)
    SELECT
      (SELECT count(*)::text FROM "School" WHERE "id" IN (SELECT "id" FROM s)) AS "schools",
      -- Scoped to the reserved id block: the same scope the seed writes to, and the
      -- same scope a replace deletes from. Counting the whole table instead would
      -- measure the database rather than the demo workspace, and a preview anybody
      -- has clicked through holds accounts the seed never made -- an invited
      -- guardian created by linking a contact, say -- so a replace could then never
      -- census clean, however correct the workspace it just rebuilt was.
      (SELECT count(*)::text FROM "User" WHERE "id"::text LIKE '5eed%') AS "users",
      (SELECT count(*)::text FROM "SchoolMembership" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "memberships",
      (SELECT count(*)::text FROM "SchoolMembershipRole" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "membershipRoles",
      (SELECT count(*)::text FROM "ParentProfile" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "parentProfiles",
      (SELECT count(*)::text FROM "Student" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "students",
      (SELECT count(*)::text FROM "StudentEnrollment" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "enrollments",
      (SELECT count(*)::text FROM "StudentGuardian" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "guardianLinks",
      (SELECT count(*)::text FROM "Student" WHERE "schoolId" IN (SELECT "id" FROM s) AND "consentCollectedAt" IS NOT NULL) AS "pupilsWithConsent",
      (SELECT count(*)::text FROM "Student" WHERE "schoolId" IN (SELECT "id" FROM s) AND "consentCollectedAt" IS NULL) AS "pupilsWithoutConsent",
      (SELECT count(*)::text FROM "Student" st WHERE st."schoolId" IN (SELECT "id" FROM s) AND NOT EXISTS (
         SELECT 1 FROM "StudentGuardian" g WHERE g."studentId" = st."id" AND g."isPrimary")) AS "pupilsWithoutPrimaryGuardian",
      (SELECT count(*)::text FROM "AttendanceRecord" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "attendanceRows",
      (SELECT count(DISTINCT "studentId")::text FROM "AttendanceRecord" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "markedPupils",
      (SELECT count(*)::text FROM "AttendanceRecord" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'ABSENT') AS "absentDays",
      (SELECT count(*)::text FROM "AttendanceRecord" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'LATE') AS "lateDays",
      (SELECT count(*)::text FROM "AttendanceRecord" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'EXCUSED') AS "excusedDays",
      (SELECT count(*)::text FROM "AttendanceRecord" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'PRESENT') AS "presentDays",
      (SELECT count(*)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "invoices",
      (SELECT count(*)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'PAID') AS "paidInvoices",
      (SELECT count(*)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'PARTIAL') AS "partialInvoices",
      (SELECT count(*)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'UNPAID') AS "unpaidInvoices",
      (SELECT count(*)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s) AND "discountAmount" > 0) AS "discountedInvoices",
      (SELECT count(*)::text FROM "InvoiceLineItem" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "invoiceLineItems",
      (SELECT count(*)::text FROM "FeePayment" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "receipts",
      (SELECT count(*)::text FROM "FeePayment" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'REVERSED') AS "reversedReceipts",
      (SELECT coalesce(min("receiptNumber"), '') FROM "FeePayment" WHERE "schoolId" IN (SELECT "id" FROM s) AND "status" = 'REVERSED') AS "reversedReceiptNumber",
      (SELECT count(*)::text FROM "PaymentAllocation" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "allocations",
      (SELECT count(*)::text FROM "FeeStructure" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "feeStructures",
      (SELECT count(*)::text FROM "FeeStructureItem" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "feeStructureItems",
      (SELECT count(*)::text FROM "TeacherProfile" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "teacherProfiles",
      (SELECT count(*)::text FROM "ClassSubjectAssignment" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "classSubjectAssignments",
      (SELECT count(*)::text FROM "Term" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "terms",
      (SELECT count(*)::text FROM "SchoolClass" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "classes",
      (SELECT count(*)::text FROM "Subject" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "subjects",
      (SELECT count(*)::text FROM "CalendarEvent" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "calendarEvents",
      -- The plan is counted by reserved id block rather than by school, for the reason the
      -- accounts are: a plan belongs to the platform, so a whole-table count would measure
      -- whatever else an operator has added to the catalogue and a replace could then never
      -- census clean.
      (SELECT count(*)::text FROM "SubscriptionPlan" WHERE "id"::text LIKE '5eed%') AS "subscriptionPlans",
      (SELECT count(*)::text FROM "SchoolSubscription" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "subscriptions",
      (SELECT coalesce((SELECT sub."status"::text FROM "SchoolSubscription" sub WHERE sub."schoolId" IN (SELECT "id" FROM s) LIMIT 1), '')) AS "subscriptionStatus",
      (SELECT count(*)::text FROM "SubscriptionPayment" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "subscriptionPayments",
      (SELECT coalesce(sum("amount"), 0)::text FROM "SubscriptionPayment" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "subscriptionCollected",
      (SELECT coalesce(sum("totalAmount"), 0)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "billed",
      (SELECT coalesce(sum("discountAmount"), 0)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "waived",
      (SELECT coalesce(sum("amountPaid"), 0)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "collected",
      (SELECT coalesce(sum("totalAmount" - "discountAmount" - "amountPaid"), 0)::text FROM "StudentInvoice" WHERE "schoolId" IN (SELECT "id" FROM s)) AS "outstanding"`;
}

/** Compares a live census against the generator's promise, key by key. */
export function censusDiff(expected: DemoSeedExpectations, actual: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  for (const [key, want] of Object.entries(expected)) {
    const got = actual[key];
    if (got === undefined) {
      problems.push(`${key}: the census query does not measure this`);
      continue;
    }
    if (String(got) === String(want)) continue;
    // `25380.00` and `25380` are the same money; compare numerically, because the
    // generator promises fixed two-decimal text and PostgreSQL prints what it is.
    if (Number.isFinite(Number(got)) && Number(got) === Number(want)) continue;
    problems.push(`${key}: expected ${String(want)}, found ${String(got)}`);
  }
  for (const key of Object.keys(actual)) {
    if (!(key in expected)) problems.push(`${key}: measured but not promised`);
  }
  return problems;
}

/**
 * Supabase's pooler presents a certificate from its own chain. `pg` v8.16 treats
 * `sslmode=require` as `verify-full` (see the deprecation note in its changelog)
 * and refuses it, while Prisma's driver does no verification at all — which is why
 * `prisma migrate deploy` connects from the same container and this script did not.
 * Honour the mode as written: encrypt, but only verify the chain when asked to.
 */
/** The `sslmode` a connection string asks for, without parsing the whole URL: the
 *  password is in there, and `URL` would re-encode it. */
function sslModeOf(connectionString: string): string {
  const query = connectionString.indexOf("?");
  if (query < 0) return "";
  const pair = connectionString
    .slice(query + 1)
    .split("&")
    .find((param) => /^ssl(mode)?=/i.test(param));
  return (pair?.split("=")[1] ?? "").trim();
}

/** Replace (or add) the `sslmode` parameter, leaving every other parameter alone. */
function withSslMode(connectionString: string, mode: string): string {
  const query = connectionString.indexOf("?");
  if (query < 0) return `${connectionString}?sslmode=${mode}`;
  const head = connectionString.slice(0, query);
  const kept = connectionString
    .slice(query + 1)
    .split("&")
    .filter((param) => param !== "" && !/^ssl(mode)?=/i.test(param));
  return `${head}?${[...kept, `sslmode=${mode}`].join("&")}`;
}

export type SslDecision = { ssl: boolean | { rejectUnauthorized: boolean}; mode: string };

/** What the connection string asks for, and what to hand the driver — as one
 *  decision, so the two can never disagree. Exported for the log line and tests. */
export function resolveSsl(connectionString: string): SslDecision {
  const mode = sslModeOf(connectionString);
  // Unspecified means "encrypt, but do not invent a chain to verify": a URL with no
  // mode is how Prisma connects from the same container, and `pg` would otherwise
  // escalate it to `verify-full` and refuse the pooler's certificate. Opt in with an
  // explicit `sslmode=verify-full`.
  const ssl = mode === "disable" || mode === "allow" || mode === "prefer" ? false
    : mode === "verify-ca" || mode === "verify-full" ? true
    : { rejectUnauthorized: false };
  return { ssl, mode: mode === "" ? "unspecified" : mode };
}

export function clientOptions(connectionString: string): ClientConfig {
  const { ssl } = resolveSsl(connectionString);
  // `pg` rebuilds its connection parameters from the URL *after* these options, so
  // an `sslmode=require` in the URL overrides an explicit `ssl` — which is how the
  // pooler's self-signed chain broke two builds that looked correctly configured.
  // So rewrite the parameter to say what was decided: `no-verify` is how
  // pg-connection-string spells "encrypted, chain unchecked".
  const mode = ssl === false ? "disable" : ssl === true ? "verify-full" : "no-verify";
  return { connectionString: withSslMode(connectionString, mode), ssl };
}

/** What `clientOptions` decided, for the build log. Never includes the URL. */
export function describeSsl(connectionString: string): string {
  const { ssl, mode } = resolveSsl(connectionString);
  const behaviour =
    ssl === false ? "plaintext" : ssl === true ? "encrypted, certificate chain verified" : "encrypted, certificate chain not verified";
  return `sslmode=${mode} -> ${behaviour} (driver asked for sslmode=${
    ssl === false ? "disable" : ssl === true ? "verify-full" : "no-verify"
  })`;
}

/** Reads one staff digest of the workspace being replaced, so the shared demo
 *  password survives a reseed without ever being passed in from outside. */
async function existingPasswordHash(client: SqlClient): Promise<{ hash: string; email: string | null }> {
  const result = await client.query<{ hash: string | null; email: string | null }>(
    `SELECT u."passwordHash" AS hash, u."email" AS email FROM "User" u
     JOIN "SchoolMembership" m ON m."userId" = u."id"
     JOIN "School" sc ON sc."id" = m."schoolId"
     WHERE sc."slug" = $1 AND u."passwordHash" IS NOT NULL
     ORDER BY u."email" LIMIT 1`,
    [SCHOOL_SLUG],
  );
  const row = result.rows[0];
  const hash = row?.hash ?? null;
  if (!hash) throw new Error(`--replace asked for the digest of ${SCHOOL_SLUG}, but no staff account with a password exists there`);
  return { hash, email: row?.email ?? null };
}

/** Refuses databases that hold a real school alongside (or instead of) the demo
 *  one, because `--replace` truncates. */
async function assertDemoOnlyDatabase(client: SqlClient): Promise<{ schools: number; demoSchools: number }> {
  const result = await client.query<{ schools: string; demo: string }>(
    `SELECT count(*)::text AS schools,
            count(*) FILTER (WHERE "slug" = $1)::text AS demo
     FROM "School"`,
    [SCHOOL_SLUG],
  );
  const schools = Number(result.rows[0]?.schools ?? -1);
  const demoSchools = Number(result.rows[0]?.demo ?? -1);
  if (schools !== demoSchools) {
    throw new Error(
      `this database holds ${schools - demoSchools} school(s) that are not the demo workspace; ` +
        `refusing to truncate a database with real records in it`,
    );
  }
  return { schools, demoSchools };
}

export async function applyDemoSeed(options: ApplyOptions): Promise<SeedCensus> {
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  // Say what it will connect to and how, before doing it: this is the line that
  // turns a failed rebuild from a mystery into a diagnosis. Host only — the URL
  // carries a password.
  let target = "";
  try {
    target = `${new URL(options.connectionString).host}: ${describeSsl(options.connectionString)}`;
  } catch {
    throw new Error("DIRECT_URL (or DATABASE_URL) is not a parseable PostgreSQL connection string");
  }
  log(`demo:seed:apply -> ${target}`);
  const client = (options.makeClient ?? ((url: string) => new Client(clientOptions(url)) as unknown as SqlClient))(
    options.connectionString,
  );

  await client.connect();
  try {
    await client.query("BEGIN");
    if (options.replace) {
      // Replacing means TRUNCATE, which only the schema owner may do. The runtime
      // role is deliberately not the owner, so an operator pointing this at
      // `DATABASE_URL` instead of `DIRECT_URL` gets a clear message, not a
      // permission error halfway through.
      const who = await client.query<{ may: boolean }>(
        `SELECT pg_has_role(current_user, 'postgres', 'usage') AS may`,
      );
      if (who.rows[0]?.may !== true) {
        throw new Error("replacing the demo workspace needs the owner role: connect with DIRECT_URL, not DATABASE_URL");
      }
    }
    const { demoSchools } = await assertDemoOnlyDatabase(client);
    if (options.replace && demoSchools === 0) {
      throw new Error("--replace was asked for, but this database has no demo workspace");
    }
    let passwordHash = options.passwordHash ?? "";
    if (options.replace) {
      log(`replacing the ${SCHOOL_SLUG} workspace: ${String(demoSchools)} demo school(s), no other schools present`);
      if (!passwordHash) {
        // Keep the password the accounts already have, so replacing a demo nobody
        // asked to re-key does not lock the operator out of their own preview.
        const kept = await existingPasswordHash(client);
        passwordHash = kept.hash;
        // And say whose digest that is. One account's password becomes every demo
        // account's password, and "the first by email" can change without anything
        // in the command changing: `scripts/dev/smoke.mjs` rewrites the bursar's
        // password, so a replace run straight after a smoke keeps that one. Read
        // from the output, that is a diagnosis; read from the keyboard, a mystery.
        log(
          `reusing the password digest of ${kept.email ?? `the first ${SCHOOL_SLUG} staff account`} for every demo account; pass --hash to choose one`,
        );
      }
      // TRUNCATE rather than DELETE, because receipts and allocations carry
      // delete-blocking immutability triggers on purpose: they must stop the app,
      // not stop an operator rebuilding a demo. Cascade reaches every tenant
      // table. Accounts are then removed by id block, which leaves any real user
      // (a Super Admin, for instance) untouched.
      await client.query(`TRUNCATE "School" CASCADE`);
      // The whole reserved family, not just `5eed0000`: the generator gives the
      // register its own range (`5eed0700`) so a row_number-derived id can never
      // collide with a hand-written one, and a new range must not be able to leave
      // an account behind.
      await client.query(`DELETE FROM "User" WHERE "id"::text LIKE '5eed%'`);
    }
    const seed = buildDemoSeed({ passwordHash });
    const body = seedTransactionBody(seed.sql);

    // Sent as one simple query so the whole script runs in this transaction; the
    // seed's own guard and assertion blocks are part of the text.
    await client.query(body);

    const census = await client.query<Record<string, string>>(censusSql(), [SCHOOL_SLUG]);
    const actual = census.rows[0] ?? {};
    const problems = censusDiff(seed.expected, actual);
    if (problems.length > 0) {
      throw new Error(`the seeded database does not match the generator; rolling back:\n  ${problems.join("\n  ")}`);
    }
    await client.query("COMMIT");
    log(`committed: ${Object.entries(seed.expected).map(([key, value]) => `${key}=${String(value)}`).join(" ")}`);
    return actual as SeedCensus;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

/** `DEMO_RESEED` must name the demo slug, or this script does nothing at all. */
export function isArmed(env: Record<string, string | undefined>): boolean {
  return (env[ARM_ENV] ?? "").trim() === SCHOOL_SLUG;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!isArmed(process.env)) {
    process.stdout.write(
      `demo:seed:apply: no-op. Set ${ARM_ENV}=${SCHOOL_SLUG} to replace the preview workspace, ` +
        `or pass --hash <digest> on a fresh database and set ${ARM_ENV}=${SCHOOL_SLUG} to create it.\n`,
    );
    return;
  }
  const flag = (name: string): string | null => {
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? (args[index + 1] ?? null) : null;
  };
  const replace = args.includes("--replace");
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "";
  if (!connectionString) throw new Error("DIRECT_URL or DATABASE_URL must be configured to apply the demo seed");

  await applyDemoSeed({
    connectionString,
    passwordHash: flag("--hash") ?? process.env.DEMO_PASSWORD_HASH ?? "",
    replace,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
