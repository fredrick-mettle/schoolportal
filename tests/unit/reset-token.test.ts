import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESET_TOKEN_BYTES,
  RESET_TOKEN_TTL_MINUTES,
  configuredBaseUrl,
  generateResetToken,
  hashResetToken,
  maskEmailAddress,
  passwordResetLink,
  passwordResetPath,
  resetLinkIsAbsolute,
  resetTokenExpiresAt,
  sanitizeResetToken,
} from "@/lib/auth/reset-token";
import {
  NOTIFICATION_KINDS,
  RECORD_ONLY_PROVIDER_ID,
  recordOnlyProvider,
  selectNotificationProvider,
  webhookSignature,
} from "@/lib/notify/provider";

/**
 * The two pieces recovery is built from, tested without a database.
 *
 * A reset token is a credential, so the interesting properties are the ones an
 * attacker would exploit: that only a digest is ever stored, that a link cannot
 * be poisoned by a request header, and that nothing is sent unless an operator
 * configured a provider — because a deployment that quietly believes it emailed
 * a link is worse than one that says it recorded it.
 */

const BASE_URL_KEYS = ["PASSWORD_RESET_BASE_URL", "AUTH_URL"] as const;
const PROVIDER_KEYS = ["NOTIFICATION_PROVIDER", "NOTIFICATION_WEBHOOK_URL", "NOTIFICATION_WEBHOOK_SECRET"] as const;

function withEnv<T>(overrides: Record<string, string | undefined>, run: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("password reset tokens", () => {
  it("carries 256 bits of entropy in a URL-safe alphabet", () => {
    expect(RESET_TOKEN_BYTES).toBe(32);
    expect(RESET_TOKEN_TTL_MINUTES).toBe(60);

    const token = generateResetToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("never repeats across 400 draws", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 400; index += 1) seen.add(generateResetToken());
    expect(seen.size).toBe(400);
  });

  it("stores only a digest, so the table is not a set of working links", () => {
    const token = generateResetToken();
    const digest = hashResetToken(token);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(digest).not.toContain(token);
    expect(hashResetToken(`  ${token}  `)).toBe(digest);
    expect(hashResetToken(generateResetToken())).not.toBe(digest);
  });

  it("accepts a token from a query string or a mail client, and nothing else", () => {
    const token = generateResetToken();

    expect(sanitizeResetToken(token)).toBe(token);
    expect(sanitizeResetToken(`  ${token}  `)).toBe(token);
    // Clients append punctuation and tracking to links all the time.
    expect(sanitizeResetToken(`${token}.`)).toBe(token);
    expect(sanitizeResetToken(`"${token}"`)).toBe(token);
    expect(sanitizeResetToken(`(${token})`)).toBe(token);

    // A whole URL is not a token: the caller must pass the parameter's value.
    expect(sanitizeResetToken(`https://portal.example.com${passwordResetPath(token)}`)).toBeNull();
    expect(sanitizeResetToken(`${token}%2E`)).toBeNull();
    expect(sanitizeResetToken(`${token} AND 1=1`)).toBeNull();
    expect(sanitizeResetToken("")).toBeNull();
    expect(sanitizeResetToken(null)).toBeNull();
    expect(sanitizeResetToken(undefined)).toBeNull();
    expect(sanitizeResetToken("   ")).toBeNull();
    expect(sanitizeResetToken("tooshort")).toBeNull();
    expect(sanitizeResetToken("x".repeat(400))).toBeNull();
  });

  it("expires a link an hour after it is issued", () => {
    const from = new Date("2026-12-01T09:00:00.000Z");
    expect(resetTokenExpiresAt(from)).toEqual(new Date("2026-12-01T10:00:00.000Z"));
    expect(resetTokenExpiresAt(from, 5)).toEqual(new Date("2026-12-01T09:05:00.000Z"));
    expect(resetTokenExpiresAt().getTime()).toBeGreaterThan(Date.now());
  });
});

describe("the link a deployment produces", () => {
  it("is root-relative unless an operator configured an absolute base", () => {
    const token = generateResetToken();
    const path = passwordResetPath(token);

    expect(withEnv({ PASSWORD_RESET_BASE_URL: undefined, AUTH_URL: undefined }, () => configuredBaseUrl())).toBeNull();
    expect(withEnv({ PASSWORD_RESET_BASE_URL: undefined, AUTH_URL: undefined }, () => resetLinkIsAbsolute())).toBe(false);
    expect(withEnv({ PASSWORD_RESET_BASE_URL: undefined, AUTH_URL: undefined }, () => passwordResetLink(token))).toBe(path);
    expect(path).toBe(`/reset-password?token=${token}`);
  });

  it("prefers the recovery base URL, then AUTH_URL, and takes only the origin", () => {
    const token = generateResetToken();
    expect(
      withEnv({ PASSWORD_RESET_BASE_URL: "https://portal.example/dash", AUTH_URL: "https://auth.example" }, () =>
        passwordResetLink(token),
      ),
    ).toBe(`https://portal.example/reset-password?token=${token}`);
    expect(
      withEnv({ PASSWORD_RESET_BASE_URL: undefined, AUTH_URL: "https://auth.example" }, () => passwordResetLink(token)),
    ).toBe(`https://auth.example/reset-password?token=${token}`);
    expect(withEnv({ PASSWORD_RESET_BASE_URL: "  https://portal.example  ", AUTH_URL: undefined }, () => resetLinkIsAbsolute())).toBe(true);
  });

  it("refuses a base that could not carry a link, rather than emitting one", () => {
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "not a url", "ftp://portal.example"]) {
      expect(withEnv({ PASSWORD_RESET_BASE_URL: bad, AUTH_URL: undefined }, () => configuredBaseUrl()), bad).toBeNull();
    }
  });

  it("shows part of an address on the reset screen, not all of it", () => {
    expect(maskEmailAddress("akosua.mensah@akosua-demo.test")).toBe("ak••••••@akosua-demo.test");
    expect(maskEmailAddress("eleanor.head@example.com")).toBe("el••••••@example.com");
    // Short local parts keep at least one masked character.
    expect(maskEmailAddress("ab@example.com")).toBe("ab•@example.com");
    expect(maskEmailAddress("a@b.com")).toBe("a•@b.com");
    expect(maskEmailAddress("")).toBe("your account");
    expect(maskEmailAddress("not-an-address")).toBe("your account");
  });
});

describe("the delivery seam, with nothing configured", () => {
  it("names the kinds of message the application can produce", () => {
    // `PASSWORD_RESET` is account-level: written for a person by a caller who is not
    // signed in. The other two are a school's own messages about its own pupils and
    // staff, and carry the workspace that lets that school read them back.
    expect([...NOTIFICATION_KINDS]).toEqual(["PASSWORD_RESET", "ANNOUNCEMENT", "ABSENCE_ALERT"]);
    expect(RECORD_ONLY_PROVIDER_ID).toBe("record-only");
  });

  it("records instead of sending, and reaches no network", async () => {
    const outcome = await recordOnlyProvider.send({ channel: "EMAIL", kind: "PASSWORD_RESET", recipient: "a@b.test", body: "x" });

    expect(outcome).toEqual({ status: "RECORDED", provider: "record-only" });
    expect(recordOnlyProvider.configured).toBe(true);
    expect(recordOnlyProvider.describe()).toMatch(/not sent/);
  });

  it("selects recording when the operator configured nothing", () => {
    for (const value of [undefined, "", "none", "record-only", "RECORD-ONLY", " record-only "]) {
      const provider = withEnv({ NOTIFICATION_PROVIDER: value }, () => selectNotificationProvider());
      expect(provider.id, String(value)).toBe("record-only");
      expect(provider.configured, String(value)).toBe(true);
    }
  });

  it("warns and records when a provider is named but not usable", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const unknown = withEnv({ NOTIFICATION_PROVIDER: "twilio" }, () => selectNotificationProvider());
      expect(unknown.id).toBe("record-only");
      expect(unknown.configured).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("twilio"));

      warn.mockClear();
      const halfConfigured = withEnv(
        { NOTIFICATION_PROVIDER: "webhook", NOTIFICATION_WEBHOOK_URL: "https://hooks.example/in", NOTIFICATION_WEBHOOK_SECRET: undefined },
        () => selectNotificationProvider(),
      );
      expect(halfConfigured.id).toBe("record-only");
      expect(halfConfigured.configured).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("NOTIFICATION_WEBHOOK_URL"));

      warn.mockClear();
      const badUrl = withEnv(
        { NOTIFICATION_PROVIDER: "webhook", NOTIFICATION_WEBHOOK_URL: "javascript:alert(1)", NOTIFICATION_WEBHOOK_SECRET: "s" },
        () => selectNotificationProvider(),
      );
      expect(badUrl.configured).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("not a usable http(s) URL"));
    } finally {
      warn.mockRestore();
    }
  });

  it("selects the webhook provider only when both halves are present", () => {
    const provider = withEnv(
      { NOTIFICATION_PROVIDER: "webhook", NOTIFICATION_WEBHOOK_URL: "https://hooks.example/notify", NOTIFICATION_WEBHOOK_SECRET: "whsec_x" },
      () => selectNotificationProvider(),
    );

    expect(provider.id).toBe("webhook");
    expect(provider.configured).toBe(true);
    expect(provider.describe()).toBe("webhook delivery to hooks.example");
  });

  it("signs a webhook body so the receiver can prove the sender", () => {
    const secret = "whsec_test_key";
    const body = JSON.stringify({ kind: "PASSWORD_RESET", link: "https://portal.example/reset-password?token=abc" });
    const signature = webhookSignature(body, secret);

    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signature).toBe(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
    expect(webhookSignature(body, secret)).toBe(signature);
    expect(webhookSignature(body, "whsec_other_key")).not.toBe(signature);
    expect(webhookSignature(`${body} `, secret)).not.toBe(signature);
    // A signature must not smuggle the token back out.
    expect(signature).not.toContain("token=abc");
  });
});

describe("a provider that cannot be reached", () => {
  beforeEach(() => {
    process.env.NOTIFICATION_PROVIDER = "webhook";
    process.env.NOTIFICATION_WEBHOOK_SECRET = "whsec_test_key";
  });

  afterEach(() => {
    for (const key of PROVIDER_KEYS) delete process.env[key];
    for (const key of BASE_URL_KEYS) delete process.env[key];
    vi.restoreAllMocks();
  });

  it("fails closed: it never claims a message was sent", async () => {
    process.env.NOTIFICATION_WEBHOOK_URL = "https://hooks.invalid/notify";
    const provider = selectNotificationProvider();

    // Nothing in this sandbox can reach the internet, so this is the real
    // unreachable-provider path rather than a stubbed one.
    const outcome = await provider.send({
      channel: "EMAIL",
      kind: "PASSWORD_RESET",
      recipient: "a@b.test",
      body: "Reset your password",
      link: "https://portal.example/reset-password?token=x",
    });

    expect(outcome.status).toBe("FAILED");
    expect(outcome.provider).toBe("webhook");
    expect(outcome.failureReason).toMatch(/could not be reached|timed out|webhook answered/);
  });

  it("records the provider's status, not its body, and reads a reference header", async () => {
    process.env.NOTIFICATION_WEBHOOK_URL = "https://hooks.example/notify";
    const provider = selectNotificationProvider();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("<html>Internal error with a secret token inside</html>", { status: 502 }));

    const failed = await provider.send({ channel: "EMAIL", kind: "PASSWORD_RESET", recipient: "a@b.test", body: "x" });
    expect(failed).toEqual({ status: "FAILED", provider: "webhook", failureReason: "webhook answered 502" });

    // The signature and the JSON body the provider received.
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://hooks.example/notify");
    const headers = init.headers as Record<string, string>;
    const sentBody = String(init.body);
    expect(headers["x-schooldesk-signature"]).toBe(webhookSignature(sentBody, "whsec_test_key"));
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(sentBody)).toMatchObject({ channel: "EMAIL", kind: "PASSWORD_RESET", recipient: "a@b.test", link: null });
    expect(sentBody).not.toContain("whsec_test_key");

    fetchMock.mockResolvedValue(new Response("queued", { status: 202, headers: { "x-schooldesk-reference": "msg_01HXYZ" } }));
    const sent = await provider.send({ channel: "EMAIL", kind: "PASSWORD_RESET", recipient: "a@b.test", body: "x" });
    expect(sent).toEqual({ status: "SENT", provider: "webhook", providerReference: "msg_01HXYZ" });
  });
});
