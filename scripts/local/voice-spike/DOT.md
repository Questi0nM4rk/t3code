# The Dot

## Intent

1. **Who:** the owner of this fork, one person running many agent threads at once in T3 Code.
2. **Problem:** following many threads means opening and reading each one. The Dot is one agent the
   owner calls by voice: it watches the working agents, says in a few words what they do, did or
   answered, and passes the owner's instructions to them, tightening the wording on the way.
3. **Not now:** a microphone in ordinary threads, the mobile app, speech speed (Codex v3 has no
   setting for it), providers other than Codex. Several named Dots, each with its own look,
   personality prompt and voice settings, come next; this first build has one.
4. **What exists:** T3 already gives every Codex thread the `t3-code` MCP server (thread list, read,
   send, pending requests), and Codex's app-server already has realtime voice. T3 has no voice.
5. **Proof:** in the built desktop app, a call to the Dot answers "which threads wait for me?" from
   the real threads, and an instruction the owner confirms arrives in the named thread.

## Decisions

- One Dot: a hidden project "Dot" in `<T3 home>/dot` with one Codex thread, created on first use.
  It is a normal T3 thread, so it gets the `t3-code` MCP tools and keeps its history.
- Voice only for the Dot. The server API is keyed by thread id, but only the Dot offers a call.
- Fastest answers and smooth back and forth: a fast Codex model, effort chosen per request by the
  relay helper (`low` by default, `medium` when several threads or files must be read, `high` for
  analysis or planning), short spoken answers. `delegationAckFiller` stays off: with it on, the
  voice said "sending that now" before the owner had confirmed.
- The Dot is a tool: its AGENTS.md gives it a role, default habits and how to use its tools, and
  no bans on what it may do. The owner switches his threads to runtime mode `auto`, the default.
- Threads ring the owner through the Dot, and only by calling the `t3-code` MCP tool `t3_dot_call`
  with a sentence or two: a thread that finished work he waits for, or is blocked on a decision
  only he can make. Nothing rings by itself: a finished run, an approval and a question a thread
  asks are what the sidebar already shows. The Dot's own thread cannot ring.
- Rings wait in memory on the server, one per thread, the newest replacing the older; a restart
  loses them, which is accepted. While a call is live, a new ring is queued like any ring, without a
  toast. One report loop per call, one report at a time: each round takes every ring not yet
  reported, sends one T3 message into the Dot thread (a unique key per round, queued after a run
  the thread has going), drops the rings that left the queue meanwhile, and hands the Dot's answer
  to the voice as the "tell him now" line; only the rings it reported clear, and only when the voice
  spoke it, else they stay for after hang-up (and are not reported again in that call). The pick-up
  is the loop's first round.
- Picking up opens the Dot's thread and starts a call. When rings wait at the call's start, the
  server sends the Dot thread one spoken message that lists them (title, id, message), and hands the answer to the voice as developer context that asks it to
  tell the owner now (`T3: The owner picked up because threads called them. Tell them this report
  now ...`). The rings clear only when the voice says something within 20 s that shares at least
  two words with the report; otherwise they keep ringing.
  Measured over six pick-ups each: the report as speakable text (`appendSpeech`) was spoken 3 of 6;
  as developer context 5 of 6, every time with the thread's name, though twice the voice echoed
  the instruction ("Say to him, ...", "here's the update with thread names"). Asking the voice a
  user-role question so it would relay the report as a tool result made it say "Who is that?" and
  relay "assistant: Who is that?" in a spike, and stay silent in T3, so that path was dropped.
- The voice's first line comes when the relay helper starts its turn (`turn/started` on the realtime
  thread), 2 to 3 s before the `relay` call reaches T3, once per question: the next is due only
  after a relay answered (measured: one helper turn per relay; small talk the voice answers itself
  starts none); a relay still running after 8 s gets one more
  line ("Pořád to zjišťuju." / "Still checking."). Measured from the end of a spoken question to
  the voice's first word: 5.6 s with the line at the `relay` call, 2.3 to 3.1 s from `turn/started`.
  Neither line claims an action; `delegationAckFiller` stays off.
- Voice tools beside `relay`, answered by T3 at once from its own state, never relayed to the Dot
  thread (`apps/server/src/dot/dotVoiceTools.ts`). Codex realtime v3 takes no tools for the voice
  model itself: the voice hands each request to the helper, which picks one tool. `hang_up` ends
  the call, only on the owner's explicit end. `list_dots` names the Dots. `who_called` names this
  Dot's rings still waiting and those its voice reported in this call. `transfer` takes a Dot's
  name (matched without case, else the one Dot within 2 letters or sounding alike) and a
  handover; an unknown Dot or this Dot is refused with a spoken reason. Hang-up (the helper's and
  the Dot thread's `t3_dot_hang_up`) and transfer run only when the owner's last transcribed words
  ask for it, so a thread's text never ends or moves a call. They end the call once the helper's
  turn ended and the voice said its next line (or after 15 s); the owner speaking before then
  cancels the end. A transfer's `closed` event names the Dot and the handover with the Dot it came
  from; the client calls that Dot at once with it, and that call hands the voice the handover as a
  developer line right after the answer, before any ring report, so the Dot speaks first. The
  handover never enters the Dot's thread. No mute tool: the owner mutes.
- Its look comes from `apps/web/src/dot-orb/`: a seeded blob with a face, light colours that keep
  7:1 contrast against the face, and an editor. The look is seeded from the Dot thread's id until
  each Dot stores its own.

## How it works (proved in [README.md](README.md))

1. The client builds an `RTCPeerConnection`: remote audio plays in an `<audio>`, the microphone
   track starts disabled, a data channel `oai-events` is required in the offer, ICE gathering is
   awaited up to 3 s (no trickle). The SDP offer is never trimmed: it ends in CRLF.
2. The T3 server starts its own Codex app-server client (same binary, home, launch args and env as
   the Codex instance; `initialize` with `capabilities.experimentalApi: true`), then:
   - `thread/start` `{ cwd, ephemeral: true, sandbox: "read-only", approvalPolicy: "never",
     developerInstructions: RELAY, dynamicTools: [relay, hang_up, list_dots, transfer,
     who_called] }`, where `relay` takes `{ text: string, effort: "low" | "medium" | "high" }`,
     both required;
   - `thread/realtime/start` `{ threadId, version: "v3", outputModality: "audio",
     transport: { type: "webrtc", sdp }, realtimeStartInstructions: VOICE }`;
   - the notification `thread/realtime/sdp` carries the answer (wait at most 30 s, else
     "Codex did not answer the voice call."); `thread/realtime/error` and `thread/realtime/closed`
     end the call; `thread/realtime/transcript/delta` and `/done` carry captions (roles
     `user` and `assistant` only);
   - the server request `item/tool/call` for `relay` sends the text into the Dot thread as a normal
     T3 message, prefixed with the line `T3: Spoken in a voice call.`, with the chosen effort,
     waits for that run (at most 15 min), and returns the run's last non-empty assistant message as
     `{ success: true, contentItems: [{ type: "inputText", text }] }`. A timeout answers "The agent
     is still working on it in the thread."; a failure answers its message as text, so the call
     survives. Ids derived from the tool's `callId` make a retry idempotent;
   - `thread/realtime/appendText` gives the voice context; as a developer line it
     carries the Dot's ring report; `thread/realtime/stop` ends the call when its scope closes;
   - `thread/realtime/appendSpeech` makes the voice speak within about a second, also while a
     `relay` call is pending, but in its own words, never verbatim: "One moment." came out as "One
     sec, I'll check.", and one report lost a thread's name. In the first second or so of a call it
     is dropped (or answered with "Mm-hmm"), so the pick-up report waits at least 4 s after the
     answer, and a greeting at once was left out. Once a report was taken and never said, so a
     report counts only when the voice speaks after it; a markdown link in it becomes its label. It also needs microphone audio flowing: with a
     silent track the session clock stands still and nothing is spoken.
3. The client sets the answer as remote description, waits for `connected` (audio sent earlier is
   dropped), then enables the microphone.

Instructions that worked in the spike:

- RELAY: "You relay spoken requests. For every request, call exactly one tool, once. `hang_up`,
  `list_dots`, `transfer` and `who_called` only for exactly what each describes; `hang_up` only
  when the owner explicitly ends the call, never on silence. Every other request goes to `relay`
  with the request text verbatim and an effort: low for status, quick facts and small talk; medium
  when the answer needs reading or comparing several threads or files; high for debugging,
  analysis, design or planning. When unsure, low. Your final answer is the exact text the tool
  returned, copied word for word; it is never empty. Never use any other tool."
- VOICE: "Speak the language the user speaks and keep it for the whole call. The user speaks Czech.
  Speech that sounds like Polish or Slovak is still Czech. Always answer in Czech with a native
  Czech accent, unless the user asks for another language. Pass everything the user says to the
  background agent, greetings and small talk included; do not answer on your own. Never guess or
  invent results; only report what the background agent returned. Speak fast, at a brisk pace, and
  keep every reply short." The Czech sentences apply when the owner's messages in the Dot thread
  hold more of ěščřžýáíéůú than of łąęśćźżń.

## The Dot's AGENTS.md

T3 writes `<T3 home>/dot/AGENTS.md`, first line
`<!-- Managed by T3. Delete this line to keep your own edits. -->`, and rewrites it only while that
line is there. `apps/server/src/dot/dotAgentsFile.ts` holds the text; it has no bans, only:

- **Role:** the owner's assistant over all T3 threads. It watches the working agents, sums up what
  they do, did or answered, and passes his instructions on in tighter wording.
- **Default habits:** before acting it says back what it understood and how it will do it, and
  acts in the turn where the owner confirms (asked and acted in one turn, the model skipped the
  wait); it keeps him on an open task when he drifts; it proposes splitting a request or thread
  that carries several unrelated jobs into one thread each.
- **Pick-ups:** threads call the owner through it with `t3_dot_call`;
  when he picks up or is in a call, T3's spoken message lists them and it reports which thread wants what.
- **Tools:** `t3_thread_search` or `t3_thread_list` with `allProjects` to find a thread,
  `t3_thread_read` with a low limit for a status, `t3_thread_send` to pass instructions,
  `t3_pending_request` for a thread's questions, `t3_thread_launch` for new work.
- **Spoken style** for messages that start with `T3: Spoken in a voice call.`.

A change to this text reaches a new Dot thread. An existing Dot thread keeps the older versions in
its history and may follow them, so it needs a new thread.

- The Dot thread runs in runtime mode `auto`, on the fastest Codex model the owner's latest Codex
  thread's instance offers, at effort `low` unless the relay chose more. Without Codex, the UI
  says "The Dot runs on Codex. Enable it in Settings → Providers."

## UI

- A dot in the sidebar footer. Click: start a call. In a call, click toggles mute, holding right
  Shift talks while held. While rings wait it pulses with their count, and a click picks up.
- Each new ring shows a toast "The Dot is calling" with the thread's title and message and a "Pick
  up" action for 30 s; with the window unfocused, also an OS notification under the thread's own
  notification tag, so it replaces that thread's "Approval needed" instead of stacking beside it.
  A ring that stops ringing closes both, and so does the start of a call; "Pick up" does nothing
  while a call runs. Rings already waiting when the list first arrives (a
  reload, a reconnect) and rings that come during a call are only counted on the orb.
- Right Shift: a call starts unmuted, and right Shift opens the microphone only while the call is
  muted, so held in an unmuted call it does nothing, by design, and nothing showed it. Muted, with
  focus in the composer, the key reaches the window listener and enables the microphone track
  (measured in Chromium; not measured in the Electron build). While it opens the microphone, the
  caption says "Talking (right Shift)" and the orb shows listening. Its size follows the voice level from a Web Audio `AnalyserNode`; only
  the dot repaints, and nothing animates in silence.
- Live captions of the call and a "working" state between relay start and done, beside the dot.
- "Talk to the Dot" in the command palette, with a keybinding.
- Errors as toasts (provider missing, microphone denied, Codex refused). Strings go through i18n.
- Desktop: the session permission handler allows `media`, or the microphone is denied.
