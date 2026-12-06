import { describe, expect, it } from "@effect/vitest";

import { agentsFileToWrite, DOT_AGENTS_MARKER, DOT_AGENTS_MD } from "./dotAgentsFile.ts";

const DOT_ONLY = `${DOT_AGENTS_MD}\n# Who you are\n\nYou are Dot.\n`;

describe("agentsFileToWrite", () => {
  it("writes the file when there is none", () => {
    expect(agentsFileToWrite(null, "Dot", "")).toBe(DOT_ONLY);
  });

  it("rewrites an older managed file", () => {
    expect(agentsFileToWrite(`${DOT_AGENTS_MARKER}\nAn older role.\n`, "Dot", "")).toBe(DOT_ONLY);
  });

  it("leaves a current managed file alone", () => {
    expect(agentsFileToWrite(DOT_ONLY, "Dot", "")).toBeNull();
  });

  it("says who the Dot is under the shared instructions, and rewrites when it changes", () => {
    const jeff = agentsFileToWrite(null, "Jeff", "Dry humour.\n");
    expect(jeff).toBe(
      `${DOT_AGENTS_MD}\n# Who you are\n\nYou are Jeff, and the user says you are: Dry humour.\n`,
    );
    expect(agentsFileToWrite(jeff, "Jeff", "Dry humour.")).toBeNull();
    expect(agentsFileToWrite(jeff, "Jeff", "")).toBe(
      `${DOT_AGENTS_MD}\n# Who you are\n\nYou are Jeff.\n`,
    );
    expect(agentsFileToWrite(jeff, "Jeffrey", "Dry humour.")).toContain("You are Jeffrey,");
  });

  it("keeps the owner's edits once the marker line is gone", () => {
    expect(agentsFileToWrite("# My Dot\nAnswer in English.\n", "Jeff", "")).toBeNull();
    expect(agentsFileToWrite(`# My Dot\n${DOT_AGENTS_MARKER}\n`, "Dot", "")).toBeNull();
  });
});
