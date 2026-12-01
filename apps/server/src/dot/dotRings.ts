import { type DotRing, DotError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { voiceContextLine } from "./dotRelay.ts";

/** A waiting ring, and for an approval the request whose end stops it. */
export interface WaitingRing extends DotRing {
  readonly requestId: string | null;
}

/** Says a line of context to the live call's voice. */
type VoiceContext = (line: string) => Effect.Effect<void>;

const publicRing = ({ id, threadId, title, message }: WaitingRing): DotRing => ({
  id,
  threadId,
  title,
  message,
});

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
 * context instead, and approvals reach it through the call's own thread news.
 */
export const makeDotRingQueue = Effect.fn("makeDotRingQueue")(function* (
  newId: Effect.Effect<string>,
) {
  const rings = yield* SubscriptionRef.make<ReadonlyArray<WaitingRing>>([]);
  let voice: VoiceContext | null = null;

  const put = (ring: Omit<WaitingRing, "id">) =>
    newId.pipe(
      Effect.flatMap((id) =>
        SubscriptionRef.update(rings, (waiting) => [
          ...waiting.filter((other) => other.threadId !== ring.threadId),
          { ...ring, id },
        ]),
      ),
    );

  return {
    /** `t3_dot_call` from a thread; the Dot's own thread is refused. */
    call: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly message: string;
      readonly dotThreadId: ThreadId | undefined;
    }) =>
      Effect.suspend(() => {
        if (input.threadId === input.dotThreadId) {
          return Effect.fail(new DotError({ reason: "dot-rings-itself" }));
        }
        const live = voice;
        if (live !== null) {
          return live(voiceContextLine({ calling: input.message }, input.title)).pipe(
            Effect.as("in-call" as const),
          );
        }
        return put({
          threadId: input.threadId,
          title: input.title,
          message: input.message,
          requestId: null,
        }).pipe(Effect.as("ringing" as const));
      }),
    /** A thread's request started waiting for the owner. */
    approvalPending: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly requestId: string;
    }) =>
      Effect.suspend(() =>
        voice !== null
          ? Effect.void
          : put({
              threadId: input.threadId,
              title: input.title,
              message: null,
              requestId: input.requestId,
            }),
      ),
    /** The request no longer waits; its ring stops, unless a newer ring replaced it already. */
    approvalSettled: (threadId: ThreadId, requestId: string) =>
      SubscriptionRef.update(rings, (waiting) =>
        waiting.filter((ring) => ring.threadId !== threadId || ring.requestId !== requestId),
      ),
    /** The rings a pick-up reported; a newer ring from the same thread keeps ringing. */
    delivered: (ids: ReadonlyArray<string>) =>
      SubscriptionRef.update(rings, (waiting) => waiting.filter((ring) => !ids.includes(ring.id))),
    waiting: SubscriptionRef.get(rings).pipe(Effect.map((waiting) => waiting.map(publicRing))),
    /** The whole list on every change, starting with the current one. */
    changes: SubscriptionRef.changes(rings).pipe(Stream.map((waiting) => waiting.map(publicRing))),
    /** Routes calls to a live call's voice; the returned effect undoes it, unless a newer call took over. */
    liveVoice: (context: VoiceContext) =>
      Effect.sync(() => {
        voice = context;
        return Effect.sync(() => {
          if (voice === context) voice = null;
        });
      }),
  };
});

export type DotRingQueue = Effect.Success<ReturnType<typeof makeDotRingQueue>>;
