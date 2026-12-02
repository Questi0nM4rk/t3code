/** The face is always this colour; every body colour has to keep it readable. */
export const ORB_FACE_COLOR = "#1b1530";

/** WCAG 2.x AAA for normal text: the face must read clearly on every body stop. */
export const ORB_MIN_FACE_CONTRAST = 7;

const HEX_COLOR = /^#[0-9a-f]{6}$/;

export function isHexColor(value: string): boolean {
  return HEX_COLOR.test(value);
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return (
    0.2126 * channelToLinear((n >> 16) & 255) +
    0.7152 * channelToLinear((n >> 8) & 255) +
    0.0722 * channelToLinear(n & 255)
  );
}

/** WCAG contrast ratio of two `#rrggbb` colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function faceContrast(hex: string): number {
  return contrastRatio(hex, ORB_FACE_COLOR);
}

/** `hue` in degrees, `saturation` and `lightness` 0 to 1. */
function hslToHex(hue: number, saturation: number, lightness: number): string {
  const h = (((hue % 360) + 360) % 360) / 360;
  const q =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (t: number) => {
    const x = (t + 1) % 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return `#${[channel(h + 1 / 3), channel(h), channel(h - 1 / 3)]
    .map((c) =>
      Math.round(c * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * The colour with the given hue and saturation whose lightness is the first one at or above
 * `lightness` that keeps the face readable. Pure white always does, so the walk ends.
 */
export function lightenUntilReadable(hue: number, saturation: number, lightness: number): string {
  for (let l = lightness; l < 1; l += 0.01) {
    const hex = hslToHex(hue, saturation, l);
    if (faceContrast(hex) >= ORB_MIN_FACE_CONTRAST) return hex;
  }
  return "#ffffff";
}
