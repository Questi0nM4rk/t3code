import {
  CommandId,
  Dot,
  type DotCallEvent,
  DotCallSessionId,
  type DotCallSessionInput,
  type DotCallStartInput,
  type DotCallStartResult,
  type DotCreateInput,
  type DotEnsureResult,
  DotError,
  DotId,
  type DotIdInput,
  type DotRing,
  type DotSettings,
  type DotUpdateInput,
  type DotVoiceSettings,
  MessageId,
  type ModelSelection,
  ProjectId,
  type ServerProviderModel,
  type ThreadId,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { generateOrbLook, orbLookProblems, orbSeed } from "@t3tools/shared/orbLook";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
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
  isRelayAnswer,
  ownerSpeaksCzech,
  pickUpReportLine,
  soundsLike,
  parseRelayRequest,
  relayAnswer,
  spokenLines,
  spokenMessage,
  voiceInstructions,
} from "./dotRelay.ts";
import { makeDotRingQueue, pickUpRequest, runRingReports } from "./dotRings.ts";

const RELAY_RUN_TIMEOUT_MS = 15 * 60_000;
const REALTIME_STOP_TIMEOUT = "3 seconds";
/**
 * The voice dropped a line handed to it in the first second or so of a call and took one handed
 * 3.5 s after connecting (measured), so the pick-up report waits at least this long after the answer.
 */
const PICK_UP_REPORT_DELAY = "4 seconds";
/** A report the voice has not said by then was not heard, and its rings keep ringing. */
const PICK_UP_SPOKEN_TIMEOUT = "20 seconds";

const isDotError = Schema.is(DotError);

const decodeStartedThread = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) }),
);

/** `<T3 home>/dots.json`: every Dot, in the order the owner made them. */
const DotsFileJson = Schema.fromJsonString(Schema.Struct({ dots: Schema.Array(Dot) }));
const decodeDotsFile = Schema.decodeUnknownEffect(DotsFileJson);
const encodeDotsFile = Schema.encodeEffect(DotsFileJson);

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

function withOption(selection: ModelSelection, id: string, value: string): ModelSelection {
  const options = Array.isArray(selection.options) ? selection.options : [];
  return {
    ...selection,
    options: [...options.filter((option) => option.id !== id), { id, value }],
  };
}

function withEffort(selection: ModelSelection, effort: DotRelayRequest["effort"]): ModelSelection {
  return withOption(selection, "reasoningEffort", effort);
}

function threadSettingsChanged(before: DotVoiceSettings, after: DotVoiceSettings): boolean {
  return (
    before.model !== after.model ||
    before.reasoningEffort !== after.reasoningEffort ||
    before.serviceTier !== after.serviceTier
  );
}

/** The Dot's own model, effort and service tier over a selection, each only when it has one. */
function withDotVoice(selection: ModelSelection, voice: DotVoiceSettings): ModelSelection {
  let next = voice.model === undefined ? selection : { ...selection, model: voice.model };
  if (voice.reasoningEffort !== undefined) {
    next = withOption(next, "reasoningEffort", voice.reasoningEffort);
  }
  if (voice.serviceTier !== undefined) next = withOption(next, "serviceTier", voice.serviceTier);
  return next;
}

export class DotService extends Context.Service<
  DotService,
  {
    /** Every Dot, as the whole list on every change. */
    readonly list: Stream.Stream<ReadonlyArray<Dot>, DotError>;
    /** A new Dot with its hidden folder, project and one thread. */
    readonly create: (input: DotCreateInput) => Effect.Effect<Dot, DotError>;
    readonly update: (input: DotUpdateInput) => Effect.Effect<Dot, DotError>;
    /** Removes the Dot and archives its thread, so its history stays. */
    readonly remove: (input: DotIdInput) => Effect.Effect<void, DotError>;
    /** A Dot's hidden project and its one thread, created on first use. */
    readonly ensure: (input: DotIdInput) => Effect.Effect<DotEnsureResult, DotError>;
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
    /** The first Dot's folder; every other Dot's folder sits beside it as `<workspaceRoot>-<id>`. */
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
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const calls = yield* makeDotCalls;
  yield* Effect.addFinalizer(() => calls.stopAll);
  const ringQueue = yield* makeDotRingQueue(random.uuidV4());

  const workspaceRoot = path.join(config.baseDir, "dot");
  const dotsFile = path.join(config.baseDir, "dots.json");
  // One writer at a time for the Dots, their folders, projects and threads.
  const storeLock = yield* Semaphore.make(1);
  const dots = yield* SubscriptionRef.make<ReadonlyArray<Dot>>([]);
  let loaded = false;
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

  const writeAgentsFile = Effect.fn("DotService.writeAgentsFile")(function* (dot: Dot) {
    yield* fileSystem.makeDirectory(dot.workspaceRoot, { recursive: true });
    const agentsPath = path.join(dot.workspaceRoot, "AGENTS.md");
    const existing = yield* fileSystem
      .readFileString(agentsPath)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    const next = agentsFileToWrite(existing, dot.personality);
    if (next !== null) yield* fileSystem.writeFileString(agentsPath, next);
  });

  const ensureProject = Effect.fn("DotService.ensureProject")(function* (dot: Dot) {
    const existing = yield* projects.getByWorkspaceRoot(dot.workspaceRoot);
    if (Option.isSome(existing)) return existing.value.id;
    const id = yield* random.uuidV4();
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`dot-project:${id}`),
        projectId: ProjectId.make(id),
        title: dot.name,
        workspaceRoot: dot.workspaceRoot,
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

  const launchThread = Effect.fn("DotService.launchThread")(function* (
    dot: Dot,
    projectId: ProjectId,
  ) {
    const modelSelection = withDotVoice(yield* dotModelSelection, dot.voice);
    const id = yield* random.uuidV4();
    const launched = yield* launcher.launch({
      commandId: CommandId.make(`dot-thread:${id}`),
      projectId,
      title: dot.name,
      modelSelection,
      runtimeMode: "auto",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      createdBy: "user",
      creationSource: "server",
    });
    return launched.threadId;
  });

  /** The single Dot of earlier builds, at `<T3 home>/dot` with its thread, becomes the first Dot. */
  const migrate = Effect.gen(function* () {
    // Before the old Dot's folder exists there is no old Dot, and looking its project up fails.
    const project = (yield* fileSystem.exists(workspaceRoot))
      ? Option.getOrUndefined(yield* projects.getByWorkspaceRoot(workspaceRoot))
      : undefined;
    const threadId = project === undefined ? undefined : yield* dotThreadOf(project.id);
    const first: Dot = {
      id: DotId.make(yield* random.uuidV4()),
      name: "Dot",
      // The look the Dot had: seeded from its thread's id.
      look: generateOrbLook(orbSeed(threadId ?? "dot")),
      personality: "",
      voice: {},
      workspaceRoot,
      projectId: project?.id ?? null,
      threadId: threadId ?? null,
    };
    yield* Effect.logInfo("The Dot became the first of several Dots", {
      dotId: first.id,
      threadId: first.threadId,
    });
    return [first];
  });

  const save = (list: ReadonlyArray<Dot>) =>
    encodeDotsFile({ dots: list }).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: dotsFile, contents })),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.andThen(SubscriptionRef.set(dots, list)),
    );

  /** The Dots, read once from `dots.json`, or migrated from the single Dot when it is missing. */
  const load = Effect.gen(function* () {
    if (loaded) return yield* SubscriptionRef.get(dots);
    const text = yield* fileSystem
      .readFileString(dotsFile)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    const list = text === null ? yield* migrate : (yield* decodeDotsFile(text)).dots;
    if (text === null) yield* save(list);
    else yield* SubscriptionRef.set(dots, list);
    loaded = true;
    return list;
  });

  /** Runs one change of the Dots alone, on the loaded list. */
  const withDots = <A, E>(
    name: string,
    f: (list: ReadonlyArray<Dot>) => Effect.Effect<A, E>,
  ): Effect.Effect<A, DotError> =>
    load.pipe(
      Effect.flatMap(f),
      storeLock.withPermits(1),
      Effect.mapError(setupFailed),
      Effect.withSpan(`DotService.${name}`),
    );

  const find = (list: ReadonlyArray<Dot>, dotId: DotId) => {
    const dot = list.find((candidate) => candidate.id === dotId);
    return dot === undefined
      ? Effect.fail(new DotError({ reason: "not-found" }))
      : Effect.succeed(dot);
  };

  const replace = (list: ReadonlyArray<Dot>, dot: Dot) =>
    list.map((candidate) => (candidate.id === dot.id ? dot : candidate));

  const checkLook = (settings: DotSettings) =>
    orbLookProblems(settings.look).length === 0
      ? Effect.void
      : Effect.fail(new DotError({ reason: "invalid-look" }));

  /** Writes the Dot's AGENTS.md and makes its project and one thread when they are missing. */
  const ensureUnlocked = Effect.fn("DotService.ensureDot")(function* (dot: Dot) {
    yield* writeAgentsFile(dot);
    const projectId = dot.projectId ?? (yield* ensureProject(dot));
    const threadId =
      dot.threadId ?? (yield* dotThreadOf(projectId)) ?? (yield* launchThread(dot, projectId));
    return { ...dot, projectId, threadId };
  });

  const ensure = (input: DotIdInput) =>
    withDots("ensure", (list) =>
      Effect.gen(function* () {
        const dot = yield* find(list, input.dotId);
        const ensured = yield* ensureUnlocked(dot);
        if (ensured.projectId !== dot.projectId || ensured.threadId !== dot.threadId) {
          yield* save(replace(list, ensured));
        }
        return {
          projectId: ensured.projectId,
          threadId: ensured.threadId,
        } satisfies DotEnsureResult;
      }),
    );

  const create = (input: DotCreateInput) =>
    withDots("create", (list) =>
      Effect.gen(function* () {
        yield* checkLook(input);
        const id = DotId.make(yield* random.uuidV4());
        const dot = yield* ensureUnlocked({
          ...input,
          id,
          workspaceRoot: `${workspaceRoot}-${id}`,
          projectId: null,
          threadId: null,
        });
        yield* save([...list, dot]);
        return dot;
      }),
    );

  const update = (input: DotUpdateInput) =>
    withDots("update", (list) =>
      Effect.gen(function* () {
        yield* checkLook(input);
        const { dotId, ...settings } = input;
        const before = yield* find(list, dotId);
        const dot: Dot = { ...before, ...settings };
        yield* writeAgentsFile(dot);
        if (dot.threadId !== null && threadSettingsChanged(before.voice, dot.voice)) {
          const { thread } = yield* threads.getThreadRecords(dot.threadId, []);
          yield* threads.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`dot-model:${yield* random.uuidV4()}`),
            threadId: dot.threadId,
            modelSelection: withDotVoice(thread.modelSelection, dot.voice),
          });
        }
        yield* save(replace(list, dot));
        return dot;
      }),
    );

  const remove = (input: DotIdInput) =>
    withDots("remove", (list) =>
      Effect.gen(function* () {
        const dot = yield* find(list, input.dotId);
        if (dot.threadId !== null) {
          yield* threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make(`dot-archive:${yield* random.uuidV4()}`),
            threadId: dot.threadId,
          });
        }
        yield* save(list.filter((candidate) => candidate.id !== dot.id));
        yield* Effect.logInfo("Dot deleted, its thread archived", {
          dotId: dot.id,
          threadId: dot.threadId,
        });
      }),
    );

  const list: Stream.Stream<ReadonlyArray<Dot>, DotError> = Stream.unwrap(
    load.pipe(
      storeLock.withPermits(1),
      Effect.mapError(setupFailed),
      Effect.as(SubscriptionRef.changes(dots)),
    ),
  );

  const titleOf = (threadId: ThreadId) =>
    threads.getThreadTitles([threadId]).pipe(Effect.map((titles) => titles[threadId] ?? threadId));

  const ring = Effect.fn("DotService.ring")(function* (input: {
    readonly threadId: ThreadId;
    readonly message: string;
  }) {
    const known = yield* load.pipe(storeLock.withPermits(1), Effect.mapError(setupFailed));
    const dotThreadIds = known.flatMap((dot) => (dot.threadId === null ? [] : [dot.threadId]));
    const title = yield* titleOf(input.threadId).pipe(Effect.mapError(setupFailed));
    return yield* ringQueue.call({ ...input, title, dotThreadIds });
  });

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
      // Queued after any run the Dot has going, so a question and a ring report never share a run.
      mode: "queue",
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
    // A call speaks into the called Dot's one thread, and runs in that Dot's folder.
    const { threadId: dotThreadId } = yield* ensure({ dotId: input.dotId });
    const dotRoot = (yield* SubscriptionRef.get(dots)).find(
      (dot) => dot.id === input.dotId,
    )?.workspaceRoot;
    if (dotRoot === undefined) return yield* new DotError({ reason: "not-found" });
    const records = yield* threads
      .getThreadRecords(dotThreadId, ["messages"])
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
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() => Effect.logInfo("Dot call ended", { sessionId, reason: closedReason })),
    );
    yield* calls.begin({ sessionId, scope, events });
    yield* Effect.logInfo("Dot call started", { sessionId });

    const setup = Effect.gen(function* () {
      const { client } = yield* withCodexAppServerClient({ ...launch, cwd: dotRoot }).pipe(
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
      yield* client.handleServerNotification("thread/realtime/transcript/delta", (payload) =>
        payload.role === "user" || payload.role === "assistant"
          ? emit({ type: "transcript.delta", role: payload.role, delta: payload.delta })
          : Effect.void,
      );
      // What the voice said, so the pick-up knows its report was spoken.
      const voiceSaid = yield* PubSub.unbounded<string>();
      yield* client.handleServerNotification("thread/realtime/transcript/done", (payload) =>
        payload.role === "assistant"
          ? emit({ type: "transcript.done", role: "assistant", text: payload.text }).pipe(
              Effect.andThen(PubSub.publish(voiceSaid, payload.text)),
            )
          : payload.role === "user"
            ? emit({ type: "transcript.done", role: payload.role, text: payload.text })
            : Effect.void,
      );
      const started = yield* client.raw
        .request("thread/start", {
          cwd: dotRoot,
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          developerInstructions: DOT_RELAY_INSTRUCTIONS,
          dynamicTools: [DOT_RELAY_TOOL],
        })
        .pipe(Effect.flatMap(decodeStartedThread));
      const realtimeThreadId = started.thread.id;
      const lines = spokenLines(czech);
      // Spoken within a second, in the voice's own words; a lost line does not end the call.
      const say = (text: string) =>
        client.raw
          .request("thread/realtime/appendSpeech", { threadId: realtimeThreadId, text })
          .pipe(
            Effect.asVoid,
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
        // A notification handler runs on the loop that reads Codex's output, so awaiting a request
        // here waits for a response only that loop can read: the call went silent for good.
        return say(lines.ack).pipe(Effect.forkIn(scope), Effect.asVoid);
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
            say,
            lines.stillWorking,
            relay({
              threadId: dotThreadId,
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

      // Hands the voice the report and waits for it to say something that carries the report's
      // words; a call whose voice stays silent (a dead microphone track, measured) keeps the rings.
      const reportToVoice = (report: string, inCall: boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const heard = yield* PubSub.subscribe(voiceSaid);
            yield* client.raw.request("thread/realtime/appendText", {
              threadId: realtimeThreadId,
              text: pickUpReportLine(report, inCall),
              role: "developer",
            });
            const spoken = yield* Stream.fromSubscription(heard).pipe(
              Stream.filter((said) => soundsLike(said, report)),
              Stream.take(1),
              Stream.runDrain,
              Effect.timeoutOption(PICK_UP_SPOKEN_TIMEOUT),
            );
            return Option.isSome(spoken);
          }),
        );
      // The voice drops a line in the first seconds of a call, so no report goes before then.
      const reportable = yield* Deferred.make<void>();
      yield* Deferred.await(answer).pipe(
        Effect.andThen(Effect.sleep(PICK_UP_REPORT_DELAY)),
        Effect.andThen(Deferred.succeed(reportable, undefined)),
        Effect.ignore,
        Effect.forkIn(scope),
      );
      // One report at a time: the Dot reports the rings in its thread (after any run it has going),
      // and its answer reaches the voice as developer context that asks for it at once, which the
      // voice spoke more faithfully than speakable text. The rings clear only when the voice said it.
      const end = yield* ringQueue.beginCall;
      yield* Scope.addFinalizer(scope, end);
      yield* runRingReports(ringQueue, {
        ask: (batch, { round, pickUp }) => {
          const report = { text: pickUpRequest(batch, !pickUp), effort: "low" as const };
          return trackRelay(
            emit,
            `rings:${round}`,
            report,
            relay({
              threadId: dotThreadId,
              request: report,
              requestKey: `${sessionId}:rings:${round}`,
            }),
          ).pipe(
            Effect.flatMap((text) =>
              isRelayAnswer(text)
                ? Effect.succeed<string | null>(text)
                : Effect.logWarning("The Dot could not report the rings", { text }).pipe(
                    Effect.as(null),
                  ),
            ),
            Effect.catch((error) =>
              Effect.logWarning("The Dot's report did not reach the voice", { error }).pipe(
                Effect.as(null),
              ),
            ),
          );
        },
        tell: (text, { pickUp }) =>
          Deferred.await(reportable).pipe(
            Effect.andThen(reportToVoice(text, !pickUp)),
            Effect.tap((spoken) =>
              spoken ? Effect.void : Effect.logWarning("The Dot's voice did not say the report"),
            ),
            Effect.catch((error) =>
              Effect.logWarning("The Dot's report did not reach the voice", { error }).pipe(
                Effect.as(false),
              ),
            ),
          ),
      }).pipe(Effect.forkIn(scope));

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

  return DotService.of({
    list,
    create,
    update,
    remove,
    ensure,
    startCall,
    stopCall,
    callEvents,
    ring,
    rings,
    workspaceRoot,
  });
});

export const layer = Layer.effect(DotService, make);
