import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DOT_HANDOVER_MAX_LENGTH,
  type DotVoiceSettings,
  type OrchestrationV2ConversationMessage,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ServerProviderModel,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { generateOrbLook } from "@t3tools/shared/orbLook";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as DotService from "./DotService.ts";
import { HiddenDotProjects } from "./dotThreads.ts";
import { handoverLine } from "./dotVoiceTools.ts";
// Recorded from a live dev server: the Codex provider's model snapshot, as the Dot reads it.
import codexModels from "./fixtures/codex-models.json" with { type: "json" };
// Recorded from `codex app-server` 0.173.0 (paths made neutral): initialize, listVoices, and a
// call's thread/start, realtime start (voice "maple", Chromium's offer), sdp notification (its SDP
// answer, an ended session's ICE credentials, replaced by a marker) and realtime stop.
import codexCall from "./fixtures/codex-call.json" with { type: "json" };
import codexInitialize from "./fixtures/codex-initialize.json" with { type: "json" };
import codexVoices from "./fixtures/codex-realtime-voices.json" with { type: "json" };
// Recorded from `codex app-server` 0.173.0 and 0.174.0 in real voice runs (thread id made the one
// of codex-call.json, paths neutral): the helper's tool calls, a transfer's turn end and next voice
// line, appendText's answer, the voice's lines after a handover and a ring report, and the owner's
// transcribed words before a hang-up and before a transfer.
import codexVoiceTools from "./fixtures/codex-voice-tools.json" with { type: "json" };

const layerPlatformTest = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-dot-service-" });

const codexInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const codexInstance = {
  instanceId: codexInstanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:test" },
  displayName: "Codex test",
  enabled: true,
  snapshot: {
    // The live snapshot is read asynchronously; the yield lets concurrent ensures interleave there.
    getSnapshot: Effect.yieldNow.pipe(
      Effect.as({ models: codexModels as ReadonlyArray<ServerProviderModel> }),
    ),
  } as unknown as ProviderInstance["snapshot"],
  // The Dot only checks that Codex can run; no test here starts a call.
  codexAppServerLaunch: { binaryPath: "codex", environment: {} },
  orchestrationAdapter: {
    instanceId: codexInstanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("no session starts in these tests"),
  } as ProviderAdapter.ProviderAdapterV2["Service"],
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerProviderInstanceRegistry = Layer.merge(
  ModelManifest.layerTest,
  Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === codexInstanceId ? codexInstance : undefined),
    listInstances: Effect.succeed([codexInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  }),
);

const layerCheckpointStore = CheckpointStore.layer.pipe(
  Layer.provide(
    VcsDriverRegistry.layer.pipe(
      Layer.provide(VcsProcess.layer),
      Layer.provide(layerServerConfig),
      Layer.provide(layerPlatformTest),
    ),
  ),
);

/** The orchestration the Dot runs on, on an in-memory database and a fresh T3 home. */
const layerOrchestration = RuntimeLayer.layerDotServiceDependencies.pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService),
  // Launch services a Dot's thread in its own folder does not reach; a call into one dies.
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      // No Dot folder is being cloned.
      Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
      // A Dot's folder is no repository and has no favicon.
      Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({
        invalidate: () => Effect.void,
        readRepositoryIdentity: () => Effect.succeed(null),
        getAvailable: () =>
          Effect.succeed({
            repositoryIdentity: null,
            faviconPath: null,
            repositoryIdentityResolved: true,
          }),
      }),
      WorktreeSetupTracker.layer,
      Layer.mock(TerminalManager.TerminalManager)({}),
      Layer.mock(TextGeneration.TextGeneration)({}),
      ProviderRegistryMock.layer(),
    ),
  ),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStore),
  Layer.provideMerge(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provideMerge(layerProviderInstanceRegistry),
  Layer.provide(
    Layer.mock(GitWorkflow.GitWorkflowService)({
      pruneWorktrees: () => Effect.void,
      // A Dot folder is no repository, so it is on no branch.
      currentBranch: () => Effect.succeed(null),
      createWorktree: () => Effect.die("Dots run in their own folder"),
    }),
  ),
  Layer.provideMerge(layerPlatformTest),
);

/** One DotService instance over the current orchestration, as the server builds it. */
const buildDotService = Layer.build(DotService.layer).pipe(
  Effect.map((context) => Context.get(context, DotService.DotService)),
);

/** A DotService whose first model-selection dispatch is lost, as a dropped command would be. */
const buildDotServiceLosingFirstModelDispatch = Effect.gen(function* () {
  const real = yield* ThreadManagementService.ThreadManagementService;
  let lose = true;
  const threads = ThreadManagementService.ThreadManagementService.of({
    ...real,
    dispatch: (command) => {
      if (command.type !== "thread.model-selection.set" || !lose) return real.dispatch(command);
      lose = false;
      return Effect.die(new Error("the model selection was lost"));
    },
  });
  return yield* Layer.build(
    DotService.layer.pipe(
      Layer.provide(Layer.succeed(ThreadManagementService.ThreadManagementService, threads)),
    ),
  ).pipe(Effect.map((context) => Context.get(context, DotService.DotService)));
});

const archive = (threadId: ThreadId) =>
  Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
    threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make(`test-archive:${threadId}`),
      threadId,
    }),
  );

const jeffSettings = {
  name: "Jeff",
  look: generateOrbLook(7),
  personality: "You are Jeff.",
  voice: {},
};

interface CodexRequest {
  readonly method: string;
  readonly params: unknown;
}

/** The answers recorded from `codex app-server` 0.173.0, by request. */
const recordedAnswers: Record<string, unknown> = {
  initialize: codexInitialize,
  "thread/realtime/listVoices": codexVoices,
  "thread/start": codexCall.threadStart,
  "thread/realtime/start": codexCall.realtimeStart,
  "thread/realtime/stop": codexCall.realtimeStop,
  "thread/realtime/appendText": codexVoiceTools.appendTextResult,
};

interface RecordedToolCall {
  readonly id: number;
  readonly method: string;
  readonly params: object;
}

/**
 * A Codex app-server on stdio answering only recorded frames, and any other request with an error.
 * It keeps each request and counts processes ended with their scope. `silentOn` never answers (a
 * Codex that hangs); `setDown(true)` fails every start (a Codex that cannot run).
 */
const makeFakeCodex = (options: { readonly silentOn?: string } = {}) =>
  Effect.gen(function* () {
    const requests: Array<CodexRequest> = [];
    // Done once Codex holds the request it never answers.
    const silenced = yield* Deferred.make<void>();
    let killed = 0;
    let down = false;
    // The live call's process, for the requests Codex sends T3 during a call.
    let callSend: ((frame: unknown) => Effect.Effect<boolean>) | null = null;
    const toolAnswers = new Map<number, Deferred.Deferred<unknown>>();
    let nextToolId = 1000;
    const waiters: Array<{
      readonly method: string;
      readonly count: number;
      readonly done: Deferred.Deferred<void>;
    }> = [];
    const checkWaiters = () => {
      for (const waiter of waiters) {
        const sent = requests.filter((request) => request.method === waiter.method).length;
        if (sent >= waiter.count) Deferred.doneUnsafe(waiter.done, Effect.void);
      }
    };
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const spawner = ChildProcessSpawner.make(() =>
      Effect.gen(function* () {
        if (down) return yield* Effect.die(new Error("Codex cannot start"));
        const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
        const exited = yield* Deferred.make<void>();
        const send = (frame: unknown) =>
          Queue.offer(stdout, encoder.encode(`${JSON.stringify(frame)}\n`));
        let pending = "";
        const answer = (line: string) =>
          Effect.gen(function* () {
            const frame = JSON.parse(line) as {
              id?: number;
              method?: string;
              params?: unknown;
              result?: unknown;
            };
            if (frame.id === undefined) return;
            if (frame.method === undefined) {
              const waiting = toolAnswers.get(frame.id);
              if (waiting !== undefined) yield* Deferred.succeed(waiting, frame.result);
              return;
            }
            requests.push({ method: frame.method, params: frame.params });
            checkWaiters();
            if (frame.method === options.silentOn) {
              yield* Deferred.succeed(silenced, undefined);
              return;
            }
            const result = recordedAnswers[frame.method];
            yield* send(
              result === undefined
                ? {
                    id: frame.id,
                    error: { code: -32601, message: `not recorded: ${frame.method}` },
                  }
                : { id: frame.id, result },
            );
            if (frame.method === "thread/realtime/start") {
              callSend = send;
              yield* send(codexCall.realtimeSdp);
            }
          });
        const stop = Queue.end(stdout).pipe(Effect.andThen(Deferred.succeed(exited, undefined)));
        // As the platform's spawner does, the process ends with the scope that started it.
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            killed += 1;
          }).pipe(Effect.andThen(stop)),
        );
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Deferred.await(exited).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
          isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
          kill: () => Effect.asVoid(stop),
          unref: Effect.succeed(Effect.void),
          stdin: Sink.forEach((chunk: Uint8Array) => {
            pending += decoder.decode(chunk);
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            return Effect.forEach(
              lines.filter((line) => line.length > 0),
              answer,
              {
                discard: true,
              },
            );
          }),
          stdout: Stream.fromQueue(stdout),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    /**
     * The call's helper calls a tool with a recorded `item/tool/call` frame, under a fresh request
     * id; `args` replaces its arguments where a test needs other ones. The text T3 answers.
     */
    const callTool = (frame: RecordedToolCall, args?: unknown) =>
      Effect.gen(function* () {
        const id = nextToolId++;
        const answer = yield* Deferred.make<unknown>();
        toolAnswers.set(id, answer);
        yield* callSend!({
          ...frame,
          id,
          params: args === undefined ? frame.params : { ...frame.params, arguments: args },
        });
        const result = (yield* Deferred.await(answer)) as {
          readonly contentItems: ReadonlyArray<{ readonly text: string }>;
        };
        return result.contentItems.map((item) => item.text).join("");
      });
    /** Codex sends the live call a recorded notification. */
    const notify = (frame: unknown) => callSend!(frame).pipe(Effect.asVoid);
    /** Waits until T3 sent `count` requests of `method`; their params, in order. */
    const awaitRequests = (method: string, count: number) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        waiters.push({ method, count, done });
        checkWaiters();
        yield* Deferred.await(done);
        return requests.filter((request) => request.method === method).map((r) => r.params);
      });
    return {
      spawner,
      requests,
      silenced,
      callTool,
      notify,
      awaitRequests,
      killed: () => killed,
      setDown: (next: boolean) => {
        down = next;
      },
    };
  });

/** A DotService whose Codex processes are the fake's. */
const buildDotServiceOnFakeCodex = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  Layer.build(
    DotService.layer.pipe(
      Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    ),
  ).pipe(Effect.map((context) => Context.get(context, DotService.DotService)));

const firstList = (dot: DotService.DotService["Service"]) =>
  Stream.runHead(dot.list).pipe(Effect.map(Option.getOrThrow));

it.effect(
  "makes the single Dot of earlier builds the first Dot, with its thread, and again the same",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projects = yield* ProjectService.ProjectService;
      const launcher = yield* ThreadLaunchService.ThreadLaunchService;

      // The Dot as earlier builds left it: a project at `<T3 home>/dot` with one thread.
      const root = path.join(config.baseDir, "dot");
      yield* fileSystem.makeDirectory(root, { recursive: true });
      const { project } = yield* projects.bootstrap({
        commandId: CommandId.make("old-dot-project"),
        projectId: ProjectId.make("old-dot-project"),
        title: "Dot",
        workspaceRoot: root,
      });
      const old = yield* launcher.launch({
        commandId: CommandId.make("old-dot-thread"),
        projectId: project.id,
        title: "Dot",
        modelSelection: { instanceId: codexInstanceId, model: "gpt-6-luna" },
        runtimeMode: "auto",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "server",
      });

      const first = yield* Effect.scoped(buildDotService.pipe(Effect.flatMap(firstList)));
      assert.strictEqual(first.length, 1);
      assert.strictEqual(first[0]!.name, "Dot");
      assert.strictEqual(first[0]!.threadId, old.threadId);
      assert.strictEqual(first[0]!.projectId, project.id);
      assert.strictEqual(first[0]!.workspaceRoot, root);

      // A restart reads dots.json and migrates nothing again.
      const again = yield* Effect.scoped(buildDotService.pipe(Effect.flatMap(firstList)));
      assert.deepStrictEqual(again, first);
    }).pipe(Effect.provide(layerOrchestration)),
);

it.effect("makes one project and one thread when ensure runs several times at once", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const dot = yield* buildDotService;
    const [first] = yield* firstList(dot);

    const ensured = yield* Effect.all(
      Array.from({ length: 4 }, () => dot.ensure({ dotId: first!.id })),
      { concurrency: "unbounded" },
    );

    assert.strictEqual(new Set(ensured.map((result) => result.threadId)).size, 1);
    const { projects: listed } = yield* projects.listPage({ cursor: 0, limit: 50 });
    assert.strictEqual(listed.length, 1);
    const all = yield* threads.listProjectThreads({ includeSubagents: false });
    assert.deepStrictEqual(
      all.map((thread) => thread.id),
      [ensured[0]!.threadId],
    );
    const [stored] = yield* firstList(dot);
    assert.strictEqual(stored!.threadId, ensured[0]!.threadId);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("deletes a Dot by archiving its thread and removing its record", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const dot = yield* buildDotService;
    const jeff = yield* dot.create({
      name: "Jeff",
      look: generateOrbLook(7),
      personality: "You are Jeff.",
      voice: {},
    });
    assert.isNotNull(jeff.threadId);

    yield* dot.remove({ dotId: jeff.id, keep: "archive" });

    const listed = yield* firstList(dot);
    assert.isFalse(listed.some((candidate) => candidate.id === jeff.id));
    const { thread } = yield* threads.getThreadRecords(jeff.threadId!, []);
    assert.isNotNull(thread.archivedAt);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("keeps naming a deleted Dot's project and folder, also after a restart", () =>
  Effect.gen(function* () {
    const dot = yield* buildDotService;
    const jeff = yield* dot.create(jeffSettings);

    yield* dot.remove({ dotId: jeff.id, keep: "archive" });

    for (const service of [dot, yield* buildDotService]) {
      assert.isTrue((yield* service.hiddenProjectIds).has(jeff.projectId!));
      assert.include(yield* service.workspaceRoots, jeff.workspaceRoot);
    }
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("refuses a ring to a Dot deleted while the ring read its thread's title", () =>
  Effect.gen(function* () {
    const real = yield* ThreadManagementService.ThreadManagementService;
    const reading = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    let armed = false;
    const threads = ThreadManagementService.ThreadManagementService.of({
      ...real,
      getThreadTitles: (ids) =>
        armed
          ? Deferred.succeed(reading, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.andThen(real.getThreadTitles(ids)),
            )
          : real.getThreadTitles(ids),
    });
    const dot = yield* Layer.build(
      DotService.layer.pipe(
        Layer.provide(Layer.succeed(ThreadManagementService.ThreadManagementService, threads)),
      ),
    ).pipe(Effect.map((context) => Context.get(context, DotService.DotService)));
    const jeff = yield* dot.create(jeffSettings);

    armed = true;
    const ring = yield* dot
      .ring({ dotId: jeff.id, threadId: ThreadId.make("thread-build"), message: "Done." })
      .pipe(Effect.flip, Effect.forkChild);
    yield* Deferred.await(reading);
    yield* dot.remove({ dotId: jeff.id, keep: "archive" });
    yield* Deferred.succeed(gate, undefined);

    assert.strictEqual((yield* Fiber.join(ring)).reason, "not-found");
    assert.deepStrictEqual(Option.getOrThrow(yield* Stream.runHead(dot.rings)), []);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("its layer provides the Dots' projects to the thread lists", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(DotService.layer);
    const dot = Context.get(context, DotService.DotService);
    const jeff = yield* dot.create(jeffSettings);

    const hidden = yield* Context.get(context, HiddenDotProjects);

    assert.isTrue(hidden.has(jeff.projectId!));
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("heals an archived stored thread: ensure stores a live thread", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const dot = yield* buildDotService;
    const jeff = yield* dot.create(jeffSettings);
    yield* archive(jeff.threadId!);

    const ensured = yield* dot.ensure({ dotId: jeff.id });

    assert.notStrictEqual(ensured.threadId, jeff.threadId);
    const live = yield* threads.listProjectThreads({
      projectId: ensured.projectId,
      includeSubagents: false,
    });
    assert.deepStrictEqual(
      live.map((thread) => thread.id),
      [ensured.threadId],
    );
    const stored = (yield* firstList(dot)).find((candidate) => candidate.id === jeff.id);
    assert.strictEqual(stored!.threadId, ensured.threadId);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("deletes a Dot whose thread is archived already", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const dot = yield* buildDotService;
    const jeff = yield* dot.create(jeffSettings);
    yield* archive(jeff.threadId!);

    yield* dot.remove({ dotId: jeff.id, keep: "archive" });

    const listed = yield* firstList(dot);
    assert.isFalse(listed.some((candidate) => candidate.id === jeff.id));
    const { thread } = yield* threads.getThreadRecords(jeff.threadId!, []);
    assert.isNotNull(thread.archivedAt);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("reconciles the thread's model when an update is retried after a lost dispatch", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const dot = yield* buildDotServiceLosingFirstModelDispatch;
    const jeff = yield* dot.create(jeffSettings);
    const modelOf = (threadId: ThreadId) =>
      threads
        .getThreadRecords(threadId, [])
        .pipe(Effect.map(({ thread }) => thread.modelSelection.model));
    const before = yield* modelOf(jeff.threadId!);
    const update = dot.update({ ...jeffSettings, dotId: jeff.id, voice: { model: "gpt-6-sol" } });

    const lost = yield* Effect.exit(update);
    assert.isTrue(Exit.isFailure(lost));
    assert.strictEqual(yield* modelOf(jeff.threadId!), before);

    yield* update;
    assert.strictEqual(yield* modelOf(jeff.threadId!), "gpt-6-sol");
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("starts a call's realtime session with the Dot's voice", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create({ ...jeffSettings, voice: { voice: "maple" } });

    const started = yield* dot.startCall({ dotId: jeff.id, sdp: "offer-sdp" });
    yield* dot.stopCall({ sessionId: started.sessionId });

    assert.strictEqual(started.sdp, codexCall.realtimeSdp.params.sdp);
    const realtimeStart = codex.requests.find(
      (request) => request.method === "thread/realtime/start",
    );
    assert.strictEqual((realtimeStart?.params as { voice?: string } | undefined)?.voice, "maple");
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("lists the Dots for agents: the first personality line, and inCall during its call", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create({ ...jeffSettings, personality: "  You are Jeff.\nYou build." });
    const [first] = yield* firstList(dot);
    const entries = (inCall: boolean) => [
      { id: first!.id, name: "Dot", personality: "", inCall: false },
      { id: jeff.id, name: "Jeff", personality: "You are Jeff.", inCall },
    ];

    const before = yield* dot.listForAgent;
    const started = yield* dot.startCall({ dotId: jeff.id, sdp: "offer-sdp" });
    const during = yield* dot.listForAgent;
    yield* dot.stopCall({ sessionId: started.sessionId });
    const after = yield* dot.listForAgent;

    assert.deepStrictEqual(before, entries(false));
    assert.deepStrictEqual(during, entries(true));
    assert.deepStrictEqual(after, entries(false));
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

const recordedTools = codexVoiceTools.toolCalls;
// The owner's own transcribed words, as Codex sent them: hang-up and transfer run only on these.
const ownerSaid = codexVoiceTools.owner;

/** Moves the test clock a second at a time until the fiber is done, at most a minute. */
const adjustUntilDone = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.gen(function* () {
    for (let second = 0; second < 60; second++) {
      if (fiber.pollUnsafe() !== undefined) break;
      yield* TestClock.adjust("1 second");
    }
    return yield* Fiber.join(fiber);
  });

it.effect("the voice's hang_up answers goodbye and ends the call after its last line", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create(jeffSettings);
    const inCall = dot.listForAgent.pipe(
      Effect.map((dots) => dots.find((candidate) => candidate.id === jeff.id)!.inCall),
    );
    const started = yield* dot.startCall({ dotId: jeff.id, sdp: "offer-sdp" });
    const events = yield* dot
      .callEvents({ sessionId: started.sessionId })
      .pipe(Stream.runCollect, Effect.forkChild);

    yield* codex.notify(ownerSaid.goodbye);
    assert.strictEqual(yield* codex.callTool(recordedTools.hang_up), "Bye.");
    // The voice still says the goodbye.
    assert.isTrue(yield* inCall);
    yield* TestClock.adjust("15 seconds");

    const closed = (yield* Fiber.join(events)).at(-1);
    assert.deepStrictEqual(closed, { type: "closed", reason: "Hung up by the voice." });
    assert.isFalse(yield* inCall);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("ends a transferred call once the helper's turn ended and the voice said its line", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create(jeffSettings);
    const [first] = yield* firstList(dot);
    const started = yield* dot.startCall({ dotId: first!.id, sdp: "offer-sdp" });
    const events = yield* dot
      .callEvents({ sessionId: started.sessionId })
      .pipe(Stream.runCollect, Effect.forkChild);
    const { toolCall, turnCompleted, transcriptDone } = codexVoiceTools.lastLine;
    const activeDot = Stream.runHead(dot.active).pipe(Effect.map(Option.getOrThrow));
    assert.strictEqual(yield* activeDot, first!.id);

    yield* codex.notify(ownerSaid.transfer);
    assert.strictEqual(yield* codex.callTool(toolCall), "Transferring you to Jeff.");
    // The transfer makes Jeff the Active Dot at once.
    assert.strictEqual(yield* activeDot, jeff.id);
    // A line before the helper's turn ended is not the last one.
    yield* codex.notify(transcriptDone);
    yield* codex.notify(turnCompleted);
    assert.isUndefined(events.pollUnsafe());
    yield* codex.notify(transcriptDone);

    // No clock moves: the call ends on the voice's line, not on the 15 s deadline.
    assert.deepStrictEqual((yield* Fiber.join(events)).at(-1), {
      type: "closed",
      reason: "Transferred to Jeff.",
      transfer: {
        dotId: jeff.id,
        handover: { fromDotId: first!.id, text: toolCall.params.arguments.handover },
      },
    });
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("the first end of a call wins whole: a later end keeps its reason and transfer", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create(jeffSettings);
    const [first] = yield* firstList(dot);
    const started = yield* dot.startCall({ dotId: first!.id, sdp: "offer-sdp" });
    const events = yield* dot
      .callEvents({ sessionId: started.sessionId })
      .pipe(Stream.runCollect, Effect.forkChild);

    yield* codex.notify(ownerSaid.transfer);
    yield* codex.callTool(recordedTools.transfer);
    // The owner asked for a transfer, not a goodbye: the helper's hang-up does not run.
    assert.strictEqual(
      yield* codex.callTool(recordedTools.hang_up),
      "Not hanging up: you did not say goodbye.",
    );
    // The owner's client stops the call before the voice's last line.
    yield* dot.stopCall({ sessionId: started.sessionId });

    assert.deepStrictEqual((yield* Fiber.join(events)).at(-1), {
      type: "closed",
      reason: "Transferred to Jeff.",
      transfer: {
        dotId: jeff.id,
        handover: {
          fromDotId: first!.id,
          text: recordedTools.transfer.params.arguments.handover,
        },
      },
    });
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("the voice lists the Dots and refuses a transfer to an unknown Dot or itself", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create({ ...jeffSettings, personality: "You are Jeff.\nYou build." });
    const [first] = yield* firstList(dot);
    const started = yield* dot.startCall({ dotId: first!.id, sdp: "offer-sdp" });
    const events = yield* dot
      .callEvents({ sessionId: started.sessionId })
      .pipe(Stream.runCollect, Effect.forkChild);
    const { handover } = recordedTools.transfer.params.arguments;
    const transferTo = (name: string) =>
      codex.callTool(recordedTools.transfer, { dot: name, handover });

    assert.strictEqual(
      yield* codex.callTool(recordedTools.list_dots),
      "The Dots: Dot (this one); Jeff: You are Jeff.",
    );
    assert.strictEqual(
      yield* transferTo("Anna"),
      "There is no Dot named Anna. The Dots are: Dot, Jeff.",
    );
    assert.strictEqual(yield* transferTo("dot"), "This is Dot already.");
    // Refused transfers leave the call as it is.
    yield* TestClock.adjust("15 seconds");
    assert.isTrue((yield* dot.listForAgent).find((entry) => entry.id === first!.id)!.inCall);

    // Speech-to-text spelled the name otherwise: the one Dot that sounds alike takes the call.
    yield* codex.notify(ownerSaid.transfer);
    assert.strictEqual(yield* transferTo("Geoff"), "Transferring you to Jeff.");
    yield* TestClock.adjust("15 seconds");

    assert.deepStrictEqual((yield* Fiber.join(events)).at(-1), {
      type: "closed",
      reason: "Transferred to Jeff.",
      transfer: { dotId: jeff.id, handover: { fromDotId: first!.id, text: handover } },
    });
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("caps the handover the voice gives a transfer", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    yield* dot.create(jeffSettings);
    const [first] = yield* firstList(dot);
    const started = yield* dot.startCall({ dotId: first!.id, sdp: "offer-sdp" });
    const events = yield* dot
      .callEvents({ sessionId: started.sessionId })
      .pipe(Stream.runCollect, Effect.forkChild);

    yield* codex.notify(ownerSaid.transfer);
    yield* codex.callTool(recordedTools.transfer, {
      dot: "Jeff",
      handover: `  ${"a".repeat(400)}`,
    });
    yield* TestClock.adjust("15 seconds");

    const closed = (yield* Fiber.join(events)).at(-1);
    assert.strictEqual(
      closed?.type === "closed" ? closed.transfer?.handover.text : undefined,
      "a".repeat(DOT_HANDOVER_MAX_LENGTH),
    );
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("the voice's who_called names only this Dot's rings", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create(jeffSettings);
    const [first] = yield* firstList(dot);
    const started = yield* dot.startCall({ dotId: first!.id, sdp: "offer-sdp" });

    assert.strictEqual(yield* codex.callTool(recordedTools.who_called), "No thread called.");
    yield* dot.ring({ dotId: jeff.id, threadId: ThreadId.make("thread-build"), message: "Built." });
    yield* dot.ring({ dotId: first!.id, threadId: ThreadId.make("thread-docs"), message: "Docs." });

    assert.strictEqual(
      yield* codex.callTool(recordedTools.who_called),
      'Waiting: "thread-docs": Docs.',
    );
    yield* dot.stopCall({ sessionId: started.sessionId });
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

/**
 * A DotService whose Dot thread answers every spoken message at once with `answer`, as its agent's
 * run would: the relay sees a finished run whose last assistant message is `answer`.
 */
const buildDotServiceAnswering = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  answer: string,
) =>
  Effect.gen(function* () {
    const real = yield* ThreadManagementService.ThreadManagementService;
    const runId = RunId.make("run-report");
    const threads = ThreadManagementService.ThreadManagementService.of({
      ...real,
      sendToThread: () =>
        Effect.succeed({
          run: { id: runId },
        } as ThreadManagementService.ThreadManagementSendResult),
      waitForThread: (input) =>
        Effect.succeed({ threadId: input.threadId, run: null, timedOut: false }),
      // The relay reads the thread, then its messages; only the messages get the answer.
      getThreadRecords: ((threadId: ThreadId, include: ReadonlyArray<"messages">) =>
        real.getThreadRecords(threadId, include).pipe(
          Effect.map((records) =>
            include.includes("messages")
              ? {
                  ...records,
                  messages: [
                    ...records.messages,
                    {
                      role: "assistant",
                      text: answer,
                      runId,
                    } as OrchestrationV2ConversationMessage,
                  ],
                }
              : records,
          ),
        )) as typeof real.getThreadRecords,
    });
    return yield* Layer.build(
      DotService.layer.pipe(
        Layer.provide(Layer.succeed(ThreadManagementService.ThreadManagementService, threads)),
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      ),
    ).pipe(Effect.map((context) => Context.get(context, DotService.DotService)));
  });

it.effect(
  "a transferred call says the handover first, then the ring report, which who_called then names",
  () =>
    Effect.gen(function* () {
      const codex = yield* makeFakeCodex();
      const { handover, report } = codexVoiceTools;
      const dot = yield* buildDotServiceAnswering(codex.spawner, report.text);
      const jeff = yield* dot.create(jeffSettings);
      const [firstDot] = yield* firstList(dot);
      yield* dot.ring({
        dotId: jeff.id,
        threadId: ThreadId.make("thread-build"),
        message: "the build passed, ready to deploy",
      });

      const started = yield* dot.startCall({
        dotId: jeff.id,
        sdp: "offer-sdp",
        handover: { fromDotId: firstDot!.id, text: handover.handover },
      });
      const [first] = yield* adjustUntilDone(
        yield* codex.awaitRequests("thread/realtime/appendText", 1).pipe(Effect.forkChild),
      );
      assert.deepStrictEqual(first, {
        threadId: codexCall.threadStart.thread.id,
        text: handoverLine("Dot", handover.handover),
        role: "developer",
      });
      // The voice greets with the handover; only then does the report go.
      yield* codex.notify(handover.transcriptDone);
      const sent = yield* codex.awaitRequests("thread/realtime/appendText", 2);
      assert.include((sent[1] as { readonly text: string }).text, report.text);
      yield* codex.notify(report.transcriptDone);
      yield* dot.rings.pipe(
        Stream.filter((waiting) => waiting.length === 0),
        Stream.runHead,
      );

      assert.strictEqual(
        yield* codex.callTool(codexVoiceTools.toolCalls.who_called),
        'Reported in this call: "thread-build": the build passed, ready to deploy',
      );
      yield* dot.stopCall({ sessionId: started.sessionId });
    }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("fails the window's voice listing when Codex does not answer, and ends that Codex", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex({ silentOn: "thread/realtime/listVoices" });
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);

    const listing = yield* Effect.forkChild(Effect.flip(dot.voiceOptions({ dotId: null })));
    // The clock moves once Codex holds the request, so the timeout is what ends the wait.
    yield* Deferred.await(codex.silenced);
    yield* TestClock.adjust("16 seconds");
    const error = yield* Fiber.join(listing);

    assert.strictEqual(error.reason, "codex-timeout");
    assert.isAtLeast(codex.killed(), 1);
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect(
  "refuses a voice Codex does not list or that never connects, and a tier the model lacks",
  () =>
    Effect.gen(function* () {
      const codex = yield* makeFakeCodex();
      const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
      const refused = (voice: DotVoiceSettings) =>
        dot.create({ ...jeffSettings, voice }).pipe(
          Effect.flip,
          Effect.map((error) => [error.reason, error.value]),
        );

      assert.deepStrictEqual(yield* refused({ voice: "nobody" }), ["unknown-voice", "nobody"]);
      // Codex lists marin, but a call with it fails on the realtime handshake.
      assert.deepStrictEqual(yield* refused({ voice: "marin" }), ["unknown-voice", "marin"]);
      assert.notInclude((yield* dot.voiceOptions({ dotId: null })).voices, "marin");
      // gpt-6-luna offers the tiers default and priority.
      assert.deepStrictEqual(yield* refused({ model: "gpt-6-luna", serviceTier: "flex" }), [
        "unknown-service-tier",
        "flex",
      ]);
      assert.deepStrictEqual(yield* refused({ model: "gpt-0" }), ["unknown-model", "gpt-0"]);
      const jeff = yield* dot.create(jeffSettings);
      const update = yield* dot
        .update({ ...jeffSettings, dotId: jeff.id, voice: { voice: "nobody" } })
        .pipe(Effect.flip);
      assert.strictEqual(update.reason, "unknown-voice");
      assert.strictEqual(
        (yield* firstList(dot)).filter((candidate) => candidate.name === "Jeff").length,
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("clears a tier the Dot no longer sets from its thread when the model changes", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const dot = yield* buildDotService;
    const jeff = yield* dot.create({
      ...jeffSettings,
      voice: { model: "gpt-6.2-sol", serviceTier: "priority" },
    });
    const optionsOf = (threadId: ThreadId) =>
      threads
        .getThreadRecords(threadId, [])
        .pipe(Effect.map(({ thread }) => thread.modelSelection));
    assert.isTrue(
      ((yield* optionsOf(jeff.threadId!)).options ?? []).some(
        (option) => option.id === "serviceTier" && option.value === "priority",
      ),
    );

    yield* dot.update({ ...jeffSettings, dotId: jeff.id, voice: { model: "gpt-6-luna" } });

    const after = yield* optionsOf(jeff.threadId!);
    assert.strictEqual(after.model, "gpt-6-luna");
    assert.isFalse((after.options ?? []).some((option) => option.id === "serviceTier"));
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);

it.effect("renames a Dot while Codex cannot start, and checks only a changed voice", () =>
  Effect.gen(function* () {
    const codex = yield* makeFakeCodex();
    const dot = yield* buildDotServiceOnFakeCodex(codex.spawner);
    const jeff = yield* dot.create({ ...jeffSettings, voice: { voice: "maple" } });
    codex.setDown(true);

    const renamed = yield* dot.update({
      ...jeffSettings,
      name: "Jeff Prime",
      dotId: jeff.id,
      voice: jeff.voice,
    });
    const revoiced = yield* Effect.exit(
      dot.update({ ...jeffSettings, dotId: jeff.id, voice: { voice: "juniper" } }),
    );

    assert.strictEqual(renamed.name, "Jeff Prime");
    assert.isTrue(Exit.isFailure(revoiced));
    const stored = (yield* firstList(dot)).find((candidate) => candidate.id === jeff.id);
    assert.strictEqual(stored?.voice.voice, "maple");
  }).pipe(Effect.scoped, Effect.provide(layerOrchestration)),
);
