// mirador 4.2.0 反馈批次（#215–#225）集成 QA 视觉/测量采集脚本。
// 在 QA worktree 中运行：
//   CHROME="<Chrome for Testing 路径>" \
//   MIRADOR_BIN="/tmp/mirador-420-integration/target/release/mirador" \
//   node docs/testing/evidence/2026-12-23/qa-feedback/capture.mjs
// 可用 MIRADOR_REPO 指向别的 worktree；全部输出写到脚本所在目录。
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { createServer, request as httpRequest } from 'node:http';

const OUT = dirname(fileURLToPath(import.meta.url));
await mkdir(OUT, { recursive: true });

process.env.MIRADOR_BIN ||= '/tmp/mirador-420-integration/target/release/mirador';
process.env.CHROME ||= '/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome';
const REPO = process.env.MIRADOR_REPO || '/tmp/mirador-420-qa';
const harness = await import(`${REPO}/tests/features/harness.mjs`);
const {
  FIXTURES, startServer, launchBrowser, sleep, setNetworkLatency, newSettingsLink,
} = harness;

const checks = [];
const measurements = {};
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function section(title) {
  console.log(`\n== ${title} ==`);
}

async function shot(page, name) {
  await page.screenshot(join(OUT, name));
}
async function parkPointer(page) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, pointerType: 'mouse' });
  await sleep(150);
}
async function clickPoint(page, point) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, pointerType: 'mouse' });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
}
async function pointOf(page, selector) {
  return page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
}
async function rawFetch(url, opts = {}) {
  const res = await fetch(url, { redirect: 'manual', ...opts });
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    csp: res.headers.get('content-security-policy'),
    location: res.headers.get('location'),
    disposition: res.headers.get('content-disposition'),
    text: await res.text(),
  };
}

// Navigation loading screenshots cannot be sampled through CDP while a real
// document navigation is pending (Runtime.evaluate is deferred). Answer the
// next held document request with 204 so the current document — and its
// loading overlay — stays observable, exactly like the 4.1 evidence capture.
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
async function fillAndSubmitUnlock(page, password) {
  await page.evaluate(`(() => {
    const input = document.getElementById('archive-unlock-password');
    input.value = ${JSON.stringify(password)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('archive-unlock-form').requestSubmit();
  })()`);
}

const browser = await launchBrowser();
const page = await browser.openPage();
let failed = false;
try {
  // -------------------------------------------------------------------------
  // 1. Encrypted ZIP / 7z: prompt, wrong password, unlock (#215 / F-137)
  // -------------------------------------------------------------------------
  section('① 加密 ZIP / 7z 密码弹窗与解锁（F-137）');
  {
    const server = await startServer({ root: join(FIXTURES, 'archives/root'), noSettings: true });
    try {
      await page.setViewport(1440, 900);
      await page.goto(`${server.url}/encrypted-aes.zip/`);
      await page.waitFor(`document.getElementById('archive-unlock-dialog') !== null`, 4000);
      await sleep(450);
      const prompt = await page.evaluate(`(() => {
        const dialog = document.getElementById('archive-unlock-dialog');
        const input = document.getElementById('archive-unlock-password');
        return {
          open: dialog.open,
          modal: dialog.matches(':modal'),
          focused: document.activeElement?.id,
          title: dialog.querySelector('.archive-unlock-title, h1, h2')?.textContent?.trim() || '',
          layer: document.getElementById('archive-unlock-layer')?.textContent || '',
          passwordType: input?.type,
          autocomplete: input?.getAttribute('autocomplete'),
          rows: document.querySelectorAll('.dir-row').length,
          content: document.querySelector('.markdown-body, .source-wrap') !== null,
          leaksName: document.body.innerText.includes('secret.md'),
        };
      })()`);
      measurements.encryptedAesPrompt = prompt;
      check('①-1 AES ZIP 进入即弹出模态密码框', prompt.open && prompt.modal, JSON.stringify({ open: prompt.open, modal: prompt.modal, title: prompt.title }));
      check('①-2 焦点在密码框、type=password、autocomplete=off', prompt.focused === 'archive-unlock-password' && prompt.passwordType === 'password' && prompt.autocomplete === 'off', JSON.stringify({ focused: prompt.focused, type: prompt.passwordType, autocomplete: prompt.autocomplete }));
      check('①-3 解锁前没有目录行/正文，也不出现 secret.md', prompt.rows === 0 && !prompt.content && !prompt.leaksName, JSON.stringify({ rows: prompt.rows, content: prompt.content, leaksName: prompt.leaksName }));
      await shot(page, 'encrypted-aes-dialog-1440.png');

      await page.evaluate(`document.getElementById('archive-unlock-form').requestSubmit()`);
      await page.waitFor(`(() => { const e = document.getElementById('archive-unlock-error'); return e && e.hidden === false && e.textContent.includes('请输入密码'); })()`, 2000);
      const emptyErr = await page.evaluate(`(() => { const d = document.getElementById('archive-unlock-dialog'); const e = document.getElementById('archive-unlock-error'); return { open: d?.open, err: e?.textContent?.trim() || '', active: document.activeElement?.id }; })()`);
      check('①-4 空密码在弹窗内提示“请输入密码”且弹窗保持打开', emptyErr.open === true && emptyErr.err.includes('请输入密码'), JSON.stringify(emptyErr));

      await fillAndSubmitUnlock(page, 'wrong-aes-pass');
      await page.waitFor(`(() => { const e = document.getElementById('archive-unlock-error'); return e && e.hidden === false && e.textContent.includes('密码不正确'); })()`, 4000);
      await sleep(250);
      const wrong = await page.evaluate(`(() => {
        const d = document.getElementById('archive-unlock-dialog');
        const e = document.getElementById('archive-unlock-error');
        return {
          open: d?.open, modal: d?.matches(':modal'), err: e?.textContent?.trim() || '', active: document.activeElement?.id,
          rows: document.querySelectorAll('.dir-row').length, url: location.href,
          leaksName: document.body.innerText.includes('secret.md'),
        };
      })()`);
      measurements.encryptedAesWrong = wrong;
      check('①-5 错误密码在弹窗内明确报“密码不正确”并保持打开', wrong.open === true && wrong.err.includes('密码不正确') && wrong.rows === 0, JSON.stringify({ open: wrong.open, err: wrong.err, rows: wrong.rows }));
      check('①-6 错误密码不泄漏条目/正文，URL 不含密码', !wrong.leaksName && !wrong.url.includes('wrong-aes-pass') && !decodeURIComponent(wrong.url).includes('wrong-aes-pass'), wrong.url);
      check('①-7 错误后焦点回到密码框', wrong.active === 'archive-unlock-password', wrong.active || '');
      await shot(page, 'encrypted-aes-wrong-1440.png');

      await fillAndSubmitUnlock(page, 'aes-pass');
      await page.waitFor(`location.pathname === '/encrypted-aes.zip/' && document.querySelectorAll('.dir-row').length > 0`, 6000);
      await sleep(300);
      const unlocked = await page.evaluate(`(() => ({
        url: location.href,
        rows: Array.from(document.querySelectorAll('.dir-row a.nm')).map((a) => a.getAttribute('href')),
        dialog: document.getElementById('archive-unlock-dialog') !== null,
      }))()`);
      measurements.encryptedAesUnlocked = unlocked;
      check('①-8 正确密码后进入加密 ZIP 目录并列出条目', unlocked.rows.includes('/encrypted-aes.zip/secret.md') && unlocked.rows.includes('/encrypted-aes.zip/docs/') && !unlocked.dialog, JSON.stringify(unlocked.rows));
      check('①-9 解锁后地址栏不带任何密码', !unlocked.url.includes('aes-pass') && !decodeURIComponent(unlocked.url).includes('aes-pass'), unlocked.url);
      await shot(page, 'encrypted-aes-unlocked-1440.png');

      await page.reload();
      await page.waitFor(`document.getElementById('archive-unlock-dialog') !== null`, 4000);
      const refreshed = await page.evaluate(`({ dialog: document.getElementById('archive-unlock-dialog')?.open === true, rows: document.querySelectorAll('.dir-row').length })`);
      check('①-10 刷新后重新弹出密码框，旧解锁不沿用', refreshed.dialog === true && refreshed.rows === 0, JSON.stringify(refreshed));

      // 7z with encrypted headers: entries hidden until the password verifies.
      await page.goto(`${server.url}/encrypted.7z/`);
      await page.waitFor(`document.getElementById('archive-unlock-dialog') !== null`, 4000);
      await sleep(350);
      const z7Prompt = await page.evaluate(`(() => { const d = document.getElementById('archive-unlock-dialog'); return { open: d?.open, modal: d?.matches(':modal'), layer: document.getElementById('archive-unlock-layer')?.textContent?.trim() || '', rows: document.querySelectorAll('.dir-row').length }; })()`);
      measurements.encrypted7zPrompt = z7Prompt;
      check('①-11 加密 7z（加密文件头）进入即弹窗且不露出条目', z7Prompt.open === true && z7Prompt.modal === true && z7Prompt.rows === 0, JSON.stringify(z7Prompt));
      await shot(page, 'encrypted-7z-dialog-1440.png');
      await fillAndSubmitUnlock(page, 'nope-7z');
      await page.waitFor(`(() => { const e = document.getElementById('archive-unlock-error'); return e && e.hidden === false && e.textContent.includes('密码不正确'); })()`, 4000);
      const z7wrong = await page.evaluate(`({ open: document.getElementById('archive-unlock-dialog')?.open === true, err: document.getElementById('archive-unlock-error')?.textContent?.trim() || '', rows: document.querySelectorAll('.dir-row').length, focused: document.activeElement?.id })`);
      check('①-12 7z 错误密码：弹窗内报错、保持打开、焦点回密码框', z7wrong.open && z7wrong.err.includes('密码不正确') && z7wrong.rows === 0 && z7wrong.focused === 'archive-unlock-password', JSON.stringify(z7wrong));
      await shot(page, 'encrypted-7z-wrong-1440.png');
      await fillAndSubmitUnlock(page, '7z-pass');
      await page.waitFor(`location.pathname === '/encrypted.7z/' && document.querySelectorAll('.dir-row').length > 0`, 6000);
      await sleep(250);
      const z7rows = await page.evaluate(`Array.from(document.querySelectorAll('.dir-row a.nm')).map((a) => a.getAttribute('href'))`);
      measurements.encrypted7zUnlocked = z7rows;
      check('①-13 7z 正确密码解锁后列出条目', z7rows.includes('/encrypted.7z/secret.md') && z7rows.includes('/encrypted.7z/docs/'), JSON.stringify(z7rows));
      await shot(page, 'encrypted-7z-unlocked-1440.png');

      // Nested encrypted archive: the inner layer is asked separately.
      await page.goto(`${server.url}/double-encrypted.zip/`);
      await page.waitFor(`document.getElementById('archive-unlock-dialog') !== null`, 4000);
      await sleep(300);
      const outerLayer = await page.evaluate(`document.getElementById('archive-unlock-layer')?.textContent?.trim() || ''`);
      await fillAndSubmitUnlock(page, 'outer-pass');
      await page.waitFor(`location.pathname === '/double-encrypted.zip/' && document.querySelector('a.nm[href="/double-encrypted.zip/inner.zip"]') !== null`, 6000);
      await sleep(200);
      await page.evaluate(`document.querySelector('a.nm[href="/double-encrypted.zip/inner.zip"]').click()`);
      await page.waitFor(`location.pathname === '/double-encrypted.zip/inner.zip/' && document.getElementById('archive-unlock-dialog') !== null`, 6000);
      await sleep(350);
      const nested = await page.evaluate(`(() => ({ layer: document.getElementById('archive-unlock-layer')?.textContent?.trim() || '', rows: document.querySelectorAll('.dir-row').length, dialog: document.getElementById('archive-unlock-dialog')?.open === true }))()`);
      measurements.encryptedNested = { outerLayer, ...nested };
      check('①-14 外层解锁后，点击内层加密包单独弹窗并显示层名', outerLayer.includes('double-encrypted.zip') && nested.layer.includes('inner.zip') && nested.dialog && nested.rows === 0, JSON.stringify({ outerLayer, ...nested }));
      await shot(page, 'encrypted-nested-inner-dialog-1440.png');

      // 390: the modal still fits the narrow viewport.
      await page.setViewport(390, 844);
      await page.goto(`${server.url}/encrypted-aes.zip/`);
      await page.waitFor(`document.getElementById('archive-unlock-dialog') !== null`, 4000);
      await sleep(450);
      const mobile = await page.evaluate(`(() => {
        const r = document.getElementById('archive-unlock-dialog').getBoundingClientRect();
        return { open: document.getElementById('archive-unlock-dialog').open, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), overflow: document.documentElement.scrollWidth > innerWidth + 1, scrollWidth: document.documentElement.scrollWidth };
      })()`);
      measurements.encryptedMobile = mobile;
      check('①-15 390 宽度下密码弹窗在视口内且页面不横向溢出', mobile.open && mobile.left >= 0 && mobile.right <= 391 && !mobile.overflow, JSON.stringify(mobile));
      await shot(page, 'encrypted-aes-dialog-390.png');
      await page.setViewport(1440, 900);
    } finally {
      await server.stop();
    }
  }

  // -------------------------------------------------------------------------
  // 2. Trust link following vs non-trust skip notice (#216 / F-136)
  // -------------------------------------------------------------------------
  section('② Trust 软链别名预览 / 非 Trust 跳过提示（F-136）');
  {
    const trusted = await startServer({ root: join(FIXTURES, 'archives/root'), noSettings: true });
    let untrusted = null;
    try {
      await page.setViewport(1440, 900);
      await page.goto(`${trusted.url}/trusted-links.tar.gz/`);
      await page.waitFor(`document.querySelector('.archive-notice') !== null`, 4000);
      await sleep(250);
      const trustDir = await page.evaluate(`(() => ({
        notices: Array.from(document.querySelectorAll('.archive-notice')).map((n) => n.textContent.trim()),
        linkNotices: Array.from(document.querySelectorAll('.archive-link-notice')).map((n) => n.textContent.trim()),
        rows: Array.from(document.querySelectorAll('.dir-row a.nm')).map((a) => ({ href: a.getAttribute('href'), label: a.textContent.trim() })),
      }))()`);
      measurements.trustLinksDir = trustDir;
      const follow = trustDir.linkNotices.join('\n');
      const skipped = trustDir.notices.filter((n) => n.includes('已跳过')).join('\n');
      check('②-1 Trust 目录显示“Trust 模式已解压 5 个链接条目”及宿主路径代价提示', follow.includes('Trust 模式已解压 5 个链接条目') && follow.includes('可指向压缩包外的宿主路径') && follow.includes('请只信任来源可靠的压缩包'), follow);
      check('②-2 Trust 目录仍提示跳过缺失硬链接/设备 4 项', skipped.includes('已跳过 4 个') && skipped.includes('硬链接 1') && skipped.includes('设备/FIFO 3'), skipped);
      check('②-3 Trust 目录把软链/硬链列为普通行', trustDir.rows.some((r) => r.href === '/trusted-links.tar.gz/alias.md') && trustDir.rows.some((r) => r.href === '/trusted-links.tar.gz/hard-copy.md'), JSON.stringify(trustDir.rows.map((r) => r.href).filter((h) => /alias|hard|sub-link|host-link/.test(h))));
      await shot(page, 'trust-links-dir-1440.png');

      await page.evaluate(`document.querySelector('a.nm[href="/trusted-links.tar.gz/alias.md"]').click()`);
      await page.waitFor(`location.pathname === '/trusted-links.tar.gz/alias.md' && document.querySelector('.markdown-body') !== null`, 5000);
      await sleep(250);
      const alias = await page.evaluate(`(() => ({ title: document.querySelector('.markdown-body h1')?.textContent?.trim() || '', body: document.querySelector('.markdown-body')?.textContent?.trim() || '', error: document.querySelector('[data-error-page]') !== null }))()`);
      measurements.trustAlias = alias;
      check('②-4 Trust 下 alias.md 软链别名按 Markdown 渲染出目标内容', alias.title === 'Safe entry' && !alias.error, JSON.stringify(alias));
      await shot(page, 'trust-links-alias-1440.png');

      await page.goto(`${trusted.url}/trusted-links.tar.gz/docs/sub-link/`);
      await page.waitFor(`document.querySelector('.dir-row') !== null`, 4000);
      const subLink = await page.evaluate(`Array.from(document.querySelectorAll('.dir-row a.nm')).map((a) => a.getAttribute('href'))`);
      check('②-5 Trust 下目录软链 docs/sub-link/ 可进入并列出 x.md', subLink.includes('/trusted-links.tar.gz/docs/sub-link/x.md'), JSON.stringify(subLink));
      await shot(page, 'trust-links-sublink-1440.png');

      untrusted = await startServer({ root: join(FIXTURES, 'archives/root'), mode: 'untrusted', noSettings: true });
      await page.goto(`${untrusted.url}/trusted-links.tar.gz/`);
      await page.waitFor(`document.querySelector('.archive-notice') !== null`, 4000);
      await sleep(250);
      const untrustedDir = await page.evaluate(`(() => ({
        notices: Array.from(document.querySelectorAll('.archive-notice')).map((n) => n.textContent.trim()),
        linkNotices: document.querySelectorAll('.archive-link-notice').length,
        hasTrustText: document.body.innerText.includes('Trust 模式'),
        rows: Array.from(document.querySelectorAll('.dir-row a.nm')).map((a) => a.getAttribute('href')),
      }))()`);
      measurements.untrustedLinksDir = untrustedDir;
      const untrustedSkip = untrustedDir.notices.join('\n');
      check('②-6 非 Trust 目录提示跳过 9 项（软链 4、硬链 2、设备/FIFO 3）', untrustedSkip.includes('已跳过 9 个') && untrustedSkip.includes('软链接 4') && untrustedSkip.includes('硬链接 2') && untrustedSkip.includes('设备/FIFO 3'), untrustedSkip);
      check('②-7 非 Trust 不显示 Trust 模式链接提示，也不列出链接行', untrustedDir.linkNotices === 0 && !untrustedDir.hasTrustText && !untrustedDir.rows.some((h) => /alias|hard-copy|host-link|sub-link/.test(h)), JSON.stringify({ linkNotices: untrustedDir.linkNotices, hasTrustText: untrustedDir.hasTrustText, rows: untrustedDir.rows }));
      await shot(page, 'untrusted-links-dir-1440.png');

      await page.goto(`${untrusted.url}/trusted-links.tar.gz/alias.md`);
      await page.waitFor(`document.querySelector('[data-error-page]') !== null`, 4000);
      const missing = await page.evaluate(`({ title: document.querySelector('[data-error-page] h1')?.textContent?.trim() || '', href: location.pathname })`);
      check('②-8 非 Trust 访问被跳过的 alias.md 得到 404 错误页', missing.title === '页面不存在' && missing.href === '/trusted-links.tar.gz/alias.md', JSON.stringify(missing));
      await shot(page, 'untrusted-links-missing-1440.png');
    } finally {
      await trusted.stop();
      if (untrusted) await untrusted.stop();
    }
  }

  // -------------------------------------------------------------------------
  // 3. .xhtml / .xht preview (#217 / F-135)
  // -------------------------------------------------------------------------
  section('③ .xhtml / .xht 预览（F-135）');
  {
    const trusted = await startServer({ root: join(FIXTURES, 'html/root'), noSettings: true });
    let untrusted = null;
    let archives = null;
    try {
      const trustedXhtml = await rawFetch(`${trusted.url}/page.xhtml`);
      check('③-1 Trusted page.xhtml 原字节 200、application/xhtml+xml、无 CSP', trustedXhtml.status === 200 && trustedXhtml.type === 'application/xhtml+xml' && trustedXhtml.csp === null, JSON.stringify({ status: trustedXhtml.status, type: trustedXhtml.type, csp: trustedXhtml.csp }));
      check('③-2 Trusted page.xhtml 不含 mirador 外壳', trustedXhtml.text.includes('xhtmlneedle') && !trustedXhtml.text.includes('class="source-wrap"') && !trustedXhtml.text.includes('more-btn'), 'raw document');
      const trustedXht = await rawFetch(`${trusted.url}/page.xht`);
      check('③-3 Trusted page.xht 同样原字节 application/xhtml+xml 无 CSP', trustedXht.status === 200 && trustedXht.type === 'application/xhtml+xml' && trustedXht.csp === null && trustedXht.text.includes('xhtneedle'), JSON.stringify({ status: trustedXht.status, type: trustedXht.type }));

      await page.setViewport(1440, 900);
      await page.goto(`${trusted.url}/page.xhtml`);
      await page.waitFor(`document.getElementById('script')?.textContent === 'script: classic' && document.getElementById('title')?.textContent === 'XHTML second origin ok'`, 4000);
      const xhtmlLive = await page.evaluate(`(() => ({
        origin: location.origin, path: location.pathname, shell: !!document.querySelector('.topbar, .content-card'),
        probe: document.getElementById('xhtml-probe')?.textContent || '',
        script: document.getElementById('script')?.textContent || '',
        storage: document.getElementById('storage')?.textContent || '',
        fetch: document.getElementById('fetch')?.textContent || '',
        mime: document.getElementById('mime')?.textContent || '',
        islands: document.body.dataset.islands || '',
      }))()`);
      measurements.xhtmlLive = xhtmlLive;
      check('③-4 浏览器打开 Trusted page.xhtml：XHTML 文档脚本/存储/fetch/CSS 全部生效且无外壳', xhtmlLive.probe === 'xhtmlneedle' && xhtmlLive.script === 'script: classic' && xhtmlLive.storage === 'storage: ok' && xhtmlLive.fetch === 'fetch: ok' && xhtmlLive.mime === 'mime: ok' && !xhtmlLive.shell, JSON.stringify(xhtmlLive));
      await shot(page, 'xhtml-preview-1440.png');

      await page.goto(`${trusted.url}/page.xht`);
      await page.waitFor(`document.getElementById('xht')?.textContent === 'xht script ok'`, 4000);
      const xhtLive = await page.evaluate(`({ title: document.getElementById('xht-title')?.textContent || '', text: document.getElementById('xht')?.textContent || '', shell: !!document.querySelector('.topbar, .content-card') })`);
      check('③-5 浏览器打开 Trusted page.xht：内联脚本运行且无外壳', xhtLive.title === 'XHT Probe' && xhtLive.text === 'xht script ok' && !xhtLive.shell, JSON.stringify(xhtLive));
      await shot(page, 'xht-preview-1440.png');

      await page.goto(`${trusted.url}/page.xhtml?raw=1`);
      await page.waitFor(`document.querySelector('.source-wrap') !== null`, 4000);
      const xsource = await page.evaluate(`(() => ({
        kind: Array.from(document.querySelectorAll('.meta-chip, .badge, .meta-label')).map((n) => n.textContent.trim()).join('|'),
        preview: Array.from(document.querySelectorAll('a.action, button.action')).map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') })),
        hasCode: document.querySelector('.source-wrap code') !== null,
        wrapper: !!document.querySelector('.source-wrap'),
      }))()`);
      measurements.xhtmlSource = xsource;
      check('③-6 ?raw=1 仍是源码页，并给出指向 /page.xhtml 的“预览”入口', xsource.wrapper && xsource.hasCode && xsource.preview.some((a) => a.text.includes('预览') && a.href === '/page.xhtml'), JSON.stringify(xsource.preview));
      await shot(page, 'xhtml-source-1440.png');

      await page.goto(`${trusted.url}/manifest.mf`);
      await page.waitFor(`document.querySelector('.source-wrap') !== null`, 4000);
      const mf = await page.evaluate(`({ preview: Array.from(document.querySelectorAll('a.action, button.action')).some((a) => a.textContent.includes('预览')), shell: !!document.querySelector('.source-wrap') })`);
      check('③-7 manifest.mf 仍只走源码页，没有“预览”入口', mf.shell && !mf.preview, JSON.stringify(mf));

      archives = await startServer({ root: join(FIXTURES, 'archives/root'), noSettings: true });
      const zipXhtml = await rawFetch(`${archives.url}/xhtml.zip/page.xhtml`);
      const zipXht = await rawFetch(`${archives.url}/xhtml.zip/page.xht`);
      const zipMf = await rawFetch(`${archives.url}/xhtml.zip/manifest.mf`, { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
      check('③-8 压缩包内 .xhtml/.xht 与外部同规则（application/xhtml+xml 原字节），.mf 仍源码页', zipXhtml.status === 200 && zipXhtml.type === 'application/xhtml+xml' && zipXht.type === 'application/xhtml+xml' && zipMf.type.includes('text/html') && zipMf.text.includes('class="source-wrap"'), JSON.stringify({ xhtml: [zipXhtml.status, zipXhtml.type], xht: [zipXht.status, zipXht.type], mf: [zipMf.status, zipMf.type] }));
      await page.goto(`${archives.url}/xhtml.zip/page.xhtml`);
      await page.waitFor(`document.body.textContent.includes('xhtmlzipneedle')`, 4000);
      const zipLive = await page.evaluate(`({ text: document.body.textContent.trim(), heading: document.querySelector('h1')?.textContent || '', shell: !!document.querySelector('.topbar, .content-card') })`);
      check('③-9 浏览器打开压缩包内 page.xhtml：原文 XHTML 渲染', zipLive.text.includes('xhtmlzipneedle') && zipLive.heading === 'Archive XHTML' && !zipLive.shell, JSON.stringify(zipLive));
      await shot(page, 'xhtml-zip-preview-1440.png');

      untrusted = await startServer({ root: join(FIXTURES, 'html/root'), mode: 'untrusted', noSettings: true });
      const redirect = await rawFetch(`${untrusted.url}/page.xhtml`);
      const secondUrl = redirect.location ? new URL(redirect.location, untrusted.url).href : '';
      const second = secondUrl ? await rawFetch(secondUrl) : { status: 0, type: null, csp: null, text: '' };
      const sameOrigin = secondUrl ? new URL(secondUrl).origin === new URL(untrusted.url).origin : true;
      check('③-10 非 Trust page.xhtml 302 到第二 origin，第二 origin 返回 application/xhtml+xml 原文且无 CSP', redirect.status === 302 && !sameOrigin && second.status === 200 && second.type === 'application/xhtml+xml' && second.csp === null && second.text.includes('xhtmlneedle'), JSON.stringify({ redirect: redirect.status, location: redirect.location, sameOrigin, second: [second.status, second.type, second.csp] }));
      await page.goto(`${untrusted.url}/page.xhtml`);
      await page.waitFor(`document.getElementById('script')?.textContent === 'script: classic'`, 5000);
      const untrustedLive = await page.evaluate(`({ origin: location.origin, main: ${JSON.stringify(untrusted.url)}, script: document.getElementById('script')?.textContent || '', storage: document.getElementById('storage')?.textContent || '' })`);
      measurements.xhtmlUntrustedLive = untrustedLive;
      check('③-11 浏览器经 302 到第二 origin 后 XHTML 脚本正常执行', untrustedLive.origin !== untrustedLive.main && untrustedLive.script === 'script: classic' && untrustedLive.storage === 'storage: ok', JSON.stringify(untrustedLive));
      await shot(page, 'xhtml-untrusted-1440.png');
    } finally {
      await trusted.stop();
      if (archives) await archives.stop();
      if (untrusted) await untrusted.stop();
    }
  }

  // -------------------------------------------------------------------------
  // 4. Error page “返回上一页” + archive row return highlight (#218/#219)
  // -------------------------------------------------------------------------
  section('④ 错误页返回上一页与压缩包返回原行高亮（F-138 / F-139）');
  {
    const server = await startServer({ root: join(FIXTURES, 'directory/root'), noSettings: true });
    try {
      await page.setViewport(1440, 900);
      await page.goto(`${server.url}/sub/`);
      await page.waitFor(`location.pathname === '/sub/'`, 3000);
      await page.goto(`${server.url}/definitely-missing`);
      await page.waitFor(`document.querySelector('[data-error-page]') !== null`, 4000);
      await sleep(200);
      const errPage = await page.evaluate(`(() => ({
        statusText: document.querySelector('[data-error-page] h1')?.textContent?.trim() || '',
        actions: Array.from(document.querySelectorAll('[data-error-page] .page-actions .action')).map((a) => ({ label: a.textContent.trim(), href: a.getAttribute('href'), back: a.hasAttribute('data-history-back'), primary: a.classList.contains('primary') })),
        canGoBack: window.navigation?.canGoBack ?? null,
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      }))()`);
      measurements.errorPage = errPage;
      check('④-1 404 错误页保留“返回首页”并新增主操作“返回上一页”', errPage.statusText === '页面不存在' && errPage.actions.length === 2 && errPage.actions[0].label === '返回上一页' && errPage.actions[0].back && errPage.actions[0].primary && errPage.actions[1].label === '返回首页' && errPage.actions[1].href === '/', JSON.stringify(errPage.actions));
      check('④-2 从 /sub/ 进入错误页后 Navigation API 识别可回退', errPage.canGoBack === true, String(errPage.canGoBack));
      check('④-3 错误页 1440 不横向溢出', !errPage.overflow, String(errPage.overflow));
      await shot(page, 'error-return-1440.png');

      const backPoint = await pointOf(page, '[data-error-page] [data-history-back]');
      await clickPoint(page, backPoint);
      await page.waitFor(`location.pathname === '/sub/' && document.readyState === 'complete'`, 5000);
      await sleep(250);
      const returned = await page.evaluate(`({ path: location.pathname, title: document.title, rows: document.querySelectorAll('.dir-row').length, error: document.querySelector('[data-error-page]') !== null })`);
      check('④-4 真实点击“返回上一页”回到真实上一页 /sub/', returned.path === '/sub/' && !returned.error && returned.rows > 0, JSON.stringify(returned));
      await shot(page, 'error-returned-1440.png');

      // No-history fresh tab: 返回上一页 replaces the error page with the home
      // fallback instead of leaving a loop entry.
      const fresh = await browser.openPage();
      try {
        await fresh.setViewport(1440, 900);
        await fresh.goto(`${server.url}/definitely-missing`);
        await fresh.waitFor(`document.querySelector('[data-history-back]') !== null`, 3000);
        const freshState = await fresh.evaluate(`({ canGoBack: window.navigation?.canGoBack ?? null, historyLength: history.length, href: document.querySelector('[data-history-back]').getAttribute('href') })`);
        await fresh.evaluate(`document.querySelector('[data-history-back]').click()`);
        const home = await fresh.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000);
        const afterHome = await fresh.evaluate(`({ path: location.pathname, historyLength: history.length })`);
        check('④-5 直接打开错误页无历史时，“返回上一页”回退首页且不保留错误页记录', home && afterHome.path === '/' && freshState.href === '/', JSON.stringify({ freshState, afterHome }));
      } finally {
        await fresh.close();
      }

      // No-JS error fallback: the same link is a plain home link.
      const nojs = await browser.openPage();
      try {
        await nojs.send('Emulation.setScriptExecutionDisabled', { value: true });
        await nojs.goto(`${server.url}/definitely-missing`);
        const nojsState = await nojs.evaluate(`(() => ({ labels: Array.from(document.querySelectorAll('[data-error-page] .action')).map((a) => a.textContent.trim()), hrefs: Array.from(document.querySelectorAll('[data-error-page] .action')).map((a) => a.getAttribute('href')) }))()`);
        await nojs.evaluate(`document.querySelector('[data-error-page] [data-history-back]').click()`);
        const nojsHome = await nojs.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000);
        check('④-6 无 JS 时错误页两个入口仍可用，返回上一页回退首页', JSON.stringify(nojsState.labels) === '["返回上一页","返回首页"]' && JSON.stringify(nojsState.hrefs) === '["/","/"]' && nojsHome, JSON.stringify(nojsState));
      } finally {
        await nojs.close();
      }

      // 390 viewport error page.
      await page.goto(`${server.url}/sub/`);
      await page.setViewport(390, 844);
      await page.goto(`${server.url}/definitely-missing`);
      await page.waitFor(`document.querySelector('[data-error-page]') !== null`, 4000);
      await sleep(200);
      const errMobile = await page.evaluate(`(() => { const r = document.querySelector('[data-error-page]').getBoundingClientRect(); return { overflow: document.documentElement.scrollWidth > innerWidth + 1, left: Math.round(r.left), right: Math.round(r.right), actions: document.querySelectorAll('[data-error-page] .action').length }; })()`);
      check('④-7 390 错误页两操作可见、不横向溢出', errMobile.actions === 2 && !errMobile.overflow && errMobile.left >= 0 && errMobile.right <= 391, JSON.stringify(errMobile));
      await shot(page, 'error-return-390.png');
      await page.setViewport(1440, 900);

      // Return from an archive row (real directory -> archive -> browser back).
      await page.goto(`${server.url}/`);
      await page.waitFor(`document.querySelector('.dir-row[data-file="sample.zip"]') !== null`, 4000);
      await page.evaluate(`document.querySelector('.dir-row[data-file="sample.zip"]').scrollIntoView({ block: 'center' })`);
      await sleep(250);
      const before = await page.evaluate(`(() => { const card = document.querySelector('.content-card'); const row = document.querySelector('.dir-row[data-file="sample.zip"]'); const r = row.getBoundingClientRect(); return { y: Math.round(card.scrollTop), rowTop: Math.round(r.top), rowVisible: r.top >= 0 && r.bottom <= innerHeight + 1 }; })()`);
      await page.evaluate(`document.querySelector('.dir-row[data-file="sample.zip"] a.nm').click()`);
      await page.waitFor(`location.pathname === '/sample.zip/' && document.querySelectorAll('.dir-row').length > 0`, 6000);
      await sleep(250);
      const inArchive = await page.evaluate(`({ path: location.pathname, rows: document.querySelectorAll('.dir-row').length })`);
      await page.evaluate(`history.back()`);
      const highlighted = await page.waitFor(`location.pathname === '/' && document.querySelector('.dir-row[data-file="sample.zip"]')?.classList.contains('is-return')`, 5000);
      await sleep(80);
      const after = await page.evaluate(`(() => { const card = document.querySelector('.content-card'); const row = document.querySelector('.dir-row[data-file="sample.zip"]'); const r = row.getBoundingClientRect(); return { y: Math.round(card.scrollTop), rowTop: Math.round(r.top), highlighted: row.classList.contains('is-return'), visible: r.top >= 0 && r.bottom <= innerHeight + 1 }; })()`);
      measurements.archiveReturn = { before, inArchive, after };
      check('④-8 从真实目录点击压缩包进入后，浏览器返回命中 .is-return 原行', highlighted && after.highlighted && after.visible, JSON.stringify(after));
      check('④-9 返回时恢复原滚动位置（偏差 ≤2px）', Math.abs(after.y - before.y) <= 2 && before.y > 0, JSON.stringify({ before: before.y, after: after.y }));
      await shot(page, 'archive-return-highlight-1440.png');
      await sleep(2500);
      const expired = await page.evaluate(`document.querySelectorAll('.dir-row.is-return').length === 0`);
      check('④-10 原行高亮约 2.2s 后自动消失', expired, String(expired));

      // Inside an archive: browser back to the parent virtual directory also
      // highlights the folder row.
      await page.goto(`${server.url}/sample.zip/`);
      await page.waitFor(`document.querySelector('a.nm[href="/sample.zip/docs/"]') !== null`, 4000);
      await page.evaluate(`document.querySelector('a.nm[href="/sample.zip/docs/"]').click()`);
      await page.waitFor(`location.pathname === '/sample.zip/docs/' && document.querySelectorAll('.dir-row').length > 0`, 5000);
      await sleep(200);
      await page.evaluate(`history.back()`);
      const parentHit = await page.waitFor(`location.pathname === '/sample.zip/' && document.querySelector('.dir-row[data-name="docs"]')?.classList.contains('is-return')`, 5000);
      await sleep(80);
      const parentState = await page.evaluate(`({ path: location.pathname, hit: document.querySelector('.dir-row[data-name="docs"]')?.classList.contains('is-return') === true })`);
      check('④-11 压缩包内返回父虚拟目录时高亮原文件夹行', parentHit && parentState.hit && parentState.path === '/sample.zip/', JSON.stringify(parentState));
      await shot(page, 'archive-return-parent-highlight-1440.png');
    } finally {
      await server.stop();
    }
  }

  // -------------------------------------------------------------------------
  // 5. Directory header hover symmetry (#220 / F-118) + no-formatter source (#221 / F-123)
  // -------------------------------------------------------------------------
  section('⑤ 表头 hover 左右 padding 对称（F-118）');
  {
    const server = await startServer({ root: join(FIXTURES, 'layout/root'), noSettings: true });
    try {
      const dirSort = {};
      for (const [w, h] of [[1440, 800], [1280, 800], [390, 800]]) {
        await page.setViewport(w, h);
        await page.goto(`${server.url}/`);
        await page.waitFor(`!document.querySelector('.dir-sort')?.disabled`, 4000);
        await sleep(200);
        const point = await page.evaluate(`(() => { const r = document.querySelector('.dir-sort[data-sort="time"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
        await page.waitFor(`parseFloat(getComputedStyle(document.querySelector('.dir-sort[data-sort="time"]'), '::before').opacity) > 0.07`, 1500);
        await sleep(200);
        const hover = await page.evaluate(`(() => {
          const btn = document.querySelector('.dir-sort[data-sort="time"]');
          const b = btn.getBoundingClientRect();
          const node = Array.from(btn.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
          const range = document.createRange(); range.selectNodeContents(node);
          const t = range.getBoundingClientRect();
          const s = getComputedStyle(btn); const before = getComputedStyle(btn, '::before');
          const layerL = b.left + parseFloat(before.left), layerR = b.right - parseFloat(before.right);
          return { hover: btn.matches(':hover'), opacity: parseFloat(before.opacity), cssPad: [parseFloat(s.paddingLeft), parseFloat(s.paddingRight)], layer: [layerL, layerR], visualPadLeft: +(t.left - layerL).toFixed(2), visualPadRight: +(layerR - t.right).toFixed(2), overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        })()`);
        await page.evaluate(`document.querySelector('.dir-sort[data-sort="size"]').click()`);
        await page.waitFor(`document.querySelector('.head-size')?.getAttribute('aria-sort') === 'ascending'`, 2000);
        const point2 = await page.evaluate(`(() => { const r = document.querySelector('.dir-sort[data-sort="size"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point2.x, y: point2.y });
        await page.waitFor(`parseFloat(getComputedStyle(document.querySelector('.dir-sort[data-sort="size"]'), '::before').opacity) > 0.07`, 1500);
        await sleep(200);
        const sorted = await page.evaluate(`(() => {
          const btn = document.querySelector('.dir-sort[data-sort="size"]');
          const b = btn.getBoundingClientRect();
          const node = Array.from(btn.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
          const range = document.createRange(); range.selectNodeContents(node);
          const t = range.getBoundingClientRect();
          const m = btn.querySelector('.sort-mark').getBoundingClientRect();
          const before = getComputedStyle(btn, '::before');
          const layerL = b.left + parseFloat(before.left), layerR = b.right - parseFloat(before.right);
          return { ariaSort: btn.closest('.head-col')?.getAttribute('aria-sort'), arrow: getComputedStyle(btn.querySelector('.sort-mark'), '::after').content, visualPadLeft: +(Math.min(t.left, m.left) - layerL).toFixed(2), visualPadRight: +(layerR - Math.max(t.right, m.right)).toFixed(2) };
        })()`);
        dirSort[w] = { hoverTimeUnsorted: hover, hoverSizeSorted: sorted };
        check(`⑤-${w} 未排序时间表头 hover 状态层左右可见 padding 对称（${hover.visualPadLeft}/${hover.visualPadRight}px）`, hover.hover && hover.opacity > 0.07 && hover.visualPadLeft === hover.visualPadRight && hover.visualPadLeft > 0, JSON.stringify({ pad: [hover.visualPadLeft, hover.visualPadRight], cssPad: hover.cssPad, opacity: hover.opacity }));
        check(`⑤-${w} 排序后大小表头 hover 左右 padding 仍对称（${sorted.visualPadLeft}/${sorted.visualPadRight}px）`, sorted.ariaSort === 'ascending' && sorted.visualPadLeft === sorted.visualPadRight && sorted.visualPadLeft > 0 && sorted.arrow.includes('↑'), JSON.stringify({ pad: [sorted.visualPadLeft, sorted.visualPadRight], arrow: sorted.arrow }));
        if (w === 390) check('⑤-390 表头 hover 页面不横向溢出', !hover.overflow, String(hover.overflow));
      }
      measurements.dirSort = dirSort;
    } finally {
      await server.stop();
    }
  }

  section('⑥ 无格式化器文件隐藏按钮/提示（F-123）');
  {
    const noTools = await startServer({ root: join(FIXTURES, 'source/root'), env: { PATH: '' }, noSettings: true });
    let withTools = null;
    try {
      await page.setViewport(1440, 900);
      await page.goto(`${noTools.url}/format/deploy.sh`);
      await page.waitFor(`document.querySelector('.source-wrap') !== null`, 4000);
      await sleep(250);
      const deploy = await page.evaluate(`(() => ({
        formatButton: document.getElementById('format-toggle') !== null,
        formatProvider: document.querySelector('.source-wrap')?.dataset.formatProvider ?? null,
        notes: document.querySelectorAll('.source-format-note, [data-format-unsupported], .source-note').length,
        text: document.body.innerText,
        copy: document.getElementById('copy-file') !== null,
        find: document.getElementById('find-open') !== null,
        actions: Array.from(document.querySelectorAll('.island-actions .action')).map((el) => el.textContent.trim()),
      }))()`);
      measurements.noFormatter = { deploy };
      check('⑥-1 无 shfmt 时 deploy.sh 不显示格式化按钮', deploy.formatButton === false && deploy.formatProvider === null, JSON.stringify({ button: deploy.formatButton, provider: deploy.formatProvider }));
      check('⑥-2 deploy.sh 不再出现“无内置格式化器/请安装 shfmt/插件目录”等提示', deploy.notes === 0 && !/shfmt|无内置格式化器|内置格式化器|插件目录|formatter/i.test(deploy.text), JSON.stringify({ notes: deploy.notes, actions: deploy.actions }));
      check('⑥-3 deploy.sh 仍保留复制与查找操作', deploy.copy && deploy.find, JSON.stringify(deploy.actions));

      await page.goto(`${noTools.url}/format/legacy.dtd`);
      await page.waitFor(`document.querySelector('.source-wrap') !== null`, 4000);
      await sleep(250);
      const dtd = await page.evaluate(`(() => ({
        formatButton: document.getElementById('format-toggle') !== null,
        notes: document.querySelectorAll('.source-format-note, [data-format-unsupported], .source-note').length,
        text: document.body.innerText,
        copy: document.getElementById('copy-file') !== null,
      }))()`);
      measurements.noFormatter.dtd = dtd;
      check('⑥-4 无 XML 格式化器时 DTD 隐藏按钮且不显示缺失提示', dtd.formatButton === false && dtd.notes === 0 && !/shfmt|无内置格式化器|内置格式化器|插件目录|formatter/i.test(dtd.text), JSON.stringify({ button: dtd.formatButton, notes: dtd.notes }));
      check('⑥-5 DTD 源码页仍可复制', dtd.copy === true, String(dtd.copy));

      await page.setViewport(390, 844);
      await page.goto(`${noTools.url}/format/deploy.sh`);
      await page.waitFor(`document.querySelector('.source-wrap') !== null`, 4000);
      const deployMobile = await page.evaluate(`({ format: document.getElementById('format-toggle') !== null, notes: document.querySelectorAll('.source-format-note, [data-format-unsupported]').length, overflow: document.documentElement.scrollWidth > innerWidth + 1 })`);
      check('⑥-6 390 下同样无格式化按钮与提示、无横向溢出', deployMobile.format === false && deployMobile.notes === 0 && !deployMobile.overflow, JSON.stringify(deployMobile));

      withTools = await startServer({ root: join(FIXTURES, 'source/root'), noSettings: true });
      await page.setViewport(1440, 900);
      await page.goto(`${withTools.url}/format/data.json`);
      await page.waitFor(`document.querySelector('.source-wrap') !== null`, 4000);
      await sleep(250);
      const jsonTools = await page.evaluate(`({ format: document.getElementById('format-toggle') !== null, provider: document.querySelector('.source-wrap')?.dataset.formatProvider ?? null, actions: Array.from(document.querySelectorAll('.island-actions .action')).map((el) => el.textContent.trim()) })`);
      measurements.noFormatter.jsonWithTools = jsonTools;
      check('⑥-7 有内置格式化器时 data.json 仍显示格式化按钮与 prettier-json provider', jsonTools.format === true && jsonTools.provider === 'prettier-json', JSON.stringify(jsonTools));
    } finally {
      await noTools.stop();
      if (withTools) await withTools.stop();
    }
  }

  // -------------------------------------------------------------------------
  // 6. Settings per-field `?` help (#224 / F-141)
  // -------------------------------------------------------------------------
  section('⑧ 设置 `?` 桌面浮层与移动内联（F-141）');
  let settingsServer = null;
  let settingsConfigDir = null;
  try {
    settingsConfigDir = await mkdtemp(join(tmpdir(), 'mirador-420-qa-settings-'));
    settingsServer = await startServer({ root: join(FIXTURES, 'settings/root'), configDir: settingsConfigDir });
    await page.setViewport(1440, 900);
    await page.goto(newSettingsLink(settingsServer));
    await page.waitFor(`location.pathname === '/settings' && document.getElementById('settings-page') !== null`, 5000);
    await page.evaluate(`document.querySelectorAll('#settings-page details').forEach((details) => { details.open = true; })`);
    await sleep(250);
    const coverage = await page.evaluate(`(() => {
      const triggers = Array.from(document.querySelectorAll('#settings-page .field-help-trigger'));
      const panels = Array.from(document.querySelectorAll('#settings-page .field-help'));
      return {
        triggers: triggers.length, panels: panels.length,
        broken: triggers.filter((t) => !document.getElementById(t.getAttribute('aria-controls')) || t.getAttribute('aria-expanded') !== 'false').length,
        badLabels: triggers.filter((t) => !t.getAttribute('aria-label') || t.getAttribute('aria-haspopup') !== 'dialog' || !t.getAttribute('aria-describedby')).length,
        panelsRole: panels.filter((p) => p.getAttribute('role') !== 'dialog' || !p.getAttribute('aria-labelledby')).length,
      };
    })()`);
    measurements.settingsHelpCoverage = coverage;
    check('⑧-1 设置页 67 个配置条目各有一个 `?` 触发器和面板，初始收起', coverage.triggers === 67 && coverage.panels === 67 && coverage.broken === 0, JSON.stringify(coverage));
    check('⑧-2 触发器/面板具备 dialog 语义、aria-controls/expanded/describedby', coverage.badLabels === 0 && coverage.panelsRole === 0, JSON.stringify({ badLabels: coverage.badLabels, panelsRole: coverage.panelsRole }));

    const trigger = '[data-help-trigger="archive_max_bytes"]';
    await page.evaluate(`document.querySelector(${JSON.stringify(trigger)}).scrollIntoView({ block: 'center' })`);
    await sleep(200);
    const pt = await pointOf(page, trigger);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await page.waitFor(`document.getElementById('settings-help-archive_max_bytes')?.classList.contains('is-open')`, 1500);
    await sleep(300);
    const g = await page.evaluate(`(() => {
      const panel = document.getElementById('settings-help-archive_max_bytes');
      const rect = panel.getBoundingClientRect();
      const control = document.querySelector('input[name="archive_max_bytes_value"]').getBoundingClientRect();
      return {
        open: panel.classList.contains('is-open'), floating: panel.classList.contains('is-floating'), below: panel.classList.contains('is-below'),
        overlap: !(rect.right <= control.left || rect.left >= control.right || rect.bottom <= control.top || rect.top >= control.bottom),
        inViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        width: Math.round(rect.width), arrow: getComputedStyle(panel).getPropertyValue('--arrow-x').trim(), zIndex: getComputedStyle(panel).zIndex,
        expanded: document.querySelector(${JSON.stringify(trigger)}).getAttribute('aria-expanded'),
        title: panel.querySelector('.field-help__title')?.textContent?.trim() || '',
        text: panel.textContent.trim(),
      };
    })()`);
    measurements.settingsHelpDesktop = g;
    check('⑧-3 桌面 hover 打开贴在字段下方的浮层：宽 360、不遮控件、在视口内、z=80', g.open && g.floating && g.below && !g.overlap && g.inViewport && g.width === 360 && g.zIndex === '80' && g.expanded === 'true', JSON.stringify({ floating: g.floating, below: g.below, overlap: g.overlap, inViewport: g.inViewport, width: g.width, z: g.zIndex }));
    check('⑧-4 说明面板含含义/默认/建议等正式文案且箭头锚定触发器', g.text.includes('默认') && g.text.includes('建议') && g.arrow.endsWith('px') && g.title.length > 0, JSON.stringify({ title: g.title, arrow: g.arrow }));
    await shot(page, 'settings-help-desktop-1440.png');

    const panelCentre = await page.evaluate(`(() => { const rect = document.getElementById('settings-help-archive_max_bytes').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + 60 }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panelCentre.x, y: panelCentre.y });
    await sleep(280);
    const inside = await page.evaluate(`document.getElementById('settings-help-archive_max_bytes')?.classList.contains('is-open') === true`);
    check('⑧-5 指针可移入面板且保持打开', inside, String(inside));

    await clickPoint(page, pt);
    await sleep(150);
    await parkPointer(page);
    await sleep(300);
    const pinned = await page.evaluate(`document.getElementById('settings-help-archive_max_bytes')?.classList.contains('is-open') === true`);
    check('⑧-6 点击固定后移开指针仍保持打开', pinned, String(pinned));

    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(200);
    const esc = await page.evaluate(`({ open: document.querySelectorAll('.field-help.is-open').length, focus: document.activeElement === document.querySelector(${JSON.stringify(trigger)}) })`);
    check('⑧-7 Esc 关闭浮层并把焦点归还触发器', esc.open === 0 && esc.focus, JSON.stringify(esc));

    // Narrow screens: click expands inline below the field.
    await page.setViewport(390, 844);
    await page.evaluate(`window.scrollTo(0, 0)`);
    await sleep(180);
    const mobileBefore = await page.evaluate(`document.documentElement.scrollHeight`);
    await page.evaluate(`document.querySelector(${JSON.stringify(trigger)}).scrollIntoView({ block: 'center' })`);
    await sleep(180);
    const mpt = await pointOf(page, trigger);
    await clickPoint(page, mpt);
    await sleep(350);
    const m = await page.evaluate(`(() => {
      const trigger = document.querySelector(${JSON.stringify(trigger)});
      const panel = document.getElementById(trigger.getAttribute('aria-controls'));
      const rect = panel.getBoundingClientRect();
      const control = document.querySelector('input[name="archive_max_bytes_value"]').getBoundingClientRect();
      const field = document.querySelector('input[name="archive_max_bytes_value"]').closest('.settings-field').getBoundingClientRect();
      return {
        open: panel.classList.contains('is-open'), inline: panel.classList.contains('is-inline'), floating: panel.classList.contains('is-floating'),
        overlap: !(rect.right <= control.left || rect.left >= control.right || rect.bottom <= control.top || rect.top >= control.bottom),
        belowField: rect.top >= field.bottom - 1, overflow: document.documentElement.scrollWidth > innerWidth + 1,
        width: Math.round(rect.width), fieldWidth: Math.round(field.width),
        scrollHeight: document.documentElement.scrollHeight, expanded: trigger.getAttribute('aria-expanded'),
      };
    })()`);
    measurements.settingsHelpMobile = { mobileBefore, ...m };
    check('⑧-8 390 点击 `?` 在字段下方内联展开：不覆盖控件、不横向溢出、宽度对齐字段', m.open && m.inline && !m.floating && !m.overlap && m.belowField && !m.overflow && Math.abs(m.width - m.fieldWidth) <= 2 && m.expanded === 'true', JSON.stringify(m));
    check('⑧-9 内联展开撑高页面而不是盖住后续字段', m.scrollHeight > mobileBefore, JSON.stringify({ before: mobileBefore, after: m.scrollHeight }));
    await shot(page, 'settings-help-mobile-390.png');
    await page.setViewport(1440, 900);
    await page.evaluate(`window.scrollTo(0, 0)`);
    await sleep(150);

    // -----------------------------------------------------------------------
    // 7. Settings confirmation error stays inside the open dialog (#225 / F-126)
    // -----------------------------------------------------------------------
    section('⑩ 设置确认后校验错误内联（F-126 / #225）');
    const inline = await browser.openPage();
    let blocker = null;
    const inlineConfigDir = await mkdtemp(join(tmpdir(), 'mirador-420-qa-inline-'));
    const inlineProfileDir = await mkdtemp(join(tmpdir(), 'mirador-420-qa-inline-profile-'));
    await writeFile(join(inlineProfileDir, 'settings.toml'), `root = "${join(FIXTURES, 'settings/root')}"\n`);
    const inlineServer = await startServer({
      root: join(FIXTURES, 'settings/root'),
      configDir: inlineConfigDir,
      extraArgs: ['--profile', inlineProfileDir],
    });
    try {
      await inline.setViewport(1440, 900);
      await inline.goto(newSettingsLink(inlineServer));
      await inline.waitFor(`document.getElementById('settings-page') !== null`, 5000);
      blocker = net.createServer();
      await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
      const blockedPort = blocker.address().port;
      await inline.evaluate(`(() => {
        window.__settingsInlineMarker = 'keep';
        window.__settingsInlineDocument = document;
        document.getElementById('settings-confirm-dialog').dataset.inlineMarker = 'keep';
        const input = document.querySelector('input[name="port"]');
        input.value = '${blockedPort}';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('button[value="save"]').click();
      })()`);
      const dialogOpen = await inline.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2500);
      await inline.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
      const errorShown = await inline.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true && document.getElementById('settings-confirm-error')?.hidden === false && document.getElementById('settings-confirm-error').textContent.includes('无法监听')`, 7000);
      await sleep(300);
      const err = await inline.evaluate(`(() => {
        const dialog = document.getElementById('settings-confirm-dialog');
        const e = document.getElementById('settings-confirm-error');
        const input = document.querySelector('input[name="port"]');
        const goto = document.getElementById('settings-confirm-goto');
        return {
          open: dialog?.open === true, err: e?.textContent?.trim() || '', errHidden: e?.hidden,
          marker: window.__settingsInlineMarker, sameDocument: window.__settingsInlineDocument === document,
          dialogMarker: dialog?.dataset.inlineMarker, url: location.href,
          portValue: input?.value, invalid: input?.getAttribute('aria-invalid'),
          fieldErrorVisible: document.getElementById('settings-error-port')?.hidden === false,
          goto: goto ? { text: goto.textContent.trim(), hidden: goto.hidden } : null,
          focused: document.activeElement?.id || document.activeElement?.name || document.activeElement?.tagName,
          confirmText: document.getElementById('settings-confirm-confirm')?.textContent?.trim() || '',
        };
      })()`);
      measurements.settingsInlineError = { dialogOpen, blockedPort, ...err };
      check('⑩-1 确认保存后服务端校验失败（端口占用）错误留在当前确认弹窗内', dialogOpen && errorShown && err.open && err.err.includes('无法监听'), JSON.stringify({ open: err.open, err: err.err }));
      check('⑩-2 错误出现后没有整页重载：同一 document/dialog 实例与标记仍在', err.marker === 'keep' && err.sameDocument === true && err.dialogMarker === 'keep' && err.url.includes('__mirador=settings'), JSON.stringify({ marker: err.marker, sameDocument: err.sameDocument, dialogMarker: err.dialogMarker, url: err.url }));
      check('⑩-3 保留表单值与待保存动作', err.portValue === String(blockedPort) && err.confirmText === '确认保存', JSON.stringify({ port: err.portValue, confirm: err.confirmText }));
      check('⑩-4 字段被标为无效并提供“监听端口”定位按钮，焦点仍在确认按钮', err.invalid === 'true' && err.fieldErrorVisible && err.goto?.hidden === false && err.goto.text.includes('监听端口') && err.focused === 'settings-confirm-confirm', JSON.stringify({ invalid: err.invalid, fieldError: err.fieldErrorVisible, goto: err.goto, focused: err.focused }));
      await shot(inline, 'settings-confirm-error-1440.png');

      await inline.evaluate(`document.getElementById('settings-confirm-goto').click()`);
      await sleep(300);
      const jumped = await inline.evaluate(`(() => { const input = document.querySelector('input[name="port"]'); const errEl = document.getElementById('settings-error-port'); return { dialogOpen: document.getElementById('settings-confirm-dialog')?.open === true, focused: document.activeElement === input, errorVisible: errEl?.hidden === false, detailsOpen: input.closest('details')?.open === true }; })()`);
      check('⑩-5 点击“监听端口”定位按钮关闭弹窗、展开分组并聚焦错误字段', !jumped.dialogOpen && jumped.focused && jumped.errorVisible && jumped.detailsOpen, JSON.stringify(jumped));
      await shot(inline, 'settings-confirm-error-field-1440.png');

      // The same flow still succeeds once the conflicting port is corrected.
      await inline.evaluate(`(() => { const input = document.querySelector('input[name="port"]'); input.value = '${inlineServer.port}'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('button[value="save"]').click(); })()`);
      await inline.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2500);
      await inline.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
      const saved = await inline.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-saved-status') !== null`, 8000);
      check('⑩-6 修正端口后重新确认可正常保存（成功路径不回归）', saved, await inline.evaluate(`location.href`));
    } finally {
      if (blocker) await new Promise((resolve) => blocker.close(resolve));
      await inline.close();
      await inlineServer.stop();
      await rm(inlineConfigDir, { recursive: true, force: true }).catch(() => {});
      await rm(inlineProfileDir, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    if (settingsServer) await settingsServer.stop();
    if (settingsConfigDir) await rm(settingsConfigDir, { recursive: true, force: true }).catch(() => {});
  }

  // -------------------------------------------------------------------------
  // 8. Loading scenes: extract / preview / search / format / export + reduced motion
  // -------------------------------------------------------------------------
  section('⑨ loading 5 场景（extract / format / search / preview / export）与 reduced motion（F-134）');
  {
    const readStage = () => page.evaluate(`(() => {
      const overlay = document.querySelector('.loading-overlay');
      const card = document.querySelector('.loading-card');
      const stage = overlay?.querySelector('.loading-stage');
      const scene = stage?.querySelector('.scene');
      const parts = scene ? Array.from(scene.querySelectorAll('*')) : [];
      return {
        scene: stage?.dataset.scene || '', text: card?.textContent?.trim() || '',
        message: overlay?.querySelector('.loading-message')?.textContent?.trim() || '',
        role: card?.getAttribute('role') || '', live: card?.getAttribute('aria-live') || '', atomic: card?.getAttribute('aria-atomic') || '',
        dock: overlay?.dataset.dock || '', spinner: !!card?.querySelector('.loading-spinner'),
        animations: parts.map((el) => getComputedStyle(el).animationName).filter((n) => n && n !== 'none'),
        overlayAnimation: overlay ? getComputedStyle(overlay).animationName : '',
        cardAnimation: card ? getComputedStyle(card).animationName : '',
        sceneVisible: parts.filter((part) => Number.parseFloat(getComputedStyle(part).opacity) > 0.05).length,
        stageBg: stage ? getComputedStyle(stage).backgroundColor : '',
        skeleton: document.querySelector('.source-skeleton, .source-loading-overlay') !== null,
        cardRect: card ? (() => { const r = card.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top) }; })() : null,
      };
    })()`);

    const escapeOverlay = async () => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await sleep(220);
      return page.evaluate(`({ overlay: document.querySelector('.loading-overlay') !== null, path: location.pathname })`);
    };

    // 8a. extract: entering an archive (next document request held with 204)
    const archives = await startServer({ root: join(FIXTURES, 'archives/root'), noSettings: true });
    let archiveProxy = null;
    try {
      archiveProxy = await startProxy(archives.url, ['/sample.zip']);
      await page.setViewport(1440, 900);
      await page.goto(`${archiveProxy.url}/`);
      await page.waitFor(`document.querySelector('a.nm[href="/sample.zip"]') !== null`, 4000);
      await page.evaluate(`document.querySelector('a.nm[href="/sample.zip"]').click()`);
      await sleep(520);
      const extract = await readStage();
      measurements.loadingExtract = extract;
      check('⑨-1 进入压缩包显示“正在解压…”与 extract 场景', extract.scene === 'extract' && extract.message.includes('正在解压') && extract.role === 'status' && extract.live === 'polite', JSON.stringify({ scene: extract.scene, message: extract.message, role: extract.role }));
      check('⑨-2 extract 场景有专属动画且不是旧的 loading-spinner', extract.animations.includes('ex-item') && extract.spinner === false, JSON.stringify(extract.animations));
      await shot(page, 'loading-extract-1440.png');
      const cleared = await escapeOverlay();
      check('⑨-3 Escape 可关闭导航 loading，页面留在原目录', !cleared.overlay && cleared.path === '/', JSON.stringify(cleared));
    } finally {
      if (archiveProxy) await archiveProxy.stop();
      await archives.stop();
    }

    // 8b. preview: entering a markdown document from a directory
    const directory = await startServer({ root: join(FIXTURES, 'directory/root'), noSettings: true });
    let directoryProxy = null;
    try {
      directoryProxy = await startProxy(directory.url, ['/a.md']);
      await page.setViewport(1440, 900);
      await page.goto(`${directoryProxy.url}/`);
      await page.waitFor(`document.querySelector('a.nm[href="/a.md"]') !== null`, 4000);
      await page.evaluate(`document.querySelector('a.nm[href="/a.md"]').click()`);
      await sleep(520);
      const preview = await readStage();
      measurements.loadingPreview = preview;
      check('⑨-4 打开文档显示“正在加载…”与 preview 场景', preview.scene === 'preview' && preview.message.includes('正在加载') && preview.role === 'status' && preview.spinner === false, JSON.stringify({ scene: preview.scene, message: preview.message }));
      check('⑨-5 preview 场景有专属动画', preview.animations.some((name) => name.startsWith('pv-')), JSON.stringify(preview.animations));
      await shot(page, 'loading-preview-1440.png');
      const previewCleared = await escapeOverlay();
      check('⑨-6 Escape 关闭 preview loading，页面留在原目录', !previewCleared.overlay && previewCleared.path === '/', JSON.stringify(previewCleared));
    } finally {
      if (directoryProxy) await directoryProxy.stop();
      await directory.stop();
    }

    // 8c. search: submitting the search form
    const search = await startServer({ root: join(FIXTURES, 'search/root'), noSettings: true });
    let searchProxy = null;
    try {
      searchProxy = await startProxy(search.url, ['/search']);
      await page.setViewport(1440, 900);
      await page.goto(`${searchProxy.url}/doc.md`);
      await page.waitFor(`document.getElementById('search-form') !== null`, 4000);
      await page.evaluate(`(() => { document.getElementById('search-input').value = 'needle'; document.getElementById('search-form').requestSubmit(); })()`);
      await sleep(520);
      const searchStage = await readStage();
      measurements.loadingSearch = searchStage;
      check('⑨-7 提交搜索显示“正在搜索…”与 search 场景', searchStage.scene === 'search' && searchStage.message.includes('正在搜索') && searchStage.spinner === false, JSON.stringify({ scene: searchStage.scene, message: searchStage.message }));
      check('⑨-8 search 场景有专属动画', searchStage.animations.includes('se-lens'), JSON.stringify(searchStage.animations));
      await shot(page, 'loading-search-1440.png');
      const searchCleared = await escapeOverlay();
      check('⑨-9 Escape 关闭搜索 loading，页面留在原文档', !searchCleared.overlay && searchCleared.path === '/doc.md', JSON.stringify(searchCleared));
    } finally {
      if (searchProxy) await searchProxy.stop();
      await search.stop();
    }

    // 8d. format: delayed formatter worker so the overlay is observable; then
    // reduced motion keeps the static scene frame.
    const source = await startServer({ root: join(FIXTURES, 'source/root'), noSettings: true });
    try {
      await page.setViewport(1440, 900);
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await page.goto(`${source.url}/format.json`);
      await page.waitFor(`document.getElementById('format-toggle') !== null`, 4000);
      await page.evaluate(`(() => {
        const RealWorker = window.Worker;
        window.Worker = class {
          constructor(url, options) {
            this.inner = new RealWorker(url, options);
            this.inner.onmessage = (event) => window.setTimeout(() => { if (this.onmessage) this.onmessage(event); }, 2600);
            this.inner.onerror = (event) => { if (this.onerror) this.onerror(event); };
          }
          postMessage(message) { this.inner.postMessage(message); }
          terminate() { this.inner.terminate(); }
        };
      })()`);
      await page.evaluate(`document.getElementById('format-toggle').click()`);
      await page.waitFor(`document.querySelector('.loading-stage[data-scene="format"]') !== null`, 3000);
      await sleep(500);
      const format = await readStage();
      measurements.loadingFormat = format;
      check('⑨-10 格式化显示“正在格式化…”与 format 场景，且没有整块不透明骨架', format.scene === 'format' && format.message.includes('正在格式化') && format.spinner === false && format.skeleton === false, JSON.stringify({ scene: format.scene, message: format.message, skeleton: format.skeleton, card: format.cardRect }));
      check('⑨-11 format 场景有专属动画', format.animations.some((name) => name.startsWith('fm-')), JSON.stringify(format.animations));
      await shot(page, 'loading-format-1440.png');

      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await sleep(350);
      const reduced = await readStage();
      const staticFrame = await page.evaluate(`(() => { const scene = document.querySelector('.loading-stage[data-scene="format"] .scene'); const fmCheck = scene?.querySelector('.fm-check'); const line = scene?.querySelector('.fm-2 rect'); return { checkOpacity: fmCheck ? getComputedStyle(fmCheck).opacity : '', lineOpacity: line ? getComputedStyle(line).opacity : '', mediaReduce: matchMedia('(prefers-reduced-motion: reduce)').matches }; })()`);
      measurements.loadingFormatReduced = { ...reduced, ...staticFrame };
      check('⑨-12 reduced motion 关闭 loading 卡片/场景动画，但保留静态代表帧', staticFrame.mediaReduce && reduced.animations.length === 0 && reduced.overlayAnimation === 'none' && reduced.cardAnimation === 'none' && staticFrame.checkOpacity === '1' && staticFrame.lineOpacity === '0.82', JSON.stringify({ animations: reduced.animations, overlay: reduced.overlayAnimation, card: reduced.cardAnimation, ...staticFrame }));
      await shot(page, 'loading-format-reduced-1440.png');
      const formatDone = await page.waitFor(`document.querySelector('.loading-overlay') === null && document.querySelector('.source-format-view code') !== null`, 8000);
      await page.send('Emulation.setEmulatedMedia', { features: [] });
      check('⑨-13 reduced motion 下格式化仍正常完成并移除 loading', formatDone, String(formatDone));
    } finally {
      await source.stop();
    }

    // 8e. export: bottom dock while the offline package prepares.
    const exportServer = await startServer({ root: join(FIXTURES, 'export/root'), noSettings: true });
    try {
      await page.setViewport(1440, 900);
      await page.goto(`${exportServer.url}/doc.md`);
      await page.waitFor(`document.getElementById('export-html') !== null`, 4000);
      const exportEnabled = await page.evaluate(`document.getElementById('export-offline') === null && !document.getElementById('export-html').disabled`);
      await setNetworkLatency(page, 3500);
      await page.evaluate(`document.getElementById('export-html').click()`);
      await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 2000);
      await page.evaluate(`document.getElementById('export-offline').click()`);
      await page.waitFor(`document.querySelector('.loading-overlay[data-dock="bottom"] .loading-stage[data-scene="export"]') !== null`, 3500);
      await sleep(500);
      const exp = await page.evaluate(`(() => {
        const overlay = document.querySelector('.loading-overlay');
        const stage = overlay?.querySelector('.loading-stage');
        const card = overlay?.querySelector('.loading-card');
        const scene = stage?.querySelector('.scene');
        const bar = overlay?.querySelector('.loading-progress');
        const parts = scene ? Array.from(scene.querySelectorAll('*')) : [];
        return {
          dock: overlay?.dataset.dock || '', scene: stage?.dataset.scene || '',
          message: overlay?.querySelector('.loading-message')?.textContent?.trim() || '',
          detail: overlay?.querySelector('.loading-detail')?.textContent?.trim() || '',
          indeterminate: bar?.classList.contains('is-indeterminate') || false,
          animations: parts.map((el) => getComputedStyle(el).animationName).filter((n) => n && n !== 'none'),
          role: card?.getAttribute('role') || '', live: card?.getAttribute('aria-live') || '',
          position: overlay ? getComputedStyle(overlay).position : '',
          overlayAnimation: overlay ? getComputedStyle(overlay).animationName : '',
          spinner: !!card?.querySelector('.loading-spinner'),
        };
      })()`);
      measurements.loadingExport = { exportEnabled, ...exp };
      check('⑨-14 导出使用底部 dock：正在导出 + export 场景 + 真实阶段', exp.dock === 'bottom' && exp.scene === 'export' && exp.message.includes('正在导出') && exp.detail.includes('生成离线包') && exp.indeterminate === true, JSON.stringify({ dock: exp.dock, scene: exp.scene, message: exp.message, detail: exp.detail, indeterminate: exp.indeterminate }));
      check('⑨-15 export 场景有专属动画、无旧 spinner，overlay 非全屏遮挡（dock）', exp.animations.length > 0 && exp.spinner === false && exp.role === 'status' && exp.live === 'polite', JSON.stringify({ animations: exp.animations, role: exp.role, live: exp.live }));
      await shot(page, 'loading-export-1440.png');
      const expGone = await page.waitFor(`document.querySelector('.loading-overlay') === null`, 12000);
      await setNetworkLatency(page, 0);
      check('⑨-16 导出 loading 完成后自动消失', expGone, String(expGone));
    } finally {
      await exportServer.stop();
    }
  }
} catch (error) {
  failed = true;
  console.error('\nCAPTURE ERROR:', error?.stack || error);
  check('capture script completed without throwing', false, String(error?.message || error));
} finally {
  try { await page.close(); } catch { /* ignore */ }
  try { await browser.close(); } catch { /* ignore */ }
  const pass = checks.filter((c) => c.ok).length;
  const fail = checks.filter((c) => !c.ok).length;
  await writeFile(join(OUT, 'checks.txt'), `${checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`).join('\n')}\n\nPASS=${pass} FAIL=${fail}\n`);
  await writeFile(join(OUT, 'measurements.json'), `${JSON.stringify(measurements, null, 2)}\n`);
  console.log(`\nQA CHECKS: PASS=${pass} FAIL=${fail}`);
  process.exitCode = fail > 0 || failed ? 1 : 0;
}
