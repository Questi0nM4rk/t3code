import { useEffect, useId, useLayoutEffect, useRef } from "react";

import { ORB_FACE_COLOR } from "./orbColor";
import { blobPath, faceShape, ORB_VIEW, type OrbState } from "./orbGeometry";
import type { OrbLook } from "./orbLook";

export type DotOrbProps = {
  look: OrbLook;
  state: OrbState;
  /** Voice level 0 to 1, from outside. It moves the body only while listening or speaking. */
  level?: number;
  /** Width and height in pixels. */
  size: number;
};

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const nowSeconds = () => performance.now() / 1000;

function paintBody(
  body: SVGPathElement | null,
  bulge: readonly number[],
  level: number,
  seconds: number,
) {
  body?.setAttribute("d", blobPath(bulge, level, seconds));
}

/** Calls `paint` every frame until the returned function is called. */
function startFrameLoop(paint: (seconds: number) => void): () => void {
  let frame = requestAnimationFrame(function tick(now) {
    paint(now / 1000);
    frame = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(frame);
}

/**
 * One Dot: a blob with a face. Nothing repaints while idle, thinking, muted or silent; a frame
 * loop runs only while the level is above zero in listening or speaking, and it writes the body
 * path directly, so React never re-renders at frame rate.
 */
export function DotOrb({ look, state, level = 0, size }: DotOrbProps) {
  const gradientId = useId();
  const bodyRef = useRef<SVGPathElement>(null);
  const latest = useRef({ look, level: 0 });

  const voiced = state === "listening" || state === "speaking";
  const shownLevel = voiced ? clamp01(level) : 0;
  const animated = shownLevel > 0;
  const face = faceShape(look.face, state, shownLevel, (2 * ORB_VIEW) / size);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the body path is painted by hand so the frame loop below can move it without a render
  useLayoutEffect(() => {
    latest.current = { look, level: shownLevel };
    paintBody(bodyRef.current, look.bulge, shownLevel, nowSeconds());
  }, [look, shownLevel, latest, bodyRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a requestAnimationFrame loop is an outside clock; it exists only while the voice is audible
  useEffect(() => {
    if (!animated) return;
    return startFrameLoop((seconds) => {
      paintBody(bodyRef.current, latest.current.look.bulge, latest.current.level, seconds);
    });
  }, [animated, latest, bodyRef]);

  const lastStop = look.stops.length - 1;
  return (
    <svg
      aria-hidden
      className="block shrink-0 overflow-visible"
      height={size}
      viewBox={`${-ORB_VIEW} ${-ORB_VIEW} ${2 * ORB_VIEW} ${2 * ORB_VIEW}`}
      width={size}
    >
      <defs>
        <radialGradient cx="35%" cy="30%" id={gradientId} r="80%">
          {look.stops.map((color, i) => (
            <stop
              // The stops are an ordered list; position is their identity.
              // oxlint-disable-next-line react/no-array-index-key
              key={i}
              offset={lastStop === 0 ? 0 : i / lastStop}
              stopColor={color}
            />
          ))}
        </radialGradient>
      </defs>
      <path ref={bodyRef} fill={`url(#${gradientId})`} />
      {face.eyes.map((eye) => (
        <ellipse
          cx={eye.cx}
          cy={eye.cy}
          fill={ORB_FACE_COLOR}
          key={eye.cx}
          rx={face.eyeRx}
          ry={face.eyeRy}
        />
      ))}
      {face.mouth.kind === "open" ? (
        <ellipse
          cx={0}
          cy={face.mouth.cy}
          fill={ORB_FACE_COLOR}
          rx={face.mouth.rx}
          ry={face.mouth.ry}
        />
      ) : (
        <path
          d={face.mouth.d}
          fill="none"
          stroke={ORB_FACE_COLOR}
          strokeLinecap="round"
          strokeWidth={face.mouth.strokeWidth}
        />
      )}
    </svg>
  );
}
