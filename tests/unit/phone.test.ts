import { describe, expect, it } from "vitest";
import { normalizeGhanaPhone } from "@/lib/phone";

describe("normalizeGhanaPhone", () => {
  it("normalizes common local Ghana mobile formats to E.164", () => {
    expect(normalizeGhanaPhone("024 123 4567")).toBe("+233241234567");
    expect(normalizeGhanaPhone("+233 24 123 4567")).toBe("+233241234567");
    expect(normalizeGhanaPhone("233241234567")).toBe("+233241234567");
  });

  it("rejects incomplete or non-Ghana numbers", () => {
    expect(() => normalizeGhanaPhone("12345")).toThrow("valid Ghana phone number");
    expect(() => normalizeGhanaPhone("+12025550123")).toThrow("valid Ghana phone number");
  });
});
