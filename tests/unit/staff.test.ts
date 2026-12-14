import { describe, expect, it } from "vitest";
import { ROLE_LABELS, type SchoolRole } from "@/lib/roles";
import {
  courseLabelOf,
  LAST_LEADER_REMOVAL_REFUSAL,
  LAST_LEADER_ROLE_REFUSAL,
  roleChangeOf,
  roleSentenceOf,
  staffChangePermissionsFor,
  STAFF_ASSIGNABLE_ROLES,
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

/**
 * What somebody is, and whether they may be taken out of the school.
 *
 * Pinned apart from the route for the same reason the pausing rules are: these are the
 * decisions the screen shows as an absent button, and the sentences they produce are the
 * product. A role list that reads differently in two places is a directory that argues with
 * itself.
 */
describe("naming a set of roles", () => {
  it("lists them in the order the product always uses, not the order they were given", () => {
    // Quoted from `ROLE_LABELS` rather than written out again: what is being pinned here is
    // the order and the grammar, and a test that also restated the wording would pass while
    // the labels changed underneath it.
    expect(roleSentenceOf(["TEACHER", "HEADTEACHER"])).toBe(`${ROLE_LABELS.HEADTEACHER} and ${ROLE_LABELS.TEACHER}`);
    expect(roleSentenceOf(["PARENT", "SCHOOL_ADMIN", "TEACHER"])).toBe(
      `${ROLE_LABELS.SCHOOL_ADMIN}, ${ROLE_LABELS.TEACHER} and ${ROLE_LABELS.PARENT}`,
    );
    // Given in the reverse of the order they are listed in, and still listed the same way:
    // two sentences about the same person have to agree.
    expect(roleSentenceOf(["TEACHER", "BURSAR", "HEADTEACHER", "SCHOOL_ADMIN"])).toBe(
      roleSentenceOf(["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"]),
    );
  });

  it("says no roles rather than printing nothing", () => {
    // An empty string in a sentence reads as a bug; "no roles" reads as a fact.
    expect(roleSentenceOf([])).toBe("no roles");
  });

  it("reads one role without a conjunction", () => {
    expect(roleSentenceOf(["BURSAR"])).toBe(ROLE_LABELS.BURSAR);
  });
});

describe("what a set of roles would become", () => {
  it("separates what is added from what is taken away", () => {
    expect(roleChangeOf(["TEACHER"], ["HEADTEACHER", "TEACHER"])).toEqual({
      added: ["HEADTEACHER"],
      removed: [],
      unchanged: false,
    });
    expect(roleChangeOf(["SCHOOL_ADMIN", "HEADTEACHER"], ["HEADTEACHER"])).toEqual({
      added: [],
      removed: ["SCHOOL_ADMIN"],
      unchanged: false,
    });
  });

  it("calls a set that would not change anything unchanged, so the route can refuse it", () => {
    // Refused rather than silently accepted: a save that changes nothing is either a mistake
    // or a stale form, and both are worth saying out loud.
    expect(roleChangeOf(["TEACHER"], ["TEACHER"])).toEqual({ added: [], removed: [], unchanged: true });
    expect(roleChangeOf(["HEADTEACHER", "TEACHER"], ["TEACHER", "HEADTEACHER"]).unchanged).toBe(true);
  });
});

describe("who may have their roles changed or be removed", () => {
  function changePermissions(overrides: Partial<Parameters<typeof staffChangePermissionsFor>[0]> = {}) {
    return staffChangePermissionsFor({
      roles: headteacher,
      isSelf: false,
      isLeadershipAccount: false,
      canSignIn: true,
      activeLeaders: 1,
      ...overrides,
    });
  }

  it("lets leadership change and remove an ordinary teacher", () => {
    expect(changePermissions()).toEqual({ canChangeRoles: true, canRemove: true, blockedReason: null });
  });

  it("gives a teacher and a bursar no control over anybody", () => {
    expect(changePermissions({ roles: teacher })).toEqual({ canChangeRoles: false, canRemove: false, blockedReason: null });
    expect(changePermissions({ roles: bursar })).toEqual({ canChangeRoles: false, canRemove: false, blockedReason: null });
  });

  it("refuses to let anybody change their own account from here", () => {
    const self = changePermissions({ isSelf: true });
    expect(self.canChangeRoles).toBe(false);
    expect(self.canRemove).toBe(false);
    expect(self.blockedReason).toMatch(/your own account/i);
  });

  it("lets the role editor open on the last leadership account, because giving a role is safe", () => {
    // Whether *this* save strands the school depends on the roles being saved, which the flag
    // cannot know. So the editor opens and the service refuses the demotion itself.
    const last = changePermissions({ isLeadershipAccount: true, activeLeaders: 1 });
    expect(last.canChangeRoles).toBe(true);
    expect(last.canRemove).toBe(false);
    expect(last.blockedReason).toBe(LAST_LEADER_REMOVAL_REFUSAL);
  });

  it("lets the last leadership account be removed once somebody else can administer the school", () => {
    expect(changePermissions({ isLeadershipAccount: true, activeLeaders: 2 }).canRemove).toBe(true);
  });

  it("does not treat a leadership account that cannot sign in as the last leader", () => {
    // A paused headteacher is not somebody the school depends on to get back in, so removing
    // them is not the change that strands it.
    expect(changePermissions({ isLeadershipAccount: true, canSignIn: false, activeLeaders: 1 }).canRemove).toBe(true);
  });

  it("names the platform operator in the refusal a school cannot answer for itself", () => {
    expect(LAST_LEADER_ROLE_REFUSAL).toMatch(/platform/i);
    expect(LAST_LEADER_REMOVAL_REFUSAL).toMatch(/platform/i);
  });
});

describe("the roles a school may be given", () => {
  it("offers every employed role except the one that belongs to a pupil's record", () => {
    expect(STAFF_ASSIGNABLE_ROLES).toEqual(["SCHOOL_ADMIN", "HEADTEACHER", "BURSAR", "TEACHER"]);
    // A guardian's access is created by linking them to a pupil, not by ticking a box in a
    // staff directory: offering it here would let a headteacher grant somebody access to a
    // child who is not theirs.
    expect(STAFF_ASSIGNABLE_ROLES).not.toContain("PARENT");
    expect(STAFF_ROLES.filter((role) => role !== "PARENT")).toEqual(STAFF_ASSIGNABLE_ROLES);
  });
});
