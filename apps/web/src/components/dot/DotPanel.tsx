import type { Dot, DotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT } from "gt-react";

import { DotOrb } from "../../dot-orb";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { cn } from "../../lib/utils";
import { useEnvironmentThread } from "../../state/threads";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { callDot, useDotCallStore } from "./dotCall";
import { DotOrbLive } from "./DotOrbLive";

const ROW_ORB_SIZE = 36;

/** One Dot in the row: its orb, its name below it; a click calls it. */
function DotRowItem(props: {
  readonly dot: Dot;
  readonly selected: boolean;
  readonly relaying: boolean;
}) {
  const gt = useGT();
  const inCall = useDotCallStore((state) => state.phase !== "idle" && state.dotId === props.dot.id);
  const muted = useDotCallStore((state) => state.muted);
  const live = useDotCallStore((state) => state.phase === "live");
  const label =
    inCall && live
      ? muted
        ? gt("Unmute the Dot call")
        : gt("Mute the Dot call")
      : gt("Call {name}", { name: props.dot.name });
  return (
    <button
      type="button"
      className={cn(
        "flex w-16 shrink-0 cursor-pointer flex-col items-center gap-1 rounded-md p-1 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.selected && "bg-sidebar-row-hover",
      )}
      aria-label={label}
      aria-current={props.selected ? "true" : undefined}
      data-testid="dot-row-item"
      data-dot-id={props.dot.id}
      onClick={() => callDot(props.dot.id)}
    >
      {inCall ? (
        <DotOrbLive look={props.dot.look} relaying={props.relaying} size={ROW_ORB_SIZE} />
      ) : (
        <DotOrb look={props.dot.look} state="idle" size={ROW_ORB_SIZE} />
      )}
      <span className="w-full truncate text-center text-xs">{props.dot.name}</span>
    </button>
  );
}

/** The selected Dot's one thread, as a sidebar row that opens it by its route. */
function DotThreadRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly dotName: string;
}) {
  const gt = useGT();
  const routeRef = useThreadRouteRef();
  const { data } = useEnvironmentThread(props.environmentId, props.threadId);
  const title = Option.getOrNull(Option.map(data, (projection) => projection.thread.title));
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          size="sm"
          isActive={
            routeRef?.environmentId === props.environmentId && routeRef.threadId === props.threadId
          }
          aria-label={gt("Open {name}'s thread", { name: props.dotName })}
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
 * The Dot panel above the footer: every Dot in a row that scrolls left to right, and under it the
 * thread of the Dot clicked last. The top-left corner above the row is kept for "Create Dot".
 */
export function DotPanel(props: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly dots: ReadonlyArray<Dot>;
  readonly selectedDotId: DotId | null;
  readonly relaying: boolean;
}) {
  const gt = useGT();
  const selected = props.dots.find((dot) => dot.id === props.selectedDotId);
  return (
    <div id={props.id} className="flex min-w-0 flex-col gap-1" data-testid="dot-panel">
      <div
        role="group"
        aria-label={gt("Dots")}
        className="flex min-w-0 gap-1 overflow-x-auto pb-1"
        data-testid="dot-row"
      >
        {props.dots.map((dot) => (
          <DotRowItem
            key={dot.id}
            dot={dot}
            selected={dot.id === props.selectedDotId}
            relaying={props.relaying}
          />
        ))}
      </div>
      {selected === undefined || selected.threadId === null ? null : (
        <DotThreadRow
          environmentId={props.environmentId}
          threadId={selected.threadId}
          dotName={selected.name}
        />
      )}
    </div>
  );
}
