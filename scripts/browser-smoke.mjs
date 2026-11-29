import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const baseline = process.argv.includes('--baseline');
const appUrl = process.env.AIRSTRINGS_URL ?? 'http://127.0.0.1:5173/';
const output = resolve('.phase-qa');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(resolve(output, 'chrome-'));
const chromePath = process.env.AIRSTRINGS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-pipe', '--disable-background-networking',
  '--no-first-run', '--mute-audio', `--user-data-dir=${profile}`, 'about:blank'
], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
try {
  const pending = new Map(), errors = [];
  let sequence = 0, sessionId, remainder = '';
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    const messages = (remainder + chunk).split('\0');
    remainder = messages.pop();
    for (const wire of messages) {
      const message = JSON.parse(wire);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args);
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
      const timeout = setTimeout(() => reject(new Error(`Chrome did not respond to ${method}`)), 12000);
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
    assert.fail(`${description}\n${JSON.stringify({ page, errors })}`);
  }
  async function mouse(type, x, y, button = 'none', buttons = 0) {
    await send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: button === 'none' ? 0 : 1 });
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
      video.muted = true; video.src = URL.createObjectURL(blob);
      try {
        await video.play();
        const codecs = new TextDecoder().decode(await blob.arrayBuffer());
        return { width: video.videoWidth, height: video.videoHeight, audio: codecs.includes('A_OPUS'), video: codecs.includes('V_VP8') };
      } finally {
        video.pause(); URL.revokeObjectURL(video.src);
      }
    })()`);
  }
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.setDownloadBehavior', { behavior: 'deny' });
  await send('Network.enable');
  // Match both runs without third-party requests. Camera scenarios use synthetic input.
  await send('Network.setBlockedURLs', { urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'] });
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
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true, value: async () => { throw new DOMException('Synthetic denial', 'NotAllowedError'); }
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
    for (const path of ['qa/private/', '.git/config', '.phase-qa/']) {
      assert.equal((await fetch(new URL(path, appUrl))).status, 404, path + ' must stay outside the local web surface');
    }
  }
  await send('Page.navigate', { url: appUrl });
  await until('window.__airStrings && document.fonts.status === "loaded"', 'The served app failed to load');
  await screenshot('desktop-intro');
  if (!baseline) {
    await click('#goCam');
    await until('document.querySelector("#statusTxt").textContent.includes("Camera blocked")');
    assert.equal(await evaluate('!document.querySelector("#intro").hidden'), true);
  }
  await click('#goPtr');
  await until('document.querySelector("#intro").hidden');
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
    await mouse('mousePressed', 700, 398, 'right', 2);
    await mouse('mouseReleased', 700, 398, 'right');
    await until('__airStrings.strings().length === 3', 'Right click must delete the string');
    await click('#bUndo');
    await until('__airStrings.strings().length === 4');

    await click('#bRec');
    await until('document.querySelector("#bRec").getAttribute("aria-pressed") === "true"');
    assert.deepEqual(await evaluate('recordings[0].stream.getTracks().map(t => t.kind).sort()'), ['audio', 'video']);
    await evaluate(`(async () => {
      window.probeContext = new AudioContext();
      await probeContext.resume();
      window.probeAnalyser = probeContext.createAnalyser();
      probeContext.createMediaStreamSource(recordings[0].stream).connect(probeAnalyser);
      window.probeSignal = new Float32Array(probeAnalyser.fftSize);
    })()`);
    await mouse('mouseMoved', 660, 360);
    await wait(120);
    await mouse('mouseMoved', 660, 430);
    await until(`(() => { probeAnalyser.getFloatTimeDomainData(probeSignal); return probeSignal.some(value => Math.abs(value) > .005); })()`, 'The live recording tap must carry synth audio');
    await evaluate('probeContext.close()');
    await until('recordings[0].events.some(([name, size]) => name === "dataavailable" && size > 1000)', 'MediaRecorder must emit a media chunk');
    await click('#bRec');
    await until('window.recordedBlob && recordings[0].stream.getTracks().every(t => t.readyState === "ended")');
    assert.deepEqual(await recordingSize(), { width: 1440, height: 900, audio: true, video: true });
    await until('document.querySelector("#hint").textContent.includes("Recording saved")');
    await field('#sFormat', 'portrait');
    await until('!document.querySelector("#frameGuide").hidden');
    await screenshot('desktop-portrait-guide');
    await evaluate('window.recordedBlob = null');
    await click('#bRec');
    await until('recordings.length === 2 && recordings[1].stream.getAudioTracks()[0].readyState === "live"');
    await click('#bFocus');
    assert.equal(await evaluate('document.querySelector("#bRec").getBoundingClientRect().width > 0'), true, 'Focus keeps Stop reachable');
    await until('recordings[1].events.some(([name, size]) => name === "dataavailable" && size > 1000)');
    await click('#bRec');
    await until('window.recordedBlob && recordings[1].stream.getTracks().every(t => t.readyState === "ended")');
    assert.deepEqual(await recordingSize(), { width: 720, height: 1280, audio: true, video: true });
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
        for (let i = 0; i < ${frames}; i++) {
          await new Promise(resolve => requestAnimationFrame(() => {
            __airStrings.feed(result);
            requestAnimationFrame(resolve);
          }));
        }
        if (${keepFeeding}) window.syntheticHandTimer = setInterval(() => __airStrings.feed(result), 33);
      })()`);
    }
    const bothPinched = [[.72, 'Left', true], [.28, 'Right', true]];
    const bothOpen = [[.72, 'Left', false], [.28, 'Right', false]];
    await hands(bothOpen, 4, true);
    await hands(bothPinched, 6, true);
    await until('__airStrings.stats().preview === "TWO_HAND_PREVIEW"');
    await screenshot('desktop-synthetic-preview');
    await hands([[.72, 'Left', false]]);
    assert.equal(await evaluate('__airStrings.stats().preview'), undefined);
    assert.equal(await evaluate('__airStrings.strings().length'), 0);
    await hands(bothOpen, 4, true);
    await hands(bothPinched, 6, true);
    await until('__airStrings.stats().previewArmed === true', 'A stable preview must arm before release');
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

    // Simulate module failure while using the real Web Audio fallback graph.
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Page.reload', { ignoreCache: true });
    await until('window.__airStrings && !document.querySelector("#intro").hidden');
    await evaluate(`AudioWorklet.prototype.addModule = async () => { throw new DOMException('Synthetic module failure', 'AbortError'); }`);
    await click('#goPtr');
    await until('__airStrings.stats().audio === "fallback"');
    await mouse('mouseMoved', 680, 345);
    await mouse('mouseMoved', 680, 420);
    await until('__airStrings.stats().voices > 0', 'The fallback must produce voices on pluck');
  }
  const renderer = await evaluate(`(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
  })()`);
  console.log(JSON.stringify({ run: baseline ? 'baseline' : 'studio', browser: await evaluate('navigator.userAgent'), renderer, metrics }, null, 2));
  assert.deepEqual(errors, [], 'Uncaught app exceptions');
} finally {
  chrome.kill();
}
