import { randomBytes } from "node:crypto";
import { hash } from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeGhanaPhone } from "@/lib/phone";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { recordFailedAttempt, isRateLimited } from "@/lib/auth/rate-limit";
import { withSchoolRegistration } from "@/lib/tenancy/context";
import { registrationGate } from "@/server/services/platform-settings";
import { subscribeNewSchool } from "@/server/services/subscriptions";

export const runtime = "nodejs";

const registrationSchema = z.object({
  schoolName: z.string().trim().min(2).max(120),
  adminName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().min(9).max(24),
  password: z.string().min(12).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password must be no more than 72 UTF-8 bytes."),
  privacyAccepted: z.literal(true),
});

function slugFromName(name: string) {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "school";
  return `${base}-${randomBytes(2).toString("hex")}`;
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });

  /**
   * The platform's own switch, consulted before anything this request costs.
   *
   * Before the rate limiter and before the password hash: a closed registration is an
   * answer, not a failure, and charging an attempt against somebody's allowance — or
   * running bcrypt for a request that was never going to be written — would make the
   * platform's decision look like a refusal of theirs. The notice and the support contact
   * go with the refusal so the answer says what to do next.
   */
  const gate = await registrationGate();
  if (!gate.open) {
    return NextResponse.json(
      { error: gate.message ?? "Registration is closed on this platform.", notice: gate.settings.notice, supportLine: gate.settings.supportLine },
      { status: 403 },
    );
  }

  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const rateKey = `school-register:${forwarded}`;

  try {
    if (await isRateLimited(rateKey)) {
      return NextResponse.json({ error: "Too many registration attempts. Please try again later." }, { status: 429 });
    }
    await recordFailedAttempt(rateKey);

    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > 16_384) return NextResponse.json({ error: "Registration request is too large." }, { status: 413 });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Send a valid registration form." }, { status: 400 });
    }
    const parsed = registrationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Check the required fields and privacy consent, then try again." }, { status: 400 });
    }

    let phoneE164: string;
    try {
      phoneE164 = normalizeGhanaPhone(parsed.data.phone);
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid Ghana phone number." }, { status: 400 });
    }

    const passwordHash = await hash(parsed.data.password, 12);
    const result = await withSchoolRegistration(async (tx) => {
      const school = await tx.school.create({
        data: {
          name: parsed.data.schoolName,
          slug: slugFromName(parsed.data.schoolName),
          status: "ACTIVE",
          timezone: "Africa/Accra",
        },
      });
      await tx.$queryRaw`SELECT set_config('app.current_school_id', ${school.id}, true)`;

      const user = await tx.user.create({
        data: {
          fullName: parsed.data.adminName,
          email: parsed.data.email,
          phoneE164,
          passwordHash,
          privacyConsentAt: new Date(),
        },
      });
      const membership = await tx.schoolMembership.create({
        data: { schoolId: school.id, userId: user.id, status: "ACTIVE" },
      });
      await tx.schoolMembershipRole.create({
        data: { schoolId: school.id, membershipId: membership.id, role: "SCHOOL_ADMIN" },
      });
      await tx.schoolSettings.create({
        data: { schoolId: school.id, attendanceLockDays: 3 },
      });
      await tx.schoolAuditLog.create({
        data: {
          schoolId: school.id,
          actorUserId: user.id,
          action: "SCHOOL_REGISTERED",
          entityType: "School",
          entityId: school.id,
          details: { source: "public_registration", consentRecorded: true },
        },
      });

      // The trial is written by the same transaction as the school, so there is no moment
      // in which a workspace exists with no entitlement — the gap a new school would feel
      // as "the platform has not turned anything on for us yet".
      const subscription = await subscribeNewSchool(tx, { schoolId: school.id, schoolName: school.name });

      return { schoolName: school.name, schoolCode: school.slug, subscription };
    });

    return NextResponse.json({
      message: "Your school workspace is ready. Sign in with your email and school code.",
      schoolName: result.schoolName,
      schoolCode: result.schoolCode,
      // A school whose workspace opened with no plan on record is told so rather than being
      // handed a message that promises a trial it does not have.
      ...(result.subscription
        ? { planName: result.subscription.planName, trialDays: result.subscription.trialDays }
        : { planName: null, trialDays: 0 }),
    }, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "An account with these details already exists. Try signing in or use another email/phone." }, { status: 409 });
    }
    console.error("School registration failed.", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "We could not complete registration. Check your database setup or try again." }, { status: 500 });
  }
}
