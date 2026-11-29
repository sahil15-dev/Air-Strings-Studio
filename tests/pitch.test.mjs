import test from 'node:test';
import assert from 'node:assert/strict';
import {physicalLengthToHz,quantizeHz, MIN_HZ, MAX_HZ, SCALES} from '../src/pitch.js';
test('longer strings are bassier',()=>{
 const long=physicalLengthToHz(700,1280,720), mid=physicalLengthToHz(350,1280,720), short=physicalLengthToHz(90,1280,720);
 assert.ok(long<120,`Expected low long-string note, got ${long}`);
 assert.ok(long<mid&&mid<short);
});
test('frequency is bounded and finite',()=>{
 for(const L of [0,1,40,100,500,10000]) assert.ok(Number.isFinite(physicalLengthToHz(L,1280,720)));
 assert.ok(physicalLengthToHz(1,1280,720)<=1760);
 assert.ok(physicalLengthToHz(10000,1280,720)>=73);
});
test('scale quantization produces musical frequencies',()=>{
 const v=quantizeHz(150,'pent',0);
 assert.ok(v.frequency>0);
 assert.ok([0,2,4,7,9].includes(((Math.round(v.midi)%12)+12)%12));
});

test('portrait and desktop share the E2 and E6 playable anchors', () => {
  for (const [width, height] of [[390, 844], [1440, 900], [2560, 720]]) {
    const span = Math.min(width * .7, height * 1.25);
    assert.ok(Math.abs(physicalLengthToHz(span, width, height) - 82.4069) < .001);
    assert.ok(Math.abs(physicalLengthToHz(60, width, height) - 1318.5102) < .001);
    assert.ok(physicalLengthToHz(span / 2, width, height) > 1.9 * 82.4069);
  }
});

test('every root and scale stays inside the synthesizer range', () => {
  for (const [name, notes] of Object.entries(SCALES)) {
    for (let root = 0; root < 12; root++) {
      for (const input of [40, MIN_HZ, 220, MAX_HZ, 2600]) {
        const { frequency, midi } = quantizeHz(input, name, root);
        assert.ok(frequency >= MIN_HZ && frequency <= MAX_HZ);
        if (notes) assert.ok(notes.includes((midi - root + 12) % 12));
      }
    }
  }
});
