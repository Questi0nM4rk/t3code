import { describe, expect, it } from "vite-plus/test";

import { hexToHsv, hsvToHex } from "~/lib/color";
import { ORB_FACE_COLOR, ORB_MIN_FACE_CONTRAST, contrastRatio } from "@t3tools/shared/orbColor";
import { setBulge, setFaceParam, setStopColor } from "./orbEdit";
import { blobPath, faceShape } from "./orbGeometry";
import { reconcilePickerColor } from "./orbPicker";
import {
  ORB_BULGE_LIMIT,
  ORB_BULGE_SPREAD_MIN,
  ORB_FACE_BOUNDS,
  ORB_FACE_KEYS,
  generateOrbLook,
  orbLookProblems,
} from "@t3tools/shared/orbLook";

const SEEDS = Array.from({ length: 1000 }, (_, i) => i * 2654435761);

describe("generateOrbLook", () => {
  it("gives the same look for the same seed and a different one for another seed", () => {
    expect(generateOrbLook(42)).toEqual(generateOrbLook(42));
    expect(generateOrbLook(42)).not.toEqual(generateOrbLook(43));
    expect(JSON.parse(JSON.stringify(generateOrbLook(42)))).toEqual(generateOrbLook(42));
  });

  it("stays inside the bounds of a blob for 1000 seeds", () => {
    for (const seed of SEEDS) {
      const look = generateOrbLook(seed);
      expect(orbLookProblems(look), `seed ${seed}`).toEqual([]);
      expect(Math.max(...look.bulge) - Math.min(...look.bulge)).toBeGreaterThanOrEqual(
        ORB_BULGE_SPREAD_MIN,
      );
      for (const b of look.bulge) expect(Math.abs(b)).toBeLessThanOrEqual(ORB_BULGE_LIMIT);
      for (const key of ORB_FACE_KEYS) {
        expect(look.face[key]).toBeGreaterThanOrEqual(ORB_FACE_BOUNDS[key].min);
        expect(look.face[key]).toBeLessThanOrEqual(ORB_FACE_BOUNDS[key].max);
      }
    }
  });

  it("keeps the face readable on every stop of 1000 seeds, and uses both 2 and 3 stops", () => {
    const counts = new Set<number>();
    for (const seed of SEEDS) {
      const { stops } = generateOrbLook(seed);
      counts.add(stops.length);
      for (const stop of stops) {
        expect(contrastRatio(stop, ORB_FACE_COLOR), `seed ${seed} ${stop}`).toBeGreaterThanOrEqual(
          ORB_MIN_FACE_CONTRAST,
        );
      }
    }
    expect([...counts].toSorted()).toEqual([2, 3]);
  });
});

describe("editing", () => {
  const look = generateOrbLook(7);

  it("refuses a body colour too dark for the face and says how dark", () => {
    const refused = setStopColor(look, 0, "#4f46e5");
    expect(refused.ok).toBe(false);
    if (!refused.ok && refused.reason === "too-dark") {
      expect(refused.contrast).toBeLessThan(ORB_MIN_FACE_CONTRAST);
    } else {
      expect.unreachable("expected a too-dark refusal");
    }
    expect(setStopColor(look, 0, "purple")).toEqual({ ok: false, reason: "not-a-color" });
  });

  it("applies a light colour to one stop only", () => {
    const applied = setStopColor(look, 0, "#ffffff");
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.look.stops[0]).toBe("#ffffff");
      expect(applied.look.stops.slice(1)).toEqual(look.stops.slice(1));
    }
  });

  it("keeps slider values inside the bounds", () => {
    expect(setBulge(look, 2, 5).bulge[2]).toBe(ORB_BULGE_LIMIT);
    expect(setFaceParam(look, "eyeSize", -1).face.eyeSize).toBe(ORB_FACE_BOUNDS.eyeSize.min);
  });

  it("reports a look with every point at 0 as invalid, so Apply can be refused", () => {
    const flat = look.bulge.reduce((edited, _, i) => setBulge(edited, i, 0), look);
    expect(orbLookProblems(flat)).toEqual(["bulge is too even: the shape is a circle"]);
  });
});

describe("a voice level that is not a number", () => {
  const { bulge, face } = generateOrbLook(7);

  it("draws the resting shape and a finite face", () => {
    for (const bad of [Number.NaN, -Infinity]) {
      expect(blobPath(bulge, bad, 3)).toBe(blobPath(bulge, 0, 3));
      expect(faceShape(face, "speaking", bad, 3)).toEqual(faceShape(face, "speaking", 0, 3));
    }
    expect(blobPath(bulge, Infinity, 3)).toBe(blobPath(bulge, 1, 3));
    expect(blobPath(bulge, Number.NaN, 3)).not.toContain("NaN");
  });
});

describe("reconcilePickerColor", () => {
  const dark = hexToHsv("#202040");
  const picker = { synced: "#d79fff", hsv: dark };

  it("keeps a refused candidate while the stop has not changed", () => {
    expect(reconcilePickerColor(picker, "#d79fff")).toBe(picker);
  });

  it("keeps the hue of its own accepted pick when the stop echoes it", () => {
    const grey = { h: 200, s: 0, v: 0.9 };
    const own = hsvToHex(grey.h, grey.s, grey.v);
    expect(reconcilePickerColor({ synced: "#d79fff", hsv: grey }, own).hsv).toBe(grey);
  });

  it("takes a stop restored from outside under the same seed", () => {
    const restored = reconcilePickerColor(picker, "#ffe0a0");
    expect(restored.synced).toBe("#ffe0a0");
    expect(hsvToHex(restored.hsv.h, restored.hsv.s, restored.hsv.v)).toBe("#ffe0a0");
  });
});
