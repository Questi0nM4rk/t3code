import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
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

/** The rings that wait for the owner: the whole list, again on every change. */
export const dotRings = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:rings",
  tag: WS_METHODS.dotRings,
});
