import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const baseline = process.argv.includes('--baseline');
const soak = process.argv.includes('--soak');
const liveModel = process.argv.includes('--live-model');
const appUrl = process.env.AIRSTRINGS_URL ?? 'http://127.0.0.1:5173/';
const output = resolve(process.env.AIRSTRINGS_QA_OUTPUT ?? `artifacts/website-qa/${soak ? 'soak' : 'latest'}`);
await mkdir(output, { recursive: true });
const profile = await mkdtemp(resolve(output, 'chrome-'));
const chromePath = process.env.AIRSTRINGS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-pipe', '--disable-background-networking',
  '--no-first-run', '--mute-audio', `--user-data-dir=${profile}`, 'about:blank'
], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
try {
  await run();
} finally {
  chrome.kill();
}

async function run() {
  const pending = new Map(), errors = [], failedAssets = [], externalRequests = [];
  let sequence = 0, sessionId, remainder = '';
  const fixtureModel = Buffer.from(`
    export const FilesetResolver = { forVisionTasks: async () => null };
    export const HandLandmarker = { createFromOptions: async () => ({
      detectForVideo(surface) {
        if (window.failCameraInference) throw new Error('Synthetic inference failure');
        if (!(surface instanceof HTMLCanvasElement)) throw new Error('Expected a shared camera snapshot');
        const { width, height } = surface;
        const color = surface.getContext('2d').getImageData(Math.round(.54 * width), Math.round(.25 * height), 1, 1).data;
        if (color[0] < 180 || color[1] < 180) return { landmarks: [] };
        const points = Array.from({ length: 21 }, () => ({ x: .56, y: .40 }));
        points[5].x = .52; points[17].x = .60; points[9].y = .30;
        points[7] = { x: .54, y: .30 }; points[8] = { x: .54, y: .25 };
        points[4] = { x: .64, y: .28 };
        return { landmarks: [points], handedness: [[{ categoryName: 'Left', score: .98 }]] };
      },
      close() {}
    }) };
  `).toString('base64');
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    const messages = (remainder + chunk).split('\0');
    remainder = messages.pop();
    for (const wire of messages) {
      const message = JSON.parse(wire);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args);
      if (liveModel && message.method === 'Network.requestWillBeSent') {
        const { url, method, hasPostData } = message.params.request;
        if (/^https?:/.test(url) && new URL(url).origin !== new URL(appUrl).origin) {
          externalRequests.push({ url, method, hasPostData });
        }
      }
      if (message.method === 'Network.responseReceived') {
        const { response, type } = message.params;
        if (response.status >= 400 && ['Document', 'Script', 'Stylesheet', 'Image', 'Media', 'Font'].includes(type) &&
            new URL(response.url).origin === new URL(appUrl).origin) failedAssets.push(response.url);
      }
      if (message.method === 'Fetch.requestPaused') {
        void send('Fetch.fulfillRequest', { requestId: message.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' },
            { name: 'Access-Control-Allow-Origin', value: '*' }], body: fixtureModel }).catch(error => errors.push(error.message));
      }
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      clearTimeout(request.timeout);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });
  chrome.on('error', error => console.error(error));
  chrome.stdio[3].on('error', error => console.error(error.message));
  function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        const detail = liveModel ? `\n${JSON.stringify({ externalRequests, errors })}` : '';
        reject(new Error(`Chrome did not respond to ${method}${detail}`));
      }, liveModel ? 30000 : 12000);
      pending.set(id, { resolve, reject, timeout });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  const { targetInfos } = await send('Target.getTargets');
  const { targetId } = targetInfos.find(target => target.type === 'page');
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description);
    return response.result.value;
  }
  async function until(expression, description = expression) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await evaluate(expression)) return;
      await wait(75);
    }
    const page = await evaluate(`({
      stats: window.__airStrings?.stats(),
      recorder: window.recordings?.map(r => ({ state: r.recorder.state, events: r.events,
        tracks: r.stream.getTracks().map(t => t.readyState) })),
      recordButton: document.querySelector('#bRec')?.outerHTML,
      bytes: window.recordedBlob?.size,
      pointerTrace: window.pointerTrace
    })`);
    assert.fail(`${description}\n${JSON.stringify({ page, errors, externalRequests })}`);
  }
  async function mouse(type, x, y, button = 'none', buttons = 0, modifiers = 0) {
    await send('Input.dispatchMouseEvent', { type, x, y, button, buttons, modifiers, clickCount: button === 'none' ? 0 : 1 });
  }
  async function key(key) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }
  async function touch(type, x, y) {
    await send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y, id: 1 }] });
  }
  async function capture(metrics) {
    const stats = await evaluate('__airStrings.stats()');
    assert.ok(stats.lastPluck.displayed >= stats.lastPluck.start, 'visuals begin at or after the scheduled onset');
    metrics.visualFrameDelayMs = stats.lastPluck.displayed - stats.lastPluck.start;
  }
  async function center(selector) {
    return evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.scrollIntoView({ block: 'nearest' });
      const { x, y, width, height } = element.getBoundingClientRect(); return [x + width / 2, y + height / 2]; })()`);
  }
  async function click(selector) {
    const [x, y] = await center(selector);
    await mouse('mousePressed', x, y, 'left', 1);
    await mouse('mouseReleased', x, y, 'left');
  }
  async function screenshot(name) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(output, `${baseline ? 'baseline' : 'studio'}-${name}.png`), Buffer.from(data, 'base64'));
  }
  async function field(selector, value) {
    await evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (element.type === 'checkbox') element.checked = ${JSON.stringify(value)}; else element.value = ${JSON.stringify(value)};
      element.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  async function clearStage() {
    await click('#bClear');
    await until('document.querySelector("#clearDialog").open');
    await click('#confirmClear');
    await until('__airStrings.strings().length === 0');
  }
  async function recordingSize() {
    return evaluate(`(async () => {
      const blob = recordedBlob, video = document.createElement('video');
      video.src = URL.createObjectURL(blob);
      const context = new AudioContext();
      const analyser = context.createAnalyser(), sink = context.createGain();
      sink.gain.value = 0;
      context.createMediaElementSource(video).connect(analyser).connect(sink).connect(context.destination);
      const pcm = new Float32Array(analyser.fftSize);
      try {
        await context.resume();
        await video.play();
        let peak = 0, rms = 0;
        const deadline = performance.now() + 5000;
        do {
          analyser.getFloatTimeDomainData(pcm);
          let sum = 0;
          for (const value of pcm) {
            peak = Math.max(peak, Math.abs(value));
            sum += value * value;
          }
          rms = Math.max(rms, Math.sqrt(sum / pcm.length));
          if (video.ended) break;
          await new Promise(resolve => setTimeout(resolve, 12));
        } while (performance.now() < deadline);
        const codecs = new TextDecoder().decode(await blob.arrayBuffer());
        return { width: video.videoWidth, height: video.videoHeight, audio: codecs.includes('A_OPUS'),
          video: codecs.includes('V_VP8'), peak, rms };
      } finally {
        video.pause(); URL.revokeObjectURL(video.src);
        await context.close();
      }
    })()`);
  }
  async function assertRecordedSignal(width, height) {
    const { peak, rms, ...format } = await recordingSize();
    assert.deepEqual(format, { width, height, audio: true, video: true });
    assert.ok(peak > .003 && peak < .90 && rms > .0003, `Decoded Opus is silent or out of range (peak ${peak}, RMS ${rms})`);
    console.log(JSON.stringify({ recording: [width, height], decodedPeak: peak, decodedWindowRms: rms }));
  }
  async function savePerformance() {
    const size = await evaluate('recordedBlob.size');
    const fragments = [];
    for (let offset = 0; offset < size; offset += 49152) {
      fragments.push(await evaluate(`(async () => btoa(String.fromCharCode(...new Uint8Array(
        await recordedBlob.slice(${offset}, ${offset + 49152}).arrayBuffer()))))()`));
    }
    await writeFile(resolve(output, 'browser-performance.webm'), Buffer.concat(fragments.map(part => Buffer.from(part, 'base64'))));
  }
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.setDownloadBehavior', { behavior: 'deny' });
  await send('Network.enable');
  if (liveModel) {
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
        if (constraints.audio !== false) throw new Error('Expected video-only capture');
        const canvas = document.createElement('canvas');
        canvas.width = 320; canvas.height = 180;
        const ctx = canvas.getContext('2d');
        let frame = 0;
        setInterval(() => {
          ctx.fillStyle = frame++ % 2 ? '#444' : '#555';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }, 33);
        const stream = canvas.captureStream(30);
        window.liveModelTrack = stream.getVideoTracks()[0];
        return stream;
      } });
    ` });
    await send('Page.navigate', { url: appUrl });
    await until('window.__airStrings && document.querySelector("#goCam")');
    await click('#goCam');
    await until('document.querySelector("#statusTxt").textContent === "Hands: 0"');
    await wait(2000);
    assert.equal(await evaluate('document.querySelector("#statusTxt").textContent'), 'Hands: 0');
    await click('#bCam');
    assert.equal(await evaluate('liveModelTrack.readyState'), 'ended');
    const allowed = [
      /^https:\/\/fonts\.googleapis\.com\/css2\?/,
      /^https:\/\/fonts\.gstatic\.com\/s\//,
      /^https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@0\.10\.14\/(?:vision_bundle\.mjs|wasm\/[\w-]+\.(?:js|wasm))$/,
      /^https:\/\/storage\.googleapis\.com\/mediapipe-models\/hand_landmarker\/hand_landmarker\/float16\/1\/hand_landmarker\.task$/
    ];
    assert.ok(externalRequests.some(request => request.url.endsWith('.wasm')));
    assert.ok(externalRequests.some(request => request.url.endsWith('.task')));
    for (const request of externalRequests) {
      assert.equal(request.method, 'GET');
      assert.ok(!request.hasPostData && allowed.some(pattern => pattern.test(request.url)), request.url);
    }
    assert.deepEqual(errors, [], 'Live model browser errors');
    console.log(JSON.stringify({ liveModel: true, externalRequests }, null, 2));
    return;
  }
  // Match both runs without third-party requests. Camera scenarios use synthetic input.
  await send('Network.setBlockedURLs', { urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*',
    'https://cdn.jsdelivr.net/*', 'https://storage.googleapis.com/*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const Recorder = window.MediaRecorder;
    window.recordings = [];
    window.pointerTrace = [];
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      document.addEventListener(type, event => {
        pointerTrace.push([type, event.target.id, event.pointerId, event.button, event.clientX, event.clientY]);
        if (pointerTrace.length > 20) pointerTrace.shift();
      }, true);
    }
    window.MediaRecorder = class extends Recorder {
      constructor(stream, options) {
        super(stream, options);
        const events = [];
        recordings.push({ stream, recorder: this, events });
        for (const name of ['start', 'stop', 'dataavailable', 'error']) {
          this.addEventListener(name, event => events.push([name, event.data?.size ?? event.error?.message ?? null]));
        }
      }
    };
    const createUrl = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (blob instanceof Blob) window.recordedBlob = blob;
      return createUrl(blob);
    };
    window.captureRequests = [];
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true, value: async constraints => {
        captureRequests.push(constraints);
        throw new DOMException('Synthetic denial', 'NotAllowedError');
      }
    });
    window.perfProbe = { gradient: 0, sin: 0, stroke: 0 };
    for (const method of ['createRadialGradient', 'createLinearGradient']) {
      const original = CanvasRenderingContext2D.prototype[method];
      CanvasRenderingContext2D.prototype[method] = function (...args) {
        perfProbe.gradient++;
        return original.apply(this, args);
      };
    }
    const sin = Math.sin;
    Math.sin = value => { perfProbe.sin++; return sin(value); };
    const stroke = CanvasRenderingContext2D.prototype.stroke;
    CanvasRenderingContext2D.prototype.stroke = function (...args) {
      perfProbe.stroke++;
      return stroke.apply(this, args);
    };
  ` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (!baseline) {
    for (const path of ['qa/private/', '.git/config', '.phase-qa/', 'artifacts/website-qa/latest/browser-performance.webm',
      '.env', '.env.local', 'docs/private/', 'src/%2e%2e/package.json']) {
      assert.equal((await fetch(new URL(path, appUrl))).status, 404, path + ' must stay outside the local web surface');
    }
    const response = await fetch(appUrl, { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const policy = response.headers.get('content-security-policy');
    assert.match(policy, /frame-ancestors 'none'/);
    assert.match(policy, /script-src 'self' 'wasm-unsafe-eval'/);
    assert.match(policy, /connect-src 'self'/);
    assert.doesNotMatch(policy, /'unsafe-inline'|'unsafe-eval'/);
    assert.equal((await fetch(appUrl, { method: 'POST' })).status, 405);
    const otherHost = await new Promise((resolve, reject) => {
      get(appUrl, { headers: { Host: 'other.invalid' } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(otherHost, 403);
  }
  await send('Page.navigate', { url: appUrl });
  await until('window.__airStrings && document.fonts.status === "loaded"', 'The served app failed to load');
  await screenshot('desktop-intro');
  if (!baseline) {
    assert.deepEqual(await evaluate('captureRequests'), []);
    assert.equal(await evaluate('recordings.length'), 0);
    assert.deepEqual(await evaluate(`['camera', 'microphone', 'geolocation'].map(
      name => document.featurePolicy.allowsFeature(name))`), [true, false, false]);
    await click('#goCam');
    await until('document.querySelector("#statusTxt").textContent.includes("Camera blocked")');
    assert.equal(await evaluate('!document.querySelector("#intro").hidden'), true);
    const requests = await evaluate('captureRequests');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].audio, false);
  }
  await click('#goPtr');
  await until('document.querySelector("#intro").hidden');
  if (!baseline) assert.equal(await evaluate('document.querySelector("#statusTxt").textContent'), 'Pointer mode');
  if (!baseline) await until('__airStrings.stats().audio === "worklet"', 'Chromium never initialized the AudioWorklet');
  await screenshot('desktop-idle');
  assert.equal(await evaluate('__airStrings.strings().length'), 3);
  if (!baseline) {
    await until('__airStrings.stats().lesson === "play"');
    await key('1');
    await until('__airStrings.stats().lesson === "place"', 'A keyboard note should advance guided practice');
  }
  await mouse('mousePressed', 175, 390, 'left', 1);
  await wait(60);
  await mouse('mouseMoved', 1160, 390, 'left', 1);
  await wait(60);
  await mouse('mouseReleased', 1160, 390, 'left');
  await until('__airStrings.strings().length === 4', 'Mouse draw must commit a string');
  if (!baseline) await until('__airStrings.stats().lesson === "done"');
  const beforeSweep = await evaluate('__airStrings.stats().plucks');
  await mouse('mouseMoved', 680, 345);
  await wait(50);
  await mouse('mouseMoved', 680, 420);
  await until(`__airStrings.stats().plucks > ${beforeSweep}`, 'Crossing a string must pluck');
  if (!baseline) await until('__airStrings.stats().lastPluck?.displayed !== null');
  await screenshot('desktop-active');
  const metrics = await evaluate(`new Promise(resolve => {
    perfProbe.gradient = 0;
    perfProbe.sin = 0;
    const intervals = [];
    let previous;
    function count(timestamp) {
      if (previous !== undefined) intervals.push(timestamp - previous);
      previous = timestamp;
      if (intervals.length < 45) return requestAnimationFrame(count);
      intervals.sort((a, b) => a - b);
      resolve({ frames: intervals.length, medianFrameMs: intervals[22], p95FrameMs: intervals[42], ...perfProbe });
    }
    requestAnimationFrame(count);
  })`);
  await click('#bSet');
  await until('!document.querySelector("#panel").hidden');
  await screenshot('desktop-settings');
  if (!baseline) {
    await capture(metrics);
    metrics.minimumPanelContrast = await evaluate(`(() => {
      const channels = color => color.match(/[\\d.]+/g).map(Number);
      const luminance = rgb => rgb.slice(0, 3).reduce((sum, value, i) => {
        const s = value / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
      }, 0);
      const panel = document.querySelector('#panel');
      const background = channels(getComputedStyle(panel).backgroundColor);
      const whiteBackdrop = background.slice(0, 3).map(channel => channel * background[3] + 255 * (1 - background[3]));
      const colors = [...panel.querySelectorAll('.head h2, .row label, .checks label, .keys')];
      return Math.min(...colors.map(element =>
        (luminance(channels(getComputedStyle(element).color)) + .05) / (luminance(whiteBackdrop) + .05)));
    })()`);
    assert.ok(metrics.minimumPanelContrast >= 4.5, 'settings copy has contrast over a bright camera backdrop');
    assert.equal(await evaluate('document.activeElement.id'), 'bClose');
    await key('Tab');
    assert.equal(await evaluate('document.activeElement.id'), 'sScale');
    await key('Escape');
    assert.equal(await evaluate('document.activeElement.id'), 'bSet');
    await mouse('mousePressed', 175, 390, 'left', 1);
    await mouse('mouseMoved', 265, 405, 'left', 1);
    await mouse('mouseReleased', 265, 405, 'left');
    await until('__airStrings.strings()[3].a.x === 265', 'Grip must reposition the string endpoint');
    assert.ok(await evaluate('Number.isInteger(__airStrings.stats().selection)'));
    await screenshot('desktop-endpoint-edit');
    await mouse('mousePressed', 700, 398, 'right', 2);
    await mouse('mouseReleased', 700, 398, 'right');
    await until('__airStrings.strings().length === 3', 'Right click must delete the string');
    await click('#bUndo');
    await until('__airStrings.strings().length === 4');

    await click('#bRec');
    await until('document.querySelector("#bRec").getAttribute("aria-pressed") === "true"');
    assert.deepEqual(await evaluate('recordings[0].stream.getTracks().map(t => t.kind).sort()'), ['audio', 'video']);
    await evaluate(`(async () => {
      const { Audio } = await import('/src/audio/audio-engine.js');
      const { signalPeak } = await import('/src/recording.js');
      const samples = new Float32Array(Audio.meter.fftSize);
      window.liveTapPeak = 0;
      window.probeTimer = setInterval(() => {
        Audio.meter.getFloatTimeDomainData(samples);
        liveTapPeak = Math.max(liveTapPeak, signalPeak(samples));
      }, 12);
    })()`);
    const beforeMouseTake = await evaluate('__airStrings.stats().plucks');
    await mouse('mouseMoved', 660, 360);
    await wait(120);
    await mouse('mouseMoved', 660, 430);
    await until(`__airStrings.stats().plucks > ${beforeMouseTake} && Number.isFinite(__airStrings.stats().lastPluck?.start)`);
    await until('liveTapPeak > .005', 'The shared speaker and recording mix must carry synth audio');
    metrics.recordingMixPeak = await evaluate('clearInterval(probeTimer); liveTapPeak');
    await wait(260);
    await until('recordings[0].events.some(([name, size]) => name === "dataavailable" && size > 1000)', 'MediaRecorder must emit a media chunk');
    await click('#bRec');
    await until('window.recordedBlob && recordings[0].stream.getTracks().every(t => t.readyState === "ended")');
    await assertRecordedSignal(1440, 900);
    await savePerformance();
    await until('document.querySelector("#hint").textContent === "Recording saved locally."');
    await field('#sFormat', 'portrait');
    await until('!document.querySelector("#frameGuide").hidden');
    await screenshot('desktop-portrait-guide');
    await evaluate('window.recordedBlob = null');
    await click('#bRec');
    await until('recordings.length === 2 && recordings[1].stream.getAudioTracks()[0].readyState === "live"');
    await click('#bFocus');
    assert.equal(await evaluate('document.querySelector("#bRec").getBoundingClientRect().width > 0'), true, 'Focus keeps Stop reachable');
    const beforeKeyboardTake = await evaluate('__airStrings.stats().plucks');
    await evaluate('document.querySelector("canvas").focus()');
    await key('1');
    await until(`__airStrings.stats().plucks === ${beforeKeyboardTake + 1} && Number.isFinite(__airStrings.stats().lastPluck?.start)`);
    await wait(360);
    await until('recordings[1].events.some(([name, size]) => name === "dataavailable" && size > 1000)');
    await click('#bRec');
    await until('window.recordedBlob && recordings[1].stream.getTracks().every(t => t.readyState === "ended")');
    await assertRecordedSignal(720, 1280);
    await field('#sFormat', 'stage');
    await key('Escape');

    await click('#bFocus');
    await until('document.querySelector(".bar").classList.contains("focused")');
    await key('Escape');
    await until('!document.querySelector(".bar").classList.contains("focused")');
    await click('#bSet');
    await click('.calibration:nth-of-type(3) summary');
    await field('#layoutName', 'Test take');
    await click('#layoutSave');
    await until('document.querySelector("#layoutStatus").textContent.includes("Saved")');
    assert.equal(await evaluate('JSON.parse(localStorage.getItem("airstrings.v1")).arrangements[0].strings.length'), 4);
    if (await evaluate('document.fullscreenEnabled')) {
      await click('#bFullscreen');
      await until(`!!document.fullscreenElement || document.querySelector('#hint').textContent.includes('Fullscreen is unavailable')`);
      if (await evaluate('!!document.fullscreenElement')) {
        await click('#bFullscreen');
        await until('!document.fullscreenElement', 'Fullscreen should exit from Settings');
        metrics.fullscreen = 'native enter and exit';
      } else metrics.fullscreen = 'headless fallback';
    }
    await key('Escape');
    await click('#bClear');
    await key('Escape');
    assert.equal(await evaluate('__airStrings.strings().length'), 4, 'Closing Clear must leave the original arrangement');
    await clearStage();
    await click('#bSet');
    await click('#layoutLoad');
    await until('__airStrings.strings().length === 4');
    await key('Escape');
    await click('#bHelp');
    await until('!document.querySelector("#goBack").hidden');
    await click('#goBack');
    await until('__airStrings.stats().lesson === "play"');
    await click('#lessonSkip');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
    metrics.qualityTiers = [];
    for (const [tier, quality] of ['Low', 'Balanced', 'High', 'Ultra'].entries()) {
      await field('#sQuality', String(tier));
      await until(`__airStrings.stats().quality === "${quality}"`);
      metrics.qualityTiers.push(await evaluate(`new Promise(resolve => {
        document.querySelector('#layoutLoad').click();
        const canvas = document.querySelector('#stage');
        const samples = [];
        let frame = 0, last;
        perfProbe.stroke = 0;
        function sample(time) {
          if (last !== undefined) samples.push(time - last);
          last = time;
          if (frame % 12 === 0) {
            for (const key of '1234') canvas.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
          }
          if (++frame <= 45) return requestAnimationFrame(sample);
          samples.sort((a,b) => a-b);
          resolve({ quality: __airStrings.stats().quality, backingStore: [canvas.width, canvas.height],
            medianMs: samples[22], p95Ms: samples[42], strokes: perfProbe.stroke });
        }
        requestAnimationFrame(sample);
      })`));
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await field('#sQuality', 'auto');
    await clearStage();
    async function hands(hands, frames = 1, keepFeeding = false) {
      await evaluate(`(async () => {
        clearInterval(window.syntheticHandTimer);
        const hands = ${JSON.stringify(hands)};
        const result = {
          landmarks: hands.map(([x, , pinch, offset = 0]) => {
            const points = Array.from({ length: 21 }, () => ({ x, y: .52 + offset }));
            points[9].y = .42 + offset;
            points[5].x -= .04;
            points[17].x += .04;
            for (const i of [4, 8, 12, 16, 20]) points[i].y = .37 + offset;
            points[4].x += pinch ? .005 : .04;
            points[8].x -= pinch ? .005 : .04;
            return points;
          }),
          handedness: hands.map(([, categoryName]) => [{ categoryName, score: .98 }])
        };
        const feed = () => {
          const started = performance.now();
          __airStrings.feed(result);
          (window.poseTimes ??= []).push(performance.now() - started);
        };
        for (let i = 0; i < ${frames}; i++) {
          await new Promise(resolve => requestAnimationFrame(() => {
            feed();
            requestAnimationFrame(resolve);
          }));
        }
        if (${keepFeeding}) window.syntheticHandTimer = setInterval(feed, 33);
      })()`);
    }
    const bothPinched = [[.72, 'Left', true], [.28, 'Right', true]];
    const bothOpen = [[.72, 'Left', false], [.28, 'Right', false]];
    await hands([]);
    assert.equal(await evaluate('__airStrings.stats().detected'), 0);
    await hands(bothOpen, 4, true);
    await hands([bothPinched[0], bothOpen[1]], 3, true);
    await until('__airStrings.stats().previewFeedback.startsWith("First endpoint acquired")');
    await hands(bothPinched, 6, true);
    await until('__airStrings.stats().preview === "TWO_HAND_PREVIEW"');
    await screenshot('desktop-synthetic-preview');
    await hands([[.72, 'Left', false]]);
    assert.equal(await evaluate('__airStrings.stats().preview'), 'TRACKING_GAP');
    await until('__airStrings.stats().previewFeedback === "Lost an endpoint"');
    assert.equal(await evaluate('__airStrings.strings().length'), 0);
    await hands(bothOpen, 4, true);
    await hands(bothPinched, 6, true);
    await until('__airStrings.stats().previewArmed === true', 'A stable preview must arm before release');
    await hands([bothPinched[0]]);
    assert.equal(await evaluate('__airStrings.stats().detected'), 1);
    assert.equal(await evaluate('__airStrings.stats().preview'), 'TRACKING_GAP');
    await hands(bothPinched, 2, true);
    await until('__airStrings.stats().preview === "TWO_HAND_PREVIEW"');
    const oneOpen = [[.72, 'Left', false], [.28, 'Right', true]];
    await hands(oneOpen);
    assert.equal(await evaluate('__airStrings.stats().preview'), 'COMMIT_PENDING');
    const beforeHandRelease = await evaluate('__airStrings.stats().plucks');
    await hands(oneOpen, 2);
    await until('__airStrings.strings().length === 1', 'Confirmed hand release must commit');
    assert.equal(await evaluate('__airStrings.stats().plucks'), beforeHandRelease, 'Hand creation must be quiet');

    await hands([]);
    const hover = [[.52, 'Left', false, 0]];
    await hands(hover, 3);
    const beforeHover = await evaluate('__airStrings.stats().plucks');
    for (let i = 0; i < 10; i++) await hands([[.52, 'Left', false, i % 2 ? .0033 : -.0033]]);
    assert.equal(await evaluate('__airStrings.stats().plucks'), beforeHover, 'Ten near-string jitter samples must stay quiet');
    await hands([[.52, 'Left', false, -.07]], 3);
    await hands([[.52, 'Left', false, .085]], 3);
    assert.equal(await evaluate('__airStrings.stats().plucks'), beforeHover + 1, 'One index sweep must make one note');
    await until('Number.isFinite(__airStrings.stats().lastPluck?.displayed)');
    const handPeak = await evaluate(`(async () => {
      const { Audio } = await import('/src/audio/audio-engine.js');
      const { signalPeak } = await import('/src/recording.js');
      const samples = new Float32Array(Audio.meter.fftSize);
      Audio.meter.getFloatTimeDomainData(samples);
      return signalPeak(samples);
    })()`);
    assert.ok(handPeak > .001 && handPeak < .90, 'Hand-triggered note must reach the same limited audio tap: ' + handPeak);
    console.log(JSON.stringify({ handPluckPeak: handPeak }));
    await key('p');
    await until('__airStrings.stats().handsPaused === true');
    await hands([[.52, 'Left', false, -.08]], 3);
    assert.equal(await evaluate('__airStrings.stats().plucks'), beforeHover + 1, 'Paused input stays quiet');
    await key('p');
    await until('__airStrings.stats().handsPaused === false');
    await key('d');
    await hands(hover, 3, true);
    await key('r');
    await screenshot('desktop-tracking-debug');
    await hands([]);
    await key('d');

    const priorSweeps = await evaluate('__airStrings.stats().plucks');
    await hands([[.47, 'Left', false, -.045]], 4);
    await hands([[.48, 'Left', false, -.029]]);
    await hands([[.49, 'Left', false, -.013]]);
    await hands([[.50, 'Left', false, .0065]]);
    assert.equal(await evaluate('__airStrings.stats().plucks'), priorSweeps + 1, 'A gradual diagonal swipe can end inside the old dead zone');
    await hands([[.50, 'Left', false, .105]], 5, true);
    await wait(110);
    await hands([[.47, 'Left', false, -.08]], 3);
    assert.equal(await evaluate('__airStrings.stats().plucks'), priorSweeps + 2, 'A fast reverse swipe must produce one note');
    await hands([]);
    await hands([[.76, 'Left', false, -.05]], 4);
    await hands([[.76, 'Left', false, .06]], 3);
    assert.equal(await evaluate('__airStrings.stats().plucks'), priorSweeps + 2, 'Endpoint crossings stay quiet');
    await hands([[.47, 'Left', false, -.07]], 4);
    await hands([]);
    await hands([[.47, 'Left', false, .07]], 4);
    assert.equal(await evaluate('__airStrings.stats().plucks'), priorSweeps + 2, 'Tracking loss never bridges a crossing');
    await hands([]);

    const existing = await evaluate('__airStrings.strings()[0]');
    const clearEndpoint = [.54, 'Left', true, .16];
    await hands([[.54, 'Left', false, .16], bothOpen[1]], 4);
    await hands([clearEndpoint, bothOpen[1]], 3);
    await hands([clearEndpoint, bothPinched[1]], 6, true);
    await until('__airStrings.stats().previewArmed === true', 'A free first endpoint takes precedence over grabbing an existing string');
    await hands([[.54, 'Left', false, .16], bothPinched[1]], 3);
    await until('__airStrings.strings().length === 2');
    const retained = await evaluate('__airStrings.strings()[0]');
    assert.deepEqual({ a: retained.a, b: retained.b }, { a: existing.a, b: existing.b });
    await hands([]);
    const beforeHeldSweep = await evaluate('__airStrings.stats().plucks');
    await mouse('mousePressed', Math.round(retained.a.x), Math.round(retained.a.y), 'left', 1);
    await hands([[.459, 'Left', false, -.04]], 4);
    await hands([[.459, 'Left', false, .13]], 3);
    await mouse('mouseReleased', Math.round(retained.a.x), Math.round(retained.a.y), 'left');
    assert.equal(await evaluate('__airStrings.stats().plucks'), beforeHeldSweep + 1, 'A held string stays quiet while another string is crossed');
    await hands([]);
    await key('z');
    await until('__airStrings.strings().length === 1');

    await click('#bSet');
    await click('.calibration:nth-of-type(2) summary');
    await field('#sMirror', false);
    await until('__airStrings.stats().mirrored === false');
    await field('#sMirror', true);
    await hands(hover, 4, true);
    await click('#sampleOpen');
    await until('document.querySelector("#calibrationStatus").textContent.includes("Open pose saved")');
    await hands([[.52, 'Left', true]], 4, true);
    await click('#samplePinch');
    await until('document.querySelector("#calibrationStatus").textContent.includes("threshold set")');
    await screenshot('desktop-calibration');
    await click('#guidedHands');
    await until('__airStrings.stats().guidedPhase === "open"');
    await hands(bothOpen, 9, true);
    await until('__airStrings.stats().guidedPhase === "pinch"');
    await hands(bothPinched, 8, true);
    await until('__airStrings.stats().guidedPhase === "release"');
    await hands(bothOpen, 9, true);
    await until('__airStrings.stats().guidedPhase === "move"');
    await hands([[.65, 'Left', false, .09], [.35, 'Right', false, .09]], 5, true);
    await until('__airStrings.stats().guidedPhase === "practice"');
    await until('document.querySelector("#hint").textContent.startsWith("5 of 5")');
    await screenshot('desktop-guided-practice');
    await hands([[.52, 'Left', false, .10]], 4, true);
    await hands([[.52, 'Left', false, .22]], 3, true);
    await until('document.querySelector("#guidedStatus").textContent.includes("One crossing accepted")');
    await wait(150);
    await hands([[.52, 'Left', false, .10]], 3, true);
    await until('document.querySelector("#guidedStatus").textContent.includes("Calibration saved")');
    await click('#bSet');
    await click('#exportHands');
    const diagnostic = await evaluate('recordedBlob.text().then(JSON.parse)');
    assert.equal(diagnostic.version, 1);
    assert.ok(diagnostic.settings.pluckSpeed <= 175, 'Fast practice swipes must not raise the existing threshold');
    assert.ok(diagnostic.events.length <= 360);
    assert.ok(diagnostic.events.some(event => event.type === 'note' && event.scheduled && Number.isFinite(event.frequency)));
    assert.ok(diagnostic.events.some(event => event.type === 'crossing' && event.intersection && event.from?.length === 2));
    assert.ok(diagnostic.events.some(event => event.type === 'tracking' && event.hands?.[0]?.rawIndex?.length === 2));
    assert.ok(diagnostic.events.every(event => event.source === 'synthetic'));
    assert.ok(!JSON.stringify(diagnostic).match(/data:|cookie|password|deviceId/i));
    await click('#resetHands');
    assert.equal(await evaluate('document.querySelector("#sPluck").value'), '175');
    await hands([]);
    await click('.calibration:nth-of-type(2) summary');
    await click('.calibration:nth-of-type(1) summary');
    await field('#sTimbre', 'electric');
    await evaluate(`(async () => {
      const { Audio } = await import('/src/audio/audio-engine.js');
      window.auditionNotes = [];
      const send = Audio.sendPluck;
      Audio.sendPluck = function(event) {
        auditionNotes.push({ engine: event.engine, frequency: event.frequency, seed: event.seed, timbre: event.timbre });
        return send.call(this, event);
      };
    })()`);
    for (const [button, engine] of [['#aReference', 'reference'], ['#aStudio', 'studio']]) {
      await click(button);
      await until(`auditionNotes.some(note => note.engine === '${engine}' && note.seed === 17041)`,
        'The comparison button must drive the real synth');
      await until(`!document.querySelector('${button}').disabled`);
    }
    assert.deepEqual(
      await evaluate('auditionNotes.filter(note => note.engine === "reference").map(note => note.frequency)'),
      await evaluate('auditionNotes.filter(note => note.engine === "studio").map(note => note.frequency)'),
      'Live A/B must play the same pitches'
    );
    assert.equal(await evaluate('auditionNotes.find(note => note.engine === "studio").timbre'), 'electric');
    await screenshot('desktop-audio-comparison');
    metrics.syntheticPoseProcessing = await evaluate(`(() => {
      const times = poseTimes.slice().sort((a, b) => a - b);
      return { samples: times.length, medianMs: times[Math.floor(times.length * .5)],
        p95Ms: times[Math.floor(times.length * .95)] };
    })()`);
    await key('Escape');
    await send('Page.reload');
    await until('window.__airStrings && !document.querySelector("#intro").hidden');
    await click('#goPtr');
    await click('#bSet');
    await click('.calibration:nth-of-type(3) summary');
    await until('Array.from(document.querySelector("#layoutSelect").options).some(o => o.text === "Test take")');
    await click('#layoutLoad');
    await until('__airStrings.strings().length === 4');
    await click('#layoutDelete');
    await until('document.querySelector("#layoutStatus").textContent.includes("Deleted")');
    await key('Escape');
    await wait(280);

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await evaluate('localStorage.clear()');
    await send('Page.reload');
    await until('window.__airStrings && !document.querySelector("#intro").hidden');
    await screenshot('mobile-intro');
    assert.equal(await evaluate(`(() => { const r = document.querySelector('.welcome').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`), true);
    await touch('touchStart', ...await center('#goPtr'));
    await touch('touchEnd');
    await until('document.querySelector("#intro").hidden && !document.querySelector("#bMode").hidden');
    await until('__airStrings.stats().audio === "worklet"');
    await touch('touchStart', 38, 365);
    await touch('touchMove', 325, 365);
    await touch('touchEnd');
    await until('__airStrings.strings().length === 4', 'Touch release must commit');
    await touch('touchStart', 52, 421);
    await touch('touchMove', 320, 421);
    await touch('touchCancel');
    assert.equal(await evaluate('__airStrings.strings().length'), 4);
    await until('__airStrings.stats().lastPluck?.displayed !== null');
    assert.equal(await evaluate('__airStrings.stats().sparks'), 0);
    assert.equal(await evaluate('__airStrings.strings()[3].vib'), 0);
    await touch('touchStart', 170, 364);
    await until('__airStrings.strings().length === 3', 'Stationary touch hold must delete');
    await touch('touchEnd');
    await click('#bUndo');
    await until('__airStrings.strings().length === 4');
    await click('#bMode');
    const before = await evaluate('__airStrings.stats().plucks');
    await touch('touchStart', 172, 329);
    await touch('touchMove', 172, 405);
    await touch('touchEnd');
    await until(`__airStrings.stats().plucks > ${before}`, 'Touch pluck mode must sound a crossing');
    await click('#bSet');
    assert.equal(await evaluate(`(() => {
      const bar = document.querySelector('.bar').getBoundingClientRect();
      const panel = document.querySelector('#panel').getBoundingClientRect();
      return panel.top >= bar.bottom + 8 && panel.right <= innerWidth &&
        getComputedStyle(document.querySelector('#lesson')).display === 'none';
    })()`), true, 'The mobile drawer should sit below the toolbar without covering the active lesson');
    await screenshot('mobile-settings');
    await key('Escape');
    await screenshot('mobile-stage');

    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Emulation.setEmulatedMedia', { features: [] });
    await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await field('#sQuality', '1');
    await clearStage();
    async function drawDenseString(index) {
      const a = [130 + index * 19, 165 + index * 35];
      const b = [1190 - index * 39, 633 - index * 27];
      await mouse('mousePressed', ...a, 'left', 1, 1);
      await mouse('mouseMoved', ...b, 'left', 1, 1);
      await mouse('mouseReleased', ...b, 'left', 0, 1);
    }
    for (let i = 0; i < 12; i++) await drawDenseString(i);
    await until('__airStrings.strings().length === 12');
    const fullStage = await evaluate('__airStrings.strings().map(({ a, b }) => ({ a, b }))');
    await drawDenseString(12);
    await until('document.querySelector("#hint").textContent.includes("Stage full")');
    assert.deepEqual(await evaluate('__airStrings.strings().map(({ a, b }) => ({ a, b }))'), fullStage);
    await screenshot('laptop-stage-limit');
    await until('__airStrings.strings().every(string => string.vib === 0)');
    await screenshot('laptop-dense-stage');
    await evaluate('document.querySelector("#stage").focus()');
    await send('HeapProfiler.collectGarbage');
    const heapBefore = (await send('Runtime.getHeapUsage')).usedSize;
    const strokeCountBefore = await evaluate('perfProbe.stroke');
    await evaluate(`(async () => {
      const { Audio } = await import('/src/audio/audio-engine.js');
      const samples = new Float32Array(Audio.meter.fftSize);
      window.notes = [];
      window.performanceProbe = { peak: 0, maxParticles: 0, maxVoices: 0, frames: [] };
      const port = Audio.node.port, send = port.postMessage;
      port.postMessage = function (note) { if (note.type === 'pluck') notes.push(note.frequency); return send.call(this, note); };
      let last;
      function observe(now) {
        if (!window.observing) return;
        if (last !== undefined) performanceProbe.frames.push(now - last);
        last = now;
        Audio.meter.getFloatTimeDomainData(samples);
        for (const value of samples) performanceProbe.peak = Math.max(performanceProbe.peak, Math.abs(value));
        const stats = __airStrings.stats();
        performanceProbe.maxParticles = Math.max(performanceProbe.maxParticles, stats.sparks);
        performanceProbe.maxVoices = Math.max(performanceProbe.maxVoices, stats.voices);
        requestAnimationFrame(observe);
      }
      window.observing = true;
      requestAnimationFrame(observe);
    })()`);
    await key('1');
    await key('=');
    const pitches = await evaluate('notes.slice(0, 2)');
    assert.ok(pitches[0] < pitches[1], 'The longest string must sound below the shortest string');
    const cycles = soak ? 66 : 6;
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (const digit of '1234567890-=') await send('Input.dispatchKeyEvent', { type: 'keyDown', key: digit });
      for (const digit of '1234567890-=') await send('Input.dispatchKeyEvent', { type: 'keyUp', key: digit });
      await mouse('mousePressed', 339, 550, 'left', 1);
      await mouse('mouseMoved', 346, 558, 'left', 1);
      await mouse('mouseReleased', 346, 558, 'left');
      await until('__airStrings.strings().at(-1).a.x === 346', 'Dense stage endpoint must remain editable');
      await key('Delete');
      await until('__airStrings.strings().length === 11');
      await drawDenseString(11);
      await until('__airStrings.strings().length === 12');
      if (cycle < cycles - 1) await wait(soak ? 2250 : 550);
    }
    await screenshot('laptop-performance');
    await evaluate('window.observing = false');
    const extended = await evaluate('performanceProbe');
    assert.ok(extended.peak > .005 && extended.peak < .89);
    assert.ok(extended.maxParticles <= 160 && extended.maxVoices <= 24);
    extended.frames.sort((a, b) => a - b);
    const frameTimes = extended.frames;
    delete extended.frames;
    await until('__airStrings.stats().stageCount === 12 && __airStrings.stats().sparks === 0 && __airStrings.stats().rings === 0');
    await send('HeapProfiler.collectGarbage');
    metrics.extendedPerformance = { ...extended, pitches, notes: await evaluate('notes.length'), frames: frameTimes.length,
      strokes: await evaluate(`perfProbe.stroke - ${strokeCountBefore}`),
      durationMs: frameTimes.reduce((sum, interval) => sum + interval, 0),
      medianMs: frameTimes[Math.floor(frameTimes.length * .5)], p95Ms: frameTimes[Math.floor(frameTimes.length * .95)],
      heapBefore, heapAfter: (await send('Runtime.getHeapUsage')).usedSize };
    await field('#sVol', 0);
    await until('document.querySelector("#audioState").textContent === "Volume muted"');
    await wait(220);
    await key('1');
    await wait(80);
    const mutedPeak = await evaluate(`(async () => {
      const { Audio } = await import('/src/audio/audio-engine.js');
      const { signalPeak } = await import('/src/recording.js');
      const frame = new Float32Array(Audio.meter.fftSize);
      Audio.meter.getFloatTimeDomainData(frame);
      return signalPeak(frame);
    })()`);
    assert.ok(mutedPeak < .001, 'Zero volume must mute the recording and speaker mix');
    metrics.extendedPerformance.mutedPeak = mutedPeak;
    await field('#sVol', .67);
    await until('document.querySelector("#audioState").textContent === "Audio ready"');
    await evaluate(`(async () => {
      const { Audio } = await import('/src/audio/audio-engine.js');
      await Audio.context.suspend();
      const resume = Audio.context.resume.bind(Audio.context);
      Audio.context.resume = async () => {
        await new Promise(resolve => setTimeout(resolve, 180));
        delete Audio.context.resume;
        return resume();
      };
    })()`);
    await evaluate('document.querySelector("#stage").focus()');
    const countBeforeResume = await evaluate('__airStrings.stats().plucks');
    await key('1');
    await until(`__airStrings.stats().plucks > ${countBeforeResume} && __airStrings.stats().audio === "worklet" &&
      Number.isFinite(__airStrings.stats().lastPluck?.displayed)`, 'The first key after suspension must resume audio and animate');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@*/vision_bundle.mjs' }] });
    await send('Network.setBlockedURLs', { urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*',
      'https://storage.googleapis.com/*'] });
    await evaluate(`Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
      const surface = document.createElement('canvas');
      surface.width = 320; surface.height = 180;
      const media = surface.captureStream(30), ctx = surface.getContext('2d');
      let frame = 0;
      window.paintFixture = setInterval(() => {
        ctx.fillStyle = frame++ % 2 ? '#151515' : '#212121';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#ffff00';
        ctx.fillRect(162, 34, 22, 22);
      }, 32);
      window.interruptedCamera = media.getVideoTracks()[0];
      return media;
    } })`);
    await click('#bCam');
    await until('document.querySelector("#bCam").getAttribute("aria-pressed") === "true"');
    await until('__airStrings.stats().detected === 1', 'Camera fixture must pass through snapshot inference');
    await until('document.querySelector("#statusTxt").textContent === "Hands: 1"');
    await key('d');
    async function assertCameraAlignment(mirror, shot) {
      await field('#sMirror', mirror);
      await until(`(() => {
        const canvas = document.querySelector('#stage'), ctx = canvas.getContext('2d');
        const scale = Math.max(innerWidth / 320, innerHeight / 180);
        const x = (innerWidth - 320 * scale) / 2 + (mirrorValue ? .46 : .54) * 320 * scale;
        const y = (innerHeight - 180 * scale) / 2 + .25 * 180 * scale;
        const dpr = canvas.width / innerWidth;
        const pixel = (x, y) => ctx.getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data;
        const dot = pixel(x, y), frame = pixel(x + 11, y + 11);
        return dot[0] < 120 && dot[1] > 160 && dot[2] > 170 && frame[0] > 115 && frame[1] > 115 && frame[2] < 80;
      })()`.replace('mirrorValue', String(mirror)), 'Raw fingertip must overlay the camera target after cover projection');
      await screenshot(shot);
    }
    await assertCameraAlignment(true, 'laptop-camera-alignment');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await assertCameraAlignment(false, 'portrait-camera-alignment');
    await field('#sMirror', true);
    await evaluate('interruptedCamera.dispatchEvent(new Event("ended"))');
    await until('document.querySelector("#statusTxt").textContent === "Pointer mode" && interruptedCamera.readyState === "ended"');
    await evaluate('clearInterval(paintFixture); window.failCameraInference = true;');
    await click('#bCam');
    await until('document.querySelector("#statusTxt").textContent === "Hand tracking stopped. Pointer mode"');
    assert.equal(await evaluate('interruptedCamera.readyState'), 'ended');
    assert.equal(await evaluate('document.querySelector("#cam").srcObject === null'), true);
    await evaluate('clearInterval(paintFixture)');
    await send('Fetch.disable');

    // Simulate module failure while using the real Web Audio fallback graph.
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Page.reload', { ignoreCache: true });
    await until('window.__airStrings && !document.querySelector("#intro").hidden');
    await send('Network.setBlockedURLs', { urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*',
      'https://cdn.jsdelivr.net/*', 'https://storage.googleapis.com/*'] });
    await evaluate(`Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
      const canvas = document.createElement('canvas');
      canvas.getContext('2d').fillRect(0, 0, 10, 10);
      const stream = canvas.captureStream(30);
      window.failedModelTrack = stream.getVideoTracks()[0];
      requestAnimationFrame(() => canvas.getContext('2d').fillRect(10, 10, 10, 10));
      return stream;
    } })`);
    await click('#goCam');
    await until('document.querySelector("#statusTxt").textContent === "Hand model failed. Pointer mode"');
    assert.equal(await evaluate('failedModelTrack.readyState'), 'ended');
    assert.equal(await evaluate('document.querySelector("#cam").srcObject === null'), true);
    await send('Page.reload', { ignoreCache: true });
    await until('window.__airStrings && !document.querySelector("#intro").hidden');
    await evaluate(`AudioWorklet.prototype.addModule = async () => { throw new DOMException('Synthetic module failure', 'AbortError'); }`);
    await click('#goPtr');
    await until('__airStrings.stats().audio === "fallback"');
    await evaluate('document.querySelector("#stage").focus()');
    await key('1');
    await until('__airStrings.stats().voices > 0', 'The fallback must produce voices on pluck');
  }
  const renderer = await evaluate(`(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
  })()`);
  console.log(JSON.stringify({ run: baseline ? 'baseline' : 'studio', browser: await evaluate('navigator.userAgent'), renderer, metrics }, null, 2));
  assert.deepEqual(errors, [], 'Uncaught app exceptions');
  assert.deepEqual(failedAssets, [], 'Failed local documents and assets');
}
