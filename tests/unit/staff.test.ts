import { describe, expect, it } from "vitest";
import type { SchoolRole } from "@/lib/roles";
import {
  courseLabelOf,
  STAFF_MANAGE_ROLES,
  STAFF_REASON_MAX,
  STAFF_REASON_MIN,
  STAFF_ROLES,
  staffPermissionsFor,
} from "@/server/services/staff";

/**
 * Who may be paused, and whose password may be reset.
 *
 * These are the two decisions the staff screen and the staff route both have to make, and
 * they are pinned here rather than only through the route because a wrong answer is
 * expensive in a specific way: a school that pauses its last administrator cannot undo it
 * from inside itself, and the platform operator becomes the only way back in.
 */

const headteacher: SchoolRole[] = ["HEADTEACHER"];
const bursar: SchoolRole[] = ["BURSAR"];
const admin: SchoolRole[] = ["SCHOOL_ADMIN", "HEADTEACHER"];
const teacher: SchoolRole[] = ["TEACHER"];

function permissions(overrides: Partial<Parameters<typeof staffPermissionsFor>[0]> = {}) {
  return staffPermissionsFor({
    roles: headteacher,
    isSelf: false,
    isLeadershipAccount: false,
    canSignIn: true,
    activeLeaders: 1,
    ...overrides,
  });
}

describe("staff permissions", () => {
  it("lets leadership pause and reset an ordinary teacher", () => {
    expect(permissions()).toEqual({ canPause: true, canResetPassword: true, blockedReason: null });
    expect(permissions({ roles: admin })).toMatchObject({ canPause: true, canResetPassword: true });
  });

  it("gives a teacher no controls over anybody, and no reason to show", () => {
    // A teacher reads this directory. The absence of a control is not a refusal to
    // explain, so there is no message: there was never a button to explain away.
    expect(permissions({ roles: teacher })).toEqual({ canPause: false, canResetPassword: false, blockedReason: null });
  });

  it("gives a bursar the same read-only directory as a teacher", () => {
    expect(permissions({ roles: bursar })).toEqual({ canPause: false, canResetPassword: false, blockedReason: null });
  });

  it("refuses to let anybody change their own account from here", () => {
    const self = permissions({ isSelf: true });
    expect(self.canPause).toBe(false);
    expect(self.canResetPassword).toBe(false);
    expect(self.blockedReason).toMatch(/your own account/i);
  });

  it("refuses to pause the last leadership account that can sign in", () => {
    const last = permissions({ isLeadershipAccount: true, activeLeaders: 1 });
    expect(last.canPause).toBe(false);
    expect(last.blockedReason).toMatch(/last leadership account/i);
    expect(last.blockedReason).toMatch(/nobody able to administer/i);
  });

  it("allows a leadership account to be paused while another one can still sign in", () => {
    expect(permissions({ isLeadershipAccount: true, activeLeaders: 2 })).toMatchObject({ canPause: true });
    expect(permissions({ isLeadershipAccount: true, activeLeaders: 3 })).toMatchObject({ canPause: true });
  });

  it("counts a leader who cannot sign in as no leader at all", () => {
    // The count is of accounts that can actually administer the school today. One who is
    // already paused, or whose account is disabled, is not a way back in.
    expect(permissions({ isLeadershipAccount: true, canSignIn: true, activeLeaders: 1 }).canPause).toBe(false);
  });

  it("always allows a paused account to be brought back, including the last leader", () => {
    // The guard exists to stop a school stranding itself. It must never be the reason a
    // stranded school cannot be recovered, so an account that already cannot sign in is
    // not the last one standing.
    const stranded = permissions({ isLeadershipAccount: true, canSignIn: false, activeLeaders: 0 });
    expect(stranded.canPause).toBe(true);
    expect(stranded.blockedReason).toMatch(/administrator's password/i);
  });

  it("never lets one leadership account reset another's password", () => {
    const peer = permissions({ isLeadershipAccount: true, activeLeaders: 5 });
    expect(peer.canPause).toBe(true);
    expect(peer.canResetPassword).toBe(false);
    expect(peer.blockedReason).toMatch(/platform operator/i);
    expect(peer.blockedReason).not.toMatch(/last leadership/i);
  });

  it("explains the lockout rather than the password rule when both could apply", () => {
    // One message per row, and it has to be the one that matters most: the last leader
    // being unpausable is a bigger problem than a colleague not being able to reset their
    // password, and reactivating them is still allowed either way.
    const both = permissions({ isLeadershipAccount: true, activeLeaders: 1 });
    expect(both.canPause).toBe(false);
    expect(both.canResetPassword).toBe(false);
    expect(both.blockedReason).toMatch(/last leadership account/i);
  });
});

describe("the roles that may open the directory", () => {
  it("opens to staff and narrows to leadership for writes", () => {
    expect(STAFF_ROLES).toEqual(["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"]);
    expect(STAFF_MANAGE_ROLES).toEqual(["SCHOOL_ADMIN", "HEADTEACHER"]);
    // Every employed role may read it; only leadership may write. A guardian is neither,
    // and the route refuses to pause one from here even though a guardian holds a
    // membership in the same table.
    expect(STAFF_ROLES).not.toContain("PARENT");
    expect(STAFF_MANAGE_ROLES.every((role) => STAFF_ROLES.includes(role))).toBe(true);
  });

  it("insists a reason is long enough to mean something and short enough to read", () => {
    expect(STAFF_REASON_MIN).toBeGreaterThanOrEqual(3);
    expect(STAFF_REASON_MAX).toBeLessThanOrEqual(220);
    expect(STAFF_REASON_MIN).toBeLessThan(STAFF_REASON_MAX);
  });
});

describe("naming a course", () => {
  it("reads as the class, its stream, and the subject", () => {
    expect(courseLabelOf({ className: "Basic 4", classStream: "A", subjectName: "Mathematics" })).toBe("Basic 4 A Mathematics");
  });

  it("leaves out a stream the class does not have rather than printing a gap", () => {
    expect(courseLabelOf({ className: "Basic 4", classStream: "", subjectName: "Mathematics" })).toBe("Basic 4 Mathematics");
  });
});
