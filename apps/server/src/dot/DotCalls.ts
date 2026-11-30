import type { DotCallEvent, DotCallSessionId } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";

export interface DotCall {
  readonly sessionId: DotCallSessionId;
  /** Owns the Codex app-server and everything the call started; closing it ends the call. */
  readonly scope: Scope.Closeable;
  readonly events: Queue.Queue<DotCallEvent, Cause.Done>;
}

/** The live voice calls. There is one Dot, so a new call ends the one before it. */
export const makeDotCalls = Effect.sync(() => {
  const calls = new Map<DotCallSessionId, DotCall>();

  const end = (call: DotCall) =>
    Effect.suspend(() => {
      calls.delete(call.sessionId);
      return Scope.close(call.scope, Exit.void);
    });

  return {
    replace: (call: DotCall) =>
      Effect.forEach([...calls.values()], end, { discard: true }).pipe(
        Effect.andThen(Effect.sync(() => void calls.set(call.sessionId, call))),
      ),
    /** Ends only the call with this id; an old client's stop never ends a newer call. */
    stop: (sessionId: DotCallSessionId) =>
      Effect.suspend(() => {
        const call = calls.get(sessionId);
        return call === undefined ? Effect.void : end(call);
      }),
    get: (sessionId: DotCallSessionId): DotCall | undefined => calls.get(sessionId),
    stopAll: Effect.suspend(() => Effect.forEach([...calls.values()], end, { discard: true })),
  };
});
