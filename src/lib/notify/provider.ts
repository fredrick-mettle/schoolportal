import { createHmac } from "node:crypto";

/**
 * Outbound messages, behind an interface, with nothing configured by default.
 *
 * SchoolDesk does not send SMS, WhatsApp, or email today, and this module does
 * not pretend otherwise. It defines the one seam a delivery service plugs into,
 * and ships a default provider that **records** a message instead of sending it,
 * so the rest of the application can be written as though delivery exists while
 * staying honest about what happens: a password reset link is stored for an
 * operator to hand over, not emailed to anybody.
 *
 * Adding a real provider is a matter of implementing `NotificationProvider` and
 * naming it in `NOTIFICATION_PROVIDER`. A generic `webhook` provider is included
 * because it needs no vendor SDK and no dependency: it signs a JSON POST with an
 * HMAC and lets the operator point it at SES, Resend, Twilio, Arkesel, Mnify,
 * n8n, or a queue of their own.
 *
 * Rules this module keeps:
 * - a misconfigured or unreachable provider never throws. Recovery flows must
 *   not fail because messaging is broken; the message stays recorded and the
 *   failure is written next to it.
 * - nothing is sent unless an operator configured it. There is no default
 *   network call, no vendor key inferred from the environment, and no simulated
 *   delivery marked as sent.
 */

export type NotificationChannel = "EMAIL" | "SMS" | "WHATSAPP";

/**
 * What the message is for. Stored on the row, so an outbox can be filtered.
 *
 * `PASSWORD_RESET` is account-level: it is written for a person by a caller who is
 * not signed in and belongs to no workspace. `ANNOUNCEMENT` and `ABSENCE_ALERT`
 * are a school's own messages about its own pupils and staff, and carry the
 * `schoolId` that lets the school read them back and nobody else.
 */
export const NOTIFICATION_KINDS = ["PASSWORD_RESET", "ANNOUNCEMENT", "ABSENCE_ALERT"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotificationStatus = "RECORDED" | "SENT" | "FAILED";

export interface NotificationMessage {
  channel: NotificationChannel;
  kind: NotificationKind;
  /** An email address or an E.164 phone number, as the channel requires. */
  recipient: string;
  subject?: string | null;
  body: string;
  /** Absolute or root-relative; providers that need an absolute URL must say so. */
  link?: string | null;
  userId?: string | null;
  /** The workspace this message belongs to. Absent for account-level messages. */
  schoolId?: string | null;
  /**
   * What the message is *about*, as a key the caller chooses: `absence:<pupil>:<day>`,
   * `announcement:<id>:<person>`. A partial unique index on `(kind, reference)`
   * makes a second attempt a conflict rather than a duplicate, so a button pressed
   * twice messages nobody twice.
   */
  reference?: string | null;
}

export interface DeliveryOutcome {
  status: NotificationStatus;
  provider: string;
  providerReference?: string | null;
  failureReason?: string | null;
}

export interface NotificationProvider {
  /** Stable id, stored on every row this provider handled. */
  readonly id: string;
  /** False when the operator named this provider but did not finish configuring it. */
  readonly configured: boolean;
  /** Human-readable state, for logs and operator screens. Never a secret. */
  describe(): string;
  send(message: NotificationMessage): Promise<DeliveryOutcome>;
}

export const RECORD_ONLY_PROVIDER_ID = "record-only";

/**
 * The default: writes nothing anywhere and tells the caller the message was
 * recorded. The durable record is the outbox row the delivery layer keeps, which
 * is what an operator reads when messaging is not connected.
 */
export const recordOnlyProvider: NotificationProvider = {
  id: RECORD_ONLY_PROVIDER_ID,
  configured: true,
  describe: () => "no delivery provider configured — messages are recorded, not sent",
  async send() {
    return { status: "RECORDED", provider: RECORD_ONLY_PROVIDER_ID };
  },
};

const WEBHOOK_TIMEOUT_MS = 10_000;

/** Signs the body so the receiving endpoint can prove it came from this app. */
export function webhookSignature(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function webhookProvider(url: string, secret: string): NotificationProvider {
  return {
    id: "webhook",
    configured: true,
    describe: () => `webhook delivery to ${new URL(url).host}`,
    async send(message) {
      const body = JSON.stringify({
        channel: message.channel,
        kind: message.kind,
        recipient: message.recipient,
        subject: message.subject ?? null,
        body: message.body,
        link: message.link ?? null,
        // Passed on so a provider can dedupe on its side too. `schoolId` is not:
        // a tenant id means nothing to a provider, and there is no reason to hand
        // an internal identifier to a third party.
        reference: message.reference ?? null,
        sentAt: new Date().toISOString(),
      });
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "schooldesk-notifications/1",
            "x-schooldesk-signature": webhookSignature(body, secret),
          },
          body,
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        if (!response.ok) {
          // The status only: a provider's error page is not ours to store or show.
          return { status: "FAILED", provider: "webhook", failureReason: `webhook answered ${response.status}` };
        }
        const reference = response.headers.get("x-schooldesk-reference") ?? response.headers.get("x-message-id");
        return { status: "SENT", provider: "webhook", providerReference: reference };
      } catch (error) {
        return {
          status: "FAILED",
          provider: "webhook",
          failureReason: error instanceof Error && error.name === "TimeoutError" ? "webhook timed out" : "webhook could not be reached",
        };
      }
    },
  };
}

/**
 * Chooses the provider from the environment. An unknown name, or a named
 * provider that is missing its configuration, falls back to recording — with a
 * warning, because silently not sending is how a deployment ends up believing
 * messages are going out.
 */
export function selectNotificationProvider(env: NodeJS.ProcessEnv = process.env): NotificationProvider {
  const selected = (env.NOTIFICATION_PROVIDER ?? "").trim().toLowerCase();

  if (selected === "" || selected === "none" || selected === RECORD_ONLY_PROVIDER_ID) return recordOnlyProvider;

  if (selected === "webhook") {
    const url = (env.NOTIFICATION_WEBHOOK_URL ?? "").trim();
    const secret = (env.NOTIFICATION_WEBHOOK_SECRET ?? "").trim();
    if (!url || !secret) {
      console.warn("NOTIFICATION_PROVIDER=webhook needs NOTIFICATION_WEBHOOK_URL and NOTIFICATION_WEBHOOK_SECRET; messages will be recorded instead of sent.");
      return { ...recordOnlyProvider, configured: false, describe: () => "webhook provider named but not configured — messages are recorded, not sent" };
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("not an http(s) URL");
      return webhookProvider(url, secret);
    } catch {
      console.warn("NOTIFICATION_WEBHOOK_URL is not a usable http(s) URL; messages will be recorded instead of sent.");
      return { ...recordOnlyProvider, configured: false, describe: () => "webhook URL is not usable — messages are recorded, not sent" };
    }
  }

  console.warn(`Unknown NOTIFICATION_PROVIDER "${selected}"; messages will be recorded instead of sent.`);
  return { ...recordOnlyProvider, configured: false, describe: () => `unknown provider "${selected}" — messages are recorded, not sent` };
}
