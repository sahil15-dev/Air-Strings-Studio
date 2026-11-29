import test from 'node:test';
import assert from 'node:assert/strict';

let Processor;
globalThis.AudioWorkletProcessor = class {
  port = { postMessage() {} };
};
globalThis.registerProcessor = (name, constructor) => {
  assert.equal(name, 'airstrings-plucked-string');
  Processor = constructor;
};
await import('../src/audio/karplus-processor.js');

function createSynth(rate) {
  Object.assign(globalThis, { sampleRate: rate, currentFrame: 0 });
  const processor = new Processor();
  let seed = 12345;
  return {
    processor,
    pluck(overrides = {}) {
      const random = Math.random;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
      try {
        processor.port.onmessage({ data: {
          type: 'pluck', frequency: 220, velocity: .8, position: .44, decay: 1.8, pan: 0, ...overrides
        } });
      } finally {
        Math.random = random;
      }
    },
    render(seconds) {
      const count = Math.ceil(seconds * rate / 128);
      const left = new Float32Array(count * 128), right = new Float32Array(left.length);
      for (let block = 0; block < count; block++) {
        const offset = block * 128;
        processor.process([], [[left.subarray(offset, offset + 128), right.subarray(offset, offset + 128)]]);
        globalThis.currentFrame += 128;
      }
      return { left, right };
    }
  };
}

function rms(samples) {
  return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
}
function peak(samples) {
  return samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
}
function measurePitch(signal, rate, target) {
  const window = signal.map((sample, i) => sample * (.5 - .5 * Math.cos(2 * Math.PI * i / (signal.length - 1))));
  function power(frequency) {
    const factor = 2 * Math.cos(2 * Math.PI * frequency / rate);
    let previous = 0, prior = 0;
    for (const sample of window) {
      const current = sample + factor * previous - prior;
      prior = previous;
      previous = current;
    }
    return previous ** 2 + prior ** 2 - factor * previous * prior;
  }
  let measured = target, strongest = 0;
  for (let cents = -24; cents <= 24; cents += .5) {
    const candidate = target * 2 ** (cents / 1200);
    const energy = power(candidate);
    if (energy > strongest) { strongest = energy; measured = candidate; }
  }
  return { cents: 1200 * Math.log2(measured / target), bodyRatio: strongest / power(2 * target) };
}

for (const rate of [44100, 48000]) {
  test(`worklet fundamental, attack, headroom and T60 at ${rate} Hz`, t => {
    for (const frequency of [82.4069, 110, 220, 440, 880, 1760]) {
      const synth = createSynth(rate);
      synth.pluck({ frequency, frame: 256 });
      const { left } = synth.render(2);
      const range = (a, b) => left.subarray(256 + Math.round(a * rate), 256 + Math.round(b * rate));
      assert.ok(left.subarray(0, 257).every(sample => sample === 0), 'starts at its scheduled frame with a zero attack sample');
      assert.ok(range(.004, .016).some(sample => Math.abs(sample) > .012), 'attack is audible promptly');
      const { cents, bodyRatio } = measurePitch(range(.035, .38), rate, frequency);
      assert.ok(Math.abs(cents) <= 3, `${frequency} Hz: ${cents.toFixed(1)} cents`);
      assert.ok(bodyRatio >= 1, 'fundamental remains present at this pluck position');
      const attackRms = rms(range(.012, .06)), signalPeak = peak(left);
      const crest = signalPeak / attackRms;
      const tailDb = 20 * Math.log10(rms(range(1.52, 1.57)) / attackRms);
      t.diagnostic(`${frequency.toFixed(1)} Hz | ${cents.toFixed(1)} cents | RMS ${attackRms.toFixed(3)} | peak ${signalPeak.toFixed(3)} | crest ${crest.toFixed(2)} | tail ${tailDb.toFixed(1)} dB`);
      assert.ok(rms(range(0, .0005)) < attackRms * .65, 'attack begins with a ramp');
      assert.ok(attackRms > .013 && attackRms < .09);
      assert.ok(signalPeak < .25 && crest > 1.1 && crest < 6);
      assert.ok(tailDb < -49 && tailDb > -90, `${frequency} Hz tail: ${tailDb.toFixed(1)} dB`);
      assert.ok(left.subarray(-128).every(sample => sample === 0), 'voice retires after the tail');
    }
  });
}

test('quiet plucks remain quieter and panning preserves channel placement', () => {
  const soft = createSynth(48000);
  soft.pluck({ velocity: .25, pan: -.8 });
  const quiet = soft.render(.15);
  const hard = createSynth(48000);
  hard.pluck({ velocity: .9, pan: -.8 });
  const loud = hard.render(.15);
  assert.ok(rms(loud.left) > 3 * rms(quiet.left));
  assert.ok(rms(loud.left) > 4 * rms(loud.right));
});

test('voice stealing is bounded, fades the replaced voice, and leaves mix headroom', () => {
  const synth = createSynth(48000);
  for (let i = 0; i < 24; i++) synth.pluck({ frequency: 82.4 + i, velocity: 1 });
  synth.render(.07);
  const active = synth.processor.voices.filter(voice => voice.active);
  assert.equal(active.length, 24);
  synth.pluck({ frequency: 440, frame: currentFrame + 256, velocity: 1 });
  assert.equal(synth.processor.voices.filter(voice => voice.active).length, 24);
  assert.ok(!synth.processor.voices.some(voice => voice.order === 1));
  assert.ok(synth.processor.tailLeft.some(sample => Math.abs(sample) > .001));
  for (let i = 0; i < 30; i++) synth.pluck({ velocity: 1 });
  const { left, right } = synth.render(.3);
  assert.ok(peak(left) < .65 && peak(right) < .65);
  assert.ok(left.every(sample => Number.isFinite(sample)));
});

test('24 aligned bass attacks and rapid retriggers stay below the audible overload region', () => {
  for (const engine of ['studio', 'reference']) {
    const synth = createSynth(48000);
    for (let i = 0; i < 24; i++) synth.pluck({ frequency: 82.4069, velocity: 1, engine });
    const burst = synth.render(.2).left;
    assert.ok(peak(burst) < .6, `${engine} peak ${peak(burst)}`);
    assert.ok(rms(burst) < .24, `${engine} RMS ${rms(burst)}`);
    for (let i = 0; i < 45; i++) {
      synth.pluck({ frequency: i % 2 ? 82.4069 : 220, velocity: .95, engine });
      const { left } = synth.render(.018);
      assert.ok(peak(left) < .6);
    }
  }
});
