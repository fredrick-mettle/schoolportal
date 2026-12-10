import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { toCsv } from "@/lib/csv";
import { formatGhanaDate } from "@/lib/format";
import { withPlatformContext } from "@/lib/tenancy/context";
import { getSubscriptionWorkspace, subscriptionLedgerCsvRows, writePlatformAudit } from "@/server/services/subscriptions";

export const runtime = "nodejs";

/**
 * CSV export of the platform's subscription ledger: the catalogue, every school's
 * entitlement, and every receipt recorded against one.
 *
 * Mirrors the system-activity export beside it. The file is built from the same service call
 * the `/platform/subscriptions` screen makes, so a download cannot disagree with what an
 * operator has just read on the page — and the download is recorded *after* the file is
 * assembled, so the file never claims to contain its own record. Access is checked twice: from
 * the session here, and again by `withPlatformContext`, which will not open the transaction
 * unless the caller still holds an active SUPER_ADMIN grant.
 *
 * A school's own staff cannot reach it and are not told what it holds: the ledger is every
 * school's business and nobody's but the platform's.
 */

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  const session = await auth();
  if (!session?.user?.id || !session.user.isPlatformAdmin || session.user.mustChangePassword) {
    return NextResponse.json({ error: "Platform administrator access is required." }, { status: 403 });
  }
  const operatorId = session.user.id;
  const operatorName = session.user.email ?? session.user.name ?? "Platform administrator";

  try {
    const workspace = await withPlatformContext(operatorId, (tx) => getSubscriptionWorkspace(tx));

    const rows = subscriptionLedgerCsvRows({
      workspace,
      heading: "Subscriptions — SchoolDesk platform",
      exportedBy: operatorName,
    });
    rows.push(
      [],
      [
        `${workspace.counts.subscribed} of ${workspace.counts.schools} school(s) on a plan, ` +
          `${workspace.counts.payments} receipt(s), ${workspace.totals.recordedAllTimeLabel} recorded in all` +
          `${workspace.truncated ? `, the first ${workspace.limits.maxRows} schools only` : ""}.`,
      ],
      ["Every receipt here is a record of money that moved elsewhere. SchoolDesk charged nothing, and no provider was contacted to produce this file."],
    );

    await withPlatformContext(operatorId, async (tx) => {
      await writePlatformAudit(tx, {
        actorUserId: operatorId,
        action: "SUBSCRIPTION_LEDGER_EXPORTED",
        entityType: "SubscriptionLedger",
        entityId: null,
        details: {
          source: "platform_subscriptions",
          plans: workspace.plans.length,
          schools: workspace.counts.schools,
          subscribed: workspace.counts.subscribed,
          payments: workspace.counts.payments,
          recordedAmount: Number(workspace.totals.recordedAllTime),
        },
      });
    });

    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="schooldesk-subscriptions-${formatGhanaDate(new Date()).replaceAll("/", "-")}.csv"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Subscription ledger export failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The subscription ledger could not be exported. Try again or contact support." }, { status: 500 });
  }
}
