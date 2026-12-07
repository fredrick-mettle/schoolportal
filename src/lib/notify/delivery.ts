import { prisma } from "@/lib/db/prisma";
import { withAccountMessageContext, withTenantContext, type TransactionClient } from "@/lib/tenancy/context";
import {
  RECORD_ONLY_PROVIDER_ID,
  selectNotificationProvider,
  type DeliveryOutcome,
  type NotificationMessage,
} from "@/lib/notify/provider";

/**
 * Keeps the durable record of a message, then asks a provider to send it.
 *
 * The order matters: the row is written **before** delivery is attempted, so a
 * provider that times out, is misconfigured, or does not exist yet still leaves
 * behind exactly what the application wanted to say and to whom. Nothing is ever
 * marked `SENT` unless a provider said so — with no provider configured, rows
 * stay `RECORDED`, which is the truthful state on a deployment that cannot send.
 *
 * A provider failure is stored, logged, and returned; it never throws. Recovery
 * flows must not fail because messaging is broken.
 */

export interface RecordedNotification {
  id: string;
  outcome: DeliveryOutcome;
}

export async function deliverNotification(message: NotificationMessage): Promise<RecordedNotification> {
  // This is the account-level path: a caller who is not signed in, no tenant
  // context, and rows the school-side policies are deliberately blind to. A
  // school's own messages go through `recordNotification` inside the school's
  // transaction and `sendRecordedNotifications` after it commits — sending them
  // here would fail the row-level security policy, and failing loudly at the
  // call site beats an opaque permission error from the database.
  if (message.schoolId) {
    throw new Error("deliverNotification is for account-level messages; record a school's messages inside its own transaction");
  }
  const provider = selectNotificationProvider();

  const row = await prisma.notificationOutbox.create({
    data: {
      userId: message.userId ?? null,
      schoolId: null,
      channel: message.channel,
      kind: message.kind,
      reference: message.reference ?? null,
      recipient: message.recipient,
      subject: message.subject ?? null,
      body: message.body,
      link: message.link ?? null,
      provider: provider.id,
      status: "RECORDED",
    },
    select: { id: true },
  });

  let outcome: DeliveryOutcome;
  try {
    outcome = await provider.send(message);
  } catch (error) {
    // A provider is not allowed to break the caller's flow, but the reason is kept.
    outcome = {
      status: "FAILED",
      provider: provider.id,
      failureReason: error instanceof Error ? error.message.slice(0, 200) : "provider threw an unknown error",
    };
  }

  // In a context that can see exactly this row: a signed-out caller has no tenant,
  // and an UPDATE that cannot see its row updates nothing.
  await withAccountMessageContext(row.id, (tx) =>
    tx.notificationOutbox.update({
      where: { id: row.id },
      data: {
        status: outcome.status,
        provider: outcome.provider,
        providerReference: outcome.providerReference ?? null,
        failureReason: outcome.failureReason ?? null,
        sentAt: outcome.status === "SENT" ? new Date() : null,
      },
    }),
  );

  // The recipient and any link stay out of the log: server logs are shipped to
  // aggregators, and a reset link in one is a credential.
  console.info(
    `notification ${outcome.status.toLowerCase()}: kind=${message.kind} channel=${message.channel} provider=${outcome.provider} id=${row.id}`,
  );

  return { id: row.id, outcome };
}

/**
 * Writes the durable record inside the caller's own transaction, and does nothing
 * else — no provider is contacted here.
 *
 * That split is the point. A school's messages are written next to the change that
 * caused them (an announcement published, a follow-up list acted on) so the record
 * and the audit entry commit or roll back together, and delivery happens *after*
 * the commit, because a provider call inside a transaction would hold row locks
 * across somebody else's network for ten seconds a recipient.
 */
export async function recordNotification(
  tx: TransactionClient,
  message: NotificationMessage,
  providerId: string,
): Promise<string> {
  const row = await tx.notificationOutbox.create({
    data: {
      userId: message.userId ?? null,
      schoolId: message.schoolId ?? null,
      channel: message.channel,
      kind: message.kind,
      reference: message.reference ?? null,
      recipient: message.recipient,
      subject: message.subject ?? null,
      body: message.body,
      link: message.link ?? null,
      provider: providerId,
      status: "RECORDED",
    },
    select: { id: true },
  });
  return row.id;
}

export interface RecordedDelivery {
  /** The outbox row already committed for this message. */
  id: string;
  message: NotificationMessage;
}

export interface DeliverySummary {
  provider: string;
  /** Rows a provider was asked about. Zero when nothing is configured to send. */
  attempted: number;
  sent: number;
  failed: number;
}

/**
 * Asks the configured provider about messages that are already recorded, and writes
 * the answer back. Called after the recording transaction has committed.
 *
 * With no provider configured there is nothing to attempt and the rows are already
 * in their final, truthful state — `RECORDED`, waiting for somebody to carry them
 * the last mile — so this returns without touching the database at all. A row whose
 * status update fails is logged and counted, never thrown: the message is recorded,
 * and losing the rest of the batch over one row would be worse than a row that says
 * `RECORDED` when a provider had in fact answered.
 */
export async function sendRecordedNotifications(
  schoolId: string,
  recorded: ReadonlyArray<RecordedDelivery>,
): Promise<DeliverySummary> {
  const provider = selectNotificationProvider();
  const summary: DeliverySummary = { provider: provider.id, attempted: 0, sent: 0, failed: 0 };
  if (provider.id === RECORD_ONLY_PROVIDER_ID || recorded.length === 0) return summary;

  for (const entry of recorded) {
    let outcome: DeliveryOutcome;
    summary.attempted += 1;
    try {
      outcome = await provider.send(entry.message);
    } catch (error) {
      outcome = {
        status: "FAILED",
        provider: provider.id,
        failureReason: error instanceof Error ? error.message.slice(0, 200) : "provider threw an unknown error",
      };
    }
    if (outcome.status === "SENT") summary.sent += 1;
    if (outcome.status === "FAILED") summary.failed += 1;

    try {
      // Status updates happen in the school's own context: the row belongs to that
      // workspace, and the policy that lets a school update its own messages is the
      // same one that stops it updating anybody else's.
      await withTenantContext(schoolId, (tx) =>
        tx.notificationOutbox.update({
          where: { id: entry.id },
          data: {
            status: outcome.status,
            provider: outcome.provider,
            providerReference: outcome.providerReference ?? null,
            failureReason: outcome.failureReason ?? null,
            sentAt: outcome.status === "SENT" ? new Date() : null,
          },
        }),
      );
    } catch (error) {
      console.error(
        `notification status not updated: kind=${entry.message.kind} id=${entry.id} reason=${
          error instanceof Error ? error.message : "unknown"
        }`,
      );
    }

    // No recipient and no message text in the log: server logs are shipped to
    // aggregators, and what a school said to a parent is not ours to spread.
    console.info(
      `notification ${outcome.status.toLowerCase()}: kind=${entry.message.kind} channel=${entry.message.channel} provider=${outcome.provider} id=${entry.id}`,
    );
  }

  return summary;
}
