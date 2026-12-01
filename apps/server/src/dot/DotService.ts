import {
  CommandId,
  type DotCallEvent,
  DotCallSessionId,
  type DotCallSessionInput,
  type DotCallStartInput,
  type DotCallStartResult,
  type DotEnsureResult,
  DotError,
  type DotRing,
  MessageId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  ProjectId,
  type ServerProviderModel,
  type ThreadId,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { withCodexAppServerClient } from "../provider/CodexProvider.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { agentsFileToWrite } from "./dotAgentsFile.ts";
import { makeDotCalls, runCallSetup, sayWhileSlow, trackRelay } from "./DotCalls.ts";
import {
  DOT_RELAY_INSTRUCTIONS,
  DOT_RELAY_TOOL,
  type DotRelayRequest,
  type DotThreadNews,
  isRelayAnswer,
  ownerSpeaksCzech,
  soundsLike,
  spokenText,
  parseRelayRequest,
  relayAnswer,
  spokenLines,
  spokenMessage,
  voiceContextLine,
  voiceInstructions,
} from "./dotRelay.ts";
import { makeDotRingQueue, pickUpRequest } from "./dotRings.ts";

const RELAY_RUN_TIMEOUT_MS = 15 * 60_000;
const REALTIME_STOP_TIMEOUT = "3 seconds";
/**
 * The voice dropped a line handed to it in the first second or so of a call and said one handed
 * 3.5 s after connecting (measured), so the pick-up report waits at least this long after the answer.
 */
const PICK_UP_SPEECH_DELAY = "4 seconds";
/** A report the voice took but did not start saying by then was not heard; its rings stay. */
const PICK_UP_SPOKEN_TIMEOUT = "20 seconds";

const isDotError = Schema.is(DotError);

const decodeStartedThread = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) }),
);

/** The fastest model Codex offers: Luna, else Spark, else a Mini, else its default. */
function pickDotModel(models: ReadonlyArray<ServerProviderModel>): ServerProviderModel | undefined {
  const current = models.filter((model) => model.isLegacy !== true);
  const named = (part: string) => current.find((model) => model.slug.includes(part));
  return (
    named("luna") ??
    named("spark") ??
    named("mini") ??
    current.find((model) => model.isDefault === true) ??
    current[0]
  );
}

function withEffort(selection: ModelSelection, effort: DotRelayRequest["effort"]): ModelSelection {
  const options = Array.isArray(selection.options) ? selection.options : [];
  return {
    ...selection,
    options: [
      ...options.filter((option) => option.id !== "reasoningEffort"),
      { id: "reasoningEffort", value: effort },
    ],
  };
}

function threadNews(event: OrchestrationV2DomainEvent): DotThreadNews | null {
  if (event.type === "run.updated" && event.payload.status === "completed") return "finished";
  if (
    event.type === "runtime-request.updated" &&
    event.payload.status === "pending" &&
    event.payload.kind !== "dynamic_tool_call" &&
    event.payload.kind !== "auth_refresh"
  ) {
    return "needs-approval";
  }
  return null;
}

function newsKey(event: OrchestrationV2DomainEvent): string {
  return event.type === "run.updated" || event.type === "runtime-request.updated"
    ? `${event.type}:${event.payload.id}`
    : event.id;
}

export class DotService extends Context.Service<
  DotService,
  {
    /** The Dot's hidden project and its one thread, created on first use. */
    readonly ensure: Effect.Effect<DotEnsureResult, DotError>;
    readonly startCall: (input: DotCallStartInput) => Effect.Effect<DotCallStartResult, DotError>;
    readonly stopCall: (input: DotCallSessionInput) => Effect.Effect<void>;
    readonly callEvents: (input: DotCallSessionInput) => Stream.Stream<DotCallEvent, DotError>;
    /** A thread calls the owner through the Dot: a ring, or a line to the voice in a live call. */
    readonly ring: (input: {
      readonly threadId: ThreadId;
      readonly message: string;
    }) => Effect.Effect<"ringing" | "in-call", DotError>;
    /** The rings that wait, as the whole list on every change. */
    readonly rings: Stream.Stream<ReadonlyArray<DotRing>, DotError>;
    readonly workspaceRoot: string;
  }
>()("t3/dot/DotService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const calls = yield* makeDotCalls;
  yield* Effect.addFinalizer(() => calls.stopAll);
  const ringQueue = yield* makeDotRingQueue(random.uuidV4());

  const workspaceRoot = path.join(config.baseDir, "dot");
  const ensureLock = yield* Semaphore.make(1);
  const setupFailed = (cause: unknown) =>
    isDotError(cause) ? cause : new DotError({ reason: "setup", cause });

  const codexInstances = providers.listInstances.pipe(
    Effect.map((instances) =>
      instances.filter((instance) => instance.enabled && instance.codexAppServerLaunch),
    ),
  );

  // The owner's latest Codex thread names the instance, so the Dot runs on the account they use.
  const latestCodexInstance = Effect.fn("DotService.latestCodexInstance")(function* (
    instances: ReadonlyArray<ProviderInstance>,
  ) {
    if (instances.length === 1) return instances[0]!;
    const listed = yield* threads.listProjectThreads({ includeSubagents: false });
    const newest = [...listed].sort(
      (a, b) => b.updatedAt.epochMilliseconds - a.updatedAt.epochMilliseconds,
    );
    for (const entry of newest.slice(0, 50)) {
      const records = yield* threads.getThreadRecords(entry.id, []);
      const match = instances.find(
        (instance) => instance.instanceId === records.thread.providerInstanceId,
      );
      if (match !== undefined) return match;
    }
    return instances[0]!;
  });

  const dotModelSelection = Effect.gen(function* () {
    const instances = yield* codexInstances;
    if (instances.length === 0) return yield* new DotError({ reason: "codex-unavailable" });
    const instance = yield* latestCodexInstance(instances);
    const snapshot = yield* instance.snapshot.getSnapshot;
    const model = pickDotModel(snapshot.models);
    if (model === undefined) return yield* new DotError({ reason: "codex-unavailable" });
    return {
      instanceId: instance.instanceId,
      model: model.slug,
      options: [{ id: "reasoningEffort", value: "low" }],
    } satisfies ModelSelection;
  });

  const writeAgentsFile = Effect.gen(function* () {
    yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true });
    const agentsPath = path.join(workspaceRoot, "AGENTS.md");
    const existing = yield* fileSystem
      .readFileString(agentsPath)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    const next = agentsFileToWrite(existing);
    if (next !== null) yield* fileSystem.writeFileString(agentsPath, next);
  });

  const ensureProject = Effect.gen(function* () {
    const existing = yield* projects.getByWorkspaceRoot(workspaceRoot);
    if (Option.isSome(existing)) return existing.value.id;
    const id = yield* random.uuidV4();
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`dot-project:${id}`),
        projectId: ProjectId.make(id),
        title: "Dot",
        workspaceRoot,
      })
      .pipe(
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({ project: { id: conflict.conflictingProjectId } }),
        }),
      );
    return bootstrapped.project.id;
  });

  const dotThreadOf = (projectId: ProjectId) =>
    threads
      .listProjectThreads({ projectId, includeSubagents: false })
      .pipe(Effect.map((listed) => listed.at(0)?.id));

  /** The one thread that takes voice calls, or undefined before the Dot exists. */
  const canonicalDotThread = projects.getByWorkspaceRoot(workspaceRoot).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.undefined,
        onSome: (project) => dotThreadOf(project.id),
      }),
    ),
  );

  // Before the Dot's folder exists there is no Dot thread, and looking its project up fails.
  const existingDotThread = fileSystem
    .exists(workspaceRoot)
    .pipe(Effect.flatMap((exists) => (exists ? canonicalDotThread : Effect.undefined)));

  const titleOf = (threadId: ThreadId) =>
    threads.getThreadTitles([threadId]).pipe(Effect.map((titles) => titles[threadId] ?? threadId));

  const ring = Effect.fn("DotService.ring")(function* (input: {
    readonly threadId: ThreadId;
    readonly message: string;
  }) {
    const dotThreadId = yield* existingDotThread.pipe(Effect.mapError(setupFailed));
    const title = yield* titleOf(input.threadId).pipe(Effect.mapError(setupFailed));
    return yield* ringQueue.call({ ...input, title, dotThreadId });
  });

  // A thread whose request starts waiting for the owner rings until the request ends.
  yield* Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
    if (event.type === "thread.deleted" || event.type === "thread.archived") {
      return ringQueue.threadGone(event.threadId);
    }
    if (event.type !== "runtime-request.updated") return Effect.void;
    if (threadNews(event) !== "needs-approval") {
      return ringQueue.approvalSettled(event.threadId, event.payload.id);
    }
    return existingDotThread.pipe(
      Effect.flatMap((dotThreadId) =>
        event.threadId === dotThreadId
          ? Effect.void
          : titleOf(event.threadId).pipe(
              Effect.flatMap((title) =>
                ringQueue.approvalPending({
                  threadId: event.threadId,
                  title,
                  requestId: event.payload.id,
                }),
              ),
            ),
      ),
      Effect.catchCause((cause) => Effect.logWarning("The Dot missed an approval ring", { cause })),
    );
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("The Dot stopped watching for rings", { cause })),
    Effect.forkScoped,
  );

  const ensureThread = Effect.fn("DotService.ensureThread")(function* (projectId: ProjectId) {
    const existing = yield* dotThreadOf(projectId);
    if (existing !== undefined) return existing;
    const modelSelection = yield* dotModelSelection;
    const id = yield* random.uuidV4();
    const launched = yield* launcher.launch({
      commandId: CommandId.make(`dot-thread:${id}`),
      projectId,
      title: "Dot",
      modelSelection,
      runtimeMode: "auto",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      createdBy: "user",
      creationSource: "server",
    });
    return launched.threadId;
  });

  const ensure = Effect.gen(function* () {
    yield* writeAgentsFile;
    const projectId = yield* ensureProject;
    const threadId = yield* ensureThread(projectId);
    return { projectId, threadId } satisfies DotEnsureResult;
  }).pipe(
    ensureLock.withPermits(1),
    Effect.mapError(setupFailed),
    Effect.withSpan("DotService.ensure"),
  );

  /** Sends one spoken request into the Dot thread and waits for that run's answer. */
  const relay = Effect.fn("DotService.relay")(function* (input: {
    readonly threadId: ThreadId;
    readonly request: DotRelayRequest;
    readonly requestKey: string;
  }) {
    const { thread } = yield* threads.getThreadRecords(input.threadId, []);
    const sent = yield* threads.sendToThread({
      projectId: thread.projectId,
      commandId: CommandId.make(`dot-relay:${input.requestKey}`),
      threadId: input.threadId,
      messageId: MessageId.make(`dot-relay:${input.requestKey}`),
      text: spokenMessage(input.request.text),
      attachments: [],
      modelSelection: withEffort(thread.modelSelection, input.request.effort),
      mode: "auto",
      createdBy: "user",
      creationSource: "server",
    });
    const waited = yield* threads.waitForThread({
      projectId: thread.projectId,
      threadId: input.threadId,
      runId: sent.run.id,
      timeoutMs: RELAY_RUN_TIMEOUT_MS,
    });
    const { messages } = yield* threads.getThreadRecords(input.threadId, ["messages"]);
    return relayAnswer({ timedOut: waited.timedOut, runId: sent.run.id, messages });
  });

  const startCall = Effect.fn("DotService.startCall")(function* (input: DotCallStartInput) {
    // A call speaks into the thread it names, so only the Dot's thread, which reads back first, may.
    const dotThreadId = yield* canonicalDotThread.pipe(Effect.mapError(setupFailed));
    if (dotThreadId !== input.threadId) return yield* new DotError({ reason: "not-dot-thread" });
    const records = yield* threads
      .getThreadRecords(input.threadId, ["messages"])
      .pipe(Effect.mapError(setupFailed));
    const instance = yield* providers.getInstance(records.thread.providerInstanceId);
    const launch = instance?.enabled === true ? instance.codexAppServerLaunch : undefined;
    if (launch === undefined) return yield* new DotError({ reason: "codex-unavailable" });
    const czech = ownerSpeaksCzech(
      records.messages
        .filter((message) => message.role === "user" && message.createdBy === "user")
        .map((message) => message.text),
    );

    const sessionId = DotCallSessionId.make(yield* random.uuidV4());
    const scope = yield* Scope.make();
    const events = yield* Queue.unbounded<DotCallEvent, Cause.Done>();
    const emit = (event: DotCallEvent) => Queue.offer(events, event).pipe(Effect.asVoid);
    let closedReason: string | null = null;
    // However the call ends, the client hears `closed` last and then the stream ends.
    yield* Scope.addFinalizer(scope, Queue.end(events));
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() => emit({ type: "closed", reason: closedReason })),
    );
    // A handler runs inside the call's own scope, so it ends the call from outside it.
    const endCall = (reason: string | null) =>
      Effect.sync(() => {
        closedReason ??= reason;
      }).pipe(Effect.andThen(Effect.forkDetach(calls.stop(sessionId))), Effect.asVoid);
    yield* Scope.addFinalizer(scope, Effect.logInfo("Dot call ended", { sessionId }));
    yield* calls.begin({ sessionId, scope, events });
    yield* Effect.logInfo("Dot call started", { sessionId });

    const setup = Effect.gen(function* () {
      const { client } = yield* withCodexAppServerClient({ ...launch, cwd: workspaceRoot }).pipe(
        Scope.provide(scope),
      );
      // Codex exiting without a close notification still ends the call.
      yield* client.awaitTermination.pipe(
        Effect.catch(() => endCall("Codex stopped.")),
        Effect.forkIn(scope),
      );
      const answer = yield* Deferred.make<string, DotError>();
      // A newer call or a stop closes this scope mid-setup; the setup then ends at once.
      yield* Scope.addFinalizer(
        scope,
        Deferred.fail(answer, new DotError({ reason: "call-ended" })),
      );

      yield* client.handleServerNotification("thread/realtime/sdp", (payload) =>
        Deferred.succeed(answer, payload.sdp).pipe(Effect.asVoid),
      );
      yield* client.handleServerNotification("thread/realtime/error", (payload) =>
        Deferred.fail(
          answer,
          new DotError({ reason: "refused", codexMessage: payload.message }),
        ).pipe(Effect.andThen(endCall(payload.message))),
      );
      yield* client.handleServerNotification("thread/realtime/closed", (payload) =>
        endCall(payload.reason ?? null),
      );
      // What the voice said and when it began, so the pick-up knows its report was spoken.
      const voiceSaid = yield* PubSub.unbounded<{
        readonly startedAt: number;
        readonly text: string;
      }>();
      let voiceStartedAt: number | null = null;
      yield* client.handleServerNotification("thread/realtime/transcript/delta", (payload) => {
        const role = payload.role;
        if (role !== "user" && role !== "assistant") return Effect.void;
        return Effect.gen(function* () {
          if (role === "assistant" && voiceStartedAt === null) {
            voiceStartedAt = yield* Clock.currentTimeMillis;
          }
          yield* emit({ type: "transcript.delta", role, delta: payload.delta });
        });
      });
      yield* client.handleServerNotification("thread/realtime/transcript/done", (payload) => {
        const role = payload.role;
        if (role !== "user" && role !== "assistant") return Effect.void;
        return Effect.gen(function* () {
          yield* emit({ type: "transcript.done", role, text: payload.text });
          if (role !== "assistant") return;
          // A turn without deltas began when it was done.
          const startedAt = voiceStartedAt ?? (yield* Clock.currentTimeMillis);
          voiceStartedAt = null;
          yield* PubSub.publish(voiceSaid, { startedAt, text: payload.text });
        });
      });
      const started = yield* client.raw
        .request("thread/start", {
          cwd: workspaceRoot,
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          developerInstructions: DOT_RELAY_INSTRUCTIONS,
          dynamicTools: [DOT_RELAY_TOOL],
        })
        .pipe(Effect.flatMap(decodeStartedThread));
      const realtimeThreadId = started.thread.id;
      const lines = spokenLines(czech);
      // Spoken within a second, in the voice's own words: Codex rewords the line and can drop a name.
      const say = (text: string) =>
        client.raw
          .request("thread/realtime/appendSpeech", { threadId: realtimeThreadId, text })
          .pipe(Effect.asVoid);
      // For lines that may be lost: the call goes on without them.
      const sayIfAble = (text: string) =>
        say(text).pipe(
          Effect.catch((error) =>
            Effect.logWarning("The Dot's voice did not take a line", { error }),
          ),
        );
      // The relay helper starts a turn 2 to 3 s before it calls `relay`; the first line goes then,
      // once per question: the next one is due only after a relay answered.
      let ackDue = true;
      yield* client.handleServerNotification("turn/started", (payload) => {
        if (payload.threadId !== realtimeThreadId || !ackDue) return Effect.void;
        ackDue = false;
        return sayIfAble(lines.ack);
      });
      // Registered before the realtime session starts, the only source of tool calls.
      yield* client.handleServerRequest("item/tool/call", (payload) => {
        if (payload.tool !== DOT_RELAY_TOOL.name) {
          return Effect.succeed({
            success: false,
            contentItems: [{ type: "inputText" as const, text: `Unknown tool ${payload.tool}.` }],
          });
        }
        const parsed = parseRelayRequest(payload.arguments);
        if (!parsed.ok) {
          return Effect.succeed({
            success: false,
            contentItems: [{ type: "inputText" as const, text: parsed.error }],
          });
        }
        // A failure is said back as text, so the call survives it.
        return trackRelay(
          emit,
          payload.callId,
          parsed.request,
          sayWhileSlow(
            sayIfAble,
            lines.stillWorking,
            relay({
              threadId: input.threadId,
              request: parsed.request,
              requestKey: `${sessionId}:${payload.callId}`,
            }).pipe(
              Effect.catch((error) => Effect.succeed(error.message)),
              Effect.ensuring(
                Effect.sync(() => {
                  ackDue = true;
                }),
              ),
            ),
          ),
        ).pipe(
          Effect.map((text) => ({
            success: true,
            contentItems: [{ type: "inputText" as const, text }],
          })),
        );
      });
      // Added after the process, so it runs first and Codex hears the stop before it is killed.
      yield* Scope.addFinalizer(
        scope,
        client.raw
          .request("thread/realtime/stop", { threadId: realtimeThreadId })
          .pipe(Effect.timeout(REALTIME_STOP_TIMEOUT), Effect.ignore),
      );

      yield* client.raw.request("thread/realtime/start", {
        threadId: realtimeThreadId,
        version: "v3",
        outputModality: "audio",
        // With the filler on, the voice said "Sending that now" before the Dot had asked for a yes.
        delegationAckFiller: false,
        transport: { type: "webrtc", sdp: input.sdp },
        realtimeStartInstructions: voiceInstructions(czech),
      });

      const tellVoice = (text: string) =>
        client.raw
          .request("thread/realtime/appendText", {
            threadId: realtimeThreadId,
            text,
            role: "developer",
          })
          .pipe(Effect.ignore);
      // While the call is live, a thread that calls the owner is told to the voice, not queued.
      const { waiting: pickedUp, end } = yield* ringQueue.beginCall(tellVoice);
      yield* Scope.addFinalizer(scope, end);
      if (pickedUp.length > 0) {
        const report = { text: pickUpRequest(pickedUp), effort: "low" as const };
        yield* Effect.gen(function* () {
          const answered = yield* trackRelay(
            emit,
            "pick-up",
            report,
            relay({
              threadId: input.threadId,
              request: report,
              requestKey: `${sessionId}:pick-up`,
            }),
          ).pipe(Effect.result, Effect.forkChild);
          yield* Deferred.await(answer).pipe(Effect.ignore);
          yield* Effect.sleep(PICK_UP_SPEECH_DELAY);
          const result = yield* Fiber.join(answered);
          // The rings stay until a report about them reached the voice.
          if (Result.isFailure(result) || !isRelayAnswer(result.success)) {
            yield* Effect.logWarning("The Dot could not report the rings", { result });
            return yield* sayIfAble(lines.pickUpFailed);
          }
          const spokenReport = spokenText(result.success);
          // The voice takes speech it may never say (measured); only a turn that began after the
          // report and sounds like it clears the rings, so an ack or a reply cannot.
          const spoken = yield* Effect.scoped(
            Effect.gen(function* () {
              const heard = yield* PubSub.subscribe(voiceSaid);
              const sentAt = yield* Clock.currentTimeMillis;
              yield* say(spokenReport);
              return yield* Stream.fromSubscription(heard).pipe(
                Stream.filter(
                  (turn) => turn.startedAt >= sentAt && soundsLike(turn.text, spokenReport),
                ),
                Stream.take(1),
                Stream.runDrain,
                Effect.timeoutOption(PICK_UP_SPOKEN_TIMEOUT),
              );
            }),
          );
          if (Option.isNone(spoken)) {
            return yield* Effect.logWarning("The Dot's voice did not say the report");
          }
          yield* ringQueue.delivered(pickedUp);
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("The Dot's voice did not take the report", { error }),
          ),
          Effect.forkIn(scope),
        );
      }

      // Threads that finish or wait during the call reach the voice as context it does not speak.
      const told = new Set<string>();
      yield* Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        const news = event.threadId === input.threadId ? null : threadNews(event);
        const key = newsKey(event);
        if (news === null || told.has(key)) return Effect.void;
        told.add(key);
        return titleOf(event.threadId).pipe(
          Effect.flatMap((title) => tellVoice(voiceContextLine(news, title))),
          Effect.ignore,
        );
      }).pipe(Effect.ignore, Effect.forkIn(scope));

      return yield* Deferred.await(answer);
    }).pipe(
      Effect.mapError((cause) =>
        isDotError(cause) ? cause : new DotError({ reason: "refused", cause }),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const sdp = yield* runCallSetup(setup, calls.stop(sessionId));
    // A newer start took the slot during this setup and already closed this attempt.
    if (calls.get(sessionId) === undefined) return yield* new DotError({ reason: "call-ended" });
    return { sessionId, sdp } satisfies DotCallStartResult;
  });

  const stopCall = (input: DotCallSessionInput) => calls.stop(input.sessionId);

  const callEvents = (input: DotCallSessionInput): Stream.Stream<DotCallEvent, DotError> => {
    const call = calls.get(input.sessionId);
    return call === undefined
      ? Stream.fail(new DotError({ reason: "call-ended" }))
      : Stream.fromQueue(call.events);
  };

  const rings: Stream.Stream<ReadonlyArray<DotRing>, DotError> = ringQueue.changes;

  return DotService.of({ ensure, startCall, stopCall, callEvents, ring, rings, workspaceRoot });
});

export const layer = Layer.effect(DotService, make);
