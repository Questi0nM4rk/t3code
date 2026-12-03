import { faceContrast, isHexColor, ORB_MIN_FACE_CONTRAST } from "@t3tools/shared/orbColor";
import {
  ORB_BULGE_LIMIT,
  ORB_BULGE_STEP,
  ORB_FACE_BOUNDS,
  snapToStep,
  type OrbFaceKey,
  type OrbLook,
} from "@t3tools/shared/orbLook";

export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
}

const ORB_BULGE_SLIDER = {
  min: -ORB_BULGE_LIMIT,
  max: ORB_BULGE_LIMIT,
  step: ORB_BULGE_STEP,
} as const;

export function setBulge(look: OrbLook, index: number, value: number): OrbLook {
  if (!Number.isInteger(index) || index < 0 || index >= look.bulge.length) {
    throw new RangeError(`bulge index ${index} is not one of the ${look.bulge.length} points`);
  }
  const bulge = look.bulge.map((b, i) => (i === index ? snapToStep(value, ORB_BULGE_SLIDER) : b));
  return { ...look, bulge };
}

export function setFaceParam(look: OrbLook, key: OrbFaceKey, value: number): OrbLook {
  return { ...look, face: { ...look.face, [key]: snapToStep(value, ORB_FACE_BOUNDS[key]) } };
}

export type StopEdit =
  | { readonly ok: true; readonly look: OrbLook }
  | { readonly ok: false; readonly reason: "too-dark"; readonly contrast: number }
  | { readonly ok: false; readonly reason: "not-a-color" };

/** A colour that would make the face unreadable is refused; the look stays as it was. */
export function setStopColor(look: OrbLook, index: number, hex: string): StopEdit {
  if (!Number.isInteger(index) || index < 0 || index >= look.stops.length) {
    throw new RangeError(`stop index ${index} is not one of the ${look.stops.length} stops`);
  }
  if (!isHexColor(hex)) return { ok: false, reason: "not-a-color" };
  const contrast = faceContrast(hex);
  if (contrast < ORB_MIN_FACE_CONTRAST) return { ok: false, reason: "too-dark", contrast };
  return { ok: true, look: { ...look, stops: look.stops.map((s, i) => (i === index ? hex : s)) } };
}
