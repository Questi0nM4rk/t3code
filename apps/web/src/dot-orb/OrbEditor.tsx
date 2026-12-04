import { T, useGT } from "gt-react";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { ColorHueSlider, ColorSaturationValuePlane } from "~/components/ui/color-picker";
import { hexToHsv, hsvToHex, type HsvColor } from "~/lib/color";
import { faceContrast, ORB_MIN_FACE_CONTRAST } from "@t3tools/shared/orbColor";
import { randomSeed, setBulge, setFaceParam, setStopColor } from "./orbEdit";
import {
  generateOrbLook,
  ORB_BULGE_LIMIT,
  ORB_BULGE_STEP,
  ORB_FACE_BOUNDS,
  ORB_FACE_KEYS,
  orbLookProblems,
  type OrbFaceKey,
  type OrbLook,
} from "@t3tools/shared/orbLook";
import { reconcilePickerColor, type PickerColor } from "./orbPicker";
import { OrbPreview } from "./OrbPreview";

function OrbSlider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const ratio = (value - min) / (max - min);
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)_3.25rem] items-center gap-3 text-sm">
      <label htmlFor={id}>{label}</label>
      <input
        className="settings-slider min-w-0"
        id={id}
        max={max}
        min={min}
        step={step}
        style={
          {
            "--settings-slider-progress": `${ratio * 100}%`,
            "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
          } as CSSProperties
        }
        type="range"
        value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
      <output
        className="text-end font-mono text-xs tabular-nums text-muted-foreground"
        htmlFor={id}
      >
        {value.toFixed(3)}
      </output>
    </div>
  );
}

// Keyed by the stop, so another stop starts from its own colour; a change of the same stop from
// outside (Generate, a restored draft) is picked up by `reconcilePickerColor`.
function StopColorPicker({
  look,
  index,
  onChange,
}: {
  look: OrbLook;
  index: number;
  onChange: (look: OrbLook) => void;
}) {
  const gt = useGT();
  const stop = look.stops[index] ?? "#ffffff";
  const [picker, setPicker] = useState<PickerColor>(() => ({ synced: stop, hsv: hexToHsv(stop) }));
  const reconciled = reconcilePickerColor(picker, stop);
  if (reconciled !== picker) setPicker(reconciled);
  const hsv = reconciled.hsv;
  const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
  const contrast = faceContrast(hex);
  const tooDark = contrast < ORB_MIN_FACE_CONTRAST;

  const pick = (next: HsvColor) => {
    setPicker({ synced: reconciled.synced, hsv: next });
    const edit = setStopColor(look, index, hsvToHex(next.h, next.s, next.v));
    if (edit.ok) onChange(edit.look);
  };

  return (
    <div className="grid gap-3">
      <ColorSaturationValuePlane
        label={gt("Body color")}
        value={hsv}
        variant="inset"
        onChange={pick}
      />
      <ColorHueSlider
        label={gt("Body color hue")}
        value={hsv.h}
        onChange={(h) => pick({ ...hsv, h })}
      />
      <p
        aria-live="polite"
        className={
          tooDark ? "text-sm text-destructive-foreground" : "text-sm text-muted-foreground"
        }
      >
        {tooDark
          ? gt(
              "{hex} is too dark for the face: contrast {ratio}:1, at least {min}:1 is needed. Not applied.",
              {
                hex,
                ratio: contrast.toFixed(1),
                min: ORB_MIN_FACE_CONTRAST,
              },
            )
          : gt("{hex}, contrast with the face {ratio}:1", { hex, ratio: contrast.toFixed(1) })}
      </p>
    </div>
  );
}

function BodyColorSection({
  look,
  onChange,
}: {
  look: OrbLook;
  onChange: (look: OrbLook) => void;
}) {
  const gt = useGT();
  const [picked, setPicked] = useState(0);
  const index = Math.min(picked, look.stops.length - 1);
  return (
    <section className="grid gap-3">
      <h3 className="font-medium text-sm">
        <T>Body color</T>
      </h3>
      <div className="flex gap-2">
        {look.stops.map((stop, i) => (
          <button
            aria-label={gt("Color stop {n}", { n: i + 1 })}
            aria-pressed={i === index}
            className="size-8 rounded-full border border-border outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-foreground"
            // The stops are an ordered list; position is their identity.
            // oxlint-disable-next-line react/no-array-index-key
            key={i}
            style={{ backgroundColor: stop }}
            type="button"
            onClick={() => setPicked(i)}
          />
        ))}
      </div>
      <StopColorPicker key={index} index={index} look={look} onChange={onChange} />
    </section>
  );
}

/**
 * Edits one look. `onChange` gets every candidate the person makes, except a body colour that
 * makes the face unreadable. A candidate can still leave the bounds of a blob (all points at 0 is
 * a circle): the editor says so, and a host checks `orbLookProblems` before it saves.
 */
export function OrbEditor({
  value,
  onChange,
  children,
}: {
  value: OrbLook;
  onChange: (look: OrbLook) => void;
  /** The host's own fields, below the sliders, so the preview stays in view while they scroll too. */
  children?: ReactNode;
}) {
  const gt = useGT();
  const faceLabels: Record<OrbFaceKey, string> = {
    eyeSpacing: gt("Eye spacing"),
    eyeHeight: gt("Eye height"),
    eyeSize: gt("Eye size"),
    eyeRoundness: gt("Eye roundness"),
    mouthWidth: gt("Mouth width"),
    mouthHeight: gt("Mouth height"),
  };

  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
      {/* Two columns: the preview stays in view while the column beside it scrolls. */}
      <div className="md:sticky md:top-0 md:self-start">
        <OrbPreview look={value} />
      </div>
      <div className="grid content-start gap-6">
        <Button variant="outline" onClick={() => onChange(generateOrbLook(randomSeed()))}>
          {gt("Generate")}
        </Button>
        <BodyColorSection look={value} onChange={onChange} />
        <section className="grid gap-2">
          <h3 className="font-medium text-sm">
            <T>Shape</T>
          </h3>
          {value.bulge.map((bulge, i) => (
            <OrbSlider
              label={gt("Point {n}", { n: i + 1 })}
              max={ORB_BULGE_LIMIT}
              min={-ORB_BULGE_LIMIT}
              // The points are an ordered ring; position is their identity.
              // oxlint-disable-next-line react/no-array-index-key
              key={i}
              step={ORB_BULGE_STEP}
              value={bulge}
              onChange={(next) => onChange(setBulge(value, i, next))}
            />
          ))}
          {orbLookProblems(value).length > 0 ? (
            <p aria-live="polite" className="text-sm text-destructive-foreground">
              {gt(
                "The points are too even, so the shape is a circle. Move one point out and another in to apply.",
              )}
            </p>
          ) : null}
        </section>
        <section className="grid gap-2">
          <h3 className="font-medium text-sm">
            <T>Face</T>
          </h3>
          {ORB_FACE_KEYS.map((key) => (
            <OrbSlider
              label={faceLabels[key]}
              max={ORB_FACE_BOUNDS[key].max}
              min={ORB_FACE_BOUNDS[key].min}
              key={key}
              step={ORB_FACE_BOUNDS[key].step}
              value={value.face[key]}
              onChange={(next) => onChange(setFaceParam(value, key, next))}
            />
          ))}
        </section>
        {children}
      </div>
    </div>
  );
}
