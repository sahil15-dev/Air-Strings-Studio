# Architecture

- `src/tracking.js` projects mirrored cover-cropped camera landmarks into CSS pixels. It matches two hands jointly before filtering. An association can survive a short occlusion, while the gesture generation ends on the first missing result or stale observation. `src/gestures.js` confirms two-hand previews and releases and detects signed fingertip crossings of the string's moving ruler axis.
- `src/main.js` connects the gesture and audio clocks and draws on Canvas 2D. Pointer events drive a separate draw session and consume coalesced swipes when available. The same string endpoints drive picking, the ruler, and pitch tuning. The animation caches modal wave bases by segment count and gradient fills by string geometry and color.
- `src/physics.js` owns standing-wave coefficients, contact energy, terminal pulses, and visual-quality policy. `src/stage-effects.js` bounds decorative particles and renders them separately from audio and gesture decisions. The renderer caches stationary ruler paths and uses one stage canvas at all quality levels.
- `src/calibration.js` derives a threshold from median open and closed pinch samples and estimates lighting from a small temporary luminance sample. `src/tracking.js` adds a depth check when model world landmarks are available. The camera rendering and projected landmarks share the mirror and cover crop.
- `src/studio-state.js` validates normalized saved geometry and calculates portrait crops. `src/recording.js` captures the stage directly or copies its center into a 720 × 1280 surface at about 30 FPS. The format choice changes the video path; both modes clone the same post-limiter audio track.
- `src/pitch.js` calibrates a power-law pitch curve at each playable viewport's long-span and minimum-length anchors. Optional quantization stays inside the synth bounds. The preview, note label, Worklet and fallback share that mapping.
- `src/audio/audio-engine.js` schedules each pluck two render quanta ahead. `src/audio/karplus-processor.js` renders the fractional delay on the audio rendering thread. The dry and room signals are mixed, compressed and peak-limited before branching to speakers and the recording tap. The animation uses an estimate of that shared tap onset, and the recorder requests frames from the rendered canvas. Browser and device output buffering add delay after the tap.
- `scripts/dev-server.mjs` serves only runtime files on loopback. The browser app remains static.

## Known gaps

Physical camera behavior, acoustic onset and speaker bass response still need device testing. Frame times from headless pointer mode describe that workload only. The render loop adapts inference cadence to cost, but inference remains synchronous on the main thread.
