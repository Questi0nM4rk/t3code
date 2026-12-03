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
  /** Rings wait for this Dot's pick-up. */
  readonly ringing: boolean;
}

/** What the orb shows for the call right now, and the level that moves it. */
export function dotOrbState(input: DotOrbInput): {
  readonly state: OrbState;
  readonly level: number;
} {
  if (input.phase === "idle" && input.ringing) return { state: "ringing", level: 0 };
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
