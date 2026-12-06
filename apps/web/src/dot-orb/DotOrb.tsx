import { useEffect, useId, useLayoutEffect, useRef } from "react";

import { ORB_FACE_COLOR } from "@t3tools/shared/orbColor";
import { useDialogCovers } from "~/components/ui/dialog";
import { useMediaQuery } from "~/hooks/useMediaQuery";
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
  /** Settles at its resting size and stays there, so the editor's handles stay on the parts. */
  still?: boolean;
};

const nowSeconds = () => performance.now() / 1000;

/** How long the orb takes to ease from wherever it is into a new state's size. */
const SETTLE_MS = 250;
/** How fast the size follows the voice: the time to close most of the gap to the level's size. */
const VOICE_EASE_SECONDS = 0.08;
/**
 * The repeating size of each state that has one, so the state reads at a glance: idle breathes
 * slowly, ringing beats once per wave. Each starts and ends at 1, where the settle leaves it.
 */
const STATE_PULSE: Partial<Record<OrbState, { keyframes: Keyframe[]; duration: number }>> = {
  idle: {
    keyframes: [
      { scale: 1, easing: "ease-out" },
      { scale: 1.08, easing: "ease-in-out", offset: 0.25 },
      { scale: 0.92, easing: "ease-in", offset: 0.75 },
      { scale: 1 },
    ],
    duration: 4000,
  },
  ringing: {
    keyframes: [
      { scale: 1, easing: "ease-out" },
      { scale: 1.14, easing: "ease-in", offset: 0.2 },
      { scale: 1, offset: 0.45 },
      { scale: 1 },
    ],
    duration: 800,
  },
};
/** A wave leaves the ringing orb every 0.8 s, with each beat: each wave's offset into its 2.4 s cycle. */
const RING_WAVE_DELAYS = [0, -0.8, -1.6];

/**
 * How far into its breath each Dot is, from its seed (a uint32, as `generateOrbLook` stores it), so
 * Dots side by side never breathe as one: 0 up to just under one breath.
 */
const breathOffsetMs = (seed: number, duration: number) =>
  (((seed >>> 0) % 1000) / 1000) * duration;

const readScale = (element: HTMLElement) => {
  const scale = getComputedStyle(element).scale;
  return scale === "none" ? 1 : Number.parseFloat(scale);
};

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
 * One Dot: a body and an upright face in one size box. A state change eases from the current size
 * into the state's pulse (Web Animations of `scale`); while a voice is audible a frame loop bends
 * the body and eases the size after it, without React renders. Only HTML boxes move, so the
 * compositor runs it; reduced motion keeps every orb still, and so does a dialog over the orb.
 */
export function DotOrb({ look, state, level = 0, size, still = false }: DotOrbProps) {
  const gradientId = useId();
  const sizeRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<SVGPathElement>(null);
  const covered = useDialogCovers();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)") || covered;
  const latest = useRef({ look, level: 0, reducedMotion });

  const shownLevel = isVoicedState(state) ? normalizeLevel(level) : 0;
  const animated = shownLevel > 0;
  const face = faceShape(look.face, state, shownLevel, (2 * ORB_VIEW) / size);
  // While a voice is audible the frame loop owns the size; otherwise the state's pulse does.
  const sizeMode = animated ? "voice" : state;
  const seed = look.seed;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the body path is painted by hand so the frame loop below can move it without a render
  useLayoutEffect(() => {
    latest.current = { look, level: shownLevel, reducedMotion };
    paintBody(bodyRef.current, look.bulge, shownLevel, nowSeconds());
  }, [look, shownLevel, reducedMotion, latest, bodyRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Web Animations are an outside clock; each size mode replaces the last one's from the size the orb has now
  useLayoutEffect(() => {
    const box = sizeRef.current;
    if (box === null) return;
    const from = readScale(box);
    for (const animation of box.getAnimations()) animation.cancel();
    box.style.scale = "";
    if (reducedMotion) return;
    if (sizeMode === "voice") {
      // The frame loop eases on from here.
      box.style.scale = String(from);
      return;
    }
    const settle = box.animate([{ scale: from }, { scale: 1 }], {
      duration: SETTLE_MS,
      easing: "ease-out",
    });
    const pulse = still ? undefined : STATE_PULSE[sizeMode];
    if (pulse === undefined) return;
    // The breath starts at once, mid-cycle, multiplied onto the settle.
    const breath = sizeMode === "idle";
    box.animate(pulse.keyframes, {
      duration: pulse.duration,
      delay: breath ? -breathOffsetMs(seed, pulse.duration) : SETTLE_MS,
      iterations: Number.POSITIVE_INFINITY,
      composite: breath ? "add" : "replace",
    });
    // The settle then starts from the orb's size over the breath's size now, so the two multiply
    // to the size the orb had: no jump.
    if (breath && settle.effect instanceof KeyframeEffect) {
      settle.effect.setKeyframes([{ scale: (from * from) / readScale(box) }, { scale: 1 }]);
    }
  }, [sizeMode, still, reducedMotion, seed, sizeRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a requestAnimationFrame loop is an outside clock; it exists only while the voice is audible
  useEffect(() => {
    const box = sizeRef.current;
    if (!animated || covered || box === null) return;
    let scale = readScale(box);
    let last: number | null = null;
    return startFrameLoop((seconds) => {
      const { look: shownLook, level: voiced, reducedMotion: still } = latest.current;
      paintBody(bodyRef.current, shownLook.bulge, voiced, seconds);
      // Silent again: the size effect has handed the size back to the state; a late frame keeps off.
      if (still || voiced === 0) return;
      const step = last === null ? 0 : seconds - last;
      last = seconds;
      scale += (voiceScale(voiced) - scale) * (1 - Math.exp(-step / VOICE_EASE_SECONDS));
      box.style.scale = scale.toFixed(4);
    });
  }, [animated, covered, latest, bodyRef, sizeRef]);

  const viewBox = `${-ORB_VIEW} ${-ORB_VIEW} ${2 * ORB_VIEW} ${2 * ORB_VIEW}`;
  const lastStop = look.stops.length - 1;
  return (
    <span
      aria-hidden
      className="relative block shrink-0"
      data-orb-paused={covered ? "" : undefined}
      style={{ width: size, height: size }}
    >
      {state === "ringing"
        ? RING_WAVE_DELAYS.map((delay) => (
            <span
              className={cn(
                "absolute inset-0 scale-125 rounded-full border-2 opacity-40",
                !covered && "motion-safe:animate-orb-wave",
              )}
              data-orb-wave
              key={delay}
              // The rim colour of the Dot's own gradient, so which Dot rings reads at a glance.
              style={{ animationDelay: `${delay}s`, borderColor: look.stops[lastStop] }}
            />
          ))
        : null}
      <span className="absolute inset-0" data-orb-size ref={sizeRef}>
        <span
          className={cn(
            "absolute inset-0",
            state === "thinking" && !covered && "motion-safe:animate-orb-spin",
          )}
          data-orb-body
        >
          <svg className="block overflow-visible" height={size} viewBox={viewBox} width={size}>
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
            <path fill={`url(#${gradientId})`} ref={bodyRef} />
          </svg>
        </span>
        <svg
          className="absolute inset-0 block overflow-visible"
          height={size}
          viewBox={viewBox}
          width={size}
        >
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
    </span>
  );
}
