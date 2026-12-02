/**
 * Shared Prisma include for the student directory.
 *
 * The dashboard page and the search endpoint must return the same fields, so the
 * selection lives here once instead of drifting in two places.
 */
export const studentDirectoryInclude = {
  enrollments: {
    where: { isCurrent: true, status: "ACTIVE" as const },
    take: 1,
    orderBy: { startsOn: "desc" as const },
    include: { schoolClass: { select: { name: true, stream: true } }, academicYear: { select: { name: true } } },
  },
  photos: {
    take: 1,
    orderBy: { updatedAt: "desc" as const },
    select: { id: true, updatedAt: true },
  },
  guardians: {
    orderBy: [{ isPrimary: "desc" as const }, { id: "asc" as const }],
    include: {
      parentProfile: {
        include: {
          membership: {
            include: { user: { select: { fullName: true, email: true, phoneE164: true, status: true } } },
          },
        },
      },
    },
  },
  consentBy: { select: { user: { select: { fullName: true } } } },
};

export const consentMethodLabels: Record<string, string> = {
  SIGNED_FORM: "Signed consent form",
  VERBAL: "Verbal statement (staff witnessed)",
  WHATSAPP_OR_SMS_REPLY: "WhatsApp or SMS reply",
  EMAIL: "Email",
  OTHER: "Other documented method",
};
