import type { Dot, DotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { ChevronDownIcon, PhoneOffIcon, PlusIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useRef, useState } from "react";

import { DotOrb, generateOrbLook } from "../../dot-orb";
import { randomSeed } from "../../dot-orb/orbEdit";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { cn } from "../../lib/utils";
import { useEnvironmentThread } from "../../state/threads";
import { Button } from "../ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import {
  callDot,
  callDotOf,
  hangUpDotCall,
  pickUpDotCall,
  useActiveDotStore,
  useDotCallStore,
} from "./dotCall";
import type { DotCallView } from "./dotCallView";
import { DotEditorDialog, type DotEditorTarget } from "./DotEditorDialog";
import { DotOrbLive } from "./DotOrbLive";

const ROW_ORB_SIZE = 36;

/** Stable, so the close chevron takes focus once, when the pane opens. */
const focusOnMount = (element: HTMLElement | null) => element?.focus();

/**
 * One Dot in the row: its orb and its name below it. A click calls it, a second click mutes and
 * unmutes its call, and the calling Dot has hang-up under its name. A right click (or the context
 * menu key) opens its edit window.
 */
function DotTile(props: {
  readonly dot: Dot;
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  /** This Dot's call connects or runs. */
  readonly inCall: boolean;
  /** Another Dot's call connects or runs, so a click does nothing. */
  readonly blocked: boolean;
  /** The rings wait for this Dot's pick-up (the call is idle). */
  readonly ringing: boolean;
  /** The ring count shows on this tile. */
  readonly ringCount: number;
  readonly relaying: boolean;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const tileRef = useRef<HTMLButtonElement>(null);
  const live = useDotCallStore((state) => props.inCall && state.phase === "live");
  const muted = useDotCallStore((state) => state.muted);
  const name = props.dot.name;
  const label = props.blocked
    ? gt("{name}: hang up the current call first", { name })
    : props.ringing
      ? gt("Pick up the call with {name}, {count} waiting", { name, count: props.ringCount })
      : !props.inCall
        ? gt("Call {name}", { name })
        : !live
          ? gt("Calling {name}…", { name })
          : muted
            ? gt("Unmute {name}'s call", { name })
            : gt("Mute {name}'s call", { name });
  const onClick = () => {
    if (!props.ringing) {
      callDot(props.dot.id, props.environmentId);
      return;
    }
    useActiveDotStore.setState({ dotId: props.dot.id });
    pickUpDotCall(props.environmentId, (threadId) => {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: props.environmentId, threadId },
      });
    });
  };
  return (
    <div className="flex w-16 shrink-0 flex-col items-center gap-0.5" data-testid="dot-tile">
      <button
        type="button"
        className={cn(
          "flex w-full cursor-pointer flex-col items-center gap-1 rounded-md p-1 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-disabled:cursor-default aria-disabled:hover:bg-transparent",
          props.selected && "bg-sidebar-row-hover",
        )}
        ref={tileRef}
        aria-label={label}
        aria-pressed={live ? !muted : undefined}
        aria-current={props.selected ? "true" : undefined}
        aria-disabled={props.blocked ? true : undefined}
        data-testid="dot-row-item"
        data-dot-id={props.dot.id}
        data-ringing={props.ringing ? props.ringCount : undefined}
        onClick={onClick}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onEdit();
        }}
      >
        <span className="relative block">
          {props.inCall ? (
            <DotOrbLive
              look={props.dot.look}
              relaying={props.relaying}
              ringing={false}
              size={ROW_ORB_SIZE}
            />
          ) : (
            <DotOrb
              look={props.dot.look}
              state={props.ringing ? "ringing" : "idle"}
              size={ROW_ORB_SIZE}
            />
          )}
          {props.ringCount > 0 ? (
            <span
              aria-hidden
              className="absolute -top-1 -right-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-4 font-semibold text-primary-foreground tabular-nums"
            >
              {props.ringCount}
            </span>
          ) : null}
        </span>
        <span className="w-full truncate text-center text-xs">{name}</span>
      </button>
      {props.inCall ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Hang up {name}'s call", { name })}
          title={gt("Hang up {name}'s call", { name })}
          data-testid="dot-tile-hang-up"
          onClick={() => {
            // The hang-up button goes with the call, so focus stays on the Dot's tile.
            tileRef.current?.focus();
            void hangUpDotCall();
          }}
        >
          <PhoneOffIcon />
        </Button>
      ) : null}
    </div>
  );
}

/** The call in one line under the row: push to talk, the last caption, or the running work. */
function DotCallLine(props: { readonly view: DotCallView | null; readonly dotName: string }) {
  const gt = useGT();
  const phase = useDotCallStore((state) => state.phase);
  const talkHeld = useDotCallStore((state) => state.talkHeld && state.muted);
  const last = props.view?.captions.at(-1);
  const working = props.view?.working.at(-1);
  const line = talkHeld ? (
    <span className="font-medium" data-testid="dot-talk-held">
      <T>Talking (right Shift)</T>
    </span>
  ) : last !== undefined ? (
    <span className={cn(last.role === "user" && "text-muted-foreground")}>
      {last.role === "assistant"
        ? gt("{name}: {text}", { name: props.dotName, text: last.text })
        : last.text}
    </span>
  ) : working !== undefined ? (
    <span className="text-muted-foreground">
      <T>
        Working on: <Var>{working.text}</Var>
      </T>
    </span>
  ) : phase === "connecting" ? (
    <span className="text-muted-foreground">{gt("Calling {name}…", { name: props.dotName })}</span>
  ) : null;
  return (
    <p className="min-h-4 truncate px-1 text-xs" aria-live="polite" data-testid="dot-call-line">
      {line}
    </p>
  );
}

/** The selected Dot's one thread, as a sidebar row that opens it by its route. */
function DotThreadRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly dotName: string;
}) {
  const routeRef = useThreadRouteRef();
  const { data } = useEnvironmentThread(props.environmentId, props.threadId);
  // The Dot's name until the thread's title arrives; the thread starts with that name as title.
  const title = Option.getOrElse(
    Option.map(data, (projection) => projection.thread.title),
    () => props.dotName,
  );
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          size="sm"
          isActive={
            routeRef?.environmentId === props.environmentId && routeRef.threadId === props.threadId
          }
          data-testid="dot-thread-row"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId: props.environmentId, threadId: props.threadId }}
            />
          }
        >
          <span className="min-w-0 flex-1 truncate">{title}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/**
 * The open Dot panel, one pane in place of the footer: every Dot in a row that scrolls left to
 * right, the call's line under it during a call, then the thread of the Dot clicked last. "Create
 * Dot" sits top-left and the chevron top-right closes it.
 */
export function DotPanel(props: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly dots: ReadonlyArray<Dot>;
  readonly selectedDotId: DotId | null;
  readonly callDotId: DotId | null;
  readonly view: DotCallView | null;
  readonly ringCount: number;
  readonly relaying: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const phase = useDotCallStore((state) => state.phase);
  const [editor, setEditor] = useState<{
    readonly open: boolean;
    readonly key: number;
    readonly target: DotEditorTarget | null;
  }>({ open: false, key: 0, target: null });
  const openEditor = (target: DotEditorTarget) =>
    setEditor((current) => ({ open: true, key: current.key + 1, target }));
  const selected = props.dots.find((dot) => dot.id === props.selectedDotId);
  // The Dot of the call, resolved as the call resolves it: no id yet asks for the first Dot. A call
  // whose Dot was deleted has none, so no other Dot shows in it. A pick-up calls the first Dot, so
  // idle rings show there; in a call they show on the Dot that reports them.
  const callingDot = phase === "idle" ? undefined : callDotOf(props.dots, props.callDotId);
  const ringDotId = phase === "idle" ? props.dots[0]?.id : callingDot?.id;
  return (
    <div id={props.id} className="flex min-w-0 flex-col gap-1" data-testid="dot-panel">
      <div className="flex items-center justify-between">
        <Button
          size="xs"
          variant="ghost"
          data-testid="dot-create"
          onClick={() => openEditor({ dot: null, look: generateOrbLook(randomSeed()) })}
        >
          <PlusIcon />
          <T>Create Dot</T>
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Hide the Dots")}
          title={gt("Hide the Dots")}
          aria-expanded
          aria-controls={props.id}
          data-testid="dot-panel-close"
          ref={focusOnMount}
          onClick={props.onClose}
        >
          <ChevronDownIcon />
        </Button>
      </div>
      <div
        role="group"
        aria-label={gt("Dots")}
        // The scroll box clips: pt-3.5 and px-1 give a ringing tile's widest wave (1.9 times the orb) room.
        className="flex min-w-0 gap-1 overflow-x-auto px-1 pt-3.5 pb-1"
        data-testid="dot-row"
      >
        {props.dots.map((dot) => (
          <DotTile
            key={dot.id}
            dot={dot}
            environmentId={props.environmentId}
            selected={dot.id === props.selectedDotId}
            inCall={dot.id === callingDot?.id}
            blocked={phase !== "idle" && dot.id !== callingDot?.id}
            ringing={phase === "idle" && props.ringCount > 0 && dot.id === ringDotId}
            ringCount={dot.id === ringDotId ? props.ringCount : 0}
            relaying={props.relaying}
            onEdit={() => openEditor({ dot, look: dot.look })}
          />
        ))}
      </div>
      {callingDot === undefined ? null : (
        <DotCallLine view={props.view} dotName={callingDot.name} />
      )}
      {selected === undefined || selected.threadId === null ? null : (
        <DotThreadRow
          environmentId={props.environmentId}
          threadId={selected.threadId}
          dotName={selected.name}
        />
      )}
      <DotEditorDialog
        environmentId={props.environmentId}
        open={editor.open}
        target={editor.target}
        openKey={editor.key}
        onOpenChange={(open) => setEditor((current) => ({ ...current, open }))}
      />
    </div>
  );
}
