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
    // The first version of this script died in the build container on
    // `self-signed certificate in certificate chain`, because `pg` upgrades
    // sslmode=require to full verification while Prisma does not.
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=require").ssl).toEqual({ rejectUnauthorized: false });
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=no-verify").ssl).toEqual({ rejectUnauthorized: false });
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=disable").ssl).toBe(false);
    // Unspecified is what the deployment env actually holds, and it is the case
    // that failed the first two builds: `pg` escalates it to verify-full.
    expect(clientOptions("postgres://u:***@host:5432/db").ssl).toEqual({ rejectUnauthorized: false });
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=verify-full").ssl).toBe(true);
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=verify-ca").ssl).toBe(true);
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=prefer").ssl).toBe(false);
    expect(describeSsl("postgres://u:***@host:5432/db?sslmode=require"))
      .toBe("sslmode=require -> encrypted, certificate chain not verified");
    expect(describeSsl("postgres://u:***@host:5432/db"))
      .toBe("sslmode=unspecified -> encrypted, certificate chain not verified");
    expect(describeSsl("postgres://u:***@host:5432/db?sslmode=verify-full"))
      .toBe("sslmode=verify-full -> encrypted, certificate chain verified");
    // Never echo the URL: it carries the password.
    expect(describeSsl("postgres://secret:***@host:5432/db")).not.toContain("secret");
    expect(clientOptions("postgres://u:***@host:5432/db?sslmode=require").connectionString)
      .toBe("postgres://u:***@host:5432/db?sslmode=require");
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
          if (text.includes('"passwordHash" AS hash')) return { rows: [{ hash: DEMO_PASSWORD_HASH }] };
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
    expect(statements.some((line) => line.startsWith('DELETE FROM "User"'))).toBe(true);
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
