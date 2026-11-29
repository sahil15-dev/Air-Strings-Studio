# AirStrings visual direction

The full-bleed stage keeps the instrument and the player's hands in view. The dim mirrored camera or dark pointer-mode background gives thin strings contrast without requiring a modeled instrument.

- Idle strings have fine, near-white strokes and colored ring-and-bar terminals. Ruler ticks at 12 CSS pixels return on active or selected strings when the stage is crowded. Active waves layer above idle strings with a bright core, tier-dependent ghost trails, sparks, and localized glow. Their motion is intentionally slowed so the shape is legible.
- Pink `#ff4fd8`, cyan `#38e8ff`, lime `#8dff6a`, gold `#ffe066`, and orange `#ff9d42` mark different strings against `#05060b`. Green `#22c55e` bones and red `#ef4444` joints show the hand pose. White finger rings turn orange during a pinch.
- Space Grotesk carries controls and instructions. IBM Plex Mono carries note, pitch and debug data. The compact top bar and right settings drawer keep the playing surface open. On small screens the bar wraps and the intro and settings stay inset.
- The dashed stretch preview shows the current pitch before release. Reduced-motion mode keeps pitch, color and terminal feedback while omitting wave motion, sparks and expanding rings.

## Welcome and stage

The welcome puts the AirStrings Studio name and the two start actions on the left of the live rendering surface. The existing strings fill the rest of the viewport. On a phone they sit above the copy. The warm start screen has a dark `#080a13` reading surface and the playing surface keeps the quieter `#05060b` edge. The display uses Space Grotesk at 46–104 px depending on viewport, with tight line height so the two title lines read together. Stage controls stay at 12–15 px. IBM Plex Mono at 10–13 px carries readiness, coordinates, notes and pitch. The stage uses an 8 px spacing unit, 16 px safe margins around controls, and a cyan 2 px focus outline.

Guided practice lights the first existing string and advances after a real pluck or placement. The bottom cue keeps the next action in view. The top toolbar stays out of the center, wraps on phones, and gives way to a compact Show controls button in Focus mode. Stop remains visible while recording. The Settings drawer holds controls that are adjusted between gestures. Clear opens an explicit confirmation, and Escape restores the prior view.

## Motion and performance

Each strike displaces a four-mode standing wave around the contact position. The wave's slower display frequency makes the shape legible while the audio engine uses the actual tuned frequency. Ghost trails sample older states of the same wave. Contact sparks leave perpendicular to the string, dust drifts briefly, and narrow pulses move toward the terminals. Creation lights the terminals, gripping adds orange rings and a pitch readout, and deletion fades the string from the stage. These accents follow instrument events.

The quality tiers reduce stroke count, samples, and backing-store resolution before affecting input or audio. Reduced motion retains the pitch label, completion cues, and focus states while dropping the traveling trails and particles. In reduced motion, string creation and removal happen at once and the note label stays in place.

At higher string counts the idle strokes recede, and the latest note keeps the pitch label. Both measures leave the bright wave and travel of each pluck readable. Hover and selection use the existing orange endpoint ring as an edit cue.

## Verification targets

At 1440 × 900 the stage artwork stays visible beside the welcome and below the toolbar. At 390 × 844 the title, start controls, and Settings drawer fit without horizontal clipping. Text on the translucent drawer must retain at least 4.5:1 contrast over a bright camera image. Camera permission failure offers pointer start, playback is possible with the keyboard alone, and a portrait recording guide stays inside the canvas without entering the recorded pixels.
