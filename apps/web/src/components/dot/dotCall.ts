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
import { AtomRegistry } from "effect/reactivity";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { m } from "../../i18n/messages";
import { resolveStorage } from "../../lib/storage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { dotCallStart, dotCallStop, dotCallView, dotEnsure, dotList } from "../../state/dot";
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
};

export const useDotCallStore = create<DotCallState>(() => IDLE);

/** The Dot clicked last in the Dot panel, kept per viewer; null until the first click. */
export const useActiveDotStore = create<{ readonly dotId: DotId | null }>()(
  persist((): { readonly dotId: DotId | null } => ({ dotId: null }), {
    name: "t3code:active-dot:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
  }),
);

/** The Dot named by `dotId` while it exists; otherwise the first Dot, as before any click. */
export function pickDot<D extends { readonly id: DotId }>(
  dots: ReadonlyArray<D>,
  dotId: DotId | null,
): D | undefined {
  return dots.find((dot) => dot.id === dotId) ?? dots[0];
}

/** The Dot a call talks to: the first Dot while it has no id yet, none once that Dot is deleted. */
export function callDotOf<D extends { readonly id: DotId }>(
  dots: ReadonlyArray<D>,
  callDotId: DotId | null,
): D | undefined {
  return callDotId === null ? dots[0] : dots.find((dot) => dot.id === callDotId);
}

const ICE_GATHERING_TIMEOUT_MS = 3_000;
const CONNECT_TIMEOUT_MS = 15_000;
const LEVEL_SAMPLE_MS = 100;
const SPEECH_RMS = 0.02;
const SPEECH_HOLD_MS = 600;

interface ActiveCall {
  readonly pc: RTCPeerConnection;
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

function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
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

function loadDots(environmentId: EnvironmentId) {
  const atom = dotList({ environmentId, input: {} });
  // The list is a live stream that keeps waiting, so its first value is taken, not a settled one.
  return Effect.runPromise(
    Effect.scoped(
      AtomRegistry.mount(appAtomRegistry, atom).pipe(
        Effect.andThen(AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: false })),
      ),
    ),
  );
}

/**
 * `exact` calls only `wantedDotId`; otherwise `pickDot` chooses. `openThread` shows the Dot's
 * thread once it exists, before the call connects. `handover` is set on a transferred call.
 */
async function startDotCall(
  environmentId: EnvironmentId,
  wantedDotId: DotId | null,
  exact: boolean,
  openThread?: (threadId: ThreadId) => void,
  handover?: DotHandover,
): Promise<void> {
  // Taken before the first await, so a hang-up during setup ends this attempt.
  const attempt = attempts.begin();
  // The wanted Dot from the start, so a pick-up while it connects opens the thread it goes to.
  useDotCallStore.setState({ ...IDLE, phase: "connecting", environmentId, dotId: wantedDotId });
  const title = m(msg("Couldn't call the Dot"));
  const fail = (error: unknown) => {
    if (!attempt.isCurrent()) return;
    void hangUpDotCall();
    reportFailure(title, error);
  };
  let dotId: DotId;
  try {
    const dots = await loadDots(environmentId);
    const dot = exact
      ? dots.find((candidate) => candidate.id === wantedDotId)
      : pickDot(dots, wantedDotId);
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
    micStream = keepForAttempt(attempt, await navigator.mediaDevices.getUserMedia({ audio: true }));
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
    unsubscribe: () => {},
    talkHeld: false,
  };
  active = call;
  // A dropped connection ends the call at any point, not only while it connects. Once the server
  // holds the call, it is asked to stop, and its `closed` event ends the call here: that event may
  // carry a transfer, which a hang-up here would drop.
  pc.addEventListener("connectionstatechange", () => {
    if (pc.connectionState !== "failed" && pc.connectionState !== "closed") return;
    if (active !== call) return;
    const { sessionId } = useDotCallStore.getState();
    if (sessionId === null) {
      void hangUpDotCall();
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
      const transfer = view?.transfer ?? null;
      if (transfer !== null) {
        void startDotCall(environmentId, transfer.dotId, true, undefined, transfer.handover);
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
  useDotCallStore.setState({ phase: "live" });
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

/** The dot's click: call the active Dot, then mute and unmute while the call runs. */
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
  void startDotCall(environmentId, useActiveDotStore.getState().dotId, false);
}

/**
 * A click on a Dot in the panel: it becomes the active Dot and is called; its own call mutes and
 * unmutes, as the footer orb does. While another Dot's call connects or runs, the click does
 * nothing.
 */
export function callDot(dotId: DotId, environmentId: EnvironmentId) {
  const call = useDotCallStore.getState();
  if (call.phase !== "idle" && call.dotId !== dotId) return;
  useActiveDotStore.setState({ dotId });
  toggleDotCall(environmentId);
}

/**
 * Answers a Dot's waiting rings while no call runs: calls the Dot that owns them and opens its
 * thread. The server hears that Dot's rings at the call's start and has the Dot report them. A
 * Dot that is no longer in the list is called by no one: the pick-up does nothing.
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
  if (useDotCallStore.getState().phase !== "idle") return;
  await startDotCall(environmentId, dotId, true, openThread);
}

/** Holding right Shift talks while the microphone is muted. */
export function setDotTalkHeld(held: boolean) {
  if (active === null || active.talkHeld === held) return;
  active.talkHeld = held;
  applyMicrophone();
}
