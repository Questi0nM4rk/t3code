import { type DotRing, DotError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { voiceContextLine } from "./dotRelay.ts";

/** A waiting ring; an approval ring keeps the requests whose end stops it. */
export interface WaitingRing extends DotRing {
  /** Empty for a call; for an approval, every request of the thread still waiting. */
  readonly requestIds: ReadonlyArray<string>;
}

/** Says a line of context to the live call's voice. */
type VoiceContext = (line: string) => Effect.Effect<void>;

const publicRing = ({ id, threadId, title, message }: WaitingRing): DotRing => ({
  id,
  threadId,
  title,
  message,
});

const isApproval = (ring: WaitingRing) => ring.message === null;

/** The one message the Dot thread gets when the owner picks up while rings wait. */
export function pickUpRequest(rings: ReadonlyArray<DotRing>): string {
  const lines = rings.map(
    (ring) =>
      `- "${ring.title}" (thread ${ring.threadId}): ${ring.message ?? "waits for the owner's approval."}`,
  );
  return [
    "The owner picked up because these threads called:",
    ...lines,
    "Read what you need from them and give him a short spoken report: which thread, and what it wants from him.",
  ].join("\n");
}

/**
 * The rings that wait for the owner, kept in memory: a restart loses them. One per thread, the
 * newest replacing the older. While a call is live, a call from a thread reaches the voice as
 * context instead; an approval still rings, so the orb shows it after the call if it still waits.
 */
export const makeDotRingQueue = Effect.fn("makeDotRingQueue")(function* (
  newId: Effect.Effect<string>,
) {
  const rings = yield* SubscriptionRef.make<ReadonlyArray<WaitingRing>>([]);
  // Read and set only inside a `modify` of `rings`, whose lock makes a call's snapshot and its
  // voice one step: no ring falls between them.
  let voice: VoiceContext | null = null;

  const replace = (waiting: ReadonlyArray<WaitingRing>, ring: WaitingRing) => [
    ...waiting.filter((other) => other.threadId !== ring.threadId),
    ring,
  ];

  return {
    /** `t3_dot_call` from a thread; the Dot's own thread is refused. */
    call: Effect.fn("DotRingQueue.call")(function* (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly message: string;
      readonly dotThreadId: ThreadId | undefined;
    }) {
      if (input.threadId === input.dotThreadId) {
        return yield* new DotError({ reason: "dot-rings-itself" });
      }
      const id = yield* newId;
      const live = yield* SubscriptionRef.modify(rings, (waiting) =>
        voice !== null
          ? [voice, waiting]
          : [
              null,
              replace(waiting, {
                id,
                threadId: input.threadId,
                title: input.title,
                message: input.message,
                requestIds: [],
              }),
            ],
      );
      if (live === null) return "ringing" as const;
      yield* live(voiceContextLine({ calling: input.message }, input.title));
      return "in-call" as const;
    }),
    /**
     * A thread's request started waiting for the owner. A thread already ringing for an approval
     * keeps its ring, so a repeated update never announces it twice.
     */
    approvalPending: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly requestId: string;
    }) =>
      newId.pipe(
        Effect.flatMap((id) =>
          SubscriptionRef.update(rings, (waiting) => {
            const current = waiting.find((ring) => ring.threadId === input.threadId);
            if (current !== undefined && isApproval(current)) {
              if (current.requestIds.includes(input.requestId)) return waiting;
              return waiting.map((ring) =>
                ring === current
                  ? { ...ring, requestIds: [...ring.requestIds, input.requestId] }
                  : ring,
              );
            }
            return replace(waiting, {
              id,
              threadId: input.threadId,
              title: input.title,
              message: null,
              requestIds: [input.requestId],
            });
          }),
        ),
      ),
    /** The request no longer waits; the thread's approval ring stops with its last request. */
    approvalSettled: (threadId: ThreadId, requestId: string) =>
      SubscriptionRef.update(rings, (waiting) =>
        waiting.flatMap((ring) => {
          if (ring.threadId !== threadId || !ring.requestIds.includes(requestId)) return [ring];
          const requestIds = ring.requestIds.filter((id) => id !== requestId);
          return requestIds.length === 0 ? [] : [{ ...ring, requestIds }];
        }),
      ),
    /** A deleted or archived thread wants nothing any more. */
    threadGone: (threadId: ThreadId) =>
      SubscriptionRef.update(rings, (waiting) =>
        waiting.filter((ring) => ring.threadId !== threadId),
      ),
    /**
     * The rings a pick-up reported stop. A newer ring from the same thread keeps ringing, and so
     * does an approval ring for its requests that began after the report.
     */
    delivered: (reported: ReadonlyArray<WaitingRing>) =>
      SubscriptionRef.update(rings, (waiting) =>
        waiting.flatMap((ring) => {
          const told = reported.find((other) => other.id === ring.id);
          if (told === undefined) return [ring];
          const requestIds = ring.requestIds.filter((id) => !told.requestIds.includes(id));
          return requestIds.length === 0 ? [] : [{ ...ring, requestIds }];
        }),
      ),
    waiting: SubscriptionRef.get(rings).pipe(Effect.map((waiting) => waiting.map(publicRing))),
    /** The whole list on every change, starting with the current one. */
    changes: SubscriptionRef.changes(rings).pipe(Stream.map((waiting) => waiting.map(publicRing))),
    /**
     * A call goes live: from now on calls reach its voice. Returns the rings waiting at that moment
     * and the effect that ends the routing, unless a newer call took over.
     */
    beginCall: (context: VoiceContext) =>
      SubscriptionRef.modify(rings, (waiting) => {
        voice = context;
        const end = Effect.sync(() => {
          if (voice === context) voice = null;
        });
        return [{ waiting, end }, waiting];
      }),
  };
});

export type DotRingQueue = Effect.Success<ReturnType<typeof makeDotRingQueue>>;
