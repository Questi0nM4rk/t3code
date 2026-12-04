import { useGT } from "gt-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import {
  ORB_BULGE_LIMIT,
  ORB_BULGE_STEP,
  ORB_FACE_BOUNDS,
  type OrbLook,
} from "@t3tools/shared/orbLook";
import { setBulge, setFaceParam } from "./orbEdit";
import { MOUTH_Y, ORB_RADIUS, ORB_VIEW, pointAngle } from "./orbGeometry";

/**
 * A part moves this many times slower than the pointer. Its whole range is a few pixels of the
 * drawn orb (a point moves about 6 px each way on 160 px), so the range takes about 70 px of drag.
 */
const DRAG_GAIN = 6;
/**
 * The mouth handle sits this far along the drawn smile (a quadratic from corner to corner), so it
 * follows both the width and the depth and stays clear of the eye handles at every bound.
 */
const MOUTH_HANDLE_T = 0.75;

type Handle =
  | { readonly kind: "point"; readonly index: number }
  | { readonly kind: "eye"; readonly side: -1 | 1 }
  | { readonly kind: "mouth" };

type Drag = {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly start: OrbLook;
  /** The last look handed to `onChange`, and the one waiting for the next frame. */
  shown: OrbLook;
  pending: OrbLook | null;
  frame: number | null;
};

/** `base` with the handle's part moved by `x` and `y`, in fractions of the radius, screen axes. */
function shifted(base: OrbLook, handle: Handle, x: number, y: number): OrbLook {
  const face = base.face;
  switch (handle.kind) {
    case "point": {
      const angle = pointAngle(handle.index, base.bulge.length);
      const outward = x * Math.cos(angle) + y * Math.sin(angle);
      return setBulge(base, handle.index, (base.bulge[handle.index] ?? 0) + outward);
    }
    case "eye":
      return setFaceParam(
        setFaceParam(base, "eyeSpacing", face.eyeSpacing + handle.side * x),
        "eyeHeight",
        face.eyeHeight + y,
      );
    case "mouth":
      return setFaceParam(
        setFaceParam(base, "mouthWidth", face.mouthWidth + x),
        "mouthHeight",
        face.mouthHeight + y,
      );
  }
}

/** The values the handle edits, to tell whether a move changed anything. */
function edited(look: OrbLook, handle: Handle): readonly number[] {
  switch (handle.kind) {
    case "point":
      return [look.bulge[handle.index] ?? 0];
    case "eye":
      return [look.face.eyeSpacing, look.face.eyeHeight];
    case "mouth":
      return [look.face.mouthWidth, look.face.mouthHeight];
  }
}

const sameEdit = (a: OrbLook, b: OrbLook, handle: Handle) => {
  const before = edited(b, handle);
  return edited(a, handle).every((v, i) => v === before[i]);
};

/** One arrow key press: a point steps out (up, right) or in (down, left); a face part steps that way. */
function nudged(look: OrbLook, handle: Handle, sx: number, sy: number): OrbLook {
  if (handle.kind === "point") {
    const outward = sx !== 0 ? sx : -sy;
    return setBulge(look, handle.index, (look.bulge[handle.index] ?? 0) + outward * ORB_BULGE_STEP);
  }
  const [xKey, yKey] =
    handle.kind === "eye"
      ? (["eyeSpacing", "eyeHeight"] as const)
      : (["mouthWidth", "mouthHeight"] as const);
  return shifted(look, handle, sx * ORB_FACE_BOUNDS[xKey].step, sy * ORB_FACE_BOUNDS[yKey].step);
}

/** Where the handle sits, in the drawing's units from the middle: on the part it moves. */
function handleAt(look: OrbLook, handle: Handle): { x: number; y: number } {
  const face = look.face;
  switch (handle.kind) {
    case "point": {
      const angle = pointAngle(handle.index, look.bulge.length);
      const r = ORB_RADIUS * (1 + (look.bulge[handle.index] ?? 0));
      return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
    }
    case "eye":
      return { x: handle.side * face.eyeSpacing * ORB_RADIUS, y: face.eyeHeight * ORB_RADIUS };
    case "mouth": {
      // The smile is M(-w, y0) Q(0, y0 + h) (w, y0): at t its point is (w(2t - 1), y0 + 2t(1 - t)h).
      const t = MOUTH_HANDLE_T;
      return {
        x: face.mouthWidth * (2 * t - 1) * ORB_RADIUS,
        y: (MOUTH_Y + 2 * t * (1 - t) * face.mouthHeight) * ORB_RADIUS,
      };
    }
  }
}

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Handles on the large preview orb: each shape point drags in and out, each eye drags sideways
 * (spacing, both eyes) and up and down, the mouth drags its width and its depth. The handles show
 * while the orb is hovered, used from the keyboard or dragged; `children` gets that as `editing`,
 * so the orb holds still under them.
 */
export function OrbHandles({
  look,
  size,
  onChange,
  children,
}: {
  look: OrbLook;
  size: number;
  onChange: (look: OrbLook) => void;
  children: (editing: boolean) => ReactNode;
}) {
  const gt = useGT();
  const hintId = useId();
  const [hovered, setHovered] = useState(false);
  // Keyboard use only: a handle a pointer focused does not keep the orb still once the pointer leaves.
  const [keyboard, setKeyboard] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const editing = hovered || keyboard || dragging;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a drag's frame request is an outside clock; it must not fire after the handles are gone
  useEffect(
    () => () => {
      const frame = drag.current?.frame;
      if (frame != null) cancelAnimationFrame(frame);
    },
    [drag],
  );

  const pixelsPerUnit = size / (2 * ORB_VIEW);
  // A pixel of drag in fractions of the radius.
  const perPixel = 1 / (ORB_RADIUS * pixelsPerUnit * DRAG_GAIN);
  const handles: Handle[] = [
    ...look.bulge.map((_, index) => ({ kind: "point", index }) as const),
    { kind: "eye", side: -1 },
    { kind: "eye", side: 1 },
    { kind: "mouth" },
  ];
  const twoAxis = gt("Two-axis slider");
  const hints = {
    eye: gt("Left and Right change the spacing, Up and Down the height"),
    mouth: gt("Left and Right change the width, Up and Down the depth"),
  };

  const describe = (handle: Handle) => {
    const face = look.face;
    switch (handle.kind) {
      case "point": {
        const bulge = look.bulge[handle.index] ?? 0;
        return {
          label: gt("Point {n}", { n: handle.index + 1 }),
          min: -ORB_BULGE_LIMIT,
          max: ORB_BULGE_LIMIT,
          now: bulge,
          text: bulge.toFixed(3),
        };
      }
      case "eye":
        return {
          label: handle.side < 0 ? gt("Left eye") : gt("Right eye"),
          ...ORB_FACE_BOUNDS.eyeSpacing,
          now: face.eyeSpacing,
          text: gt("Spacing {spacing}, height {height}", {
            spacing: face.eyeSpacing.toFixed(3),
            height: face.eyeHeight.toFixed(3),
          }),
        };
      case "mouth":
        return {
          label: gt("Mouth"),
          ...ORB_FACE_BOUNDS.mouthWidth,
          now: face.mouthWidth,
          text: gt("Width {width}, height {height}", {
            width: face.mouthWidth.toFixed(3),
            height: face.mouthHeight.toFixed(3),
          }),
        };
    }
  };

  const flush = (current: Drag) => {
    current.frame = null;
    if (current.pending === null) return;
    current.shown = current.pending;
    current.pending = null;
    onChange(current.shown);
  };

  // Only the pointer that started the drag ends it; the last position is never dropped.
  const endDrag = (pointerId: number) => {
    const current = drag.current;
    if (current === null || current.pointerId !== pointerId) return;
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    flush(current);
    drag.current = null;
    setDragging(false);
  };

  return (
    <div
      className="relative"
      style={{ width: size, height: size }}
      onBlur={(event) => {
        if (
          !(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          )
        )
          setKeyboard(false);
      }}
      onFocus={(event) => setKeyboard(event.target.matches(":focus-visible"))}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {children(editing)}
      {Object.entries(hints).map(([kind, hint]) => (
        <span className="sr-only" id={`${hintId}-${kind}`} key={kind}>
          {hint}
        </span>
      ))}
      {handles.map((handle) => {
        const at = handleAt(look, handle);
        const { label, min, max, now, text } = describe(handle);
        const key =
          handle.kind === "point"
            ? `point-${handle.index}`
            : handle.kind === "eye"
              ? handle.side < 0
                ? "eye-left"
                : "eye-right"
              : "mouth";
        const twoAxes = handle.kind !== "point";
        return (
          <div
            aria-describedby={twoAxes ? `${hintId}-${handle.kind}` : undefined}
            aria-label={label}
            aria-roledescription={twoAxes ? twoAxis : undefined}
            aria-valuemax={max}
            aria-valuemin={min}
            aria-valuenow={now}
            aria-valuetext={text}
            className={cn(
              "absolute flex -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing",
              // The mouth's hit box is smaller, so it never reaches an eye's.
              handle.kind === "mouth" ? "size-4" : "size-5",
              editing ? "opacity-100" : "opacity-0",
            )}
            data-orb-handle={key}
            key={key}
            role="slider"
            style={{
              left: size / 2 + at.x * pixelsPerUnit,
              top: size / 2 + at.y * pixelsPerUnit,
            }}
            tabIndex={0}
            onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
              setKeyboard(true);
              const arrow = ARROWS[event.key];
              if (arrow === undefined) return;
              event.preventDefault();
              onChange(nudged(look, handle, arrow[0], arrow[1]));
            }}
            onLostPointerCapture={(event) => endDrag(event.pointerId)}
            onPointerCancel={(event) => endDrag(event.pointerId)}
            onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
              // One drag at a time: a second finger does not take the first one's handle.
              if (event.button !== 0 || drag.current !== null) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              event.currentTarget.focus();
              setKeyboard(false);
              drag.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                start: look,
                shown: look,
                pending: null,
                frame: null,
              };
              setDragging(true);
            }}
            onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
              const current = drag.current;
              if (current === null || current.pointerId !== event.pointerId) return;
              const next = shifted(
                current.start,
                handle,
                (event.clientX - current.x) * perPixel,
                (event.clientY - current.y) * perPixel,
              );
              // Most moves stay inside one step: nothing to render.
              if (sameEdit(next, current.pending ?? current.shown, handle)) return;
              current.pending = next;
              if (current.frame === null) {
                current.frame = requestAnimationFrame(() => flush(current));
              }
            }}
            onPointerUp={(event) => endDrag(event.pointerId)}
          >
            <span
              className={cn(
                "block rounded-full border-2 border-foreground",
                handle.kind === "point" && "size-2.5 bg-background",
                handle.kind === "eye" && "size-5",
                handle.kind === "mouth" && "size-3 bg-background",
              )}
            />
          </div>
        );
      })}
    </div>
  );
}
