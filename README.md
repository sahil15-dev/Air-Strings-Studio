# Air Strings Studio

Air Strings Studio is a polyphonic instrument played by stretching and plucking virtual strings. Use two hands and a webcam, or play the same stage with a mouse, touchscreen, or keyboard.

![Air Strings Studio in pointer mode with vibrating neon strings](docs/images/stage.png)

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
| Mouse | Drag through empty stage space to draw. Drag the ends or body of a string to edit, sweep the pointer across it to pluck, or right-click it to remove. |
| Touch | Use **Draw** to place and edit strings, hold a string to remove it, and switch to **Pluck** to play. |
| Keyboard | Focus the stage. Use digits **1** through **0**, plus **-** and **=** to pluck strings in order. **P** pauses hand input. **D** shows tracking diagnostics. |

**Help** opens guided practice. **Hand calibration** in **Settings** adjusts sensitivity, smoothing, and camera mirroring. **Saved arrangements** stores layouts in your browser. Use Undo to restore a change, or Clear to empty the stage after confirmation.

## Sound, graphics, and recording

String length sets the pitch. Free mode spans approximately E2 to E6, and scale modes snap notes to the chosen root and scale. The five sound presets use polyphonic synthesis, a room effect, and a shared output limiter. **Compare sounds** auditions the same phrase through the studio and reference synths. An oscillator fallback is available when AudioWorklet cannot start.

Canvas 2D renders ruler-ticked strings, standing waves, fading trails, endpoint pulses, and contact sparks. Auto quality reduces the visual workload when frame times rise. Reduced-motion settings keep the note and state cues while omitting the moving effects.

Record saves the stage and instrument audio locally. Choose full stage or a 720 x 1280 portrait crop. The microphone is never requested. Camera frames are processed in the browser and included in a saved video only if the camera is active while you record.

## Architecture

The application uses HTML, CSS, and JavaScript without a framework. MediaPipe Tasks Vision tracks hands locally, Canvas 2D renders the stage, and a Web Audio AudioWorklet provides tuned synthesis. MediaRecorder captures the stage and the same limited mix sent to speakers. The interface uses Space Grotesk and IBM Plex Mono, loaded from Google Fonts with system fallbacks. See the [architecture notes](docs/ARCHITECTURE.md) and [visual design](docs/DESIGN_SPEC.md).

## Testing and compatibility

```sh
npm test
npm run check
npm run test:audio
```

With the local server running, `npm run test:browser` runs the Chromium smoke test. Set `AIRSTRINGS_CHROME` to the Chrome executable when it differs from the script default. Use `AIRSTRINGS_URL` for a non-default local preview address.

Desktop Chromium is the tested target. The smoke test emulates portrait touch input and uses synthetic hand landmarks. Webcam tracking in different lighting, native fullscreen, mobile camera support, physical gesture-to-speaker latency, and device-level recording sync still need hardware checks. See [verification and benchmarks](docs/PRODUCTION_QA.md).
