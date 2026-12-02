import { describe, expect, it } from "vitest";
import { accraDateKey, dayKeysEndingAt, formatGhs } from "@/lib/format";

describe("Ghana formatting helpers", () => {
  it("formats values in Ghana Cedis", () => {
    expect(formatGhs(1250)).toContain("GH₵");
    expect(formatGhs(1250)).toContain("1,250");
  });

  it("uses Africa/Accra date keys and returns consecutive dates", () => {
    expect(accraDateKey(new Date("2026-12-01T12:00:00.000Z"))).toBe("2026-12-01");
    expect(dayKeysEndingAt("2026-12-01", 3)).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
  });
});
