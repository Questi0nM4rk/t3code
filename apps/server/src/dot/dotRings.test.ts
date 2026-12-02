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

  it.effect("in a live call, tells the voice of a call but still records an approval", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.call({ threadId: build, title: "Build", message: "Waiting.", dotThreadId: dot });
      const handed: Array<string> = [];
      const call = yield* rings.beginCall((ring) =>
        Effect.sync(() => void handed.push(`${ring.title}: ${ring.message}`)),
      );

      const inCall = yield* rings.call({
        threadId: docs,
        title: "Docs",
        message: "Tests pass.",
        dotThreadId: dot,
      });
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      // Codex repeats the pending update; the call is told once.
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      yield* call.end;
      const afterCall = yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Deployed.",
        dotThreadId: dot,
      });

      expect(call.waiting.map((ring) => ring.message)).toEqual(["Waiting."]);
      expect(inCall).toBe("in-call");
      expect(handed).toEqual(["Docs: Tests pass.", "Build: null"]);
      expect(afterCall).toBe("ringing");
      // A ring the call never reported as spoken is still queued after it.
      expect((yield* rings.waiting).map((ring) => [ring.title, ring.message])).toEqual([
        ["Docs", "Tests pass."],
        ["Build", "Deployed."],
      ]);
    }),
  );

  it.effect("keeps one approval ring while any of the thread's requests waits", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      // Codex repeats the pending update; the ring and its id stay, so nothing is announced twice.
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-2" });
      const before = yield* rings.waiting;

      yield* rings.approvalSettled(build, "req-1");
      const afterOne = yield* rings.waiting;
      yield* rings.approvalSettled(build, "req-2");

      expect(before).toEqual([{ id: "ring-0", threadId: build, title: "Build", message: null }]);
      expect(afterOne).toEqual(before);
      expect(yield* rings.waiting).toEqual([]);
    }),
  );

  it.effect("keeps an approval ring for a request that began after the report", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      const call = yield* rings.beginCall(() => Effect.void);
      // A second request of the same thread starts while the Dot reports the first.
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-2" });

      yield* rings.delivered(call.waiting);
      const afterReport = yield* rings.waiting;
      yield* rings.approvalSettled(build, "req-2");

      expect(afterReport.map((ring) => ring.title)).toEqual(["Build"]);
      expect(yield* rings.waiting).toEqual([]);
    }),
  );

  it.effect("drops the ring of a thread that is gone", () =>
    Effect.gen(function* () {
      const rings = yield* queue;
      yield* rings.approvalPending({ threadId: build, title: "Build", requestId: "req-1" });
      yield* rings.call({ threadId: docs, title: "Docs", message: "Ready.", dotThreadId: dot });

      yield* rings.threadGone(build);

      expect((yield* rings.waiting).map((ring) => ring.title)).toEqual(["Docs"]);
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
      const { waiting: reported, end } = yield* rings.beginCall(() => Effect.void);
      yield* end;
      // The thread calls again while the report runs.
      yield* rings.call({
        threadId: build,
        title: "Build",
        message: "Deployed.",
        dotThreadId: dot,
      });

      yield* rings.delivered(reported);

      expect((yield* rings.waiting).map((ring) => ring.message)).toEqual(["Deployed."]);
    }),
  );
});

describe("pickUpRequest", () => {
  it("names each thread, its id and what it wants", () => {
    expect(
      pickUpRequest(
        [
          { id: "ring-0", threadId: build, title: "Build", message: "Tests pass; merge?" },
          { id: "ring-1", threadId: docs, title: "Docs", message: null },
        ],
        false,
      ),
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
