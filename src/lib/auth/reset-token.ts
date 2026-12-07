import { createHash, randomBytes } from "node:crypto";

/**
 * Recovery tokens: how they are made, stored, and turned into a link.
 *
 * The token itself is 32 bytes of `crypto.randomBytes` in base64url — 256 bits,
 * so it cannot be guessed and does not need to be secret from the person it was
 * issued to. Only its SHA-256 digest is stored, which means reading the
 * `PasswordResetToken` table (or a database dump, or a backup) does not produce a
 * working link. Tokens are single-use, expire, and are revoked when a newer one
 * is issued; the database enforces "one outstanding token per person" with a
 * partial unique index rather than leaving it to the caller.
 *
 * ## Why a link can be relative
 *
 * Building an absolute reset URL from the request's `Host` header is the classic
 * password-reset poisoning attack: an attacker asks for a reset for somebody
 * else's address with their own host in the header, and the victim receives a
 * link that hands the token to the attacker. So an absolute link is only built
 * from a base URL an operator configured (`AUTH_URL`, or
 * `PASSWORD_RESET_BASE_URL` to override it). With neither set, this returns a
 * root-relative path, which cannot be poisoned and is still usable by whoever
 * hands it over — they just have to say which address the school uses.
 */

export const RESET_TOKEN_BYTES = 32;
/** How long a link works. Short, because it travels outside the app. */
export const RESET_TOKEN_TTL_MINUTES = 60;
/** Base64url of 32 bytes is 43 characters; allow a little slack for other issuers. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

export function generateResetToken(): string {
  return randomBytes(RESET_TOKEN_BYTES).toString("base64url");
}

export function hashResetToken(token: string): string {
  return createHash("sha256").update(token.trim()).digest("hex");
}

export function resetTokenExpiresAt(from = new Date(), ttlMinutes = RESET_TOKEN_TTL_MINUTES): Date {
  return new Date(from.getTime() + ttlMinutes * 60_000);
}

/**
 * Rejects anything that cannot be a token before it is used in a query.
 *
 * Surrounding punctuation is stripped first, because mail clients and chat apps
 * glue a full stop, quote marks, or brackets onto a copied link. Only characters
 * outside the base64url alphabet are removed, so a mangled token still fails the
 * shape test instead of being silently repaired into a different one.
 */
export function sanitizeResetToken(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim().replace(/^[^A-Za-z0-9_-]+|[^A-Za-z0-9_-]+$/g, "");
  return TOKEN_PATTERN.test(value) ? value : null;
}

/**
 * The base URL an absolute link would be built from, or `null` when no operator
 * has configured one — in which case links stay root-relative.
 */
export function configuredBaseUrl(): string | null {
  const configured = (process.env.PASSWORD_RESET_BASE_URL ?? process.env.AUTH_URL ?? "").trim();
  if (!configured) return null;
  try {
    const url = new URL(configured);
    // Only an http(s) origin can carry a reset link; refuse anything else rather
    // than emitting a link nobody can open.
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function passwordResetPath(token: string): string {
  return `/reset-password?token=${encodeURIComponent(token)}`;
}

/** Absolute when a base URL is configured, root-relative when it is not. */
export function passwordResetLink(token: string): string {
  const base = configuredBaseUrl();
  return base ? `${base}${passwordResetPath(token)}` : passwordResetPath(token);
}

/** Whether the link this deployment produces can be followed from an email. */
export function resetLinkIsAbsolute(): boolean {
  return configuredBaseUrl() !== null;
}

/**
 * Part of an address, shown on the reset screen so somebody holding a link knows
 * which account they are about to change — without printing the whole address on
 * a screen that may be read over a shoulder.
 */
export function maskEmailAddress(email: string): string {
  const [name, domain] = email.split("@");
  if (!name || !domain) return "your account";
  const visible = name.slice(0, Math.min(2, name.length));
  return `${visible}${"•".repeat(Math.max(1, Math.min(6, name.length - visible.length)))}@${domain}`;
}
