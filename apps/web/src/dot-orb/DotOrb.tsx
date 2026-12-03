import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef } from "react";

import { ORB_FACE_COLOR } from "@t3tools/shared/orbColor";
import { cn } from "~/lib/utils";
import {
  blobPath,
  faceShape,
  isVoicedState,
  normalizeLevel,
  ORB_VIEW,
  type OrbState,
  voiceScale,
} from "./orbGeometry";
import type { OrbLook } from "@t3tools/shared/orbLook";

export type DotOrbProps = {
  look: OrbLook;
  state: OrbState;
  /** Voice level 0 to 1, from outside. It moves the body only while listening or speaking. */
  level?: number;
  /** Width and height in pixels. */
  size: number;
};

const nowSeconds = () => performance.now() / 1000;

/**
 * Each state's motion, so the state reads at a glance: idle breathes, ringing beats under its
 * waves, listening and speaking grow with the voice. Only scale and rotate are animated, by CSS, so
 * many orbs cost no JavaScript per frame; `motion-safe` keeps every orb still for reduced motion.
 */
const ORB_MOTION: Record<OrbState, string> = {
  idle: "motion-safe:animate-orb-breathe",
  ringing: "motion-safe:animate-orb-ring",
  listening:
    "motion-safe:scale-(--orb-voice-scale) motion-safe:transition-[scale] motion-safe:duration-100 motion-safe:ease-out",
  speaking:
    "motion-safe:scale-(--orb-voice-scale) motion-safe:transition-[scale] motion-safe:duration-100 motion-safe:ease-out",
  thinking: "",
  muted: "",
};
/** Thinking turns the body around the drawing's origin, the orb's centre; the face stays upright. */
const THINKING_BODY_MOTION = "motion-safe:animate-orb-spin";
/** A wave leaves the ringing orb every 0.8 s: each wave's offset into its 2.4 s cycle. */
const RING_WAVE_DELAYS = [0, -0.8, -1.6];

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
 * One Dot: a blob with a face. The state's motion is CSS (see `ORB_MOTION`); a frame loop runs
 * only while the level is above zero in listening or speaking, and it writes the body path
 * directly, so React never re-renders at frame rate.
 */
export function DotOrb({ look, state, level = 0, size }: DotOrbProps) {
  const gradientId = useId();
  const bodyRef = useRef<SVGPathElement>(null);
  const latest = useRef({ look, level: 0 });

  const shownLevel = isVoicedState(state) ? normalizeLevel(level) : 0;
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
    <span aria-hidden className="relative block shrink-0" style={{ width: size, height: size }}>
      {state === "ringing"
        ? RING_WAVE_DELAYS.map((delay) => (
            <span
              className="absolute inset-0 scale-125 rounded-full border-2 border-primary opacity-40 motion-safe:animate-orb-wave"
              data-orb-wave
              key={delay}
              style={{ animationDelay: `${delay}s` }}
            />
          ))
        : null}
      <svg
        className={cn("block overflow-visible", ORB_MOTION[state])}
        height={size}
        // The size the voice gives the orb; the listening and speaking classes apply it.
        style={{ "--orb-voice-scale": voiceScale(shownLevel) } as CSSProperties}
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
        <path
          className={state === "thinking" ? THINKING_BODY_MOTION : undefined}
          fill={`url(#${gradientId})`}
          ref={bodyRef}
        />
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
    </span>
  );
}
