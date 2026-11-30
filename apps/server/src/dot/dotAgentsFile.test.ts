import { describe, expect, it } from "@effect/vitest";

import { agentsFileToWrite, DOT_AGENTS_MARKER, DOT_AGENTS_MD } from "./dotAgentsFile.ts";

describe("agentsFileToWrite", () => {
  it("writes the file when there is none", () => {
    expect(agentsFileToWrite(null)).toBe(DOT_AGENTS_MD);
  });

  it("rewrites an older managed file", () => {
    expect(agentsFileToWrite(`${DOT_AGENTS_MARKER}\nAn older role.\n`)).toBe(DOT_AGENTS_MD);
  });

  it("leaves a current managed file alone", () => {
    expect(agentsFileToWrite(DOT_AGENTS_MD)).toBeNull();
  });

  it("keeps the owner's edits once the marker line is gone", () => {
    expect(agentsFileToWrite("# My Dot\nAnswer in English.\n")).toBeNull();
    expect(agentsFileToWrite(`# My Dot\n${DOT_AGENTS_MARKER}\n`)).toBeNull();
  });
});
