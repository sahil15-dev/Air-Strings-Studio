# Studio verification

## Local checks

- `npm test` covers tuning, scale quantization, audio peak and decay, voice stealing, tracking identity and loss, pinch confidence and depth, jitter and crossing, fixed modal endpoints, particle budgets, calibration, crop geometry, and storage decoding.
- `npm run check` syntax-checks the runtime modules and the local verification scripts.
- The audio resume regression holds device resume for 180 ms. The first explicit keyboard note waits for the device to resume and then animates from the scheduled audio time.
- `npm run test:browser` covers the served Chrome app, guided practice, keyboard notes, mouse and touch, simulated camera denial, synthetic hand gestures and calibration, mirror switching, portrait and full-stage recording, arrangement save and reload, undo, confirmed clear, Focus, A/B and oscillator fallback. It checks that Focus keeps Stop reachable and that private QA, Git metadata and debug outputs return HTTP 404. The headless session exercised the fullscreen fallback. Native fullscreen on the target browser remains to be checked.
- `npm run test:audio` writes six level-matched synthetic WAVs into ignored `.phase-qa/sound-comparison/`. It compares the reference synth and the five instrument presets. The exported phrases are matched to 0.027 FS RMS. The live audition gains matched within 0.03 dB dry phrase RMS. Listening preference still requires speakers or headphones.

The browser recording check plays back 1440 × 900 full-stage and 720 × 1280 portrait WebM files with VP8 video and Opus audio. The full-stage take contains a mouse pluck and the portrait take contains a keyboard note. During playback, the test measures decoded PCM peak and windowed RMS. It also checks the live recording tap, the shared tap after a synthetic hand pluck, and track cleanup between takes.

## Rendering benchmark

The automated tier comparison ran in headless Chrome 158 on Windows, on an Intel Core i5-10210U. Chrome reported Intel UHD Graphics with ANGLE D3D11. This 1440 × 900 CSS-pixel workload used DPR 2 and plucked the same four strings every 12 displayed frames over a 45-frame window for each tier. The camera was inactive. Stroke counts are Canvas API calls, and times are display frame intervals.

| Tier | Canvas backing store | Median frame | P95 frame | Stroke calls |
| --- | --- | ---: | ---: | ---: |
| Low | 1440 × 900 | 16.7 ms | 16.7 ms | 4,452 |
| Balanced | 2160 × 1350 | 16.7 ms | 16.8 ms | 8,460 |
| High | 2880 × 1800 | 16.8 ms | 33.5 ms | 11,686 |
| Ultra | 2880 × 1800 | 16.8 ms | 33.4 ms | 12,580 |

Canvas 2D met the tested workload in Low and Balanced. All four tiers share audio and gesture paths. High and Ultra add effects and can miss display frames, so Auto starts at Balanced and lowers resolution or effects under sustained load. No separate WebGL renderer was implemented. Settings contrast measured at least 5.60:1 against the conservative bright-backdrop check. Screenshots cover the welcome, active stage, portrait guide and Settings at desktop and mobile sizes. The browser harness blocks remote font requests for reproducible local snapshots.

## Physical acceptance still pending

1. Run `npm.cmd run dev` and open `http://127.0.0.1:5173/` in Chrome or Edge. Reload if an earlier version is already open. In Settings, select Balanced and set volume above zero. Existing saved settings persist.
2. Click **Start with camera** and allow camera access. Press **D** to show detection FPS, pose count, pinch ratios and gesture feedback. Press **R** with diagnostics on to compare raw and filtered joints.
3. Start in even front light. Show two open hands. Pinch one hand in empty space and pinch the other within about a second. Stretch until both endpoints are confirmed, then release and check that the string stays on stage. Repeat with your hands crossing, briefly hiding one hand, and then in dim light. During a brief loss, keep both pinches closed until both endpoints recover.
4. Click **Record**, focus the stage, and press **1**. Sweep an open index finger across the new string. Listen for one note per deliberate crossing and look for vibration at the pluck point. Wait a second, click **Stop**, and play the saved WebM to confirm that both notes are present. Repeat the take with a mouse sweep if the hand note is missing.

For hardware verification, use the target device with the camera active. Retest two-hand crossings and occlusion, deliberately touching and depth-separated fingers, mirrored and unmirrored calibration, dim and backlit rooms, and 20 deliberate plucks plus rapid repeats. Check camera and AudioWorklet support on the target mobile browser and listen on laptop speakers and headphones. No webcam was opened during these checks. The snapshot smoke run sampled contacts 4.6 ms after the estimated audio tap. Acoustic and recording latency still require device measurements.
