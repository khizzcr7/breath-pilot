#!/usr/bin/env node
/** Capture real screenshots of the Breath Pilot demo for the DEV post. */
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';

const exe = execSync(
  "find . -name chrome-headless-shell -type f | head -1",
  { encoding: 'utf8' },
).trim();

const browser = await puppeteer.launch({
  executablePath: exe,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1.5 });

await page.goto('http://127.0.0.1:8899/', { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 1200));
await page.screenshot({ path: '../../docs/consent-screen.png', fullPage: true });
console.log('consent screenshot done');

await page.goto('http://127.0.0.1:8899/?demo=1', { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 21500));
await page.screenshot({ path: '../../docs/gameplay-demo.png', fullPage: true });
console.log('gameplay screenshot done');

await browser.close();
