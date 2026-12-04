import type { DotLook } from "@t3tools/contracts";
import { MicIcon, MicOffIcon } from "lucide-react";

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
  // During a call the upper-left corner says whether the Dot hears the owner, whatever the orb does.
  const mic = call.phase === "live" ? (call.micOpen ? "open" : "closed") : undefined;
  const MicGlyph = mic === "closed" ? MicOffIcon : MicIcon;
  return (
    <span
      className="relative block"
      style={{ width: props.size, height: props.size }}
      data-orb-state={state}
      data-testid="dot-orb"
    >
      {props.look === undefined ? null : (
        <DotOrb look={props.look} state={state} level={level} size={props.size} />
      )}
      {mic === undefined ? null : (
        <span
          aria-hidden
          className={`absolute -top-1 -left-1 flex size-3.5 items-center justify-center rounded-full bg-background ring-1 ring-border ${
            mic === "open" ? "text-success" : "text-destructive"
          }`}
          data-mic={mic}
          data-testid="dot-orb-mic"
        >
          <MicGlyph className="size-2.5" strokeWidth={2.5} />
        </span>
      )}
    </span>
  );
}
