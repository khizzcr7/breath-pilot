#!/usr/bin/env node
/**
 * Breath Pilot server.
 *
 * Runs a Presage SmartSpectra session and streams live metrics to the
 * game page over Server-Sent Events. Three input modes:
 *
 *   --mode camera   live webcam via the SDK's native camera capture
 *   --mode file     a video file decoded with ffmpeg and fed to the SDK
 *                   through its custom-input API (same measurement path
 *                   as the camera; used for the demo recording)
 *   --mode replay   replay a previously recorded metrics session
 *                   (real SDK output saved by tools/record.mjs), so
 *                   judges without an API key or camera can still see
 *                   exactly how the game responds to real signals.
 *                   The UI labels this mode as a replay.
 *
 * The SmartSpectra API key comes from the SMARTSPECTRA_API_KEY
 * environment variable. It is never sent to the browser.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 4173);

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const MODE = argValue('--mode', 'camera');
const VIDEO_FILE = argValue('--video', join(ROOT, 'assets', 'demo-face.mp4'));
const REPLAY_FILE = argValue('--replay', join(ROOT, 'recordings', 'demo-session.json'));

// ---------- metrics state ----------
const state = {
  mode: MODE,
  status: 'starting',
  hint: '',
  pulseRate: null,
  breathingRate: null,
  chestTrace: null,
  abdomenTrace: null,
  pressureTrace: null,
  hrvRmssd: null,
  confidence: null,
  blinking: null,
  talking: null,
  updatedAt: null,
};

const clients = new Set();
function broadcast() {
  const payload = `data: ${JSON.stringify(state)}\n\n`;
  for (const res of clients) res.write(payload);
}

function applyMetrics(metrics) {
  const last = (arr) => (Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null);
  const pulse = last(metrics.cardio?.pulseRate);
  const breathing = last(metrics.breathing?.rate);
  const chest = last(metrics.breathing?.upperTrace);
  const abdomen = last(metrics.breathing?.lowerTrace);
  const pressure = last(metrics.cardio?.arterialPressureTrace);
  const hrv = last(metrics.cardio?.hrv);
  const blink = last(metrics.face?.blinking);
  const talk = last(metrics.face?.talking);
  if (pulse) state.pulseRate = pulse.value;
  if (breathing) state.breathingRate = breathing.value;
  if (chest) state.chestTrace = chest.value;
  if (abdomen) state.abdomenTrace = abdomen.value;
  if (pressure) state.pressureTrace = pressure.value;
  if (hrv) state.hrvRmssd = hrv.rmssd;
  if (blink) state.blinking = blink.detected;
  if (talk) state.talking = talk.detected;
  const confidences = [pulse, breathing, chest].filter(Boolean).map((s) => s.confidence);
  if (confidences.length) state.confidence = Math.min(...confidences);
  state.updatedAt = Date.now();
  broadcast();
}

// ---------- SmartSpectra session ----------
async function startSdkSession() {
  const apiKey = process.env.SMARTSPECTRA_API_KEY;
  if (!apiKey) {
    state.status = 'error';
    state.hint =
      'SMARTSPECTRA_API_KEY is not set. Get a free key at physiology.presagetech.com, then run: SMARTSPECTRA_API_KEY=... npm start';
    broadcast();
    return null;
  }
  const {
    SmartSpectraSDK,
    CameraSelection,
    FrameTransform,
    PixelFormat,
    breathingMetrics,
    cardioMetrics,
    decodeMetrics,
  } = await import('@smartspectra/node-sdk');

  const sdk = new SmartSpectraSDK({
    apiKey,
    // Breathing + cardio only: the game uses no face metrics, and the
    // expressions model needs a Vulkan GPU path that headless machines
    // may not have.
    requestedMetrics: [...breathingMetrics, ...cardioMetrics],
    enableTelemetry: false,
  });

  sdk.on('processingStatus', (status) => {
    state.status = String(status);
    broadcast();
  });
  sdk.on('validationStatus', (code, ts, hint) => {
    state.hint = hint || '';
    broadcast();
  });
  sdk.on('metrics', (buf) => {
    const metrics = decodeMetrics(buf);
    if (Buffer.isBuffer(metrics)) return;
    applyMetrics(metrics);
  });
  sdk.on('error', (code, message, retryable) => {
    state.status = 'error';
    state.hint = `SmartSpectra error ${code}: ${message} (retryable=${retryable})`;
    broadcast();
  });

  if (MODE === 'camera') {
    sdk.useCamera(CameraSelection.default, { width: 1280, height: 720, fps: 30 });
    sdk.start();
  } else if (MODE === 'file') {
    sdk.useCustomInput(FrameTransform.kNone);
    sdk.start();
    feedVideoFile(sdk, PixelFormat);
  }
  return sdk;
}

/**
 * Decode a video file with ffmpeg and push RGB frames into the SDK's
 * custom-input API at the file's frame rate. This is the SDK's public
 * caller-owned-input path: frames are measured on-device exactly as
 * camera frames are.
 */
function feedVideoFile(sdk, PixelFormat) {
  const WIDTH = 1280;
  const HEIGHT = 720;
  const FPS = 30;
  const frameBytes = WIDTH * HEIGHT * 3;
  // Optional crop (BP_CROP="w:h:x:y") to frame head+chest for the SDK
  // when the source clip is a wide shot.
  const crop = process.env.BP_CROP ? `crop=${process.env.BP_CROP},` : '';
  const ff = spawn('ffmpeg', [
    '-re',
    '-stream_loop', '-1',
    '-i', VIDEO_FILE,
    '-vf', `${crop}fps=${FPS},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-',
  ]);
  let buffer = Buffer.alloc(0);
  let frameIndex = 0;
  ff.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= frameBytes) {
      const frame = buffer.subarray(0, frameBytes);
      buffer = buffer.subarray(frameBytes);
      const tsUs = Math.round((frameIndex / FPS) * 1_000_000);
      frameIndex += 1;
      try {
        sdk.sendFrame(frame, WIDTH, HEIGHT, WIDTH * 3, PixelFormat.kRGB, tsUs);
      } catch (err) {
        state.hint = `sendFrame failed: ${err.message}`;
        broadcast();
      }
    }
  });
  ff.stderr.on('data', () => {});
  ff.on('close', () => {
    state.status = 'file-finished';
    broadcast();
  });
}

// ---------- replay mode ----------
async function startReplay() {
  let raw;
  try {
    raw = await readFile(REPLAY_FILE, 'utf8');
  } catch {
    state.status = 'error';
    state.hint = `No recorded session at ${REPLAY_FILE}. Record one with: SMARTSPECTRA_API_KEY=... npm run record`;
    broadcast();
    return;
  }
  const session = JSON.parse(raw);
  state.status = 'replay';
  state.hint = `Replaying a recorded SmartSpectra session (${session.source}). Live camera mode measures the same signals in real time.`;
  const samples = session.samples;
  let i = 0;
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (!sessionActive) {
      clearInterval(timer);
      return;
    }
    const elapsed = (Date.now() - startedAt) / 1000;
    while (i < samples.length && samples[i].t <= elapsed) {
      Object.assign(state, samples[i].metrics, { updatedAt: Date.now() });
      i += 1;
    }
    broadcast();
    if (i >= samples.length) {
      clearInterval(timer);
      state.status = 'replay-finished';
      broadcast();
    }
  }, 100);
  replayTimer = timer;
}

// ---------- http ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
};

// ---------- consent-gated session control ----------
// Measurement starts only after the player ticks the consent box and
// presses Start (POST /start), and stops on POST /stop.
let sdkInstance = null;
let replayTimer = null;
let sessionActive = false;

async function startSession() {
  if (sessionActive) return;
  sessionActive = true;
  if (MODE === 'replay') {
    await startReplay();
  } else {
    sdkInstance = await startSdkSession();
  }
}

async function stopSession() {
  sessionActive = false;
  if (replayTimer) clearInterval(replayTimer);
  replayTimer = null;
  if (sdkInstance) {
    try {
      await sdkInstance.stopAsync();
      await sdkInstance.destroy();
    } catch {}
    sdkInstance = null;
  }
  state.status = 'stopped';
  broadcast();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/start' && req.method === 'POST') {
    await startSession();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/stop' && req.method === 'POST') {
    await stopSession();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode: MODE, status: state.status }));
    return;
  }
  if (url.pathname === '/source-video' && MODE === 'file') {
    // Serve the exact file the SDK is measuring, so the page can show
    // the SDK's input next to the game during the demo recording.
    try {
      const { createReadStream } = await import('node:fs');
      const { stat } = await import('node:fs/promises');
      const size = (await stat(VIDEO_FILE)).size;
      const range = req.headers.range;
      const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Number(match[2]) : size - 1;
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
        });
        createReadStream(VIDEO_FILE, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': size,
        });
        createReadStream(VIDEO_FILE).pipe(res);
      }
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    }
    return;
  }
  const rel = url.pathname === '/' ? 'public/index.html' : `public${normalize(url.pathname)}`;
  try {
    const body = await readFile(join(ROOT, rel));
    res.writeHead(200, { 'Content-Type': MIME[extname(rel)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

server.listen(PORT, () => {
  console.log(`Breath Pilot (${MODE} mode) at http://127.0.0.1:${PORT}`);
  console.log('Measurement starts after in-page consent (POST /start).');
});
