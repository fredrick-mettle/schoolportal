import { describe, expect, it } from "vitest";
import { buildDemoSeed, SCHOOL_SLUG, type DemoSeedExpectations } from "../../scripts/demo/generate-seed";
import { ARM_ENV, applyDemoSeed, censusDiff, censusSql, clientOptions, describeSsl, isArmed, seedTransactionBody } from "../../scripts/demo/apply-seed";

/**
 * Unit guards for `scripts/demo/apply-seed.ts` — the part that decides whether a
 * destructive operation runs at all, and whether it is allowed to commit. The
 * database round trip itself is exercised against a real PostgreSQL by
 * `tests/integration/demo-seed.test.ts` (which applies the same SQL this script
 * would send); what is tested here is the arbitration around it.
 */

const DEMO_PASSWORD_HASH = "$2b$12$00000000000000000000000000000000000000000000000000000";
const seed = buildDemoSeed({ passwordHash: DEMO_PASSWORD_HASH });

describe("demo seed apply", () => {
  it("encrypts to the pooler without inventing a certificate authority", () => {
    // `pg` escalates sslmode=require — and no sslmode at all — to full chain
    // verification, which the pooler's self-signed certificate cannot pass, and it
    // re-derives that from the URL *after* applying explicit options. So the
    // rewrite has to land in the connection string, not only in the options.
    const require = clientOptions("postgres://u:***@host:5432/db?sslmode=require");
    expect(require.ssl).toEqual({ rejectUnauthorized: false });
    expect(require.connectionString).toContain("sslmode=no-verify");
    expect(require.connectionString).not.toContain("require");

    const plain = clientOptions("postgres://u:***@host:5432/db?sslmode=disable");
    expect(plain.ssl).toBe(false);
    expect(plain.connectionString).toContain("sslmode=disable");

    const verified = clientOptions("postgres://u:***@host:5432/db?sslmode=verify-full");
    expect(verified.ssl).toBe(true);
    expect(verified.connectionString).toContain("sslmode=verify-full");

    // An unspecified mode must not become a certificate requirement the URL never
    // asked for, and every other parameter has to survive the rewrite untouched.
    const bare = clientOptions("postgres://u:***@host:5432/db");
    expect(bare.ssl).toEqual({ rejectUnauthorized: false });
    expect(bare.connectionString).toBe("postgres://u:***@host:5432/db?sslmode=no-verify");
    const mixed = clientOptions("postgres://u:***@host:5432/postgres?pgbouncer=true&connect_timeout=15&sslmode=require");
    expect(mixed.connectionString).toBe(
      "postgres://u:***@host:5432/postgres?pgbouncer=true&connect_timeout=15&sslmode=no-verify",
    );
    expect(describeSsl("postgres://secret:***@host:5432/db?sslmode=require"))
      .toBe("sslmode=require -> encrypted, certificate chain not verified (driver asked for sslmode=no-verify)");
    // Never echo the URL: it carries the password.
    expect(describeSsl("postgres://secret:***@host:5432/db")).not.toContain("secret");
  });

  it("does nothing unless it is armed with the demo slug", () => {
    expect(isArmed({})).toBe(false);
    expect(isArmed({ [ARM_ENV]: "" })).toBe(false);
    expect(isArmed({ [ARM_ENV]: "another-school" })).toBe(false);
    expect(isArmed({ [ARM_ENV]: `  ${SCHOOL_SLUG}  ` })).toBe(true);
  });

  it("hands the transaction to the caller, keeping the seed's own guards", () => {
    const body = seedTransactionBody(seed.sql);
    expect(body).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/m);
    // The guard and the money assertion are statements, not transaction control,
    // and must survive: they are what makes a double run and a bad reseed fail.
    expect(body).toContain("refusing to seed twice");
    expect(body).toContain("$assert$");
    expect(() => seedTransactionBody("BEGIN;\nSELECT 1;\nBEGIN;\nSELECT 2;")).toThrow(/BEGIN\/COMMIT pair/);
    expect(() => seedTransactionBody("SELECT 1;")).toThrow(/BEGIN\/COMMIT pair/);
  });

  it("clears every scratch table before creating it, so a second apply can run", () => {
    // On PostgreSQL a temporary table dies with its session, so this is a no-op.
    // A local `prisma dev` server is PGlite — one backend behind a socket — where
    // a scratch table outlives the connection that created it, and re-seeding the
    // same server then fails with "relation … already exists" before it has written
    // anything. Checked for every temp table the generator emits, so a third one
    // cannot reintroduce the failure.
    const created = [...seed.sql.matchAll(/CREATE TEMP TABLE "([A-Za-z]+)"/g)].map((match) => match[1]);
    expect(created.length).toBeGreaterThanOrEqual(2);
    for (const name of created) {
      const drop = seed.sql.indexOf(`DROP TABLE IF EXISTS "${name}";`);
      const create = seed.sql.indexOf(`CREATE TEMP TABLE "${name}"`);
      expect(drop, `${name} is never dropped`).toBeGreaterThan(-1);
      expect(drop, `${name} must be dropped before it is created`).toBeLessThan(create);
    }
  });

  it("measures the demo workspace, never the whole database", () => {
    // Every census key has to be scoped — to the demo school, to the demo slug, or
    // to the reserved id block — or it counts rows the seed never wrote. An
    // unscoped key makes a replace impossible on a preview anybody has used:
    // linking a guardian to a pupil creates an invited parent account, and the
    // workspace can then never census clean again.
    const scoped = [/FROM s\)/, /5eed%/, /"slug" = \$1/];
    const sql = censusSql();
    const keys = [...sql.matchAll(/AS "([A-Za-z]+)"/g)];
    expect(keys.length).toBeGreaterThan(30);

    let previous = 0;
    for (const match of keys) {
      const end = (match.index ?? 0) + match[0].length;
      const statement = sql.slice(previous, end);
      previous = end;
      expect(
        scoped.some((pattern) => pattern.test(statement)),
        `${match[1]} is not scoped to the demo workspace: ${statement.trim().replace(/\s+/g, " ").slice(0, 140)}`,
      ).toBe(true);
    }
  });

  it("measures exactly the keys the generator promises", () => {
    const measured = [...censusSql().matchAll(/AS "([a-zA-Z]+)"/g)].map((match) => match[1] ?? "");
    const promised = Object.keys(seed.expected);
    for (const key of promised) expect(measured, `census is missing ${key}`).toContain(key);
    for (const key of measured) expect(promised, `census measures unknown ${key}`).toContain(key);
  });

  it("accepts a census that matches and names every difference", () => {
    const matching = Object.fromEntries(
      Object.entries(seed.expected).map(([key, value]) => [key, typeof value === "number" ? String(value) : value]),
    );
    expect(censusDiff(seed.expected, matching)).toEqual([]);

    const money: Record<string, string> = { ...matching, billed: String(Number(seed.expected.billed)) };
    expect(censusDiff(seed.expected, money)).toEqual([]); // 25380 and 25380.00 are the same money

    const drift: Record<string, string> = { ...matching, students: "23", reversedReceiptNumber: "RCP-2026-0010" };
    const problems = censusDiff(seed.expected, drift);
    expect(problems).toEqual([
      "students: expected 24, found 23",
      "reversedReceiptNumber: expected RCP-2026-0009, found RCP-2026-0010",
    ]);

    const missing: Record<string, string> = { ...matching };
    delete missing["receipts"];
    expect(censusDiff(seed.expected as DemoSeedExpectations, missing)).toContain("receipts: the census query does not measure this");
    expect(censusDiff(seed.expected, { ...matching, bogus: "1" })).toContain("bogus: measured but not promised");
  });

  it("rolls back when the database disagrees with the generator", async () => {
    const statements: string[] = [];
    const rowsFor = (expected: boolean): Record<string, string> =>
      Object.fromEntries(
        Object.entries(seed.expected).map(([key, value]) => [
          key,
          key === "students" && !expected ? "23" : String(value),
        ]),
      );
    const makeClient = (rows: Record<string, string>) => () => {
      const client = {
        connect: async () => undefined,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        query: async (text: string): Promise<{ rows: any[] }> => {
          statements.push(text.trim().split("\n")[0]?.slice(0, 48) ?? "");
          if (text.includes('AS "students"')) return { rows: [rows] };
          if (text.includes('"passwordHash" AS hash'))
            return { rows: [{ hash: DEMO_PASSWORD_HASH, email: "bursar@akosua-demo.test" }] };
          if (text.includes("pg_has_role")) return { rows: [{ may: true }] };
          if (text.includes('count(*) FILTER (WHERE "slug"')) return { rows: [{ schools: "1", demo: "1" }] };
          return { rows: [] };
        },
        end: async () => undefined,
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return client as any;
    };

    await expect(
      applyDemoSeed({ connectionString: "postgres://u:***@db.example:5432/postgres", replace: true, makeClient: makeClient(rowsFor(false)) }),
    ).rejects.toThrow(/does not match the generator[\s\S]*students: expected 24, found 23/);
    expect(statements).toContain("ROLLBACK");
    expect(statements.some((line) => line === "COMMIT")).toBe(false);
    // The digest came from the rows being replaced, and the demo accounts were
    // removed by id block — never a blanket truncate of every user.
    expect(statements).toContain(`DELETE FROM "User" WHERE "id"::text LIKE '5eed%'`);
    expect(statements.some((line) => line.startsWith('TRUNCATE "School" CASCADE'))).toBe(true);

    statements.length = 0;
    const census = await applyDemoSeed({
      log: (line: string) => statements.push(`log:${line}`),
      connectionString: "postgres://u:***@db.example:5432/postgres",
      replace: true,
      makeClient: makeClient(rowsFor(true)),
    });
    expect(statements).toContain("COMMIT");
    expect(statements.some((line) => line.startsWith("log:demo:seed:apply -> db.example:5432: sslmode=unspecified")))
      .toBe(true);
    // Replacing without --hash keeps a password that already exists, and says whose
    // it is: one account's digest becomes every demo account's digest.
    expect(
      statements.some((line) =>
        line.startsWith("log:reusing the password digest of bursar@akosua-demo.test for every demo account"),
      ),
    ).toBe(true);
    expect(census["students"]).toBe("24");
    expect(census["billed"]).toBe(seed.expected.billed);
  }, 30_000);

  it("refuses to replace through a role that cannot truncate", async () => {
    const statements: string[] = [];
    const client = {
      connect: async () => undefined,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      query: async (text: string): Promise<{ rows: any[] }> => {
        statements.push(text.trim().split("\n")[0]?.slice(0, 40) ?? "");
        if (text.includes("pg_has_role")) return { rows: [{ may: false }] };
        return { rows: [] };
      },
      end: async () => undefined,
    };
    await expect(
      applyDemoSeed({
        connectionString: "postgres://u:***@db.example:5432/postgres",
        replace: true,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        makeClient: () => client as any,
      }),
    ).rejects.toThrow(/owner role: connect with DIRECT_URL/);
    expect(statements).toContain("ROLLBACK");
  }, 30_000);

  it("refuses to truncate a database that holds a real school", async () => {
    const statements: string[] = [];
    const client = {
      connect: async () => undefined,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      query: async (text: string): Promise<{ rows: any[] }> => {
        statements.push(text.trim().split("\n")[0]?.slice(0, 40) ?? "");
        if (text.includes("pg_has_role")) return { rows: [{ may: true }] };
        if (text.includes('count(*) FILTER (WHERE "slug"')) return { rows: [{ schools: "3", demo: "1" }] };
        return { rows: [] };
      },
      end: async () => undefined,
    };
    await expect(
      applyDemoSeed({
        connectionString: "postgres://u:***@db.example:5432/postgres",
        replace: true,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        makeClient: () => client as any,
      }),
    ).rejects.toThrow(/refusing to truncate a database with real records/);
    expect(statements).toContain("ROLLBACK");
    expect(statements.some((line) => line.startsWith("TRUNCATE"))).toBe(false);
  }, 30_000);
});
