import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { startAppDatabase, type AppDatabase } from "../helpers/app-database";
import { applyDemoSeed } from "../../scripts/demo/apply-seed";
import { buildDemoSeed } from "../../scripts/demo/generate-seed";

/**
 * Re-seeding a demo workspace, driven against a real PostgreSQL endpoint.
 *
 * `tests/integration/demo-seed.test.ts` proves the seed builds a workspace worth
 * showing somebody, and `tests/unit/demo-seed-apply.test.ts` proves the operator
 * script arbitrates correctly around it. Neither can see what happens when the
 * same script is pointed at a database that *already holds* the workspace — which
 * is the normal case, because a preview gets rebuilt every time the demo data
 * changes. Two defects lived in exactly that gap and survived twelve phases of
 * seeding:
 *
 * - the seed's scratch tables are `CREATE TEMP TABLE`, and a temporary table
 *   belongs to a session on PostgreSQL, but a local `prisma dev` server is PGlite:
 *   one backend behind a socket, so a scratch table outlives the connection that
 *   made it and the next apply died on `relation "demoAbsence" already exists`
 *   before it had written a row;
 * - the closing census counted every `"User"` row, so one account the seed never
 *   wrote made the workspace impossible to census clean — and `--replace` refuses
 *   to commit on a census mismatch, so the preview could never be rebuilt again.
 *
 * Both are only visible by applying the seed more than once to one server, so
 * that is all this file does. It needs no generated Prisma client (the operator
 * script talks to PostgreSQL directly), which is why it does not skip itself the
 * way the route-handler suites do.
 */

/** A well-formed bcrypt digest, not a usable password: the generator only checks shape. */
const DEMO_PASSWORD_HASH = "$2b$12$00000000000000000000000000000000000000000000000000000";
const BURSAR = "bursar@akosua-demo.test";

describe("re-seeding a demo workspace", () => {
  let database: AppDatabase;

  beforeAll(async () => {
    database = await startAppDatabase(`schooldesk-reseed-${process.pid}`);
  }, 180_000);

  afterAll(async () => {
    await database?.close();
  });

  /** One connection per call, the way the operator script connects. */
  async function withClient<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  }

  async function storedDigest(email: string): Promise<string> {
    return withClient(async (client) => {
      const result = await client.query<{ hash: string | null }>(
        `SELECT "passwordHash" AS hash FROM "User" WHERE "email" = $1`,
        [email],
      );
      return result.rows[0]?.hash ?? "";
    });
  }

  it("replaces the workspace it just seeded, twice on the same server", async () => {
    const seeded = await applyDemoSeed({
      connectionString: database.url,
      passwordHash: DEMO_PASSWORD_HASH,
      replace: false,
    });
    expect(seeded["schools"]).toBe("1");
    expect(seeded["students"]).toBe("24");

    // The second apply is the first replace, and it is where a re-seed of a local
    // preview used to die: the scratch tables from the apply above are still in the
    // PGlite backend, so `CREATE TEMP TABLE "demoAbsence"` met a table that already
    // existed. A third apply proves the fix is not a one-shot cleanup.
    const replaced = await applyDemoSeed({
      connectionString: database.url,
      passwordHash: DEMO_PASSWORD_HASH,
      replace: true,
    });
    expect(replaced).toEqual(seeded);

    const again = await applyDemoSeed({
      connectionString: database.url,
      passwordHash: DEMO_PASSWORD_HASH,
      replace: true,
    });
    expect(again).toEqual(seeded);
  }, 180_000);

  it("keeps the password the accounts already had, and says whose digest that is", async () => {
    const before = await storedDigest(BURSAR);
    expect(before).toBe(DEMO_PASSWORD_HASH);

    const logs: string[] = [];
    const census = await applyDemoSeed({
      connectionString: database.url,
      replace: true,
      log: (line: string) => logs.push(line),
    });
    expect(census["students"]).toBe("24");
    expect(await storedDigest(BURSAR)).toBe(before);

    // Replacing without a digest reuses one that is already there, so an operator
    // cannot lock themselves out of their own preview by rebuilding it. Which
    // account it came from is printed: one digest becomes every demo account's
    // digest, and "the first by email" is the bursar — the very account
    // `scripts/dev/smoke.mjs` rewrites, so a replace run straight after a smoke
    // keeps the smoke's password. Correct, but a mystery unless it is said.
    expect(
      logs.some((line) => line.startsWith(`reusing the password digest of ${BURSAR} for every demo account`)),
      "the reused digest is not named in the output",
    ).toBe(true);
    expect(logs.some((line) => line.includes("pass --hash to choose one"))).toBe(true);
  }, 180_000);

  it("replaces a workspace an account the seed never wrote is sitting in", async () => {
    // This is the account the application creates when a guardian contact is linked
    // to a pupil and no account exists to link: invited, no address, no password.
    // `scripts/dev/smoke.mjs` makes one on every run, which is how a local preview
    // acquired a user the seed had never written. The membership, parent profile
    // and guardian link that come with it all point at the school, so a replace
    // truncates them; the account itself does not, and survives — as it should,
    // since a re-seed must not delete an account it did not create.
    const stray = randomUUID();
    await withClient((client) =>
      client.query(
        `INSERT INTO "User" ("id", "fullName", "email", "passwordHash", "mustChangePassword", "status", "updatedAt")
         VALUES ($1, $2, NULL, NULL, false, 'ACTIVE', CURRENT_TIMESTAMP)`,
        [stray, "Invited guardian"],
      ),
    );

    // The census counts the demo workspace rather than the database, so this
    // commits. Unscoped, it reported `users: expected 29, found 30` and rolled back
    // — permanently, because nothing a replace does removes that account.
    const census = await applyDemoSeed({ connectionString: database.url, replace: true });
    expect(census["users"]).toBe("29");
    expect(census["students"]).toBe("24");

    const survivors = await withClient(async (client) => {
      const result = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM "User" WHERE "id" = $1`, [
        stray,
      ]);
      return Number(result.rows[0]?.n ?? -1);
    });
    expect(survivors, "a replace deleted an account outside the reserved id block").toBe(1);
  }, 180_000);

  it("leaves no scratch table behind that the seed does not drop first", async () => {
    // On PostgreSQL a temporary table belongs to a session, so a new connection
    // sees nothing here. A `prisma dev` server is PGlite — one backend behind a
    // socket — and the scratch tables the applies above created are still in it,
    // visible to a connection that never made them, which is why `CREATE TEMP
    // TABLE` met a table that already existed. The assertion is written to hold in
    // both worlds: whatever survives, the seed must drop before it creates, and a
    // scratch table added later without its own `DROP` fails here rather than in
    // somebody's preview.
    const seedSql = buildDemoSeed({ passwordHash: DEMO_PASSWORD_HASH }).sql;
    const surviving = await withClient(async (client) => {
      const result = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname LIKE 'pg_temp%' ORDER BY tablename`,
      );
      return result.rows.map((row) => row.tablename);
    });

    for (const name of surviving) {
      expect(seedSql, `${name} survives an apply and the seed never drops it`).toContain(
        `DROP TABLE IF EXISTS "${name}";`,
      );
    }
    // And the leak this suite is written against is still the one PGlite has: if
    // this ever passes with nothing surviving, PGlite grew session semantics and
    // the drops above became belt-and-braces rather than load-bearing.
    expect(surviving).toEqual(["demoAbsence", "demoMarkedDays"]);
  }, 180_000);
});
