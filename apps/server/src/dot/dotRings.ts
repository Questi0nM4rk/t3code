import { type DotRing, DotError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** The message the Dot thread gets when rings are reported: at a pick-up, or during a call. */
export function pickUpRequest(rings: ReadonlyArray<DotRing>, inCall: boolean): string {
  const lines = rings.map((ring) => `- "${ring.title}" (thread ${ring.threadId}): ${ring.message}`);
  return [
    inCall
      ? "The owner is in a voice call with you, and these threads called him:"
      : "The owner picked up because these threads called:",
    ...lines,
    "Read what you need from them and give him a short spoken report: which thread, and what it wants from him.",
  ].join("\n");
}

/**
 * The rings that wait for the owner, kept in memory: a restart loses them. Only `t3_dot_call`
 * rings. One per thread, the newest replacing the older. While a call is live, `call` answers
 * `in-call`; the call's report loop reads the rings and tells the owner, and a ring stays until
 * its report was spoken.
 */
export const makeDotRingQueue = Effect.fn("makeDotRingQueue")(function* (
  newId: Effect.Effect<string>,
) {
  const rings = yield* SubscriptionRef.make<ReadonlyArray<DotRing>>([]);
  let live: object | null = null;

  return {
    /** `t3_dot_call` from a thread; a Dot's own thread is refused. */
    call: Effect.fn("DotRingQueue.call")(function* (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly message: string;
      readonly dotThreadIds: ReadonlyArray<ThreadId>;
    }) {
      if (input.dotThreadIds.includes(input.threadId)) {
        return yield* new DotError({ reason: "dot-rings-itself" });
      }
      const ring: DotRing = {
        id: yield* newId,
        threadId: input.threadId,
        title: input.title,
        message: input.message,
      };
      yield* SubscriptionRef.update(rings, (waiting) => [
        ...waiting.filter((other) => other.threadId !== ring.threadId),
        ring,
      ]);
      return live === null ? ("ringing" as const) : ("in-call" as const);
    }),
    /** The rings a report told the owner stop. A newer ring from the same thread keeps ringing. */
    delivered: (reported: ReadonlyArray<DotRing>) =>
      SubscriptionRef.update(rings, (waiting) =>
        waiting.filter((ring) => !reported.some((told) => told.id === ring.id)),
      ),
    waiting: SubscriptionRef.get(rings),
    /** The whole list on every change, starting with the current one. */
    changes: SubscriptionRef.changes(rings),
    /** A call goes live: `call` answers `in-call` until the returned effect ends it. */
    beginCall: Effect.sync(() => {
      const token = {};
      live = token;
      return Effect.sync(() => {
        if (live === token) live = null;
      });
    }),
  };
});

export type DotRingQueue = Effect.Success<ReturnType<typeof makeDotRingQueue>>;

export interface RingReportSteps {
  /** The Dot's answer to one report sent into its thread, or null when it gave none. */
  readonly ask: (
    batch: ReadonlyArray<DotRing>,
    report: { readonly round: number; readonly pickUp: boolean },
  ) => Effect.Effect<string | null>;
  /** Hands the answer to the voice; true when the voice spoke it. */
  readonly tell: (answer: string, report: { readonly pickUp: boolean }) => Effect.Effect<boolean>;
}

/**
 * One call's reports, one at a time: each round reports every ring not yet reported, drops those
 * that left the queue meanwhile, and clears only the rings the voice spoke. A ring heard by no
 * one stays queued and is not reported again in this call; one the Dot gave no answer for is
 * tried again on the next change. The first round is the pick-up.
 */
export const runRingReports = Effect.fn("runRingReports")(function* (
  queue: DotRingQueue,
  steps: RingReportSteps,
) {
  const reported = new Set<string>();
  let round = 0;
  let pickUp = true;
  yield* Stream.runForEach(queue.changes, () =>
    Effect.gen(function* () {
      const first = pickUp;
      pickUp = false;
      const batch = (yield* queue.waiting).filter((ring) => !reported.has(ring.id));
      if (batch.length === 0) return;
      for (const ring of batch) reported.add(ring.id);
      round += 1;
      const answer = yield* steps.ask(batch, { round, pickUp: first });
      // No answer: the rings are reported again the next time the queue changes.
      if (answer === null) {
        for (const ring of batch) reported.delete(ring.id);
        return;
      }
      const rings = (yield* queue.waiting).filter((ring) =>
        batch.some((told) => told.id === ring.id),
      );
      if (rings.length === 0) return;
      if (yield* steps.tell(answer, { pickUp: first })) yield* queue.delivered(rings);
    }),
  );
});
