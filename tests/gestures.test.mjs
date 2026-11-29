import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceDelete, advanceHandPreview, allowPluck, Gesture, handCrossing, pluckCrossing } from '../src/gestures.js';

const point = (x, y) => ({ x, y });
const actor = (id, x, pinch = true, opening = false) =>
  ({ id, pinch, opening, pt: point(x, 100), st: { phase: Gesture.FIRST_PINCH, pinchAt: 30 } });

test('two fresh free pinches preview, confirm release, and use their last held geometry', () => {
  const left = actor('1:1', 20), right = actor('2:1', 200);
  assert.equal(advanceHandPreview(null, [left], 60).preview, undefined);
  const { preview } = advanceHandPreview(null, [left, right], 60);
  assert.equal(preview.phase, Gesture.TWO_HAND_PREVIEW);
  assert.equal(advanceHandPreview(preview, [actor('1:1', 45, false), right], 100).commit, undefined);
  const armed = advanceHandPreview(preview, [left, right], 155).preview;
  const pending = advanceHandPreview(armed, [actor('1:1', 45, true, true), right], 195);
  assert.equal(pending.preview.phase, Gesture.COMMIT_PENDING);
  const reopened = advanceHandPreview(pending.preview, [left, right], 210);
  assert.equal(reopened.preview.phase, Gesture.TWO_HAND_PREVIEW);
  const completion = advanceHandPreview(pending.preview, [actor('1:1', 55, false), right], 230);
  assert.deepEqual(completion.commit, { A: left.pt, B: right.pt });
  assert.deepEqual(completion.settled, preview.ids);
});

test('missing or reappearing hand cancels even when the other releases', () => {
  const { preview } = advanceHandPreview(null, [actor('1:1', 20), actor('2:1', 200)], 80);
  for (const remaining of [[actor('1:1', 30, false)], [actor('1:1', 30, false), actor('2:2', 200)]]) {
    const result = advanceHandPreview({ ...preview, armed: true }, remaining, 190);
    assert.equal(result.commit, undefined);
    assert.deepEqual(result.settled, ['1:1', '2:1']);
  }
});

test('a pinch held long before the other hand does not start a preview', () => {
  const a = actor('1:1', 20), b = actor('2:1', 200);
  b.st.pinchAt = 750;
  assert.equal(advanceHandPreview(null, [a, b], 780).preview, undefined);
});

test('six-pixel jitter and stale samples stay quiet, intentional reversals can pluck', () => {
  const contacts = new Map(), a = point(0, 40), b = point(200, 40);
  const push = (y, time) => handCrossing(contacts, 1, point(100, y), a, b, time, 6, 175);
  for (let i = 0; i < 10; i++) assert.equal(push(i % 2 ? 37 : 43, i * 33).hit, undefined);
  assert.equal(push(18, 400).hit, undefined);
  assert.equal(push(42, 433).hit, undefined);
  assert.equal(push(62, 466).hit.u, .5);
  assert.equal(push(18, 525).hit.direction, -1);
  assert.equal(push(60, 980).hit, undefined);
  assert.equal(push(36, 1000).hit, undefined);
  assert.equal(push(-35, 1005).hit, undefined, 'reject implausibly high speed');
});

test('swept crossing rejects endpoint hits, hover, and string motion alone', () => {
  const a = point(0, 10), b = point(200, 10);
  assert.deepEqual(pluckCrossing(point(100, 0), point(100, 20), a, b), { u: .5, direction: 1 });
  assert.deepEqual(pluckCrossing(point(100, 20), point(100, 0), a, b), { u: .5, direction: -1 });
  assert.equal(pluckCrossing(point(4, 0), point(4, 20), a, b), null);
  assert.equal(pluckCrossing(point(75, 10), point(110, 10), a, b), null);
  const previous = { a: point(0, 0), b: point(200, 0) };
  assert.equal(pluckCrossing(point(100, 5), point(100, 5), a, b, previous), null);
  assert.deepEqual(pluckCrossing(point(100, -5), point(100, 15), a, b, previous), { u: .5, direction: 1 });
});

test('debounce is scoped to finger and string, and fist progress resets on target change', () => {
  const cooldown = new Map();
  assert.equal(allowPluck(cooldown, 8, 1, 10, 145), true);
  assert.equal(allowPluck(cooldown, 8, 1, 100, 145), false);
  assert.equal(allowPluck(cooldown, 8, 2, 100, 145), true);
  assert.equal(allowPluck(cooldown, 12, 1, 100, 145), true);
  assert.equal(allowPluck(cooldown, 8, 1, 155, 145), true);
  const hold = advanceDelete(null, 1, 100, 800);
  assert.equal(advanceDelete(hold, 1, 500, 800).progress, .5);
  assert.equal(advanceDelete(hold, 1, 900, 800).progress, 1);
  assert.equal(advanceDelete(hold, 2, 900, 800).progress, 0);
  assert.equal(advanceDelete(hold, null, 900, 800), null);
});
