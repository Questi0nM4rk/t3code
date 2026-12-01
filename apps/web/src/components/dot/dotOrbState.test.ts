import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { type DotOrbInput, dotOrbState, findDotThreadId, orbSeed } from "./dotOrbState";

const live: DotOrbInput = {
  phase: "live",
  muted: false,
  micOpen: true,
  talkHeld: false,
  voiceLevel: 0,
  micLevel: 0,
  voiceActive: false,
  micActive: false,
  relaying: false,
};

describe("dotOrbState", () => {
  it("is idle without a call, whatever the levels say", () => {
    expect(
      dotOrbState({ ...live, phase: "connecting", voiceLevel: 0.6, voiceActive: true }),
    ).toEqual({
      state: "idle",
      level: 0,
    });
  });

  it("speaks while the Dot's voice is audible, even over a running relay", () => {
    const voice = { voiceLevel: 0.4, voiceActive: true, micLevel: 0.3, micActive: true };
    expect(dotOrbState({ ...live, ...voice, relaying: true })).toEqual({
      state: "speaking",
      level: 0.4,
    });
  });

  it("listens only while the open microphone hears the owner", () => {
    const owner = { micLevel: 0.3, micActive: true };
    expect(dotOrbState({ ...live, ...owner })).toEqual({ state: "listening", level: 0.3 });
    expect(dotOrbState({ ...live, ...owner, micOpen: false, muted: true }).state).toBe("muted");
  });

  it("keeps speaking through a pause between words", () => {
    expect(dotOrbState({ ...live, voiceActive: true, voiceLevel: 0 })).toEqual({
      state: "speaking",
      level: 0,
    });
  });

  it("thinks while a relay runs and nobody speaks", () => {
    expect(dotOrbState({ ...live, relaying: true })).toEqual({ state: "thinking", level: 0 });
  });

  it("is muted while muted, unless right Shift opens the microphone", () => {
    expect(dotOrbState({ ...live, muted: true, micOpen: false }).state).toBe("muted");
    expect(dotOrbState({ ...live, muted: true, micOpen: true }).state).toBe("idle");
  });
});

describe("orbSeed", () => {
  it("gives one thread one seed, and another thread another", () => {
    expect(orbSeed("thread:a")).toBe(orbSeed("thread:a"));
    expect(orbSeed("thread:a")).not.toBe(orbSeed("thread:b"));
    expect(Number.isInteger(orbSeed("thread:a")) && orbSeed("thread:a") >= 0).toBe(true);
  });
});

describe("findDotThreadId", () => {
  const environmentId = EnvironmentId.make("env");
  const dotProject = ProjectId.make("dot");
  const otherProject = ProjectId.make("other");
  const projects = [
    { environmentId, id: otherProject, workspaceRoot: "/work" },
    { environmentId, id: dotProject, workspaceRoot: "/home/.t3/dot" },
  ];
  const threads = [
    { environmentId, id: ThreadId.make("work-thread"), projectId: otherProject },
    { environmentId, id: ThreadId.make("dot-thread"), projectId: dotProject },
  ];

  it("finds the thread of the project at the Dot's root", () => {
    expect(
      findDotThreadId({ environmentId, dotWorkspaceRoot: "/home/.t3/dot", projects, threads }),
    ).toBe("dot-thread");
  });

  it("has none before the Dot exists", () => {
    expect(
      findDotThreadId({ environmentId, dotWorkspaceRoot: "/home/.t3/dot", projects, threads: [] }),
    ).toBeNull();
    expect(
      findDotThreadId({ environmentId, dotWorkspaceRoot: undefined, projects, threads }),
    ).toBeNull();
  });
});
