import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const DotEnsureInput = Schema.Struct({});
export type DotEnsureInput = typeof DotEnsureInput.Type;

export const DotEnsureResult = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});
export type DotEnsureResult = typeof DotEnsureResult.Type;

export const DotCallSessionId = TrimmedNonEmptyString.pipe(Schema.brand("DotCallSessionId"));
export type DotCallSessionId = typeof DotCallSessionId.Type;

export const DotCallStartInput = Schema.Struct({
  threadId: ThreadId,
  /** The browser's complete SDP offer; it ends in CRLF and is never trimmed. */
  sdp: Schema.String,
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
  Schema.Struct({ type: Schema.Literal("closed"), reason: Schema.NullOr(Schema.String) }),
]);
export type DotCallEvent = typeof DotCallEvent.Type;

export class DotError extends Schema.TaggedError<DotError>()("DotError", {
  reason: Schema.Literals([
    "codex-unavailable",
    "setup",
    "no-answer",
    "refused",
    "call-ended",
    "not-dot-thread",
  ]),
  /** Codex's own words when it refused the call. */
  codexMessage: Schema.optional(Schema.String),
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
      case "not-dot-thread":
        return "Only the Dot's thread takes voice calls.";
    }
  }
}
