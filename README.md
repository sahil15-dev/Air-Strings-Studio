# Air Strings Studio

Air Strings Studio is a polyphonic instrument played by stretching and plucking virtual strings. Use two hands and a webcam, or play the same stage with a mouse, touchscreen, or keyboard.

## See AirStrings in Action

[![Neon strings vibrating during the climax of Neon Reverie](docs/demo/neon-reverie-poster.png)](docs/demo/neon-reverie.mp4)

**Neon Reverie** is a 39-second original piece for twelve strings. A software-controlled Chromium performance played the instrument's keyboard controls and built-in Soft Ambient synth. AirStrings generated the music and reactive visuals as each note played. This performance used pointer mode with the camera off.

[Watch the 1080p performance](docs/demo/neon-reverie.mp4) · [Performance notes and reproduction](docs/demo/README.md)

## Run locally

Use a current Node.js release. The project has no npm dependencies to install.

```sh
npm run dev
```

Open `http://127.0.0.1:5173/` in Chrome or Edge. Choose **Start with camera** or **Mouse or touch only**. The local server binds to loopback and serves the application assets. Camera mode downloads the MediaPipe library and hand landmark model on first use.

## Playing the instrument

| Input | How to play |
| --- | --- |
| Hands | Show both open hands. Pinch with both, stretch the preview, and release to place a string. Sweep your index finger across it to pluck. Pinch an endpoint or the body to move the string. Hold a fist over a string to remove it. |
| Mouse | Drag through empty space to draw. Hover a string to see what a drag will move. Hold **Alt** while drawing to start on top of another string. Sweep across strings to pluck. Right-click or select a string and press **Delete** to remove it. |
| Touch | Use **Draw** to place and edit strings, hold a string to remove it, and switch to **Pluck** to play. |
| Keyboard | Focus the stage. Use digits **1** through **0**, plus **-** and **=** to pluck strings in order. **P** pauses hand input. **D** shows tracking diagnostics. |

**Help** opens guided practice. **Hand calibration** in **Settings** adjusts sensitivity, smoothing, and camera mirroring. **Saved arrangements** stores layouts in your browser. Use Undo to restore a change, or Clear to empty the stage after confirmation. The stage holds twelve playable strings. Remove one to make room when it is full.

With the camera running, use **Settings → Hand calibration → Guided live test** to calibrate pinching and swiping with an on-stage practice string. Press **D** to see and capture tracking and crossing diagnostics, then use **Export diagnostics** in the same section to save the recent events locally. [Hand Tracking QA](docs/HAND_TRACKING_QA.md)

## Sound, graphics, and recording

String length sets the pitch. Free mode spans approximately E2 to E6, and scale modes snap notes to the chosen root and scale. The five sound presets use polyphonic synthesis, a room effect, and a shared output limiter. **Compare sounds** auditions the same phrase through the studio and reference synths. An oscillator fallback is available when AudioWorklet cannot start.

Canvas 2D renders ruler-ticked strings, standing waves, fading trails, endpoint pulses, and contact sparks. Auto quality reduces the visual workload when frame times rise. Reduced-motion settings keep the note and state cues while omitting the moving effects.

Record saves the stage and instrument audio locally. Choose full stage or a 720 x 1280 portrait crop. The microphone is never requested. Camera frames are processed in the browser and included in a saved video only if the camera is active while you record.

## Architecture

The application uses HTML, CSS, and JavaScript without a framework. MediaPipe Tasks Vision tracks hands locally, Canvas 2D renders the stage, and a Web Audio AudioWorklet provides tuned synthesis. MediaRecorder captures the stage and the same limited mix sent to speakers. The interface uses Space Grotesk and IBM Plex Mono, loaded from Google Fonts with system fallbacks. See the [architecture notes](docs/ARCHITECTURE.md), [visual design](docs/DESIGN_SPEC.md), and [pointer-mode stage](docs/images/stage.png).

## Testing and compatibility

See [Security and privacy](docs/SECURITY.md) for webcam and recording data flows, local server protections, and security checks.

```sh
npm test
npm run check
npm run qa:audio
```

With the local server running, `npm run qa:website` runs the Chromium interaction tests. `npm run qa:visual` runs the same workflows and captures the same screenshots for visual review. Set `AIRSTRINGS_CHROME` to the Chrome executable when it differs from the script default. Use `AIRSTRINGS_URL` for a non-default local preview address. See the [Website QA report](docs/WEBSITE_QA.md).

Desktop Chromium is the tested target. The smoke test emulates portrait touch input and uses synthetic hand landmarks. Webcam tracking in different lighting, native fullscreen, mobile camera support, physical gesture-to-speaker latency, and device-level recording sync still need hardware checks. See [verification and benchmarks](docs/PRODUCTION_QA.md).
