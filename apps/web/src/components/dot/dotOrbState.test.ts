import { EnvironmentId } from "@t3tools/contracts";
import { orbSeed } from "@t3tools/shared/orbLook";
import { describe, expect, it } from "vite-plus/test";

import { withoutDotProjects } from "./dotProjects";
import { type DotOrbInput, dotOrbState } from "./dotOrbState";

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
  ringing: false,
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

  it("rings while a ring waits and no call runs", () => {
    expect(dotOrbState({ ...live, phase: "idle", ringing: true })).toEqual({
      state: "ringing",
      level: 0,
    });
    expect(dotOrbState({ ...live, phase: "connecting", ringing: true }).state).toBe("idle");
  });

  it("shows the call, not the ring, while a call is live", () => {
    expect(dotOrbState({ ...live, ringing: true }).state).toBe("idle");
    expect(dotOrbState({ ...live, ringing: true, voiceActive: true, voiceLevel: 0.5 })).toEqual({
      state: "speaking",
      level: 0.5,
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

describe("withoutDotProjects", () => {
  const environmentId = EnvironmentId.make("env");
  const roots = new Map([[environmentId, new Set(["/home/.t3/dot", "/home/.t3/dot-6f1c"])]]);

  it("hides exactly the folders of the server's Dots", () => {
    const projects = [
      { environmentId, workspaceRoot: "/home/.t3/dot" },
      { environmentId, workspaceRoot: "/home/.t3/dot-6f1c" },
      { environmentId, workspaceRoot: "/home/.t3/dot-gone" },
      { environmentId, workspaceRoot: "/work" },
    ];
    expect(withoutDotProjects(projects, roots).map((p) => p.workspaceRoot)).toEqual([
      "/home/.t3/dot-gone",
      "/work",
    ]);
  });
});
