#!/usr/bin/env node
/** Smoke test: crash logic (ground, ceiling, restart) in manual mode. */
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';

const exe = execSync("find . -name chrome-headless-shell -type f | head -1", { encoding: 'utf8' }).trim();
const browser = await puppeteer.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const crashVisible = () => page.evaluate(() => !document.getElementById('crash-panel').hidden);
const crashText = () => page.evaluate(() => document.getElementById('crash-detail').textContent);

await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle2' });
await page.click('#manual-btn');
await sleep(500);
let crashed = false;
for (let i = 0; i < 40 && !crashed; i++) { await sleep(500); crashed = await crashVisible(); }
console.log('GROUND CRASH:', crashed, '|', crashed ? await crashText() : '');
await page.screenshot({ path: '/tmp/bp-crash-ground.png' });

await page.click('#again-btn');
await sleep(300);
console.log('PANEL HIDDEN AFTER RESTART:', !(await crashVisible()));

await page.keyboard.down('Space');
let crashed2 = false;
for (let i = 0; i < 40 && !crashed2; i++) { await sleep(500); crashed2 = await crashVisible(); }
await page.keyboard.up('Space');
console.log('CEILING CRASH:', crashed2, '|', crashed2 ? await crashText() : '');
await page.screenshot({ path: '/tmp/bp-crash-ceiling.png' });

await browser.close();
console.log('SMOKE DONE');
