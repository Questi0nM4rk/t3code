import { describe, expect, it } from "vite-plus/test";

import { ringMessageLine } from "./dotRingAlerts";

describe("ringMessageLine", () => {
  it("keeps 80 characters and cuts the 81st with a mark that still fits in 80", () => {
    expect(ringMessageLine("a".repeat(80))).toBe("a".repeat(80));
    expect(ringMessageLine("a".repeat(81))).toBe(`${"a".repeat(79)}…`);
  });

  it("makes one line", () => {
    expect(ringMessageLine("  two\n\nlines  ")).toBe("two lines");
  });

  it.each([
    ["an emoji outside the basic plane", "😀"],
    ["a ZWJ family emoji", "👨‍👩‍👧‍👦"],
    ["a flag", "🇨🇿"],
    ["a letter with a combining mark", "é"],
  ])("counts %s as one character and never cuts inside it", (_name, grapheme) => {
    expect(ringMessageLine(grapheme.repeat(80))).toBe(grapheme.repeat(80));
    expect(ringMessageLine(grapheme.repeat(81))).toBe(`${grapheme.repeat(79)}…`);
  });
});
