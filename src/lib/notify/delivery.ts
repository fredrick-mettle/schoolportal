import { prisma } from "@/lib/db/prisma";
import { selectNotificationProvider, type DeliveryOutcome, type NotificationMessage } from "@/lib/notify/provider";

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
  const provider = selectNotificationProvider();

  const row = await prisma.notificationOutbox.create({
    data: {
      userId: message.userId ?? null,
      channel: message.channel,
      kind: message.kind,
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

  await prisma.notificationOutbox.update({
    where: { id: row.id },
    data: {
      status: outcome.status,
      provider: outcome.provider,
      providerReference: outcome.providerReference ?? null,
      failureReason: outcome.failureReason ?? null,
      sentAt: outcome.status === "SENT" ? new Date() : null,
    },
  });

  // The recipient and any link stay out of the log: server logs are shipped to
  // aggregators, and a reset link in one is a credential.
  console.info(
    `notification ${outcome.status.toLowerCase()}: kind=${message.kind} channel=${message.channel} provider=${outcome.provider} id=${row.id}`,
  );

  return { id: row.id, outcome };
}
