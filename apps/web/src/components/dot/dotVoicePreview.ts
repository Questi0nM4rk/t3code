import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { DotId, EnvironmentId } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { dotVoicePreview } from "../../state/dot";
import { waitForIceGathering } from "./dotCall";

/** A preview that never ends by itself is closed here. */
const PREVIEW_MAX_MS = 30_000;
/** The voice's turn ends before its audio has played out. */
const PREVIEW_AUDIO_TAIL_MS = 3_000;
/** Faint noise the voice hears in place of a microphone: on a silent track it says nothing. */
const NOISE_LEVEL = 0.003;

/** A track of faint noise; the caller closes the context. */
function noiseTrack(context: AudioContext): MediaStream {
  const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * NOISE_LEVEL;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  const out = context.createMediaStreamDestination();
  source.connect(out);
  source.start();
  return out.stream;
}

/** The voice finished a turn of its own: an event of the realtime data channel; anything else is not. */
function isVoiceTurnDone(data: unknown): boolean {
  if (typeof data !== "string") return false;
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    return false;
  }
  return (
    typeof event === "object" &&
    event !== null &&
    "type" in event &&
    event.type === "turn.done" &&
    "turn" in event &&
    typeof event.turn === "object" &&
    event.turn !== null &&
    "role" in event.turn &&
    event.turn.role === "assistant"
  );
}

/**
 * Plays one sentence in a voice: a realtime connection with no microphone, closed once the voice
 * has said its one line, or at once when `signal` aborts. Resolves when the connection is gone;
 * throws what failed.
 */
export async function playDotVoicePreview(
  environmentId: EnvironmentId,
  dotId: DotId | null,
  voice: string | null,
  signal: AbortSignal,
): Promise<void> {
  const pc = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  const context = new AudioContext();
  const input = noiseTrack(context);
  pc.ontrack = (event) => {
    audio.srcObject = event.streams[0] ?? null;
  };
  try {
    pc.addTrack(input.getAudioTracks()[0]!, input);
    const events = pc.createDataChannel("oai-events");
    await pc.setLocalDescription(await pc.createOffer());
    await waitForIceGathering(pc);
    const started = await runAtomCommand(
      appAtomRegistry,
      dotVoicePreview,
      { environmentId, input: { dotId, voice, sdp: pc.localDescription!.sdp } },
      { reportFailure: false },
    );
    if (started._tag === "Failure") throw squashAtomCommandFailure(started);
    if (signal.aborted) return;
    await pc.setRemoteDescription({ type: "answer", sdp: started.value.sdp });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, PREVIEW_MAX_MS);
      let tail: ReturnType<typeof setTimeout> | undefined;
      function done() {
        clearTimeout(timer);
        clearTimeout(tail);
        pc.removeEventListener("connectionstatechange", onChange);
        events.removeEventListener("message", onEvent);
        signal.removeEventListener("abort", done);
        resolve();
      }
      function onChange() {
        if (["disconnected", "failed", "closed"].includes(pc.connectionState)) done();
      }
      function onEvent(message: MessageEvent) {
        if (tail === undefined && isVoiceTurnDone(message.data)) {
          tail = setTimeout(done, PREVIEW_AUDIO_TAIL_MS);
        }
      }
      pc.addEventListener("connectionstatechange", onChange);
      events.addEventListener("message", onEvent);
      signal.addEventListener("abort", done);
      if (signal.aborted) done();
    });
  } finally {
    pc.close();
    audio.srcObject = null;
    void context.close();
  }
}
