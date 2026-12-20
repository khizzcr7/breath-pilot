#!/usr/bin/env node
/**
 * Record a SmartSpectra metrics session from a video file.
 *
 * Runs the SDK in custom-input mode over the file (ffmpeg-decoded RGB
 * frames, the same measurement path as live camera input) and saves a
 * timestamped metrics timeline to recordings/demo-session.json. The
 * server's replay mode plays this file back so judges without an API
 * key or camera can watch the game respond to real measured signals.
 *
 * Usage:
 *   SMARTSPECTRA_API_KEY=... node tools/record.mjs --video assets/demo-face.mp4
 */

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const vi = args.indexOf('--video');
const VIDEO = vi >= 0 ? args[vi + 1] : join(ROOT, 'assets', 'demo-face.mp4');
// --loop N repeats the clip N extra times inside ffmpeg (no re-encode,
// so measurement quality matches the original file) for sessions long
// enough to capture slower metrics such as HRV.
const li = args.indexOf('--loop');
const LOOP = li >= 0 ? Number(args[li + 1]) : 0;
const OUT = join(ROOT, 'recordings', 'demo-session.json');

const apiKey = process.env.SMARTSPECTRA_API_KEY;
if (!apiKey) {
  console.error('SMARTSPECTRA_API_KEY is not set. Get a free key at physiology.presagetech.com.');
  process.exit(1);
}

const {
  SmartSpectraSDK,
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

const startedAt = Date.now();
const samples = [];
const current = {
  pulseRate: null,
  breathingRate: null,
  chestTrace: null,
  abdomenTrace: null,
  pressureTrace: null,
  hrvRmssd: null,
  confidence: null,
  blinking: null,
  talking: null,
};

sdk.on('metrics', (buf) => {
  const metrics = decodeMetrics(buf);
  if (Buffer.isBuffer(metrics)) return;
  const last = (arr) => (Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null);
  const pulse = last(metrics.cardio?.pulseRate);
  const breathing = last(metrics.breathing?.rate);
  const chest = last(metrics.breathing?.upperTrace);
  const abdomen = last(metrics.breathing?.lowerTrace);
  const pressure = last(metrics.cardio?.arterialPressureTrace);
  const hrv = last(metrics.cardio?.hrv);
  const blink = last(metrics.face?.blinking);
  const talk = last(metrics.face?.talking);
  if (pulse) current.pulseRate = pulse.value;
  if (breathing) current.breathingRate = breathing.value;
  if (chest) current.chestTrace = chest.value;
  if (abdomen) current.abdomenTrace = abdomen.value;
  if (pressure) current.pressureTrace = pressure.value;
  if (hrv) current.hrvRmssd = hrv.rmssd;
  if (blink) current.blinking = blink.detected;
  if (talk) current.talking = talk.detected;
  const confidences = [pulse, breathing, chest].filter(Boolean).map((s) => s.confidence);
  if (confidences.length) current.confidence = Math.min(...confidences);
  samples.push({
    t: Math.round(((Date.now() - startedAt) / 1000) * 100) / 100,
    metrics: { ...current },
  });
});
sdk.on('validationStatus', (code, ts, hint) => console.log('validation:', code, hint));
sdk.on('error', (code, message) => console.error('SDK error', code, message));

let sdkReady = false;
sdk.on('processingStatus', (status) => {
  console.log('processingStatus:', String(status));
  sdkReady = true;
});

sdk.useCustomInput(FrameTransform.kNone);
sdk.start();
// Give auth + model loading a moment before frames start flowing;
// sendFrame before the session is ready throws, so feeding waits for
// the first processing status (with a timeout fallback).
await new Promise((resolve) => {
  const t0 = Date.now();
  const iv = setInterval(() => {
    if (sdkReady || Date.now() - t0 > 15000) {
      clearInterval(iv);
      resolve();
    }
  }, 200);
});

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 30;
const frameBytes = WIDTH * HEIGHT * 3;
// Optional crop (BP_CROP="w:h:x:y") to frame head+chest for the SDK
// when the source clip is a wide shot.
const crop = process.env.BP_CROP ? `crop=${process.env.BP_CROP},` : '';
const ff = spawn('ffmpeg', [
  '-re',
  ...(LOOP > 0 ? ['-stream_loop', String(LOOP)] : []),
  '-i', VIDEO,
  '-vf', `${crop}fps=${FPS},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
  '-f', 'rawvideo',
  '-pix_fmt', 'rgb24',
  '-',
]);
let buffer = Buffer.alloc(0);
let frameIndex = 0;
let droppedFrames = 0;
ff.stdout.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= frameBytes) {
    const frame = buffer.subarray(0, frameBytes);
    buffer = buffer.subarray(frameBytes);
    try {
      sdk.sendFrame(frame, WIDTH, HEIGHT, WIDTH * 3, PixelFormat.kRGB, Math.round((frameIndex / FPS) * 1_000_000));
    } catch (err) {
      droppedFrames += 1;
      if (droppedFrames === 1) console.error('sendFrame not ready yet, dropping frames:', err.message);
    }
    frameIndex += 1;
  }
});
ff.stderr.on('data', () => {});
ff.on('error', (err) => {
  console.error(`ffmpeg failed to start (${err.message}). Install ffmpeg and retry.`);
  process.exit(1);
});

await new Promise((resolve) => ff.on('close', resolve));
// Give the SDK a moment to flush final metrics.
await new Promise((r) => setTimeout(r, 6000));
await sdk.stopAsync();
await sdk.destroy();

function statsFor(key) {
  const values = samples.map((s) => s.metrics[key]).filter((v) => v !== null && v !== undefined);
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    count: values.length,
    min: Math.round(Math.min(...values) * 100) / 100,
    max: Math.round(Math.max(...values) * 100) / 100,
    mean: Math.round(mean * 100) / 100,
  };
}
const stats = {
  durationSeconds: samples.length ? samples[samples.length - 1].t : 0,
  pulseRate: statsFor('pulseRate'),
  breathingRate: statsFor('breathingRate'),
  hrvRmssd: statsFor('hrvRmssd'),
  chestTrace: statsFor('chestTrace'),
  abdomenTrace: statsFor('abdomenTrace'),
  confidence: statsFor('confidence'),
};

await mkdir(join(ROOT, 'recordings'), { recursive: true });
await writeFile(
  OUT,
  JSON.stringify(
    {
      source: `SmartSpectra SDK file-playback measurement of ${basename(VIDEO)} (custom-input mode)`,
      recordedAt: new Date().toISOString(),
      sdk: '@smartspectra/node-sdk',
      stats,
      samples,
    },
    null,
    2,
  ),
);
const withPulse = samples.filter((s) => s.metrics.pulseRate !== null).length;
const withBreathing = samples.filter((s) => s.metrics.breathingRate !== null).length;
console.log(`Saved ${OUT}: ${samples.length} samples (${withPulse} with pulse, ${withBreathing} with breathing rate).`);
console.log('Stats:', JSON.stringify(stats, null, 2));
