import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTION_OPTIONS,
  AUDIT_GROUP_LABELS,
  AUDIT_GROUPS,
  MAX_AUDIT_DETAIL_PAIRS,
  auditActionGroup,
  auditActionLabel,
  auditActionsInGroup,
  auditEntityTypeLabel,
  humanizeScreamingSnake,
  isKnownAuditAction,
  summarizeAuditDetails,
} from "@/lib/audit";

/**
 * The activity log renders stored audit rows for people, so this module's
 * registry has to stay in step with what the routes actually write — and it has
 * to fail loudly rather than quietly fall back to "Student marked left" style
 * guesswork the day somebody adds a new action.
 *
 * The first test below is the important one: it reads the source tree and the
 * Prisma schema instead of repeating a hand-copied list, so it cannot drift the
 * way a duplicated inventory would.
 */

function walk(directory: string, collected: string[] = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, collected);
    else if (/\.(ts|tsx)$/.test(entry.name)) collected.push(full);
  }
  return collected;
}

/** Every member of every `enum` in the Prisma schema, e.g. `ACTIVE`, `PRESENT`. */
function schemaEnumMembers() {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const members = new Set<string>();
  for (const block of schema.matchAll(/enum\s+\w+\s*\{([^}]*)\}/gs)) {
    for (const line of block[1].split("\n")) {
      const name = line.trim().split(/\s+/)[0];
      if (/^[A-Z][A-Z0-9_]*$/.test(name)) members.add(name);
    }
  }
  return members;
}

/**
 * SCREAMING_SNAKE literals that sit in an audit-writing statement.
 *
 * Collected line-wise (with one line of lookahead, because several handlers
 * choose the action with a ternary) rather than by parsing TypeScript. Enum
 * values are excluded: a status such as `ACTIVE` frequently shares a line with
 * the action it selects, and the schema is the authority on what is a status.
 */
function writtenAuditActions() {
  const enumMembers = schemaEnumMembers();
  const found = new Map<string, string>();
  for (const file of walk("src")) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (!/action:|writeAudit\(|schoolAuditLog\.create|platformAuditLog\.create/.test(line)) return;
      const window = `${line} ${lines[index + 1] ?? ""}`;
      for (const match of window.matchAll(/"([A-Z][A-Z0-9_]{4,})"/g)) {
        const candidate = match[1];
        if (enumMembers.has(candidate)) continue;
        if (!found.has(candidate)) found.set(candidate, `${file}:${index + 1}`);
      }
    });
  }
  return found;
}

describe("audit action registry", () => {
  it("labels every action the application writes", () => {
    const written = writtenAuditActions();
    expect(written.size).toBeGreaterThan(40);

    const unlabelled = [...written].filter(([action]) => !isKnownAuditAction(action));
    expect(
      unlabelled,
      `These actions are written by the routes but have no label in src/lib/audit.ts: ${unlabelled
        .map(([action, where]) => `${action} (${where})`)
        .join(", ")}`,
    ).toEqual([]);
  });

  it("has no entry for an action nothing writes any more", () => {
    const sources = walk("src").map((file) => readFileSync(file, "utf8")).join("\n");
    const dead = AUDIT_ACTION_OPTIONS.filter((option) => !sources.includes(`"${option.action}"`));
    expect(
      dead,
      `These registered actions are never written: ${dead.map((option) => option.action).join(", ")}. Rename or remove them.`,
    ).toEqual([]);
  });

  it("gives every action an area, and every area a label", () => {
    for (const option of AUDIT_ACTION_OPTIONS) {
      expect(AUDIT_GROUPS, `${option.action} has an unknown area`).toContain(option.group);
      expect(AUDIT_GROUP_LABELS[option.group], `${option.group} has no display label`).toBeTruthy();
      expect(auditActionGroup(option.action)).toBe(option.group);
      expect(auditActionLabel(option.action)).toBe(option.label);
    }
    expect(AUDIT_ACTION_OPTIONS.map((option) => option.label)).toEqual([...new Set(AUDIT_ACTION_OPTIONS.map((option) => option.label))]);
  });

  it("groups the fee actions together and nothing else with them", () => {
    const fees = auditActionsInGroup("fees").sort();
    expect(fees).toEqual(
      [
        "FEE_INVOICE_DISCOUNT_APPLIED",
        "FEE_INVOICES_GENERATED",
        "FEE_PAYMENT_RECORDED",
        "FEE_PAYMENT_REVERSED",
        "FEE_STRUCTURE_CREATED",
        "FEE_STRUCTURE_UPDATED",
      ].sort(),
    );
    // An area filter becomes an `action IN (…)` clause, so it must never widen.
    expect(auditActionsInGroup("fees")).not.toContain("ATTENDANCE_MARKS_SAVED");
    expect(auditActionsInGroup("platform")).toContain("SCHOOL_SUSPENDED");
  });

  it("falls back to the stored name for an action it does not know", () => {
    expect(isKnownAuditAction("SOMETHING_NEW_HAPPENED")).toBe(false);
    expect(auditActionGroup("SOMETHING_NEW_HAPPENED")).toBeNull();
    // Readable, and obviously derived from what is stored rather than invented.
    expect(auditActionLabel("SOMETHING_NEW_HAPPENED")).toBe("Something new happened");
    expect(auditActionLabel("")).toBe("");
  });

  it("renders record types for people, known and unknown", () => {
    expect(auditEntityTypeLabel("FeePayment")).toBe("Payment receipt");
    expect(auditEntityTypeLabel("TermResultFinalizationEntry")).toBe("Result comment");
    expect(auditEntityTypeLabel("Spacecraft")).toBe("Spacecraft");
    expect(humanizeScreamingSnake("STUDENT_MARKED_LEFT")).toBe("Student marked left");
    expect(humanizeScreamingSnake("guardianId")).toBe("Guardian ID");
  });
});

describe("audit detail rendering", () => {
  it("formats money, dates, booleans and counts by what the key says they are", () => {
    const { details, omitted } = summarizeAuditDetails({
      amount: 250,
      totalAmount: "1200.5",
      attendanceDate: "2026-03-05",
      consentCollectedAt: "2026-03-05T09:30:00.000Z",
      noteProvided: true,
      mergedDuplicate: false,
    });
    expect(omitted).toBe(0);

    const rendered = Object.fromEntries(details.map((detail) => [detail.label, detail.value]));
    expect(rendered["Amount"]).toBe("GH₵250.00");
    expect(rendered["Total amount"]).toBe("GH₵1,200.50");
    expect(rendered["Attendance date"]).toBe("05/03/2026");
    expect(rendered["Consent collected at"]).toBe("05/03/2026");
    expect(rendered["Note provided"]).toBe("Yes");
    // Overridden wording, so the entry reads as a sentence rather than a field name.
    expect(rendered["Merged a duplicate guardian"]).toBe("No");
    // Counts keep Ghana digit grouping, and camelCase keys read as words.
    expect(summarizeAuditDetails({ studentCount: 1200 }).details).toEqual([{ label: "Student count", value: "1,200" }]);
  });

  it("uses the clearer wording it has for awkward keys", () => {
    const { details } = summarizeAuditDetails({ source: "student_photos", mimeType: "image/jpeg", sizeBytes: 48213 });
    expect(details.map((detail) => detail.label)).toEqual(["Source screen", "File type", "File size (bytes)"]);
    expect(details[2]?.value).toBe("48,213");
  });

  it("withholds anything that looks like a credential", () => {
    const { details } = summarizeAuditDetails({
      passwordHash: "$2b$12$C6UzMDM.H6dfI/f/IKcEeO7ZBpDLy.NyYf.XuLqQ5tH8sQ6nJ5vWy",
      resetToken: "9f2c1a7b4e",
      notes: "Guardian called",
    });
    const rendered = Object.fromEntries(details.map((detail) => [detail.label, detail.value]));
    expect(rendered["Password hash"]).toBe("Withheld");
    expect(rendered["Reset token"]).toBe("Withheld");
    expect(rendered["Notes"]).toBe("Guardian called");
  });

  it("withholds a digest stored under an innocent key", () => {
    const { details } = summarizeAuditDetails({ value: "$2b$12$C6UzMDM.H6dfI/f/IKcEeO7ZBpDLy.NyYf.XuLqQ5tH8sQ6nJ5vWy" });
    expect(details[0]?.value).toBe("Withheld");
  });

  it("truncates long text instead of pushing the layout around", () => {
    const comment = "This pupil works carefully. ".repeat(20);
    const { details } = summarizeAuditDetails({ teacherComment: comment });
    expect(details[0]?.value.length).toBeLessThanOrEqual(120);
    expect(details[0]?.value.endsWith("…")).toBe(true);
    expect(comment.startsWith(details[0]!.value.slice(0, 40))).toBe(true);
  });

  it("counts what it did not render, and ignores shapes it cannot read", () => {
    const many = Object.fromEntries(Array.from({ length: MAX_AUDIT_DETAIL_PAIRS + 4 }, (_, index) => [`field${index}`, index]));
    const summary = summarizeAuditDetails(many);
    expect(summary.details).toHaveLength(MAX_AUDIT_DETAIL_PAIRS);
    expect(summary.omitted).toBe(4);

    expect(summarizeAuditDetails(null)).toEqual({ details: [], omitted: 0 });
    expect(summarizeAuditDetails("a string")).toEqual({ details: [], omitted: 0 });
    expect(summarizeAuditDetails([1, 2])).toEqual({ details: [], omitted: 0 });
    expect(summarizeAuditDetails({ list: ["a", "b"], nested: { deep: true } }).details).toEqual([
      { label: "List", value: "a, b" },
      { label: "Nested", value: '{"deep":true}' },
    ]);
    expect(summarizeAuditDetails({ empty: [] }).details[0]?.value).toBe("None");
    expect(summarizeAuditDetails({ blank: "   " }).details[0]?.value).toBe("Not recorded");
    // A key present with no value says so, rather than disappearing or reading as "false".
    expect(summarizeAuditDetails({ recordedBy: null }).details).toEqual([{ label: "Recorded by", value: "Not recorded" }]);
    expect(summarizeAuditDetails({ skipped: undefined }).details).toEqual([]);
  });

  it("keeps the pair that says who really made a change, however the keys come back", () => {
    // What a platform role change writes, in the order Postgres hands JSONB back — which is
    // not the order the service wrote it in, and is the reason the marker cannot be relied
    // on to arrive early enough to survive the cap.
    const fromPlatform = {
      added: "School administrator and Headteacher",
      roles: "School administrator and Headteacher",
      source: "platform_schools",
      removed: "Teacher",
      staffName: "Mrs Eleanor Addo",
      previousRoles: "Teacher",
      changedByPlatform: true,
    };
    const { details, omitted } = summarizeAuditDetails(fromPlatform);
    expect(details).toHaveLength(MAX_AUDIT_DETAIL_PAIRS);
    expect(omitted).toBe(1);
    expect(details.map((detail) => detail.label)).toEqual([
      "Changed by the platform operator",
      "Added",
      "Roles now",
      "Source screen",
      "No longer holds",
      "Staff member",
    ]);
    expect(details[0]?.value).toBe("Yes");

    // The platform's own log carries the same problem for the other marker: a demotion that
    // strands a school has to say so, on the row an operator reads.
    const stranded = summarizeAuditDetails({
      schoolId: "5eed0000-0000-4000-8000-000000000001",
      staffName: "Nana Adjei",
      roles: "Teacher",
      previousRoles: "Headteacher",
      added: "Teacher",
      removed: "Headteacher",
      leavesNoLeadership: true,
    });
    expect(stranded.details[0]).toEqual({ label: "Left the school with no leadership that can sign in", value: "Yes" });
    expect(stranded.omitted).toBe(1);
  });
});
