import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraCover, projectLandmark, HandTracker, OneEuro, updatePinch } from '../src/tracking.js';

test('mirrored projection matches the scaled and cropped camera at both orientations', () => {
  const portrait = cameraCover(390, 844, 1280, 720);
  assert.equal(portrait.h, 844);
  assert.ok(portrait.x < 0);
  assert.deepEqual(projectLandmark({ x: .5, y: .5 }, portrait), { x: 195, y: 422 });
  assert.deepEqual(projectLandmark({ x: 1, y: 0 }, portrait), { x: portrait.x, y: 0 });
  const rotated = cameraCover(1440, 900, 720, 1280);
  assert.deepEqual(rotated, { x: 0, y: -830, w: 1440, h: 2560 });
  assert.deepEqual(projectLandmark({ x: 0, y: 1 }, rotated), { x: 1440, y: 1730 });
});

const view = cameraCover(1000, 600, 1000, 600);
function hand(x, pinched = true, y = .5) {
  const points = Array.from({ length: 21 }, () => ({ x, y }));
  points[9].y = y - .10;
  points[5].x = x - .035;
  points[17].x = x + .035;
  for (const i of [4, 8, 12, 16, 20]) points[i].y = y - .15;
  points[4].x = x + (pinched ? .005 : .038);
  points[8].x = x - (pinched ? .005 : .038);
  return points;
}
function results(...hands) {
  return {
    landmarks: hands.map(([x, , p, y]) => hand(x, p, y)),
    handedness: hands.map(([, categoryName]) => [{ categoryName, score: categoryName ? .97 : .2 }])
  };
}

test('crossing, detector result reorder and low confidence preserve established hand IDs', () => {
  const tracker = new HandTracker();
  tracker.update(results([.36, 'Left'], [.64, 'Right']), 100, view);
  tracker.update(results([.57, 'Right'], [.43, 'Left']), 133, view);
  tracker.update(results([.49, 'Right'], [.51, 'Left']), 166, view);
  tracker.update(results([.42, null], [.58, null]), 199, view);
  const [left, right] = tracker.tracks.values();
  assert.equal(tracker.tracks.size, 2);
  assert.equal(left.handed, 'Left');
  assert.ok(left.center.x < right.center.x);
  assert.equal(left.generation, 1);
  assert.equal(right.generation, 1);
});

test('a short missing observation hides the pose and resumes the same identity without a fresh crossing', () => {
  const tracker = new HandTracker();
  tracker.update(results([.5, 'Left', false]), 100, view);
  tracker.update(results([.5, 'Left', false]), 133, view);
  tracker.update(results([.5, 'Left']), 166, view);
  tracker.update(results([.5, 'Left']), 199, view);
  const [track] = tracker.tracks.values();
  assert.equal(track.pinch, true);
  tracker.update(results(), 232, view);
  assert.equal(track.visible, false);
  assert.equal(tracker.detected, 0);
  tracker.update(results([.52, 'Left', true]), 265, view);
  assert.equal(tracker.tracks.get(track.id), track);
  assert.equal(track.generation, 1);
  assert.equal(track.pinch, true);
  assert.equal(track.fresh, false);
  tracker.expire(450);
  assert.equal(track.visible, false);
  tracker.update(results([.52, 'Left', true]), 465, view);
  assert.equal(track.generation, 2);
  assert.equal(track.pinch, false);
  tracker.expire(750);
  assert.equal(tracker.tracks.size, 0);
});

test('indistinguishable low-confidence overlap freezes both hand identities', () => {
  const tracker = new HandTracker();
  tracker.update(results([.47, 'Left', false], [.53, 'Right', false]), 100, view);
  tracker.update(results([.5, null, false], [.5, null, false]), 133, view);
  assert.equal(tracker.reason, 'Overlapping hand assignments');
  assert.ok([...tracker.tracks.values()].every(track => !track.visible));
  assert.equal(tracker.overlappingPoses.length, 2);
  assert.ok(tracker.overlappingPoses.every(pose => pose.raw.length === 21));
  tracker.update(results([.54, 'Right', false], [.46, 'Left', false]), 166, view);
  assert.equal(tracker.tracks.size, 2);
  assert.ok([...tracker.tracks.values()].every(track => track.visible && track.generation === 1 && !track.fresh));
  assert.equal(tracker.overlappingPoses.length, 0);
});

test('closed startup and a one-frame displaced index cannot arm a gesture', () => {
  const tracker = new HandTracker();
  tracker.update(results([.5, 'Left']), 100, view);
  tracker.update(results([.5, 'Left']), 133, view);
  const [track] = tracker.tracks.values();
  assert.equal(track.neutral, false);
  assert.equal(track.pinch, false);
  tracker.update(results([.5, 'Left', false]), 166, view);
  tracker.update(results([.5, 'Left', false]), 199, view);
  assert.equal(track.neutral, true);
  const displaced = results([.5, 'Left', false]);
  displaced.landmarks[0][8].y -= .23;
  tracker.update(displaced, 232, view);
  assert.equal(track.precise, false);
  assert.equal(track.neutral, true);
  tracker.update(results([.5, 'Left', false]), 265, view);
  assert.equal(track.precise, true);
  assert.equal(track.fresh, false);
  assert.equal(track.generation, 1);
});

test('a close thumb and index in a closed fist do not become a pinch', () => {
  const tracker = new HandTracker();
  const open = results([.5, 'Left', false]);
  for (const point of [4, 8, 13]) open.landmarks[0][point].y = .44;
  tracker.update(open, 100, view);
  tracker.update(open, 133, view);
  const fist = results([.5, 'Left', true]);
  const joints = fist.landmarks[0];
  joints[13].y = .44;
  for (const tip of [4, 8, 12, 16, 20]) joints[tip].y = .48;
  for (const at of [166, 199, 232]) tracker.update(fist, at, view);
  const [track] = tracker.tracks.values();
  assert.equal(track.neutral, true);
  assert.equal(track.fist, true);
  assert.equal(track.pinch, false);
});

test('a relaxed open pose below the release threshold can prime a new pinch', () => {
  const tracker = new HandTracker();
  const relaxed = results([.5, 'Left', false]);
  relaxed.landmarks[0][4].x = .513;
  relaxed.landmarks[0][8].x = .487;
  tracker.update(relaxed, 100, view);
  tracker.update(relaxed, 133, view);
  const [track] = tracker.tracks.values();
  assert.ok(track.ratio > .37 && track.ratio < .46);
  assert.equal(track.neutral, true);
  tracker.update(results([.5, 'Left']), 166, view);
  tracker.update(results([.5, 'Left']), 199, view);
  assert.equal(track.pinch, true);
});

test('quick index motion remains precise when its distal joint follows', () => {
  const tracker = new HandTracker();
  const open = results([.5, 'Left', false]);
  tracker.update(open, 100, view);
  tracker.update(open, 133, view);
  const swipe = results([.5, 'Left', false]);
  swipe.landmarks[0][7].y += .12;
  swipe.landmarks[0][8].y += .12;
  tracker.update(swipe, 166, view);
  const [track] = tracker.tracks.values();
  assert.equal(track.precise, true);
  assert.equal(track.fresh, true);
  assert.notEqual(track.raw[8].y, track.lm[8].y, 'the filter still has separate positional lag');
});

test('pinch has two-sample confirmation, hysteresis and cancellable release', () => {
  const state = { pinch: false, pinchVotes: 0 };
  updatePinch(state, .20);
  assert.equal(state.pinch, false);
  updatePinch(state, .24);
  assert.equal(state.pinch, true);
  updatePinch(state, .4);
  assert.equal(state.opening, false);
  updatePinch(state, .51);
  assert.equal(state.opening, true);
  updatePinch(state, .43);
  assert.equal(state.opening, false);
  updatePinch(state, .52);
  updatePinch(state, .54);
  assert.equal(state.pinch, false);
});

test('adaptive filter suppresses small jitter and catches fast movement', () => {
  const filter = new OneEuro();
  assert.equal(filter.update(.5, 1 / 30), .5);
  assert.ok(filter.update(.503, 1 / 30) < .502);
  assert.ok(filter.update(.85, 1 / 30) > .70);
});
