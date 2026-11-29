import test from 'node:test';
import assert from 'node:assert/strict';
import { Audio } from '../src/audio/audio-engine.js';

test('startup notes share their audio schedule with the display once the Worklet is ready', () => {
  const sent = [], displayed = [];
  Audio.context = { state: 'running', sampleRate: 48000, currentTime: 1 };
  try {
    Audio.pluck(82.4, .8, .45, 0, 2.2, time => displayed.push(time));
    assert.equal(Audio.pending.length, 1);
    assert.deepEqual(displayed, []);
    Audio.node = { port: { postMessage: value => sent.push(value), close() {} } };
    const now = performance.now();
    Audio.flushPending();
    assert.equal(sent[0].frame, 48256);
    assert.equal(sent[0].frequency, 82.4);
    assert.equal(displayed.length, 1);
    assert.ok(displayed[0] >= now + 11);
    assert.equal(Audio.pending.length, 0);
    Audio.flushPending();
    assert.equal(sent.length, 1);
  } finally {
    Audio.context.state = 'closed';
    Audio.close();
  }
});

test('expired startup events produce display feedback without replaying a late note', async () => {
  Audio.context = { state: 'suspended', sampleRate: 48000, currentTime: 1 };
  try {
    const now = performance.now();
    const shown = await new Promise(resolve => Audio.pluck(220, .8, .45, 0, 2.2, resolve));
    assert.ok(shown > now + 90);
    assert.equal(Audio.pending.length, 0);
  } finally {
    Audio.context.state = 'closed';
    Audio.close();
  }
});

test('recording and speaker output receive the same final limited mix', () => {
  function makeNode() {
    return {
      targets: [], gain: {}, frequency: {}, Q: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
      connect(target) { this.targets.push(target); return target; }
    };
  }
  const ceiling = makeNode(), speakers = makeNode(), recorder = makeNode();
  const context = {
    sampleRate: 1000, destination: speakers, createGain: makeNode, createBiquadFilter: makeNode,
    createConvolver: makeNode, createDynamicsCompressor: makeNode, createWaveShaper: () => ceiling,
    createMediaStreamDestination: () => recorder,
    createBuffer: (_, frames) => ({ getChannelData: () => new Float32Array(frames) })
  };
  Object.create(Audio).connectGraph(context);
  assert.deepEqual(ceiling.targets, [speakers, recorder]);
  assert.ok(Math.abs(ceiling.curve[0]) < .89 && Math.abs(ceiling.curve.at(-1)) < .89);
  assert.ok(ceiling.curve.at(-1) > ceiling.curve.at(-2), 'headroom curve retains a slope at full scale');
});
