export const SCHOOL_ROLES = ["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER", "PARENT"] as const;
export type SchoolRole = (typeof SCHOOL_ROLES)[number];

export const PLATFORM_ROLES = ["SUPER_ADMIN"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const ROLE_LABELS: Record<SchoolRole, string> = {
  SCHOOL_ADMIN: "School administrator",
  HEADTEACHER: "Headteacher",
  BURSAR: "Bursar / accountant",
  TEACHER: "Teacher",
  PARENT: "Parent / guardian",
};
