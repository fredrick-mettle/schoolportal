import type { Metadata } from "next";
import { PasswordResetForm } from "@/components/auth/password-reset-form";
import { sanitizeResetToken } from "@/lib/auth/reset-token";
import { inspectResetToken } from "@/server/services/password-reset";

export const metadata: Metadata = { title: "Reset your password" };

type ResetSearchParams = Promise<{ token?: string | string[] }>;

/**
 * One screen for both halves of recovery: ask for a link, or arrive holding one.
 *
 * The token is validated here, server-side, so somebody with a dead link is told
 * that plainly instead of being shown a form that would refuse them. Nothing about
 * the account is revealed beyond a masked address, and an unusable token is
 * reported the same way whatever made it unusable.
 */
export default async function ResetPasswordPage({ searchParams }: { searchParams: ResetSearchParams }) {
  const params = await searchParams;
  const token = sanitizeResetToken(Array.isArray(params.token) ? params.token[0] : params.token);
  const inspection = token ? await inspectResetToken(token) : null;

  return <PasswordResetForm token={token} inspection={inspection} />;
}
