import { type DotCallEvent, type DotCallSessionId, DotError, type DotId } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";

import type { DotRelayRequest } from "./dotRelay.ts";

/** From spawning Codex to its SDP answer; a stall anywhere in setup ends the attempt. */
const CALL_SETUP_TIMEOUT = "30 seconds";
/** A relay still running after this gets one more spoken line, so the call never sounds dead. */
const STILL_WORKING_AFTER = "8 seconds";

export interface DotCall {
  readonly sessionId: DotCallSessionId;
  /** The Dot called. */
  readonly dotId: DotId;
  /**
   * Ends the call as the voice's `hang_up` does, only when the owner's last spoken words end it
   * (`not-asked` otherwise). The first end of a call wins: `already-ending` when an end was
   * already claimed.
   */
  readonly hangUp: Effect.Effect<"hanging-up" | "already-ending" | "not-asked">;
  /** Owns the Codex app-server and everything the call started; closing it ends the call. */
  readonly scope: Scope.Closeable;
  readonly events: Queue.Queue<DotCallEvent, Cause.Done>;
}

/**
 * The Dot's one call. A start takes the slot before its setup, in one synchronous step, so the
 * newest start wins and a slower older setup cannot replace it; the call it displaced closes after.
 */
export const makeDotCalls = Effect.sync(() => {
  let current: DotCall | null = null;

  const close = (call: DotCall) => Scope.close(call.scope, Exit.void);

  return {
    begin: (call: DotCall) =>
      Effect.suspend(() => {
        const displaced = current;
        current = call;
        return displaced === null ? Effect.void : close(displaced);
      }),
    /** Ends only the call with this id; an old client's stop never ends a newer call. */
    stop: (sessionId: DotCallSessionId) =>
      Effect.suspend(() => {
        const call = current;
        if (call === null || call.sessionId !== sessionId) return Effect.void;
        current = null;
        return close(call);
      }),
    /** Ends the call to this Dot, if one runs. */
    stopDot: (dotId: DotId) =>
      Effect.suspend(() => {
        const call = current;
        if (call === null || call.dotId !== dotId) return Effect.void;
        current = null;
        return close(call);
      }),
    get: (sessionId: DotCallSessionId): DotCall | undefined =>
      current?.sessionId === sessionId ? current : undefined,
    stopAll: Effect.suspend(() => {
      const call = current;
      current = null;
      return call === null ? Effect.void : close(call);
    }),
  };
});

/** Runs a call's setup under one deadline; on failure, timeout or interruption, `end` runs. */
export const runCallSetup = <A, E, R>(setup: Effect.Effect<A, E, R>, end: Effect.Effect<void>) =>
  setup.pipe(
    Effect.timeoutOrElse({
      duration: CALL_SETUP_TIMEOUT,
      orElse: () => Effect.fail(new DotError({ reason: "no-answer" })),
    }),
    Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : end)),
  );

/**
 * Brackets one relay with its started and done events. Codex can cancel the tool call mid-run,
 * which interrupts it, so done comes from a finalizer.
 */
export const trackRelay = <A, E, R>(
  emit: (event: DotCallEvent) => Effect.Effect<void>,
  callId: string,
  request: DotRelayRequest,
  work: Effect.Effect<A, E, R>,
) =>
  emit({ type: "relay.started", callId, ...request }).pipe(
    Effect.andThen(work),
    Effect.ensuring(emit({ type: "relay.done", callId })),
  );

/**
 * Says one more short line when the work still runs after a while, so the call never sounds dead.
 * The line claims nothing about what the work did.
 */
export const sayWhileSlow = <A, E, R>(
  say: (text: string) => Effect.Effect<void>,
  line: string,
  work: Effect.Effect<A, E, R>,
) =>
  Effect.forkChild(say(line).pipe(Effect.delay(STILL_WORKING_AFTER))).pipe(
    Effect.flatMap((still) => work.pipe(Effect.ensuring(Fiber.interrupt(still)))),
  );
