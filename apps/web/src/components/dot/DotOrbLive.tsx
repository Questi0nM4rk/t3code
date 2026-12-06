import type { DotId, DotLook } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CogIcon,
  LoaderIcon,
  MicIcon,
  MicOffIcon,
  TriangleAlertIcon,
  WifiOffIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { DotOrb } from "../../dot-orb";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useDotCallStore } from "./dotCall";
import { dotOrbState } from "./dotOrbState";

export type DotConnection = "connecting" | "reconnecting" | "failed";

const BADGE_CLASS =
  "absolute flex size-3.5 items-center justify-center rounded-full bg-background ring-1 ring-border";

/** A corner badge whose words show on hover. */
function OrbBadge(props: {
  readonly className: string;
  readonly tip: string;
  readonly testId: string;
  readonly data?: Record<`data-${string}`, string>;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(BADGE_CLASS, props.className)}
            data-testid={props.testId}
            {...props.data}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top">{props.tip}</TooltipPopup>
    </Tooltip>
  );
}

/** The call's connection on the orb's lower-left corner: connecting, reconnecting or failed. */
export function DotConnectionBadge(props: { readonly connection: DotConnection }) {
  const gt = useGT();
  const Glyph =
    props.connection === "connecting"
      ? LoaderIcon
      : props.connection === "reconnecting"
        ? WifiOffIcon
        : TriangleAlertIcon;
  const title =
    props.connection === "connecting"
      ? gt("Connecting")
      : props.connection === "reconnecting"
        ? gt("Reconnecting")
        : gt("Connection failed");
  return (
    <OrbBadge
      className={cn(
        "-bottom-1 -left-1",
        props.connection === "failed" ? "text-destructive" : "text-warning",
      )}
      tip={title}
      testId="dot-orb-connection"
      data={{ "data-connection": props.connection }}
    >
      <Glyph
        className={cn("size-2.5", props.connection === "connecting" && "motion-safe:animate-spin")}
        strokeWidth={2.5}
      />
    </OrbBadge>
  );
}

/** How long the live call runs, as m:ss, counted each second. */
export function DotCallTimer() {
  const liveSince = useDotCallStore((state) => state.liveSince);
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a one-second clock is an outside timer; it runs only while the call is live
  useEffect(() => {
    if (liveSince === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [liveSince]);
  if (liveSince === null) return null;
  const seconds = Math.max(0, Math.floor((now - liveSince) / 1000));
  return (
    <span className="text-3xs text-muted-foreground tabular-nums" data-testid="dot-call-timer">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

/** The orb of the Dot in the call, on its own, so level changes re-render only it. */
export function DotOrbLive(props: {
  readonly dotId: DotId | undefined;
  readonly look: DotLook | undefined;
  /** The request the Dot's thread works on for the call, if any. */
  readonly working: string | undefined;
  readonly ringing: boolean;
  readonly size: number;
}) {
  const gt = useGT();
  const call = useDotCallStore();
  const { state, level } = dotOrbState({
    ...call,
    relaying: props.working !== undefined,
    ringing: props.ringing,
  });
  // During a call the upper-left corner says whether the Dot hears the owner, whatever the orb does.
  const mic = call.phase === "live" ? (call.micOpen ? "open" : "closed") : undefined;
  const MicGlyph = mic === "closed" ? MicOffIcon : MicIcon;
  const connection: DotConnection | undefined =
    call.phase === "connecting"
      ? "connecting"
      : call.phase === "live" && call.reconnecting
        ? "reconnecting"
        : call.phase === "idle" && props.dotId !== undefined && call.failedDotId === props.dotId
          ? "failed"
          : undefined;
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
          className={cn(
            BADGE_CLASS,
            "-top-1 -left-1",
            mic === "open" ? "text-success" : "text-destructive",
          )}
          data-mic={mic}
          data-testid="dot-orb-mic"
        >
          <MicGlyph className="size-2.5" strokeWidth={2.5} />
        </span>
      )}
      {connection === undefined ? null : <DotConnectionBadge connection={connection} />}
      {props.working === undefined ? null : (
        <OrbBadge
          className="-right-1 -bottom-1 text-foreground"
          tip={gt("Working on: {request}", { request: props.working })}
          testId="dot-orb-working"
        >
          <CogIcon className="size-2.5 motion-safe:animate-spin" strokeWidth={2.5} />
        </OrbBadge>
      )}
    </span>
  );
}
