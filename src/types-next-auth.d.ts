import "next-auth";
import "next-auth/jwt";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      schoolId: string | null;
      schoolName: string;
      membershipId: string | null;
      roles: string[];
      isPlatformAdmin: boolean;
      mustChangePassword: boolean;
    } & DefaultSession["user"];
  }

  interface User {
    schoolId?: string | null;
    schoolName?: string;
    membershipId?: string | null;
    roles?: string[];
    isPlatformAdmin?: boolean;
    mustChangePassword?: boolean;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    userId?: string;
    schoolId?: string | null;
    schoolName?: string | null;
    membershipId?: string | null;
    roles?: string[];
    isPlatformAdmin?: boolean;
    mustChangePassword?: boolean;
  }
}

import type { DefaultSession } from "next-auth";
