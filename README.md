# Breath Pilot

A hands-free paper-plane game flown with your breathing, powered by the
Presage SmartSpectra SDK. Built for the DEV Presage SmartSpectra SDK
Challenge: Round Two.

Inhale and the plane climbs. Exhale and it glides down. Fly through the
gates, keep your breathing slow to build a calm streak and multiply
your score, and feel the wind pick up with your pulse. Clip a gate
post, the ceiling, or the ground and the flight ends — breathe, then
fly again. There are no hands on the controls: the game is designed
for players who cannot use a keyboard or mouse, and for anyone who
wants a two-minute breathing reset that feels like play.

## How your signals steer the plane

| SmartSpectra signal | Game effect |
| --- | --- |
| Breathing waveform (chest trace) | Plane lift: inhale rises, exhale sinks |
| Breathing rate | Calm zone (4.5–8.5 breaths/min) builds a streak that multiplies gate points 2x, then 3x |
| Pulse rate | Wind speed: faster pulse, faster flight |
| HRV (RMSSD) | Steadiness: low HRV adds turbulence, high HRV smooths the ride |

## Run it

Requirements: Node.js 20+, a webcam, and a free SmartSpectra API key
from [physiology.presagetech.com](https://physiology.presagetech.com).
Linux x64, macOS Apple Silicon and Windows x64 are supported by the SDK.

```bash
npm install
export SMARTSPECTRA_API_KEY="your-key-here"
npm start            # live camera mode
# open http://127.0.0.1:4173, tick the consent box, press Start
```

### Other modes

```bash
npm run start:file     # measure a video file via the SDK custom-input API
npm run start:replay   # replay a recorded session (no key or camera needed)
npm run record         # record a metrics session from a video file
npm test               # unit tests for the signal-to-game mapping
```

Replay mode plays back `recordings/demo-session.json`, a real
SmartSpectra measurement session recorded with `npm run record`. The
UI labels it as a replay. A manual test control (hold Space) is also
built in and labelled as a test control; it is never presented as a
Presage signal.

## Consent and data handling

- Measurement starts only after an explicit in-page consent tick and
  Start press, and stops immediately on Stop.
- All measurement happens on-device inside the SmartSpectra SDK. Video
  frames are processed in memory and discarded. This app stores no
  video and no vitals, and sends nothing to any third party. The only
  network call the SDK makes is its API-key authentication check.
- SDK telemetry is disabled (`enableTelemetry: false`).
- The API key stays on the server (environment variable); it is never
  sent to the browser.
- Wellness game only: no diagnosis, treatment or medical claims.

## Project layout

- `server.mjs` — HTTP server + SmartSpectra session (camera / file /
  replay), metrics streamed to the page over Server-Sent Events
- `public/` — the game (canvas), consent flow, HUD, accessibility toggles
- `public/mapping.mjs` — pure signal-to-game mapping, unit-tested
- `tools/record.mjs` — records a metrics session from a video file
- `recordings/` — recorded sessions for replay mode

## Licence

MIT. The demo recording was measured from a Pexels stock clip
("Woman looking at camera", https://www.pexels.com/video/woman-looking-at-camera-8462022/,
Pexels License) played through the SDK's custom-input API. Download it
to `assets/demo-face.mp4` to reproduce the recording.
