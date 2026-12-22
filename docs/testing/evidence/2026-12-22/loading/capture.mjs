// Visual evidence for #209 unified loading overlay. Run from the worktree with:
//   CHROME="/.../chrome" node /tmp/mirador-410-evidence-loading/capture.mjs
// The navigation/search/archive states go through a same-origin proxy that
// answers the next document request with 204, so the overlay stays observable
// (CDP screenshot/evaluate are deferred during a real pending navigation).
// Formatting, folder zip and export need no proxy: they are in-page operations.
import { FIXTURES, startServer, launchBrowser, sleep } from '/tmp/mirador-410-loading/tests/features/harness.mjs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';

const OUT = '/tmp/mirador-410-evidence-loading';
await mkdir(OUT, { recursive: true });
const shot = (page, name) => page.screenshot(join(OUT, name));

async function startProxy(targetUrl, holdPaths) {
  const target = new URL(targetUrl);
  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://proxy.local').pathname;
    if (holdPaths.includes(pathname)) {
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const up = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    }, (upres) => {
      res.writeHead(upres.statusCode || 500, upres.headers);
      upres.pipe(res);
    });
    up.on('error', () => {
      try { res.writeHead(502); res.end('proxy error'); } catch { /* ignore */ }
    });
    req.pipe(up);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stop: () => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const layout = await startServer({ root: join(FIXTURES, 'layout/root') });
const source = await startServer({ root: join(FIXTURES, 'source/root') });
const archives = await startServer({ root: join(FIXTURES, 'archives/root') });
const layoutProxy = await startProxy(layout.url, ['/__loading-preview', '/search']);
const archiveProxy = await startProxy(archives.url, ['/sample.zip', '/folders.zip/docs/sub/']);
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  await page.setViewport(1440, 900);

  // 1. Preview navigation: before, anti-flash gap, fade-in, settled, Escape.
  await page.goto(`${layoutProxy.url}/doc.md`);
  await page.waitFor(`window.__miradorIslands?.mounted.includes('nav')`, 3000);
  await page.evaluate(`(() => {
    const a = document.createElement('a');
    a.id = 'probe-loading-preview';
    a.href = '/__loading-preview';
    a.textContent = '打开预览';
    document.body.appendChild(a);
  })()`);
  await shot(page, 'nav-000-before.png');
  await page.evaluate(`document.getElementById('probe-loading-preview').click()`);
  await sleep(90);
  await shot(page, 'nav-090-anti-flash.png');
  await sleep(100);
  await shot(page, 'nav-190-fade-in.png');
  await sleep(90);
  await shot(page, 'nav-280-settled.png');
  await shot(page, 'nav-loading.png');
  await sleep(200);
  await shot(page, 'nav-480-visible.png');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  await sleep(120);
  await shot(page, 'nav-escape-cleared.png');
  console.log('nav overlay cleared by Escape:', await page.evaluate(`document.querySelector('.loading-overlay') === null && location.pathname === '/doc.md'`));

  // 2. Search submit (light + dark).
  await page.goto(`${layoutProxy.url}/doc.md`);
  await page.waitFor(`window.__miradorIslands?.mounted.includes('search')`, 2000);
  await page.evaluate(`(() => {
    document.getElementById('search-input').value = 'layout';
    document.getElementById('search-form').requestSubmit();
  })()`);
  await sleep(430);
  await shot(page, 'search-loading-light.png');
  console.log('search overlay:', await page.evaluate(`document.querySelector('.loading-card')?.textContent || ''`));
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  await sleep(120);
  await page.goto(`${layoutProxy.url}/doc.md`);
  await page.waitFor(`window.__miradorIslands?.mounted.includes('search')`, 2000);
  await page.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await page.evaluate(`(() => {
    document.getElementById('search-input').value = 'layout';
    document.getElementById('search-form').requestSubmit();
  })()`);
  await sleep(430);
  await shot(page, 'search-loading-dark.png');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });

  // 3. Archive entry and nested directory: "正在解压…".
  await page.goto(`${archiveProxy.url}/`);
  await page.waitFor(`window.__miradorIslands?.mounted.includes('dirzip')`, 2000);
  await page.evaluate(`document.querySelector('.dir-row a.nm[href="/sample.zip"]')?.click()`);
  await sleep(430);
  await shot(page, 'archive-loading.png');
  console.log('archive overlay:', await page.evaluate(`document.querySelector('.loading-card')?.textContent || ''`));
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  await sleep(110);
  await page.goto(`${archiveProxy.url}/folders.zip/docs/`);
  await page.evaluate(`document.querySelector('.dir-row a.nm[href="/folders.zip/docs/sub/"]')?.click()`);
  await sleep(430);
  await shot(page, 'archive-nested-loading.png');
  console.log('nested archive overlay:', await page.evaluate(`document.querySelector('.loading-card')?.textContent || ''`));
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  await sleep(110);
  await page.goto(`${archiveProxy.url}/`);
  await page.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await page.evaluate(`document.querySelector('.dir-row a.nm[href="/sample.zip"]')?.click()`);
  await sleep(430);
  await shot(page, 'archive-loading-dark.png');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });

  // 4. Source formatting: unified card instead of the old full-body skeleton.
  await page.goto(`${source.url}/format.json`);
  await page.waitFor(`document.getElementById('format-toggle') !== null`, 3000);
  await page.evaluate(`(() => {
    const RealWorker = window.Worker;
    window.Worker = class {
      constructor(url, options) {
        this.inner = new RealWorker(url, options);
        this.inner.onmessage = (event) => window.setTimeout(() => { if (this.onmessage) this.onmessage(event); }, 1500);
        this.inner.onerror = (event) => { if (this.onerror) this.onerror(event); };
      }
      postMessage(message) { this.inner.postMessage(message); }
      terminate() { this.inner.terminate(); }
    };
  })()`);
  await page.evaluate(`document.getElementById('format-toggle').click()`);
  await page.waitFor(`document.querySelector('.loading-overlay .loading-card') !== null`, 2000);
  await sleep(250);
  await shot(page, 'format-loading.png');
  await page.waitFor(`document.querySelector('.source-format-view') !== null && document.querySelector('.loading-overlay') === null`, 6000);

  // 5. Folder zip preparing (cancellable) and its error state.
  await page.goto(`${archives.url}/folders.zip/docs/`);
  await page.waitFor(`document.querySelector('a[data-zip]') !== null`, 3000);
  await page.evaluate(`(() => {
    window.fetch = () => new Promise(() => {});
    document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
  await page.waitFor(`document.querySelector('.loading-overlay .loading-cancel') !== null`, 2000);
  await sleep(250);
  await shot(page, 'zip-loading.png');
  await page.evaluate(`document.querySelector('.loading-cancel').click()`);
  await page.evaluate(`(() => {
    window.fetch = () => Promise.reject(new Error('压缩失败，请稍后重试'));
    document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
  await page.waitFor(`document.querySelector('.loading-overlay[data-tone="error"]') !== null`, 2000);
  await sleep(250);
  await shot(page, 'zip-error.png');
  await page.evaluate(`document.querySelector('.loading-cancel').click()`);

  // 6. Export progress: docked card in the same visual language.
  await page.goto(`${layout.url}/doc.md`);
  await page.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
  await page.evaluate(`(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = String(input);
      if (url.includes('__mirador=offline') && url.includes('prepare=1')) {
        return new Promise((resolve) => { window.__releaseOffline = () => real(input, init).then(resolve); });
      }
      return real(input, init);
    };
  })()`);
  await page.evaluate(`document.getElementById('export-html').click()`);
  await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
  await page.evaluate(`document.getElementById('export-offline').click()`);
  await page.waitFor(`document.querySelector('.loading-overlay[data-dock="bottom"] .loading-progress.is-indeterminate') !== null`, 2000);
  await sleep(250);
  await shot(page, 'export-loading.png');
  await page.evaluate(`window.__releaseOffline?.()`);
  await page.waitFor(`document.querySelector('.loading-overlay') === null`, 6000);

  // determinate progress (PNG export) while it is still running.
  try {
    await page.goto(`${layout.url}/long.md`);
    await page.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
    await page.evaluate(`document.getElementById('export-png').click()`);
    const shown = await page.waitFor(`document.querySelector('.loading-overlay[data-dock="bottom"] .loading-progress:not(.is-indeterminate):not([hidden])') !== null`, 4000);
    if (shown) {
      await sleep(120);
      await shot(page, 'export-progress.png');
    } else {
      console.log('determinate export progress was too fast to capture');
    }
    await page.waitFor(`document.querySelector('.loading-overlay') === null`, 15000);
  } catch (error) {
    console.log('export progress capture skipped:', error?.message || error);
  }

  await page.close();
} finally {
  await browser.close();
  await layoutProxy.stop();
  await archiveProxy.stop();
  await layout.stop();
  await source.stop();
  await archives.stop();
}
console.log('evidence capture done');
