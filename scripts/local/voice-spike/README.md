# Voice spike

Two throwaway scripts, kept in `~/.local/share/t3code-local/voice-spike/` outside the checkout because the repo's lint does not cover them, proved Codex realtime voice works on a ChatGPT login, before the Dot was
built into T3 Code. They are the reference for the exact protocol calls; [DOT.md](DOT.md) holds what
the Dot is and how it is built.

| Script      | Proves                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spike.mjs` | a headless Chromium speaks a WAV into a call; Codex answers the SDP offer, calls the `relay` tool with the spoken question, and the voice reads the relay answer |
| `demo.mjs`  | a page on `http://127.0.0.1:47823` with a call button; the voice relays to a worker Codex thread that reads and messages T3 threads through the `t3 thread` CLI  |

Both need `codex login` with ChatGPT, Codex 0.172 or newer, and a local build from `update.sh`.

```bash
cd ~/.local/share/t3code-local/voice-spike
espeak-ng -v en-us -s 150 -w q.wav "What files are in this repository?"
ffmpeg -loglevel error -f lavfi -t 2 -i anullsrc=r=48000:cl=mono -i q.wav -f lavfi -t 40 -i anullsrc=r=48000:cl=mono \
  -filter_complex "[1]aresample=48000[q];[0][q][2]concat=n=3:v=0:a=1" -ac 1 -ar 48000 -sample_fmt s16 mic.wav
node spike.mjs   # result.json and spike.log land next to it
node demo.mjs    # then open http://127.0.0.1:47823 in Chrome; T3's preview panel blocks the microphone
```

`spike.mjs` imports Playwright from the checkout's `node_modules` and runs `/usr/bin/chromium`.

## What the spike measured

- Codex sends the SDP answer about 3 s after `thread/realtime/start`; the WebRTC call connects.
- The relay helper agent ended its turn with an empty message under the instruction "reply with the
  tool output verbatim", and the voice then invented an answer. "Your final answer is the exact text
  the tool returned, copied word for word; it is never empty" fixed it.
- A v3 session accepts `session.update` on the `oai-events` data channel but refuses every speech
  speed field (`session.speed`, `session.audio.output.speed`, ...): speech speed cannot be set.
- From the end of a spoken question to the relay starting took 2 to 3 s; the worker agent took 3 to
  22 s. The agent's work is most of the wait.
- T3 hands each of its agents a per-session MCP token minted in memory, so an outside process cannot
  use T3's MCP; the demo used the `t3 thread` CLI instead.
