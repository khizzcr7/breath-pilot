#!/usr/bin/env node
/**
 * Record the genuine Breath Pilot demo video.
 *
 * Assumes the Breath Pilot server is already running in file mode WITH
 * a SmartSpectra API key (node server.mjs --mode file), so the SDK is
 * measuring assets/demo-face.mp4 live through its custom-input API.
 * This script drives the real page (consent -> Start), records the
 * viewport with a CDP screencast, restarts the flight after any crash,
 * and saves frames + a concat list for ffmpeg. It also captures the
 * consent and gameplay screenshots used in the DEV post.
 */
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';

const FRAMES_DIR = '/tmp/bp-frames';
const RECORD_SECONDS = 85;
const exe = process.env.CHROME_EXE
  || execSync("find . -name chrome-headless-shell -type f | head -1", { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await rm(FRAMES_DIR, { recursive: true, force: true });
await mkdir(FRAMES_DIR, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: exe,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 1100 });

await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle2' });
await sleep(1000);
await page.screenshot({ path: '/tmp/bp-consent.png' });
console.log('consent screenshot saved');

const hud = () => page.evaluate(() => ({
  pulse: document.getElementById('hud-pulse').textContent,
  breathing: document.getElementById('hud-breathing').textContent,
  hrv: document.getElementById('hud-hrv').textContent,
  score: document.getElementById('hud-score').textContent,
  calm: document.getElementById('hud-calm').textContent,
  status: document.getElementById('sdk-status').textContent,
  crashed: !document.getElementById('crash-panel').hidden,
}));

// Start screencast, then consent + Start so the video shows the real flow.
const session = await page.target().createCDPSession();
const frames = [];
let frameIndex = 0;
session.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const name = `frame_${String(frameIndex).padStart(5, '0')}.jpg`;
  frameIndex += 1;
  frames.push({ name, ts: metadata.timestamp });
  await writeFile(`${FRAMES_DIR}/${name}`, Buffer.from(data, 'base64'));
  await session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await session.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: 1280, maxHeight: 1100, everyNthFrame: 2 });

await page.click('#consent-box');
await sleep(600);
await page.click('#start-btn');
await sleep(800);
await page.evaluate(() => {
  const el = document.getElementById('game-wrap');
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 8);
});

const startedAt = Date.now();
let lockedAt = null;
let gameplayShot = false;
let crashes = 0;
while ((Date.now() - startedAt) / 1000 < RECORD_SECONDS) {
  await sleep(2000);
  const h = await hud();
  const t = Math.round((Date.now() - startedAt) / 1000);
  console.log(`t=${t}s pulse=${h.pulse} breathing=${h.breathing} hrv=${h.hrv} score=${h.score} calm=${h.calm} crashed=${h.crashed} | ${h.status}`);
  if (!lockedAt && h.pulse !== '—') {
    lockedAt = t;
    console.log(`SDK pulse lock at t=${t}s`);
  }
  if (h.crashed) {
    crashes += 1;
    await sleep(3000); // let the crash panel show in the video
    await page.click('#again-btn');
    console.log('restarted after crash');
  }
  if (!gameplayShot && lockedAt && t > lockedAt + 18 && !h.crashed) {
    await page.screenshot({ path: '/tmp/bp-gameplay.png' });
    gameplayShot = true;
    console.log('gameplay screenshot saved');
  }
}

await session.send('Page.stopScreencast').catch(() => {});
await sleep(500);
await page.click('#stop-btn').catch(() => {});
await browser.close();

// Build an ffmpeg concat list from screencast timestamps.
let list = '';
for (let i = 0; i < frames.length; i++) {
  const dur = i + 1 < frames.length ? Math.max(0.04, frames[i + 1].ts - frames[i].ts) : 0.5;
  list += `file '${frames[i].name}'\nduration ${dur.toFixed(3)}\n`;
}
if (frames.length) list += `file '${frames[frames.length - 1].name}'\n`;
await writeFile(`${FRAMES_DIR}/concat.txt`, list);
console.log(`frames=${frames.length} crashes=${crashes} pulseLock=${lockedAt}s gameplayShot=${gameplayShot}`);
console.log('CAPTURE DONE');
