export const TIMBRES = Object.freeze({
  natural: { edge: .62, loss: .36, attack: .003, decay: .88 },
  deep: { edge: .46, loss: .33, attack: .004, decay: 1.04, bass: .63 },
  ambient: { edge: .37, loss: .46, attack: .007, decay: 1.1 },
  bright: { edge: .83, loss: .22, attack: .002, decay: .72 },
  electric: { edge: .72, loss: .16, attack: .0022, decay: .97, pickup: .30 }
});

export function timbre(name) {
  return Object.hasOwn(TIMBRES, name) ? TIMBRES[name] : TIMBRES.natural;
}

// One pitch/gesture sequence for the live A/B controls and the offline WAVs.
export const AUDITION = [
  [.12, 82.4069, .55, .38], [.72, 110, .7, .29], [1.26, 220, .52, .56],
  [1.77, 440, .67, .32], [2.24, 880, .61, .24],
  [2.8, 110, .68, .42], [2.8, 220, .57, .34], [2.8, 329.63, .62, .38],
  [3.44, 220, .5, .42], [3.56, 220, .65, .39], [3.68, 220, .78, .36]
];

// Dry phrase RMS relative to the reference mode, calibrated with npm run test:audio.
export function auditionGain(engine, color) {
  if (engine === 'reference') return 1;
  return { natural: 1.64, deep: 1.278, ambient: 1.20, bright: 1.84, electric: 1.503 }[color] ?? 1.64;
}

export function seededNoise(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
