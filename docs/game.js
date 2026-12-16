import {
  liftFromChest,
  windFromPulse,
  turbulenceFromHrv,
  inCalmZone,
  calmMultiplier as calmMultiplierFor,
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
let gates = [];
let clouds = [];
let score = 0;
let calmSeconds = 0;
let distance = 0;
let lastGateAt = 0;
let chestHistory = [];
let chestMin = Infinity;
let chestMax = -Infinity;
let liftTarget = 0; // -1 sink .. +1 rise, from breathing waveform
let lastFrame = performance.now();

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
  plane.y = H / 2;
  plane.vy = 0;
  chestHistory = [];
  chestMin = Infinity;
  chestMax = -Infinity;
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
    chestHistory.push(phase);
    if (chestHistory.length > 240) chestHistory.shift();
    chestMin = Math.min(chestMin, phase);
    chestMax = Math.max(chestMax, phase);
    liftTarget = liftFromChest(phase, chestMin, chestMax);
    return;
  }
  if (manual) {
    liftTarget = manualInhale ? 1 : -0.55;
    return;
  }
  const v = signals.chestTrace;
  if (v === null || v === undefined) {
    liftTarget = 0;
    return;
  }
  chestHistory.push(v);
  if (chestHistory.length > 240) chestHistory.shift();
  chestMin = Math.min(chestMin, v);
  chestMax = Math.max(chestMax, v);
  // The waveform rises as the chest expands (inhale), so a high
  // normalised value lifts the plane.
  liftTarget = liftFromChest(v, chestMin, chestMax);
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
  const gapY = 120 + Math.random() * (H - 240);
  gates.push({ x: W + 40, gapY, gapH: 150, scored: false });
}

function step(now) {
  if (!running) return;
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  updateLiftFromBreathing();
  const speed = windSpeed();
  distance += speed * dt * 60;

  // Plane physics: lift from breathing, gravity baseline, HRV turbulence.
  const targetVy = -liftTarget * 150 + 26; // px/s; negative = up
  plane.vy += (targetVy - plane.vy) * Math.min(1, dt * 3.2);
  plane.y += plane.vy * dt + (Math.random() - 0.5) * turbulence();
  plane.y = Math.max(24, Math.min(H - 24, plane.y));
  plane.tilt = Math.max(-0.5, Math.min(0.5, plane.vy / 320));

  // Calm streak: slow breathing in the calm zone.
  if ((!manual || autopilot) && inCalmZone(signals.breathingRate)) calmSeconds += dt;
  else if (!manual || autopilot) calmSeconds = Math.max(0, calmSeconds - dt * 2);

  // Gates.
  if (distance - lastGateAt > 340) {
    spawnGate();
    lastGateAt = distance;
  }
  for (const g of gates) {
    g.x -= speed * dt * 60;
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
  if (chestHistory.length > 2) {
    ctx.strokeStyle = hc ? "#000" : "#0f766e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    const span = Math.max(1e-6, chestMax - chestMin);
    chestHistory.forEach((v, i) => {
      const x = (i / 239) * W;
      const y = H - 26 - ((v - chestMin) / span) * 46;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = hc ? "#000" : "#5b6b72";
    ctx.font = "12px Georgia, serif";
    ctx.textAlign = "right";
    ctx.fillText("breathing waveform (SmartSpectra chest trace)", W - 12, H - 82);
    ctx.textAlign = "left";
  }

  // Paper plane.
  ctx.save();
  ctx.translate(plane.x, plane.y);
  ctx.rotate(plane.tilt);
  ctx.fillStyle = hc ? "#000" : "#16323f";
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
  if (signals.confidence !== null && signals.confidence !== undefined)
    parts.push(`Signal confidence: ${Math.round(signals.confidence * 100)}%`);
  $("sdk-status").textContent = parts.join(" · ");
}

// ---- session control ----
async function startSession(useManual) {
  manual = useManual;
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
        Object.assign(signals, JSON.parse(ev.data));
      } catch {}
    };
  }
  requestAnimationFrame(step);
}

async function stopSession() {
  running = false;
  if (eventSource) eventSource.close();
  eventSource = null;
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
  })
  .catch(() => {});
