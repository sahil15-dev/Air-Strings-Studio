# Neon Reverie — An AirStrings Performance

An original instrumental for twelve virtual strings in A minor, played in 4/4 at 100 BPM. A sparse E–G–A motif develops over Am, Fmaj7, Cmaj7, and G before a rolled A-minor chord and a quiet resolution.

[Play the 1080p MP4](neon-reverie.mp4) · [View the poster](neon-reverie-poster.png)

The take runs 38.8 seconds, including the opening hold and final decay. The 13.4 MB MP4 contains H.264 video and stereo AAC audio. The poster is a frame from the live stage during the climax.

A software-controlled Chromium performance played the twelve keyboard controls, with strings tuned from A2 to B4. The built-in Soft Ambient preset and the application's recorder generated the sound and captured the reactive stage. The camera stayed off.

Normal-speed Chromium playback decoded the entire take. The instrument scheduled all 110 score notes at their expected pitches and animated all twelve strings. Decoded audio peaked at 0.131 full scale.

Start the application with `npm run dev`, then run `npm run demo:neon-reverie` in a second terminal. The [score and performance script](../../scripts/neon-reverie.mjs) use an isolated browser profile and save the recording, poster, and verification report under `artifacts/website-qa/neon-reverie/`. Set `AIRSTRINGS_URL` for a different local port or `AIRSTRINGS_CHROME` for a different Chromium executable.

Run `npm run demo:neon-reverie -- --verify-release` with the server running to check both README links, decode the checked-in poster, and play the checked-in MP4 through to the end in Chromium while measuring its audio and motion.
