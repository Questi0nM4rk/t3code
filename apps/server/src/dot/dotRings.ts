import { type DotRing, DotError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** A waiting ring; an approval ring keeps the requests whose end stops it. */
export interface WaitingRing extends DotRing {
  /** Empty for a call; for an approval, every request of the thread still waiting. */
  readonly requestIds: ReadonlyArray<string>;
}

/** Takes a ring that arrived while a call is live; it must not wait on Codex. */
type LiveRing = (ring: WaitingRing) => Effect.Effect<void>;

const publicRing = ({ id, threadId, title, message }: WaitingRing): DotRing => ({
  id,
  threadId,
  title,
  message,
});

const isApproval = (ring: WaitingRing) => ring.message === null;

/** The message the Dot thread gets when rings are reported: at a pick-up, or during a call. */
export function pickUpRequest(rings: ReadonlyArray<DotRing>, inCall: boolean): string {
  const lines = rings.map(
    (ring) =>
      `- "${ring.title}" (thread ${ring.threadId}): ${ring.message ?? "waits for the owner's approval."}`,
  );
  return [
    inCall
      ? "The owner is in a voice call with you, and these threads called him:"
      : "The owner picked up because these threads called:",
    ...lines,
    "Read what you need from them and give him a short spoken report: which thread, and what it wants from him.",
  ].join("\n");
}

/**
 * The rings that wait for the owner, kept in memory: a restart loses them. One per thread, the
 * newest replacing the older. While a call is live, every new ring is also handed to the call,
 * which reports it to the owner; the ring stays until that report was spoken.
 */
export const makeDotRingQueue = Effect.fn("makeDotRingQueue")(function* (
  newId: Effect.Effect<string>,
) {
  const rings = yield* SubscriptionRef.make<ReadonlyArray<WaitingRing>>([]);
  // Read and set only inside a `modify` of `rings`, whose lock makes a ring's store and its
  // routing to the live call one step: no ring falls between a call's snapshot and its routing.
  let live: LiveRing | null = null;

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
      const ring: WaitingRing = {
        id: yield* newId,
        threadId: input.threadId,
        title: input.title,
        message: input.message,
        requestIds: [],
      };
      const route = yield* SubscriptionRef.modify(rings, (waiting) => [
        live,
        replace(waiting, ring),
      ]);
      if (route === null) return "ringing" as const;
      yield* route(ring);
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
          SubscriptionRef.modify(
            rings,
            (waiting): [Effect.Effect<void>, ReadonlyArray<WaitingRing>] => {
              const route = (ring: WaitingRing) => (live === null ? Effect.void : live(ring));
              const current = waiting.find((ring) => ring.threadId === input.threadId);
              if (current !== undefined && isApproval(current)) {
                if (current.requestIds.includes(input.requestId)) return [Effect.void, waiting];
                const grown = { ...current, requestIds: [...current.requestIds, input.requestId] };
                return [route(grown), waiting.map((ring) => (ring === current ? grown : ring))];
              }
              const ring: WaitingRing = {
                id,
                threadId: input.threadId,
                title: input.title,
                message: null,
                requestIds: [input.requestId],
              };
              return [route(ring), replace(waiting, ring)];
            },
          ),
        ),
        Effect.flatten,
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
     * A call goes live: from now on every new ring is also handed to it. Returns the rings waiting
     * at that moment and the effect that ends the routing, unless a newer call took over.
     */
    beginCall: (onRing: LiveRing) =>
      SubscriptionRef.modify(rings, (waiting) => {
        live = onRing;
        const end = Effect.sync(() => {
          if (live === onRing) live = null;
        });
        return [{ waiting, end }, waiting];
      }),
  };
});

export type DotRingQueue = Effect.Success<ReturnType<typeof makeDotRingQueue>>;
