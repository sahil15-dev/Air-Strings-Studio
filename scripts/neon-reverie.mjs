import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { physicalLengthToHz } from '../src/pitch.js';

const url = new URL(process.env.AIRSTRINGS_URL ?? 'http://127.0.0.1:5173/');
assert.ok(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Use the local application');
const output = resolve(process.env.AIRSTRINGS_SHOWCASE_OUTPUT ?? 'artifacts/website-qa/neon-reverie');
const width = 1920, height = 1080, secondsPerBeat = .6, barBeats = 4, lead = 2.4, tail = 2.45;
const layout = [
  // MIDI, center x, center y, angle in degrees, AirStrings neon palette index.
  [45, 950, 884, -8, 1], [48, 806, 797, 4, 3], [52, 1085, 717, -10, 0],
  [53, 711, 644, 10, 2], [55, 1134, 563, 8, 1], [57, 649, 511, -8, 0],
  [60, 1027, 442, -7, 3], [62, 751, 368, 9, 1], [64, 1171, 312, -8, 2],
  [67, 845, 257, 9, 0], [69, 1105, 198, 8, 1], [71, 922, 146, -8, 3]
];
const keys = '1234567890-=';
const preferWebm = process.argv.includes('--webm');
const verifyRelease = process.argv.includes('--verify-release');
const frequency = midi => 440 * 2 ** ((midi - 69) / 12);
function stringLength(hz) {
  let low = 60, high = width;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (physicalLengthToHz(mid, width, height) > hz) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}
const arrangement = layout.map(([midi, x, y, angle, ci]) => {
  const half = stringLength(frequency(midi)) / 2, radians = angle * Math.PI / 180;
  const dx = half * Math.cos(radians), dy = half * Math.sin(radians);
  return { a: { x: (x - dx) / width, y: (y - dy) / height }, b: { x: (x + dx) / width, y: (y + dy) / height }, ci };
});

// Each row is one bar of 4/4. Entries are [beat offset, keyboard voicing].
// A minor at 100 BPM, with the returning E–G–A phrase above a descending
// harmonic cycle. The last two bars broaden and then resolve the same motif.
const bars = [
  [[0, '16'], [1.25, '9'], [2.75, '0']],
  [[0, '46'], [.75, '7'], [2, '9'], [3.25, '6']],
  [[0, '23'], [.5, '0'], [1.75, '='], [3, '-']],
  [[0, '58'], [1, '0'], [2, '8'], [3.25, '9']],
  [[0, '139'], [.75, '0'], [1.5, '-'], [2.5, '70'], [3.25, '9']],
  [[0, '467'], [.75, '9'], [1.5, '-'], [2.75, '0'], [3.5, '7']],
  [[0, '230'], [.75, '='], [1.5, '-'], [2.25, '90'], [3.25, '7']],
  [[0, '58'], [.75, '0'], [1.5, '8='], [2.75, '-'], [3.5, '0']],
  [[0, '136'], [.5, '9'], [1.25, '70'], [2, '9-'], [3.25, '36']],
  [[0, '47'], [.5, '9'], [1.25, '6-'], [2, '70'], [2.75, '9'], [3.5, '7']],
  [[0, '230'], [.5, '7'], [1, '9='], [2, '-'], [2.75, '0'], [3.5, '9']],
  [[0, '58'], [.5, '0'], [1.25, '8='], [2, '90-'], [3.25, '8']],
  [[0, '1'], [.12, '3'], [.23, '679-'], [.75, '70'], [1.5, '9='], [2.5, '36-'], [3.25, '90']],
  [[0, '1679'], [1.25, '7'], [2, '39'], [3, '16']]
];
const dynamics = [.47, .50, .51, .50, .57, .57, .59, .57, .62, .63, .64, .66, .71, .55];
const score = bars.flatMap((bar, i) => bar.map(([beat, voicing], j) => ({
  at: (i * barBeats + beat) * secondsPerBeat, voicing, volume: j === 0 ? dynamics[i] : undefined
})));
const expected = score.flatMap(event => [...event.voicing].map(key => frequency(layout[keys.indexOf(key)][0])));
const length = bars.length * barBeats * secondsPerBeat + tail;
await mkdir(output, { recursive: true });
const profile = await mkdtemp(resolve(output, 'chromium-'));
const chrome = spawn(process.env.AIRSTRINGS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--remote-debugging-pipe', '--disable-background-networking', '--no-first-run',
  '--mute-audio', `--user-data-dir=${profile}`, 'about:blank'
], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const pending = new Map(), errors = [];
let sequence = 0, sessionId, buffer = '';
chrome.on('error', error => {
  for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error); }
  pending.clear();
});
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', chunk => {
  const messages = (buffer + chunk).split('\0');
  buffer = messages.pop();
  for (const raw of messages) {
    if (!raw) continue;
    const message = JSON.parse(raw);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  }
});
function send(method, params = {}, timeout = 12000) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out waiting for ${method}`)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
async function evaluate(expression, timeout) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeout);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function until(expression, description = expression) {
  for (let i = 0; i < 90; i++) {
    if (await evaluate(expression)) return;
    await wait(80);
  }
  throw new Error(description);
}
async function click(selector) {
  const [x, y] = await evaluate(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function play(voicing) {
  for (const type of ['keyDown', 'keyUp']) {
    await Promise.all([...voicing].map(key => send('Input.dispatchKeyEvent', { type, key })));
  }
}
async function saveBlob(name, file) {
  const size = await evaluate(`showcaseBlobs[${JSON.stringify(name)}]?.size ?? 0`);
  assert.ok(size > 1000 && size < 18_000_000, `${name} has an unexpected size: ${size}`);
  const pieces = [];
  for (let offset = 0; offset < size; offset += 49152) {
    const data = await evaluate(`(async () => btoa(String.fromCharCode(...new Uint8Array(
      await showcaseBlobs[${JSON.stringify(name)}].slice(${offset}, ${offset + 49152}).arrayBuffer()))))()`);
    pieces.push(Buffer.from(data, 'base64'));
  }
  await writeFile(resolve(output, file), Buffer.concat(pieces));
  return size;
}
async function verifyVideo(name, onset) {
  return evaluate(`(async () => {
    const blob = showcaseBlobs[${JSON.stringify(name)}];
    const objectUrl = URL.createObjectURL(blob), video = document.createElement('video');
    video.src = objectUrl;
    video.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:10000;background:#05060b';
    document.body.append(video);
    const audio = new AudioContext(), meter = audio.createAnalyser(), sink = audio.createGain();
    sink.gain.value = 0;
    audio.createMediaElementSource(video).connect(meter).connect(sink).connect(audio.destination);
    const wave = new Float32Array(meter.fftSize), bins = [];
    const canvas = document.createElement('canvas');
    canvas.width = 192; canvas.height = 108;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const sheet = document.createElement('canvas');
    sheet.width = 960; sheet.height = 600;
    const contact = sheet.getContext('2d');
    const checkpoints = [.2, 3.8, 9.6, 13.3, 19, 23.8, 29.05, 31.5, 35.1].map(time => time + ${onset});
    let checkpoint = 0;
    contact.fillStyle = '#090b13'; contact.fillRect(0, 0, sheet.width, sheet.height);
    let lastFrame, frames = 0, maxFrameGap = 0, lastSnapshot = -1, previousSample, motionSamples = 0;
    function frame(_, data) {
      frames++;
      const scoredStart = ${onset} - .12;
      if (lastFrame !== undefined && data.mediaTime >= scoredStart) {
        maxFrameGap = Math.max(maxFrameGap, data.mediaTime - Math.max(lastFrame, scoredStart));
      }
      lastFrame = data.mediaTime;
      if (data.mediaTime >= checkpoints[checkpoint]) {
        const x = (checkpoint % 3) * 320, y = Math.floor(checkpoint / 3) * 200;
        contact.drawImage(video, x, y, 320, 180);
        contact.fillStyle = '#cad5ee';
        contact.font = '11px monospace';
        contact.fillText(data.mediaTime.toFixed(2) + ' s', x + 12, y + 193);
        checkpoint++;
      }
      if (data.mediaTime - lastSnapshot >= .5) {
        ctx.drawImage(video, 0, 0, 192, 108);
        const current = ctx.getImageData(0, 0, 192, 108).data;
        if (previousSample && current.some((value, index) => Math.abs(value - previousSample[index]) > 16)) motionSamples++;
        previousSample = current;
        lastSnapshot = data.mediaTime;
      }
      if (!video.ended) video.requestVideoFrameCallback(frame);
    }
    let peak = 0;
    try {
      await audio.resume();
      video.playbackRate = 1;
      video.requestVideoFrameCallback(frame);
      await video.play();
      while (!video.ended) {
        meter.getFloatTimeDomainData(wave);
        let energy = 0;
        for (const sample of wave) { peak = Math.max(peak, Math.abs(sample)); energy += sample * sample; }
        const second = Math.floor(video.currentTime);
        bins[second] = Math.max(bins[second] ?? 0, Math.sqrt(energy / wave.length));
        await new Promise(resolve => setTimeout(resolve, 12));
      }
      const header = new TextDecoder('latin1').decode(await blob.slice(0, 65536).arrayBuffer());
      showcaseBlobs.contact = await new Promise(resolve => sheet.toBlob(resolve, 'image/png'));
      const quality = video.getVideoPlaybackQuality();
      return { type: blob.type, width: video.videoWidth, height: video.videoHeight, duration: video.currentTime,
        peak, wholeSecondRms: bins, frames, maxFrameGap, motionSamples,
        playbackQuality: { total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames },
        codecs: ['V_VP8', 'A_OPUS', 'avc1', 'mp4a'].filter(codec => header.includes(codec)) };
    } finally { video.pause(); video.remove(); URL.revokeObjectURL(objectUrl); await audio.close(); }
  })()`, 60000);
}

async function verifyAudio(onset) {
  return evaluate(`(async () => {
    const context = new AudioContext({ sampleRate: 16000 });
    try {
      const decoded = await context.decodeAudioData(await showcaseBlobs.sound.arrayBuffer());
      const channels = Array.from({ length: decoded.numberOfChannels }, (_, channel) => decoded.getChannelData(channel));
      let peak = 0;
      for (const channel of channels) for (const value of channel) peak = Math.max(peak, Math.abs(value));
      const begin = Math.floor((27.2 + ${onset}) * decoded.sampleRate);
      const frames = Math.min(decoded.length - begin, Math.floor(7 * decoded.sampleRate));
      const pcm = new DataView(new ArrayBuffer(44 + frames * 2));
      const label = (offset, value) => [...value].forEach((character, index) => pcm.setUint8(offset + index, character.charCodeAt(0)));
      label(0, 'RIFF'); pcm.setUint32(4, pcm.byteLength - 8, true); label(8, 'WAVE');
      label(12, 'fmt '); pcm.setUint32(16, 16, true); pcm.setUint16(20, 1, true); pcm.setUint16(22, 1, true);
      pcm.setUint32(24, decoded.sampleRate, true); pcm.setUint32(28, decoded.sampleRate * 2, true);
      pcm.setUint16(32, 2, true); pcm.setUint16(34, 16, true);
      label(36, 'data'); pcm.setUint32(40, frames * 2, true);
      for (let i = 0; i < frames; i++) {
        const mono = channels.reduce((sum, channel) => sum + channel[begin + i], 0) / channels.length;
        pcm.setInt16(44 + i * 2, Math.round(Math.min(1, Math.max(-1, mono)) * 32767), true);
      }
      showcaseBlobs.audition = new Blob([pcm.buffer], { type: 'audio/wav' });
      const first = Math.min(...channels.map(channel => channel.findIndex(value => Math.abs(value) > .001)));
      return { peak, duration: decoded.duration, channels: decoded.numberOfChannels, firstNoteSeconds: first / decoded.sampleRate };
    } finally { await context.close(); }
  })()`, 15000);
}

async function verifyReleasedShowcase() {
  const rootReadme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const demoReadme = await readFile(new URL('../docs/demo/README.md', import.meta.url), 'utf8');
  const assets = [
    ['releaseVideo', 'neon-reverie.mp4', 'video/mp4'],
    ['releasePoster', 'neon-reverie-poster.png', 'image/png']
  ];
  for (const [key, file, type] of assets) {
    assert.ok(rootReadme.includes(`(docs/demo/${file})`), `Missing root README link to ${file}`);
    assert.ok(demoReadme.includes(`(${file})`), `Missing demo README link to ${file}`);
    const bytes = await readFile(new URL(`../docs/demo/${file}`, import.meta.url));
    await evaluate('window.releaseParts = []');
    for (let offset = 0; offset < bytes.length; offset += 49152) {
      const data = bytes.subarray(offset, offset + 49152).toString('base64');
      await evaluate(`releaseParts.push(Uint8Array.from(atob('${data}'), character => character.charCodeAt(0)))`);
    }
    await evaluate(`showcaseBlobs.${key} = new Blob(releaseParts, { type: '${type}' }); window.releaseParts = [];`);
  }
  assert.ok(rootReadme.includes('(docs/demo/README.md)'));
  const poster = await evaluate(`(async () => {
    const image = await createImageBitmap(showcaseBlobs.releasePoster);
    const size = [image.width, image.height];
    image.close();
    return size;
  })()`);
  assert.deepEqual(poster, [width, height]);
  const video = await verifyVideo('releaseVideo', 2.9);
  assert.deepEqual([video.width, video.height], [width, height]);
  assert.deepEqual(video.codecs, ['avc1', 'mp4a']);
  assert.ok(video.duration >= 38 && video.duration <= 40);
  assert.ok(video.peak > .02 && video.peak < .85 && video.motionSamples > 40);
  assert.ok(Array.from({ length: 32 }, (_, second) => video.wholeSecondRms[second + 3]).every(level => level > .0004),
    'The checked-in MP4 has an unexpectedly quiet musical section');
  await saveBlob('contact', 'neon-reverie-release-contact.png');
  assert.deepEqual(errors, [], 'Showcase browser errors');
  console.log(JSON.stringify({ poster, video }));
}

try {
  const { targetInfos } = await send('Target.getTargets');
  ({ sessionId } = await send('Target.attachToTarget', {
    targetId: targetInfos.find(target => target.type === 'page').targetId, flatten: true
  }));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://*/*'] });
  await send('Page.setDownloadBehavior', { behavior: 'deny' });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('airstrings.v1', JSON.stringify({
      set: { scale: 'free', root: 9, timbre: 'ambient', quality: '1', format: 'stage', vol: .53, decay: 2.5, reverb: .34 },
      strings: ${JSON.stringify(arrangement)}, arrangements: []
    }));
    localStorage.setItem('airstrings.lesson', 'done');
    window.showcaseBlobs = {};
    const NativeRecorder = MediaRecorder;
    const mp4Mime = 'video/mp4;codecs=avc1.420034,mp4a.40.2';
    window.showcaseMp4 = NativeRecorder.isTypeSupported(mp4Mime);
    window.showcaseFormat = showcaseMp4 && !${preferWebm} ? 'mp4' : 'webm';
    window.MediaRecorder = class extends NativeRecorder {
      constructor(stream, options) {
        const format = showcaseFormat === 'mp4' ? { mimeType: mp4Mime, videoBitsPerSecond: 2000000 } : {};
        super(stream, { ...options, ...format });
      }
      start(timeslice) {
        const recorder = this.soundRecorder = new NativeRecorder(new MediaStream(this.stream.getAudioTracks()),
          { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
        const parts = [];
        recorder.addEventListener('dataavailable', ({ data }) => { if (data.size) parts.push(data); });
        recorder.addEventListener('stop', () => { showcaseBlobs.sound = new Blob(parts, { type: recorder.mimeType }); });
        window.captureStarted = performance.now();
        recorder.start();
        super.start(timeslice);
      }
      stop() {
        if (this.soundRecorder.state === 'recording') this.soundRecorder.stop();
        super.stop();
      }
    };
    const createUrl = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (blob instanceof Blob && blob.type.startsWith('video/')) showcaseBlobs[showcaseFormat] ??= blob;
      return createUrl(blob);
    };
  ` });
  await send('Page.navigate', { url: url.href });
  await until('window.__airStrings && document.querySelector("#goPtr")');
  await click('#goPtr');
  await until('__airStrings.stats().audio === "worklet"');
  if (verifyRelease) await verifyReleasedShowcase();
  else await performShowcase();
} finally {
  chrome.kill();
}

async function performShowcase() {
  assert.equal(await evaluate('__airStrings.strings().length'), layout.length);
  const capabilities = await evaluate(`({
    scales: [...document.querySelector('#sScale').options].map(option => option.text),
    presets: [...document.querySelector('#sTimbre').options].map(option => option.text),
    cameraOff: !document.querySelector('#cam').srcObject,
    availableMp4: showcaseMp4, format: showcaseFormat
  })`);
  assert.ok(capabilities.cameraOff);
  console.log(JSON.stringify({ resolution: [width, height], notes: expected.length, ...capabilities }));
  await evaluate('document.querySelector("#stage").focus()');
  await play('1=');
  await until('__airStrings.strings()[0].vib && __airStrings.strings()[11].vib');
  await wait(3300);

  await evaluate(`(async () => {
    const { Audio } = await import('/src/audio/audio-engine.js');
    const port = Audio.node.port, original = port.postMessage;
    window.played = []; window.animated = new Set(); window.captureFrameIntervals = [];
    port.postMessage = function (note) {
      if (note.type === 'pluck') played.push({ frequency: note.frequency, frame: note.frame, at: performance.now() });
      return original.call(this, note);
    };
    window.observing = true;
    let previous;
    function observe(at) {
      if (!observing) return;
      if (previous !== undefined) captureFrameIntervals.push(at - previous);
      previous = at;
      __airStrings.strings().forEach((string, index) => { if (string.vib) animated.add(index); });
      requestAnimationFrame(observe);
    }
    requestAnimationFrame(observe);
  })()`);
  await click('#bRec');
  await until('document.querySelector("#bRec").getAttribute("aria-pressed") === "true"');
  await click('#bFocus');
  await evaluate('document.querySelector("#stage").focus()');
  const start = performance.now() + lead * 1000;
  for (const event of score) {
    await wait(Math.max(0, start + event.at * 1000 - performance.now()));
    if (event.volume !== undefined) {
      await evaluate(`(() => {
        const volume = document.querySelector('#sVol');
        volume.value = ${event.volume};
        volume.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    }
    await play(event.voicing);
    if (Math.abs(event.at - 12 * barBeats * secondsPerBeat) < .001) {
      await evaluate(`setTimeout(() => document.querySelector('#stage').toBlob(blob => {
        showcaseBlobs.poster = blob;
      }, 'image/png'), 230)`);
    }
  }
  await wait(Math.max(0, start + length * 1000 - performance.now()));
  await click('#bRec');
  await until('showcaseBlobs[showcaseFormat] && showcaseBlobs.sound && showcaseBlobs.poster');
  const trace = await evaluate(`(() => {
    window.observing = false;
    return { played, captureStarted, animated: [...animated], renderIntervals: captureFrameIntervals.sort((a, b) => a - b) };
  })()`);
  assert.equal(trace.played.length, expected.length, 'Every score note must be scheduled by the actual instrument');
  trace.played.forEach(({ frequency: played }, i) => {
    assert.ok(Math.abs(1200 * Math.log2(played / expected[i])) < .05, `Unexpected pitch at score note ${i + 1}`);
  });
  assert.equal(trace.animated.length, layout.length, 'Every string must visibly react during the performance');
  assert.ok(await evaluate('!document.querySelector("#cam").srcObject'), 'The camera must remain off throughout the take');
  const media = {};
  media.posterBytes = await saveBlob('poster', 'neon-reverie-poster.png');
  media.soundBytes = await saveBlob('sound', 'neon-reverie-audio.webm');
  const format = capabilities.format;
  const bytes = await saveBlob(format, `neon-reverie.${format}`);
  const firstNoteSeconds = (trace.played[0].at - trace.captureStarted) / 1000;
  const video = await verifyVideo(format, firstNoteSeconds);
  assert.equal(video.width, width);
  assert.equal(video.height, height);
  assert.ok(video.duration >= 30 && video.duration <= 45);
  assert.ok(video.peak > .02 && video.peak < .85, `${format} peak ${video.peak}`);
  assert.ok(Array.from({ length: 32 }, (_, second) => video.wholeSecondRms[second + Math.ceil(firstNoteSeconds)]).every(level => level > .0004), `${format} has a silent section`);
  assert.ok(video.frames > 250 && video.motionSamples > 40 && video.maxFrameGap < .35, `Unexpected frame motion in ${format}: ${JSON.stringify(video)}`);
  assert.deepEqual(video.codecs, format === 'webm' ? ['V_VP8', 'A_OPUS'] : ['avc1', 'mp4a']);
  media[format] = { ...video, bytes };
  console.log(JSON.stringify({ format, duration: video.duration, peak: video.peak, frames: video.frames, maxFrameGap: video.maxFrameGap }));
  media.contactBytes = await saveBlob('contact', 'neon-reverie-contact.png');
  media.sound = await verifyAudio(firstNoteSeconds);
  assert.ok(media.sound.peak > .02 && media.sound.peak < .85 && media.sound.duration >= 30);
  assert.ok(Math.abs(media.sound.firstNoteSeconds - firstNoteSeconds) < .35, 'The first note must follow the planned opening hold');
  await saveBlob('audition', 'neon-reverie-audition.wav');
  const intervals = trace.renderIntervals;
  const report = { width, height, tempo: 100, bars: bars.length, notes: expected.length, firstNoteSeconds, capabilities, media,
    browser: await evaluate('navigator.userAgent'),
    render: { frames: intervals.length, medianMs: intervals[Math.floor(intervals.length * .5)],
      p95Ms: intervals[Math.floor(intervals.length * .95)], maxMs: intervals.at(-1) } };
  assert.deepEqual(errors, [], 'Showcase browser errors');
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ notes: report.notes, render: report.render, output }));
}
