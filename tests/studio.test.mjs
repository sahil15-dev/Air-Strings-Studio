import test from 'node:test';
import assert from 'node:assert/strict';
import { autoQuality, energyFronts, QUALITY, strike, strikeEnergy, waveCoefficients, waveOffset } from '../src/physics.js';
import { centerCrop, normalizedStrings, readArrangement, readLibrary } from '../src/studio-state.js';
import { calibrateMovement, calibratePinch, frameLighting } from '../src/calibration.js';
import { cameraCover, pinchRatio, projectLandmark } from '../src/tracking.js';
import { StageEffects } from '../src/stage-effects.js';

test('every string mode holds both ends at rest and keeps the contact peak centered on the pluck', () => {
  const note = strike(4, 300, 110, .27, .7, 2.2);
  const buffer = new Float64Array(5);
  waveCoefficients([note], 3.98, buffer);
  assert.equal(waveOffset(buffer, .27), 0, 'older ghost trails cannot precede a strike');
  waveCoefficients([note], 4, buffer);
  assert.equal(waveOffset(buffer, 0), 0);
  assert.equal(waveOffset(buffer, 1), 0);
  assert.ok(Math.abs(waveOffset(buffer, .27) - note.amp) < 1e-9);
  assert.ok(strikeEnergy(note, 6) < strikeEnergy(note, 5));
  assert.ok(strike(4, 300, 110, .27, .3, 2.2).amp < note.amp);
  assert.ok(strike(4, 300, 440, .27, .7, 2.2).fv > note.fv);
});

test('energy reaches the nearer endpoint first and fades instead of reflecting forever', () => {
  const impact = energyFronts(.2, 0);
  assert.deepEqual(impact, { left: .2, right: .2, leftEnd: 0, rightEnd: 0 });
  const firstArrival = energyFronts(.2, .1);
  assert.ok(firstArrival.leftEnd > 0 && firstArrival.rightEnd === 0);
  assert.ok(energyFronts(.2, .3).leftEnd < firstArrival.leftEnd);
});

test('automatic quality degrades under sustained load and waits for a quiet stage to recover', () => {
  assert.equal(autoQuality(2, 25, .25, false, true), 1);
  assert.equal(autoQuality(1, 16.7, 0, false, true), 1);
  assert.equal(autoQuality(1, 16.7, 0, false, false), 2);
  assert.equal(autoQuality(2, 16.7, 0, true, false), 1);
  assert.equal(autoQuality(0, 40, .8, false, true), 0);
  assert.deepEqual(QUALITY.map(tier => tier.name), ['Low', 'Balanced', 'High', 'Ultra']);
});

test('portrait crops from the center on both orientations', () => {
  assert.deepEqual(centerCrop(1440, 900, 9 / 16), { x: 466.875, y: 0, w: 506.25, h: 900 });
  const portrait = centerCrop(390, 844, 9 / 16);
  assert.ok(Math.abs(portrait.w / portrait.h - 9 / 16) < 1e-10);
  assert.equal(portrait.x, 0);
  assert.ok(Math.abs(portrait.y * 2 + portrait.h - 844) < 1e-10);
});

test('saved arrangements preserve normalized geometry and handle old or damaged data', () => {
  const rows = normalizedStrings([{ a: { x: 100, y: 240 }, b: { x: 700, y: 400 }, ci: 2 }], 1000, 800);
  assert.deepEqual(readArrangement(rows), rows);
  assert.deepEqual(readArrangement([]), []);
  assert.equal(readArrangement(null), null);
  assert.deepEqual(readArrangement([null, { a: { x: Infinity, y: 0 } }]), []);
  const saved = [{ id: 'one', name: '  Verse  ', strings: rows }, { id: 'one', name: 'duplicate', strings: rows }];
  assert.deepEqual(readLibrary(saved), [{ id: 'one', name: 'Verse', strings: rows }]);
});

test('pinch calibration tolerates outliers and rejects poorly separated poses', () => {
  assert.ok(Math.abs(calibratePinch([.82, .83, .82, .84, .84, .08], [.14, .13, .12, .13, .13, .8]) - .3941) < 1e-9);
  assert.equal(calibratePinch(Array(8).fill(.43), Array(8).fill(.38)), null);
  assert.equal(calibratePinch([.8], [.15]), null);
  assert.ok(Math.abs(calibratePinch(Array(8).fill(.60), Array(8).fill(.35)) - .42) < 1e-9);
  assert.match(frameLighting(new Uint8ClampedArray([28, 28, 28, 255])), /Dim/);
  assert.match(frameLighting(new Uint8ClampedArray([240, 240, 240, 255])), /Bright background/);
  assert.match(frameLighting(new Uint8ClampedArray([108, 108, 108, 255])), /usable/);
});

test('synthetic bright and dim camera frames produce distinct lighting guidance', () => {
  const frame = level => Uint8ClampedArray.from({ length: 24 * 16 * 4 },
    (_, offset) => offset % 4 === 3 ? 255 : level);
  assert.match(frameLighting(frame(35)), /Dim/);
  assert.match(frameLighting(frame(238)), /Bright background/);
  assert.match(frameLighting(frame(135)), /usable/);
});

test('movement calibration learns from the slower valid practice sweep', () => {
  assert.equal(calibrateMovement([250, 980]), 140);
  assert.equal(calibrateMovement([800, 900], 110), 110);
  assert.equal(calibrateMovement([92, 400]), 100);
  assert.equal(calibrateMovement([50, 400]), null);
  assert.equal(calibrateMovement([300]), null);
});

test('a camera-plane overlap with separated 3D fingertips is not a close pinch', () => {
  const projected = Array.from({ length: 21 }, () => ({ x: 20, y: 20 }));
  projected[8].x += 2;
  const world = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  world[9].y = -.07;
  world[8].z = -.045;
  assert.equal(pinchRatio(projected, 40), .05);
  assert.ok(pinchRatio(projected, 40, world) > .46);
  assert.equal(pinchRatio(projected, 40, [{ x: 0 }]), .05);
});

test('event particles move, expire, and obey the tier and reduced-motion budgets', () => {
  const effects = new StageEffects(() => .5);
  effects.burst(80, 40, 12, 0, 1, '#38e8ff', 10);
  assert.equal(effects.particles.length, 10);
  const y = effects.particles[0].y;
  effects.step(.05, .05, 10, false);
  assert.ok(effects.particles[0].y > y);
  effects.step(.8, .85, 4, false);
  assert.equal(effects.particles.length, 0);
  effects.impact(80, 40, 1, .8, '#38e8ff', 4, 10);
  assert.equal(effects.rings.length, 1);
  effects.step(.02, 1.02, 10, true);
  assert.equal(effects.particles.length, 0);
  assert.equal(effects.rings.length, 0);
});

test('mirroring only flips horizontal positions within the same camera crop', () => {
  const cover = cameraCover(390, 844, 1280, 720);
  const input = { x: .25, y: .6 };
  const mirrored = projectLandmark(input, cover);
  const direct = projectLandmark(input, { ...cover, mirrored: false });
  assert.equal(mirrored.y, direct.y);
  assert.ok(Math.abs(mirrored.x + direct.x - 390) < 1e-9);
});
