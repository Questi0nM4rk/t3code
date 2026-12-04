import { useGT } from "gt-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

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

type Handle =
  | { readonly kind: "point"; readonly index: number }
  | { readonly kind: "eye"; readonly side: -1 | 1 }
  | { readonly kind: "mouth" };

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
    case "mouth":
      return { x: face.mouthWidth * ORB_RADIUS, y: MOUTH_Y * ORB_RADIUS };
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
 * (spacing, both eyes) and up and down, the mouth's corner drags its width and its depth. The
 * handles show while the orb is hovered, focused or dragged; `children` gets that as `editing`, so
 * the orb holds still under them.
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
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; x: number; y: number; start: OrbLook } | null>(null);
  const editing = hovered || focused || dragging;

  const pixelsPerUnit = size / (2 * ORB_VIEW);
  // A pixel of drag in fractions of the radius.
  const perPixel = 1 / (ORB_RADIUS * pixelsPerUnit * DRAG_GAIN);
  const handles: Handle[] = [
    ...look.bulge.map((_, index) => ({ kind: "point", index }) as const),
    { kind: "eye", side: -1 },
    { kind: "eye", side: 1 },
    { kind: "mouth" },
  ];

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

  const endDrag = () => {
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
          setFocused(false);
      }}
      // Keyboard focus only: a handle focused by a drag must not keep the orb still after it.
      onFocus={(event) => setFocused(event.target.matches(":focus-visible"))}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {children(editing)}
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
        return (
          <div
            aria-label={label}
            aria-valuemax={max}
            aria-valuemin={min}
            aria-valuenow={now}
            aria-valuetext={text}
            className={cn(
              "absolute flex size-5 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing",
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
              const arrow = ARROWS[event.key];
              if (arrow === undefined) return;
              event.preventDefault();
              onChange(nudged(look, handle, arrow[0], arrow[1]));
            }}
            onLostPointerCapture={endDrag}
            onPointerCancel={endDrag}
            onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              event.currentTarget.focus();
              drag.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                start: look,
              };
              setDragging(true);
            }}
            onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
              const from = drag.current;
              if (from === null || from.pointerId !== event.pointerId) return;
              onChange(
                shifted(
                  from.start,
                  handle,
                  (event.clientX - from.x) * perPixel,
                  (event.clientY - from.y) * perPixel,
                ),
              );
            }}
            onPointerUp={endDrag}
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
