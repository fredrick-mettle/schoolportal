import { describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";

describe("CSV export safety", () => {
  it("quotes cells and escapes embedded quotes, commas, and newlines", () => {
    expect(toCsv([["Student", "Note"], ["Amina Mensah", "Needs \"review\", after class"]])).toBe(
      '\uFEFF"Student","Note"\r\n"Amina Mensah","Needs ""review"", after class"\r\n',
    );
  });

  it.each(["=1+1", "+SUM(A1:A2)", "-cmd|'/C calc'!A0", "@SUM(A1:A2)", "  =HYPERLINK(\"https://example.com\")"])("prefixes formula-like cell values: %j", (value) => {
    const csv = toCsv([[value]]);
    expect(csv.slice(0, 3)).toBe("\uFEFF\"'");
  });

  it("preserves safe numeric values and empty cells", () => {
    expect(toCsv([["Score", "Missing"], [85.5, null]])).toBe('\uFEFF"Score","Missing"\r\n"85.5",""\r\n');
  });
});
