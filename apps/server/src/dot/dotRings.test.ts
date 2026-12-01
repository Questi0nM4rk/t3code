import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeDotRingQueue, pickUpRequest } from "./dotRings.ts";

const build = ThreadId.make("thread-build");
const docs = ThreadId.make("thread-docs");
const dot = ThreadId.make("thread-dot");

const queue = Effect.sync(() => {
  let next = 0;
  return Effect.sync(() => `ring-${next++}`);
}).pipe(Effect.flatMap(makeDotRingQueue));

describe("makeDotRingQueue", () => {
  it.effect("keeps one ring per thread, the newest", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Tests pass.",
        dotThreadId: dot,
      });
      yield* rings.call({ threadId: docs, title: "Docs", message: "Ready.", dotThreadId: dot });
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });

      expect(yield* rings.waiting).toEqual([
        { id: "ring-1", threadId: docs, title: "Docs", message: "Ready." },
        { id: "ring-2", threadId: build, title: "Build", message: null },
      ]);
    }),
  );

  it.effect("stops an approval ring when its request ends, and only that ring", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      yield* rings.approvalPending({ threadId: docs, title: "Docs", requestId: "req-2" });
      yield* rings.call({
        threadId: docs,
        title: "Docs",
        message: "Need a name.",
        dotThreadId: dot,
      });

      yield* rings.approvalSettled(build, "req-1");
      // The docs thread called after its approval, so its call keeps ringing.
      yield* rings.approvalSettled(docs, "req-2");

      expect(yield* rings.waiting).toEqual([
        { id: "ring-2", threadId: docs, title: "Docs", message: "Need a name." },
      ]);
    }),
  );

  it.effect("refuses a call from the Dot's own thread", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      const refused = yield* rings
        .call({ threadId: dot, title: "Dot", message: "Hello.", dotThreadId: dot })
        .pipe(Effect.flip);

      expect(refused.reason).toBe("dot-rings-itself");
      expect(yield* rings.waiting).toEqual([]);
    }),
  );

  it.effect("tells a live call's voice instead of ringing, until that call ends", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      const told: Array<string> = [];
      const endCall = yield* rings.liveVoice((line) => Effect.sync(() => void told.push(line)));

      const inCall = yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Tests pass.",
        dotThreadId: dot,
      });
      yield* rings.approvalPending({ threadId: docs, title: "Docs", requestId: "req-1" });
      yield* endCall;
      const afterCall = yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Deployed.",
        dotThreadId: dot,
      });

      expect(inCall).toBe("in-call");
      expect(told).toEqual([
        'T3: Thread "Build" is calling the owner: "Tests pass." Mention it in a sentence at the next pause.',
      ]);
      expect(afterCall).toBe("ringing");
      expect((yield* rings.waiting).map((ring) => ring.message)).toEqual(["Deployed."]);
    }),
  );

  it.effect("clears only the rings a pick-up reported", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Tests pass.",
        dotThreadId: dot,
      });
      const reported = yield* rings.waiting;
      // The thread calls again while the report runs.
      yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Deployed.",
        dotThreadId: dot,
      });

      yield* rings.delivered(reported.map((ring) => ring.id));

      expect((yield* rings.waiting).map((ring) => ring.message)).toEqual(["Deployed."]);
    }),
  );
});

describe("pickUpRequest", () => {
  it("names each thread, its id and what it wants", () => {
    expect(
      pickUpRequest([
        { id: "ring-0", threadId: build, title: "Build", message: "Tests pass; merge?" },
        { id: "ring-1", threadId: docs, title: "Docs", message: null },
      ]),
    ).toBe(
      [
        "The owner picked up because these threads called:",
        '- "Build" (thread thread-build): Tests pass; merge?',
        '- "Docs" (thread thread-docs): waits for the owner\'s approval.',
        "Read what you need from them and give him a short spoken report: which thread, and what it wants from him.",
      ].join("\n"),
    );
  });
});
