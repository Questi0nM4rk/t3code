import { describe, expect, it } from "@effect/vitest";

import { agentsFileToWrite, DOT_AGENTS_MARKER, DOT_AGENTS_MD } from "./dotAgentsFile.ts";

describe("agentsFileToWrite", () => {
  it("writes the file when there is none", () => {
    expect(agentsFileToWrite(null, "")).toBe(DOT_AGENTS_MD);
  });

  it("rewrites an older managed file", () => {
    expect(agentsFileToWrite(`${DOT_AGENTS_MARKER}\nAn older role.\n`, "")).toBe(DOT_AGENTS_MD);
  });

  it("leaves a current managed file alone", () => {
    expect(agentsFileToWrite(DOT_AGENTS_MD, "")).toBeNull();
  });

  it("adds the personality under the shared instructions, and rewrites when it changes", () => {
    const jeff = agentsFileToWrite(null, "You are Jeff. Dry humour.\n");
    expect(jeff).toBe(`${DOT_AGENTS_MD}\n## Personality\n\nYou are Jeff. Dry humour.\n`);
    expect(agentsFileToWrite(jeff, "You are Jeff. Dry humour.")).toBeNull();
    expect(agentsFileToWrite(jeff, "")).toBe(DOT_AGENTS_MD);
  });

  it("keeps the owner's edits once the marker line is gone", () => {
    expect(agentsFileToWrite("# My Dot\nAnswer in English.\n", "Jeff")).toBeNull();
    expect(agentsFileToWrite(`# My Dot\n${DOT_AGENTS_MARKER}\n`, "")).toBeNull();
  });
});
