import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProviderModel,
  type ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { generateOrbLook } from "@t3tools/shared/orbLook";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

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
// Recorded from a live dev server: the Codex provider's model snapshot, as the Dot reads it.
import codexModels from "./fixtures/codex-models.json" with { type: "json" };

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

    yield* dot.remove({ dotId: jeff.id });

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

    yield* dot.remove({ dotId: jeff.id });

    for (const service of [dot, yield* buildDotService]) {
      assert.isTrue((yield* service.hiddenProjectIds).has(jeff.projectId!));
      assert.include(yield* service.workspaceRoots, jeff.workspaceRoot);
    }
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

    yield* dot.remove({ dotId: jeff.id });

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
