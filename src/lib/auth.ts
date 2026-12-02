import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { compare } from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { clearFailedAttempts, isRateLimited, recordFailedAttempt } from "@/lib/auth/rate-limit";
import { withAuthLookup } from "@/lib/tenancy/context";

const credentialsSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72),
  schoolCode: z.string().trim().toLowerCase().max(80).optional().or(z.literal("")),
});

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  secret: process.env.AUTH_SECRET,
  session: { strategy: "jwt", maxAge: 60 * 60 * 12 },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      name: "SchoolDesk credentials",
      credentials: {
        email: { label: "Email address", type: "email" },
        password: { label: "Password", type: "password" },
        schoolCode: { label: "School code (if requested)", type: "text" },
      },
      async authorize(rawCredentials) {
        const parsed = credentialsSchema.safeParse(rawCredentials);
        if (!parsed.success) return null;
        const { email, password, schoolCode } = parsed.data;
        const throttleKey = `login:${email}`;

        try {
          if (await isRateLimited(throttleKey)) return null;
          const user = await prisma.user.findUnique({
            where: { email },
            include: { platformRoles: true },
          });
          if (!user || user.status !== "ACTIVE" || !user.passwordHash || !(await compare(password, user.passwordHash))) {
            await recordFailedAttempt(throttleKey);
            return null;
          }
          const passwordChangeRows = await prisma.$queryRaw<Array<{ mustChangePassword: boolean }>>`
            SELECT "mustChangePassword" FROM "User" WHERE "id" = ${user.id}::uuid LIMIT 1
          `;
          const mustChangePassword = passwordChangeRows[0]?.mustChangePassword;
          if (typeof mustChangePassword !== "boolean") return null;

          const isPlatformAdmin = (user.platformRoles as Array<{ role: string }>).some((grant: { role: string }) => grant.role === "SUPER_ADMIN");
          if (isPlatformAdmin) {
            await clearFailedAttempts(throttleKey);
            return {
              id: user.id,
              name: user.fullName,
              email: user.email,
              schoolId: null,
              membershipId: null,
              roles: [],
              isPlatformAdmin: true,
              mustChangePassword,
            };
          }

          type LoginMembership = {
            id: string;
            schoolId: string;
            school: { id: string; slug: string; name: string; status: string };
            roles: Array<{ role: string }>;
          };
          const memberships = await withAuthLookup<LoginMembership[]>(user.id, (tx) =>
            tx.schoolMembership.findMany({
              where: { userId: user.id, status: "ACTIVE" },
              include: { school: true, roles: true },
              orderBy: { joinedAt: "asc" },
            }) as Promise<LoginMembership[]>,
          );
          const matchingMemberships = schoolCode
            ? memberships.filter((membership) => membership.school.slug === schoolCode)
            : memberships;
          if (matchingMemberships.length !== 1) {
            await recordFailedAttempt(throttleKey);
            return null;
          }

          const membership = matchingMemberships[0];
          await clearFailedAttempts(throttleKey);
          return {
            id: user.id,
            name: user.fullName,
            email: user.email,
            schoolId: membership.schoolId,
            schoolName: membership.school.name,
            membershipId: membership.id,
            roles: membership.roles.map((grant: { role: string }) => grant.role),
            isPlatformAdmin: false,
            mustChangePassword,
          };
        } catch (error) {
          console.error("Credential sign-in failed.", error instanceof Error ? error.message : "Unknown error");
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const appUser = user as typeof user & {
          schoolId?: string | null;
          schoolName?: string;
          membershipId?: string | null;
          roles?: string[];
          isPlatformAdmin?: boolean;
          mustChangePassword?: boolean;
        };
        token.userId = appUser.id;
        token.schoolId = appUser.schoolId ?? null;
        token.schoolName = appUser.schoolName ?? null;
        token.membershipId = appUser.membershipId ?? null;
        token.roles = appUser.roles ?? [];
        token.isPlatformAdmin = appUser.isPlatformAdmin ?? false;
        token.mustChangePassword = appUser.mustChangePassword ?? false;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = String(token.userId ?? token.sub ?? "");
        session.user.schoolId = typeof token.schoolId === "string" ? token.schoolId : null;
        session.user.schoolName = typeof token.schoolName === "string" ? token.schoolName : "";
        session.user.membershipId = typeof token.membershipId === "string" ? token.membershipId : null;
        session.user.roles = Array.isArray(token.roles) ? token.roles.map(String) : [];
        session.user.isPlatformAdmin = token.isPlatformAdmin === true;
        session.user.mustChangePassword = token.mustChangePassword === true;
      }
      return session;
    },
  },
});
