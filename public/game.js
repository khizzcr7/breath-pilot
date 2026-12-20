import {
  liftFromBaseline,
  confidencePercent,
  windFromPulse,
  turbulenceFromHrv,
  inCalmZone,
  calmMultiplier as calmMultiplierFor,
  gateOverlapsPlane,
  collidesWithGate,
  hitsBounds,
  strongerTrace,
} from "./mapping.mjs";

/**
 * Breath Pilot game logic.
 *
 * Signal mapping (live SmartSpectra metrics over SSE, or a recorded
 * session replayed by the server):
 *   chestTrace (breathing waveform) -> plane lift: inhale rises, exhale sinks
 *   breathingRate                   -> calm-zone streak (5-8 /min) multiplier
 *   pulseRate                       -> wind speed
 *   hrvRmssd                        -> steadiness (low HRV = turbulence)
 *
 * A manual test control (hold Space) exists so the game can be tried
 * without a camera; it is labelled in the UI as a test control and is
 * never presented as a Presage signal.
 */

const $ = (id) => document.getElementById(id);
const canvas = $("game");
const ctx = canvas.getContext("2d");
const W = canvas.width;
const H = canvas.height;

const signals = {
  pulseRate: null,
  breathingRate: null,
  chestTrace: null,
  abdomenTrace: null,
  hrvRmssd: null,
  confidence: null,
  status: "",
  hint: "",
  mode: "",
};

let running = false;
let manual = false;
let manualInhale = false;
let eventSource = null;

// Demo autopilot (?demo=1): flies the plane with a synthetic slow-
// breathing pattern so the game can be screenshotted and previewed
// without a camera. Clearly labelled in the UI; never a Presage signal.
const autopilot = new URLSearchParams(location.search).has("demo");
let autopilotStart = 0;

// ---- plane & world state ----
const plane = { x: 180, y: H / 2, vy: 0, tilt: 0 };
const PLANE_RADIUS = 10;
const PLANE_HALF_WIDTH = 20;
let gates = [];
let clouds = [];
let score = 0;
let calmSeconds = 0;
let distance = 0;
let lastGateAt = 0;
let crashed = false;
let flightStart = 0;
// Rolling baseline + swing size per breathing trace. The raw traces
// drift, so lift is measured against the baseline rather than fixed
// min/max (see liftFromBaseline). This state belongs to the
// measurement session, so it survives flight restarts.
const traceState = {
  upper: { baseline: null, amplitude: 0, history: [] },
  lower: { baseline: null, amplitude: 0, history: [] },
};
let signalActive = false; // true once a real breathing sample has arrived
let liftReady = false; // true once the trace swing is large enough to steer by
let liftTarget = 0; // -1 sink .. +1 rise, from breathing waveform
let liftSmoothed = 0;
let lastFrame = performance.now();

function updateTraceState(state, value, alpha) {
  if (value === null || value === undefined) return;
  if (state.baseline === null) {
    state.baseline = value;
    state.amplitude = 0;
  } else {
    state.baseline += (value - state.baseline) * alpha;
    state.amplitude += (Math.abs(value - state.baseline) - state.amplitude) * alpha * 1.25;
  }
  state.history.push(value);
  if (state.history.length > 240) state.history.shift();
  signalActive = true;
}

function resetWorld() {
  gates = [];
  clouds = Array.from({ length: 7 }, (_, i) => ({
    x: (i * 173) % W,
    y: 40 + ((i * 89) % 200),
    r: 22 + ((i * 13) % 26),
    speed: 0.25 + (i % 3) * 0.12,
  }));
  score = 0;
  calmSeconds = 0;
  distance = 0;
  lastGateAt = 0;
  crashed = false;
  flightStart = performance.now();
  plane.y = H / 2;
  plane.vy = 0;
  liftSmoothed = 0;
  // Trace baselines persist: the measurement session keeps running
  // across flight restarts, so control is instant after Fly again.
  $("crash-panel").hidden = true;
}

function crash(reason) {
  crashed = true;
  plane.tilt = 0.9;
  $("crash-detail").textContent =
    `${reason} Final score: ${score}. ` +
    (calmSeconds >= 10
      ? `Your calm streak reached ${Math.floor(calmSeconds)} seconds — slow, steady breathing keeps the plane level.`
      : "Slow, steady breathing keeps the plane level: inhale to climb, exhale to glide down.");
  $("crash-panel").hidden = false;
  $("again-btn").focus();
  draw();
  updateHud();
}

function updateLiftFromBreathing() {
  if (autopilot) {
    // Synthetic 6 breaths/min pattern: 5s inhale, 5s exhale.
    const t = (performance.now() - autopilotStart) / 1000;
    const phase = Math.sin((t / 10) * Math.PI * 2);
    signals.chestTrace = phase;
    signals.breathingRate = 6.0;
    signals.pulseRate = 68;
    signals.hrvRmssd = 55;
    signals.confidence = null;
    signals.status = "demo autopilot";
    signals.hint = "Synthetic breathing pattern for preview only — not a Presage signal. Run the server with a SmartSpectra key for live measurement.";
    signals.mode = "demo";
    updateTraceState(traceState.upper, phase, 0.007);
    liftTarget = liftFromBaseline(phase, traceState.upper.baseline, traceState.upper.amplitude);
    return;
  }
  if (manual) {
    liftReady = true;
    liftTarget = manualInhale ? 1 : -1;
    return;
  }
  // The SDK reports two breathing waveforms (upper/chest and
  // lower/abdomen). Lift follows whichever trace is swinging more
  // strongly, so the control works with different camera framings.
  // Trace state is updated per SDK sample in the SSE handler; here
  // we only read the latest values. The waveform rises as the chest
  // expands (inhale), so a value above its baseline lifts the plane.
  const useLower = strongerTrace(traceState.upper.amplitude, traceState.lower.amplitude) === "lower";
  const state = useLower ? traceState.lower : traceState.upper;
  const value = useLower ? signals.abdomenTrace : signals.chestTrace;
  liftReady = state.amplitude > 0.5;
  liftTarget = liftFromBaseline(value, state.baseline, state.amplitude);
}

function activeTrace() {
  const useLower = strongerTrace(traceState.upper.amplitude, traceState.lower.amplitude) === "lower"
    && traceState.lower.history.length > 2;
  const state = useLower ? traceState.lower : traceState.upper;
  const history = state.history;
  const min = history.length ? Math.min(...history) : 0;
  const max = history.length ? Math.max(...history) : 1;
  return { history, min, max };
}

function windSpeed() {
  const reduce = $("motion-toggle").checked;
  const base = reduce ? 1.1 : 2.0;
  if (manual && !autopilot) return base;
  return base * windFromPulse(signals.pulseRate);
}

function turbulence() {
  if (manual && !autopilot) return 0;
  return turbulenceFromHrv(signals.hrvRmssd);
}

function calmMultiplier() {
  return calmMultiplierFor(calmSeconds);
}

function spawnGate() {
  const gapY = 190 + Math.random() * (H - 380);
  gates.push({ x: W + 40, gapY, gapH: 220, scored: false });
}

function step(now) {
  if (!running || crashed) return;
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  updateLiftFromBreathing();
  liftSmoothed += (liftTarget - liftSmoothed) * Math.min(1, dt * 4);
  const speed = windSpeed();
  distance += speed * dt * 60;

  // Plane physics: lift from breathing plus a gentle glide-stability
  // pull toward mid-height (a paper plane levels itself; sustained
  // full inhale/exhale still reaches the ceiling/ground and crashes).
  // Until the breathing trace is swinging enough to steer by, the
  // plane hovers, so the flight never ends while the SDK locks on.
  const targetVy = liftReady ? -liftSmoothed * 88 + (H / 2 - plane.y) * 0.3 : 0; // px/s; negative = up
  plane.vy += (targetVy - plane.vy) * Math.min(1, dt * 3.2);
  plane.y += plane.vy * dt + (Math.random() - 0.5) * turbulence();
  plane.tilt = Math.max(-0.5, Math.min(0.5, plane.vy / 320));

  // Crashes: hitting a gate post, the ceiling, or the ground ends the
  // flight. A two-second grace period lets the signals settle first.
  const settled = liftReady && now - flightStart > 2000;
  if (settled && hitsBounds(plane.y, PLANE_RADIUS, H)) {
    plane.y = Math.max(PLANE_RADIUS, Math.min(H - PLANE_RADIUS, plane.y));
    crash(plane.y <= PLANE_RADIUS ? "You flew into the ceiling." : "You glided into the ground.");
    return;
  }

  // Calm streak: slow breathing in the calm zone.
  if ((!manual || autopilot) && inCalmZone(signals.breathingRate)) calmSeconds += dt;
  else if (!manual || autopilot) calmSeconds = Math.max(0, calmSeconds - dt * 2);

  // Gates (only once the breathing signal can steer the plane).
  if (liftReady && distance - lastGateAt > 380) {
    spawnGate();
    lastGateAt = distance;
  }
  for (const g of gates) {
    g.x -= speed * dt * 60;
    if (settled && gateOverlapsPlane(plane.x, PLANE_HALF_WIDTH, g) && collidesWithGate(plane.y, PLANE_RADIUS, g)) {
      crash("You clipped a gate post.");
      return;
    }
    if (!g.scored && g.x < plane.x) {
      g.scored = true;
      const through = Math.abs(plane.y - g.gapY) < g.gapH / 2;
      if (through) score += 10 * calmMultiplier();
    }
  }
  gates = gates.filter((g) => g.x > -80);

  for (const c of clouds) {
    c.x -= speed * c.speed * dt * 60;
    if (c.x < -80) {
      c.x = W + 80;
      c.y = 30 + Math.random() * 200;
    }
  }

  draw();
  updateHud();
  requestAnimationFrame(step);
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  const hc = document.body.classList.contains("high-contrast");

  // Clouds
  ctx.fillStyle = hc ? "#ffffff" : "rgba(255,255,255,0.85)";
  ctx.strokeStyle = hc ? "#000" : "transparent";
  for (const c of clouds) {
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, c.r * 1.6, c.r * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    if (hc) ctx.stroke();
  }

  // Gates: two posts with a gap to fly through.
  for (const g of gates) {
    ctx.fillStyle = hc ? "#005f57" : "#0f766e";
    const topH = g.gapY - g.gapH / 2;
    const botY = g.gapY + g.gapH / 2;
    ctx.fillRect(g.x - 7, 0, 14, topH);
    ctx.fillRect(g.x - 7, botY, 14, H - botY);
    ctx.fillStyle = hc ? "#9a4b00" : "#d97706";
    ctx.beginPath();
    ctx.arc(g.x, g.gapY, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  // Breathing trace (last ~8 seconds) along the bottom.
  const trace = activeTrace();
  if (trace.history.length > 2) {
    ctx.strokeStyle = hc ? "#000" : "#0f766e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    const span = Math.max(1e-6, trace.max - trace.min);
    trace.history.forEach((v, i) => {
      const x = (i / 239) * W;
      const y = H - 26 - ((v - trace.min) / span) * 46;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = hc ? "#000" : "#5b6b72";
    ctx.font = "12px Georgia, serif";
    ctx.textAlign = "right";
    ctx.fillText("breathing waveform (SmartSpectra)", W - 12, H - 82);
    ctx.textAlign = "left";
  }

  // Paper plane (nose-down and greyed after a crash).
  ctx.save();
  ctx.translate(plane.x, plane.y);
  ctx.rotate(plane.tilt);
  ctx.fillStyle = crashed ? "#8a8a8a" : hc ? "#000" : "#16323f";
  ctx.beginPath();
  ctx.moveTo(26, 0);
  ctx.lineTo(-20, -11);
  ctx.lineTo(-10, 0);
  ctx.lineTo(-20, 11);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = hc ? "#fff" : "#f7f3ea";
  ctx.beginPath();
  ctx.moveTo(26, 0);
  ctx.lineTo(-10, 0);
  ctx.lineTo(-20, 11);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Calm zone indicator.
  const br = signals.breathingRate;
  if ((!manual || autopilot) && br) {
    const calm = inCalmZone(br);
    ctx.fillStyle = calm ? (hc ? "#005f57" : "#0f766e") : hc ? "#000" : "#5b6b72";
    ctx.font = "bold 15px Georgia, serif";
    ctx.fillText(calm ? "calm zone — keep breathing slowly" : "breathe slower to enter the calm zone", 12, 26);
  }
}

function fmt(v, digits = 0) {
  return v === null || v === undefined ? "—" : Number(v).toFixed(digits);
}

function updateHud() {
  $("hud-pulse").textContent = (manual && !autopilot) ? "—" : fmt(signals.pulseRate);
  $("hud-breathing").textContent = (manual && !autopilot) ? "—" : fmt(signals.breathingRate, 1);
  $("hud-hrv").textContent = (manual && !autopilot) ? "—" : fmt(signals.hrvRmssd);
  $("hud-score").textContent = String(score);
  $("hud-calm").textContent = `${Math.floor(calmSeconds)}s`;
  const parts = [];
  if (signals.mode) parts.push(`Input: ${signals.mode}`);
  if (signals.status) parts.push(`SDK: ${signals.status}`);
  if (signals.hint) parts.push(signals.hint);
  const confPct = confidencePercent(signals.confidence);
  if (confPct !== null) parts.push(`Signal confidence: ${confPct}%`);
  $("sdk-status").textContent = parts.join(" · ");
}

// ---- session control ----
async function startSession(useManual) {
  manual = useManual;
  // Manual and autopilot flights are playable immediately; live mode
  // waits for the first real breathing sample before crashes count.
  signalActive = manual || autopilot;
  $("consent").hidden = true;
  $("game-wrap").hidden = false;
  $("manual-note").hidden = !manual || autopilot;
  if (autopilot) {
    $("manual-note").hidden = false;
    $("manual-note").textContent =
      "Demo autopilot: a synthetic slow-breathing pattern is flying the plane so you can preview the game. This is not a Presage signal — live mode measures your real breathing with SmartSpectra.";
  }
  resetWorld();
  running = true;
  autopilotStart = performance.now();
  lastFrame = performance.now();
  if (!manual && !autopilot) {
    await fetch("/start", { method: "POST" }).catch(() => {});
    eventSource = new EventSource("/events");
    eventSource.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        Object.assign(signals, msg);
        // Per-sample trace conditioning (~22 samples/s: alpha 0.02
        // gives a ~2.3s baseline time constant, fast enough to
        // remove the traces' slow drift while keeping each breath).
        updateTraceState(traceState.upper, msg.chestTrace, 0.02);
        updateTraceState(traceState.lower, msg.abdomenTrace, 0.02);
      } catch {}
    };
    const video = $("source-video");
    if (video && !$("source-figure").hidden) {
      video.currentTime = 0;
      video.play().catch(() => {});
    }
  }
  requestAnimationFrame(step);
}

async function stopSession() {
  running = false;
  crashed = false;
  if (eventSource) eventSource.close();
  eventSource = null;
  const video = $("source-video");
  if (video) video.pause();
  await fetch("/stop", { method: "POST" }).catch(() => {});
  $("game-wrap").hidden = true;
  $("consent").hidden = false;
}

$("consent-box").addEventListener("change", (e) => {
  $("start-btn").disabled = !e.target.checked;
});
$("start-btn").addEventListener("click", () => startSession(false));
$("manual-btn").addEventListener("click", () => startSession(true));
$("stop-btn").addEventListener("click", stopSession);
$("again-btn").addEventListener("click", () => {
  // The measurement session keeps running; only the flight restarts.
  resetWorld();
  autopilotStart = performance.now();
  lastFrame = performance.now();
  requestAnimationFrame(step);
});
$("contrast-toggle").addEventListener("change", (e) => {
  document.body.classList.toggle("high-contrast", e.target.checked);
});
window.addEventListener("keydown", (e) => {
  if (e.code === "Space" && manual) {
    manualInhale = true;
    e.preventDefault();
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code === "Space") manualInhale = false;
});

if (autopilot) {
  startSession(true);
}

// Show which input mode the server is running, on the consent screen.
fetch("/health")
  .then((r) => r.json())
  .then((h) => {
    const notes = {
      camera: "This server is in live camera mode: your webcam will be measured by SmartSpectra after you consent and press Start.",
      file: "This server is in file-playback mode: the SDK is measuring a video file through its custom-input API (used for the demo recording).",
      replay: "This server is in replay mode: it replays a recorded SmartSpectra session so you can see the game respond to real signals without a camera or API key.",
    };
    $("mode-note").textContent = notes[h.mode] || "";
    if (h.mode === "file") {
      // Show the exact video the SDK is measuring, next to the game.
      const figure = $("source-figure");
      const video = $("source-video");
      video.addEventListener("error", () => { figure.hidden = true; }, { once: true });
      video.src = "/source-video";
      figure.hidden = false;
    }
  })
  .catch(() => {});
