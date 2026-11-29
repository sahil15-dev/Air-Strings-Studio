import { clamp } from './pitch.js';

export const QUALITY = Object.freeze([
  { name: 'Low', dpr: 1, segments: 48, trails: 1, particles: 60, dust: 0, scattering: false },
  { name: 'Balanced', dpr: 1.5, segments: 84, trails: 3, particles: 160, dust: 3, scattering: false },
  { name: 'High', dpr: 2, segments: 120, trails: 4, particles: 280, dust: 7, scattering: true },
  { name: 'Ultra', dpr: 2.5, segments: 160, trails: 4, particles: 400, dust: 12, scattering: true }
]);

const MODE_COUNT = 4;
const damping = [0, 1, 2 ** .7, 3 ** .7, 4 ** .7];
const tau = 2 * Math.PI;

export function strike(time, length, frequency, position, velocity, decay) {
  const u = clamp(position, .06, .94);
  const amplitude = Math.min(.105 * length, 4 + 40 * velocity ** .82);
  const mode = new Float64Array(MODE_COUNT + 1);
  let sum = 0;
  for (let n = 1; n <= MODE_COUNT; n++) {
    const location = Math.sin(n * Math.PI * u);
    mode[n] = location / (n * n);
    sum += mode[n] * location;
  }
  for (let n = 1; n <= MODE_COUNT; n++) mode[n] *= amplitude / sum;
  return { t0: time, u, amp: amplitude, mode, tau: decay / 3.9,
    fv: 3.25 + 3.7 * clamp(Math.log2(frequency / 82.41) / 4.4, 0, 1) };
}

export function strikeEnergy(pluck, time) {
  return pluck.amp * Math.exp(-Math.max(0, time - pluck.t0) / pluck.tau);
}

export function waveCoefficients(plucks, time, output) {
  output.fill(0);
  for (const pluck of plucks) {
    const elapsed = time - pluck.t0;
    if (elapsed < 0) continue;
    const angle = tau * pluck.fv * elapsed, decay = -elapsed / pluck.tau;
    for (let n = 1; n <= MODE_COUNT; n++) output[n] += pluck.mode[n] * Math.cos(n * angle) * Math.exp(decay * damping[n]);
  }
  return output;
}

export function waveOffset(coefficient, position) {
  if (position <= 0 || position >= 1) return 0;
  let displacement = 0;
  for (let n = 1; n <= MODE_COUNT; n++) displacement += coefficient[n] * Math.sin(n * Math.PI * position);
  return displacement;
}

export function energyFronts(position, age) {
  const travel = age * 2.8;
  const left = position - travel, right = position + travel;
  return { left: Math.max(0, left), right: Math.min(1, right),
    leftEnd: Math.exp(-Math.max(0, travel - position) * 7) * (left <= 0 ? 1 : 0),
    rightEnd: Math.exp(-Math.max(0, travel - (1 - position)) * 7) * (right >= 1 ? 1 : 0) };
}

// Decide over a multi-frame window so single stalls cannot flicker the quality.
export function autoQuality(current, averageMs, slowRatio, camera, active) {
  const ceiling = camera ? 1 : 2;
  if (current > ceiling) return ceiling;
  if (averageMs > 21 || slowRatio > .10) return Math.max(0, current - 1);
  if (!active && averageMs < 17.8 && slowRatio < .045) return Math.min(ceiling, current + 1);
  return current;
}
