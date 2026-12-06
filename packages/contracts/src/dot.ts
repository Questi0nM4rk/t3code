import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const DotId = TrimmedNonEmptyString.pipe(Schema.brand("DotId"));
export type DotId = typeof DotId.Type;

/** A Dot's orb, as `generateOrbLook` makes it: shape, gradient stops and face, all plain numbers. */
export const DotLook = Schema.Struct({
  seed: Schema.Number,
  bulge: Schema.Array(Schema.Number),
  stops: Schema.Array(Schema.String),
  face: Schema.Struct({
    eyeSpacing: Schema.Number,
    eyeHeight: Schema.Number,
    eyeSize: Schema.Number,
    eyeRoundness: Schema.Number,
    mouthWidth: Schema.Number,
    mouthHeight: Schema.Number,
  }),
});
export type DotLook = typeof DotLook.Type;

/** How a Dot sounds and thinks; an absent field keeps what the Dot uses without it. */
export const DotVoiceSettings = Schema.Struct({
  /** A voice Codex lists for realtime calls. */
  voice: Schema.optionalKey(TrimmedNonEmptyString),
  /** The model of the Dot's thread. */
  model: Schema.optionalKey(TrimmedNonEmptyString),
  /** The `reasoningEffort` option of the Dot's thread. */
  reasoningEffort: Schema.optionalKey(TrimmedNonEmptyString),
  /** The `serviceTier` option of the Dot's thread, the model's Codex service tier. */
  serviceTier: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DotVoiceSettings = typeof DotVoiceSettings.Type;

export const DOT_PERSONALITY_MAX_LENGTH = 4000;

export const DotSettings = Schema.Struct({
  name: TrimmedNonEmptyString,
  look: DotLook,
  /** Added to the Dot's AGENTS.md under the shared Dot instructions; empty adds nothing. */
  personality: Schema.String.check(Schema.isMaxLength(DOT_PERSONALITY_MAX_LENGTH)),
  voice: DotVoiceSettings,
});
export type DotSettings = typeof DotSettings.Type;

/** One Dot: its settings, its hidden folder, and the hidden project and one thread it talks in. */
export const Dot = Schema.Struct({
  ...DotSettings.fields,
  id: DotId,
  workspaceRoot: TrimmedNonEmptyString,
  /** Null until the Dot is first used and its project and thread exist. */
  projectId: Schema.NullOr(ProjectId),
  threadId: Schema.NullOr(ThreadId),
});
export type Dot = typeof Dot.Type;

export const DotListInput = Schema.Struct({});
export type DotListInput = typeof DotListInput.Type;

export const DotCreateInput = DotSettings;
export type DotCreateInput = typeof DotCreateInput.Type;

export const DotUpdateInput = Schema.Struct({ ...DotSettings.fields, dotId: DotId });
export type DotUpdateInput = typeof DotUpdateInput.Type;

export const DotIdInput = Schema.Struct({ dotId: DotId });
export type DotIdInput = typeof DotIdInput.Type;

/** What the create and edit window offers; a new Dot's `dotId` is null. */
export const DotVoiceOptionsInput = Schema.Struct({ dotId: Schema.NullOr(DotId) });
export type DotVoiceOptionsInput = typeof DotVoiceOptionsInput.Type;

export const DotVoiceOptions = Schema.Struct({
  /** The voices Codex lists for the Dot's realtime calls. */
  voices: Schema.Array(TrimmedNonEmptyString),
  /** What the Dot's thread runs with: its model, effort and service tier, on this Codex instance. */
  modelSelection: ModelSelection,
});
export type DotVoiceOptions = typeof DotVoiceOptions.Type;

export const DotEnsureInput = DotIdInput;
export type DotEnsureInput = typeof DotEnsureInput.Type;

export const DotEnsureResult = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});
export type DotEnsureResult = typeof DotEnsureResult.Type;

export const DotCallSessionId = TrimmedNonEmptyString.pipe(Schema.brand("DotCallSessionId"));
export type DotCallSessionId = typeof DotCallSessionId.Type;

/** A call the voice transferred: the Dot that takes it over, and what the owner wants from it. */
/** The longest handover a transfer carries: one or two spoken sentences. */
export const DOT_HANDOVER_MAX_LENGTH = 300;
/** What the owner wants from the Dot a call is transferred to, trimmed and capped. */
export const DotHandoverText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DOT_HANDOVER_MAX_LENGTH),
);

/** What a transfer hands the next Dot: the Dot the owner came from, and what they want. */
export const DotHandover = Schema.Struct({ fromDotId: DotId, text: DotHandoverText });
export type DotHandover = typeof DotHandover.Type;

export const DotCallTransfer = Schema.Struct({ dotId: DotId, handover: DotHandover });
export type DotCallTransfer = typeof DotCallTransfer.Type;

export const DotCallStartInput = Schema.Struct({
  dotId: DotId,
  /** The browser's complete SDP offer; it ends in CRLF and is never trimmed. */
  sdp: Schema.String,
  /** Set on the call a transfer starts: the Dot greets the owner with it first. */
  handover: Schema.optionalKey(DotHandover),
});
export type DotCallStartInput = typeof DotCallStartInput.Type;

export const DotCallStartResult = Schema.Struct({
  sessionId: DotCallSessionId,
  sdp: Schema.String,
});
export type DotCallStartResult = typeof DotCallStartResult.Type;

export const DotCallSessionInput = Schema.Struct({ sessionId: DotCallSessionId });
export type DotCallSessionInput = typeof DotCallSessionInput.Type;

export const DotRelayEffort = Schema.Literals(["low", "medium", "high"]);
export type DotRelayEffort = typeof DotRelayEffort.Type;

export const DotCallRole = Schema.Literals(["user", "assistant"]);
export type DotCallRole = typeof DotCallRole.Type;

export const DotCallEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("transcript.delta"),
    role: DotCallRole,
    delta: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("transcript.done"),
    role: DotCallRole,
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("relay.started"),
    callId: Schema.String,
    text: Schema.String,
    effort: DotRelayEffort,
  }),
  Schema.Struct({ type: Schema.Literal("relay.done"), callId: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("closed"),
    reason: Schema.NullOr(Schema.String),
    /** Set when the voice transferred the call: the client calls that Dot at once. */
    transfer: Schema.optionalKey(DotCallTransfer),
  }),
]);
export type DotCallEvent = typeof DotCallEvent.Type;

/** A thread asks for the owner through a Dot. One per thread and Dot: the newest replaces the older. */
export const DotRing = Schema.Struct({
  /** New for every ring, so a client announces each one once. */
  id: Schema.String,
  /** The Dot the thread rang, whose pick-up reports this ring. */
  dotId: DotId,
  threadId: ThreadId,
  title: Schema.String,
  /** The thread's own words from `t3_dot_call`. */
  message: Schema.String,
});
export type DotRing = typeof DotRing.Type;

export const DotRingsInput = Schema.Struct({});
export type DotRingsInput = typeof DotRingsInput.Type;

export class DotError extends Schema.TaggedError<DotError>()("DotError", {
  reason: Schema.Literals([
    "codex-unavailable",
    "setup",
    "no-answer",
    "refused",
    "call-ended",
    "not-found",
    "invalid-look",
    "dot-rings-itself",
    "codex-timeout",
    "unknown-voice",
    "unknown-model",
    "unknown-effort",
    "unknown-service-tier",
  ]),
  /** Codex's own words when it refused the call. */
  codexMessage: Schema.optional(Schema.String),
  /** The voice, model, effort or tier Codex does not offer. */
  value: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "codex-unavailable":
        return "The Dot runs on Codex. Enable it in Settings → Providers.";
      case "setup":
        return "The Dot could not be set up.";
      case "no-answer":
        return "Codex did not answer the voice call.";
      case "refused":
        return this.codexMessage === undefined
          ? "Codex refused the voice call."
          : `Codex refused the voice call: ${this.codexMessage}`;
      case "call-ended":
        return "This voice call has ended.";
      case "not-found":
        return "This Dot does not exist.";
      case "invalid-look":
        return "The Dot's look is not a valid orb.";
      case "dot-rings-itself":
        return "A Dot's own thread cannot call the owner through a Dot.";
      case "codex-timeout":
        return "Codex did not answer in time.";
      case "unknown-voice":
        return `Codex has no voice "${this.value}" for calls.`;
      case "unknown-model":
        return `Codex has no model "${this.value}".`;
      case "unknown-effort":
        return `The model has no reasoning effort "${this.value}".`;
      case "unknown-service-tier":
        return `The model has no speed "${this.value}".`;
    }
  }
}
