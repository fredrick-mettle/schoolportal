import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A real PostgreSQL endpoint for tests that need the *application's* data path —
 * Prisma Client, its driver adapter, the migrations, the constraints — rather than
 * hand-written SQL.
 *
 * The other integration suites drive PGlite directly, which proves the SQL but not the
 * code around it, and those two layers disagree more often than you would think: a
 * renamed column, a `where` clause Prisma widens, a constraint only the ORM path
 * reaches. This helper closes that gap without Docker or a hosted database.
 *
 * It uses `startPrismaDevServer` from `@prisma/dev` — the same PGlite-backed server
 * `prisma dev` runs, whose own documentation says it exists for development and
 * testing. It is stateless (in memory, discarded on close), listens on 127.0.0.1 on
 * ports reserved at runtime, and never touches a real cluster.
 *
 * ## What this harness cannot prove: row-level security
 *
 * PGlite's socket server authenticates **every** connection as its own `postgres`
 * superuser. Measured, not assumed: connecting with a separate `LOGIN` role's
 * credentials still reports `current_user = postgres`, `rolsuper = true`, and adding
 * `options=-c role=schooldesk_runtime` to the connection string is ignored too.
 * PostgreSQL exempts superusers from row-level security unconditionally — even on
 * tables marked `FORCE ROW LEVEL SECURITY` — so the policies are inert here.
 *
 * Anything asserting tenant isolation through this harness is therefore asserting the
 * application's own `schoolId` scoping, not the database policies. The policies are
 * covered by `tests/integration/rls.test.ts`, which runs inside PGlite and can
 * `SET ROLE schooldesk_runtime` (a superuser may set a role; a client may not connect
 * as one), and by the hosted preview database, where the application really does
 * connect as an unprivileged role.
 */

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const generatedClientEntry = path.join(repoRoot, "node_modules", ".prisma", "client", "index.js");

/**
 * Whether `prisma generate` has produced a client. Route handlers import
 * `@prisma/client` at module scope, so without a generated client they cannot even be
 * loaded: suites that need one check this first and report themselves skipped rather
 * than failing on a machine that has not run `npm run db:generate`.
 */
export function isPrismaClientGenerated(): boolean {
  return existsSync(generatedClientEntry);
}

/** Reserves an unused local port by binding and immediately releasing it. */
async function reservePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const address = probe.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Could not reserve a local port for the test database.");
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.close(() => resolve());
  });
  return port;
}

/** Applies every migration in `prisma/migrations`, in filename order. Returns their names. */
export async function applyMigrations(connectionString: string): Promise<string[]> {
  const pg = (await import("pg")).default;
  const migrationsDir = path.join(repoRoot, "prisma", "migrations");
  const names = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    for (const name of names) {
      await client.query(readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8"));
    }
  } finally {
    await client.end();
  }
  return names;
}

export type AppDatabase = {
  /** A `pg`-compatible connection string for the migrated database. */
  readonly url: string;
  /** Names of the migrations that were applied, in order. */
  readonly migrations: readonly string[];
  /** Stops the server and discards the in-memory database. */
  close(): Promise<void>;
};

/**
 * Starts a throwaway PostgreSQL-compatible server, applies the migrations, and hands
 * back a connection string. The caller owns the lifecycle: always `close()` it.
 */
export async function startAppDatabase(name = `schooldesk-test-${process.pid}`): Promise<AppDatabase> {
  const { startPrismaDevServer } = await import("@prisma/dev");
  const [databasePort, port, shadowDatabasePort, streamsPort] = await Promise.all([
    reservePort(),
    reservePort(),
    reservePort(),
    reservePort(),
  ]);

  const server = await startPrismaDevServer({
    name,
    persistenceMode: "stateless",
    databasePort,
    port,
    shadowDatabasePort,
    streamsPort,
  });

  const url = `postgres://postgres:postgres@127.0.0.1:${databasePort}/template1?sslmode=disable`;
  try {
    const migrations = await applyMigrations(url);
    return { url, migrations, close: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}
