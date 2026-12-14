import { formatGhanaDate, formatGhs } from "@/lib/format";

/**
 * Turning stored audit rows into sentences a headteacher can read.
 *
 * Every mutating route in the app writes a `SchoolAuditLog` (or, on the
 * platform side, a `PlatformAuditLog`) row with a SCREAMING_SNAKE `action`, a
 * Prisma model name as `entityType`, and a free-form `details` object. Those
 * values are correct for storage and useless on a screen, so this module is the
 * single place that renders them: the activity screen, its CSV export, and any
 * future digest all call the same functions, which keeps the wording on a
 * downloaded file identical to the wording staff just read.
 *
 * Two rules matter here:
 *
 * 1. Nothing is invented. An action that is not in the registry is still shown,
 *    but as a tidied version of its own name and with no area, rather than as a
 *    guess at what it might have meant. `isKnownAuditAction` exists so a test
 *    can fail when a route starts writing an action nobody has labelled yet.
 * 2. Nothing sensitive is echoed. `details` is written by our own handlers and
 *    holds no credentials today, but it is stored as JSON and rendered verbatim
 *    to staff screens — so keys and values that look like a secret are replaced
 *    with "Withheld" instead of being displayed. A future handler must not be
 *    able to leak a password hash into an activity log by accident.
 */

/** Areas the log can be filtered by. Values are URL-safe; labels are not. */
export const AUDIT_GROUPS = ["setup", "students", "attendance", "fees", "results", "messages", "exports", "access", "platform"] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];

export const AUDIT_GROUP_LABELS: Record<AuditGroup, string> = {
  setup: "School setup",
  students: "Students & guardians",
  attendance: "Attendance",
  fees: "Fees & payments",
  results: "Assessments & results",
  messages: "Messages & alerts",
  exports: "Downloads & exports",
  access: "Sign-in & passwords",
  platform: "Platform administration",
};

type AuditActionDefinition = { label: string; group: AuditGroup };

/**
 * Every action the application writes, with the wording shown to staff.
 *
 * `tests/unit/audit.test.ts` scans the source tree for audit action literals and
 * fails when one is missing here, so this map cannot quietly fall behind the
 * routes.
 */
const AUDIT_ACTIONS: Record<string, AuditActionDefinition> = {
  // School setup and academic structure
  SCHOOL_REGISTERED: { label: "School workspace registered", group: "setup" },
  SCHOOL_PROFILE_UPDATED: { label: "School profile updated", group: "setup" },
  ATTENDANCE_ALERT_SETTINGS_UPDATED: { label: "Absence alert settings updated", group: "setup" },
  ACADEMIC_YEAR_CREATED: { label: "Academic year created", group: "setup" },
  TERM_CREATED: { label: "Term created", group: "setup" },
  ACTIVE_TERM_CHANGED: { label: "Active term changed", group: "setup" },
  CLASS_CREATED: { label: "Class created", group: "setup" },
  CLASS_ACTIVATED: { label: "Class reactivated", group: "setup" },
  CLASS_ARCHIVED: { label: "Class archived", group: "setup" },
  SUBJECT_CREATED: { label: "Subject created", group: "setup" },
  SUBJECT_ACTIVATED: { label: "Subject reactivated", group: "setup" },
  SUBJECT_ARCHIVED: { label: "Subject archived", group: "setup" },
  TEACHER_CREATED: { label: "Teacher account created", group: "setup" },
  TEACHER_ASSIGNMENT_CREATED: { label: "Teacher assigned to a class subject", group: "setup" },
  // The staff lifecycle setup cannot do: pausing somebody who left, correcting their
  // details, moving a course between teachers, and issuing a new initial password.
  // Recorded in the setup group because that is where a headteacher looks for who
  // changed the shape of the school, and a paused account is exactly that.
  STAFF_MEMBERSHIP_PAUSED: { label: "Staff account paused", group: "setup" },
  STAFF_MEMBERSHIP_REACTIVATED: { label: "Staff account reactivated", group: "setup" },
  STAFF_PROFILE_UPDATED: { label: "Staff details updated", group: "setup" },
  STAFF_ROLES_CHANGED: { label: "Staff roles changed", group: "setup" },
  // A removal is the one staff change that leaves no membership row behind to be read later,
  // so its audit row is the only record that the person was ever here. Grouped with the
  // pauses and reactivations it sits beside on the screen.
  STAFF_MEMBERSHIP_REMOVED: { label: "Staff member removed from the school", group: "setup" },
  TEACHER_ASSIGNMENT_REMOVED: { label: "Teacher assignment removed", group: "setup" },
  TEACHER_ASSIGNMENT_REASSIGNED: { label: "Course reassigned to another teacher", group: "setup" },
  STAFF_PASSWORD_RESET: { label: "Staff password reset by leadership", group: "setup" },
  // The school calendar. In the setup group with the academic years and terms, because
  // that is the group a headteacher reads when asking what the school's year looks like:
  // a term is the shape of the year and a holiday is a hole in it. Removing an event is
  // recorded with everything it said, so a date that disappears from the calendar still
  // has a trace of having been there and of who took it away.
  CALENDAR_EVENT_CREATED: { label: "Calendar event added", group: "setup" },
  CALENDAR_EVENT_UPDATED: { label: "Calendar event changed", group: "setup" },
  CALENDAR_EVENT_DELETED: { label: "Calendar event removed", group: "setup" },

  // Pupils, guardians and consent
  STUDENT_CREATED: { label: "Pupil record created", group: "students" },
  STUDENT_PROFILE_UPDATED: { label: "Pupil record updated", group: "students" },
  STUDENT_MARKED_LEFT: { label: "Pupil marked as left the school", group: "students" },
  STUDENT_ARCHIVED: { label: "Pupil record archived", group: "students" },
  GUARDIAN_LINK_ADDED: { label: "Guardian linked to a pupil", group: "students" },
  GUARDIAN_LINK_UPDATED: { label: "Guardian link updated", group: "students" },
  GUARDIAN_LINK_REMOVED: { label: "Guardian link removed", group: "students" },
  STUDENT_CONSENT_RECORDED: { label: "Data consent recorded", group: "students" },
  STUDENT_CONSENT_CLEARED: { label: "Data consent cleared", group: "students" },
  STUDENT_PHOTO_UPLOADED: { label: "Pupil photo uploaded", group: "students" },
  STUDENT_PHOTO_REMOVED: { label: "Pupil photo removed", group: "students" },
  STUDENT_IMPORT_APPLIED: { label: "Pupil file imported", group: "students" },
  STUDENT_IMPORT_REJECTED: { label: "Pupil import file rejected", group: "students" },

  // Attendance
  ATTENDANCE_MARKS_SAVED: { label: "Attendance register saved", group: "attendance" },

  // Fees and payments
  FEE_STRUCTURE_CREATED: { label: "Fee structure created", group: "fees" },
  FEE_STRUCTURE_UPDATED: { label: "Fee structure updated", group: "fees" },
  FEE_INVOICES_GENERATED: { label: "Invoices generated for a term", group: "fees" },
  FEE_PAYMENT_RECORDED: { label: "Payment recorded", group: "fees" },
  FEE_PAYMENT_REVERSED: { label: "Payment reversed", group: "fees" },
  FEE_INVOICE_DISCOUNT_APPLIED: { label: "Discount applied to an invoice", group: "fees" },

  // Assessments and results
  ASSESSMENT_CREATED: { label: "Assessment created", group: "results" },
  ASSESSMENT_SCORES_SAVED: { label: "Assessment marks saved", group: "results" },
  ASSESSMENT_WEIGHT_UPDATED: { label: "Assessment weight changed", group: "results" },
  // A spreadsheet of marks, which is the same act as typing them and is recorded next
  // to it: a headteacher asking how 40 marks appeared should not have to know whether
  // they arrived one at a time or in a file.
  MARKS_IMPORT_APPLIED: { label: "Marks file imported", group: "results" },
  MARKS_IMPORT_REJECTED: { label: "Marks import file rejected", group: "results" },
  GRADE_SCALE_UPDATED: { label: "Grading scale updated", group: "results" },
  TERM_RESULTS_FINALIZED: { label: "Term results finalized", group: "results" },
  TERM_RESULTS_REOPENED: { label: "Term results reopened for editing", group: "results" },
  TERM_RESULT_COMMENTS_SAVED: { label: "Result comments saved", group: "results" },
  TERM_RESULTS_SIGNED_OFF: { label: "Term results signed off", group: "results" },
  TERM_RESULTS_PUBLISHED: { label: "Term results published", group: "results" },
  TERM_RESULTS_UNPUBLISHED: { label: "Term results unpublished", group: "results" },

  // Downloads. Grouped together because "who took data out of the school" is a
  // question of its own, separate from who changed a record.
  ATTENDANCE_REPORT_EXPORTED: { label: "Attendance report downloaded", group: "exports" },
  FINANCE_EXPORTED: { label: "Finance report downloaded", group: "exports" },
  ASSESSMENT_MARKS_EXPORTED: { label: "Assessment marks downloaded", group: "exports" },
  REPORT_CARD_EXPORTED: { label: "Report card downloaded", group: "exports" },
  ACTIVITY_LOG_EXPORTED: { label: "Activity log downloaded", group: "exports" },
  CALENDAR_EXPORTED: { label: "School calendar downloaded", group: "exports" },

  // Sign-in and password recovery. Written for an account, into every workspace
  // that person belongs to, so a headteacher can see a reset on a staff account.
  PASSWORD_RESET_REQUESTED: { label: "Password reset requested", group: "access" },
  PASSWORD_RESET_COMPLETED: { label: "Password reset completed", group: "access" },

  // Messages a school sends. Nothing here proves delivery — on a deployment with
  // no provider these are records of what the school asked to be said, which is
  // why the entry counts the messages recorded rather than claiming they arrived.
  ANNOUNCEMENT_PUBLISHED: { label: "Announcement published", group: "messages" },
  ANNOUNCEMENT_ARCHIVED: { label: "Announcement withdrawn", group: "messages" },
  ABSENCE_ALERTS_RECORDED: { label: "Absence alerts recorded", group: "messages" },

  // Platform administration (written to `PlatformAuditLog`)
  SCHOOL_ACTIVATED: { label: "School access restored", group: "platform" },
  SCHOOL_SUSPENDED: { label: "School access paused", group: "platform" },
  PLATFORM_ACTIVITY_LOG_EXPORTED: { label: "System activity downloaded", group: "platform" },
  // Handing a recorded message to a person is a privileged act: the link inside a
  // password reset message is a credential, so every reveal is attributable.
  PLATFORM_NOTIFICATION_LINK_REVEALED: { label: "Recorded message revealed", group: "platform" },
  // An operator changing what somebody at a school may do. Written to the platform's log as
  // well as the school's, because it is the one staff change the school is refused for itself:
  // demoting its last leadership account. A school that finds that done has to be able to read
  // that the platform did it, and the platform has to be able to read who did.
  PLATFORM_STAFF_ROLES_CHANGED: { label: "School staff roles changed by the platform", group: "platform" },

  // The platform's own ledger. Every one of these changes what a school is entitled to or
  // what the platform says about money, so none of them may happen without a row here —
  // including the subscription a school is given when it registers itself, which has no
  // signed-in actor to name and is recorded as the system's.
  SUBSCRIPTION_PLAN_CREATED: { label: "Subscription plan created", group: "platform" },
  SUBSCRIPTION_PLAN_UPDATED: { label: "Subscription plan changed", group: "platform" },
  SUBSCRIPTION_PLAN_DEACTIVATED: { label: "Subscription plan deactivated", group: "platform" },
  SUBSCRIPTION_PLAN_REACTIVATED: { label: "Subscription plan reactivated", group: "platform" },
  SCHOOL_SUBSCRIPTION_STARTED: { label: "School put on a plan", group: "platform" },
  SCHOOL_SUBSCRIPTION_CHANGED: { label: "School subscription changed", group: "platform" },
  SUBSCRIPTION_PAYMENT_RECORDED: { label: "Subscription payment recorded", group: "platform" },
  PLATFORM_SETTINGS_UPDATED: { label: "Platform settings saved", group: "platform" },
  // A download of the ledger is a platform action rather than an `exports` one, beside the
  // system-activity download it mirrors: what an operator took out of the platform's own
  // books is read in the platform's log, not in a school's.
  SUBSCRIPTION_LEDGER_EXPORTED: { label: "Subscription ledger downloaded", group: "platform" },
};

/** Model names as they appear in `entityType`, rendered for people. */
const ENTITY_TYPE_LABELS: Record<string, string> = {
  School: "School workspace",
  AcademicYear: "Academic year",
  Term: "Term",
  SchoolClass: "Class",
  Subject: "Subject",
  TeacherProfile: "Teacher",
  SchoolMembership: "Staff membership",
  SchoolMembershipRole: "Staff role",
  ClassSubjectAssignment: "Teaching assignment",
  Student: "Pupil",
  User: "Account",
  NotificationOutbox: "Recorded message",
  Announcement: "Announcement",
  AbsenceAlert: "Absence alert",
  AttendanceSession: "Attendance register",
  FeeStructure: "Fee structure",
  StudentInvoice: "Invoice",
  FeePayment: "Payment receipt",
  Assessment: "Assessment",
  TermResultFinalization: "Term results",
  TermResultFinalizationEntry: "Result comment",
  ActivityLog: "Activity log",
  ImportJob: "Imported file",
  SubscriptionPlan: "Subscription plan",
  SchoolSubscription: "School subscription",
  SubscriptionPayment: "Subscription payment",
  PlatformSetting: "Platform setting",
  SubscriptionLedger: "Subscription ledger",
};

/** Detail keys whose generic rendering would be unclear. */
const DETAIL_KEY_LABELS: Record<string, string> = {
  source: "Source screen",
  mimeType: "File type",
  sizeBytes: "File size (bytes)",
  weightBasisPoints: "Weight (basis points)",
  previousWeightBasisPoints: "Previous weight (basis points)",
  consentRecorded: "Consent recorded",
  linkedExistingAccount: "Linked to an existing account",
  mergedDuplicate: "Merged a duplicate guardian",
  removedPrimary: "Removed the primary guardian",
  remainingGuardians: "Guardians still linked",
  noteProvided: "Note provided",
  reasonLength: "Reason length (characters)",
  recordType: "Export contents",
  truncated: "Cut off at the export ceiling",
  fileName: "File",
  rowCount: "Rows in the file",
  createdCount: "Pupils added",
  savedCount: "Marks saved",
  assessmentTitle: "Assessment",
  skippedCount: "Rows skipped",
  failedCount: "Rows refused",
  reason: "Reason",
  staffName: "Staff member",
  previousStatus: "Previous status",
  courseLabel: "Class and subject",
  previousTeacher: "Previously taught by",
  courseCount: "Courses taught",
  remainingLeaders: "Leadership accounts still active",
  eventTitle: "Event",
  eventDates: "Dates",
  previousDates: "Previous dates",
  eventCategory: "Kind of day",
  classLabel: "Class",
  changes: "What changed",
  keys: "Settings changed",
  periodEndsAt: "Period ends",
  graceEndsAt: "Grace until",
  schoolsOnPlan: "Schools on this plan",
  planName: "Plan",
  trialDays: "Trial days",
  covers: "Covers",
  pupilLimit: "Pupils allowed",
  staffSeatLimit: "Staff seats allowed",
  monthlyAmount: "Monthly amount",
  plans: "Plans in the file",
  schools: "Schools in the file",
  subscribed: "Schools on a plan",
  payments: "Receipts in the file",
  recordedAmount: "Recorded in all",
  previousRoles: "Roles before",
  roles: "Roles now",
  added: "Added",
  removed: "No longer holds",
  keptParentAccess: "Parent or guardian access kept",
  changedByPlatform: "Changed by the platform operator",
  leavesNoLeadership: "Left the school with no leadership that can sign in",
};

/**
 * Pairs a reader must not lose to `MAX_AUDIT_DETAIL_PAIRS`.
 *
 * `details` is stored as JSONB, and Postgres does not keep the order the keys were written
 * in: it re-orders them by length and then alphabetically. So which pair falls off the end
 * of a long row is not something the writer chooses, and a marker written last would reach
 * the screen on some rows and not on others. Both of these change what a reader is entitled
 * to conclude — a school reading its own log has to be able to see that a change came from
 * the platform operator rather than from a colleague, and an operator reading the platform's
 * log has to see that the change left a school with nobody who can sign in to lead it — so
 * they are sorted to the front before the cap is applied.
 */
const PINNED_DETAIL_KEYS = new Set(["changedByPlatform", "leavesNoLeadership"]);

const ACRONYMS = new Set(["ID", "SMS", "GHS", "CSV"]);

/** Keys whose values must never be displayed, whatever the handler wrote. */
const SENSITIVE_KEY = /password|passphrase|passcode|secret|token|otp|credential|api[_-]?key|authorization|session|cookie|private[_-]?key/i;
/**
 * A password digest or a long random token, in case one is ever written into
 * `details` by mistake. Deliberately narrow: a broad "looks random" rule would
 * also swallow receipt numbers and other identifiers staff need to see.
 */
const SENSITIVE_VALUE = /^\$2[aby]\$\d{2}\$|^\$argon2|^[0-9a-f]{32,}$/i;

export const MAX_AUDIT_DETAIL_PAIRS = 6;
const MAX_DETAIL_VALUE_LENGTH = 120;

export interface AuditDetail {
  label: string;
  value: string;
}

export interface AuditDetailSummary {
  details: AuditDetail[];
  /** Pairs that exist but were not rendered, so the UI can say "and 3 more". */
  omitted: number;
}

export function isKnownAuditAction(action: string) {
  return Object.hasOwn(AUDIT_ACTIONS, action);
}

export function auditActionLabel(action: string) {
  const known = AUDIT_ACTIONS[action];
  if (known) return known.label;
  return humanizeScreamingSnake(action);
}

/** `null` when the action is not in the registry, so callers can flag it. */
export function auditActionGroup(action: string): AuditGroup | null {
  return AUDIT_ACTIONS[action]?.group ?? null;
}

/** Every action in one area, for turning an area filter into a `where` clause. */
export function auditActionsInGroup(group: AuditGroup) {
  return Object.entries(AUDIT_ACTIONS)
    .filter(([, definition]) => definition.group === group)
    .map(([action]) => action);
}

export const AUDIT_ACTION_OPTIONS = Object.entries(AUDIT_ACTIONS)
  .map(([action, definition]) => ({ action, label: definition.label, group: definition.group }))
  .sort((a, b) => AUDIT_GROUPS.indexOf(a.group) - AUDIT_GROUPS.indexOf(b.group) || a.label.localeCompare(b.label));

export function auditEntityTypeLabel(entityType: string) {
  return ENTITY_TYPE_LABELS[entityType] ?? humanizeScreamingSnake(entityType);
}

export function humanizeScreamingSnake(value: string) {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[_\s-]+/)
    .filter(Boolean);
  if (words.length === 0) return value;
  return words
    .map((word, index) => {
      const upper = word.toUpperCase();
      if (ACRONYMS.has(upper) && (index > 0 || words.length === 1)) return upper;
      if (upper === "ID") return "ID";
      return index === 0 ? `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}` : word.toLowerCase();
    })
    .join(" ");
}

/**
 * Renders the free-form `details` JSON as a short list of labelled values.
 *
 * Values are formatted by what the key says they are: money keys become GH₵
 * amounts, date keys become Ghana dates, booleans become yes/no. Anything that
 * looks like a credential is withheld rather than shown.
 */
export function summarizeAuditDetails(details: unknown, maxPairs = MAX_AUDIT_DETAIL_PAIRS): AuditDetailSummary {
  if (!details || typeof details !== "object" || Array.isArray(details)) return { details: [], omitted: 0 };

  // Stable, so everything else keeps the order it arrived in and only the pinned pairs move.
  const entries = Object.entries(details as Record<string, unknown>).sort(
    ([left], [right]) => Number(PINNED_DETAIL_KEYS.has(right)) - Number(PINNED_DETAIL_KEYS.has(left)),
  );
  const rendered: AuditDetail[] = [];
  let omitted = 0;

  for (const [key, value] of entries) {
    if (value === undefined) continue;
    if (rendered.length >= maxPairs) {
      omitted += 1;
      continue;
    }
    rendered.push({ label: DETAIL_KEY_LABELS[key] ?? humanizeScreamingSnake(key), value: renderDetailValue(key, value) });
  }

  return { details: rendered, omitted };
}

function renderDetailValue(key: string, value: unknown) {
  if (SENSITIVE_KEY.test(key)) return "Withheld";
  if (value === null) return "Not recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";

  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "Not recorded";
    if (/amount/i.test(key)) return formatGhs(value);
    return value.toLocaleString("en-GH");
  }

  if (typeof value === "string") {
    if (SENSITIVE_VALUE.test(value)) return "Withheld";
    if (/amount/i.test(key) && value.trim() !== "" && Number.isFinite(Number(value))) return formatGhs(Number(value));
    if (/(At|Date)$/.test(key)) {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return formatGhanaDate(parsed);
    }
    const trimmed = value.trim();
    if (trimmed === "") return "Not recorded";
    return trimmed.length > MAX_DETAIL_VALUE_LENGTH ? `${trimmed.slice(0, MAX_DETAIL_VALUE_LENGTH - 1).trimEnd()}…` : trimmed;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    return truncate(value.map((item) => (typeof item === "object" && item !== null ? JSON.stringify(item) : String(item))).join(", "));
  }

  return truncate(JSON.stringify(value));
}

function truncate(value: string) {
  return value.length > MAX_DETAIL_VALUE_LENGTH ? `${value.slice(0, MAX_DETAIL_VALUE_LENGTH - 1).trimEnd()}…` : value;
}
