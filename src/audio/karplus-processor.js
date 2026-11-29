import { clamp, MIN_HZ, MAX_HZ } from '../pitch.js';
import { seededNoise, timbre } from './timbre.js';

const VOICES = 24;
const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;

// Each voice is an integer delay, a loss filter, and a unity-gain fractional
// all-pass. Both filters' phase are included when tuning the round trip.
function step(voice) {
  const sample = voice.line[voice.index];
  const loss = sample + voice.damping * (voice.previous - sample);
  const output = sample + voice.pickup * (sample - voice.previous);
  const delayed = voice.fraction * loss + voice.allpassInput - voice.fraction * voice.allpassOutput;
  voice.previous = sample;
  voice.allpassInput = loss;
  voice.allpassOutput = delayed;
  voice.line[voice.index] = voice.feedback * delayed;
  if (++voice.index === voice.period) voice.index = 0;
  const age = voice.age++;
  const attack = Math.min(1, age / voice.attack);
  const release = Math.min(1, (voice.duration - age) / voice.release);
  return output * voice.amplitude * attack * release;
}

// Preserve linear dynamics for ordinary notes and leave headroom for the mix.
function peakLimit(sample) {
  const magnitude = Math.abs(sample);
  if (magnitude <= .42) return sample;
  const excess = magnitude - .42;
  return Math.sign(sample) * (.42 + .31 * excess / (.31 + excess));
}

function excite(voice, period, position, velocity, color, reference, random) {
  const { line, noise } = voice;
  const end = Math.min(position, 1 - position);
  const lag = Math.max(1, Math.round(end * period));
  const brightness = clamp(.95 - 1.4 * end + .25 * velocity, .12, 1);
  const blend = reference ? 1 : color.edge * (.6 + brightness * .4);
  let filtered = 0;
  const cutoff = .12 + .86 * brightness;
  for (let i = 0; i < period; i++) {
    filtered += cutoff * (random() * 2 - 1 - filtered);
    noise[i] = filtered;
  }

  let mean = 0, peak = 0, energy = 0;
  for (let i = 0; i < period; i++) {
    const at = i / period;
    const displacement = at < position ? at / position : (1 - at) / (1 - position);
    const edge = noise[i] - noise[(i + period - lag) % period];
    const value = (1 - blend) * displacement + blend * edge;
    line[i] = value;
    mean += value;
    peak = Math.max(peak, Math.abs(value));
  }
  mean /= period;
  for (let i = 0; i < period; i++) energy += (line[i] - mean) ** 2;
  const norm = reference ? .9 / Math.max(.25, peak) : .235 / Math.max(.15, Math.sqrt(energy / period));
  for (let i = 0; i < period; i++) line[i] = (line[i] - mean) * norm;
}

class PluckedStringProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = Array.from({ length: VOICES }, () => ({
      line: new Float32Array(Math.ceil(sampleRate / MIN_HZ)),
      noise: new Float32Array(Math.ceil(sampleRate / MIN_HZ)), active: false
    }));
    this.tailFrames = Math.ceil(.008 * sampleRate);
    this.tailLeft = new Float32Array(this.tailFrames);
    this.tailRight = new Float32Array(this.tailFrames);
    this.counter = 0;
    this.noteOrder = 0;
    this.mixGain = 1;
    this.mixAttack = 1 - Math.exp(-1 / (.0018 * sampleRate));
    this.mixRelease = 1 - Math.exp(-1 / (.048 * sampleRate));
    this.port.onmessage = event => this.pluck(event.data);
  }

  pluck(data) {
    if (data?.type !== 'pluck') return;
    const frequency = clamp(finite(data.frequency, 220), MIN_HZ, MAX_HZ);
    const velocity = clamp(finite(data.velocity, .4), 0, 1);
    const position = clamp(finite(data.position, .5), .06, .94);
    const reference = data.engine === 'reference';
    const color = timbre(data.timbre);
    const decay = clamp(finite(data.decay, 2.2), .6, 4.5) *
      (reference ? (frequency < 180 ? 1.3 : frequency > 900 ? .55 : 1) : color.decay);
    const pan = clamp(finite(data.pan, 0), -.9, .9);
    let voice = this.voices.find(candidate => !candidate.active);
    if (!voice) {
      voice = this.voices.reduce((oldest, candidate) => candidate.order < oldest.order ? candidate : oldest);
      this.fadeStolenVoice(voice);
    }

    const omega = 2 * Math.PI * frequency / sampleRate;
    const desiredGain = .001 ** (1 / (decay * frequency));
    const cosine = Math.cos(omega), sine = Math.sin(omega);
    // Keep feedback below unity, with more upper harmonic loss near the center.
    const damping = reference ? .5 : Math.min(color.loss + .08 * Math.sin(Math.PI * position),
      (1 - desiredGain) / (2 * (1 - cosine)));
    const real = 1 - damping + damping * cosine, imaginary = damping * sine;
    const remainingDelay = sampleRate / frequency - Math.atan2(imaginary, real) / omega;
    const period = Math.floor(remainingDelay - .05);
    const ratio = Math.tan(omega * (remainingDelay - period) / 2) / Math.tan(omega / 2);
    const fraction = (1 - ratio) / (1 + ratio);
    const feedback = reference ? desiredGain : Math.min(.99999, desiredGain / Math.hypot(real, imaginary));
    excite(voice, period, position, velocity, color, reference,
      Number.isInteger(data.seed) ? seededNoise(data.seed) : Math.random);

    const angle = (pan + 1) * Math.PI / 4;
    const bass = color.bass ?? .51;
    const lowTrim = bass + (1 - bass) * clamp(Math.log2(frequency / MIN_HZ) / 2, 0, 1);
    const amplitude = (reference ? .51 : .48 * lowTrim) * velocity ** 1.15;
    Object.assign(voice, {
      active: true, index: 0, period, damping, fraction, feedback, order: ++this.noteOrder,
      previous: voice.line[period - 1], allpassInput: voice.line[period - 1],
      allpassOutput: voice.line[period - 1], age: 0,
      start: clamp(Math.round(finite(data.frame, currentFrame)), currentFrame, currentFrame + sampleRate * .1),
      attack: Math.max(1, Math.round(sampleRate * (reference ? .0025 : color.attack))),
      release: Math.max(1, Math.round(sampleRate * .015)),
      duration: Math.round(sampleRate * (decay + .12)),
      amplitude: amplitude * clamp(finite(data.gain, 1), 0, 2), load: amplitude * (reference ? 1.25 : 1),
      pickup: reference ? 0 : color.pickup ?? 0,
      left: Math.cos(angle), right: Math.sin(angle)
    });
  }

  fadeStolenVoice(voice) {
    if (!voice.age) return;
    const length = Math.min(this.tailFrames, voice.duration - voice.age);
    for (let i = 0; i < length; i++) {
      const sample = step(voice) * (1 - i / length);
      const slot = (currentFrame + i) % this.tailFrames;
      this.tailLeft[slot] += sample * voice.left;
      this.tailRight[slot] += sample * voice.right;
    }
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (!left) return true;
    for (let i = 0; i < left.length; i++) {
      const frame = currentFrame + i, slot = frame % this.tailFrames;
      let l = this.tailLeft[slot], r = this.tailRight[slot];
      let pressure = Math.abs(l) + Math.abs(r);
      this.tailLeft[slot] = this.tailRight[slot] = 0;
      for (const voice of this.voices) {
        if (!voice.active || frame < voice.start) continue;
        const sample = step(voice);
        l += sample * voice.left;
        r += sample * voice.right;
        pressure += voice.load * (1 - voice.age / voice.duration) ** 2;
        if (voice.age >= voice.duration) voice.active = false;
      }
      const gain = Math.min(1, 1.05 / Math.max(1.05, pressure));
      this.mixGain += (gain - this.mixGain) * (gain < this.mixGain ? this.mixAttack : this.mixRelease);
      left[i] = peakLimit((right ? l : (l + r) * .5) * this.mixGain);
      if (right) right[i] = peakLimit(r * this.mixGain);
    }
    if (++this.counter % 24 === 0) {
      this.port.postMessage({ type: 'voices', count: this.voices.filter(voice => voice.active).length });
    }
    return true;
  }
}

registerProcessor('airstrings-plucked-string', PluckedStringProcessor);
