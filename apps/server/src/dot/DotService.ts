import {
  CommandId,
  Dot,
  type DotCallEvent,
  DotCallSessionId,
  type RunId,
  type DotCallSessionInput,
  type DotCallStartInput,
  type DotCallStartResult,
  type DotCallTransfer,
  type DotCreateInput,
  type DotEnsureResult,
  DotError,
  DotId,
  type DotIdInput,
  type DotRing,
  type DotSettings,
  type DotUpdateInput,
  type DotVoiceOptions,
  type DotVoiceOptionsInput,
  type DotVoiceSettings,
  MessageId,
  type ModelSelection,
  ProjectId,
  type ProviderInstanceId,
  type ServerProviderModel,
  type ThreadId,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { generateOrbLook, orbLookProblems, orbSeed } from "@t3tools/shared/orbLook";
import type * as Cause from "effect/Cause";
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
import { DotThreadIds, HiddenDotProjects } from "./dotThreads.ts";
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
  VOICE_HAND_ON,
  voiceInstructions,
} from "./dotRelay.ts";
import { makeDotRingQueue, pickUpRequest, runRingReports } from "./dotRings.ts";
import {
  DOT_HANG_UP_TOOL,
  DOT_LIST_DOTS_TOOL,
  DOT_TRANSFER_TOOL,
  DOT_WHO_CALLED_TOOL,
  handoverLine,
  listDotsText,
  ownerAsksTransfer,
  ownerEndsCall,
  pickTransfer,
  voiceToolLines,
  whoCalledText,
} from "./dotVoiceTools.ts";

const RELAY_RUN_TIMEOUT_MS = 15 * 60_000;
const REALTIME_STOP_TIMEOUT = "3 seconds";
/** A Codex start for one question (the voices) that hangs fails instead of waiting forever. */
const CODEX_ANSWER_TIMEOUT = "15 seconds";
/**
 * The voice dropped a line handed to it in the first second or so of a call and took one handed
 * 3.5 s after connecting (measured), so the pick-up report waits at least this long after the answer.
 */
const PICK_UP_REPORT_DELAY = "4 seconds";
/** A report the voice has not said by then was not heard, and its rings keep ringing. */
const PICK_UP_SPOKEN_TIMEOUT = "20 seconds";
/** A hang-up or transfer the voice has not said by then ends the call anyway. */
const LAST_LINE_TIMEOUT = "15 seconds";

const isDotError = Schema.is(DotError);

const decodeStartedThread = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) }),
);

// A call starts realtime version "v3", so the voices it takes are the v3 list.
const decodeListedVoices = Schema.decodeUnknownEffect(
  Schema.Struct({
    voices: Schema.Struct({ v3: Schema.optionalKey(Schema.Array(Schema.String)) }),
  }),
);

/**
 * `<T3 home>/dots.json`: every Dot, in the order the owner made them, and the Dots they deleted.
 * A deleted Dot's project and archived thread stay Dot data, so its record stays to name them.
 */
const DotsFileJson = Schema.fromJsonString(
  Schema.Struct({ dots: Schema.Array(Dot), deleted: Schema.optionalKey(Schema.Array(Dot)) }),
);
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

function sameModelSelection(a: ModelSelection, b: ModelSelection): boolean {
  const optionsOf = (selection: ModelSelection) =>
    Array.isArray(selection.options) ? selection.options : [];
  const left = optionsOf(a);
  const right = optionsOf(b);
  return (
    a.instanceId === b.instanceId &&
    a.model === b.model &&
    left.length === right.length &&
    left.every((option) =>
      right.some((other) => other.id === option.id && other.value === option.value),
    )
  );
}

/** Where a Dot runs: a Codex instance, and the model its thread runs while the Dot sets none. */
interface DotBase {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}

const VOICE_SETTINGS: ReadonlyArray<keyof DotVoiceSettings> = [
  "voice",
  "model",
  "reasoningEffort",
  "serviceTier",
];

/** The settings an update must check: those that changed, and effort and tier under a new model. */
function changedVoiceSettings(
  stored: DotVoiceSettings,
  next: DotVoiceSettings,
): ReadonlySet<keyof DotVoiceSettings> {
  const changed = new Set(VOICE_SETTINGS.filter((key) => stored[key] !== next[key]));
  if (changed.has("model")) {
    changed.add("reasoningEffort");
    changed.add("serviceTier");
  }
  return changed;
}

/**
 * What a Dot's thread runs with: its base, the Dot's defaults (low effort), and the Dot's own
 * model, effort and service tier over them. Built from those alone, never from the thread's
 * options, so an option the Dot stopped setting goes.
 */
function dotSelection(base: DotBase, voice: DotVoiceSettings): ModelSelection {
  let next: ModelSelection = {
    instanceId: base.instanceId,
    model: voice.model ?? base.model,
    options: [{ id: "reasoningEffort", value: "low" }],
  };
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
    /** The voices Codex lists, and the model selection the Dot's thread runs with. */
    readonly voiceOptions: (
      input: DotVoiceOptionsInput,
    ) => Effect.Effect<DotVoiceOptions, DotError>;
    readonly startCall: (input: DotCallStartInput) => Effect.Effect<DotCallStartResult, DotError>;
    readonly stopCall: (input: DotCallSessionInput) => Effect.Effect<void>;
    readonly callEvents: (input: DotCallSessionInput) => Stream.Stream<DotCallEvent, DotError>;
    /**
     * A Dot's own thread ends the call whose relay started its running turn, as the voice's
     * `hang_up` does: after the voice's next line. `no-call` when that call is over or the turn
     * is no call's relay; `already-ending` when the call's end was already claimed; `not-asked`
     * when the owner's last spoken words do not end the call.
     */
    readonly hangUp: (
      threadId: ThreadId,
    ) => Effect.Effect<"hanging-up" | "already-ending" | "not-asked" | "no-call", DotError>;
    /** Every live Dot's own thread; empty while the Dots cannot be read. */
    readonly threadIds: Effect.Effect<ReadonlySet<ThreadId>>;
    /** Every Dot as an agent picks one: the first line of its personality, and its live call. */
    readonly listForAgent: Effect.Effect<
      ReadonlyArray<{
        readonly id: DotId;
        readonly name: string;
        readonly personality: string;
        readonly inCall: boolean;
      }>,
      DotError
    >;
    /** A thread calls the owner through a Dot: a ring, or a line to the voice in a live call. */
    readonly ring: (input: {
      readonly dotId: DotId;
      readonly threadId: ThreadId;
      readonly message: string;
    }) => Effect.Effect<"ringing" | "in-call", DotError>;
    /** The rings that wait for every Dot, as the whole list on every change. */
    readonly rings: Stream.Stream<ReadonlyArray<DotRing>, DotError>;
    /**
     * Every Dot's folder, deleted Dots included, for the server config, so clients hide Dot
     * projects before `list` arrives. Empty while the Dots cannot be read; `list` reports that
     * failure.
     */
    readonly workspaceRoots: Effect.Effect<ReadonlyArray<string>>;
    /**
     * The projects of every Dot, deleted Dots included: thread lists and searches leave their
     * threads out. Empty while the Dots cannot be read; `list` reports that failure.
     */
    readonly hiddenProjectIds: Effect.Effect<ReadonlySet<ProjectId>>;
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

  // The first Dot's folder; every other Dot's folder sits beside it as `<workspaceRoot>-<id>`.
  const workspaceRoot = path.join(config.baseDir, "dot");
  const dotsFile = path.join(config.baseDir, "dots.json");
  // One writer at a time for the list and dots.json, held only for that; slow work (a launch, a
  // dispatch, a thread walk) runs under the one Dot's own lock instead.
  const storeLock = yield* Semaphore.make(1);
  const dotLocks = yield* KeyedLock.make<DotId>();
  const dots = yield* SubscriptionRef.make<ReadonlyArray<Dot>>([]);
  let deleted: ReadonlyArray<Dot> = [];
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

  /** The owner's latest Codex instance and its fastest model: where a new Dot's thread starts. */
  const newDotBase = Effect.gen(function* () {
    const instances = yield* codexInstances;
    if (instances.length === 0) return yield* new DotError({ reason: "codex-unavailable" });
    const instance = yield* latestCodexInstance(instances);
    const model = pickDotModel((yield* instance.snapshot.getSnapshot).models);
    if (model === undefined) return yield* new DotError({ reason: "codex-unavailable" });
    return { instanceId: instance.instanceId, model: model.slug } satisfies DotBase;
  });

  /**
   * Where a Dot runs: its thread's own instance and model while the thread can be read, else where
   * a new Dot starts, as `ensure` would make its thread there.
   */
  const dotBase = Effect.fn("DotService.dotBase")(function* (dot: Dot) {
    const records =
      dot.threadId === null
        ? Option.none()
        : yield* threads.getThreadRecords(dot.threadId, []).pipe(Effect.option);
    if (Option.isNone(records)) return yield* newDotBase;
    const { instanceId, model } = records.value.thread.modelSelection;
    return { instanceId, model } satisfies DotBase;
  });

  const enabledCodex = Effect.fn("DotService.enabledCodex")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const instance = yield* providers.getInstance(instanceId);
    const launch = instance?.enabled === true ? instance.codexAppServerLaunch : undefined;
    if (instance === undefined || launch === undefined) {
      return yield* new DotError({ reason: "codex-unavailable" });
    }
    return { instance, launch };
  });

  /** The voices Codex lists for realtime v3 on that instance. */
  const listVoices = Effect.fn("DotService.listVoices")(function* (instanceId: ProviderInstanceId) {
    const { launch } = yield* enabledCodex(instanceId);
    const listed = yield* withCodexAppServerClient({ ...launch, cwd: config.baseDir }).pipe(
      Effect.flatMap(({ client }) => client.raw.request("thread/realtime/listVoices", {})),
      Effect.flatMap(decodeListedVoices),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: CODEX_ANSWER_TIMEOUT,
        orElse: () => Effect.fail(new DotError({ reason: "codex-timeout" })),
      }),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    return listed.voices.v3 ?? [];
  });

  /**
   * Refuses each named setting Codex does not offer on the Dot's instance, where the settings
   * enter. Only the named ones are asked for, so an unchanged setting never needs Codex.
   */
  const checkVoice = Effect.fn("DotService.checkVoice")(function* (
    base: DotBase,
    voice: DotVoiceSettings,
    fields: ReadonlySet<keyof DotVoiceSettings>,
  ) {
    if (fields.has("model") || fields.has("reasoningEffort") || fields.has("serviceTier")) {
      const { instance } = yield* enabledCodex(base.instanceId);
      const slug = voice.model ?? base.model;
      const model = (yield* instance.snapshot.getSnapshot).models.find(
        (candidate) => candidate.slug === slug,
      );
      if (model === undefined) return yield* new DotError({ reason: "unknown-model", value: slug });
      const offers = (id: string, value: string | undefined) =>
        value === undefined ||
        (model.capabilities?.optionDescriptors ?? []).some(
          (descriptor) =>
            descriptor.id === id &&
            descriptor.type === "select" &&
            descriptor.options.some((option) => option.id === value),
        );
      if (fields.has("reasoningEffort") && !offers("reasoningEffort", voice.reasoningEffort)) {
        return yield* new DotError({ reason: "unknown-effort", value: voice.reasoningEffort });
      }
      if (fields.has("serviceTier") && !offers("serviceTier", voice.serviceTier)) {
        return yield* new DotError({ reason: "unknown-service-tier", value: voice.serviceTier });
      }
    }
    if (
      fields.has("voice") &&
      voice.voice !== undefined &&
      !(yield* listVoices(base.instanceId)).includes(voice.voice)
    ) {
      return yield* new DotError({ reason: "unknown-voice", value: voice.voice });
    }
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
    const modelSelection = dotSelection(yield* newDotBase, dot.voice);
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

  const save = (list: ReadonlyArray<Dot>, removed: ReadonlyArray<Dot> = deleted) =>
    encodeDotsFile({ dots: list, deleted: removed }).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: dotsFile, contents })),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.andThen(
        Effect.sync(() => {
          deleted = removed;
        }),
      ),
      Effect.andThen(SubscriptionRef.set(dots, list)),
    );

  /** The Dots, read once from `dots.json`, or migrated from the single Dot when it is missing. */
  const load = Effect.gen(function* () {
    if (loaded) return yield* SubscriptionRef.get(dots);
    const text = yield* fileSystem
      .readFileString(dotsFile)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    const file = text === null ? null : yield* decodeDotsFile(text);
    const list = file === null ? yield* migrate : file.dots;
    deleted = file?.deleted ?? [];
    if (file === null) yield* save(list);
    else yield* SubscriptionRef.set(dots, list);
    loaded = true;
    return list;
  });

  /** Runs one change of the Dots on the loaded list, holding the store only for the file write. */
  const withStore = <A, E, R>(f: (list: ReadonlyArray<Dot>) => Effect.Effect<A, E, R>) =>
    load.pipe(Effect.flatMap(f), storeLock.withPermits(1));

  const current = load.pipe(storeLock.withPermits(1));

  /** The Dots without the store lock once loaded, for a read on every MCP request. */
  const liveDots = Effect.suspend(() => (loaded ? SubscriptionRef.get(dots) : current));

  const find = (list: ReadonlyArray<Dot>, dotId: DotId) => {
    const dot = list.find((candidate) => candidate.id === dotId);
    return dot === undefined
      ? Effect.fail(new DotError({ reason: "not-found" }))
      : Effect.succeed(dot);
  };

  const findDot = (dotId: DotId) => current.pipe(Effect.flatMap((list) => find(list, dotId)));

  const checkLook = (settings: DotSettings) =>
    orbLookProblems(settings.look).length === 0
      ? Effect.void
      : Effect.fail(new DotError({ reason: "invalid-look" }));

  /**
   * Writes the Dot's AGENTS.md and finds its project and live thread, as the single Dot did on
   * every call: the stored thread while it is live, else the project's live thread, else a new
   * one. One Dot at a time, so concurrent calls make one project and one thread.
   */
  /** The body of `ensureDot`, for a caller that holds the Dot's lock already. */
  const ensureDotLocked = Effect.fn("DotService.ensureDot")(function* (dotId: DotId) {
    const dot = yield* findDot(dotId);
    yield* writeAgentsFile(dot);
    // Only the ids change, and only on a Dot that still exists.
    const storeIds = (projectId: ProjectId, threadId: ThreadId | null) =>
      withStore((list) =>
        list.some((candidate) => candidate.id === dotId)
          ? save(
              list.map((candidate) =>
                candidate.id === dotId ? { ...candidate, projectId, threadId } : candidate,
              ),
            )
          : Effect.void,
      );
    const projectId = yield* ensureProject(dot);
    // The project is named before its thread is launched, so thread lists leave that thread out
    // from its first event.
    if (projectId !== dot.projectId) yield* storeIds(projectId, dot.threadId);
    const live = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
    const threadId =
      live.find((thread) => thread.id === dot.threadId)?.id ??
      live.at(0)?.id ??
      (yield* launchThread(dot, projectId));
    if (threadId !== dot.threadId) yield* storeIds(projectId, threadId);
    return { projectId, threadId } satisfies DotEnsureResult;
  });

  const ensureDot = (dotId: DotId) => dotLocks.withLock(dotId, ensureDotLocked(dotId));

  const ensure = (input: DotIdInput) =>
    ensureDot(input.dotId).pipe(Effect.mapError(setupFailed), Effect.withSpan("DotService.ensure"));

  // Read-only: a new Dot gets where new Dots start, a Dot its own settings over its base; no
  // thread is made.
  const voiceOptions = Effect.fn("DotService.voiceOptions")(function* (
    input: DotVoiceOptionsInput,
  ) {
    const dot = input.dotId === null ? null : yield* findDot(input.dotId);
    const base = dot === null ? yield* newDotBase : yield* dotBase(dot);
    return {
      voices: yield* listVoices(base.instanceId),
      modelSelection: dotSelection(base, dot?.voice ?? {}),
    } satisfies DotVoiceOptions;
  }, Effect.mapError(setupFailed));

  // The record is saved first; its project and thread then come from the same path as `ensure`,
  // so a failure there is healed by the next `ensure`, never repeated as an orphan.
  const create = Effect.fn("DotService.create")(function* (input: DotCreateInput) {
    yield* checkLook(input);
    yield* checkVoice(yield* newDotBase, input.voice, new Set(VOICE_SETTINGS));
    const id = DotId.make(yield* random.uuidV4());
    yield* withStore((list) =>
      save([
        ...list,
        {
          ...input,
          id,
          workspaceRoot: `${workspaceRoot}-${id}`,
          projectId: null,
          threadId: null,
        },
      ]),
    );
    yield* ensureDot(id);
    return yield* findDot(id);
  }, Effect.mapError(setupFailed));

  // The record is saved first; AGENTS.md and the live thread's model selection then follow from
  // it, compared with what the thread has now, so a retry or the next update reconciles. Only the
  // voice settings that change are checked, so a rename never needs Codex.
  const update = Effect.fn("DotService.update")(function* (input: DotUpdateInput) {
    yield* checkLook(input);
    const stored = yield* findDot(input.dotId);
    const changed = changedVoiceSettings(stored.voice, input.voice);
    if (changed.size > 0) yield* checkVoice(yield* dotBase(stored), input.voice, changed);
    const { dotId, ...settings } = input;
    yield* withStore((list) =>
      Effect.gen(function* () {
        const found = yield* find(list, dotId);
        yield* save(
          list.map((candidate) => (candidate.id === dotId ? { ...found, ...settings } : candidate)),
        );
      }),
    );
    return yield* dotLocks.withLock(
      dotId,
      Effect.gen(function* () {
        const { threadId } = yield* ensureDotLocked(dotId);
        const dot = yield* findDot(dotId);
        const { thread } = yield* threads.getThreadRecords(threadId, []);
        // The thread keeps its own instance, and its model while the Dot sets none.
        const { instanceId, model } = thread.modelSelection;
        const modelSelection = dotSelection({ instanceId, model }, dot.voice);
        if (!sameModelSelection(modelSelection, thread.modelSelection)) {
          yield* threads.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`dot-model:${yield* random.uuidV4()}`),
            threadId,
            modelSelection,
          });
        }
        return dot;
      }),
    );
  }, Effect.mapError(setupFailed));

  // The record goes first, so a failure after it leaves no Dot that cannot call; an archived
  // thread stays archived.
  const remove = (input: DotIdInput) =>
    dotLocks
      .withLock(
        input.dotId,
        Effect.gen(function* () {
          const dot = yield* withStore((list) =>
            Effect.gen(function* () {
              const found = yield* find(list, input.dotId);
              yield* save(
                list.filter((candidate) => candidate.id !== found.id),
                [...deleted, found],
              );
              return found;
            }),
          );
          yield* ringQueue.drop(dot.id);
          // A thread that is gone or cannot be read leaves nothing to archive.
          const records =
            dot.threadId === null
              ? Option.none()
              : yield* threads.getThreadRecords(dot.threadId, []).pipe(Effect.option);
          if (dot.threadId !== null && Option.isSome(records)) {
            if (records.value.thread.archivedAt === null) {
              yield* threads.dispatch({
                type: "thread.archive",
                commandId: CommandId.make(`dot-archive:${yield* random.uuidV4()}`),
                threadId: dot.threadId,
              });
            }
          }
          yield* Effect.logInfo("Dot deleted, its thread archived", {
            dotId: dot.id,
            threadId: dot.threadId,
          });
        }),
      )
      .pipe(Effect.mapError(setupFailed), Effect.withSpan("DotService.remove"));

  const list: Stream.Stream<ReadonlyArray<Dot>, DotError> = Stream.unwrap(
    current.pipe(Effect.mapError(setupFailed), Effect.as(SubscriptionRef.changes(dots))),
  );

  // Every Dot, deleted ones too, for what hides Dot data; empty while the Dots cannot be read.
  // Asked for on every shell batch, so a failure is logged once, until the Dots read again.
  let unreadableLogged = false;
  const everyDot = current.pipe(
    Effect.map((live): ReadonlyArray<Dot> => {
      unreadableLogged = false;
      return [...live, ...deleted];
    }),
    Effect.catch((error) => {
      const logged = unreadableLogged;
      unreadableLogged = true;
      return (
        logged
          ? Effect.void
          : Effect.logWarning("The Dots could not be read to hide their data", { error })
      ).pipe(Effect.as<ReadonlyArray<Dot>>([]));
    }),
  );

  const workspaceRoots = everyDot.pipe(Effect.map((all) => all.map((dot) => dot.workspaceRoot)));

  const hiddenProjectIds = everyDot.pipe(
    Effect.map(
      (all): ReadonlySet<ProjectId> =>
        new Set(all.flatMap((dot) => (dot.projectId === null ? [] : [dot.projectId]))),
    ),
  );

  const titleOf = (threadId: ThreadId) =>
    threads.getThreadTitles([threadId]).pipe(Effect.map((titles) => titles[threadId] ?? threadId));

  const listForAgent = Effect.gen(function* () {
    const known = yield* current.pipe(Effect.mapError(setupFailed));
    return yield* Effect.forEach(known, (dot) =>
      ringQueue.inCall(dot.id).pipe(
        Effect.map((inCall) => ({
          id: dot.id,
          name: dot.name,
          personality: dot.personality.split("\n", 1)[0]!.trim(),
          inCall,
        })),
      ),
    );
  });

  const ring = Effect.fn("DotService.ring")(function* (input: {
    readonly dotId: DotId;
    readonly threadId: ThreadId;
    readonly message: string;
  }) {
    const title = yield* titleOf(input.threadId).pipe(Effect.mapError(setupFailed));
    // Under the Dot's lock, as `remove` deletes it and drops its rings, so no ring lands on a
    // deleted Dot.
    return yield* dotLocks.withLock(
      input.dotId,
      Effect.gen(function* () {
        const known = yield* current.pipe(Effect.mapError(setupFailed));
        yield* find(known, input.dotId);
        const dotThreadIds = known.flatMap((dot) => (dot.threadId === null ? [] : [dot.threadId]));
        return yield* ringQueue.call({ ...input, title, dotThreadIds });
      }),
    );
  });

  /** Sends one spoken request into the Dot thread and waits for that run's answer. */
  // The Dot-thread runs a call's relays started, while the relay waits: a hang-up from the thread
  // ends only the call whose relay started the run it comes from.
  const relayRuns = new Map<RunId, DotCallSessionId>();

  const relay = Effect.fn("DotService.relay")(function* (input: {
    readonly sessionId: DotCallSessionId;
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
    const runId = sent.run.id;
    const waited = yield* Effect.sync(() => relayRuns.set(runId, input.sessionId)).pipe(
      Effect.andThen(
        threads.waitForThread({
          projectId: thread.projectId,
          threadId: input.threadId,
          runId,
          timeoutMs: RELAY_RUN_TIMEOUT_MS,
        }),
      ),
      Effect.ensuring(Effect.sync(() => relayRuns.delete(runId))),
    );
    const { messages } = yield* threads.getThreadRecords(input.threadId, ["messages"]);
    return relayAnswer({ timedOut: waited.timedOut, runId: sent.run.id, messages });
  });

  const startCall = Effect.fn("DotService.startCall")(function* (input: DotCallStartInput) {
    // A call speaks into the called Dot's one thread, and runs in that Dot's folder.
    const { threadId: dotThreadId } = yield* ensure({ dotId: input.dotId });
    const dot = yield* findDot(input.dotId).pipe(Effect.mapError(setupFailed));
    const dotRoot = dot.workspaceRoot;
    // The Dot a transferred call came from, deleted ones included: the handover names it.
    const handover =
      input.handover === undefined
        ? null
        : {
            text: input.handover.text,
            from: (yield* find(
              [...(yield* current.pipe(Effect.mapError(setupFailed))), ...deleted],
              input.handover.fromDotId,
            )).name,
          };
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
    // Why the call ends, set once: the first end wins whole, reason and transfer together.
    let ending: { readonly reason: string | null; readonly transfer?: DotCallTransfer } | null =
      null;
    const claimEnd = (reason: string | null, transfer?: DotCallTransfer) =>
      Effect.sync(() => {
        if (ending !== null) return false;
        ending = transfer === undefined ? { reason } : { reason, transfer };
        return true;
      });
    // However the call ends, the client hears `closed` last and then the stream ends.
    yield* Scope.addFinalizer(scope, Queue.end(events));
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() => emit({ type: "closed", reason: null, ...ending })),
    );
    // A handler runs inside the call's own scope, so it ends the call from outside it.
    const stopCall = Effect.forkDetach(calls.stop(sessionId)).pipe(Effect.asVoid);
    const endCall = (reason: string | null) => claimEnd(reason).pipe(Effect.andThen(stopCall));
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() =>
        Effect.logInfo("Dot call ended", { sessionId, reason: ending?.reason ?? null }),
      ),
    );
    // The voice's lines and the helper's turn ends, in the order Codex sent them.
    const callSignals = yield* PubSub.unbounded<"said" | "turn-done">();
    // The owner's speech: how many utterances began, and the words of the newest one so far.
    // The helper's hang-up and transfer run only on those words; a newer utterance cancels a
    // pending end.
    let ownerUtterances = 0;
    let ownerWords = "";
    let ownerSpeaking = false;
    // The end claimed and not yet run, and the utterance that was newest when it was claimed.
    let pendingEnd: {
      readonly utterance: number;
      readonly fiber: Fiber.Fiber<unknown, unknown>;
    } | null = null;
    // Hang-up and transfer claim the end at once, then end the call once the voice said the
    // helper's answer: the end of the helper's turn, then the voice's next line; or after
    // LAST_LINE_TIMEOUT. The signals are subscribed before the tool answers, so none is missed.
    // A later end request finds the end claimed and changes nothing.
    const endAfterLastLine = Effect.fn("DotService.endAfterLastLine")(function* (
      reason: string,
      transfer?: DotCallTransfer,
    ) {
      if (!(yield* claimEnd(reason, transfer))) return false;
      const signals = yield* PubSub.subscribe(callSignals).pipe(Scope.provide(scope));
      const fiber = yield* Stream.fromSubscription(signals).pipe(
        Stream.dropWhile((signal) => signal !== "turn-done"),
        Stream.filter((signal) => signal === "said"),
        Stream.take(1),
        Stream.runDrain,
        Effect.timeoutOption(LAST_LINE_TIMEOUT),
        // From here the end is under way and speech no longer cancels it.
        Effect.andThen(
          Effect.sync(() => {
            pendingEnd = null;
          }),
        ),
        Effect.andThen(stopCall),
        Effect.forkIn(scope),
      );
      pendingEnd = { utterance: ownerUtterances, fiber };
      return true;
    });
    // The owner talking after a hang-up or transfer was asked for takes it back.
    const ownerBeganSpeaking = Effect.gen(function* () {
      ownerUtterances += 1;
      ownerWords = "";
      const pending = pendingEnd;
      if (pending === null || ownerUtterances <= pending.utterance) return;
      pendingEnd = null;
      ending = null;
      yield* Fiber.interrupt(pending.fiber);
      yield* Effect.logInfo("Dot call end cancelled: the owner spoke", { sessionId });
    });
    yield* calls.begin({
      sessionId,
      // The Dot's own thread hangs up through `t3_dot_hang_up`, the same end as the voice's, and
      // only on the owner's own words: a ring the thread reports never ends the call.
      hangUp: Effect.suspend(() =>
        ownerEndsCall(ownerWords)
          ? endAfterLastLine("Hung up by the Dot.").pipe(
              Effect.map((claimed) => (claimed ? "hanging-up" : "already-ending")),
            )
          : Effect.succeed("not-asked"),
      ),
      scope,
      events,
    });
    yield* Effect.logInfo("Dot call started", { sessionId, voice: dot.voice.voice ?? null });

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
      yield* client.handleServerNotification("thread/realtime/transcript/delta", (payload) => {
        if (payload.role !== "user" && payload.role !== "assistant") return Effect.void;
        const emitted = emit({
          type: "transcript.delta",
          role: payload.role,
          delta: payload.delta,
        });
        if (payload.role !== "user" || payload.delta.trim() === "") return emitted;
        return Effect.gen(function* () {
          if (!ownerSpeaking) {
            ownerSpeaking = true;
            yield* ownerBeganSpeaking;
          }
          ownerWords += payload.delta;
          yield* emitted;
        });
      });
      // What the voice said, so the pick-up knows its report was spoken.
      const voiceSaid = yield* PubSub.unbounded<string>();
      yield* client.handleServerNotification("thread/realtime/transcript/done", (payload) =>
        payload.role === "assistant"
          ? emit({ type: "transcript.done", role: "assistant", text: payload.text }).pipe(
              Effect.andThen(PubSub.publish(voiceSaid, payload.text)),
              Effect.andThen(PubSub.publish(callSignals, "said")),
            )
          : payload.role === "user"
            ? Effect.gen(function* () {
                if (payload.text.trim() !== "") {
                  if (!ownerSpeaking) yield* ownerBeganSpeaking;
                  ownerWords = payload.text;
                }
                ownerSpeaking = false;
                yield* Effect.logInfo("Dot call: the owner said", {
                  sessionId,
                  words: payload.text.length,
                });
                yield* emit({ type: "transcript.done", role: "user", text: payload.text });
              })
            : Effect.void,
      );
      const started = yield* client.raw
        .request("thread/start", {
          cwd: dotRoot,
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          developerInstructions: DOT_RELAY_INSTRUCTIONS,
          dynamicTools: [
            DOT_RELAY_TOOL,
            DOT_HANG_UP_TOOL,
            DOT_LIST_DOTS_TOOL,
            DOT_TRANSFER_TOOL,
            DOT_WHO_CALLED_TOOL,
          ],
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
      // The helper's turns as they end: its answer then goes to the voice.
      yield* client.handleServerNotification("turn/completed", (payload) =>
        payload.threadId === realtimeThreadId
          ? PubSub.publish(callSignals, "turn-done").pipe(Effect.asVoid)
          : Effect.void,
      );
      // The rings this call's voice reported, for `who_called`.
      const reportedInCall: Array<DotRing> = [];
      const toolLines = voiceToolLines(czech);
      const answered = (text: string) =>
        Effect.succeed({ success: true, contentItems: [{ type: "inputText" as const, text }] });
      // Registered before the realtime session starts, the only source of tool calls. The voice
      // tools are answered from T3's own state and never wait on Codex.
      yield* client.handleServerRequest("item/tool/call", (payload) => {
        if (payload.tool !== DOT_RELAY_TOOL.name) {
          return Effect.gen(function* () {
            // The arguments carry the owner's words, so only the tool is logged.
            yield* Effect.logInfo(`Dot voice tool: ${payload.tool}`, { sessionId });
            // Only the owner's own last words can end or move the call, never a thread's text.
            const refused = (tool: string) =>
              Effect.logInfo(
                `Dot voice tool refused: ${tool}, the owner's last words did not ask`,
                {
                  sessionId,
                  ownerWords: ownerWords.length,
                },
              );
            switch (payload.tool) {
              case DOT_HANG_UP_TOOL.name:
                if (!ownerEndsCall(ownerWords)) {
                  yield* refused(payload.tool);
                  return toolLines.notEnding;
                }
                yield* endAfterLastLine("Hung up by the voice.");
                return toolLines.bye;
              case DOT_LIST_DOTS_TOOL.name:
                return listDotsText(toolLines, yield* listForAgent, dot.id);
              case DOT_TRANSFER_TOOL.name: {
                const picked = pickTransfer(
                  toolLines,
                  payload.arguments,
                  yield* current.pipe(Effect.mapError(setupFailed)),
                  dot.id,
                );
                if (!picked.ok) return picked.text;
                if (!ownerAsksTransfer(ownerWords, picked.dot.name)) {
                  yield* refused(payload.tool);
                  return toolLines.notTransferring(picked.dot.name);
                }
                yield* Effect.logInfo(`Dot call transferred to ${picked.dot.name}`, {
                  sessionId,
                  to: picked.dot.id,
                  handoverLength: picked.handover.length,
                });
                yield* endAfterLastLine(`Transferred to ${picked.dot.name}.`, {
                  dotId: picked.dot.id,
                  handover: { fromDotId: dot.id, text: picked.handover },
                });
                return toolLines.transferring(picked.dot.name);
              }
              case DOT_WHO_CALLED_TOOL.name: {
                const waiting = (yield* ringQueue.waiting).filter((ring) => ring.dotId === dot.id);
                return whoCalledText(toolLines, waiting, reportedInCall);
              }
              default:
                return `Unknown tool ${payload.tool}.`;
            }
          }).pipe(
            Effect.catch((error) => Effect.succeed(error.message)),
            Effect.flatMap(answered),
          );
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
              sessionId,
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
        initialItems: [{ role: "developer", text: VOICE_HAND_ON }],
        // Without one, Codex speaks in its default voice.
        ...(dot.voice.voice === undefined ? {} : { voice: dot.voice.voice }),
      });

      // Hands the voice a developer line and waits for it to say something that carries the
      // words of `content`; a call whose voice stays silent (a dead microphone track, measured)
      // keeps the rings.
      const tellVoice = (line: string, content: string) =>
        Effect.scoped(
          Effect.gen(function* () {
            const heard = yield* PubSub.subscribe(voiceSaid);
            yield* client.raw.request("thread/realtime/appendText", {
              threadId: realtimeThreadId,
              text: line,
              role: "developer",
            });
            const spoken = yield* Stream.fromSubscription(heard).pipe(
              Stream.filter((said) => soundsLike(said, content)),
              Stream.take(1),
              Stream.runDrain,
              Effect.timeoutOption(PICK_UP_SPOKEN_TIMEOUT),
            );
            return Option.isSome(spoken);
          }),
        );
      // The voice drops a line in the first seconds of a call, so no report goes before then. A
      // transferred call's handover goes first, at once, before any report.
      const reportable = yield* Deferred.make<void>();
      yield* Deferred.await(answer).pipe(
        Effect.andThen(
          handover === null
            ? Effect.sleep(PICK_UP_REPORT_DELAY)
            : tellVoice(handoverLine(handover.from, handover.text), handover.text).pipe(
                Effect.tap((spoken) =>
                  spoken
                    ? Effect.void
                    : Effect.logWarning("The Dot's voice did not say the handover"),
                ),
                Effect.catch((error) =>
                  Effect.logWarning("The handover did not reach the voice", { error }),
                ),
              ),
        ),
        Effect.andThen(Deferred.succeed(reportable, undefined)),
        Effect.ignore,
        Effect.forkIn(scope),
      );
      // One report at a time: the Dot reports its own rings in its thread (after any run it has
      // going), and its answer reaches the voice as developer context that asks for it at once,
      // which the voice spoke more faithfully than speakable text. The rings clear only when the
      // voice said it.
      const end = yield* ringQueue.beginCall(dot.id);
      yield* Scope.addFinalizer(scope, end);
      yield* runRingReports(ringQueue, dot.id, {
        ask: (batch, { round, pickUp }) => {
          const report = { text: pickUpRequest(batch, !pickUp), effort: "low" as const };
          return trackRelay(
            emit,
            `rings:${round}`,
            report,
            relay({
              sessionId,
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
        tell: (text, { pickUp, rings }) =>
          Deferred.await(reportable).pipe(
            Effect.andThen(tellVoice(pickUpReportLine(text, !pickUp), text)),
            Effect.tap((spoken) =>
              spoken
                ? Effect.sync(() => {
                    reportedInCall.push(...rings);
                  })
                : Effect.logWarning("The Dot's voice did not say the report"),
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

  const hangUp = Effect.fn("DotService.hangUp")(function* (threadId: ThreadId) {
    const known = yield* current.pipe(Effect.mapError(setupFailed));
    if (!known.some((dot) => dot.threadId === threadId)) {
      return yield* new DotError({ reason: "not-found" });
    }
    // The run asking is the thread's live run: a relay of a call that is still live, or of none.
    const { runs } = yield* threads
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.mapError(setupFailed));
    const sessionId = runs
      .filter(
        (run) => run.status === "starting" || run.status === "running" || run.status === "waiting",
      )
      .map((run) => relayRuns.get(run.id))
      .find((id) => id !== undefined);
    const call = sessionId === undefined ? undefined : calls.get(sessionId);
    if (call === undefined) return "no-call" as const;
    const status = yield* call.hangUp;
    yield* Effect.logInfo("Dot thread tool: hang_up", { sessionId: call.sessionId, status });
    return status;
  });

  const threadIds = liveDots.pipe(
    Effect.map(
      (live): ReadonlySet<ThreadId> =>
        new Set(live.flatMap((dot) => (dot.threadId === null ? [] : [dot.threadId]))),
    ),
    Effect.catch((error) =>
      Effect.logWarning("The Dots could not be read to find their threads", { error }).pipe(
        Effect.as<ReadonlySet<ThreadId>>(new Set()),
      ),
    ),
  );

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
    voiceOptions,
    startCall,
    stopCall,
    callEvents,
    hangUp,
    threadIds,
    listForAgent,
    ring,
    rings,
    workspaceRoots,
    hiddenProjectIds,
  });
});

export const layer = Layer.mergeAll(
  Layer.effect(
    HiddenDotProjects,
    Effect.gen(function* () {
      return (yield* DotService).hiddenProjectIds;
    }),
  ),
  Layer.effect(
    DotThreadIds,
    Effect.gen(function* () {
      return (yield* DotService).threadIds;
    }),
  ),
).pipe(Layer.provideMerge(Layer.effect(DotService, make)));
