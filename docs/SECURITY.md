# Security and privacy

## Local operation

Run `npm run dev` and open `http://127.0.0.1:5173/` in a current Chrome or Edge release. The development server binds only to IPv4 loopback and accepts the loopback IP or localhost as the HTTP host. It serves the application document, stylesheet, and JavaScript source without directory listings. Keep live recording files, browser profiles, local credentials, and QA output out of Git.

The local server blocks framing and plug-in objects, disables document base overrides and form navigation, omits referrers, and denies microphone and geolocation access via Permissions Policy. Camera and optional MIDI are restricted to the document's own origin and remain subject to browser controls. These response headers apply when the app is served by the included server. A different host must set its own response headers.

## Camera, recordings, and browser storage

- Camera capture begins after choosing camera mode and granting browser permission. The app requests video only. Hand inference runs on camera frames inside the browser with MediaPipe. Switching off the camera, losing its track, failing to load the model, repeated inference errors, or leaving the page stops the stream.
- Recording starts with the Record control. It captures the rendered stage and the instrument's Web Audio mix. If the camera is visible on stage, the take includes that view. The app offers a local video download. Store and share it as you would any webcam recording.
- Browser storage holds preferences, layout geometry and names, and guided practice progress. Use the site's browser storage controls to clear them. Diagnostic exports are explicit local JSON downloads and can include hand coordinates and interaction timings. Review them before sharing.
- The app has no upload endpoint or analytics integration. External asset hosts receive standard requests for their resources.

## External resources

The npm lockfile contains only the application package. Camera mode loads the pinned `@mediapipe/tasks-vision@0.10.14` JavaScript and WebAssembly from jsDelivr and the versioned float16 hand landmark model from Google Cloud Storage. The page loads Space Grotesk and IBM Plex Mono from Google Fonts. This repository does not redistribute these third-party assets.

- [MediaPipe source and Apache 2.0 license](https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE)
- [Space Grotesk SIL Open Font License](https://github.com/google/fonts/blob/main/ofl/spacegrotesk/OFL.txt)
- [IBM Plex Mono SIL Open Font License](https://github.com/google/fonts/blob/main/ofl/ibmplexmono/OFL.txt)

Review pin changes in both the app and the server policy. Test camera startup and pointer fallback when updating external resources. `npm audit` applies to the npm tree. The CDN JavaScript, WebAssembly, model, and fonts require separate review. The local policy allows scripts from this origin and the pinned CDN package path. The WebAssembly exception lets the browser compile the MediaPipe runtime. Fetch and similar connections are restricted to this origin and the specific WebAssembly and model paths. The CDN JavaScript runs with the app's privileges. Google's current MediaPipe notice discusses usage metrics. The live-model check observes requests during a short session with the pinned web build. [MediaPipe Tasks privacy notice](https://goo.gle/mediapipe-privacy)

## Verification and reporting

```sh
npm audit
npm test
npm run check
npm run qa:website
```

With the local server running, the website suite checks HTTP restrictions and Chromium permissions, camera inactivity before opt-in, video-only constraints, track shutdown on camera loss and model failure, and local recording playback and cleanup. Camera scenarios are synthetic. Physical webcam behavior, browser permission UI, and the external model path require a separate device check. See [device acceptance](PRODUCTION_QA.md#physical-acceptance-still-pending).

Run `npm run qa:website -- --live-model` with internet access to run the real MediaPipe model on generated frames and check the off-origin requests observed during that session.

Report vulnerabilities privately to the repository owner through an existing private communication channel. Include affected version, browser, impact, and steps using non-sensitive data. Keep credentials, camera footage, and diagnostic exports out of public issues.
