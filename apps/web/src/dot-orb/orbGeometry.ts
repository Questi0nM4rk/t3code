import type { OrbFace } from "@t3tools/shared/orbLook";

export type OrbState = "idle" | "ringing" | "listening" | "thinking" | "speaking" | "muted";

/** Radius of the resting body in the drawing's own units. */
export const ORB_RADIUS = 40;
/** The drawing spans -ORB_VIEW to ORB_VIEW: a full wobble of the largest bulge still fits. */
export const ORB_VIEW = 50;
/** The ends of the resting smile sit this far below the middle, as a fraction of the radius. */
export const MOUTH_Y = 0.17;

/** How far the voice level pushes a point out or in, as a fraction of the radius. */
const WOBBLE = 0.14;
/** How much the whole orb grows at full voice level: 1.3 times its size. */
const VOICE_SWELL = 0.3;
const POINT_SPEED = [1.7, 2.3, 1.9, 2.9, 2.1, 2.6, 1.5];
const POINT_PHASE = [0, 1.3, 2.1, 3.7, 4.4, 5.2, 0.7];

/** Smallest parts of the face in screen pixels, so it still reads at 32 px. */
const MIN_EYE_HALF_WIDTH_PX = 1.3;
const MIN_EYE_HALF_HEIGHT_PX = 0.8;
const MIN_STROKE_PX = 1.3;

const fixed = (n: number) => n.toFixed(2);

/** A voice level from outside, as 0 to 1. Anything that is not a number counts as silence. */
export function normalizeLevel(level: number): number {
  return Number.isNaN(level) ? 0 : Math.min(1, Math.max(0, level));
}

/** Only these two states show the voice; in the others the level is ignored. */
export function isVoicedState(state: OrbState): boolean {
  return state === "listening" || state === "speaking";
}

/** The orb's scale for a voice level: its size follows the volume. */
export function voiceScale(level: number): number {
  return 1 + normalizeLevel(level) * VOICE_SWELL;
}

/** The direction of point `i` of `n`, in radians: point 0 is at the top, the rest go clockwise. */
export function pointAngle(i: number, n: number): number {
  return (i / n) * Math.PI * 2 - Math.PI / 2;
}

/** Closed Catmull-Rom curve through the points, as cubic Béziers: smooth, no corners. */
export function blobPath(bulge: readonly number[], rawLevel: number, seconds: number): string {
  const level = normalizeLevel(rawLevel);
  const n = bulge.length;
  const points = bulge.map((b, i) => {
    const angle = pointAngle(i, n);
    const wobble =
      level * WOBBLE * Math.sin(seconds * (POINT_SPEED[i] ?? 2) + (POINT_PHASE[i] ?? 0));
    const r = ORB_RADIUS * (1 + b + wobble);
    return [Math.cos(angle) * r, Math.sin(angle) * r] as const;
  });
  const at = (i: number) => points[(i + n) % n] ?? [0, 0];
  let d = `M${fixed(at(0)[0])},${fixed(at(0)[1])}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d +=
      `C${fixed(p1[0] + (p2[0] - p0[0]) / 6)},${fixed(p1[1] + (p2[1] - p0[1]) / 6)}` +
      ` ${fixed(p2[0] - (p3[0] - p1[0]) / 6)},${fixed(p2[1] - (p3[1] - p1[1]) / 6)}` +
      ` ${fixed(p2[0])},${fixed(p2[1])}`;
  }
  return `${d}Z`;
}

export type OrbMouth =
  | { readonly kind: "open"; readonly cy: number; readonly rx: number; readonly ry: number }
  | { readonly kind: "flat"; readonly d: string; readonly strokeWidth: number }
  | { readonly kind: "smile"; readonly d: string; readonly strokeWidth: number };

export type OrbFaceShape = {
  readonly eyes: readonly { readonly cx: number; readonly cy: number }[];
  readonly eyeRx: number;
  readonly eyeRy: number;
  readonly mouth: OrbMouth;
};

/** `unitsPerPixel` is drawing units per screen pixel, to keep the smallest parts readable. */
export function faceShape(
  face: OrbFace,
  state: OrbState,
  rawLevel: number,
  unitsPerPixel: number,
): OrbFaceShape {
  const level = normalizeLevel(rawLevel);
  const R = ORB_RADIUS;
  let rx = face.eyeSize * R;
  let ry = rx * face.eyeRoundness;
  let dx = 0;
  let dy = 0;
  if (state === "listening") ry *= 1.18 + level * 0.25;
  if (state === "thinking") {
    dx = 0.06 * R;
    dy = -0.07 * R;
  }
  if (state === "muted") ry *= 0.25;
  rx = Math.max(rx, MIN_EYE_HALF_WIDTH_PX * unitsPerPixel);
  ry = Math.max(ry, MIN_EYE_HALF_HEIGHT_PX * unitsPerPixel);

  const eyeX = face.eyeSpacing * R;
  const eyeY = face.eyeHeight * R;
  const stroke = Math.max(0.045 * R, MIN_STROKE_PX * unitsPerPixel);
  const w = face.mouthWidth * R;

  let mouth: OrbMouth;
  if (state === "speaking") {
    mouth = {
      kind: "open",
      cy: 0.2 * R,
      rx: w,
      ry: Math.max(
        0.025 * R + level * 0.9 * face.mouthHeight * R,
        MIN_EYE_HALF_HEIGHT_PX * unitsPerPixel,
      ),
    };
  } else if (state === "thinking") {
    mouth = {
      kind: "flat",
      d: `M${fixed(-w * 0.67)},${fixed(0.21 * R)} L${fixed(w * 0.67)},${fixed(0.19 * R)}`,
      strokeWidth: stroke,
    };
  } else {
    mouth = {
      kind: "smile",
      d: `M${fixed(-w)},${fixed(MOUTH_Y * R)} Q0,${fixed(MOUTH_Y * R + face.mouthHeight * R)} ${fixed(w)},${fixed(MOUTH_Y * R)}`,
      strokeWidth: stroke,
    };
  }
  return {
    eyes: [-eyeX, eyeX].map((x) => ({ cx: x + dx, cy: eyeY + dy })),
    eyeRx: rx,
    eyeRy: ry,
    mouth,
  };
}

/**
 * A made-up voice: bursts of syllables, 0 to 1, for the editor's preview. In tenths, as the call's
 * level meter gives them, so the preview moves as a call does.
 */
export function simulatedVoiceLevel(seconds: number): number {
  const level = Math.max(0, Math.sin(seconds * 7) * 0.5 + Math.sin(seconds * 2.3) * 0.5) ** 1.5;
  return Math.round(level * 10) / 10;
}
