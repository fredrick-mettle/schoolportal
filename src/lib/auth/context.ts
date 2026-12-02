import { redirect } from "next/navigation";
import type { SchoolRole } from "@/lib/roles";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/prisma";
import { withPlatformContext, withTenantContext } from "@/lib/tenancy/context";

export type SchoolAuthContext = {
  kind: "school";
  userId: string;
  schoolId: string;
  schoolName: string;
  slug: string;
  membershipId: string;
  roles: SchoolRole[];
  isDemo: boolean;
};

export type PlatformAuthContext = {
  kind: "platform";
  userId: string;
  email: string | null;
};

export type AuthContext = SchoolAuthContext | PlatformAuthContext;

export async function getAuthContext(): Promise<AuthContext | null> {
  const session = await auth();
  const user = session?.user;
  if (!user?.id || user.mustChangePassword) return null;

  if (user.isPlatformAdmin) {
    const activeGrant = await prisma.platformRoleAssignment.findFirst({
      where: { userId: user.id, role: "SUPER_ADMIN" },
      select: { id: true },
    });
    if (activeGrant) return { kind: "platform", userId: user.id, email: user.email ?? null };
  }

  if (!user.schoolId || !user.membershipId) return null;

  try {
    return await withTenantContext<SchoolAuthContext | null>(user.schoolId, async (tx) => {
      const membership = await tx.schoolMembership.findFirst({
        where: {
          id: user.membershipId as string,
          schoolId: user.schoolId as string,
          userId: user.id,
          status: "ACTIVE",
        },
        include: { school: true, roles: true, user: { select: { status: true } } },
      });
      if (!membership || membership.user.status !== "ACTIVE") return null;
      return {
        kind: "school" as const,
        userId: user.id,
        schoolId: membership.schoolId,
        schoolName: membership.school.name,
        slug: membership.school.slug,
        membershipId: membership.id,
        roles: membership.roles.map((grant: { role: SchoolRole }) => grant.role),
        isDemo: membership.school.isDemo,
      };
    });
  } catch (error) {
    console.error("Could not resolve school access context.", error instanceof Error ? error.message : "Unknown error");
    return null;
  }
}

export async function requireSchoolContext(allowedRoles?: SchoolRole[]): Promise<SchoolAuthContext> {
  const session = await auth();
  if (session?.user?.mustChangePassword) redirect("/account/password");
  const context = await getAuthContext();
  if (!context) redirect("/login");
  if (context.kind === "platform") redirect("/platform");
  if (allowedRoles && !context.roles.some((role) => allowedRoles.includes(role))) redirect("/unauthorized");
  return context;
}

export async function requirePlatformContext(): Promise<PlatformAuthContext> {
  const session = await auth();
  if (session?.user?.mustChangePassword) redirect("/account/password");
  if (!session?.user?.id || !session.user.isPlatformAdmin) redirect("/login");
  try {
    return await withPlatformContext(session.user.id, async () => ({
      kind: "platform" as const,
      userId: session.user.id,
      email: session.user.email ?? null,
    }));
  } catch {
    redirect("/unauthorized");
  }
}

export async function requireActiveSchoolContext(allowedRoles?: SchoolRole[]): Promise<SchoolAuthContext> {
  const session = await auth();
  if (session?.user?.mustChangePassword) redirect("/account/password");
  const context = await getAuthContext();
  if (!context) redirect("/login");
  if (context.kind === "platform") redirect("/platform");
  if (allowedRoles && !context.roles.some((role) => allowedRoles.includes(role))) redirect("/unauthorized");

  const status = await withTenantContext(context.schoolId, async (tx) => {
    const school = await tx.school.findUnique({ where: { id: context.schoolId }, select: { status: true } });
    return school?.status;
  });
  if (status !== "ACTIVE") redirect("/access-paused");
  return context;
}
