export const SCALES = { free: null, chrom: [0,1,2,3,4,5,6,7,8,9,10,11], major: [0,2,4,5,7,9,11], minor: [0,2,3,5,7,8,10], pent: [0,2,4,7,9] };
export const MIN_LENGTH = 60;
export const MIN_HZ = 440 * 2 ** ((38 - 69) / 12); // D2
export const MAX_HZ = 1760; // A6
const BASS_HZ = 440 * 2 ** ((40 - 69) / 12); // E2
const SHORT_HZ = 1318.5102276514797; // E6
export function clamp(n, low, high) { return Math.max(low, Math.min(high, n)); }

export function physicalLengthToHz(lengthPx, widthPx, heightPx) {
  const span = Math.max(MIN_LENGTH * 2, Math.min(widthPx * .70, heightPx * 1.25));
  const length = Number.isFinite(lengthPx) ? Math.max(lengthPx, MIN_LENGTH) : span;
  // Calibrate both endpoints so phones and desktops have the same playable register.
  const exponent = Math.log(SHORT_HZ / BASS_HZ) / Math.log(span / MIN_LENGTH);
  return clamp(BASS_HZ * (span / length) ** exponent, MIN_HZ, MAX_HZ);
}

export function quantizeHz(f, scale='free', root=0) {
  f = clamp(Number.isFinite(f) ? f : BASS_HZ, MIN_HZ, MAX_HZ);
  const midi = 69 + 12*Math.log2(f/440);
  const tones = Object.hasOwn(SCALES, scale) ? SCALES[scale] : null;
  if (!tones) return { midi, frequency:f };
  const key = Number.isInteger(root) ? root : 0;
  let nearest = Math.round(midi), smallest = Infinity;
  for (let n = Math.max(38, Math.floor(midi) - 12); n <= Math.min(93, Math.ceil(midi) + 12); n++) {
    const pc = ((n - key) % 12 + 12) % 12;
    const distance = Math.abs(n - midi);
    if (tones.includes(pc) && distance < smallest) {
      nearest = n;
      smallest = distance;
    }
  }
  return { midi: nearest, frequency: 440 * 2 ** ((nearest - 69) / 12) };
}
