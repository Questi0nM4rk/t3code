import { hexToHsv, hsvToHex, type HsvColor } from "~/lib/color";

export type PickerColor = { readonly synced: string; readonly hsv: HsvColor };

/**
 * The picker's working colour after the stop it edits may have changed. A refused candidate stays
 * while the stop does not move; the picker's own accepted pick keeps its hue (hex loses it for
 * greys); any other change is a restore from outside and replaces it.
 */
export function reconcilePickerColor(current: PickerColor, stop: string): PickerColor {
  if (stop === current.synced) return current;
  const { h, s, v } = current.hsv;
  return { synced: stop, hsv: hsvToHex(h, s, v) === stop ? current.hsv : hexToHsv(stop) };
}
