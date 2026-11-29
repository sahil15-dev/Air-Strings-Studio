import { Audio } from './audio/audio-engine.js';
import { clamp, MIN_LENGTH, physicalLengthToHz, quantizeHz } from './pitch.js';
import { cameraCover, dist, HandTracker } from './tracking.js';
import { advanceDelete, advanceHandPreview, allowPluck, ENDPOINT_WINDOW_MS, Gesture, handCrossing, pluckCrossing } from './gestures.js';
import { autoQuality, energyFronts, QUALITY, strike, strikeEnergy, waveCoefficients, waveOffset } from './physics.js';
import { centerCrop, DEFAULT_STRINGS, MAX_LAYOUTS, MAX_STRINGS, normalizedStrings, readArrangement, readLibrary } from './studio-state.js';
import { calibrateMovement, calibratePinch, frameLighting } from './calibration.js';
import { prepareVideo, signalPeak } from './recording.js';
import { StageEffects } from './stage-effects.js';
(() => {
'use strict';
/* ============================== helpers ============================== */
const $ = s => document.querySelector(s);
const stage = $('#stage'), ctx = stage.getContext('2d'), cam = $('#cam');
const TAU = Math.PI * 2;
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
let W = 0, H = 0, DPR = 1, background;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = matchMedia('(hover:none)');

/* ============================== config ============================== */
const CFG = {
  maxStrings: MAX_STRINGS, nodeR: 6, tickGap: 12, fistHoldMs: 800,
  mpVersion: '0.10.14'
};
const R_MOUSE = { node: 18, body: 10, minSpd: 25, cooldown: 90 };
const R_TOUCH = { node: 34, body: 20, minSpd: 25, cooldown: 90 };
const THEMES = {
  neon:   ['#ff4fd8', '#38e8ff', '#8dff6a', '#ffe066', '#ff9d42'],
  mono:   ['#ffffff', '#cfe3ff', '#e8e8e8', '#b9d6ff', '#f4f4f4'],
  sunset: ['#ff5e62', '#ff9966', '#ffd166', '#f72585', '#c77dff']
};
const NOTE = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const LS = 'airstrings.v1';
const DEF = { scale: 'pent', root: 0, decay: 2.2, reverb: 0.25, vol: .67, glow: 0.8, sparks: 0.7,
  theme: 'neon', skeleton: true, midi: false, timbre: 'natural', engine: 'studio', sensitivity: .32, smoothing: .5,
  pluckSpeed: 175, quality: '1', format: 'stage', mirror: true };
const set = { ...DEF };
let autoTier = 1, quality = QUALITY[1], qualityFrames = 0, qualityMs = 0, qualitySlow = 0;
let mode = 'draw';
const pal = () => THEMES[set.theme] || THEMES.neon;

/* ============================== strings ============================== */
let strings = [], arrangements = [], nextId = 1, nextCol = 0, saveT = 0, stateDirty = false;
const lenOf = s => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const live = () => strings.filter(s => !s.dying);
function mk(a, b, ci) {
  return { id: nextId++, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, ci: ci ?? nextCol++, alpha: 0, dying: false, plucks: [], amp: 0, flash: 0 };
}
const undoStack = [];
const snap = () => live().map(s => ({ id: s.id, a: { ...s.a }, b: { ...s.b }, ci: s.ci }));
function pushUndo() { undoStack.push(snap()); if (undoStack.length > 40) undoStack.shift(); }
function undo() {
  const st = undoStack.pop(); if (!st) return;
  strings = st.map(o => { const s = mk(o.a, o.b, o.ci); s.id = o.id; s.alpha = 1; return s; });
  save();
}
function writeState() {
  clearTimeout(saveT);
  stateDirty = false;
  try {
    localStorage.setItem(LS, JSON.stringify({ set, strings: normalizedStrings(live(), W, H), arrangements }));
    return true;
  } catch {
    return false;
  }
}
function save() {
  stateDirty = true;
  clearTimeout(saveT);
  saveT = setTimeout(writeState, 250);
}
function restoreArrangement(rows) {
  strings = rows.map(({ a, b, ci }) => {
    const s = mk({ x: a.x * W, y: a.y * H }, { x: b.x * W, y: b.y * H }, ci);
    s.alpha = 1;
    return s;
  });
  nextCol = strings.length;
}
function load() {
  let j = null;
  try { j = JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { j = null; }
  for (const [key, initial] of Object.entries(DEF)) {
    const value = j?.set?.[key];
    if (typeof value === typeof initial && (typeof value !== 'number' || Number.isFinite(value))) set[key] = value;
  }
  const ranges = { root: [0, 11], decay: [.6, 4.5], reverb: [0, .7], vol: [0, 1], glow: [0, 1.4],
    sparks: [0, 1], sensitivity: [.22, .42], smoothing: [0, 1], pluckSpeed: [100, 340] };
  for (const [key, [min, max]] of Object.entries(ranges)) set[key] = clamp(set[key], min, max);
  const choices = { scale: ['pent', 'major', 'minor', 'chrom', 'free'], theme: Object.keys(THEMES),
    timbre: ['natural', 'deep', 'bright', 'ambient', 'electric'], engine: ['studio', 'reference'],
    quality: ['auto', '0', '1', '2', '3'], format: ['stage', 'portrait'] };
  for (const [key, valid] of Object.entries(choices)) if (!valid.includes(set[key])) set[key] = DEF[key];
  arrangements = readLibrary(j?.arrangements);
  const defaults = DEFAULT_STRINGS.map(([x, y, bx, by], ci) => ({ a: { x, y }, b: { x: bx, y: by }, ci }));
  restoreArrangement(readArrangement(j?.strings) ?? defaults);
}

/* ============================== pitch ============================== */
const tune = length => quantizeHz(physicalLengthToHz(length, W, H), set.scale, set.root);
const noteName = m => { m = Math.round(m); return NOTE[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); };

/* ============================== audio ============================== */
/* Audio processing is now in an independent AudioWorklet engine. */

let midiOut = null;
function midiNote(midi, vel) {
  if (!set.midi || !midiOut) return;
  const n = clamp(Math.round(midi), 0, 127), v = clamp(Math.round(vel * 127), 1, 127);
  try { midiOut.send([0x90, n, v]); setTimeout(() => { try { midiOut.send([0x80, n, 0]); } catch (e) {} }, 350); } catch (e) {}
}
async function enableMidi() {
  if (!navigator.requestMIDIAccess) return;
  try { const a = await navigator.requestMIDIAccess(); const it = a.outputs.values().next(); midiOut = it.done ? null : it.value; } catch (e) { midiOut = null; }
}

/* ============================== effects ============================== */
const effects = new StageEffects(), labels = [];
function burst(x, y, n, nx, ny, col) {
  const count = reducedMotion.matches ? 0 : Math.round(n * Math.min(1, quality.particles / 220) * Math.min(1, set.sparks / .7));
  effects.burst(x, y, count, nx, ny, col, quality.particles);
}

/* ============================== pluck ============================== */
let plucks = 0, made = 0, lastPluck = null;
const visualNotes = [];
function pluckString(s, u, vel, { onSchedule, resumeKey = false } = {}) {
  const L = lenOf(s), t = tune(L), uu = clamp(u, .06, .94);
  const decay = set.decay;
  const status = lastPluck = { frequency: t.frequency, start: null, displayed: null };
  plucks++;
  Audio.pluck(t.frequency, vel, uu, clamp(((s.a.x + s.b.x) / W) - 1, -.8, .8), decay, start => {
    onSchedule?.(start, t.frequency);
    if (start === null) {
      if (lastPluck === status && !audioRetryShown) {
        audioRetryShown = true;
        $('#audioState').textContent = 'Audio paused';
        flashHint('Audio is paused. Click the stage or press a note to resume.', 4500);
      }
      return;
    }
    if (lessonStep === 'play') setLesson('place');
    status.start = start;
    if (visualNotes.length < 96) visualNotes.push({ s, uu, vel, t, decay, start, status });
  }, resumeKey);
  midiNote(t.midi, vel);
}

function showPluck({ s, uu, vel, t, decay, start, status }, now) {
  if (s.dying || (!strings.includes(s) && s !== guide?.practice)) return;
  const L = lenOf(s), T = start / 1000;
  if (!reducedMotion.matches) {
    s.plucks.push(strike(T, L, t.frequency, uu, vel, decay));
    if (s.plucks.length > 4) s.plucks.shift();
  }
  s.flash = 1;
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, l = L || 1, x = s.a.x + dx * uu, y = s.a.y + dy * uu, col = pal()[s.ci % pal().length];
  burst(x, y, Math.round(10 + vel * 26), -dy / l, dx / l, col);
  if (!reducedMotion.matches) effects.impact(x, y, T, vel, col, quality.dust * vel * set.sparks, quality.particles);
  const label = { stringId: s.id, x, y, txt: noteName(t.midi), t0: T };
  const previous = labels.findIndex(candidate => candidate.stringId === s.id);
  if (previous < 0) labels.push(label);
  else labels[previous] = label;
  status.displayed = now;
}

/* ============================== hand tracking ============================== */
const tracker = new HandTracker(), hands = tracker.tracks;
let camOn = false, stream = null, landmarker = null, modelLoading = null;
let lastVT = -1, detErrors = 0, detMs = 0, lastInferMs = 0, cameraRequest = 0, cameraOpening = false;
let cameraWidth = 1280, cameraHeight = 720, cover;
const cameraFrame = document.createElement('canvas');
const cameraFrameContext = cameraFrame.getContext('2d', { alpha: false });
let observedFrameAt = -Infinity;
let videoFrame = null, videoCallback = null, inferenceFps = 0, handsPaused = false;
let lastMediaTime = -1, lastDetectionAt = -Infinity, audioRetryShown = false;
const inferenceSamples = [];
let lastHandAction = 'Waiting for open hands';
let previewFeedback = 'Waiting for a pinch';
let rawLandmarks = false;
let synthetic = false;
let guide = null, captureHandLog = false;
const handLog = [];
const handLogLimit = 360;
const diagnosing = () => dbg || captureHandLog;
const pointData = point => point ? [Math.round(point.x * 10) / 10, Math.round(point.y * 10) / 10] : null;

function logHandEvent(type, fields) {
  if (handLog.length === handLogLimit) handLog.shift();
  handLog.push({ t: Math.round(performance.now()), type, source: synthetic ? 'synthetic' : camOn ? 'camera' : 'unavailable', ...fields });
}

function traceCrossing(track, string, crossing, reason) {
  if (!diagnosing()) return;
  logHandEvent('crossing', { hand: track.id, generation: track.generation, finger: 8, string: string.id,
    sampleMs: track.lastSeen, intervalMs: crossing.elapsed ?? null, speed: crossing.speed ?? null,
    crossingSpeed: crossing.velocity ?? null,
    movement: crossing.movement ?? null, distance: crossing.distance, intersection: crossing.intersection ?? false,
    u: crossing.hit?.u ?? null, from: pointData(crossing.from), to: pointData(track.raw[8]),
    a: pointData(string.a), b: pointData(string.b), reason });
}

function diagnosticReport() {
  return {
    version: 1, viewport: [W, H], backingStore: [stage.width, stage.height],
    intrinsicVideo: camOn ? [cam.videoWidth, cam.videoHeight] : null, crop: { ...cover },
    settings: { sensitivity: set.sensitivity, smoothing: set.smoothing, pluckSpeed: set.pluckSpeed },
    events: handLog.slice()
  };
}

function exportHandDiagnostics() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(diagnosticReport(), null, 2)], { type: 'application/json' }));
  link.download = 'airstrings-hand-diagnostics.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}

function processDetection(result, now, injected = false) {
  if (injected && !synthetic && !camOn) setStatus('Synthetic landmarks', 'busy');
  synthetic = injected;
  tracker.update(result, now, cover, set);
  collectCalibration(now);
  updateGuide(now);
  if (diagnosing()) {
    const poses = [...hands.values()].filter(track => track.visible);
    logHandEvent('tracking', { sampleMs: now, count: tracker.detected, reason: tracker.reason,
      stage: [W, H, DPR], crop: [cover.x, cover.y, cover.w, cover.h], mirror: cover.mirrored,
      renderFps: fps, detectionFps: synthetic ? null : inferenceFps, inferenceMs: synthetic ? null : detMs,
      hands: poses.map(track => ({ hand: track.id, generation: track.generation,
        handednessScore: track.handedScore ?? null, pinch: track.ratio, eligible: track.precise && track.neutral,
        rawThumb: pointData(track.raw[4]), rawIndex: pointData(track.raw[8]),
        filteredThumb: track.precise ? pointData(track.lm[4]) : null,
        filteredIndex: track.precise ? pointData(track.lm[8]) : null })),
      unassigned: tracker.overlappingPoses.map(pose => ({ handednessScore: pose.handedScore ?? null,
        rawThumb: pointData(pose.raw[4]), rawIndex: pointData(pose.raw[8]) })) });
  }
}

const cameraCheck = $('#cameraCheck');
const lightingCanvas = document.createElement('canvas');
lightingCanvas.width = 24;
lightingCanvas.height = 16;
const lightingContext = lightingCanvas.getContext('2d', { willReadFrequently: true });
let nextLighting = 0, lightStatus = '', calibration = null, openSample = null;
function refreshCover() {
  cover = { ...cameraCover(W, H, cameraWidth, cameraHeight), mirrored: set.mirror };
}
function monitorCamera(now) {
  if ((!guide && (!cameraCheck.closest('details').open || $('#panel').hidden)) || now < nextLighting) return;
  nextLighting = now + 400;
  if (camOn && cam.readyState >= 2 && lightingContext) {
    lightingContext.drawImage(cam, 0, 0, 24, 16);
    lightStatus = frameLighting(lightingContext.getImageData(0, 0, 24, 16).data);
  }
  if (!camOn && !synthetic) {
    cameraCheck.textContent = 'Turn on the camera to check lighting and framing.';
    return;
  }
  const visible = [...hands.values()].filter(track => track.visible);
  const usable = visible.filter(track => track.neutral && track.precise).length;
  const clipped = visible.some(track => track.raw.some(p => p.x < 12 || p.x > W - 12 || p.y < 12 || p.y > H - 12));
  const text = synthetic ? 'Synthetic landmarks.' : `${cameraWidth}×${cameraHeight} · ${lightStatus}`;
  cameraCheck.textContent = `${text} ${clipped ? 'Move hands toward the center.' : `${usable} of ${visible.length} hands ready.`}`;
}

const guideInstructions = {
  open: '1 of 5 · Show both open hands, with fingers inside the stage.',
  pinch: '2 of 5 · Touch thumb and index together on both hands. Hold briefly.',
  release: '3 of 5 · Release both pinches and hold your fingers apart.',
  move: '4 of 5 · Move both open hands across the stage. Keep fingertips in view.',
  practice: '5 of 5 · Sweep the practice string twice, including one slow pass.'
};

function guideStep(phase) {
  Object.assign(guide, { phase, last: -Infinity, samples: [], origins: new Map(), moved: new Set() });
  if (phase === 'open') guide.threshold = null;
  $('#guidedStatus').textContent = guideInstructions[phase];
  hintTimer = -Infinity;
  logHandEvent('calibration', { phase });
}

function startGuidedHands() {
  if (guide) return finishGuide('Guided test stopped. Export diagnostics to review the last attempts.');
  if ((!camOn && !synthetic) || calibration || handsPaused) {
    $('#guidedStatus').textContent = 'Start the camera and resume hand input before beginning.';
    return;
  }
  cancelHandActions();
  handLog.length = 0;
  captureHandLog = true;
  guide = { speeds: [], ids: null, practice: null };
  $('#guidedHands').textContent = 'Stop guided test';
  guideStep('open');
  toggleSettings(false);
}

function finishGuide(message) {
  if (!guide) return;
  logHandEvent('calibration', { phase: guide.phase, reason: message });
  guide = null;
  captureHandLog = false;
  $('#guidedHands').textContent = 'Guided live test';
  $('#guidedStatus').textContent = message;
  flashHint(message, 5000);
}

function updateGuide(now) {
  if (!guide || guide.phase === 'complete') return;
  const tracks = [...hands.values()].filter(track => track.visible && track.precise);
  if (guide.phase === 'practice') {
    guide.warning = tracks.some(track => track.neutral && !track.pinch) ? ''
      : lightStatus && !lightStatus.includes('usable') ? lightStatus : 'Show an open index finger to resume the practice sweep.';
    return;
  }
  const framed = tracks.length === 2 && tracks.every(track => [0, 4, 8].every(index => {
    const { x, y } = track.raw[index];
    return x >= 8 && x <= W - 8 && y >= 8 && y <= H - 8;
  }));
  guide.warning = framed ? '' : lightStatus && !lightStatus.includes('usable') ? lightStatus : 'Keep both hands inside the visible stage.';
  if (!framed || now - guide.last > 180) {
    guide.samples.length = 0;
    guide.origins.clear();
    guide.moved.clear();
  }
  if (!framed) return;
  const ids = tracks.map(track => track.id + ':' + track.generation).sort().join(',');
  if (guide.phase !== 'open' && guide.ids !== ids) {
    guideStep('open');
    guide.warning = 'Tracking changed. Show both open hands again.';
    return;
  }
  guide.last = now;
  const ratios = tracks.map(track => track.ratio);
  if (guide.phase === 'move') {
    if (tracks.some(track => track.fistCandidate || track.ratio < guide.threshold + .14)) {
      guide.warning = 'Keep your thumb and index apart while moving both hands.';
      return;
    }
    for (const track of tracks) {
      const p = track.raw[8];
      if (!guide.origins.has(track.id)) guide.origins.set(track.id, p);
      if (dist(guide.origins.get(track.id), p) >= .12 * Math.min(W, H)) guide.moved.add(track.id);
    }
    if (guide.moved.size !== 2) return;
    guide.practice = mk({ x: W * .18, y: H * .53 }, { x: W * .82, y: H * .53 }, 1);
    guide.practice.alpha = 1;
    guideStep('practice');
    return;
  }
  const value = guide.phase === 'pinch' ? Math.max(...ratios) : Math.min(...ratios);
  const valid = guide.phase === 'pinch' ? value <= .36 && tracks.every(track => !track.fist)
    : value >= (guide.threshold ?? set.sensitivity) + .14 && tracks.every(track => !track.fist);
  if (!valid) { guide.samples.length = 0; return; }
  guide.samples.push(value);
  if (guide.samples.length < 6) return;
  if (guide.phase === 'open') {
    guide.ids = ids;
    guide.open = guide.samples;
    guideStep('pinch');
  } else if (guide.phase === 'pinch') {
    guide.threshold = calibratePinch(guide.open, guide.samples);
    if (guide.threshold === null) {
      guideStep('open');
      guide.warning = 'Open and pinched poses were too similar. Face your palms toward the camera.';
    } else guideStep('release');
  } else guideStep('move');
}

function completePractice(speed) {
  if (speed < 70) return;
  guide.speeds.push(speed);
  const pluckSpeed = calibrateMovement(guide.speeds, set.pluckSpeed);
  if (pluckSpeed === null) {
    $('#guidedStatus').textContent = 'One crossing accepted. Sweep through the string again.';
    hintTimer = -Infinity;
    return;
  }
  set.sensitivity = Math.round(guide.threshold * 100) / 100;
  set.pluckSpeed = pluckSpeed;
  $('#sPinch').value = set.sensitivity;
  $('#sPluck').value = pluckSpeed;
  save();
  // Leave the practice string active long enough to draw the final scheduled note.
  guide.phase = 'complete';
  const completed = guide;
  setTimeout(() => {
    if (guide === completed) finishGuide('Calibration saved. Open Hand calibration to export diagnostics.');
  }, 550);
}
function collectCalibration(now) {
  if (!calibration) return;
  const visible = [...hands.values()].filter(track => track.visible && track.precise);
  if (visible.length !== 1) return;
  const track = visible[0];
  if (calibration.id !== null && (calibration.id !== track.id ||
      calibration.generation !== track.generation || now - calibration.last > 150)) {
    calibration.samples.length = 0;
  }
  calibration.id = track.id;
  calibration.generation = track.generation;
  calibration.last = now;
  calibration.samples.push(track.ratio);
}
async function samplePose(kind) {
  if (!camOn && !synthetic) { $('#calibrationStatus').textContent = 'Start the camera before sampling.'; return; }
  if (calibration || (kind === 'pinch' && !openSample)) return;
  const status = $('#calibrationStatus'), open = $('#sampleOpen'), pinch = $('#samplePinch');
  open.disabled = pinch.disabled = true;
  calibration = { id: null, generation: null, last: 0, samples: [] };
  status.textContent = kind === 'open' ? 'Hold one hand open…' : 'Hold a relaxed thumb and index pinch…';
  await new Promise(resolve => setTimeout(resolve, 900));
  const { samples, last } = calibration;
  calibration = null;
  open.disabled = false;
  if (samples.length < 6 || performance.now() - last > 180) {
    status.textContent = 'Hold one visible hand still for a full sample, then retry.';
    pinch.disabled = !openSample;
  } else if (kind === 'open') {
    openSample = samples;
    pinch.disabled = false;
    status.textContent = 'Open pose saved. Bring thumb and index together and sample pinch.';
  } else {
    const sensitivity = calibratePinch(openSample, samples);
    pinch.disabled = false;
    if (sensitivity === null) {
      status.textContent = 'Could not separate open and pinch poses. Face the palm toward the camera, then resample.';
    } else {
      set.sensitivity = Math.round(sensitivity * 100) / 100;
      $('#sPinch').value = set.sensitivity;
      status.textContent = `Pinch threshold set to ${set.sensitivity.toFixed(2)}. Open your hand before playing.`;
      save();
    }
  }
  tracker.clear();
}

function watchCameraFrames() {
  if (!cam.requestVideoFrameCallback) return;
  videoCallback = cam.requestVideoFrameCallback((_now, metadata) => {
    videoFrame = { id: metadata.presentedFrames, time: metadata.presentationTime ?? _now };
    if (camOn) watchCameraFrames();
  });
}

function setStatus(text, state) {
  $('#statusTxt').textContent = text;
  $('#status').className = 'chip' + (state ? ' ' + state : '');
}

async function startCamera() {
  if (cameraOpening || camOn) return false;
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('No camera API here. Pointer mode');
    return false;
  }
  setStatus('Starting camera…', 'busy');
  cameraOpening = true;
  const request = ++cameraRequest;
  try {
    const incoming = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false
    });
    if (request !== cameraRequest) {
      incoming.getTracks().forEach(track => track.stop());
      return false;
    }
    stream = incoming;
    cam.srcObject = stream;
    cam.muted = true;
    await cam.play();
    if (request !== cameraRequest) return false;
    camOn = true;
    tracker.clear();
    synthetic = false;
    watchCameraFrames();
    $('#bCam').setAttribute('aria-pressed', 'true');
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (request === cameraRequest) stopCamera();
    }, { once: true });
    void loadModel(request);
    return true;
  } catch (error) {
    if (request !== cameraRequest) return false;
    stopCamera();
    const blocked = error.name === 'NotAllowedError' || error.name === 'SecurityError';
    const reason = blocked ? 'Camera blocked. Pointer mode' : 'Camera unavailable. Pointer mode';
    setStatus(reason);
    $('#introNote').textContent = reason + '. Mouse and touch still work.';
    flashHint(reason, 5000);
    return false;
  } finally {
    if (request === cameraRequest) cameraOpening = false;
  }
}

function stopCamera() {
  cameraRequest++;
  cameraOpening = camOn = false;
  cancelHandActions();
  finishGuide('Camera stopped. Start it again to resume calibration.');
  if (videoCallback !== null) cam.cancelVideoFrameCallback?.(videoCallback);
  videoCallback = videoFrame = null;
  lastVT = -1;
  lastMediaTime = -1;
  lastDetectionAt = -Infinity;
  observedFrameAt = -Infinity;
  inferenceSamples.length = 0;
  lastInferMs = detMs = inferenceFps = 0;
  stream?.getTracks().forEach(track => track.stop());
  stream = cam.srcObject = null;
  $('#bCam').setAttribute('aria-pressed', 'false');
  setStatus('Pointer mode');
}

async function loadModel(request) {
  setStatus('Loading hand model…', 'busy');
  try {
    if (!landmarker) {
      modelLoading ??= (async () => {
        const base = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + CFG.mpVersion;
        const { FilesetResolver, HandLandmarker } = await import(base + '/vision_bundle.mjs');
        const fileset = await FilesetResolver.forVisionTasks(base + '/wasm');
        const options = delegate => ({
          baseOptions: {
            modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
            delegate
          },
          runningMode: 'VIDEO', numHands: 2,
          minHandDetectionConfidence: .5, minHandPresenceConfidence: .5, minTrackingConfidence: .5
        });
        try {
          return await HandLandmarker.createFromOptions(fileset, options('GPU'));
        } catch {
          return await HandLandmarker.createFromOptions(fileset, options('CPU'));
        }
      })().finally(() => { modelLoading = null; });
      landmarker = await modelLoading;
    }
    if (request === cameraRequest) {
      detErrors = 0;
      setStatus('Hands: 0', 'on');
    }
  } catch {
    if (request !== cameraRequest) return;
    stopCamera();
    setStatus('Hand model failed. Pointer mode');
    flashHint('Could not load the hand-tracking model. Camera stopped. Mouse and touch still work.', 6000);
  }
}

function trackFrame(now) {
  if (!camOn || cam.readyState < 2 || !cam.videoWidth || !cam.videoHeight) return;
  if (cameraWidth !== cam.videoWidth || cameraHeight !== cam.videoHeight) {
    cameraWidth = cam.videoWidth;
    cameraHeight = cam.videoHeight;
    refreshCover();
    cancelHandActions();
  }
  if (!landmarker) return;
  const interval = Math.min(65, detMs * 1.4);
  const frame = videoFrame && now - videoFrame.time < 160 ? videoFrame : null;
  if ((frame ? frame.id === lastVT : cam.currentTime === lastMediaTime) || now - lastInferMs < interval) return;
  lastInferMs = now;
  if (frame) lastVT = frame.id;
  lastMediaTime = cam.currentTime;
  try {
    const started = performance.now();
    if (cameraFrame.width !== cameraWidth || cameraFrame.height !== cameraHeight) {
      cameraFrame.width = cameraWidth;
      cameraFrame.height = cameraHeight;
    }
    cameraFrameContext.drawImage(cam, 0, 0, cameraWidth, cameraHeight);
    // The MediaPipe instance outlives camera restarts, so keep its timestamp monotonic.
    const result = landmarker.detectForVideo(cameraFrame, now);
    detMs = performance.now() - started;
    if (now - lastDetectionAt >= 500) inferenceSamples.length = 0;
    inferenceSamples.push(now);
    while (now - inferenceSamples[0] > 1000) inferenceSamples.shift();
    inferenceFps = inferenceSamples.length > 1
      ? (inferenceSamples.length - 1) * 1000 / (now - inferenceSamples[0]) : 0;
    lastDetectionAt = now;
    observedFrameAt = now;
    processDetection(result, now);
    detErrors = 0;
  } catch {
    observedFrameAt = -Infinity;
    processDetection({}, now);
    if (++detErrors > 8) {
      const failedModel = landmarker;
      landmarker = null;
      stopCamera();
      setStatus('Hand tracking stopped. Pointer mode');
      flashHint('Hand tracking stopped. Restart the camera to try again.', 6000);
      try { failedModel.close(); } catch { /* The delegate may already have failed. */ }
    }
  }
}

/* ============================== gestures ============================== */
const act = new Map(), ptrs = new Map(), handCooldowns = new Map();
let handPreview = null, pointerDraw = null, hoverGrip = null, selection = null;
function segPt(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  const u = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return { d: Math.hypot(p.x - (a.x + dx * u), p.y - (a.y + dy * u)), u };
}
function nearestString(p, maxD) {
  let best = null;
  for (const s of strings) {
    if (s.dying) continue;
    const { d, u } = segPt(p, s.a, s.b);
    if (d < maxD && (!best || d < best.d)) best = { s, d, u };
  }
  return best;
}
function hitTest(p, radius) {
  let best = null;
  for (const s of strings) {
    if (s.dying) continue;
    for (const which of ['a', 'b']) {
      const d = dist(p, s[which]);
      if (d < radius.node && (!best || d < best.d)) best = { s, which, d };
    }
  }
  if (best) return best;
  const hit = nearestString(p, radius.body);
  return hit && hit.u > .04 && hit.u < .96 ? { s: hit.s, which: 'body' } : null;
}
const inScreen = p => ({ x: clamp(p.x, 0, W), y: clamp(p.y, 0, H) });
function removeString(s) {
  if (s.dying) return;
  pushUndo();
  s.dying = true;
  burst((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2, 22, 0, -1, pal()[s.ci % pal().length]);
  save();
}
function beginGrip(point, radius) {
  const hit = hitTest(point, radius);
  if (!hit) return null;
  if (pointerDraw?.grab?.s === hit.s || [...act.values()].some(state => state.grab?.s === hit.s)) return null;
  hit.s.flash = Math.max(hit.s.flash, .6);
  return { ...hit, origin: point, a: hit.s.a, b: hit.s.b, moved: false };
}
function moveGrip(point, grip) {
  const { s, which, origin, a, b } = grip;
  if (s.dying || !strings.includes(s)) return;
  const dx = point.x - origin.x, dy = point.y - origin.y;
  if (!grip.moved) {
    if (Math.hypot(dx, dy) < 2) return;
    pushUndo();
    grip.moved = true;
  }
  if (which === 'body') {
    const x = clamp(dx, -Math.min(a.x, b.x), W - Math.max(a.x, b.x));
    const y = clamp(dy, -Math.min(a.y, b.y), H - Math.max(a.y, b.y));
    s.a = { x: a.x + x, y: a.y + y };
    s.b = { x: b.x + x, y: b.y + y };
  } else {
    const p = inScreen({ x: grip[which].x + dx, y: grip[which].y + dy });
    if (dist(p, s[which === 'a' ? 'b' : 'a']) >= MIN_LENGTH) s[which] = p;
  }
}
function endGrip(st) {
  if (st.grab?.moved) {
    st.grab.s.flash = Math.max(st.grab.s.flash, .35);
    save();
  }
  st.grab = null;
}
function commitCreate({ A, B }, previewNote = true) {
  A = inScreen(A);
  B = inScreen(B);
  if (dist(A, B) < MIN_LENGTH) {
    flashHint('Too short. Stretch the string further.', 2500);
    return 'Endpoints too close';
  }
  if (strings.some(s => !s.dying &&
      Math.min(dist(s.a, A) + dist(s.b, B), dist(s.a, B) + dist(s.b, A)) < 42)) {
    flashHint('A string is already here. Stretch somewhere clear.', 2200);
    return 'Duplicate string';
  }
  if (live().length >= CFG.maxStrings) {
    flashHint('Stage full. Remove a string to make room.', 2800);
    return 'Stage full';
  }
  pushUndo();
  const s = mk(A, B);
  s.flash = .7;
  strings.push(s);
  made++;
  if (lessonStep === 'place') setLesson('done');
  if (!reducedMotion.matches && quality.dust) {
    const length = lenOf(s), col = pal()[s.ci % pal().length];
    burst(A.x, A.y, 7, (B.x - A.x) / length, (B.y - A.y) / length, col);
    burst(B.x, B.y, 7, (A.x - B.x) / length, (A.y - B.y) / length, col);
  }
  save();
  if (previewNote) pluckString(s, .5, .4);
}
function strum(previous, current, seconds, finger, radius, cooldowns, now) {
  const speed = dist(previous, current) / seconds;
  if (speed < radius.minSpd) return false;
  if (cooldowns.size > 96) {
    for (const [key, time] of cooldowns) if (now - time > radius.cooldown) cooldowns.delete(key);
  }
  let sounded = false;
  for (const s of strings) {
    if (s.dying) continue;
    const hit = pluckCrossing(previous, current, s.a, s.b);
    if (!hit || !allowPluck(cooldowns, finger, s.id, now, radius.cooldown)) continue;
    pluckString(s, hit.u, clamp(speed / 1400, .09, 1));
    sounded = true;
  }
  return sounded;
}

function handStrum(actor, movingStrings) {
  const { tr, st } = actor;
  const deadZone = clamp(tr.size * .085, 5, 12);
  let sounded = false, closest = null;
  for (const s of guide?.practice ? [guide.practice] : strings) {
    if (s.dying) continue;
    if (movingStrings.has(s)) {
      st.contacts.delete(s.id);
      if (diagnosing()) logHandEvent('blocked', { hand: tr.id, string: s.id, reason: 'String being grabbed' });
      continue;
    }
    const sampleAt = tr.lastSeen;
    const crossing = handCrossing(st.contacts, s.id, tr.raw[8], s.a, s.b, sampleAt, deadZone, guide ? 70 : set.pluckSpeed);
    if (diagnosing() && (crossing.intersection || !closest || Math.abs(crossing.distance) < Math.abs(closest.crossing.distance))) {
      closest = { s, crossing };
    }
    if (!crossing.hit) {
      if (!sounded) lastHandAction = crossing.reason;
      continue;
    }
    const finger = tr.id + ':8';
    if (!allowPluck(handCooldowns, finger, s.id, tr.lastSeen, 95)) {
      lastHandAction = 'Repeat inside finger and string cooldown';
      traceCrossing(tr, s, crossing, lastHandAction);
      continue;
    }
    traceCrossing(tr, s, crossing, 'Intersection accepted');
    const traceNote = diagnosing();
    pluckString(s, crossing.hit.u, clamp(crossing.velocity / 1500, .12, .93), { onSchedule: (start, frequency) => {
      if (traceNote) logHandEvent('note', { hand: tr.id, string: s.id, frequency, scheduled: start !== null,
        leadMs: start === null ? null : start - sampleAt });
      if (start !== null && s === guide?.practice) completePractice(crossing.velocity);
    } });
    sounded = true;
    lastHandAction = 'Index crossed string ' + s.id;
  }
  if (!sounded && closest && !closest.crossing.hit) traceCrossing(tr, closest.s, closest.crossing, closest.crossing.reason);
  if (st.contacts.size > CFG.maxStrings) {
    for (const id of st.contacts.keys()) {
      if (!strings.some(s => s.id === id && !s.dying)) st.contacts.delete(id);
    }
  }
  return sounded;
}

function updateHands(now) {
  const actors = [], present = new Set();
  const blocked = handsPaused ? 'Hand input paused' : comparing || calibration || clearDialog.open ||
    (guide && !guide.practice) ? 'Hand input busy' : '';
  for (const tr of hands.values()) {
    if (!tr.visible || !tr.neutral || !tr.precise || blocked) {
      if (diagnosing() && tr.visible && tr.loggedAt !== tr.lastSeen) {
        tr.loggedAt = tr.lastSeen;
        logHandEvent('blocked', { hand: tr.id, reason: blocked || (!tr.precise ? 'Pose continuity rejected' : 'Waiting for open hand') });
      }
      continue;
    }
    const id = tr.id + ':' + tr.generation;
    present.add(id);
    let st = act.get(id);
    if (!st) {
      st = { phase: Gesture.IDLE, pinch: false, grab: null, hold: null, deleteLatched: false, contacts: new Map() };
      act.set(id, st);
    }
    if (!tr.pinch && st.pinch && st.grab) endGrip(st);
    actors.push({ id, tr, st, pt: tr.pinchPt, pinch: tr.pinch, opening: tr.opening,
      justPinched: !guide && tr.pinch && !st.pinch, released: st.pinch && !tr.pinch, palm: tr.palm });
    st.pinch = tr.pinch;
  }
  for (const [id, st] of act) {
    if (present.has(id)) continue;
    endGrip(st);
    st.contacts.clear();
    if (!blocked && handPreview?.ids.includes(id)) continue;
    act.delete(id);
  }
  const newPinches = actors.filter(actor => actor.justPinched);
  // Pair with an existing free endpoint before a new pinch can grab a string.
  const creating = newPinches.length === 2 || actors.some(actor =>
    !actor.justPinched && actor.pinch && actor.st.phase === Gesture.FIRST_PINCH &&
    now - actor.st.pinchAt <= ENDPOINT_WINDOW_MS);
  for (const { tr, st } of newPinches) {
    const radius = { node: clamp(tr.size * .31, 16, 34), body: clamp(tr.size * .17, 9, 21) };
    st.grab = creating ? null : beginGrip(tr.pinchPt, radius);
    st.pinchAt = tr.lastSeen;
    st.phase = st.grab ? (st.grab.which === 'body' ? Gesture.GRAB_BODY : Gesture.GRAB_NODE) : Gesture.FIRST_PINCH;
  }
  for (const { tr, st } of actors) {
    if (tr.pinch && st.grab && tr.fresh && !tr.opening) moveGrip(tr.pinchPt, st.grab);
  }
  const result = advanceHandPreview(handPreview, actors, now, blocked);
  handPreview = result.preview ?? null;
  if (result.commit) {
    const rejection = commitCreate(result.commit, false);
    previewFeedback = rejection || 'String created';
    if (!rejection) flashHint(previewFeedback, 1300);
  } else if (result.reason) {
    previewFeedback = result.reason;
    flashHint('String cancelled. ' + result.reason + '.', 2100);
  } else if (handPreview) {
    previewFeedback = ({
      [Gesture.TRACKING_GAP]: 'Hold both pinches. Recovering endpoints',
      [Gesture.COMMIT_PENDING]: 'Release detected. Confirming',
      [Gesture.TWO_HAND_PREVIEW]: handPreview.armed ? 'Both endpoints acquired. Release to place' : 'Second endpoint acquired. Stretch'
    })[handPreview.phase];
  } else {
    const first = actors.find(actor => actor.pinch && actor.st.phase === Gesture.FIRST_PINCH);
    if (first) previewFeedback = now - first.st.pinchAt <= ENDPOINT_WINDOW_MS
      ? 'First endpoint acquired. Pinch the other hand' : 'Other endpoint timed out. Release and pinch again';
  }
  if (result.settled) {
    for (const actor of actors) {
      if (result.settled.includes(actor.id)) actor.st.phase = Gesture.COMMIT_PENDING;
    }
  }
  if (!actors.length) lastHandAction = handsPaused ? 'Hand input paused' : 'Waiting for a stable, open hand';
  const movingStrings = new Set(actors.map(actor => actor.st.grab?.s));
  movingStrings.add(pointerDraw?.grab?.s);
  for (const actor of actors) {
    const { tr, st, released } = actor;
    const sampled = st.sampleAt !== tr.lastSeen;
    st.sampleAt = tr.lastSeen;
    if (tr.pinch || tr.closing || tr.fistCandidate || released) st.contacts.clear();
    if (tr.pinch || tr.closing || released) {
      lastHandAction = 'Pinch or release suppressed';
      if (sampled && diagnosing()) logHandEvent('blocked', { hand: tr.id, reason: lastHandAction });
      st.hold = null;
      st.deleteLatched = false;
      continue;
    }
    if (!tr.fistCandidate) st.deleteLatched = false;
    const target = !guide && tr.fist && !st.deleteLatched ? nearestString(tr.palm, clamp(.58 * tr.size, 24, 54))?.s : null;
    if (tr.fresh || !target) st.hold = advanceDelete(st.hold, target?.id, tr.lastSeen, CFG.fistHoldMs);
    actor.fistProg = st.hold?.progress ?? 0;
    if (target && actor.fistProg >= 1) {
      removeString(target);
      st.hold = null;
      st.deleteLatched = true;
    }
    st.phase = target ? Gesture.DELETE_CONFIRM : Gesture.IDLE;
    if (tr.fistCandidate) {
      lastHandAction = 'Fist suppressed';
      if (sampled && diagnosing()) logHandEvent('blocked', { hand: tr.id, reason: lastHandAction });
    } else if (sampled && (!guide || guide.phase === 'practice')) {
      if (!tr.fresh) st.contacts.clear();
      if (handStrum(actor, movingStrings)) st.phase = Gesture.STRUM;
    }
  }
  for (const track of hands.values()) track.fresh = false;
  if (handCooldowns.size > CFG.maxStrings) {
    for (const [id, at] of handCooldowns) if (now - at > 150) handCooldowns.delete(id);
  }
  return actors;
}

/* Pointer draw has its own session, with release and cancellation handled in
   event order. A short touch can start and finish between animation frames. */
function pointerState(event) {
  let pointer = ptrs.get(event.pointerId);
  if (!pointer) {
    pointer = { x: event.clientX, y: event.clientY, at: event.timeStamp, type: event.pointerType, down: false, cooldowns: new Map() };
    ptrs.set(event.pointerId, pointer);
  }
  return pointer;
}
stage.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  stage.dataset.input = 'pointer';
  const pointer = pointerState(event);
  const point = { x: event.clientX, y: event.clientY };
  const interaction = pointer.type === 'mouse' ? 'draw' : mode;
  Object.assign(pointer, point, { down: true, at: event.timeStamp, interaction });
  try { stage.setPointerCapture(event.pointerId); } catch { /* An ended pointer no longer supports capture. */ }
  if (Audio.context?.state !== 'running') void startAudio();
  if (interaction !== 'draw' || pointerDraw) return;
  const grab = event.altKey && pointer.type === 'mouse' ? null : beginGrip(point, pointer.type === 'mouse' ? R_MOUSE : R_TOUCH);
  selection = grab ? { id: grab.s.id, which: grab.which } : null;
  hoverGrip = null;
  pointerDraw = { id: event.pointerId, grab, A: point, B: point, heldSince: performance.now(), deleted: false };
});
function movePointer(event, pointer) {
  const point = { x: event.clientX, y: event.clientY };
  const session = pointerDraw?.id === event.pointerId ? pointerDraw : null;
  if (pointer.type === 'mouse' && !pointer.down) hoverGrip = event.altKey ? null : hitTest(point, R_MOUSE);
  if (session && !session.deleted) {
    session.B = point;
    if (session.grab) moveGrip(point, session.grab);
  }
  if ((!pointer.down && pointer.type === 'mouse') || (pointer.down && pointer.interaction === 'pluck')) {
    const seconds = clamp((event.timeStamp - pointer.at) / 1000, .006, .15);
    strum(pointer, point, seconds, 8, pointer.type === 'mouse' ? R_MOUSE : R_TOUCH, pointer.cooldowns, performance.now());
  }
  Object.assign(pointer, point, { at: event.timeStamp });
}
stage.addEventListener('pointermove', event => {
  const pointer = ptrs.get(event.pointerId) || (event.pointerType === 'mouse' ? pointerState(event) : null);
  if (!pointer) return;
  const samples = event.getCoalescedEvents?.();
  for (const sample of samples?.length ? samples : [event]) movePointer(sample, pointer);
});
function finishPointer(event, commit) {
  const pointer = ptrs.get(event.pointerId);
  if (!pointer?.down) return;
  if (commit) movePointer(event, pointer);
  pointer.down = false;
  if (pointerDraw?.id === event.pointerId) {
    const session = pointerDraw;
    pointerDraw = null;
    if (session.grab) endGrip(session);
    else if (commit && dist(session.A, session.B) >= 8) commitCreate(session);
  }
  if (pointer.type !== 'mouse') ptrs.delete(event.pointerId);
}
// The final release can arrive after implicit capture loss or over a control.
addEventListener('pointerup', event => finishPointer(event, true));
addEventListener('pointercancel', event => finishPointer(event, false));
addEventListener('blur', () => {
  if (pointerDraw?.grab) endGrip(pointerDraw);
  pointerDraw = null;
  ptrs.clear();
  hoverGrip = null;
});
stage.addEventListener('pointerleave', event => {
  if (event.pointerType === 'mouse') hoverGrip = null;
  if (!ptrs.get(event.pointerId)?.down) ptrs.delete(event.pointerId);
});
stage.addEventListener('contextmenu', event => {
  event.preventDefault();
  if (event.pointerType === 'touch' || event.sourceCapabilities?.firesTouchEvents) return;
  const hit = nearestString({ x: event.clientX, y: event.clientY }, 26);
  if (hit) removeString(hit.s);
});
function updateTouchHold(now) {
  const session = pointerDraw;
  if (!session?.grab || session.deleted || session.grab.moved || ptrs.get(session.id)?.type === 'mouse') return;
  if (now - session.heldSince >= CFG.fistHoldMs) {
    removeString(session.grab.s);
    session.deleted = true;
  }
}

/* ============================== update ============================== */
function update(dt, T) {
  effects.step(dt, T, quality.particles, reducedMotion.matches);
  for (const s of guide?.practice ? [...strings, guide.practice] : strings) {
    s.alpha = reducedMotion.matches ? (s.dying ? 0 : 1) : clamp(s.alpha + (s.dying ? -dt * 3 : dt * 4), 0, 1);
    s.flash = Math.max(0, s.flash - dt * 2.5);
    let kept = 0;
    s.amp = 0;
    for (const p of s.plucks) {
      const amplitude = strikeEnergy(p, T);
      if (amplitude <= .35 || reducedMotion.matches) continue;
      s.amp += amplitude;
      s.plucks[kept++] = p;
    }
    s.plucks.length = kept;
  }
  strings = strings.filter(s => !(s.dying && s.alpha <= 0));
  for (let i = labels.length - 1; i >= 0; i--) if (T - labels[i].t0 > 1) labels.splice(i, 1);
}

/* ============================== render ============================== */
function line(a, b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
function drawTicks(a, b, L, ux, uy, nx, ny, alpha) {
  ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.lineWidth = 1;
  ctx.stroke(tickPath(a, L, ux, uy, nx, ny));
}
function tickPath(a, L, ux, uy, nx, ny) {
  const path = new Path2D();
  for (let i = 1, d = CFG.tickGap; d < L - 4; i++, d = i * CFG.tickGap) {
    const h = i % 5 === 0 ? 6 : 3, x = a.x + ux * d, y = a.y + uy * d;
    path.moveTo(x - nx * h, y - ny * h); path.lineTo(x + nx * h, y + ny * h);
  }
  return path;
}
function drawNode(p, nx, ny, col, hot, strength = 1) {
  ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.5;
  line({ x: p.x - nx * 8, y: p.y - ny * 8 }, { x: p.x + nx * 8, y: p.y + ny * 8 });
  ctx.beginPath(); ctx.arc(p.x, p.y, CFG.nodeR, 0, TAU); ctx.fillStyle = rgba(col, .85); ctx.fill(); ctx.stroke();
  if (hot) { ctx.beginPath(); ctx.arc(p.x, p.y, CFG.nodeR + 5, 0, TAU); ctx.strokeStyle = rgba('#ff9d42', strength); ctx.lineWidth = 1.5; ctx.stroke(); }
}
const basisBySegments = new Map();
const coefficients = new Float64Array(5);
const ghostOffsets = [.07, .052, .034, .017];

function wavePath(s, T, basis, segments, nx, ny, length) {
  waveCoefficients(s.plucks, T, coefficients);
  const upper = Math.abs(coefficients[1]) + Math.abs(coefficients[2]) + Math.abs(coefficients[3]) + Math.abs(coefficients[4]);
  const scale = Math.min(1, length * .19 / Math.max(upper, 1));
  for (let k = 1; k <= 4; k++) coefficients[k] *= scale;
  ctx.beginPath();
  ctx.moveTo(s.a.x, s.a.y);
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
  for (let i = 1; i < segments; i++) {
    const y = coefficients[1] * basis[1][i] + coefficients[2] * basis[2][i] +
      coefficients[3] * basis[3][i] + coefficients[4] * basis[4][i];
    const u = i / segments;
    ctx.lineTo(s.a.x + dx * u + nx * y, s.a.y + dy * u + ny * y);
  }
  ctx.lineTo(s.b.x, s.b.y);
}

function drawWave(s, T, col, L, nx, ny, crowded) {
  const segments = clamp(Math.ceil(L / 112) * 12, 36, crowded ? Math.min(48, quality.segments) : quality.segments);
  let basis = basisBySegments.get(segments);
  if (!basis) {
    basis = Array.from({ length: 5 }, (_, k) =>
      Float64Array.from({ length: segments }, (_, i) => Math.sin(k * Math.PI * i / segments)));
    basisBySegments.set(segments, basis);
  }
  ctx.globalCompositeOperation = 'lighter'; ctx.lineJoin = 'round';
  for (let i = crowded ? 3 : 4 - quality.trails; i < 4; i++) {
    ctx.strokeStyle = rgba(col, .1 + i * .06); ctx.lineWidth = 1.4;
    wavePath(s, T - ghostOffsets[i], basis, segments, nx, ny, L);
    ctx.stroke();
  }
  wavePath(s, T, basis, segments, nx, ny, L);
  const glow = set.glow, k = clamp(s.amp / 20, .25, 1);
  if (quality.scattering && !crowded && glow) {
    ctx.strokeStyle = rgba(col, .055 * glow * k); ctx.lineWidth = 18; ctx.stroke();
  }
  if (!crowded && glow) {
    ctx.strokeStyle = rgba(col, .085 * glow * k); ctx.lineWidth = 15; ctx.stroke();
  }
  if (glow) {
    ctx.strokeStyle = rgba(col, (crowded ? .15 : .25) * glow * k); ctx.lineWidth = 6; ctx.stroke();
  }
  if (s.gradient?.a !== s.a || s.gradient?.b !== s.b || s.gradient?.col !== col) {
    const fill = ctx.createLinearGradient(s.a.x, s.a.y, s.b.x, s.b.y);
    fill.addColorStop(0, col); fill.addColorStop(.25, '#f0f4ff'); fill.addColorStop(.75, '#f0f4ff'); fill.addColorStop(1, col);
    s.gradient = { a: s.a, b: s.b, col, fill };
  }
  ctx.strokeStyle = s.gradient.fill; ctx.lineWidth = 1.8; ctx.stroke();
  const newest = s.plucks.at(-1), age = T - newest.t0;
  if (age < .44 && quality.trails > 1) {
    const front = energyFronts(newest.u, age);
    const strength = Math.min(1, newest.amp / 24) * (1 - age / .44);
    ctx.fillStyle = rgba(col, strength * .8);
    ctx.beginPath();
    for (const u of [front.left, front.right]) {
      const y = waveOffset(coefficients, u);
      const x = s.a.x + (s.b.x - s.a.x) * u + nx * y;
      const py = s.a.y + (s.b.y - s.a.y) * u + ny * y;
      ctx.moveTo(x + 4, py); ctx.arc(x, py, 4, 0, TAU);
    }
    ctx.fill();
    for (const [endpoint, energy] of [[s.a, front.leftEnd], [s.b, front.rightEnd]]) {
      if (!energy) continue;
      ctx.strokeStyle = rgba(col, energy * strength * .85);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(endpoint.x, endpoint.y, 10 + age * 20, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
}
function drawString(s, T, target, idleOpacity, crowded) {
  const L = lenOf(s) || 1, ux = (s.b.x - s.a.x) / L, uy = (s.b.y - s.a.y) / L, nx = -uy, ny = ux;
  const col = pal()[s.ci % pal().length], vib = s.plucks.length > 0;
  const pulse = vib ? Math.max(s.flash * 2, s.amp / (crowded ? 18 : 10)) : s.flash * 2;
  const prominence = target ? 1 : idleOpacity + (1 - idleOpacity) * Math.min(1, pulse);
  ctx.save(); ctx.globalAlpha = s.alpha * prominence; ctx.lineCap = 'round';
  if (!vib && (target || s.flash > .02)) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba(col, (.08 + s.flash * .23) * set.glow);
    ctx.lineWidth = 7; line(s.a, s.b);
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.strokeStyle = rgba('#e4edff', vib ? .15 : target ? .96 : .8); ctx.lineWidth = 1.25; line(s.a, s.b);
  if (target || (vib ? !crowded : idleOpacity > .67)) {
    if (s.ticks?.a !== s.a || s.ticks?.b !== s.b) s.ticks = { a: s.a, b: s.b, path: tickPath(s.a, L, ux, uy, nx, ny) };
    ctx.strokeStyle = rgba('#e4edff', vib ? .23 : target ? .75 : .52);
    ctx.lineWidth = 1; ctx.stroke(s.ticks.path);
  }
  if (vib) drawWave(s, T, col, L, nx, ny, crowded);
  drawNode(s.a, nx, ny, col, target === 'a' || target === 'body');
  drawNode(s.b, nx, ny, col, target === 'b' || target === 'body');
  ctx.restore();
}
function pill(x, y, txt) {
  ctx.font = '500 12px "IBM Plex Mono",ui-monospace,monospace'; const w = Math.min(W - 16, ctx.measureText(txt).width + 16);
  const px = clamp(x - w / 2, 8, W - w - 8), py = clamp(y, 8, H - 30);
  ctx.fillStyle = 'rgba(8,10,18,.82)'; ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(px, py, w, 22, 6) : ctx.rect(px, py, w, 22); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#e9edf7'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(txt, px + 8, py + 11, w - 16);
}
function stringInfo(a, b) { const L = dist(a, b), t = tune(L); return `${noteName(t.midi)} · ${Math.round(t.frequency)} Hz · ${Math.round(L)} px`; }
function drawHand(track, actor) {
  if (!track.visible || (!set.skeleton && !dbg && !actor)) return;
  ctx.save();
  ctx.globalAlpha = track.precise ? 1 : .65;
  if (set.skeleton || dbg) {
    const lm = dbg && rawLandmarks && track.precise ? track.lm : track.raw;
    const r = clamp(track.size * .035, 3, 6);
    ctx.lineCap = 'round'; ctx.strokeStyle = '#22c55e'; ctx.lineWidth = clamp(track.size * .025, 2, 4); ctx.beginPath();
    CONN.forEach(([i, j]) => { ctx.moveTo(lm[i].x, lm[i].y); ctx.lineTo(lm[j].x, lm[j].y); }); ctx.stroke();
    ctx.fillStyle = '#ef4444'; lm.forEach(p => { ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill(); });
    [4, 8].forEach(i => { ctx.beginPath(); ctx.arc(lm[i].x, lm[i].y, r + 4, 0, TAU); ctx.strokeStyle = actor?.pinch ? '#ff9d42' : '#ffffff'; ctx.lineWidth = 1.6; ctx.stroke(); });
  }
  if (dbg) {
    ctx.globalAlpha = 1;
    for (const index of [4, 8]) {
      const raw = track.raw[index];
      if (track.precise) {
        const filtered = track.lm[index];
        ctx.strokeStyle = '#ff4fd8'; ctx.lineWidth = 1;
        line(raw, filtered);
        ctx.beginPath(); ctx.arc(filtered.x, filtered.y, 9, 0, TAU); ctx.stroke();
      }
      ctx.fillStyle = '#38e8ff';
      ctx.beginPath(); ctx.arc(raw.x, raw.y, 3, 0, TAU); ctx.fill();
    }
  }
  if (actor?.pinch) { ctx.beginPath(); ctx.arc(actor.pt.x, actor.pt.y, 12, 0, TAU); ctx.strokeStyle = '#ff9d42'; ctx.lineWidth = 2; ctx.stroke(); }
  if (actor?.fistProg > .02) {
    ctx.beginPath(); ctx.arc(actor.palm.x, actor.palm.y, 30, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(actor.fistProg, 0, 1));
    ctx.strokeStyle = '#ff4fd8'; ctx.lineWidth = 4; ctx.stroke();
  }
  ctx.restore();
}
let fps = 0, dbg = false, droppedFrames = 0;
function drawDebug(actors) {
  const cameraInfo = synthetic ? 'Synthetic landmarks' : camOn ? `Video ${cameraWidth}×${cameraHeight}` : 'No live camera';
  const latency = Audio.context?.baseLatency;
  const lines = [
    `${cameraInfo} · Canvas ${W}×${H} @${DPR}×`,
    `Cover x ${cover.x.toFixed(0)}, y ${cover.y.toFixed(0)} · ${cover.w.toFixed(0)}×${cover.h.toFixed(0)} · ${set.mirror ? 'mirrored' : 'unmirrored'}`,
    `${quality.name} · Render ${fps.toFixed(0)} FPS · slow frames ${droppedFrames}`,
    `Detection ${synthetic ? 'synthetic' : performance.now() - lastDetectionAt < 500 ? inferenceFps.toFixed(1) + ' FPS' : 'idle'} / ${detMs.toFixed(1)} ms · ${tracker.detected} poses`,
    `${rawLandmarks ? 'Filtered' : 'Observed'} skeleton (R) · cyan raw / pink filtered T + I`,
    tracker.reason,
    ...[...hands.values()].filter(track => track.visible).map(track => {
      const phase = actors.find(actor => actor.tr === track)?.st.phase ?? 'UNQUALIFIED';
      const score = Number.isFinite(track.handedScore) ? track.handedScore.toFixed(2) : '–';
      return `#${track.id}.${track.generation} ${track.handed ?? '?'} handedness ${score} · pinch ${track.ratio.toFixed(2)} / ${set.sensitivity.toFixed(2)} · ${phase}`;
    }),
    previewFeedback,
    lastHandAction,
    ...handLog.filter(event => event.type === 'crossing' || event.type === 'note').slice(-2).map(event =>
      event.type === 'note' ? `String ${event.string} · ${event.scheduled ? 'Note scheduled' : 'Audio unavailable'}`
        : `String ${event.string} · ${event.speed == null ? 'Speed unavailable' : Math.round(event.speed) + ' px/s'} · ${event.reason}`),
    `Voices ${Audio.voiceCount} · audio buffer ${Number.isFinite(latency) ? Math.round(latency * 1000) + ' ms est.' : 'unavailable'}`
  ];
  let bottom = H - 56;
  for (const control of [$('#lesson'), $('#hint')]) {
    if (!control.hidden && !control.classList.contains('off')) bottom = Math.min(bottom, control.getBoundingClientRect().top - 12);
  }
  const y = bottom - lines.length * 17;
  ctx.fillStyle = 'rgba(5,6,11,.88)'; ctx.fillRect(8, y - 6, Math.min(W - 16, 525), lines.length * 17 + 12);
  ctx.font = '12px "IBM Plex Mono",monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = '#8dff6a';
  lines.forEach((line, i) => ctx.fillText(line, 14, y + 17 * i, W - 30));
}
function render(actors, T) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  if (camOn && cam.readyState >= 2 && cam.videoWidth) {
    ctx.save();
    if (set.mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    const matched = T * 1000 - observedFrameAt <= 180;
    ctx.drawImage(matched ? cameraFrame : cam, cover.x, cover.y, cover.w, cover.h); ctx.restore();
    ctx.fillStyle = 'rgba(5,6,11,.38)'; ctx.fillRect(0, 0, W, H);
  } else {
    ctx.fillStyle = background; ctx.fillRect(0, 0, W, H);
  }
  const targets = new Map();
  const hover = hoverGrip && strings.includes(hoverGrip.s) && !hoverGrip.s.dying ? hoverGrip : null;
  const current = hover?.s ?? strings.find(s => s.id === selection?.id && !s.dying);
  if (current) targets.set(current, hover?.which ?? selection?.which ?? 'body');
  if (lessonStep === 'play') targets.set(strings.find(s => !s.dying), 'body');
  for (const { st } of actors) if (st.grab) targets.set(st.grab.s, st.grab.which);
  if (pointerDraw?.grab && !pointerDraw.deleted) targets.set(pointerDraw.grab.s, pointerDraw.grab.which);
  const count = live().length;
  const idleOpacity = clamp(1 - Math.max(0, count - 4) * .075 - (camOn ? .15 : 0), .42, 1);
  const crowded = strings.reduce((sum, s) => sum + Number(!s.dying && s.plucks.length > 0), 0) >= 7;
  for (const s of strings) if (!targets.has(s) && !s.plucks.length) drawString(s, T, null, idleOpacity, crowded);
  for (const s of strings) if (targets.has(s) || s.plucks.length) drawString(s, T, targets.get(s), idleOpacity, crowded);
  if (guide?.practice) {
    drawString(guide.practice, T, 'body', 1, false);
    pill(W * .5, H * .53 - 34, 'Practice string');
  }
  const grip = pointerDraw?.grab ?? actors.find(({ st }) => st.grab)?.st.grab;
  if (grip && !grip.s.dying) {
    const { a, b } = grip.s;
    pill((a.x + b.x) / 2, (a.y + b.y) / 2 - 30, stringInfo(a, b));
  }
  /* preview of the string being stretched */
  const preview = handPreview?.last ?? (pointerDraw && !pointerDraw.grab && dist(pointerDraw.A, pointerDraw.B) >= 8 ? pointerDraw : null);
  if (preview) {
    const { A, B } = preview, L = dist(A, B) || 1, ux = (B.x - A.x) / L, uy = (B.y - A.y) / L;
    ctx.save(); ctx.lineCap = 'round'; ctx.setLineDash([7, 6]); ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.5; line(A, B); ctx.setLineDash([]);
    drawTicks(A, B, L, ux, uy, -uy, ux, .7);
    drawNode(A, -uy, ux, pal()[nextCol % pal().length], true); drawNode(B, -uy, ux, pal()[nextCol % pal().length], true);
    ctx.restore(); pill((A.x + B.x) / 2, (A.y + B.y) / 2 - 30, stringInfo(A, B));
    if (handPreview) pill((A.x + B.x) / 2, (A.y + B.y) / 2 + 15, previewFeedback);
  } else if (!pointerDraw) {
    const first = actors.find(actor => actor.pinch && actor.st.phase === Gesture.FIRST_PINCH);
    if (first) pill(first.pt.x, first.pt.y - 39, previewFeedback);
  }
  effects.draw(ctx, T, quality.scattering && !crowded, crowded ? .66 : 1);
  const activeLabels = count > 6 && labels.length ? [labels.reduce((latest, label) => label.t0 >= latest.t0 ? label : latest)] : labels;
  activeLabels.forEach(l => {
    const k = clamp((T - l.t0) / 1, 0, 1); ctx.globalAlpha = 1 - k; ctx.font = '500 13px "IBM Plex Mono",ui-monospace,monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff'; ctx.fillText(l.txt, l.x, l.y - 18 - (reducedMotion.matches ? 0 : 26 * k)); ctx.globalAlpha = 1;
  });
  for (const track of hands.values()) drawHand(track, actors.find(actor => actor.tr === track));
  if (T * 1000 - tracker.lastResult < 100) {
    for (const pose of tracker.overlappingPoses) drawHand(pose, null);
  }
  if (dbg) drawDebug(actors);
}

/* ============================== hint + status ============================== */
let hintMsg = '', hintUntil = 0, lastHint = '';
let hintTimer = 0, fistShownAt = 0;
function flashHint(msg, ms) {
  hintMsg = msg;
  hintUntil = performance.now() + ms;
  hintTimer = -Infinity;
}
function hintTick(now, handCount) {
  if (now - hintTimer < 400) return; hintTimer = now;
  let txt = '';
  const tracking = camOn && landmarker;
  if (introOpen) txt = '';
  else if (guide) txt = guide.warning || (guide.phase === 'complete' ? 'Calibrated. Your settings are saved.' : $('#guidedStatus').textContent);
  else if (now < hintUntil) txt = hintMsg;
  else if (lessonStep && lessonStep !== 'done') txt = '';
  else if (tracking) {
    if (handsPaused) txt = 'Hand input paused. Press P or resume in Settings.';
    else if (!handCount) txt = 'Show open hands in even light with space between them.';
    else if (made === 0) txt = 'Pinch with both hands, hold the preview, then release';
    else if (plucks < 3) txt = 'Swipe your index fingertip across a string to pluck it';
    else { if (!fistShownAt) fistShownAt = now; if (now - fistShownAt < 7000) txt = 'Hold a closed fist over a string to remove it'; }
  } else if (made === 0) txt = coarsePointer.matches ? 'Drag to stretch. Switch to Pluck to strum. Hold a string to remove it.' : 'Drag to stretch a string. Move across one to pluck it. Right-click removes';
  if (txt !== lastHint) { lastHint = txt; const h = $('#hint'); if (txt) h.textContent = txt; h.classList.toggle('off', !txt); }
}

/* ============================== recording ============================== */
let recording = null, recordStarting = false;
const recordButton = $('#bRec');
function saveBlob(blob, portrait) {
  const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = (portrait ? 'airstrings-portrait.' : 'air-strings.') + extension;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 4000);
}
function resetRecording(session) {
  session.tracks.forEach(track => track.stop());
  if (recording !== session) return;
  recording = null;
  $('.bar').classList.remove('recording');
  recordButton.disabled = false;
  recordButton.setAttribute('aria-pressed', 'false');
  recordButton.textContent = 'Record';
  $('#sFormat').disabled = false;
  $('#sQuality').disabled = false;
}
async function toggleRec() {
  if (recording) {
    if (recording.recorder.state === 'recording') {
      recordButton.disabled = true;
      recording.recorder.stop();
    }
    return;
  }
  if (recordStarting) return;
  if (!stage.captureStream || !window.MediaRecorder) {
    flashHint('Recording is unavailable in this browser.', 3500);
    return;
  }
  recordStarting = true;
  recordButton.disabled = true;
  $('#sFormat').disabled = true;
  $('#sQuality').disabled = true;
  let session;
  try {
    const ready = await Audio.init();
    const source = Audio.dest?.stream.getAudioTracks()[0];
    if (!ready || source?.readyState !== 'live' || !source.enabled) throw new Error('No audio recording tap');
    const sourceVideo = prepareVideo(stage, set.format);
    session = { ...sourceVideo, chunks: [], bytes: 0, save: true, peak: 0,
      signal: new Float32Array(Audio.meter.fftSize) };
    if (!sourceVideo.track) throw new Error('No canvas video track');
    const recordedAudio = source.clone();
    session.tracks.push(recordedAudio);
    const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    const recorder = session.recorder = new MediaRecorder(new MediaStream(session.tracks), {
      ...(mimeType && { mimeType }), videoBitsPerSecond: session.portrait ? 4e6 : 6e6
    });
    recorder.ondataavailable = event => {
      if (event.data.size) {
        session.chunks.push(event.data);
        session.bytes += event.data.size;
      }
      if (session.bytes >= 128 * 1024 ** 2 && recorder.state === 'recording') {
        flashHint('Recording size limit reached. Saving the take.', 5000);
        recordButton.disabled = true;
        recorder.stop();
      }
    };
    recorder.onstop = () => {
      resetRecording(session);
      if (session.save && session.chunks.length) {
        saveBlob(new Blob(session.chunks, { type: recorder.mimeType || session.chunks[0].type }), session.portrait);
        const message = session.peak >= .001 ? 'Recording saved locally.'
          : set.vol === 0 ? 'Recording saved with volume muted.' : 'Recording saved. No instrument signal detected.';
        flashHint(message, 4000);
      } else if (session.save) flashHint('No frames were recorded. Try a longer take.', 4000);
      session.chunks.length = 0;
    };
    recorder.onerror = () => {
      session.save = false;
      resetRecording(session);
      flashHint('Recording failed. Try recording again.', 4000);
    };
    recorder.start(250);
    recording = session;
    $('.bar').classList.add('recording');
    session.capture(performance.now());
    recordButton.textContent = 'Stop';
    recordButton.setAttribute('aria-pressed', 'true');
    flashHint(session.portrait ? 'Recording inside the portrait guides.' : 'Recording stage and instrument audio.', 2600);
  } catch {
    if (session) resetRecording(session);
    flashHint('Could not start recording with audio.', 4000);
  } finally {
    recordStarting = false;
    recordButton.disabled = false;
    if (!recording) $('#sFormat').disabled = $('#sQuality').disabled = false;
  }
}

/* ============================== UI wiring ============================== */
let introOpen = true;
let lessonStep = null;
const clearDialog = $('#clearDialog');
function setLesson(step) {
  lessonStep = step;
  $('#lesson').hidden = !step;
  if (!step) return;
  const texts = {
    play: ['Play a string', camOn ? 'Sweep your index fingertip across the highlighted string.'
      : coarsePointer.matches ? 'Switch to Pluck, then sweep a finger across the highlighted string.'
        : 'Sweep across the highlighted string or press 1 with the stage focused.'],
    place: ['Place a string', camOn ? 'Open both hands, then pinch, stretch and release.'
      : coarsePointer.matches ? 'Switch to Draw and drag through an empty part of the stage.' : 'Click and drag through an empty part of the stage.'],
    done: ['Ready to play', 'Shorten a string for a higher note. Use Help to practice again.']
  };
  $('#lessonTitle').textContent = texts[step][0];
  $('#lessonText').textContent = texts[step][1];
  $('#lessonSkip').textContent = step === 'done' ? 'Done' : 'Skip';
  if (step === 'done') {
    try { localStorage.setItem('airstrings.lesson', 'done'); } catch { /* Optional local preference. */ }
  }
}
function lessonSeen() {
  try { return localStorage.getItem('airstrings.lesson') === 'done'; } catch { return false; }
}
function closeIntro() {
  introOpen = false;
  $('#intro').hidden = true;
  document.body.classList.remove('intro-visible');
  stage.inert = false;
  $('.bar').inert = false;
  lastHint = '\u0000';
  stage.focus({ preventScroll: true });
}
function enterStage() {
  closeIntro();
  if (!lessonSeen()) setLesson(live().length ? 'play' : 'place');
}
$('#lessonSkip').addEventListener('click', () => {
  setLesson(null);
  try { localStorage.setItem('airstrings.lesson', 'done'); } catch { /* Optional local preference. */ }
  stage.focus({ preventScroll: true });
});
$('#bHelp').addEventListener('click', () => {
  if (!panel.hidden) toggleSettings(false);
  cancelHandActions();
  introOpen = true;
  document.body.classList.add('intro-visible');
  stage.inert = true;
  $('.bar').inert = true;
  $('#intro').hidden = false;
  $('#goBack').hidden = false;
  $('#goBack').focus();
});
$('#goBack').addEventListener('click', () => {
  closeIntro();
  setLesson(live().length ? 'play' : 'place');
});
async function startAudio() {
  const audioState = $('#audioState');
  if (Audio.context?.state !== 'running') audioState.textContent = 'Audio starting';
  const ok = await Audio.init();
  if (ok) audioRetryShown = false;
  if (ok) syncAudioStatus();
  else audioState.textContent = 'Audio unavailable';
  if (!ok) {
    flashHint('Audio could not start. Click the stage to retry.', 4500);
    if (introOpen) $('#introNote').textContent = 'Audio could not start. You can still enter and retry.';
  }
  return ok;
}
function syncAudioStatus() {
  if (Audio.context?.state === 'running') {
    $('#audioState').textContent = set.vol === 0 ? 'Volume muted' : Audio.fallback ? 'Audio fallback' : 'Audio ready';
  }
}
$('#goCam').addEventListener('click', async () => {
  void startAudio();
  enableMidiIfWanted();
  $('#introNote').textContent = 'Waiting for camera permission. You can also start in pointer mode.';
  if (camOn || await startCamera()) enterStage();
});
$('#goPtr').addEventListener('click', () => {
  void startAudio();
  if (cameraOpening) stopCamera();
  if (!camOn) {
    setStatus('Pointer mode');
    hintUntil = 0;
  }
  enableMidiIfWanted();
  enterStage();
});
$('#bCam').addEventListener('click', () => {
  void startAudio();
  if (camOn || cameraOpening) stopCamera();
  else void startCamera();
});
$('#bRec').addEventListener('click', toggleRec);
$('#bUndo').addEventListener('click', undo);
$('#bClear').addEventListener('click', () => {
  if (!live().length || clearDialog.open) return;
  cancelHandActions();
  clearDialog.returnValue = 'cancel';
  clearDialog.showModal();
});
clearDialog.addEventListener('close', () => {
  cancelHandActions();
  if (clearDialog.returnValue === 'clear' && live().length) {
    pushUndo();
    live().forEach(s => { s.dying = true; });
    save();
    flashHint('Stage cleared. Undo restores the strings.', 3200);
  }
  $('#bClear').focus();
});
const panel = $('#panel'), settingsButton = $('#bSet'), closeButton = $('#bClose');
const header = $('.bar');
function setDrawerOffset() {
  document.body.style.setProperty('--bar-bottom', Math.ceil(header.getBoundingClientRect().bottom) + 'px');
}
const headerSize = new ResizeObserver(setDrawerOffset);
headerSize.observe(header);
function toggleSettings(open) {
  panel.hidden = !open;
  document.body.classList.toggle('settings-open', open);
  if (open) setDrawerOffset();
  settingsButton.setAttribute('aria-pressed', String(open));
  (open ? closeButton : settingsButton).focus();
}
const focusButton = $('#bFocus');
function setFocusMode(on) {
  if (on && !panel.hidden) toggleSettings(false);
  focusButton.closest('.bar').classList.toggle('focused', on);
  focusButton.setAttribute('aria-pressed', String(on));
  focusButton.textContent = on ? 'Show controls' : 'Focus';
}
focusButton.addEventListener('click', () => setFocusMode(focusButton.getAttribute('aria-pressed') !== 'true'));
settingsButton.addEventListener('click', () => toggleSettings(panel.hidden));
closeButton.addEventListener('click', () => toggleSettings(false));
const handsButton = $('#bHands');
function cancelHandActions() {
  tracker.clear();
  for (const state of act.values()) endGrip(state);
  act.clear();
  handPreview = null;
  handCooldowns.clear();
}
function toggleHands() {
  handsPaused = !handsPaused;
  if (handsPaused) finishGuide('Hand input paused. Resume it before starting a guided test.');
  cancelHandActions();
  handsButton.setAttribute('aria-pressed', String(handsPaused));
  handsButton.textContent = handsPaused ? 'Resume hand input' : 'Pause hand input';
  flashHint(handsPaused ? 'Hand input paused. Press P or resume in Settings.' : 'Show open hands to resume.', 3000);
}
handsButton.addEventListener('click', toggleHands);
$('#sampleOpen').addEventListener('click', () => { void samplePose('open'); });
$('#samplePinch').addEventListener('click', () => { void samplePose('pinch'); });
$('#guidedHands').addEventListener('click', startGuidedHands);
$('#exportHands').addEventListener('click', exportHandDiagnostics);
$('#resetHands').addEventListener('click', () => {
  if (calibration) return;
  finishGuide('Guided test stopped.');
  openSample = null;
  $('#samplePinch').disabled = true;
  for (const [key, id] of [['sensitivity', 'sPinch'], ['smoothing', 'sSmooth'], ['pluckSpeed', 'sPluck']]) {
    set[key] = DEF[key];
    $('#' + id).value = DEF[key];
  }
  $('#guidedStatus').textContent = 'Hand calibration defaults restored.';
  $('#calibrationStatus').textContent = 'Use one hand. Hold your thumb and index apart to start.';
  cancelHandActions();
  save();
});

const layoutPicker = $('#layoutSelect');
function refreshLayouts(selected = '') {
  layoutPicker.replaceChildren();
  if (!arrangements.length) layoutPicker.add(new Option('No saved arrangements', ''));
  for (const row of arrangements) layoutPicker.add(new Option(row.name, row.id));
  if (arrangements.some(row => row.id === selected)) layoutPicker.value = selected;
  $('#layoutLoad').disabled = $('#layoutDelete').disabled = !layoutPicker.value;
}
$('#layoutSave').addEventListener('click', () => {
  const name = $('#layoutName').value.trim();
  const status = $('#layoutStatus');
  if (!name) { status.textContent = 'Give this arrangement a name.'; $('#layoutName').focus(); return; }
  if (arrangements.length >= MAX_LAYOUTS) { status.textContent = 'Delete a saved arrangement to make room.'; return; }
  const id = crypto.randomUUID?.() ?? String(Date.now());
  arrangements.push({ id, name, strings: normalizedStrings(live(), W, H) });
  refreshLayouts(id);
  status.textContent = writeState() ? `Saved “${name}”.` : 'Browser storage is unavailable. This arrangement is available until reload.';
});
$('#layoutLoad').addEventListener('click', () => {
  const item = arrangements.find(row => row.id === layoutPicker.value);
  if (!item) return;
  pushUndo();
  restoreArrangement(item.strings);
  cancelHandActions();
  pointerDraw = null;
  ptrs.clear();
  save();
  $('#layoutStatus').textContent = `Loaded “${item.name}”. Undo restores the previous stage.`;
});
$('#layoutDelete').addEventListener('click', () => {
  const index = arrangements.findIndex(row => row.id === layoutPicker.value);
  if (index < 0) return;
  const [item] = arrangements.splice(index, 1);
  refreshLayouts();
  $('#layoutStatus').textContent = writeState() ? `Deleted “${item.name}”.` : 'Browser storage is unavailable. Change applies until reload.';
});
let comparing = false;
const auditionButtons = [$('#aReference'), $('#aStudio')];
async function compareSound(engine) {
  if (comparing) return;
  comparing = true;
  cancelHandActions();
  for (const button of auditionButtons) button.disabled = true;
  const status = $('#aStatus');
  try {
    const playing = await Audio.audition(engine);
    status.textContent = playing ? (engine === 'reference' ? 'Playing Reference' : 'Playing studio') : 'Comparison needs AudioWorklet support.';
    if (playing) {
      await new Promise(resolve => setTimeout(resolve, 5750));
      status.textContent = 'Play the other sample to compare.';
    }
  } finally {
    comparing = false;
    cancelHandActions();
    for (const button of auditionButtons) button.disabled = false;
  }
}
auditionButtons[0].addEventListener('click', () => { void compareSound('reference'); });
auditionButtons[1].addEventListener('click', () => { void compareSound('studio'); });
$('#bMode').addEventListener('click', () => { mode = mode === 'draw' ? 'pluck' : 'draw'; $('#bMode').textContent = 'Mode: ' + (mode === 'draw' ? 'Draw' : 'Pluck'); $('#bMode').setAttribute('aria-pressed', String(mode === 'pluck')); });
$('#bMode').hidden = !coarsePointer.matches;
coarsePointer.addEventListener('change', event => { $('#bMode').hidden = !event.matches; });
function enableMidiIfWanted() { if (set.midi) enableMidi(); }

const fullscreenButton = $('#bFullscreen');
fullscreenButton.hidden = !document.fullscreenEnabled;
fullscreenButton.addEventListener('click', async () => {
  let timer;
  try {
    const entering = !document.fullscreenElement;
    const change = entering ? document.documentElement.requestFullscreen() : document.exitFullscreen();
    await Promise.race([change, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Fullscreen did not respond')), 1800);
    })]);
    if (entering && !document.fullscreenElement) throw new Error('Fullscreen was not applied');
  } catch {
    flashHint('Fullscreen is unavailable here. The stage still fills this window.', 3200);
  } finally {
    clearTimeout(timer);
  }
});
document.addEventListener('fullscreenchange', () => {
  fullscreenButton.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen';
});

const root = $('#sRoot'); NOTE.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; root.appendChild(o); });
const bind = (id, key, conv, after) => {
  const el = $(id), isChk = el.type === 'checkbox';
  const read = () => isChk ? el.checked : (conv ? conv(el.value) : el.value);
  el.addEventListener('input', () => { set[key] = read(); if (after) after(); save(); });
  return () => { if (isChk) el.checked = !!set[key]; else el.value = set[key]; };
};
const syncers = [
  bind('#sScale', 'scale'), bind('#sRoot', 'root', Number), bind('#sDecay', 'decay', Number),
  bind('#sTimbre', 'timbre', null, () => { Audio.timbre = set.timbre; }),
  bind('#sEngine', 'engine', null, () => { Audio.engine = set.engine; }),
  bind('#sPinch', 'sensitivity', Number), bind('#sSmooth', 'smoothing', Number), bind('#sPluck', 'pluckSpeed', Number),
  bind('#sRev', 'reverb', Number, () => Audio.setReverb(set.reverb)), bind('#sVol', 'vol', Number, () => {
    Audio.setVol(set.vol);
    syncAudioStatus();
  }),
  bind('#sGlow', 'glow', Number), bind('#sSpark', 'sparks', Number), bind('#sTheme', 'theme'), bind('#sSkel', 'skeleton'),
  bind('#sQuality', 'quality', null, applyQuality), bind('#sFormat', 'format', null, updateFrameGuide),
  bind('#sMirror', 'mirror', null, () => { refreshCover(); cancelHandActions(); }),
  bind('#sMidi', 'midi', null, () => { if (set.midi) enableMidi(); })
];
addEventListener('keydown', e => {
  if (clearDialog.open) return;
  if (e.key === 'Escape' && introOpen && !$('#goBack').hidden) { closeIntro(); return; }
  if (e.key === 'Escape' && !panel.hidden) {
    toggleSettings(false);
    return;
  }
  if (introOpen) return;
  if (e.key === 'Escape' && focusButton.getAttribute('aria-pressed') === 'true') { setFocusMode(false); focusButton.focus(); return; }
  if (e.key === 'Escape' && e.target === stage) { $('#bHelp').focus(); return; }
  if (e.target && /^(SELECT|INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  const noteKey = '1234567890-='.indexOf(k);
  if (e.target === stage && k.length === 1 && noteKey >= 0 && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
    stage.dataset.input = 'keyboard';
    const s = live()[noteKey];
    if (s) {
      e.preventDefault();
      const resumeKey = Audio.context?.state !== 'running';
      if (resumeKey) void startAudio();
      pluckString(s, .44, .58, { resumeKey });
    }
  } else if ((k === 'z') && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (k === 'c' && !e.metaKey && !e.ctrlKey) $('#bClear').click();
  else if (k === 'd') dbg = !dbg;
  else if (k === 'r' && dbg && !e.metaKey && !e.ctrlKey) rawLandmarks = !rawLandmarks;
  else if (k === 'p' && !e.metaKey && !e.ctrlKey && !e.repeat) toggleHands();
  else if (k === 'delete' || k === 'backspace') {
    e.preventDefault(); let tgt = strings.find(s => s.id === selection?.id && !s.dying);
    ptrs.forEach(p => { if (!tgt) { const h = nearestString(p, 60); if (h) tgt = h.s; } });
    if (!tgt) { const l = live(); tgt = l[l.length - 1]; }
    if (tgt) removeString(tgt);
  }
});

/* ============================== main loop ============================== */
function updateFrameGuide() {
  const guide = $('#frameGuide');
  guide.hidden = set.format !== 'portrait';
  if (guide.hidden) return;
  const crop = centerCrop(W, H, 9 / 16);
  guide.style.width = crop.w + 'px';
  guide.style.height = crop.h + 'px';
}
function backingStore() {
  DPR = Math.min(quality.dpr, devicePixelRatio || 1);
  stage.width = Math.round(W * DPR); stage.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  background = ctx.createRadialGradient(W / 2, H * .42, 0, W / 2, H * .42, Math.max(W, H) * .75);
  background.addColorStop(0, '#12162b'); background.addColorStop(1, '#05060b');
  for (const s of strings) s.gradient = null;
}
function applyQuality() {
  const next = QUALITY[set.quality === 'auto' ? autoTier : Number(set.quality)];
  if (next !== quality) {
    quality = next;
    backingStore();
  }
}
function measureFrame(frameMs) {
  if (!frameMs || set.quality !== 'auto' || recording || recordStarting) return;
  qualityFrames++;
  qualityMs += Math.min(frameMs, 120);
  if (frameMs >= 25) qualitySlow++;
  if (qualityFrames < 90) return;
  autoTier = autoQuality(autoTier, qualityMs / qualityFrames, qualitySlow / qualityFrames, camOn, strings.some(s => s.amp > 1));
  qualityFrames = qualityMs = qualitySlow = 0;
  applyQuality();
}
function resize() {
  const ow = W, oh = H;
  W = innerWidth; H = innerHeight;
  backingStore();
  refreshCover();
  updateFrameGuide();
  if (ow && oh && (ow !== W || oh !== H)) {
    if (pointerDraw?.grab) endGrip(pointerDraw);
    pointerDraw = null;
    ptrs.clear();
    cancelHandActions();
    if (guide) {
      guide.practice = null;
      guide.speeds.length = 0;
      guideStep('open');
    }
    for (const s of strings) {
      s.ticks = null;
      for (const p of [s.a, s.b]) { p.x *= W / ow; p.y *= H / oh; }
    }
    for (const snapshot of undoStack) {
      for (const s of snapshot) for (const p of [s.a, s.b]) { p.x *= W / ow; p.y *= H / oh; }
    }
  }
}
addEventListener('resize', resize);
let last = null;
function frame(now) {
  const frameMs = last === null ? 0 : now - last;
  last = now;
  if (frameMs > 0) {
    const currentFps = 1000 / frameMs;
    fps = fps ? fps + (currentFps - fps) * .08 : currentFps;
    if (frameMs >= 25) droppedFrames++;
  }
  measureFrame(frameMs);
  const dt = Math.min(.05, frameMs / 1000);
  const T = now / 1000;
  tracker.expire(now);
  trackFrame(now);
  if (camOn && landmarker && Number.isFinite(lastDetectionAt)) {
    const status = handsPaused ? 'Hands paused' : 'Hands: ' + (now - lastDetectionAt <= 180 ? tracker.detected : 0);
    if ($('#statusTxt').textContent !== status) setStatus(status, handsPaused ? '' : 'on');
  }
  monitorCamera(now);
  const actors = introOpen ? [] : updateHands(now);
  updateTouchHold(now);
  let kept = 0;
  for (const note of visualNotes) {
    if (note.start <= now) showPluck(note, now);
    else visualNotes[kept++] = note;
  }
  visualNotes.length = kept;
  update(dt, T); render(actors, T); hintTick(now, actors.length);
  if (recording?.recorder.state === 'recording') {
    Audio.meter.getFloatTimeDomainData(recording.signal);
    recording.peak = Math.max(recording.peak, signalPeak(recording.signal));
    recording.capture(now);
  }
  requestAnimationFrame(frame);
}
resize(); load(); refreshCover(); updateFrameGuide(); applyQuality(); refreshLayouts();
syncers.forEach(f => f()); Audio.setVol(set.vol); Audio.setReverb(set.reverb);
document.body.classList.add('intro-visible');
stage.inert = true;
$('.bar').inert = true;
Audio.timbre = set.timbre;
Audio.engine = set.engine;
requestAnimationFrame(frame);
addEventListener('pagehide', () => {
  if (stateDirty) writeState();
  stopCamera();
  if (recording) {
    recording.save = false;
    if (recording.recorder.state !== 'inactive') recording.recorder.stop();
    resetRecording(recording);
  }
  Audio.close();
});

/* test hook: feed MediaPipe-shaped results without a camera */
window.__airStrings = {
  feed: res => processDetection(res, performance.now(), true),
  closeIntro,
  strings: () => live().map(s => ({ a: s.a, b: s.b, vib: s.plucks.length })),
  stats: () => ({
    plucks, made, hands: [...hands.values()].filter(track => track.visible).length, sparks: effects.particles.length,
    preview: handPreview?.phase, previewArmed: handPreview?.armed, lastPluck, voices: Audio.voiceCount,
    selection: selection?.id, hoverTarget: hoverGrip?.which, stageCount: strings.length, rings: effects.rings.length,
    handsPaused, lastHandAction, previewFeedback, detected: tracker.detected, guidedPhase: guide?.phase,
    quality: quality.name, mirrored: set.mirror, lesson: lessonStep,
    audio: Audio.context?.state === 'running' ? (Audio.node ? 'worklet' : Audio.fallback ? 'fallback' : 'starting') : 'off'
  })
};
})();
