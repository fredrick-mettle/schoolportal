import { describe, expect, it } from "vitest";
import {
  absenceAlertBody,
  absenceReference,
  announcementEmailBody,
  announcementReference,
  announcementSmsBody,
  announcementStatusLabel,
  audienceLabel,
  describeReference,
  ANNOUNCEMENT_BODY_MAX,
  GUARDIAN_CHANNELS,
  MESSAGE_ROLES,
} from "@/server/services/messages";

/**
 * The wording a parent actually receives, and the keys that stop them receiving it
 * twice.
 *
 * These are pure functions on purpose: the message text is the part of this feature
 * a school cannot fix afterwards, and the reference key is the part that decides
 * whether a button pressed twice texts a parent twice. Both are worth testing on
 * their own rather than only through a database.
 */

const SCHOOL = "Akosua Model Basic School (demo)";

describe("the message a guardian receives", () => {
  it("names the school before it asks for anything, on one line", () => {
    const body = announcementSmsBody({
      schoolName: SCHOOL,
      title: "PTA meeting moved",
      body: "The PTA meeting moves to Thursday at 4pm.\n\nPlease bring a receipt.",
    });

    // A parent who does not recognise the number has to know who is asking before
    // being told what is wanted.
    expect(body.startsWith(`${SCHOOL}: PTA meeting moved. `)).toBe(true);
    expect(body).toContain("Please bring a receipt.");
    // An SMS that arrives as three segments with paragraph breaks in it reads as an
    // error on a small phone, so the text is flattened to one line.
    expect(body).not.toContain("\n");
    expect(body).not.toMatch(/  /);
  });

  it("does not double the full stop a title already carries", () => {
    expect(announcementSmsBody({ schoolName: SCHOOL, title: "Closed tomorrow.", body: "The school is closed." }))
      .toContain("Closed tomorrow. The school is closed.");
    expect(announcementSmsBody({ schoolName: SCHOOL, title: "Closed tomorrow.", body: "The school is closed." }))
      .not.toContain("..");
  });

  it("keeps an email's subject out of its body, and signs it", () => {
    const body = announcementEmailBody({ schoolName: SCHOOL, body: "  Staff meeting on Monday at 3pm.  " });
    expect(body).toBe(`Staff meeting on Monday at 3pm.\n\n${SCHOOL}`);
    // An email has a subject line, so repeating the title in the body reads as a
    // mistake rather than as emphasis.
    expect(body).not.toContain("Staff meeting:");
  });

  it("explains an absence in numbers a parent can check", () => {
    const body = absenceAlertBody({
      schoolName: SCHOOL,
      pupilName: "Ama Serwaa Boateng",
      className: "Basic 3 A",
      absentDays: 5,
      lastAbsentOn: "2026-11-12",
      thresholdDays: 3,
    });

    expect(body).toContain(`${SCHOOL}: Ama Serwaa Boateng of Basic 3 A`);
    expect(body).toContain("marked absent 5 school days this term");
    expect(body).toContain("most recently on 12/11/2026");
    // The threshold is stated so the message explains why it arrived at all.
    expect(body).toContain("alert threshold is 3 days");
    expect(body).toContain("Please contact the school office.");
    expect(body).not.toMatch(/  /);
  });

  it("counts one day as one day", () => {
    const single = absenceAlertBody({
      schoolName: SCHOOL,
      pupilName: "Kwabena Asare",
      className: "Basic 4 A",
      absentDays: 1,
      lastAbsentOn: null,
      thresholdDays: 1,
    });
    expect(single).toContain("marked absent 1 school day this term");
    expect(single).toContain("alert threshold is 1 day.");
    // No date recorded, so no date is invented.
    expect(single).not.toContain("most recently");
  });

  it("stays inside the length the form promises", () => {
    const longest = absenceAlertBody({
      schoolName: "The longest school name anyone would reasonably register in Ghana today",
      pupilName: "Ama Serwaa Boateng",
      className: "Basic 3 A",
      absentDays: 199,
      lastAbsentOn: "2026-11-12",
      thresholdDays: 3,
    });
    expect(longest.length).toBeLessThan(ANNOUNCEMENT_BODY_MAX);
  });
});

describe("the keys that stop a duplicate", () => {
  it("keys an announcement per person and an alert per pupil per day", () => {
    expect(announcementReference("a-1", "u-1")).toBe("announcement:a-1:u-1");
    expect(absenceReference("s-1", "2026-12-07")).toBe("absence:s-1:2026-12-07");
    // Different days are different keys: a pupil still absent next week is worth a
    // second message, and the same pupil twice today is not.
    expect(absenceReference("s-1", "2026-12-08")).not.toBe(absenceReference("s-1", "2026-12-07"));
  });

  it("reads a reference back as something a person understands", () => {
    expect(describeReference("absence:5eed0065:2026-11-12")).toEqual({ label: "Absence alert", detail: "12/11/2026" });
    expect(describeReference("announcement:5eed0001:5eed003f")).toEqual({ label: "Announcement", detail: null });
    expect(describeReference(null)).toEqual({ label: null, detail: null });
    // A key nobody wrote is reported as unknown rather than guessed at.
    expect(describeReference("password-reset:someone")).toEqual({ label: null, detail: null });
    expect(describeReference("absence:5eed0065")).toEqual({ label: "Absence alert", detail: null });
  });
});

describe("the labels the screen renders", () => {
  it("names audiences, statuses and roles in words", () => {
    expect(audienceLabel("GUARDIANS")).toBe("Guardians");
    expect(audienceLabel("STAFF")).toBe("Staff");
    expect(announcementStatusLabel("PUBLISHED")).toBe("Published");
    expect(announcementStatusLabel("ARCHIVED")).toBe("Withdrawn");
    expect(announcementStatusLabel("DRAFT")).toBe("Draft");
    // Guardians can be texted or messaged; staff are emailed on their sign-in address.
    expect(GUARDIAN_CHANNELS).toEqual(["SMS", "WHATSAPP"]);
    expect(MESSAGE_ROLES).toEqual(["SCHOOL_ADMIN", "HEADTEACHER"]);
  });
});
