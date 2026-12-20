#!/usr/bin/env node
// Run the Chromium baseline self-check fixture in a real browser binary.
//
// Usage:
//   node tests/baseline-probe.mjs --profile=111
//   CHROME=/path/to/chrome node tests/baseline-probe.mjs --profile=105
//
// Profiles:
//   111  exact baseline: color-mix/@container/:has/dvh/overflow:clip supported
//   109  below baseline: color-mix absent, fallback token works
//   105  older intranet line: color-mix + dvh absent, fallback token works
// Future-only probes (light-dark/popover/@starting-style) are reported only.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const fixture = join(REPO, 'tests/fixtures/baseline/root/probe.html');

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((path) => existsSync(path)) || null;
}

const profileArg = process.argv.find((arg) => arg.startsWith('--profile='));
const profile = profileArg ? profileArg.split('=')[1] : '111';
if (!['111', '109', '105'].includes(profile)) {
  console.error(`unsupported profile: ${profile} (use 111, 109, or 105)`);
  process.exit(2);
}
const chrome = findChrome();
if (!chrome) {
  console.error('baseline-probe: no Chrome/Chromium found; set CHROME=/path/to/chrome');
  process.exit(2);
}
const headless = process.env.CHROME_HEADLESS_FLAG || '--headless';
// Always use a throwaway profile: without one Chrome falls back to the user's
// real profile directory, which sandboxed/CI runs may not be allowed to write.
const chromeProfile = mkdtempSync(join(tmpdir(), 'mirador-baseline-chrome-'));
let run;
try {
  run = spawnSync(chrome, [
    headless,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    `--user-data-dir=${chromeProfile}`,
    '--dump-dom',
    pathToFileURL(fixture).href,
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
} finally {
  rmSync(chromeProfile, { recursive: true, force: true });
}
if (run.status !== 0) {
  console.error(`baseline-probe: chrome failed (${run.status})\n${run.stderr || ''}`);
  process.exit(2);
}
const match = /<pre id="result" type="application\/json">([\s\S]*?)<\/pre>/.exec(run.stdout);
if (!match) {
  console.error('baseline-probe: result block missing');
  process.exit(2);
}
const result = JSON.parse(match[1]);
const f = result.features;
const checks = [];
const check = (name, ok) => checks.push({ name, ok });
check('fallback color token resolves', result.fallbackColorOk === true);
check('vh fallback height resolves', result.vhFallbackOk === true);
check('@container supported (105+)', f.container === true);
check(':has() supported (105+)', f.has === true);
check('overflow: clip supported (90+)', f.overflowClip === true);
check('replaceChildren supported (86+)', f.replaceChildren === true);
check('AbortSignal.timeout supported (103+)', f.abortsignalTimeout === true);
if (profile === '111') {
  check('color-mix supported (111)', f.colorMix === true);
  check('dvh supported (108+)', f.dvh === true);
  check('startViewTransition supported (111)', f.startViewTransition === true);
} else if (profile === '109') {
  check('color-mix absent below 111', f.colorMix === false);
  check('dvh supported (108+)', f.dvh === true);
} else if (profile === '105') {
  check('color-mix absent below 111', f.colorMix === false);
  check('dvh absent below 108', f.dvh === false);
}
const failed = checks.filter((item) => !item.ok);
for (const item of checks) {
  console.log(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}`);
}
console.log(`profile=${profile} ua=${result.userAgent}`);
console.log(`probes: colorMix=${f.colorMix} dvh=${f.dvh} lightDark=${f.lightDark} popover=${f.popover} allowDiscrete=${f.allowDiscrete} color=${result.colorSample}`);
if (failed.length > 0) {
  console.error(`baseline-probe: ${failed.length} check(s) failed`);
  process.exit(1);
}
console.log(`baseline-probe: PASS (profile ${profile})`);
