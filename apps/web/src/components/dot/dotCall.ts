import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  DotCallSessionId,
  DotHandover,
  DotId,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { type Atom, AtomRegistry } from "effect/reactivity";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { m } from "../../i18n/messages";
import { resolveStorage } from "../../lib/storage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  dotActive,
  dotCallStart,
  dotCallStop,
  dotCallView,
  dotEnsure,
  dotList,
  dotSetActive,
} from "../../state/dot";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { toastManager } from "../ui/toast";
import { createDotCallAttempts, keepForAttempt } from "./dotCallAttempt";

export type DotCallPhase = "idle" | "connecting" | "live";

interface DotCallState {
  readonly phase: DotCallPhase;
  readonly environmentId: EnvironmentId | null;
  /** The Dot this call talks to, once the call has picked it. */
  readonly dotId: DotId | null;
  readonly sessionId: DotCallSessionId | null;
  readonly muted: boolean;
  /** Whether the microphone sends audio now: unmuted, or right Shift held. */
  readonly micOpen: boolean;
  /** Right Shift is held; it opens the microphone only while the call is muted. */
  readonly talkHeld: boolean;
  /** The Dot's voice and the owner's microphone, 0 to 1; they change only while someone speaks. */
  readonly voiceLevel: number;
  readonly micLevel: number;
  /** Heard within the last SPEECH_HOLD_MS, so the orb keeps its state through a pause. */
  readonly voiceActive: boolean;
  readonly micActive: boolean;
  /** The live call lost its connection and the browser tries to get it back. */
  readonly reconnecting: boolean;
  /** When the call went live, for its timer. */
  readonly liveSince: number | null;
  /** The Dot whose call failed last; kept after the call ends, until the next call starts. */
  readonly failedDotId: DotId | null;
}

const IDLE: DotCallState = {
  phase: "idle",
  environmentId: null,
  dotId: null,
  sessionId: null,
  muted: false,
  micOpen: false,
  talkHeld: false,
  voiceLevel: 0,
  micLevel: 0,
  voiceActive: false,
  micActive: false,
  reconnecting: false,
  liveSince: null,
  failedDotId: null,
};

export const useDotCallStore = create<DotCallState>(() => IDLE);

/** Whether the Dot panel is open, kept per viewer across reloads. */
export const useDotPanelStore = create<{ readonly open: boolean }>()(
  persist((): { readonly open: boolean } => ({ open: false }), {
    name: "t3code:dot-panel-open:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
  }),
);

const ICE_GATHERING_TIMEOUT_MS = 3_000;
const CONNECT_TIMEOUT_MS = 15_000;
const LEVEL_SAMPLE_MS = 100;
const SPEECH_RMS = 0.02;
const SPEECH_HOLD_MS = 600;

interface ActiveCall {
  readonly pc: RTCPeerConnection;
  /** The connection failed: the end of the call leaves the failed badge on its Dot. */
  failed: boolean;
  readonly mic: MediaStreamTrack;
  readonly audio: HTMLAudioElement;
  readonly audioContext: AudioContext;
  readonly stopLevel: () => void;
  unsubscribe: () => void;
  talkHeld: boolean;
}

let active: ActiveCall | null = null;
const attempts = createDotCallAttempts();

function reportFailure(title: string, error: unknown) {
  const reason =
    typeof error === "object" && error !== null && "_tag" in error && error._tag === "DotError"
      ? (error as { readonly reason?: string }).reason
      : undefined;
  const description =
    reason === "codex-unavailable"
      ? m(msg("The Dot runs on Codex. Enable it in Settings → Providers."))
      : error instanceof DOMException && error.name === "NotAllowedError"
        ? m(msg("Allow microphone access for T3 Code and try again."))
        : (thrownErrorMessage(error, m) ?? m(msg("An error occurred.")));
  toastManager.add({ type: "error", title, description });
}

export function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ICE_GATHERING_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    }
    function onChange() {
      if (pc.iceGatheringState === "complete") done();
    }
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

function waitForConnected(pc: RTCPeerConnection): Promise<boolean> {
  if (pc.connectionState === "connected") return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(false), CONNECT_TIMEOUT_MS);
    function done(connected: boolean) {
      clearTimeout(timer);
      pc.removeEventListener("connectionstatechange", onChange);
      resolve(connected);
    }
    function onChange() {
      if (pc.connectionState === "connected") done(true);
      if (pc.connectionState === "failed" || pc.connectionState === "closed") done(false);
    }
    pc.addEventListener("connectionstatechange", onChange);
  });
}

interface DotCallMeters {
  readonly voice: AnalyserNode;
  readonly mic: AnalyserNode;
}

/**
 * The Dot's voice arrives quieter than the owner's microphone (measured in a real call: levels up
 * to 0.3 against 0.7), so its level is lifted to span the same range and the orb speaks as visibly
 * as it listens. Speech is still told by the raw `SPEECH_RMS`.
 */
const VOICE_LEVEL_GAIN = 2.3;

const toLevel = (rms: number, gain: number) =>
  rms < SPEECH_RMS ? 0 : Math.min(1, Math.round(rms * 40 * gain) / 10);

/** Samples both voices at a low rate; follows them frame by frame only while someone speaks. */
function startLevelMeter(meters: DotCallMeters): () => void {
  const samples = new Float32Array(meters.voice.fftSize);
  let frame: number | null = null;
  let voiceHeardAt = Number.NEGATIVE_INFINITY;
  let micHeardAt = Number.NEGATIVE_INFINITY;
  const read = (analyser: AnalyserNode, gain: number) => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    return toLevel(Math.sqrt(sum / samples.length), gain);
  };
  const publish = () => {
    const voiceLevel = read(meters.voice, VOICE_LEVEL_GAIN);
    const micLevel = read(meters.mic, 1);
    const now = performance.now();
    if (voiceLevel > 0) voiceHeardAt = now;
    if (micLevel > 0) micHeardAt = now;
    const next = {
      voiceLevel,
      micLevel,
      voiceActive: now - voiceHeardAt < SPEECH_HOLD_MS,
      micActive: now - micHeardAt < SPEECH_HOLD_MS,
    };
    const state = useDotCallStore.getState();
    if (
      state.voiceLevel !== next.voiceLevel ||
      state.micLevel !== next.micLevel ||
      state.voiceActive !== next.voiceActive ||
      state.micActive !== next.micActive
    ) {
      useDotCallStore.setState(next);
    }
    return voiceLevel > 0 || micLevel > 0;
  };
  const animate = () => {
    frame = publish() ? requestAnimationFrame(animate) : null;
  };
  const sampler = setInterval(() => {
    if (frame === null && publish()) frame = requestAnimationFrame(animate);
  }, LEVEL_SAMPLE_MS);
  return () => {
    clearInterval(sampler);
    if (frame !== null) cancelAnimationFrame(frame);
    useDotCallStore.setState({ voiceLevel: 0, micLevel: 0, voiceActive: false, micActive: false });
  };
}

function applyMicrophone() {
  if (active === null) return;
  const micOpen = !useDotCallStore.getState().muted || active.talkHeld;
  active.mic.enabled = micOpen;
  useDotCallStore.setState({ micOpen, talkHeld: active.talkHeld });
}

function releaseCall(call: ActiveCall) {
  call.unsubscribe();
  call.stopLevel();
  call.mic.stop();
  call.pc.close();
  call.audio.srcObject = null;
  void call.audioContext.close();
}

export async function hangUpDotCall(): Promise<void> {
  attempts.cancel();
  const call = active;
  const { environmentId, sessionId } = useDotCallStore.getState();
  active = null;
  useDotCallStore.setState(IDLE);
  if (call !== null) releaseCall(call);
  if (environmentId !== null && sessionId !== null) {
    await runAtomCommand(
      appAtomRegistry,
      dotCallStop,
      { environmentId, input: { sessionId } },
      { reportFailure: false },
    );
  }
}

// A live stream keeps waiting, so its first value is taken, not a settled one.
function firstValue<A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>) {
  return Effect.runPromise(
    Effect.scoped(
      AtomRegistry.mount(appAtomRegistry, atom).pipe(
        Effect.andThen(AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: false })),
      ),
    ),
  );
}

const loadDots = (environmentId: EnvironmentId) =>
  firstValue(dotList({ environmentId, input: {} }));

/** Makes the Dot the Active Dot of every window; the server pushes it back to each. */
function setActiveDot(environmentId: EnvironmentId, dotId: DotId) {
  return runAtomCommand(appAtomRegistry, dotSetActive, { environmentId, input: { dotId } });
}

/**
 * Calls `wantedDotId`, or the Active Dot when it is null. `openThread` shows the Dot's thread once
 * it exists, before the call connects. `handover` is set on a transferred call.
 */
async function startDotCall(
  environmentId: EnvironmentId,
  wantedDotId: DotId | null,
  openThread?: (threadId: ThreadId) => void,
  handover?: DotHandover,
): Promise<void> {
  // A call that connects or runs ends first, so no peer connection, microphone or server session
  // outlives it; the server's newer start closes the older one too.
  if (active !== null || useDotCallStore.getState().phase !== "idle") void hangUpDotCall();
  // Taken before the first await, so a hang-up during setup ends this attempt.
  const attempt = attempts.begin();
  // The wanted Dot from the start, so a pick-up while it connects opens the thread it goes to.
  useDotCallStore.setState({ ...IDLE, phase: "connecting", environmentId, dotId: wantedDotId });
  const title = m(msg("Couldn't call the Dot"));
  const fail = (error: unknown) => {
    if (!attempt.isCurrent()) return;
    const { dotId: failedDotId } = useDotCallStore.getState();
    void hangUpDotCall();
    useDotCallStore.setState({ failedDotId });
    reportFailure(title, error);
  };
  let dotId: DotId;
  try {
    const wanted = wantedDotId ?? (await firstValue(dotActive({ environmentId, input: {} })));
    const dot = (await loadDots(environmentId)).find((candidate) => candidate.id === wanted);
    if (dot === undefined) throw new Error(m(msg("There is no Dot to call.")));
    dotId = dot.id;
  } catch (error) {
    fail(error);
    return;
  }
  if (!attempt.isCurrent()) return;
  useDotCallStore.setState({ dotId });
  const ensured = await runAtomCommand(
    appAtomRegistry,
    dotEnsure,
    { environmentId, input: { dotId } },
    { reportFailure: false },
  );
  if (!attempt.isCurrent()) return;
  if (ensured._tag === "Failure") {
    fail(squashAtomCommandFailure(ensured));
    return;
  }
  openThread?.(ensured.value.threadId);

  let micStream: MediaStream | null;
  try {
    // Chromium's gain control lowers the OS input volume while the Dot speaks (measured: 100% to
    // 82% in 25 s), and the owner's mic stays that quiet after the call.
    micStream = keepForAttempt(
      attempt,
      await navigator.mediaDevices.getUserMedia({ audio: { autoGainControl: false } }),
    );
  } catch (error) {
    fail(error);
    return;
  }
  if (micStream === null) return;
  const mic = micStream.getAudioTracks()[0]!;
  // Audio sent before the call connects is dropped, so the microphone opens only then.
  mic.enabled = false;
  const pc = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  const audioContext = new AudioContext();
  const meters: DotCallMeters = {
    voice: audioContext.createAnalyser(),
    mic: audioContext.createAnalyser(),
  };
  meters.voice.fftSize = 512;
  meters.mic.fftSize = 512;
  audioContext.createMediaStreamSource(micStream).connect(meters.mic);
  pc.ontrack = (event) => {
    const remote = event.streams[0];
    if (remote === undefined) return;
    audio.srcObject = remote;
    audioContext.createMediaStreamSource(remote).connect(meters.voice);
  };
  pc.addTrack(mic, micStream);
  pc.createDataChannel("oai-events");
  const call: ActiveCall = {
    pc,
    mic,
    audio,
    audioContext,
    stopLevel: startLevelMeter(meters),
    failed: false,
    unsubscribe: () => {},
    talkHeld: false,
  };
  active = call;
  // A dropped connection ends the call at any point, not only while it connects. Once the server
  // holds the call, it is asked to stop, and its `closed` event ends the call here: that event may
  // carry a transfer, which a hang-up here would drop.
  pc.addEventListener("connectionstatechange", () => {
    if (active !== call) return;
    // A live call that drops first goes "disconnected" while the browser tries to get it back.
    const reconnecting = pc.connectionState === "disconnected";
    if (useDotCallStore.getState().reconnecting !== reconnecting) {
      useDotCallStore.setState({ reconnecting });
    }
    if (pc.connectionState === "failed") call.failed = true;
    if (pc.connectionState !== "failed" && pc.connectionState !== "closed") return;
    const { sessionId } = useDotCallStore.getState();
    if (sessionId === null) {
      void hangUpDotCall();
      if (call.failed) useDotCallStore.setState({ failedDotId: dotId });
      return;
    }
    void runAtomCommand(
      appAtomRegistry,
      dotCallStop,
      { environmentId, input: { sessionId } },
      { reportFailure: false },
    );
  });

  try {
    await pc.setLocalDescription(await pc.createOffer());
    await waitForIceGathering(pc);
  } catch (error) {
    fail(error);
    return;
  }
  if (!attempt.isCurrent()) return;
  const started = await runAtomCommand(
    appAtomRegistry,
    dotCallStart,
    {
      environmentId,
      input: {
        dotId,
        sdp: pc.localDescription!.sdp,
        ...(handover === undefined ? {} : { handover }),
      },
    },
    { reportFailure: false },
  );
  if (!attempt.isCurrent()) {
    if (started._tag === "Success") {
      void runAtomCommand(appAtomRegistry, dotCallStop, {
        environmentId,
        input: { sessionId: started.value.sessionId },
      });
    }
    return;
  }
  if (started._tag === "Failure") {
    fail(squashAtomCommandFailure(started));
    return;
  }
  const { sessionId, sdp } = started.value;
  useDotCallStore.setState({ sessionId });
  // The server ends every call with `closed`; a failed stream means the call is gone too. A
  // transferred call is followed at once by the call to the Dot it went to.
  call.unsubscribe = appAtomRegistry.subscribe(
    dotCallView({ environmentId, input: { sessionId } }),
    (result) => {
      const view = AsyncResult.getOrElse(result, () => null);
      if (!(result._tag === "Failure" || view?.closed === true) || active !== call) return;
      void hangUpDotCall();
      if (call.failed) useDotCallStore.setState({ failedDotId: dotId });
      const transfer = view?.transfer ?? null;
      if (transfer !== null) {
        void startDotCall(environmentId, transfer.dotId, undefined, transfer.handover);
      }
    },
  );
  try {
    await pc.setRemoteDescription({ type: "answer", sdp });
  } catch (error) {
    fail(error);
    return;
  }
  if (!(await waitForConnected(pc))) {
    fail(new Error(m(msg("The voice call did not connect."))));
    return;
  }
  if (!attempt.isCurrent()) return;
  useDotCallStore.setState({ phase: "live", liveSince: Date.now() });
  applyMicrophone();
}

function reportNoEnvironment() {
  toastManager.add({
    type: "error",
    title: m(msg("Couldn't call the Dot")),
    description: m(msg("Connect to an environment first.")),
  });
}

/** Where the Dots are called: the call's environment while one runs, else the primary one. */
function readDotEnvironmentId(): EnvironmentId | null {
  return useDotCallStore.getState().environmentId ?? readPrimaryEnvironmentId();
}

/** The dot's click: call the Active Dot, then mute and unmute while the call runs. */
export function toggleDotCall(environmentId: EnvironmentId | null = readDotEnvironmentId()) {
  const { phase, muted } = useDotCallStore.getState();
  if (phase === "live") {
    useDotCallStore.setState({ muted: !muted });
    applyMicrophone();
    return;
  }
  if (phase === "connecting") return;
  if (environmentId === null) {
    reportNoEnvironment();
    return;
  }
  // The Active Dot as this click finds it, so a later click on another Dot cannot change whom this
  // call dials; null only before the Active Dot has arrived, and then the call reads it.
  const activeDotId = AsyncResult.getOrElse(
    appAtomRegistry.get(dotActive({ environmentId, input: {} })),
    () => null,
  );
  void startDotCall(environmentId, activeDotId);
}

/**
 * A click on a Dot in the panel makes it the Active Dot. With no call it calls it; its own call
 * mutes and unmutes, as the footer orb does; during another Dot's call it only selects it.
 */
export function clickDot(dotId: DotId, environmentId: EnvironmentId) {
  void setActiveDot(environmentId, dotId);
  const call = useDotCallStore.getState();
  if (call.phase === "idle") void startDotCall(environmentId, dotId);
  else if (call.dotId === dotId) toggleDotCall(environmentId);
}

/**
 * Answers a Dot's waiting rings: ends any call, makes the ringing Dot the Active Dot, calls it and
 * opens its thread. The server hears that Dot's rings at the call's start and has the Dot report
 * them. A Dot that is no longer in the list is called by no one: the pick-up does nothing.
 */
export async function pickUpDotCall(
  environmentId: EnvironmentId | null,
  dotId: DotId,
  openThread: (threadId: ThreadId) => void,
): Promise<void> {
  if (environmentId === null) {
    reportNoEnvironment();
    return;
  }
  let dots: ReadonlyArray<{ readonly id: DotId }>;
  try {
    dots = await loadDots(environmentId);
  } catch (error) {
    reportFailure(m(msg("Couldn't call the Dot")), error);
    return;
  }
  if (!dots.some((dot) => dot.id === dotId)) return;
  // The start ends any call first.
  void setActiveDot(environmentId, dotId);
  await startDotCall(environmentId, dotId, openThread);
}

/** Holding right Shift talks while the microphone is muted. */
export function setDotTalkHeld(held: boolean) {
  if (active === null || active.talkHeld === held) return;
  active.talkHeld = held;
  applyMicrophone();
}
