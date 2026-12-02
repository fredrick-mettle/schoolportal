import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { isRateLimited, recordFailedAttempt } from "@/lib/auth/rate-limit";
import { MAX_STUDENT_PHOTO_BYTES, validateStudentPhoto } from "@/lib/student-photos";
import { withTenantContext } from "@/lib/tenancy/context";

export const runtime = "nodejs";

const studentIdSchema = z.string().uuid();
const MAX_UPLOAD_BYTES = MAX_STUDENT_PHOTO_BYTES + 64 * 1024;

type PhotoRow = {
  id: string;
  mimeType: string;
  sizeBytes: number;
  data: Uint8Array;
  updatedAt: string;
};

async function resolveUploadContext(request: Request, studentId: string, requireWrite: boolean) {
  if (!isSameOriginRequest(request)) return { error: NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 }) };
  const context = await getAuthContext();
  if (!context || context.kind !== "school") return { error: NextResponse.json({ error: "Sign in to a school workspace first." }, { status: 401 }) };
  const canView = context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER" || role === "TEACHER");
  if (!canView) return { error: NextResponse.json({ error: "Student photos are available to school leadership and teachers only." }, { status: 403 }) };
  if (requireWrite && !context.roles.some((role) => role === "SCHOOL_ADMIN" || role === "HEADTEACHER")) {
    return { error: NextResponse.json({ error: "Only a school administrator or headteacher can change student photos." }, { status: 403 }) };
  }
  const parsedId = studentIdSchema.safeParse(studentId);
  if (!parsedId.success) return { error: NextResponse.json({ error: "Choose a valid student record." }, { status: 400 }) };
  return { context, studentId: parsedId.data };
}

function photoResponse(row: PhotoRow) {
  const etag = `"${row.id}-${new Date(row.updatedAt).getTime()}"`;
  return new NextResponse(Buffer.from(row.data), {
    headers: {
      "content-type": row.mimeType,
      "content-length": String(row.sizeBytes),
      "cache-control": "private, max-age=300, immutable",
      etag,
      "x-content-type-options": "nosniff",
    },
  });
}

export async function GET(request: Request, context: { params: Promise<{ studentId: string }> }) {
  const resolved = await resolveUploadContext(request, (await context.params).studentId, false);
  if ("error" in resolved) return resolved.error;

  const photo = await withTenantContext(resolved.context.schoolId, async (tx) => {
    const school = await tx.school.findUnique({ where: { id: resolved.context.schoolId }, select: { status: true } });
    if (!school || school.status !== "ACTIVE") return null;
    const rows = await tx.$queryRaw<Array<Omit<PhotoRow, "updatedAt"> & { updatedAt: string }>>`
      SELECT photo."id", photo."mimeType", photo."sizeBytes", photo."data", photo."updatedAt"::text AS "updatedAt"
      FROM "StudentPhoto" AS photo
      WHERE photo."schoolId" = ${resolved.context.schoolId}::uuid
        AND photo."studentId" = ${resolved.studentId}::uuid
      LIMIT 1
    `;
    return rows[0] ?? null;
  });
  if (!photo) return new NextResponse(null, { status: 404, headers: { "cache-control": "private, no-store" } });
  return photoResponse(photo);
}

export async function PUT(request: Request, params: { params: Promise<{ studentId: string }> }) {
  const resolved = await resolveUploadContext(request, (await params.params).studentId, true);
  if ("error" in resolved) return resolved.error;
  const { context, studentId } = resolved;
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "Student photos must be 2 MB or smaller." }, { status: 413 });
  }
  const rateLimitKey = `student-photo:${context.userId}`;
  if (await isRateLimited(rateLimitKey)) {
    return NextResponse.json({ error: "Too many rejected photo uploads. Try again in 15 minutes." }, { status: 429 });
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    const entry = form.get("photo");
    if (entry instanceof File) file = entry;
  } catch {
    file = null;
  }
  if (!file || file.size === 0) {
    await recordFailedAttempt(rateLimitKey);
    return NextResponse.json({ error: "Choose a JPEG, PNG, or WebP photo to upload." }, { status: 400 });
  }

  let photo;
  try {
    photo = validateStudentPhoto({ bytes: new Uint8Array(await file.arrayBuffer()), declaredType: file.type || null });
  } catch (error) {
    await recordFailedAttempt(rateLimitKey);
    return NextResponse.json({ error: error instanceof Error ? error.message : "That photo could not be accepted." }, { status: 400 });
  }

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new Error("SCHOOL_ACCESS_PAUSED");
      const student = await tx.student.findFirst({ where: { id: studentId, schoolId: context.schoolId }, select: { id: true } });
      if (!student) throw new Error("STUDENT_NOT_FOUND");

      await tx.$executeRaw`
        INSERT INTO "StudentPhoto" (
          "id", "schoolId", "studentId", "mimeType", "sizeBytes", "data", "uploadedByMembershipId", "createdAt", "updatedAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${context.schoolId}::uuid, ${student.id}::uuid, ${photo.mimeType},
          ${photo.sizeBytes}, ${Buffer.from(photo.data)}::bytea, ${context.membershipId}::uuid, NOW(), NOW()
        )
        ON CONFLICT ("schoolId", "studentId") DO UPDATE SET
          "mimeType" = EXCLUDED."mimeType",
          "sizeBytes" = EXCLUDED."sizeBytes",
          "data" = EXCLUDED."data",
          "uploadedByMembershipId" = EXCLUDED."uploadedByMembershipId",
          "updatedAt" = NOW()
      `;
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "STUDENT_PHOTO_UPLOADED",
          entityType: "Student",
          entityId: student.id,
          details: { source: "student_photos", mimeType: photo.mimeType, sizeBytes: photo.sizeBytes },
        },
      });
      return { message: "Student photo saved.", sizeBytes: photo.sizeBytes, mimeType: photo.mimeType };
    });
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "SCHOOL_ACCESS_PAUSED") return NextResponse.json({ error: "This school workspace is suspended." }, { status: 403 });
    if (message === "STUDENT_NOT_FOUND") return NextResponse.json({ error: "Student record not found in this school." }, { status: 404 });
    console.error("Student photo upload failed.", message || "Unknown error");
    return NextResponse.json({ error: "The student photo could not be saved. Try again or contact support." }, { status: 500 });
  }
}

export async function DELETE(request: Request, params: { params: Promise<{ studentId: string }> }) {
  const resolved = await resolveUploadContext(request, (await params.params).studentId, true);
  if ("error" in resolved) return resolved.error;
  const { context, studentId } = resolved;

  try {
    const result = await withTenantContext(context.schoolId, async (tx) => {
      const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
      if (!school || school.status !== "ACTIVE") throw new Error("SCHOOL_ACCESS_PAUSED");
      const removed = await tx.$executeRaw`
        DELETE FROM "StudentPhoto"
        WHERE "schoolId" = ${context.schoolId}::uuid AND "studentId" = ${studentId}::uuid
      `;
      if (!removed) throw new Error("PHOTO_NOT_FOUND");
      await tx.schoolAuditLog.create({
        data: {
          schoolId: context.schoolId,
          actorUserId: context.userId,
          action: "STUDENT_PHOTO_REMOVED",
          entityType: "Student",
          entityId: studentId,
          details: { source: "student_photos" },
        },
      });
      return { message: "Student photo removed." };
    });
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "SCHOOL_ACCESS_PAUSED") return NextResponse.json({ error: "This school workspace is suspended." }, { status: 403 });
    if (message === "PHOTO_NOT_FOUND") return NextResponse.json({ error: "This student has no photo on file." }, { status: 404 });
    console.error("Student photo removal failed.", message || "Unknown error");
    return NextResponse.json({ error: "The student photo could not be removed. Try again or contact support." }, { status: 500 });
  }
}
