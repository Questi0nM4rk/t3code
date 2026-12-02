import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Stream from "effect/Stream";

import { EMPTY_DOT_CALL_VIEW, reduceDotCallView } from "../components/dot/dotCallView";
import { connectionAtomRuntime } from "../connection/runtime";

/** Every Dot: the whole list, again on every change. */
export const dotList = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:list",
  tag: WS_METHODS.dotList,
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

/** The rings that wait for the owner: the whole list, again on every change. */
export const dotRings = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:dot:rings",
  tag: WS_METHODS.dotRings,
});
