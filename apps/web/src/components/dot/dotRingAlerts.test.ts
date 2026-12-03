import { describe, expect, it } from "vite-plus/test";

import { ringMessageLine } from "./dotRingAlerts";

describe("ringMessageLine", () => {
  it("keeps 80 characters and cuts the 81st with a mark that still fits in 80", () => {
    expect(ringMessageLine("a".repeat(80))).toBe("a".repeat(80));
    expect(ringMessageLine("a".repeat(81))).toBe(`${"a".repeat(79)}…`);
  });

  it("makes one line and counts a character outside the basic plane once", () => {
    expect(ringMessageLine("  two\n\nlines  ")).toBe("two lines");
    expect(ringMessageLine("😀".repeat(81))).toBe(`${"😀".repeat(79)}…`);
  });
});
