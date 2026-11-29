# Hand Tracking QA

## What changed

- The old renderer could pair a newer live video image with an earlier inference result. It also projected a filtered skeleton and interpolated it from the previous pose. The camera path now draws the same frame used by the detector. That frame uses the source video's intrinsic dimensions. Image and points share the cover rectangle, mirror transform and CSS-to-canvas scale. If observations stop, the stale pose is hidden and the video view falls back to the live stream.
- The old hand pluck consumed the smoothed index tip and skipped any reading inside the contact dead zone. The crossing test now consumes consecutive observed samples, intersects the finite string, and preserves a short center-line contact until the finger is clearly on the opposite side. Its radius still requires an intentional approach. Fast finger articulation is evaluated against index bone length instead of raw fingertip travel around the palm. Crossings through the terminal margins, held strings, hover, tracking gaps, and repeat events inside a finger-and-string cooldown stay quiet.
- The guided test samples both open poses, both pinches, release, movement across the visible stage and two practice sweeps. A valid run saves pinch and movement sensitivity. **Reset defaults** restores pinch, smoothing and movement values. The temporary practice string stays out of the saved arrangement.

## Run the live test

1. Run `npm.cmd run dev` and open `http://127.0.0.1:5173/` in Chrome or Edge. Choose **Start with camera**, grant camera permission and set the instrument volume above zero.
2. Press **D**. Cyan dots identify the raw thumb and index tips. Pink rings mark the filtered points when those estimates are valid. **R** switches the skeleton itself between observed and filtered points. Check fingertip registration near the center and both sides. Toggle mirroring and check again in a portrait-sized window. The score in the overlay is handedness confidence.
3. Open **Settings → Hand calibration → Guided live test** and follow the five prompts. Use even front light. Keep your wrist and fingertips inside the visible crop. Sweep through the practice string in both directions and make one pass slow and deliberate.
4. Return to the instrument. With diagnostics still visible, place a new string and try deliberate slow, fast and diagonal sweeps. Check that each crossing makes one note with a matching vibration. Test both hands crossing and a brief occlusion, then drag an endpoint and check that dragging alone stays quiet.
5. Immediately after a miss, press **D** to stop capture, then open **Hand calibration** and choose **Export diagnostics**. Review the JSON before sharing it. It retains the latest 360 events in memory and includes numeric stage and fingertip coordinates, timestamps, crossing and audio decisions, and settings. It includes no images, audio, camera frames, cookies, credentials or device identifiers. The JSON is written only when you choose to export.

## Automated checks

Use `npm.cmd test`, `npm.cmd run check`, `npm.cmd run qa:website`, `npm.cmd run qa:visual`, and `npm.cmd run qa:audio`. Chromium uses synthetic landmarks for gesture and calibration workflows. A generated video and detector fixture test the camera snapshot path and check the rendered fingertip against a known pixel target. These tests cover coordinate transforms and gesture decisions. Physical fingertip registration, real detector cadence, occlusion recovery and perceived audio-to-motion timing still require the live steps above.

### Evidence

- The generated 320 x 180 video passed the overlay pixel check at 1366 x 768 with mirroring and at 390 x 844 without mirroring, with the Balanced backing scale at 1.5 on portrait. The fixture checks the application's camera rendering path using a substitute detector.
- Chromium exercised a gradual diagonal swipe ending inside the old dead zone, a fast reverse swipe, guarded endpoints, loss and reacquisition, and a sweep across two strings with one held. The guided test completed, played both practice notes, and exported the bounded JSON.
- Browser playback measured nonzero decoded Opus in both full-stage and portrait recordings. Run `npm run qa:website` for the signal levels and the laptop alignment, portrait alignment, and guided practice screenshots under `artifacts/website-qa/latest/`.

The camera backdrop follows the inference cadence while a matching observation is available. Measure responsiveness and alignment on the target webcam. The web API accepts an HTML canvas as the detector input. [MediaPipe web input documentation](https://developers.google.com/edge/mediapipe/solutions/prepare_data)
