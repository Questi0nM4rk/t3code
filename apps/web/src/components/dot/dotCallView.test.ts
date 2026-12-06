import { type DotCallEvent, DotId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { EMPTY_DOT_CALL_VIEW, lastCallLine, reduceDotCallView } from "./dotCallView";

const play = (events: ReadonlyArray<DotCallEvent>) =>
  events.reduce(reduceDotCallView, EMPTY_DOT_CALL_VIEW);

describe("reduceDotCallView", () => {
  it("joins deltas into one caption until its done replaces it", () => {
    const view = play([
      { type: "transcript.delta", role: "user", delta: "Which threads " },
      { type: "transcript.delta", role: "user", delta: "wait?" },
    ]);
    expect(view.captions).toEqual([{ role: "user", text: "Which threads wait?", final: false }]);

    const done = reduceDotCallView(view, {
      type: "transcript.done",
      role: "user",
      text: "Which threads wait for me?",
    });
    expect(done.captions).toEqual([
      { role: "user", text: "Which threads wait for me?", final: true },
    ]);
  });

  it("starts a new caption when the speaker changes or the last one is final", () => {
    const view = play([
      { type: "transcript.done", role: "user", text: "Status?" },
      { type: "transcript.delta", role: "assistant", delta: "Two " },
      { type: "transcript.delta", role: "assistant", delta: "wait." },
      { type: "transcript.done", role: "assistant", text: "Two wait." },
      { type: "transcript.delta", role: "assistant", delta: "Anything else?" },
    ]);
    expect(view.captions.map((caption) => caption.text)).toEqual([
      "Status?",
      "Two wait.",
      "Anything else?",
    ]);
  });

  it("keeps the voice's words when it answers before the user's words are final", () => {
    const view = play([
      { type: "transcript.delta", role: "user", delta: "Which threads?" },
      { type: "transcript.delta", role: "assistant", delta: "I'll take" },
      { type: "transcript.done", role: "user", text: "Which threads are there?" },
      { type: "transcript.delta", role: "assistant", delta: " a look." },
    ]);
    expect(view.captions).toEqual([
      { role: "user", text: "Which threads are there?", final: true },
      { role: "assistant", text: "I'll take a look.", final: false },
    ]);
  });

  it("is working between relay start and done", () => {
    const started = play([{ type: "relay.started", callId: "a", text: "Status?", effort: "low" }]);
    expect(started.working).toEqual([{ callId: "a", text: "Status?" }]);
    expect(reduceDotCallView(started, { type: "relay.done", callId: "a" }).working).toEqual([]);
  });

  it("keeps working while an overlapping relay is still running", () => {
    const view = play([
      { type: "relay.started", callId: "a", text: "Status?", effort: "low" },
      { type: "relay.started", callId: "b", text: "And hook-kit?", effort: "low" },
      { type: "relay.done", callId: "b" },
    ]);
    expect(view.working).toEqual([{ callId: "a", text: "Status?" }]);
  });

  it("stops working and keeps the reason when the call closes", () => {
    const view = play([
      { type: "relay.started", callId: "a", text: "Status?", effort: "low" },
      { type: "closed", reason: "transport closed" },
    ]);
    expect(view).toMatchObject({ working: [], closed: true, closedReason: "transport closed" });
    expect(view.transfer).toBeNull();
  });

  it("keeps the transfer the call closed with, for the client to call that Dot", () => {
    const transfer = {
      dotId: DotId.make("jeff"),
      handover: { fromDotId: DotId.make("dot"), text: "The owner wants the build status." },
    };
    const view = play([{ type: "closed", reason: "Transferred to Jeff.", transfer }]);
    expect(view).toMatchObject({ closed: true, closedReason: "Transferred to Jeff.", transfer });
  });

  it("keeps only the latest captions", () => {
    const view = play(
      ["a", "b", "c", "d", "e", "f"].map((text): DotCallEvent => ({
        type: "transcript.done",
        role: "user",
        text,
      })),
    );
    expect(view.captions.map((caption) => caption.text)).toEqual(["c", "d", "e", "f"]);
  });

  it("shows whichever came last of the newest caption and the running work", () => {
    const working = play([
      { type: "transcript.done", role: "assistant", text: "Let me check." },
      { type: "relay.started", callId: "a", text: "Status?", effort: "low" },
    ]);
    expect(lastCallLine(working)).toMatchObject({ kind: "working", working: { text: "Status?" } });
    const spoken = reduceDotCallView(working, {
      type: "transcript.delta",
      role: "assistant",
      delta: "Still on it",
    });
    expect(lastCallLine(spoken)).toMatchObject({
      kind: "caption",
      caption: { text: "Still on it" },
    });
  });
});
