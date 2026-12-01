import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import type { OrbState } from "../../dot-orb";
import type { DotCallPhase } from "./dotCall";

export interface DotOrbInput {
  readonly phase: DotCallPhase;
  readonly muted: boolean;
  /** Whether the microphone track sends audio now: unmuted, or right Shift held. */
  readonly micOpen: boolean;
  /** Right Shift is held; with the call muted, that is what opened the microphone. */
  readonly talkHeld: boolean;
  /** The Dot's voice, 0 to 1; 0 below speech. */
  readonly voiceLevel: number;
  /** The owner's microphone, 0 to 1; 0 below speech. */
  readonly micLevel: number;
  /** Heard within the last moment, so a pause between words keeps the state. */
  readonly voiceActive: boolean;
  readonly micActive: boolean;
  /** A spoken request is running in the Dot thread. */
  readonly relaying: boolean;
}

/** What the orb shows for the call right now, and the level that moves it. */
export function dotOrbState(input: DotOrbInput): {
  readonly state: OrbState;
  readonly level: number;
} {
  if (input.phase !== "live") return { state: "idle", level: 0 };
  if (input.voiceActive) return { state: "speaking", level: input.voiceLevel };
  // Holding right Shift shows listening at once, so the owner sees the key took before speaking.
  if (input.micOpen && (input.micActive || input.talkHeld)) {
    return { state: "listening", level: input.micLevel };
  }
  if (input.relaying) return { state: "thinking", level: 0 };
  if (input.muted && !input.micOpen) return { state: "muted", level: 0 };
  return { state: "idle", level: 0 };
}

/** A stable 32-bit seed from a string (FNV-1a), so one thread always gets one look. */
export function orbSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** The Dot's thread in the client's own state: the thread of the project at the Dot's root. */
export function findDotThreadId(input: {
  readonly environmentId: EnvironmentId | null;
  readonly dotWorkspaceRoot: string | undefined;
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly workspaceRoot: string;
  }>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: ProjectId;
  }>;
}): ThreadId | null {
  if (input.environmentId === null || input.dotWorkspaceRoot === undefined) return null;
  const project = input.projects.find(
    (candidate) =>
      candidate.environmentId === input.environmentId &&
      candidate.workspaceRoot === input.dotWorkspaceRoot,
  );
  if (project === undefined) return null;
  const thread = input.threads.find(
    (candidate) =>
      candidate.environmentId === input.environmentId && candidate.projectId === project.id,
  );
  return thread?.id ?? null;
}
