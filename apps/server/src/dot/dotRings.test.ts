import { describe, expect, it } from "@effect/vitest";
import { DotId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { type DotRingQueue, makeDotRingQueue, pickUpRequest, runRingReports } from "./dotRings.ts";

const build = ThreadId.make("thread-build");
const docs = ThreadId.make("thread-docs");
const dot = ThreadId.make("thread-dot");
const jeff = ThreadId.make("thread-jeff");
const dotX = DotId.make("dot-x");
const dotY = DotId.make("dot-y");

const queue = Effect.sync(() => {
  let next = 0;
  return Effect.sync(() => `ring-${next++}`);
}).pipe(Effect.flatMap(makeDotRingQueue));

const ring = (threadId: ThreadId, title: string, message: string, dotId: DotId = dotX) => ({
  dotId,
  threadId,
  title,
  message,
  dotThreadIds: [dot, jeff],
});

describe("makeDotRingQueue", () => {
  it.effect("keeps one ring per thread, the newest", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call(ring(build, "Build", "Tests pass."));
      yield* rings.call(ring(docs, "Docs", "Ready."));
      yield* rings.call(ring(build, "Build", "Deployed."));

      expect(yield* rings.waiting).toEqual([
        { id: "ring-1", dotId: dotX, threadId: docs, title: "Docs", message: "Ready." },
        { id: "ring-2", dotId: dotX, threadId: build, title: "Build", message: "Deployed." },
      ]);
    }),
  );

  it.effect("keeps a thread's rings to two Dots apart, each the newest for its Dot", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call(ring(build, "Build", "Tests pass.", dotX));
      yield* rings.call(ring(build, "Build", "Merge?", dotY));
      yield* rings.call(ring(build, "Build", "Deployed.", dotX));

      expect((yield* rings.waiting).map((waiting) => [waiting.dotId, waiting.message])).toEqual([
        [dotY, "Merge?"],
        [dotX, "Deployed."],
      ]);
    }),
  );

  it.effect("refuses a call from any Dot's own thread", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      const fromDot = yield* rings.call(ring(dot, "Dot", "Hello.", dotY)).pipe(Effect.flip);
      const fromJeff = yield* rings.call(ring(jeff, "Jeff", "Hello.", dotX)).pipe(Effect.flip);

      expect([fromDot.reason, fromJeff.reason]).toEqual(["dot-rings-itself", "dot-rings-itself"]);
      expect(yield* rings.waiting).toEqual([]);
    }),
  );

  it.effect("in a live call, a call is queued and answered in-call", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      const end = yield* rings.beginCall(dotX);
      const inCall = yield* rings.call(ring(docs, "Docs", "Tests pass."));
      yield* end;
      const afterCall = yield* rings.call(ring(build, "Build", "Deployed."));

      expect(inCall).toBe("in-call");
      expect(afterCall).toBe("ringing");
      // A ring the call never reported as spoken is still queued after it.
      expect((yield* rings.waiting).map((waiting) => waiting.title)).toEqual(["Docs", "Build"]);
    }),
  );

  it.effect("answers in-call only for the Dot in the call", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      const end = yield* rings.beginCall(dotY);
      const toX = yield* rings.call(ring(docs, "Docs", "Ready.", dotX));
      const toY = yield* rings.call(ring(build, "Build", "Deployed.", dotY));
      const listed = [yield* rings.inCall(dotX), yield* rings.inCall(dotY)];
      yield* end;

      expect([toX, toY]).toEqual(["ringing", "in-call"]);
      expect(listed).toEqual([false, true]);
      expect(yield* rings.inCall(dotY)).toBe(false);
    }),
  );

  it.effect("clears only the rings a report told", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call(ring(build, "Build", "Tests pass."));
      const reported = yield* rings.waiting;
      // The thread calls again while the report runs.
      yield* rings.call(ring(build, "Build", "Deployed."));

      yield* rings.delivered(reported);

      expect((yield* rings.waiting).map((waiting) => waiting.message)).toEqual(["Deployed."]);
    }),
  );

  it.effect("drops a deleted Dot's rings and keeps the others", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call(ring(build, "Build", "Tests pass.", dotX));
      yield* rings.call(ring(docs, "Docs", "Ready.", dotY));

      yield* rings.drop(dotX);

      expect((yield* rings.waiting).map((waiting) => waiting.title)).toEqual(["Docs"]);
    }),
  );
});

describe("pickUpRequest", () => {
  it("names each thread, its id and what it wants", () => {
    expect(
      pickUpRequest(
        [
          {
            id: "ring-0",
            dotId: dotX,
            threadId: build,
            title: "Build",
            message: "Tests pass; merge?",
          },
          { id: "ring-1", dotId: dotX, threadId: docs, title: "Docs", message: "Need a name." },
        ],
        false,
      ),
    ).toBe(
      [
        "The owner picked up because these threads called:",
        '- "Build" (thread thread-build): Tests pass; merge?',
        '- "Docs" (thread thread-docs): Need a name.',
        "Read what you need from them and give the owner a short spoken report: which thread, and what it wants from them.",
      ].join("\n"),
    );
  });
});

describe("runRingReports", () => {
  /**
   * Runs the loop of a call with `dotId` (X unless named) with steps that record each report; the
   * first report waits for `gate.ask`.
   */
  const harness = (dotId: DotId = dotX, existing?: DotRingQueue) =>
    Effect.gen(function* () {
      const rings = existing ?? (yield* queue);
      const asked: Array<{
        readonly round: number;
        readonly pickUp: boolean;
        readonly lines: string;
      }> = [];
      const told: Array<string> = [];
      const gate = { ask: yield* Deferred.make<void>(), spoken: true };
      const loop = yield* runRingReports(rings, dotId, {
        ask: (batch, { round, pickUp }) =>
          Effect.gen(function* () {
            asked.push({ round, pickUp, lines: batch.map((waiting) => waiting.title).join(",") });
            if (round === 1) yield* Deferred.await(gate.ask);
            return `answer ${round}`;
          }),
        tell: (answer) =>
          Effect.sync(() => {
            told.push(answer);
            return gate.spoken;
          }),
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const finish = Effect.gen(function* () {
        yield* Deferred.succeed(gate.ask, undefined);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(loop);
      });
      return { rings, asked, told, gate, finish };
    });

  it.effect("reports two rings close together one after the other, each once", () =>
    Effect.gen(function* () {
      const { rings, asked, told, finish } = yield* harness();
      yield* rings.call(ring(build, "Build", "Tests pass."));
      yield* Effect.yieldNow;
      yield* rings.call(ring(docs, "Docs", "Ready."));
      // The first report is still with the Dot: the second ring has asked for nothing yet.
      expect(asked.map(({ round }) => round)).toEqual([1]);
      yield* finish;

      expect(asked.map(({ round, lines }) => [round, lines])).toEqual([
        [1, "Build"],
        [2, "Docs"],
      ]);
      expect(told).toEqual(["answer 1", "answer 2"]);
      expect(yield* rings.waiting).toEqual([]);
    }),
  );

  it.effect("a pick-up of X reports only X's rings and leaves Y's waiting", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call(ring(build, "Build", "Tests pass.", dotY));
      yield* rings.call(ring(docs, "Docs", "Ready.", dotX));
      const { asked, told, finish } = yield* harness(dotX, rings);
      yield* Effect.yieldNow;
      // In the call, a new ring to Y is not reported; one to X is.
      yield* rings.call(ring(ThreadId.make("thread-mail"), "Mail", "Sent.", dotY));
      yield* rings.call(ring(ThreadId.make("thread-ci"), "CI", "Green.", dotX));
      yield* finish;

      expect(asked.map(({ round, pickUp, lines }) => [round, pickUp, lines])).toEqual([
        [1, true, "Docs"],
        [2, false, "CI"],
      ]);
      expect(told).toEqual(["answer 1", "answer 2"]);
      expect((yield* rings.waiting).map((waiting) => [waiting.dotId, waiting.title])).toEqual([
        [dotY, "Build"],
        [dotY, "Mail"],
      ]);
    }),
  );

  it.effect("does not tell the voice of a ring a newer call replaced while the report ran", () =>
    Effect.gen(function* () {
      const { rings, asked, told, finish } = yield* harness();
      yield* rings.call(ring(build, "Build", "Tests pass."));
      yield* Effect.yieldNow;
      yield* rings.call(ring(build, "Build", "Deployed."));
      yield* finish;

      // The first answer is for a ring that is gone; only the newer ring is told.
      expect(asked.map(({ round }) => round)).toEqual([1, 2]);
      expect(told).toEqual(["answer 2"]);
    }),
  );

  it.effect("keeps a reported ring queued when the voice did not say it, and reports it once", () =>
    Effect.gen(function* () {
      const { rings, asked, gate, finish } = yield* harness();
      gate.spoken = false;
      yield* rings.call(ring(build, "Build", "Tests pass."));
      yield* Effect.yieldNow;
      yield* finish;

      expect(asked).toHaveLength(1);
      expect((yield* rings.waiting).map((waiting) => waiting.title)).toEqual(["Build"]);
    }),
  );
});
