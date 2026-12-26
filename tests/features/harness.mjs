// Shared HTTP + headless Chrome harness for module-level feature tests.
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

export const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const FIXTURES = join(REPO, 'tests', 'fixtures');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createChecker(suite) {
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail = '') => {
    if (ok) {
      pass += 1;
      console.log(`  \x1b[32mok\x1b[0m   ${name}`);
    } else {
      fail += 1;
      console.log(`  \x1b[31mFAIL\x1b[0m ${name}${detail ? ` (${detail})` : ''}`);
    }
    return Boolean(ok);
  };
  check.eq = (name, actual, expected) =>
    check(name, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  check.includes = (name, haystack, needle) =>
    check(name, String(haystack).includes(needle), `missing ${JSON.stringify(needle)}`);
  check.excludes = (name, haystack, needle) =>
    check(name, !String(haystack).includes(needle), `unexpected ${JSON.stringify(needle)}`);
  check.finish = () => {
    console.log(`\n[${suite}] PASS=${pass} FAIL=${fail}`);
    return { pass, fail };
  };
  return check;
}

export function findBinary() {
  if (process.env.MIRADOR_BIN) return process.env.MIRADOR_BIN;
  const exe = process.platform === 'win32' ? '.exe' : '';
  for (const profile of ['release', 'debug']) {
    const candidate = join(REPO, 'target', profile, `mirador${exe}`);
    if (existsSync(candidate)) return candidate;
  }
  const built = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: REPO, stdio: 'inherit' });
  if (built.status !== 0) throw new Error('cargo build --release failed');
  return join(REPO, 'target', 'release', `mirador${exe}`);
}

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((path) => existsSync(path)) || null;
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

export async function waitHttp(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch { /* still starting */ }
    await sleep(100);
  }
  return false;
}

function parseRuntimeToml(text) {
  const record = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-z_]+)\s*=\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const raw = match[2].trim();
    if (raw.startsWith('"') && raw.endsWith('"')) {
      record[match[1]] = JSON.parse(raw);
    } else if (raw === 'true' || raw === 'false') {
      record[match[1]] = raw === 'true';
    } else if (/^\d+$/.test(raw)) {
      record[match[1]] = Number(raw);
    } else {
      record[match[1]] = raw;
    }
  }
  return record;
}

export async function readRuntimeRecords(configDir) {
  const dir = join(configDir, 'run');
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const records = [];
  for (const name of names) {
    if (!name.endsWith('.toml')) continue;
    try {
      const text = await readFile(join(dir, name), 'utf8');
      const record = parseRuntimeToml(text);
      if (record.code) records.push(record);
    } catch { /* raced with cleanup */ }
  }
  return records;
}

function latestRuntimeRecordSync(server) {
  const dir = join(server.configDir, 'run');
  let names = [];
  try { names = readdirSync(dir).filter((name) => name.endsWith('.toml') && !name.endsWith('.link.toml')); } catch { names = []; }
  const records = [];
  for (const name of names) {
    try {
      const record = parseRuntimeToml(readFileSync(join(dir, name), 'utf8'));
      if (record.code) records.push(record);
    } catch { /* ignore stale */ }
  }
  const byPort = records.find((record) => record.main_port === server.port);
  if (byPort) return byPort;
  const byConfig = server.instanceDir
    ? records.find((record) => record.config_dir === server.instanceDir)
    : null;
  if (byConfig) return byConfig;
  const byRoot = records.filter((record) => record.root === server.root);
  byRoot.sort((left, right) => (right.started_unix || 0) - (left.started_unix || 0));
  return byRoot[0] || null;
}

export function refreshServerRecord(server) {
  const record = latestRuntimeRecordSync(server);
  if (!record) return null;
  server.runtimeCode = record.code;
  server.instanceDir = record.config_dir || null;
  server.instanceConfigId = record.config_id || null;
  server.settingsPath = record.settings_path || null;
  server.linkPath = join(record.config_dir, 'settings-link.toml');
  return record;
}

export async function startServer({ root, mode = 'trusted', extraArgs = [], env = {}, setupConfig, configDir: providedConfigDir, omitRoot = false, noSettings = false, port: requestedPort, unitName: requestedUnitName, cwd } = {}) {
  if (!root) throw new Error('startServer requires root');
  const binary = findBinary();
  let lastError = '';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const port = requestedPort ?? await freePort();
    const unitName = requestedUnitName || `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const flags = ['run', unitName, '--host', '127.0.0.1', '--port', String(port)];
    if (!omitRoot) flags.push('--root', root);
    if (mode === 'trusted') flags.push('--trust');
    if (mode === 'untrusted') flags.push('--untrusted');
    flags.push(...extraArgs);
    const configDir = providedConfigDir || await mkdtemp(join(tmpdir(), 'mirador-config-'));
    if (setupConfig) await setupConfig(configDir);
    const child = spawn(binary, flags, {
      stdio: ['ignore', 'ignore', 'pipe'],
      cwd,
      env: { ...process.env, MIRADOR_CONFIG_DIR: configDir, ...env },
    });
    let log = '';
    child.stderr.on('data', (chunk) => { log += chunk.toString(); });
    let exited = false;
    child.once('exit', () => { exited = true; });
    let url = `http://127.0.0.1:${port}`;
    let runtimeRecord = null;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (exited) break;
      try {
        const records = await readRuntimeRecords(configDir);
        runtimeRecord = records.find((record) => record.pid === child.pid) || null;
        if (!runtimeRecord) {
          await sleep(50);
          continue;
        }
        if (runtimeRecord.main_port) url = `http://127.0.0.1:${runtimeRecord.main_port}`;
        const response = await fetch(`${url}/`);
        if (response.status < 500) break;
      } catch { /* still starting */ }
      await sleep(50);
    }
    if (runtimeRecord) {
      let settingsChildStarted = false;
      if (!noSettings) {
        const linkRun = spawnSync(binary, ['settings-link', unitName], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: configDir, ...env },
          encoding: 'utf8',
          timeout: 10000,
        });
        if (linkRun.status !== 0) {
          lastError = `${linkRun.stderr || ''}${linkRun.stdout || ''}`;
          try { child.kill(); } catch { /* already stopped */ }
          await new Promise((resolve) => {
            if (exited) resolve();
            else {
              child.once('exit', resolve);
              setTimeout(resolve, 500);
            }
          });
          if (!providedConfigDir) await rm(configDir, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        const match = /设置页链接：(\S+)/.exec(linkRun.stdout);
        if (!match) {
          lastError = `settings-link output missing link: ${linkRun.stdout}`;
          try { child.kill(); } catch { /* already stopped */ }
          await new Promise((resolve) => {
            child.once('exit', resolve);
            setTimeout(resolve, 500);
          });
          if (!providedConfigDir) await rm(configDir, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        runtimeRecord.settings_origin = new URL(match[1]).origin;
        settingsChildStarted = true;
      }
      const stop = async () => {
        const stopPath = join(configDir, 'run', `${runtimeRecord.code}.settings.stop`);
        try { await writeFile(stopPath, ''); } catch { /* ignore */ }
        // `settings-link --global` starts its own settings process. Stop it too
        // instead of leaving it alive until the 10-minute link TTL expires.
        try {
          await writeFile(join(configDir, 'run', 'global-settings.settings.stop'), '');
        } catch { /* ignore */ }
        if (!exited) {
          try { child.kill(); } catch { /* already stopped */ }
          await new Promise((resolve) => {
            if (exited) { resolve(); return; }
            child.once('exit', resolve);
            setTimeout(resolve, 1500);
          });
        }
        if (settingsChildStarted) await sleep(800);
        if (!providedConfigDir) await rm(configDir, { recursive: true, force: true }).catch(() => {});
      };
      const server = {
        url,
        port: runtimeRecord.main_port || port,
        root,
        binary,
        configDir,
        instanceDir: runtimeRecord.config_dir || null,
        instanceConfigId: runtimeRecord.config_id || null,
        runtimeCode: runtimeRecord.code,
        unitName,
        settingsPath: runtimeRecord.settings_path || null,
        linkPath: join(runtimeRecord.config_dir, 'settings-link.toml'),
        settingsUrl: runtimeRecord.settings_origin,
        env,
        stop,
        log: () => log,
      };
      return server;
    }
    lastError = log || 'server did not write runtime record';
    try { child.kill(); } catch { /* already exited */ }
    await new Promise((resolve) => {
      if (exited) resolve();
      else {
        child.once('exit', resolve);
        setTimeout(resolve, 500);
      }
    });
    if (!providedConfigDir) await rm(configDir, { recursive: true, force: true }).catch(() => {});
  }
  throw new Error(`server failed to start (${binary}):\n${lastError}`);
}

export async function withTempRoot(module, mutate) {
  const dir = await mkdtemp(join(tmpdir(), `mirador-fx-${module}-`));
  await cp(join(FIXTURES, module, 'root'), join(dir, 'root'), { recursive: true });
  const root = join(dir, 'root');
  if (mutate) await mutate(root, dir);
  return { root, dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export async function fetchText(url, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (!headers.has('accept')) headers.set('accept', 'text/html');
  if (!headers.has('sec-fetch-mode')) headers.set('sec-fetch-mode', 'navigate');
  if (!headers.has('sec-fetch-dest')) headers.set('sec-fetch-dest', 'document');
  let res;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      res = await fetch(url, { ...opts, headers });
      break;
    } catch (error) {
      lastError = error;
      await sleep(60);
    }
  }
  if (!res) throw lastError;
  return { status: res.status, headers: res.headers, text: await res.text() };
}

export async function fetchStatus(url, opts) {
  const res = await fetch(url, opts);
  return res.status;
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  static async connect(wsUrl) {
    const cdp = new CDP(wsUrl);
    cdp.ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      cdp.ws.addEventListener('open', resolve, { once: true });
      cdp.ws.addEventListener('error', reject, { once: true });
    });
    cdp.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && cdp.pending.has(message.id)) {
        const { resolve, reject } = cdp.pending.get(message.id);
        cdp.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
        return;
      }
      const handler = cdp.listeners.get(message.method);
      if (handler) handler(message.params, message.sessionId);
    });
    return cdp;
  }
  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  on(method, handler) { this.listeners.set(method, handler); }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}

class BrowserPage {
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
  }
  send(method, params = {}) { return this.cdp.send(method, params, this.sessionId); }
  async goto(url) {
    await this.send('Page.enable');
    await this.send('Page.navigate', { url });
    const ok = await this.waitFor('document.readyState === "complete"', 8000);
    if (!ok) throw new Error(`navigation timeout: ${url}`);
    await sleep(120);
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate failed');
    }
    return result.result?.value;
  }
  async waitFor(expression, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(`Boolean(${expression})`)) return true;
      } catch { /* page may still be loading */ }
      await sleep(30);
    }
    return false;
  }
  async reload() {
    await this.send('Page.enable');
    await this.send('Page.reload', { ignoreCache: true });
    const ok = await this.waitFor('document.readyState === "complete"', 8000);
    if (!ok) throw new Error('reload timeout');
    await sleep(120);
  }
  async html() { return this.evaluate('document.documentElement.outerHTML'); }
  async screenshot(path) {
    await this.send('Page.enable');
    const result = await this.send('Page.captureScreenshot', { format: 'png' });
    if (path) await writeFile(path, Buffer.from(result.data, 'base64'));
    return result.data;
  }
  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 480 });
  }
  async close() {
    try { await this.send('Page.close'); } catch { /* ignore */ }
  }
}

export async function launchBrowser({ ignoreCertificateErrors = false } = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome/Chromium not found; set CHROME=/path/to/chrome');
  const profile = await mkdtemp(join(tmpdir(), 'mirador-chrome-'));
  const headless = process.env.CHROME_HEADLESS_FLAG || '--headless=new';
  const child = spawn(chrome, [
    headless, '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    ...(ignoreCertificateErrors ? ['--ignore-certificate-errors'] : []),
    // Linux 容器里的 headless Chrome 默认没有指针设备，会报告 (hover: none) /
    // (pointer: coarse)，使依赖 @media (hover: hover) 的真实桌面悬停样式无法测试。
    // 与 Playwright 一样声明一个可悬停的细指针；触摸测试仍可显式启 touch emulation。
    '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2',
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not expose DevTools:\n${buffer}`)), 30000);
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString();
      const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}):\n${buffer}`)); });
  });
  const cdp = await CDP.connect(wsUrl);
  const openPage = async () => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return new BrowserPage(cdp, sessionId);
  };
  const close = async () => {
    cdp.close();
    try { child.kill(); } catch { /* ignore */ }
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(resolve, 1500);
    });
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  };
  return { openPage, close };
}

/**
 * Add artificial network latency so a document navigation stays in flight long
 * enough for the delayed loading overlay to appear. Pass 0 to disable.
 */
export async function setNetworkLatency(page, latencyMs) {
  await page.send('Network.enable');
  await page.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: latencyMs,
    downloadThroughput: latencyMs > 0 ? 20 * 1024 * 1024 : -1,
    uploadThroughput: latencyMs > 0 ? 20 * 1024 * 1024 : -1,
  });
}

/**
 * Record loading-overlay lifecycle events on the page and persist them to
 * sessionStorage on pagehide. CDP Runtime.evaluate is deferred while a document
 * navigation is pending, so navigation tests with network latency read this log
 * after the destination page loads. Each show event captures the card text,
 * ARIA role/live attributes, scene presence/animation and geometry. The old
 * spinner fields stay for compatibility (they are false/empty after the
 * per-function scene migration).
 */
export async function installLoadingRecorder(page) {
  await page.evaluate(`(() => {
    const events = [];
    let shown = null;
    let settleTimer = 0;
    const snapshot = () => {
      const overlay = document.querySelector('.loading-overlay');
      if (!overlay) return null;
      const card = overlay.querySelector('.loading-card');
      const rect = card?.getBoundingClientRect();
      const overlayRect = overlay.getBoundingClientRect();
      const stageEl = card?.querySelector('.loading-stage');
      const sceneEl = stageEl?.querySelector('.scene');
      const sceneParts = sceneEl ? Array.from(sceneEl.querySelectorAll('*')) : [];
      return {
        t: Math.round(performance.now()),
        text: (card?.textContent || '').trim(),
        role: card?.getAttribute('role') || '',
        live: card?.getAttribute('aria-live') || '',
        stage: !!stageEl,
        scene: stageEl?.dataset.scene || '',
        detail: card?.querySelector('.loading-detail')?.textContent || '',
        tone: overlay.dataset.tone || '',
        spinner: !!card?.querySelector('.loading-spinner'),
        sceneAnimation: sceneEl ? getComputedStyle(sceneEl).animationName : '',
        sceneAnimations: sceneParts
          .map((part) => getComputedStyle(part).animationName)
          .filter((name) => name && name !== 'none'),
        sceneVisible: sceneParts.filter(
          (part) => Number.parseFloat(getComputedStyle(part).opacity) > 0.05,
        ).length,
        dock: overlay.dataset.dock || '',
        position: getComputedStyle(overlay).position,
        overlayAnimation: getComputedStyle(overlay).animationName,
        cardAnimation: card ? getComputedStyle(card).animationName : '',
        spinnerAnimation: card?.querySelector('.loading-spinner')
          ? getComputedStyle(card.querySelector('.loading-spinner')).animationName
          : '',
        overlayOpacity: getComputedStyle(overlay).opacity,
        full: Math.abs(overlayRect.width - innerWidth) <= 1 && Math.abs(overlayRect.height - innerHeight) <= 1,
        card: rect ? {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          left: Math.round(rect.left),
          top: Math.round(rect.top),
        } : null,
        viewport: { width: innerWidth, height: innerHeight },
      };
    };
    const record = () => {
      const state = snapshot();
      if (state && !shown) {
        shown = state;
        const event = { type: 'show', ...state };
        events.push(event);
        // The scrim/card entry animations start at opacity 0 and a 6px offset;
        // record a settled snapshot once they finish for geometry assertions.
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = window.setTimeout(() => {
          settleTimer = 0;
          const settled = snapshot();
          if (settled) {
            event.settled = settled;
            persist();
          }
        }, 260);
      } else if (!state && shown) {
        shown = null;
        events.push({ type: 'hide', t: Math.round(performance.now()) });
      }
    };
    const persist = () => {
      try { sessionStorage.setItem('__loadingEvents', JSON.stringify(events)); } catch { /* ignore */ }
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('pagehide', () => {
      record();
      events.push({
        type: 'pagehide',
        t: Math.round(performance.now()),
        overlay: document.querySelector('.loading-overlay') ? 'present' : 'absent',
      });
      persist();
    });
    window.addEventListener('pageshow', (event) => {
      events.push({
        type: 'pageshow',
        t: Math.round(performance.now()),
        persisted: Boolean(event.persisted),
        overlay: document.querySelector('.loading-overlay') ? 'present' : 'absent',
      });
      persist();
    });
    try {
      sessionStorage.removeItem('__loadingEvents');
      sessionStorage.removeItem('__loadingClickAt');
    } catch { /* ignore */ }
    persist();
  })()`);
}

/** Read the loading lifecycle log persisted by installLoadingRecorder(). */
export async function readLoadingEvents(page) {
  return page.evaluate(`(() => {
    try {
      return {
        events: JSON.parse(sessionStorage.getItem('__loadingEvents') || '[]'),
        clickAt: Number(sessionStorage.getItem('__loadingClickAt') || '0'),
      };
    } catch {
      return { events: [], clickAt: 0 };
    }
  })()`);
}

export function hasCommand(name) {
  return spawnSync('which', [name], { encoding: 'utf8' }).status === 0;
}


/** Clean settings URL for the settings origin that is currently link-issued. */
export function settingsCleanUrl(server) {
  return `${server.settingsUrl}/settings?__mirador=settings`;
}

export function newSettingsLink(server) {
  refreshServerRecord(server);
  const args = ['settings-link', server.unitName || server.runtimeCode];
  const result = spawnSync(server.binary, args, {
    env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir, ...(server.env || {}) },
    encoding: 'utf8',
    timeout: 10000,
  });
  if (result.status !== 0) {
    throw new Error(`mirador settings-link failed: ${result.stderr || result.stdout}`);
  }
  const match = /设置页链接：(\S+)/.exec(result.stdout);
  if (!match) throw new Error(`mirador settings-link output missing link: ${result.stdout}`);
  server.settingsUrl = new URL(match[1]).origin;
  return match[1];
}

export function newGlobalSettingsLink(server) {
  const result = spawnSync(server.binary, ['settings-link', '--global'], {
    env: {
      ...process.env,
      ...(server.env || {}),
      MIRADOR_CONFIG_DIR: server.configDir,
    },
    encoding: 'utf8',
    timeout: 10000,
  });
  if (result.status !== 0) {
    throw new Error(
      `mirador settings-link --global failed: ${result.stderr || result.stdout}`,
    );
  }
  const match = /设置页链接：(\S+)/.exec(result.stdout);
  if (!match) {
    throw new Error(
      `mirador settings-link --global output missing link: ${result.stdout}`,
    );
  }
  return match[1];
}

export async function openSettingsLink(link) {
  let response;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await fetch(link, { redirect: 'manual' });
      break;
    } catch (error) {
      lastError = error;
      await sleep(60);
    }
  }
  if (!response) throw lastError;
  const setCookie = response.headers.get('set-cookie') || '';
  return {
    status: response.status,
    location: response.headers.get('location'),
    setCookie,
    cookie: setCookie.split(';')[0],
  };
}

export async function openSettingsSession(server) {
  const link = newSettingsLink(server);
  const opened = await openSettingsLink(link);
  return { link, ...opened };
}
