import { describe, expect, it } from "@effect/vitest";
import { DotCallSessionId, DotId, type DotCallEvent } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import { makeDotCalls, runCallSetup, trackRelay } from "./DotCalls.ts";

const openCall = Effect.fn(function* (id: string, onClose: Effect.Effect<void> = Effect.void) {
  const closed = yield* Ref.make(false);
  const scope = yield* Scope.make();
  yield* Scope.addFinalizer(scope, onClose.pipe(Effect.andThen(Ref.set(closed, true))));
  const events = yield* Queue.unbounded<DotCallEvent, Cause.Done>();
  return {
    call: {
      sessionId: DotCallSessionId.make(id),
      dotId: DotId.make("dot"),
      hangUp: Effect.succeed("hanging-up" as const),
      scope,
      events,
    },
    closed,
  };
});

describe("makeDotCalls", () => {
  it.effect("a stop with another session id closes nothing", () =>
    Effect.gen(function* () {
      const calls = yield* makeDotCalls;
      const live = yield* openCall("live");
      yield* calls.begin(live.call);

      yield* calls.stop(DotCallSessionId.make("stale"));

      expect(yield* Ref.get(live.closed)).toBe(false);
      expect(calls.get(live.call.sessionId)).toBe(live.call);
    }),
  );

  it.effect("a stop with the call's id closes it", () =>
    Effect.gen(function* () {
      const calls = yield* makeDotCalls;
      const live = yield* openCall("live");
      yield* calls.begin(live.call);

      yield* calls.stop(live.call.sessionId);

      expect(yield* Ref.get(live.closed)).toBe(true);
      expect(calls.get(live.call.sessionId)).toBeUndefined();
    }),
  );

  it.effect("the newest start holds the slot while an older call is still closing", () =>
    Effect.gen(function* () {
      const calls = yield* makeDotCalls;
      const release = yield* Deferred.make<void>();
      const first = yield* openCall("first", Deferred.await(release));
      const second = yield* openCall("second");
      const third = yield* openCall("third");
      yield* calls.begin(first.call);

      // The second start waits on the first call's slow close; the third starts meanwhile.
      const secondStart = yield* Effect.forkChild(calls.begin(second.call), {
        startImmediately: true,
      });
      const thirdStart = yield* Effect.forkChild(calls.begin(third.call), {
        startImmediately: true,
      });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(secondStart);
      yield* Fiber.join(thirdStart);

      expect(calls.get(third.call.sessionId)).toBe(third.call);
      expect(calls.get(second.call.sessionId)).toBeUndefined();
      expect(yield* Ref.get(first.closed)).toBe(true);
      expect(yield* Ref.get(second.closed)).toBe(true);
      expect(yield* Ref.get(third.closed)).toBe(false);
    }),
  );
});

describe("runCallSetup", () => {
  it.effect("ends a setup that stalls anywhere before the deadline", () =>
    Effect.gen(function* () {
      const ended = yield* Ref.make(false);
      const setup = yield* Effect.forkChild(runCallSetup(Effect.never, Ref.set(ended, true)), {
        startImmediately: true,
      });

      yield* TestClock.adjust("30 seconds");
      const exit = yield* Fiber.await(setup);

      expect(Exit.isFailure(exit)).toBe(true);
      expect(JSON.stringify(exit)).toContain("no-answer");
      expect(yield* Ref.get(ended)).toBe(true);
    }),
  );

  it.effect("ends a setup whose caller went away", () =>
    Effect.gen(function* () {
      const ended = yield* Ref.make(false);
      const setup = yield* Effect.forkChild(runCallSetup(Effect.never, Ref.set(ended, true)), {
        startImmediately: true,
      });

      yield* Fiber.interrupt(setup);

      expect(yield* Ref.get(ended)).toBe(true);
    }),
  );

  it.effect("keeps a setup that answers", () =>
    Effect.gen(function* () {
      const ended = yield* Ref.make(false);
      const sdp = yield* runCallSetup(Effect.succeed("v=0\r\n"), Ref.set(ended, true));

      expect(sdp).toBe("v=0\r\n");
      expect(yield* Ref.get(ended)).toBe(false);
    }),
  );
});

describe("trackRelay", () => {
  it.effect("says the relay is done when Codex cancels the tool call", () =>
    Effect.gen(function* () {
      const events: Array<DotCallEvent> = [];
      const emit = (event: DotCallEvent) => Effect.sync(() => void events.push(event));
      const working = yield* Deferred.make<void>();
      const relay = yield* Effect.forkChild(
        trackRelay(
          emit,
          "call-1",
          { text: "status?", effort: "low" },
          Deferred.succeed(working, undefined).pipe(Effect.andThen(Effect.never)),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(working);

      yield* Fiber.interrupt(relay);

      expect(events).toEqual([
        { type: "relay.started", callId: "call-1", text: "status?", effort: "low" },
        { type: "relay.done", callId: "call-1" },
      ]);
    }),
  );
});
