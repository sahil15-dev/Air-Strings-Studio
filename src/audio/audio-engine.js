import { clamp, MIN_HZ, MAX_HZ } from '../pitch.js';
import { AUDITION, auditionGain, seededNoise, timbre } from './timbre.js';

const COMPRESSOR_LOOKAHEAD = .006;
const MAX_VOICES = 24;
const STARTUP_NOTE_MS = 120;
const RESUME_KEY_MS = 750;

function roomImpulse(context) {
  const frames = Math.round(context.sampleRate * .7);
  const buffer = context.createBuffer(2, frames, context.sampleRate);
  const random = seededNoise(57032);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let filtered = 0;
    for (let i = 0; i < frames; i++) {
      filtered += .3 * (random() * 2 - 1 - filtered);
      data[i] = filtered * (1 - i / frames) ** 3.6 * Math.min(1, i / 160);
    }
  }
  return buffer;
}

export const Audio = {
  context: null, ready: null, node: null, dest: null, meter: null, resuming: null, fallback: false,
  volume: .67, reverb: .25, voiceCount: 0, pending: [], fallbackVoices: [],
  engine: 'studio', timbre: 'natural', auditionTimers: [],

  async init() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return false;
    try {
      if (!this.context) {
        this.context = new AudioContext({ latencyHint: 'interactive' });
        this.connectGraph(this.context);
        this.ready = this.loadWorklet(this.context);
      }
      const context = this.context;
      if (context.state !== 'running') {
        this.resuming ??= context.resume().finally(() => {
          if (this.context === context) this.resuming = null;
        });
        await this.resuming;
      }
      await this.ready;
      this.flushPending();
      return context === this.context && context.state === 'running';
    } catch (error) {
      console.warn('AirStrings could not start audio:', error);
      if (!this.ready) this.close();
      return false;
    }
  },

  connectGraph(context) {
    this.bus = context.createGain();
    this.master = context.createGain();
    this.master.gain.value = this.volume * .72;
    this.wet = context.createGain();
    this.wet.gain.value = this.reverb * .27;
    const dc = context.createBiquadFilter();
    dc.type = 'highpass';
    dc.frequency.value = 28;
    dc.Q.value = .65;
    const roomCut = context.createBiquadFilter();
    roomCut.type = 'highpass';
    roomCut.frequency.value = 170;
    roomCut.Q.value = .6;
    const room = context.createConvolver();
    room.buffer = roomImpulse(context);
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -13;
    limiter.knee.value = 7;
    limiter.ratio.value = 5;
    limiter.attack.value = .003;
    limiter.release.value = .14;
    const ceiling = context.createWaveShaper();
    ceiling.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const value = i / 512 - 1;
      const excess = Math.max(0, Math.abs(value) - .7);
      return value - Math.sign(value) * excess ** 2 / (.15 + excess);
    });
    this.bus.connect(dc);
    dc.connect(limiter);
    dc.connect(roomCut).connect(room).connect(this.wet).connect(limiter);
    limiter.connect(this.master).connect(ceiling).connect(context.destination);
    if (context.createMediaStreamDestination) {
      this.dest = context.createMediaStreamDestination();
      ceiling.connect(this.dest);
      this.meter = context.createAnalyser();
      ceiling.connect(this.meter);
    }
  },

  async loadWorklet(context) {
    try {
      if (!context.audioWorklet) throw new Error('AudioWorklet unavailable');
      await context.audioWorklet.addModule(new URL('./karplus-processor.js', import.meta.url));
      if (context !== this.context) return;
      const node = new AudioWorkletNode(context, 'airstrings-plucked-string', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2]
      });
      node.port.onmessage = event => { if (event.data?.type === 'voices') this.voiceCount = event.data.count; };
      node.onprocessorerror = () => {
        if (this.node !== node) return;
        node.disconnect();
        node.port.close();
        this.node = null;
        this.fallback = true;
        this.voiceCount = 0;
      };
      node.connect(this.bus);
      this.node = node;
    } catch (error) {
      if (context !== this.context) return;
      console.warn('AirStrings is using fallback audio:', error);
      this.fallback = true;
    }
    this.flushPending();
  },

  pluck(frequency, velocity, position, pan, decay, scheduled, resumeKey = false) {
    const event = { type: 'pluck', frequency, velocity, position, pan, decay, engine: this.engine, timbre: this.timbre };
    const context = this.context;
    const ready = this.node || this.fallback;
    if (context?.state === 'running' && ready) {
      scheduled(this.sendPluck(event));
    } else if (context && (this.resuming || !ready) && this.pending.length < MAX_VOICES) {
      const priority = resumeKey && Boolean(this.resuming) && !this.pending.some(note => note.priority);
      const pending = { event, scheduled, priority, timer: setTimeout(() => {
        const index = this.pending.indexOf(pending);
        if (index < 0) return;
        this.pending.splice(index, 1);
        scheduled(null);
      }, priority ? RESUME_KEY_MS : STARTUP_NOTE_MS) };
      this.pending.push(pending);
    } else scheduled(null);
  },

  flushPending() {
    if (this.context?.state !== 'running' || (!this.node && !this.fallback)) return;
    for (const { event, scheduled, timer } of this.pending.splice(0)) {
      clearTimeout(timer);
      scheduled(this.sendPluck(event));
    }
  },

  sendPluck(event) {
    const context = this.context;
    const now = performance.now(), audioTime = context.currentTime;
    const frame = Math.round(audioTime * context.sampleRate) + 256;
    const when = frame / context.sampleRate;
    if (this.node) {
      this.node.port.postMessage({ ...event, frame });
    } else {
      this.playFallback(event, when);
    }
    // Estimate when the signal reaches the shared speaker/recording tap.
    // Device buffering is intentionally excluded.
    return now + (when - audioTime + COMPRESSOR_LOOKAHEAD) * 1000;
  },

  async audition(engine) {
    if (!await this.init() || !this.node) return false;
    this.cancelAudition();
    const color = this.timbre;
    const gain = auditionGain(engine, color);
    this.auditionTimers = AUDITION.map(([time, frequency, velocity, position], i) =>
      setTimeout(() => {
        if (!this.node || this.context?.state !== 'running') return;
        this.sendPluck({
          type: 'pluck', frequency, velocity, position, pan: 0, decay: 2.2,
          engine, timbre: color, gain, seed: 17041 + i * 113
        });
      }, time * 1000));
    return true;
  },

  cancelAudition() {
    for (const timer of this.auditionTimers) clearTimeout(timer);
    this.auditionTimers.length = 0;
  },

  playFallback({ frequency, velocity, position, pan, decay, timbre: colorName }, when) {
    const context = this.context;
    if (this.fallbackVoices.length >= 12) {
      const oldest = this.fallbackVoices.shift();
      if (oldest.envelope.gain.cancelAndHoldAtTime) oldest.envelope.gain.cancelAndHoldAtTime(when);
      else oldest.envelope.gain.cancelScheduledValues(when);
      oldest.envelope.gain.setTargetAtTime(.0001, when, .001);
      oldest.oscillator.stop(when + .005);
      oldest.harmonic.stop(when + .005);
    }
    const color = timbre(colorName);
    const duration = clamp(decay, .6, 4.5) * color.decay;
    const oscillator = context.createOscillator();
    const harmonic = context.createOscillator();
    const envelope = context.createGain();
    const overtone = context.createGain();
    oscillator.type = 'triangle';
    oscillator.frequency.value = clamp(frequency, MIN_HZ, MAX_HZ);
    harmonic.frequency.value = 2 * oscillator.frequency.value;
    overtone.gain.value = .035 + .09 * color.edge + .18 * Math.abs(position - .5);
    oscillator.connect(envelope);
    harmonic.connect(overtone).connect(envelope);
    const panner = context.createStereoPanner?.();
    if (panner) {
      panner.pan.value = pan;
      envelope.connect(panner).connect(this.bus);
    } else envelope.connect(this.bus);
    envelope.gain.setValueAtTime(0, when);
    const trim = .55 + .45 * clamp(Math.log2(frequency / MIN_HZ) / 2, 0, 1);
    envelope.gain.linearRampToValueAtTime(.11 * trim * velocity ** 1.25 + .0001, when + color.attack);
    envelope.gain.exponentialRampToValueAtTime(.0001, when + duration);
    const voice = { oscillator, harmonic, envelope };
    this.fallbackVoices.push(voice);
    this.voiceCount = this.fallbackVoices.length;
    oscillator.onended = () => {
      const index = this.fallbackVoices.indexOf(voice);
      if (index !== -1) this.fallbackVoices.splice(index, 1);
      this.voiceCount = this.fallbackVoices.length;
      for (const node of [oscillator, harmonic, overtone, envelope, panner]) node?.disconnect();
    };
    for (const source of [oscillator, harmonic]) {
      source.start(when);
      source.stop(when + duration + .02);
    }
  },

  setReverb(value) {
    this.reverb = clamp(value, 0, .7);
    this.wet?.gain.setTargetAtTime(this.reverb * .27, this.context.currentTime, .015);
  },

  setVol(value) {
    this.volume = clamp(value, 0, 1);
    this.master?.gain.setTargetAtTime(this.volume * .72, this.context.currentTime, .015);
  },

  close() {
    const context = this.context;
    this.node?.port.close();
    this.dest?.stream.getTracks().forEach(track => track.stop());
    this.cancelAudition();
    for (const pending of this.pending) clearTimeout(pending.timer);
    this.pending.length = this.fallbackVoices.length = this.voiceCount = 0;
    this.context = this.node = this.dest = this.meter = this.resuming = this.ready = this.wet = this.master = this.bus = null;
    this.fallback = false;
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }
};
