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

test('expired startup events report a dropped note instead of animating or replaying it', async () => {
  Audio.context = { state: 'suspended', sampleRate: 48000, currentTime: 1 };
  try {
    const shown = await new Promise(resolve => Audio.pluck(220, .8, .45, 0, 2.2, resolve));
    assert.equal(shown, null);
    assert.equal(Audio.pending.length, 0);
  } finally {
    Audio.context.state = 'closed';
    Audio.close();
  }
});

test('the first authorized note queues during resume, while a suspended webcam note is dropped', () => {
  const sent = [], scheduled = [];
  Audio.context = { state: 'suspended', sampleRate: 48000, currentTime: 2 };
  Audio.node = { port: { postMessage: value => sent.push(value), close() {} } };
  try {
    const play = () => Audio.pluck(220, .5, .5, 0, 2.2, time => scheduled.push(time));
    play();
    assert.deepEqual(scheduled, [null]);
    Audio.resuming = Promise.resolve();
    play();
    assert.equal(Audio.pending.length, 1);
    Audio.context.state = 'running';
    Audio.flushPending();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].frame, 96256);
    assert.ok(Number.isFinite(scheduled[1]));
  } finally {
    Audio.context.state = 'closed';
    Audio.close();
  }
});

test('an explicit resume key survives a slow device restart without replaying stale queued notes', async () => {
  const sent = [];
  Audio.context = { state: 'suspended', sampleRate: 48000, currentTime: 2 };
  Audio.node = { port: { postMessage: value => sent.push(value), close() {} } };
  try {
    Audio.resuming = Promise.resolve();
    const explicit = new Promise(resolve => Audio.pluck(220, .5, .5, 0, 2.2, resolve, true));
    const stale = await new Promise(resolve => Audio.pluck(330, .5, .5, 0, 2.2, resolve));
    assert.equal(stale, null);
    assert.equal(Audio.pending.length, 1);
    Audio.context.state = 'running';
    Audio.flushPending();
    assert.ok(Number.isFinite(await explicit));
    assert.deepEqual(sent.map(note => note.frequency), [220]);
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
  const ceiling = makeNode(), speakers = makeNode(), recorder = makeNode(), meter = makeNode();
  const context = {
    sampleRate: 1000, destination: speakers, createGain: makeNode, createBiquadFilter: makeNode,
    createConvolver: makeNode, createDynamicsCompressor: makeNode, createWaveShaper: () => ceiling,
    createMediaStreamDestination: () => recorder, createAnalyser: () => meter,
    createBuffer: (_, frames) => ({ getChannelData: () => new Float32Array(frames) })
  };
  Object.create(Audio).connectGraph(context);
  assert.deepEqual(ceiling.targets, [speakers, recorder, meter]);
  assert.ok(Math.abs(ceiling.curve[0]) < .89 && Math.abs(ceiling.curve.at(-1)) < .89);
  assert.ok(ceiling.curve.at(-1) > ceiling.curve.at(-2), 'headroom curve retains a slope at full scale');
});
