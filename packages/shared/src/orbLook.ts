import {
  isHexColor,
  lightenUntilReadable,
  faceContrast,
  ORB_MIN_FACE_CONTRAST,
} from "./orbColor.ts";

/** Points around the circle that the closed curve passes through. */
const ORB_POINT_COUNT = 7;

/** A point moves out or in by at most this fraction of the radius: a blob, never a spiky star. */
export const ORB_BULGE_LIMIT = 0.09;
/** A generated shape has one point at least this far above another: never a circle. */
export const ORB_BULGE_SPREAD_MIN = 0.09;
export const ORB_BULGE_STEP = 0.005;
/** The generator pushes one point out and one in by at least this much, so the spread holds. */
const BULGE_ANCHOR_MIN = 0.05;

const ORB_STOP_COUNTS = [2, 3] as const;
/** Light body colours: the lightest stop starts in this band, the face check lifts it if needed. */
const ORB_COLOR_BOUNDS = {
  saturation: { min: 0.45, max: 0.85 },
  lightness: { min: 0.66, max: 0.86 },
  /** Each further stop is this much darker than the one before. */
  lightnessDrop: { min: 0.04, max: 0.16 },
  /** Each further stop turns the hue by this many degrees, one way for the whole gradient. */
  hueShift: { min: 12, max: 40 },
} as const;

export type OrbFaceKey =
  | "eyeSpacing"
  | "eyeHeight"
  | "eyeSize"
  | "eyeRoundness"
  | "mouthWidth"
  | "mouthHeight";

type Bound = { readonly min: number; readonly max: number; readonly step: number };

/** Fractions of the radius, except `eyeRoundness`, the ratio of eye height to eye width. */
export const ORB_FACE_BOUNDS: Readonly<Record<OrbFaceKey, Bound>> = {
  /** Distance of each eye from the middle. */
  eyeSpacing: { min: 0.22, max: 0.32, step: 0.005 },
  /** Eye centre above the middle, so a smaller (more negative) number sits higher. */
  eyeHeight: { min: -0.18, max: -0.07, step: 0.005 },
  /** Half width of an eye. */
  eyeSize: { min: 0.07, max: 0.1, step: 0.005 },
  eyeRoundness: { min: 1, max: 1.6, step: 0.05 },
  /** Half width of the mouth. */
  mouthWidth: { min: 0.09, max: 0.16, step: 0.005 },
  /** How far the smile dips and how far the speaking mouth opens. */
  mouthHeight: { min: 0.07, max: 0.17, step: 0.005 },
};

export const ORB_FACE_KEYS = Object.keys(ORB_FACE_BOUNDS) as readonly OrbFaceKey[];

export type OrbFace = Readonly<Record<OrbFaceKey, number>>;

/** Plain JSON: stored with a Dot when it is created. */
export type OrbLook = {
  /** The seed the look was generated from; later edits do not change it. */
  readonly seed: number;
  /** One entry per point, as a fraction of the radius. */
  readonly bulge: readonly number[];
  /** Gradient colours as `#rrggbb`, lightest first. */
  readonly stops: readonly string[];
  readonly face: OrbFace;
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function snapToStep(value: number, bound: Bound): number {
  const snapped = bound.min + Math.round((value - bound.min) / bound.step) * bound.step;
  return Number(Math.min(bound.max, Math.max(bound.min, snapped)).toFixed(4));
}

const BULGE_BOUND: Bound = { min: -ORB_BULGE_LIMIT, max: ORB_BULGE_LIMIT, step: ORB_BULGE_STEP };

function between(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

/** A stable 32-bit seed from a string (FNV-1a), so one text always gets one look. */
export function orbSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function generateOrbLook(seed: number): OrbLook {
  const rng = mulberry32(seed);

  const bulge = Array.from({ length: ORB_POINT_COUNT }, () =>
    snapToStep(between(rng, -ORB_BULGE_LIMIT, ORB_BULGE_LIMIT), BULGE_BOUND),
  );
  // One point out and one in, two to four places apart, so the shape is never a circle.
  const out = Math.floor(rng() * ORB_POINT_COUNT);
  const inward = (out + 2 + Math.floor(rng() * 3)) % ORB_POINT_COUNT;
  bulge[out] = snapToStep(between(rng, BULGE_ANCHOR_MIN, ORB_BULGE_LIMIT), BULGE_BOUND);
  bulge[inward] = snapToStep(-between(rng, BULGE_ANCHOR_MIN, ORB_BULGE_LIMIT), BULGE_BOUND);

  const colors = ORB_COLOR_BOUNDS;
  const stopCount = ORB_STOP_COUNTS[Math.floor(rng() * ORB_STOP_COUNTS.length)] ?? 2;
  const hue = rng() * 360;
  const saturation = between(rng, colors.saturation.min, colors.saturation.max);
  const lightness = between(rng, colors.lightness.min, colors.lightness.max);
  const drop = between(rng, colors.lightnessDrop.min, colors.lightnessDrop.max);
  const shift = between(rng, colors.hueShift.min, colors.hueShift.max) * (rng() < 0.5 ? -1 : 1);
  const stops = Array.from({ length: stopCount }, (_, i) =>
    lightenUntilReadable(hue + shift * i, saturation, lightness - drop * i),
  );

  const face = Object.fromEntries(
    ORB_FACE_KEYS.map((key) => {
      const bound = ORB_FACE_BOUNDS[key];
      return [key, snapToStep(between(rng, bound.min, bound.max), bound)];
    }),
  ) as Record<OrbFaceKey, number>;

  return { seed: seed >>> 0, bulge, stops, face };
}

/** Every way a look leaves the bounds of a blob; empty when it is valid. */
export function orbLookProblems(look: OrbLook): readonly string[] {
  const problems: string[] = [];
  if (look.bulge.length !== ORB_POINT_COUNT) {
    problems.push(`bulge has ${look.bulge.length} points, expected ${ORB_POINT_COUNT}`);
  }
  look.bulge.forEach((b, i) => {
    if (!(Math.abs(b) <= ORB_BULGE_LIMIT + 1e-9))
      problems.push(`bulge[${i}] = ${b} is out of range`);
  });
  if (Math.max(...look.bulge) - Math.min(...look.bulge) < ORB_BULGE_SPREAD_MIN - 1e-9) {
    problems.push("bulge is too even: the shape is a circle");
  }
  if (!ORB_STOP_COUNTS.some((n) => n === look.stops.length)) {
    problems.push(`${look.stops.length} gradient stops, expected 2 or 3`);
  }
  look.stops.forEach((hex, i) => {
    if (!isHexColor(hex)) problems.push(`stops[${i}] = ${hex} is not #rrggbb`);
    else if (faceContrast(hex) < ORB_MIN_FACE_CONTRAST) {
      problems.push(
        `stops[${i}] = ${hex} has contrast ${faceContrast(hex).toFixed(2)} with the face`,
      );
    }
  });
  for (const key of ORB_FACE_KEYS) {
    const { min, max } = ORB_FACE_BOUNDS[key];
    const v = look.face[key];
    if (!(v >= min - 1e-9 && v <= max + 1e-9)) problems.push(`face.${key} = ${v} is out of range`);
  }
  return problems;
}
