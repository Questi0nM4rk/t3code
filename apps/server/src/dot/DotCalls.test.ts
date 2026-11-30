import { describe, expect, it } from "@effect/vitest";
import { DotCallSessionId, type DotCallEvent } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import { makeDotCalls } from "./DotCalls.ts";

const openCall = Effect.fn(function* (id: string) {
  const closed = yield* Ref.make(false);
  const scope = yield* Scope.make();
  yield* Scope.addFinalizer(scope, Ref.set(closed, true));
  const events = yield* Queue.unbounded<DotCallEvent, Cause.Done>();
  return { call: { sessionId: DotCallSessionId.make(id), scope, events }, closed };
});

describe("DotCalls", () => {
  it.effect("a stop with another session id closes nothing", () =>
    Effect.gen(function* () {
      const calls = yield* makeDotCalls;
      const live = yield* openCall("live");
      yield* calls.replace(live.call);

      yield* calls.stop(DotCallSessionId.make("stale"));

      expect(yield* Ref.get(live.closed)).toBe(false);
      expect(calls.get(live.call.sessionId)).toBe(live.call);
    }),
  );

  it.effect("a stop with the call's id closes it", () =>
    Effect.gen(function* () {
      const calls = yield* makeDotCalls;
      const live = yield* openCall("live");
      yield* calls.replace(live.call);

      yield* calls.stop(live.call.sessionId);

      expect(yield* Ref.get(live.closed)).toBe(true);
      expect(calls.get(live.call.sessionId)).toBeUndefined();
    }),
  );

  it.effect("a new call ends the one before it", () =>
    Effect.gen(function* () {
      const calls = yield* makeDotCalls;
      const first = yield* openCall("first");
      const second = yield* openCall("second");
      yield* calls.replace(first.call);

      yield* calls.replace(second.call);

      expect(yield* Ref.get(first.closed)).toBe(true);
      expect(yield* Ref.get(second.closed)).toBe(false);
    }),
  );
});
