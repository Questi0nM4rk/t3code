import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";

import { EMPTY_DOT_CALL_VIEW, reduceDotCallView } from "../components/dot/dotCallView";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";

/** Every Dot: the whole list, again on every change. */
export const dotList = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:list",
  tag: WS_METHODS.dotList,
});

// A folder stays hidden once seen. The server config names the Dots only as it loaded, and a Dot
// made and deleted since then is in neither the config nor the live list, but its project stays
// Dot data. The server sends every project, so this client memory is what hides it; like the
// other thread atoms it keeps what it has seen and only adds.
const seenDotRoots = new Map<EnvironmentId, Set<string>>();

/**
 * Every Dot's folder, deleted Dots included, by environment: the projects that lists hide. The
 * server config names the Dots it loaded with, so nothing shows before the live list arrives or
 * while it fails; the live list adds the Dots made since.
 */
const dotWorkspaceRootsAtom = Atom.make((get) => {
  const roots = new Map<EnvironmentId, ReadonlySet<string>>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    const dots = AsyncResult.getOrElse(get(dotList({ environmentId, input: {} })), () => []);
    const seen = seenDotRoots.get(environmentId) ?? new Set<string>();
    for (const root of [
      ...(config.dotWorkspaceRoots ?? []),
      ...dots.map((dot) => dot.workspaceRoot),
    ]) {
      seen.add(root);
    }
    seenDotRoots.set(environmentId, seen);
    roots.set(environmentId, new Set(seen));
  }
  return roots;
}).pipe(Atom.withLabel("environment-dot-workspace-roots"));

export function useDotWorkspaceRoots(): ReadonlyMap<EnvironmentId, ReadonlySet<string>> {
  return useAtomValue(dotWorkspaceRootsAtom);
}

/** The thread of every Dot, by `threadKey`: a Dot thread has no shell row, and its route must open. */
const dotThreadKeysAtom = Atom.make((get) => {
  const keys = new Set<string>();
  for (const environmentId of get(environmentPresentations.serverConfigsAtom).keys()) {
    for (const dot of AsyncResult.getOrElse(get(dotList({ environmentId, input: {} })), () => [])) {
      if (dot.threadId !== null) keys.add(threadKey({ environmentId, threadId: dot.threadId }));
    }
  }
  return keys as ReadonlySet<string>;
}).pipe(Atom.withLabel("environment-dot-thread-keys"));

export function useDotThreadKeys(): ReadonlySet<string> {
  return useAtomValue(dotThreadKeysAtom);
}

export const dotCreate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:create",
  tag: WS_METHODS.dotCreate,
});

export const dotUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:update",
  tag: WS_METHODS.dotUpdate,
});

export const dotDelete = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:delete",
  tag: WS_METHODS.dotDelete,
});

/** What the create and edit window offers, asked each time it opens. */
export const dotVoiceOptions = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:voice-options",
  tag: WS_METHODS.dotVoiceOptions,
});

/** A short realtime session that says one sentence in a voice, then closes itself. */
export const dotVoicePreview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:voice-preview",
  tag: WS_METHODS.dotVoicePreview,
});

export const dotEnsure = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:ensure",
  tag: WS_METHODS.dotEnsure,
});

export const dotCallStart = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:call-start",
  tag: WS_METHODS.dotCallStart,
});

export const dotCallStop = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:call-stop",
  tag: WS_METHODS.dotCallStop,
});

/** One call's captions and working state, folded from its events while the dot is mounted. */
export const dotCallView = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:call-events",
  tag: WS_METHODS.dotCallEvents,
  idleTtlMs: 0,
  transform: (events) => events.pipe(Stream.scan(() => EMPTY_DOT_CALL_VIEW, reduceDotCallView)),
});

/** The one Active Dot the server holds for every window, again on every change. */
export const dotActive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:active",
  tag: WS_METHODS.dotActive,
});

export const dotSetActive = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:dot:set-active",
  tag: WS_METHODS.dotSetActive,
});

/** The rings that wait for the owner: the whole list, again on every change. */
export const dotRings = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:rings",
  tag: WS_METHODS.dotRings,
});
