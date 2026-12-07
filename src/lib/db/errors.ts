/**
 * Recognising the errors Prisma throws, so route handlers can answer with their own
 * wording instead of the driver's.
 *
 * Two things make this worth a module of its own:
 *
 * 1. The same conflict arrives with different codes depending on the path it took.
 *    A model call reports Prisma's own `P2002`; a raw query reports the PostgreSQL
 *    unique-violation code `23505`, sometimes wrapped as `P2010` with the real code in
 *    `meta`. Checking only one of them lets a duplicate through as a 500.
 * 2. Since Prisma 7 the `message` quotes the source lines around the failing call, so
 *    it names server files and reproduces the query. Echoing `error.message` to a
 *    browser therefore leaks the repository layout — and, worse, it *matches* substring
 *    checks meant for the application's own validation errors, because the quoted
 *    source contains those very strings. `isDatabaseError` exists so a handler can tell
 *    "a message I wrote" from "a message the driver wrote" before repeating either.
 */

type PrismaErrorShape = { code?: unknown; meta?: { code?: unknown } };

function asPrismaError(error: unknown): PrismaErrorShape | null {
  if (!error || typeof error !== "object") return null;
  return error as PrismaErrorShape;
}

/** The Prisma (`P####`) or PostgreSQL (`#####`) code behind an error, if it carries one. */
export function databaseErrorCode(error: unknown): string | null {
  const details = asPrismaError(error);
  if (!details) return null;
  if (typeof details.code === "string" && /^(P\d{4}|\d{5})$/.test(details.code)) return details.code;
  if (details.code === "P2010" && typeof details.meta?.code === "string") return details.meta.code;
  return null;
}

/**
 * Whether this error came from the database layer rather than from our own code.
 * Never send `error.message` to a client when this returns true.
 */
export function isDatabaseError(error: unknown): boolean {
  if (databaseErrorCode(error)) return true;
  const name = error instanceof Error ? error.constructor.name : "";
  return name.startsWith("Prisma");
}

/** A unique constraint rejected the write: the record already exists. */
export function isUniqueConflict(error: unknown): boolean {
  const code = databaseErrorCode(error);
  return code === "P2002" || code === "23505";
}

/** The row being updated or deleted is not there (or is not in this tenant). */
export function isMissingRecord(error: unknown): boolean {
  const code = databaseErrorCode(error);
  return code === "P2025" || code === "P2015" || code === "P2016";
}
