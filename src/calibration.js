import { clamp } from './pitch.js';

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function calibratePinch(open, closed) {
  if (open.length < 6 || closed.length < 6) return null;
  const a = median(open), b = median(closed);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a - b < .22 || b > .34) return null;
  return clamp(Math.min(a - .17, b + (a - b) * .38), .22, .42);
}

export function frameLighting(rgba) {
  let sum = 0, dark = 0, bright = 0;
  const count = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    const level = .2126 * rgba[i] + .7152 * rgba[i + 1] + .0722 * rgba[i + 2];
    sum += level;
    if (level < 45) dark++;
    if (level > 225) bright++;
  }
  if (!count) return 'No camera sample';
  if (dark / count > .67 || sum / count < 58) return 'Dim. Light your hands from the front.';
  if (bright / count > .35) return 'Bright background. Turn toward the light.';
  return 'Light level looks usable.';
}
