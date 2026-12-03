import type { DotLook } from "@t3tools/contracts";

import { DotOrb } from "../../dot-orb";
import { useDotCallStore } from "./dotCall";
import { dotOrbState } from "./dotOrbState";

/** The orb of the Dot in the call, on its own, so level changes re-render only it. */
export function DotOrbLive(props: {
  readonly look: DotLook | undefined;
  readonly relaying: boolean;
  readonly ringing: boolean;
  readonly size: number;
}) {
  const call = useDotCallStore();
  const { state, level } = dotOrbState({
    ...call,
    relaying: props.relaying,
    ringing: props.ringing,
  });
  return (
    <span
      className="block"
      style={{ width: props.size, height: props.size }}
      data-orb-state={state}
      data-testid="dot-orb"
    >
      {props.look === undefined ? null : (
        <DotOrb look={props.look} state={state} level={level} size={props.size} />
      )}
    </span>
  );
}
