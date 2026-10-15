# Foreground audio checks

The conservative adapter pauses audio when the document becomes hidden, keeps music position
and decoded effects, and resumes on a subsequent real tap or key press. Both channels are WebAudio:
effects are decoded buffers on the effects gain, and music is one exclusive decoded-buffer track
(`musicTrack.ts`) on the music gain (`musicPercent * 0.2`). Music no longer uses an HTMLAudioElement,
because iPhone WebKit reverts element volume and on-device `createMediaElementSource` routing did not
honour the gain. Because music is now WebAudio, it follows Silent Mode exactly as effects do. The
adapter does not change track selection/RNG, audio-session category, page teardown, or system media
metadata. A real fetch/decode error still fails loudly. Browser interruption recovery remains best
effort.

## Optional automated smoke test

With a strict local Vite server running:

```powershell
$env:DIB_WEB_URL = 'http://localhost:5173'
node apps/web/tests/browser/audio-lifecycle.playwright.mjs
```

The fixture imports the real adapter and uses a generated WAV. Chromium always launches with
`--mute-audio`, without disabling autoplay restrictions. It checks synthetic visibility changes
and that the music slider is the channel gain. This does not reproduce iPhone system lifecycle
events or prove audible output. No content archive is required.

## iPhone check

Use an ordinary Offline save in Safari, then repeat in the Home Screen app:

1. Load content and tap through the title. Confirm music and effects work normally.
2. Lock the screen while music is playing. Expect silence after the page becomes hidden.
3. Unlock and return. Expect the current music to resume; tap once if iOS requires a gesture.
4. Switch to another app and back, including a quick out-and-back. Expect the same recovery
   without a burst of old combat effects.
5. Change scenes and finish a battle. Music should still replace rather than overlap the old
   track. A completed victory jingle should not restart after a lock/unlock.
6. In Options, step Music through 0..4 while music plays: 0 is silent, each step is louder, and
   effects keep their own level throughout. Restart with Music at 0: effects must still play, and
   raising Music must bring the track in cleanly. With Silent Mode on, expect music and effects
   both silent.

If recovery fails, record the iOS version, Safari versus Home Screen, whether music/effects/both
failed, and whether one additional tap helps. `JSON.parse(render_game_to_text()).audio` exposes
`hidden`, `contextState`, `musicPaused`, `musicVolume`, and `musicNeedsGesture` for diagnostics. System media
controls may still show the page title; this patch does not attempt to suppress them.
