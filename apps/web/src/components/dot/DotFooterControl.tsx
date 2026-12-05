import type { Dot, DotId, DotRing } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronUpIcon, PhoneOffIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect, useId, useRef } from "react";

import { dotActive, dotCallView, dotList, dotRings } from "../../state/dot";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  hangUpDotCall,
  pickUpDotCall,
  setDotTalkHeld,
  toggleDotCall,
  useDotCallStore,
  useDotPanelStore,
} from "./dotCall";
import type { DotCallView } from "./dotCallView";
import { DotCallTimer, DotOrbLive } from "./DotOrbLive";
import { DotPanel } from "./DotPanel";

const DOT_ORB_SIZE = 32;

function DotCallCaptions(props: { readonly view: DotCallView }) {
  const last = props.view.captions.at(-1);
  const working = props.view.working.at(-1);
  const talkHeld = useDotCallStore((state) => state.talkHeld && state.muted);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs" aria-live="polite">
      {talkHeld ? (
        <p className="font-medium" data-testid="dot-talk-held">
          <T>Talking (right Shift)</T>
        </p>
      ) : null}
      {last === undefined ? null : (
        <p className={cn("line-clamp-3", last.role === "user" && "text-muted-foreground")}>
          {last.text}
        </p>
      )}
      {working === undefined ? null : (
        <p className="truncate text-muted-foreground">
          <T>
            Working on: <Var>{working.text}</Var>
          </T>
        </p>
      )}
    </div>
  );
}

/**
 * The active Dot in the sidebar footer: click to call, click again to mute, right Shift to talk.
 * The chevron opens the Dot panel in its place.
 */
export function DotFooterControl() {
  const gt = useGT();
  const phase = useDotCallStore((state) => state.phase);
  const muted = useDotCallStore((state) => state.muted);
  const environmentId = useDotCallStore((state) => state.environmentId);
  const callDotId = useDotCallStore((state) => state.dotId);
  const sessionId = useDotCallStore((state) => state.sessionId);
  const panelOpen = useDotPanelStore((state) => state.open);
  const setPanelOpen = (open: boolean) => useDotPanelStore.setState({ open });
  const panelId = useId();
  // Closing the pane hands focus back to the chevron that opened it.
  const returnFocus = useRef(false);
  const focusToggle = (element: HTMLButtonElement | null) => {
    if (element === null || !returnFocus.current) return;
    returnFocus.current = false;
    element.focus();
  };
  const { data: view } = useEnvironmentQuery<DotCallView, unknown>(
    environmentId !== null && sessionId !== null
      ? dotCallView({ environmentId, input: { sessionId } })
      : null,
  );
  const live = phase === "live";
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const dotEnvironmentId = environmentId ?? primaryEnvironmentId;
  const { data: dots } = useEnvironmentQuery<ReadonlyArray<Dot>, unknown>(
    dotEnvironmentId === null ? null : dotList({ environmentId: dotEnvironmentId, input: {} }),
  );
  const working = view?.working.at(-1)?.text;
  const { data: rings } = useEnvironmentQuery<ReadonlyArray<DotRing>, unknown>(
    dotEnvironmentId === null ? null : dotRings({ environmentId: dotEnvironmentId, input: {} }),
  );
  const { data: activeDotId } = useEnvironmentQuery<DotId | null, unknown>(
    dotEnvironmentId === null ? null : dotActive({ environmentId: dotEnvironmentId, input: {} }),
  );
  // A call shows the Dot it talks to (the Active Dot while a call to it picks it); waiting rings,
  // the Dot of the oldest one, which a pick-up calls; otherwise the Active Dot. Until the list
  // arrives, nothing is drawn in its place.
  const activeDot = dots?.find((dot) => dot.id === activeDotId);
  const ringDot = (rings ?? [])
    .map((ring) => dots?.find((dot) => dot.id === ring.dotId))
    .find((dot) => dot !== undefined);
  const shownDot =
    phase === "idle"
      ? (ringDot ?? activeDot)
      : dots?.find((dot) => dot.id === (callDotId ?? activeDotId));
  // The count is the shown Dot's own.
  const ringCount = (rings ?? []).filter((ring) => ring.dotId === shownDot?.id).length;
  const ringing = phase === "idle" && ringCount > 0;
  const navigate = useNavigate();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to right Shift on the window while a call is live, for push to talk
  useEffect(() => {
    if (!live) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.code === "ShiftRight") setDotTalkHeld(event.type === "keydown");
    };
    const release = () => setDotTalkHeld(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", release);
    };
  }, [live]);

  const label = ringing
    ? gt("Pick up the Dot's call, {count} waiting", { count: ringCount })
    : phase === "idle"
      ? gt("Talk to the Dot")
      : phase === "connecting"
        ? gt("Calling the Dot…")
        : muted
          ? gt("Unmute the Dot call")
          : gt("Mute the Dot call");

  if (panelOpen && dots !== null && dotEnvironmentId !== null) {
    return (
      <DotPanel
        id={panelId}
        environmentId={dotEnvironmentId}
        dots={dots}
        selectedDotId={activeDot?.id ?? null}
        callDotId={callDotId ?? activeDotId ?? null}
        view={view}
        rings={rings ?? []}
        onClose={() => {
          returnFocus.current = true;
          setPanelOpen(false);
        }}
      />
    );
  }

  return (
    <div className="flex items-center gap-2 px-2" data-testid="dot-footer">
      {/* The orb is the control itself, so it is a plain button the primitive's icon sizing cannot shrink. */}
      <button
        type="button"
        className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-label={label}
        aria-pressed={live ? !muted : undefined}
        data-ringing={ringing ? ringCount : undefined}
        onClick={() =>
          ringing && shownDot !== undefined
            ? void pickUpDotCall(dotEnvironmentId, shownDot.id, (threadId) => {
                if (dotEnvironmentId === null) return;
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: dotEnvironmentId, threadId },
                });
              })
            : toggleDotCall(dotEnvironmentId)
        }
      >
        <span className="relative block">
          <DotOrbLive
            dotId={shownDot?.id}
            look={shownDot?.look}
            working={working}
            ringing={ringing}
            size={DOT_ORB_SIZE}
          />
          {/* The count also shows in a call, where a ring waits until the voice has said it. */}
          {ringCount > 0 ? (
            <span
              aria-hidden
              className="absolute -top-1 -right-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-4 font-semibold text-primary-foreground tabular-nums"
            >
              {ringCount}
            </span>
          ) : null}
        </span>
      </button>
      {phase === "live" ? <DotCallTimer /> : null}
      {phase === "idle" ? (
        <p className="min-w-0 flex-1 truncate text-sm" data-testid="dot-footer-name">
          {shownDot?.name}
        </p>
      ) : view === null ? (
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{label}</p>
      ) : (
        <DotCallCaptions view={view} />
      )}
      {phase === "idle" ? null : (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Hang up the Dot call")}
          title={gt("Hang up the Dot call")}
          onClick={() => void hangUpDotCall()}
        >
          <PhoneOffIcon />
        </Button>
      )}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt("Show the Dots")}
        title={gt("Show the Dots")}
        aria-expanded={false}
        data-testid="dot-panel-toggle"
        ref={focusToggle}
        onClick={() => setPanelOpen(true)}
      >
        <ChevronUpIcon />
      </Button>
    </div>
  );
}
