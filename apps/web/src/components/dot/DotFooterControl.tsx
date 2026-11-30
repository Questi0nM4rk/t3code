import { PhoneOffIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect } from "react";

import { dotCallView } from "../../state/dot";
import { useEnvironmentQuery } from "../../state/query";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { hangUpDotCall, setDotTalkHeld, toggleDotCall, useDotCallStore } from "./dotCall";
import type { DotCallView } from "./dotCallView";
import { DotOrb } from "./DotOrb";

function DotOrbLive() {
  const level = useDotCallStore((state) => state.level);
  return <DotOrb level={level} />;
}

function DotCallCaptions(props: { readonly view: DotCallView }) {
  const last = props.view.captions.at(-1);
  const working = props.view.working.at(-1);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs" aria-live="polite">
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

  const label =
    phase === "idle"
      ? gt("Talk to the Dot")
      : phase === "connecting"
        ? gt("Calling the Dot…")
        : muted
          ? gt("Unmute the Dot call")
          : gt("Mute the Dot call");

  return (
    <div className="flex items-center gap-2 px-2" data-testid="dot-footer">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        title={label}
        aria-pressed={live ? !muted : undefined}
        onClick={() => toggleDotCall()}
      >
        <span
          className={cn(
            "flex size-4 items-center justify-center",
            live && !muted ? "text-primary" : "text-muted-foreground",
          )}
        >
          <DotOrbLive />
        </span>
      </Button>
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
