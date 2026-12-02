import type { DotRing } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { PhoneOffIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect } from "react";

import { DotOrb, generateOrbLook } from "../../dot-orb";
import { dotCallView, dotRings } from "../../state/dot";
import { useProjects, useServerConfigs, useThreadShells } from "../../state/entities";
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
} from "./dotCall";
import type { DotCallView } from "./dotCallView";
import { dotOrbState, findDotThreadId, orbSeed } from "./dotOrbState";

const DOT_ORB_SIZE = 32;

/** The orb on its own, so level changes and thread updates re-render only it. */
function DotOrbLive(props: { readonly relaying: boolean }) {
  const call = useDotCallStore();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  const projects = useProjects();
  const threads = useThreadShells();
  const environmentId = call.environmentId ?? primaryEnvironmentId;
  const dotThreadId = findDotThreadId({
    environmentId,
    dotWorkspaceRoot:
      environmentId === null ? undefined : serverConfigs.get(environmentId)?.dotWorkspaceRoot,
    projects,
    threads,
  });
  // One look per Dot thread; before the Dot exists it uses a fixed seed.
  const look = generateOrbLook(orbSeed(dotThreadId ?? "dot"));
  const { state, level } = dotOrbState({ ...call, relaying: props.relaying });
  return (
    <span className="block" data-orb-state={state} data-testid="dot-orb">
      <DotOrb look={look} state={state} level={level} size={DOT_ORB_SIZE} />
    </span>
  );
}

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

/** The Dot in the sidebar footer: click to call, click again to mute, right Shift to talk. */
export function DotFooterControl() {
  const gt = useGT();
  const phase = useDotCallStore((state) => state.phase);
  const muted = useDotCallStore((state) => state.muted);
  const environmentId = useDotCallStore((state) => state.environmentId);
  const sessionId = useDotCallStore((state) => state.sessionId);
  const { data: view } = useEnvironmentQuery<DotCallView, unknown>(
    environmentId !== null && sessionId !== null
      ? dotCallView({ environmentId, input: { sessionId } })
      : null,
  );
  const live = phase === "live";
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const ringsEnvironmentId = environmentId ?? primaryEnvironmentId;
  const { data: rings } = useEnvironmentQuery<ReadonlyArray<DotRing>, unknown>(
    ringsEnvironmentId === null ? null : dotRings({ environmentId: ringsEnvironmentId, input: {} }),
  );
  const ringCount = rings?.length ?? 0;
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
          ringing
            ? pickUpDotCall(ringsEnvironmentId, (threadId) => {
                if (ringsEnvironmentId === null) return;
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: ringsEnvironmentId, threadId },
                });
              })
            : toggleDotCall()
        }
      >
        <span className="relative block">
          {ringing ? (
            <span
              aria-hidden
              className="absolute inset-0 rounded-full bg-primary/40 motion-safe:animate-ping"
            />
          ) : null}
          <DotOrbLive relaying={(view?.working.length ?? 0) > 0} />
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
      {phase === "idle" ? null : view === null ? (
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
    </div>
  );
}
