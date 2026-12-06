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

/**
 * Plays one sentence in a voice: a realtime connection with no microphone, closed once the voice
 * has said its one line. Resolves when the connection is gone; throws what failed.
 */
export async function playDotVoicePreview(
  environmentId: EnvironmentId,
  dotId: DotId | null,
  voice: string | null,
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
    const ended = new Promise<void>((resolve) => {
      const timer = setTimeout(done, PREVIEW_MAX_MS);
      function done() {
        clearTimeout(timer);
        pc.removeEventListener("connectionstatechange", onChange);
        events.removeEventListener("message", onEvent);
        resolve();
      }
      function onChange() {
        if (["disconnected", "failed", "closed"].includes(pc.connectionState)) done();
      }
      function onEvent(message: MessageEvent) {
        const event = JSON.parse(String(message.data)) as {
          type?: string;
          turn?: { role?: string };
        };
        if (event.type === "turn.done" && event.turn?.role === "assistant") {
          setTimeout(done, PREVIEW_AUDIO_TAIL_MS);
        }
      }
      pc.addEventListener("connectionstatechange", onChange);
      events.addEventListener("message", onEvent);
    });
    await pc.setRemoteDescription({ type: "answer", sdp: started.value.sdp });
    await ended;
  } finally {
    pc.close();
    audio.srcObject = null;
    void context.close();
  }
}
