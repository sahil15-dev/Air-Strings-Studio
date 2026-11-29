# Website QA

## Reproduce

Run `npm.cmd run dev` and open `http://127.0.0.1:5173/` in Chrome or Edge. Use a second terminal for the checks.

```powershell
npm.cmd test
npm.cmd run check
npm.cmd run qa:website
npm.cmd run qa:audio
```

`npm.cmd run qa:visual` runs the same Chromium workflows, including screenshot capture. `npm.cmd run qa:soak` extends the twelve-string workload to 66 play, edit, delete, and redraw cycles. `AIRSTRINGS_URL` selects a different running local server. The browser suite uses a fresh profile. The default screenshot, demo, and profile directory is ignored by Git. Use `AIRSTRINGS_QA_OUTPUT` for a separate comparison run.

## Browser findings and changes

- The original stage showed a bright, straight ruler behind a wave of similar brightness. The revised wave sits above idle strings with a wider, low-alpha colored edge, a narrow core and independent endpoint pulses. Busy stages dim idle strings and hide their rulers. The latest note keeps the pitch label when seven or more strings are present. When at least seven strings are vibrating together, one ghost trail and a simpler glow preserve separation at crossings and reduce rendering work.
- A full stage used to silently drop the oldest string when adding another. It now keeps all twelve and explains how to make space. Near-duplicate placements are rejected. Mouse hover shows the editable part, and clicking an endpoint keeps that endpoint ring visible. Alt-drag starts a fresh string even if the pointer is over another one.
- Switching from portrait touch Pluck mode to mouse left the mouse unable to draw. Mouse drawing now works independently of the touch mode. Choosing pointer mode after camera denial clears the obsolete denial message.
- The sound engine timestamps waves from the same rounded audio sample used to schedule the note. Muting the volume updates the stage badge and gets a specific status on a silent take. Loudness and preset acceptance still require listening.

## Browser evidence

The baseline used the local application before the refinements. The after run used the same Chromium interaction harness with the added dense stage, audio recovery, and camera interruption scenarios. Automated runs intentionally block remote fonts and the hand model. Camera interruption uses a canvas stream whose track ends. Gesture cases feed synthetic MediaPipe-shaped landmarks.

The website and visual commands generate screenshots and `browser-performance.webm` under `artifacts/website-qa/latest/` and print timing and signal measurements. The screenshots cover the desktop performance, endpoint edit, portrait stage, and twelve-string laptop composition. The soak command writes to `artifacts/website-qa/soak/`.

## Test results and performance

The final Chromium run passed on Windows with headless Chrome 158, an Intel Core i5-10210U, and Intel UHD Graphics using ANGLE D3D11. I inspected the desktop at 1440 x 900, laptop at 1366 x 768, and emulated portrait at 390 x 844. The automated checks cover startup, permission denial and interruption, mouse and touch editing, keyboard performance, undo and clear, preset comparison, calibration, arrangement persistence, Focus, reduced motion, audio suspension and fallback, and recording. Chromium reported zero uncaught app exceptions or failed local assets under the tested loading policy. Native fullscreen used the headless fallback.

| Workload | Median frame interval | 95th percentile |
| --- | ---: | ---: |
| Four-string desktop baseline, 45 frames | 16.7 ms | 16.7 ms |
| Four-string desktop final, 45 frames | 16.7 ms | 16.8 ms |
| Twelve-string first refinement, 123 frames | 33.3 ms | 49.9 ms |
| Twelve-string final, 207 frames | 16.7 ms | 33.3 ms |
| Twelve-string soak, 9,007 frames | 16.7 ms | 16.8 ms |

The final Balanced stress window lasted 3.68 seconds. It sent 80 notes and performed six endpoint-edit, delete, and redraw cycles. After the final decay, twelve strings remained and both spark and ring counts returned to zero. The run reached 160 particles and 24 voices. The 167 synthetic pose updates took a median 0.1 ms and a 95th percentile of 0.4 ms for application-side processing. Camera inference time is a separate device measurement.

The soak ran for 150.37 seconds with a pause between bursts. It sent 860 notes over 66 edit, delete, and redraw cycles. The renderer issued 1,232,043 Canvas stroke calls through the end of decay. The mix peaked at 0.212 full scale. Particle and ring counts returned to zero, and the stage still held twelve strings. The post-GC JavaScript heap went from 1.61 to 1.96 MB, including the browser harness's frame and note samples and the application's undo history. This test samples the JavaScript heap. Browser process and GPU memory require separate measurement.

The browser scheduled the long and short test strings at 73.42 and 164.81 Hz. The busy performance peaked at 0.139 full scale. The muted mix measured zero. The synthetic hand note peaked at 0.095 full scale. Chromium played both exported files and measured decoded Opus peaks of 0.031 for the full-stage mouse take and 0.062 for the portrait keyboard take. The desktop visual contact appeared 3.2 ms after the estimated audio tap. This timing excludes display scan-out and physical speaker latency.

## Device acceptance

The reported 2 minute 33 second video was unavailable in this checkout. Follow the [physical acceptance checklist](PRODUCTION_QA.md#physical-acceptance-still-pending) with an actual webcam. Check detection FPS, overlap and occlusion, and mirror alignment in front light and dim light. Play and edit for several minutes with the stage nearly full. Listen for continuous timbre, clean rapid notes, and a comfortable balance between long and short strings. Check the saved WebM on the target device and confirm that a note's attack and visual contact feel aligned. The Chromium measurements cover the digital mix and estimated visual scheduling only.
