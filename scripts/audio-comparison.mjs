import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AUDITION, auditionGain } from '../src/audio/timbre.js';

const rate = 48000;
let Processor;
Object.assign(globalThis, {
  sampleRate: rate, currentFrame: 0,
  AudioWorkletProcessor: class { port = { postMessage() {} }; },
  registerProcessor(_name, type) { Processor = type; }
});
await import('../src/audio/karplus-processor.js');

function render(events, seconds, engine, timbre, gain = 1) {
  globalThis.currentFrame = 0;
  const synth = new Processor();
  const frames = Math.ceil(seconds * rate / 128) * 128;
  const left = new Float32Array(frames), right = new Float32Array(frames);
  let next = 0;
  for (let offset = 0; offset < frames; offset += 128) {
    globalThis.currentFrame = offset;
    while (next < events.length && events[next][0] * rate < offset + 128) {
      const [time, frequency, velocity, position] = events[next];
      synth.pluck({ type: 'pluck', frame: time * rate, frequency, velocity, position, decay: 2.2,
        pan: 0, engine, timbre, gain, seed: 17041 + next++ * 113 });
    }
    synth.process([], [[left.subarray(offset, offset + 128), right.subarray(offset, offset + 128)]]);
  }
  return left;
}

function fftBands(samples) {
  const n = 4096, real = new Float64Array(n), imaginary = new Float64Array(n);
  const totals = [0, 0, 0, 0];
  const window = real.map((_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (n - 1)));
  const reverse = Uint16Array.from(real, (_, index) => {
    let bits = 0;
    for (let i = 0; i < 12; i++) bits = (bits << 1) | ((index >> i) & 1);
    return bits;
  });
  for (let start = 0; start + n <= samples.length; start += n / 2) {
    imaginary.fill(0);
    for (let i = 0; i < n; i++) real[reverse[i]] = samples[start + i] * window[i];
    for (let size = 2; size <= n; size *= 2) {
      for (let j = 0; j < size / 2; j++) {
        const theta = -2 * Math.PI * j / size;
        const cos = Math.cos(theta), sin = Math.sin(theta);
        for (let i = j; i < n; i += size) {
          const k = i + size / 2;
          const r = real[k] * cos - imaginary[k] * sin;
          const q = real[k] * sin + imaginary[k] * cos;
          real[k] = real[i] - r;
          imaginary[k] = imaginary[i] - q;
          real[i] += r;
          imaginary[i] += q;
        }
      }
    }
    for (let k = 1; k < n / 2; k++) {
      const hz = k * rate / n;
      if (hz >= 40) totals[hz < 120 ? 0 : hz < 250 ? 1 : hz < 1000 ? 2 : 3] += real[k] ** 2 + imaginary[k] ** 2;
    }
  }
  const total = totals.reduce((sum, x) => sum + x, 0);
  return totals.map(value => 100 * value / total);
}

function level(samples) {
  let sum = 0, peak = 0, difference = 0, hot = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    sum += value * value;
    peak = Math.max(peak, Math.abs(value));
    hot += Math.abs(value) > .8;
    if (i) difference = Math.max(difference, Math.abs(value - samples[i - 1]));
  }
  return { rms: Math.sqrt(sum / samples.length), peak, difference, hotPct: 100 * hot / samples.length };
}

function wav(samples, gain) {
  const pcm = Buffer.alloc(44 + samples.length * 2);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(rate, 24); pcm.writeUInt32LE(rate * 2, 28);
  pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36);
  pcm.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, i) => pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value * gain)) * 32767), 44 + i * 2));
  return pcm;
}

const output = resolve('.phase-qa', 'sound-comparison');
await mkdir(output, { recursive: true });
const burst = [
  ...Array.from({ length: 24 }, () => [0, 82.4069, 1, .44]),
  ...Array.from({ length: 45 }, (_, i) => [.24 + .018 * i, i % 2 ? 82.4069 : 220, .95, .33])
];
let referenceRms;
for (const [name, engine, color] of [
  ['reference', 'reference', 'natural'], ['warm-natural', 'studio', 'natural'],
  ['deep-resonance', 'studio', 'deep'], ['soft-ambient', 'studio', 'ambient'],
  ['bright-pluck', 'studio', 'bright'], ['electric-strings', 'studio', 'electric']
]) {
  const samples = render(AUDITION, 5.75, engine, color);
  const meters = level(samples);
  const gain = Math.min(.7 / meters.peak, .027 / meters.rms);
  const liveRms = level(render(AUDITION, 5.75, engine, color, auditionGain(engine, color))).rms;
  referenceRms ??= liveRms;
  const liveComparisonDb = 20 * Math.log10(liveRms / referenceRms);
  assert.ok(Math.abs(liveComparisonDb) < .75, `${name} live A/B level mismatch: ${liveComparisonDb.toFixed(2)} dB`);
  const aligned = level(render(burst.slice(0, 24), .2, engine, color));
  const stress = level(render(burst, 2.5, engine, color));
  assert.ok(aligned.peak < .65 && stress.peak < .65, name + ' exceeded dry mix headroom');
  await writeFile(resolve(output, name + '.wav'), wav(samples, gain));
  console.log(JSON.stringify({ name, dry: meters, auditionGain: gain,
    wavRms: meters.rms * gain, wavPeak: meters.peak * gain, liveComparisonDb, bandPercent: fftBands(samples),
    alignedBassBurst: aligned, repeatedStress: stress }));
}
