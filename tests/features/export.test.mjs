import { FIXTURES, startServer, launchBrowser, fetchText } from './harness.mjs';
import { join } from 'node:path';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

function readZipEntry(zipPath, name) {
  const result = spawnSync('unzip', ['-p', zipPath, name], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout : '';
}

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'export/root') });
  const browser = await launchBrowser();
  const tempDir = await mkdtemp(join(tmpdir(), 'mirador-export-test-'));
  try {
    const page = await browser.openPage();
    const installCapture = async (target = page) => {
      await target.evaluate(`(() => {
        if (!window.__origCreateObjectURL) {
          window.__origCreateObjectURL = URL.createObjectURL.bind(URL);
          window.__origAnchorClick = HTMLAnchorElement.prototype.click;
          URL.createObjectURL = (blob) => {
            const url = window.__origCreateObjectURL(blob);
            const entry = { url, blob, type: blob.type, size: blob.size, name: '' };
            window.__captures.push(entry);
            window.__lastCapture = entry;
            return url;
          };
          HTMLAnchorElement.prototype.click = function () {
            if (this.download && window.__lastCapture) {
              window.__lastCapture.name = this.download;
              return;
            }
            return window.__origAnchorClick.call(this);
          };
        }
        window.__captures = [];
        window.__lastCapture = null;
      })()`);
    };
    const waitCapture = async (targetOrTimeout = page, maybeTimeout = 8000) => {
      const target = typeof targetOrTimeout === 'number' ? page : targetOrTimeout;
      const timeout = typeof targetOrTimeout === 'number' ? targetOrTimeout : maybeTimeout;
      const ok = await target.waitFor(`window.__captures.length > 0`, timeout);
      if (!ok) return null;
      return target.evaluate(`(async () => {
        const entry = window.__captures[0];
        const blob = entry.blob;
        const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
        return {
          name: entry.name,
          type: entry.type,
          size: entry.size,
          magic: Array.from(bytes),
          text: entry.type.includes('text') ? await blob.text() : '',
        };
      })()`);
    };

    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('export buttons present', await page.evaluate(`['export-png','export-pdf','export-html'].every((id) => document.getElementById(id) !== null)`), true);
    await page.evaluate(`document.getElementById('export-html').click()`);
    check.eq('export html menu opens', await page.waitFor(`document.querySelectorAll('[role="menuitem"], .export-menu button').length >= 2`, 2000), true);
    const menuText = await page.evaluate(`document.querySelector('.export-menu')?.textContent || document.body.textContent`);
    check.eq('menu has single html and offline package options', menuText.includes('单文件') && menuText.includes('离线包'), true);
    check.eq('export menu focuses first item on open', await page.evaluate(`document.activeElement?.id`), 'export-single');
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown' });
    check.eq('export menu arrow key moves to offline package', await page.evaluate(`document.activeElement?.id`), 'export-offline');
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('export menu escape closes and restores focus', await page.waitFor(`document.getElementById('export-menu')?.hidden === true && document.activeElement?.id === 'export-html'`, 1000), true);
    await page.evaluate(`document.getElementById('export-html').click()`);
    await page.evaluate(`document.body.click()`);
    check.eq('export menu closes on outside click', await page.waitFor(`document.getElementById('export-menu')?.hidden === true`, 1000), true);

    // F-95: PNG export produces a real opaque image with white background.
    await installCapture();
    await page.evaluate(`document.getElementById('export-png').click()`);
    const png = await page.evaluate(`(async () => {
      for (let i = 0; i < 80 && window.__captures.length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const entry = window.__captures[0];
      if (!entry) return null;
      const blob = entry.blob;
      const flag = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(Array.from(new Uint8Array(reader.result).slice(0, 8)));
        reader.readAsArrayBuffer(blob.slice(0, 8));
      });
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1);
      const pixel = Array.from(ctx.getImageData(0, 0, 1, 1).data);
      const buttonDone = document.getElementById('export-png')?.classList.contains('is-done') || false;
      return { name: entry.name, type: entry.type, size: entry.size, magic: flag, width: bitmap.width, height: bitmap.height, pixel, buttonDone };
    })()`);
    check.eq('png export blob type and filename', Boolean(png && png.type === 'image/png' && png.name.endsWith('.png') && png.size > 100), true);
    check.eq('png export has png magic bytes', JSON.stringify(png?.magic), JSON.stringify([137, 80, 78, 71, 13, 10, 26, 10]));
    check.eq('png export is 2x and has positive height', Boolean(png && png.width >= 1000 && png.height > 0 && png.width % 2 === 0), true);
    check.eq('png export has light background', Boolean(png && png.pixel[0] >= 230 && png.pixel[1] >= 230 && png.pixel[2] >= 230 && png.pixel[3] === 255), true);
    check.eq('png export marks done state', png?.buttonDone === true, true);
    await new Promise((resolve) => setTimeout(resolve, 650));
    check.eq('png export button recovers after done', await page.evaluate(`document.getElementById('export-png')?.disabled === false`), true);

    // F-104/F-112/F-114: single-file HTML carries palette, embedded images/fonts and linked pages.
    await page.evaluate(`localStorage.setItem('mirador-theme', 'dark'); localStorage.setItem('mirador-palette', 'moss');`);
    await page.reload();
    check.eq('export test starts with moss palette', await page.evaluate(`document.documentElement.dataset.palette`), 'moss');
    await installCapture();
    await page.evaluate(`(() => {
      window.__progressLog = [];
      const record = () => {
        const bar = document.querySelector('.export-progress');
        if (!bar) return;
        const state = {
          text: bar.querySelector('.export-progress-label')?.textContent || '',
          now: bar.getAttribute('aria-valuenow'),
          indeterminate: bar.classList.contains('is-indeterminate'),
        };
        const last = window.__progressLog[window.__progressLog.length - 1];
        if (!last || last.text !== state.text || last.now !== state.now || last.indeterminate !== state.indeterminate) {
          window.__progressLog.push(state);
        }
      };
      const observer = new MutationObserver(record);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-valuenow', 'class', 'style'] });
      window.__progressObserver = observer;
      record();
    })()`);
    await page.evaluate(`document.getElementById('export-html').click()`);
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
    await page.evaluate(`document.getElementById('export-single').click()`);
    const standalone = await waitCapture(10000);
    const progressLog = await page.evaluate(`(() => { window.__progressObserver?.disconnect(); return window.__progressLog || []; })()`);
    const progressValues = progressLog.map((item) => Number.parseInt(item.now || '', 10)).filter((value) => Number.isFinite(value));
    const progressText = progressLog.map((item) => item.text).join(' | ');
    check.eq('single html progress reports collection stages', progressText.includes('收集链接文档') && progressText.includes('内嵌资源'), true);
    check.eq('single html progress advances monotonically to completion', progressValues.length >= 3 && progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]) && Math.max(...progressValues) >= 80, true);
    check.eq('single html export completes with html blob', Boolean(standalone && standalone.name.endsWith('.html') && standalone.type.includes('text/html')), true);
    const html = standalone?.text || '';
    check.includes('single html starts with doctype', html, '<!doctype html>');
    check.includes('single html writes current dark theme', html, 'data-theme="dark"');
    check.includes('single html writes current palette', html, 'data-palette="moss"');
    check.includes('single html embeds current palette css only', html.includes('[data-palette="moss"]') && !html.includes('[data-palette="rose"]'), true);
    check.includes('single html embeds png data uri', html, 'data:image/png;base64,');
    check.includes('single html embeds jpeg data uri', html, 'data:image/jpeg;base64,');
    check.includes('single html embeds svg image', html, 'data:image/svg+xml');
    check.includes('single html embeds fonts', html, 'data:font/woff2;base64,');
    check.eq('single html hides copy UI without js and in print', html.includes('html.no-export-js .copy-btn') && html.includes('@media print'), true);
    check.eq('single html excludes external asset urls', html.includes('src="/_assets') || html.includes('href="/_assets'), false);
    const linkedPages = (html.match(/"kind":"markdown"/g) || []).length;
    check.eq('single html recursively embeds linked documents', linkedPages >= 4, true);
    check.includes('single html embeds runtime navigation script', html, 'var __MIRADOR_PAGES_LIST');
    check.includes('single html embeds linked guide copy', html, 'Guide');
    check.eq('complete single html export shows no warning toast', await page.evaluate(`document.getElementById('mirador-toast') === null`), true);
    const exportedDocPath = join(tempDir, 'doc-export.html');
    await writeFile(exportedDocPath, html);
    await page.goto(`file://${exportedDocPath}`);
    check.eq('exported html opens offline and runs runtime script', await page.waitFor(`document.body.textContent.includes('Export Doc')`, 4000), true);
    const navLink = await page.evaluate(`(() => { const link = Array.from(document.querySelectorAll('a')).find((a) => a.textContent.trim() === 'Guide'); return link ? link.getAttribute('href') : null; })()`);
    check.eq('exported linked document uses in-file hash', Boolean(navLink && navLink.startsWith('#p')), true);
    if (navLink) {
      await page.evaluate(`document.querySelector('a[href="${navLink}"]')?.click()`);
      check.eq('exported in-file navigation shows linked document', await page.waitFor(`location.hash === ${JSON.stringify(navLink)} && document.body.textContent.includes('Guide')`, 2000), true);
    }
    await page.goto(`file://${exportedDocPath}`);
    await page.evaluate(`document.execCommand = () => { window.__copyCalled = true; return true; }; document.querySelector('.copy-btn')?.click();`);
    check.eq('exported copy button updates label', await page.waitFor(`document.querySelector('.copy-label')?.textContent === '已复制'`, 1500), true);

    // F-113: raw HTML behavior survives standalone export.
    await page.goto(`${server.url}/raw.md`);
    await installCapture();
    await page.evaluate(`document.getElementById('export-html').click()`);
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
    await page.evaluate(`document.getElementById('export-single').click()`);
    const rawExport = await waitCapture(10000);
    const rawHtml = rawExport?.text || '';
    check.includes('raw export keeps inline script', rawHtml, 'document.body.dataset.raw');
    check.includes('raw export keeps onclick handler', rawHtml, 'onclick=');
    check.includes('raw export keeps copy runtime', rawHtml, 'copy-btn');
    const rawPath = join(tempDir, 'raw-export.html');
    await writeFile(rawPath, rawHtml);
    await page.goto(`file://${rawPath}`);
    check.eq('raw export script executes offline', await page.waitFor(`document.body.dataset.raw === '1'`, 2000), true);
    await page.evaluate(`document.querySelector('button[onclick]')?.click()`);
    check.eq('raw export inline handler still works', await page.evaluate(`document.querySelector('button[onclick]')?.dataset.clicked === '1'`), true);
    await page.close();

    // Partial single-file exports ask for confirmation before downloading.
    const warnPage = await browser.openPage();
    await warnPage.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await warnPage.setViewport(1440, 900);
    const attemptSingleFrom = async (url, decision) => {
      await warnPage.goto(url);
      await warnPage.evaluate(`document.getElementById('mirador-toast')?.remove()`);
      await installCapture(warnPage);
      await warnPage.evaluate(`document.getElementById('export-html').click()`);
      await warnPage.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
      await warnPage.evaluate(`document.getElementById('export-single').click()`);
      const dialogShown = await warnPage.waitFor(`document.querySelector('.export-confirm') !== null`, 10000);
      const message = await warnPage.evaluate(`document.querySelector('.export-confirm-message')?.textContent || ''`);
      const title = await warnPage.evaluate(`document.querySelector('.export-confirm-title')?.textContent || ''`);
      const capturesBefore = await warnPage.evaluate(`window.__captures.length`);
      const progressHidden = await warnPage.evaluate(`document.querySelector('.export-progress') === null`);
      const focused = await warnPage.evaluate(`document.activeElement?.id`);
      if (decision === 'escape') {
        await warnPage.evaluate(`document.getElementById('export-confirm-cancel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      } else if (decision === 'cancel') {
        await warnPage.evaluate(`document.getElementById('export-confirm-cancel')?.click()`);
      } else {
        await warnPage.evaluate(`document.getElementById('export-confirm-continue')?.click()`);
      }
      const dialogClosed = await warnPage.waitFor(`document.querySelector('.export-confirm') === null`, 2000);
      let output = null;
      if (decision === 'confirm') output = await waitCapture(warnPage, 10000);
      const capturesAfter = await warnPage.evaluate(`window.__captures.length`);
      const toast = await warnPage.evaluate(`document.getElementById('mirador-toast')?.textContent || ''`);
      return { dialogShown, message, title, capturesBefore, progressHidden, focused, dialogClosed, output, capturesAfter, toast };
    };
    const mediaCancel = await attemptSingleFrom(`${server.url}/media.md`, 'cancel');
    check.eq('partial export opens confirmation dialog before download', mediaCancel.dialogShown && mediaCancel.title === '部分内容未内嵌', true);
    check.eq('confirmation dialog appears before any download', mediaCancel.capturesBefore === 0 && mediaCancel.progressHidden, true);
    check.eq('confirmation dialog focuses cancel by default', mediaCancel.focused, 'export-confirm-cancel');
    check.includes('partial export dialog names missing image', mediaCancel.message, '1 张图片');
    check.includes('partial export dialog names media', mediaCancel.message, '1 个音视频');
    check.includes('partial export dialog explains offline missing', mediaCancel.message, '离线打开会缺失');
    check.includes('partial export dialog keeps offline package suggestion', mediaCancel.message, '建议改用导出离线包');
    check.includes('partial export dialog asks to continue', mediaCancel.message, '仍要继续导出单文件 HTML 吗');
    check.eq('partial export dialog replaces vague old text', mediaCancel.message.includes('内容较大，建议改用导出离线包'), false);
    check.eq('cancel closes dialog without downloading', mediaCancel.dialogClosed && mediaCancel.capturesAfter === 0, true);
    await warnPage.evaluate(`document.getElementById('export-html').click()`);
    check.eq('after cancel offline package remains available', await warnPage.waitFor(`document.getElementById('export-offline')?.disabled === false`, 1000), true);
    await warnPage.evaluate(`document.body.click()`);
    const mediaEscape = await attemptSingleFrom(`${server.url}/media.md`, 'escape');
    check.eq('escape cancels partial export without downloading', mediaEscape.dialogClosed && mediaEscape.capturesAfter === 0, true);
    const mediaConfirm = await attemptSingleFrom(`${server.url}/media.md`, 'confirm');
    check.eq('confirm downloads partial single html', Boolean(mediaConfirm.dialogClosed && mediaConfirm.output && mediaConfirm.output.name.endsWith('.html') && mediaConfirm.capturesAfter === 1), true);
    check.eq('confirmed partial export shows no vague post-export toast', mediaConfirm.toast === '', true);

    const pagesServer = await startServer({
      root: join(FIXTURES, 'export/root'),
      extraArgs: ['--export-max-pages', '1'],
    });
    try {
      const pageLimit = await attemptSingleFrom(`${pagesServer.url}/doc.md`, 'confirm');
      check.eq('page limit confirmation blocks until confirmed', pageLimit.capturesBefore === 0 && Boolean(pageLimit.output && pageLimit.output.name.endsWith('.html')), true);
      check.includes('page limit dialog names linked docs', pageLimit.message, '篇链接文档未内嵌');
      check.includes('page limit dialog states limit reason', pageLimit.message, '超过链接文档页数或深度限制');
    } finally {
      await pagesServer.stop();
    }

    const budgetServer = await startServer({
      root: join(FIXTURES, 'export/root'),
      extraArgs: ['--export-max-bytes', '1'],
    });
    try {
      const budgetLimit = await attemptSingleFrom(`${budgetServer.url}/doc.md`, 'confirm');
      check.eq('budget limit confirmation still allows export after confirm', budgetLimit.capturesBefore === 0 && Boolean(budgetLimit.output && budgetLimit.output.name.endsWith('.html')), true);
      check.includes('budget limit dialog names missing items', budgetLimit.message, '未内嵌');
      check.includes('budget limit dialog states size reason', budgetLimit.message, '超出导出大小上限');
    } finally {
      await budgetServer.stop();
    }
    await warnPage.goto(`${server.url}/doc.md`);
    await warnPage.evaluate(`(() => {
      window.__realFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = String(input);
        if (url.includes('__mirador=offline') && url.includes('prepare=1')) {
          return new Promise((resolve) => {
            window.__releaseOffline = () => resolve(window.__realFetch(input, init));
          });
        }
        return window.__realFetch(input, init);
      };
      const previousClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) {
          window.__offlineHref = this.href;
          return;
        }
        return previousClick.call(this);
      };
    })()`);
    await warnPage.evaluate(`document.getElementById('export-html').click()`);
    await warnPage.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
    await warnPage.evaluate(`document.getElementById('export-offline').click()`);
    check.eq('offline export shows indeterminate progress while server builds', await warnPage.waitFor(`(() => {
      const bar = document.querySelector('.export-progress');
      const label = bar?.querySelector('.export-progress-label')?.textContent || '';
      return Boolean(bar && bar.classList.contains('is-indeterminate') && label.includes('生成离线包') && bar.getAttribute('aria-valuenow') === null);
    })()`, 2000), true);
    check.eq('offline indeterminate bar is animated', await warnPage.evaluate(`getComputedStyle(document.querySelector('.export-progress.is-indeterminate .export-progress-fill')).animationName`) !== 'none', true);
    await warnPage.evaluate(`window.fetch = window.__realFetch; window.__releaseOffline?.();`);
    check.eq('offline export completes after indeterminate phase', await warnPage.waitFor(`Boolean(window.__offlineHref?.includes('token=')) && document.querySelector('.export-progress') === null`, 3000), true);
    await warnPage.close();

    // F-119: offline package contains generated HTML with selected palette/theme.
    const prepare = await fetchText(`${server.url}/doc.md?__mirador=offline&prepare=1&theme=dark&palette=rose`, { headers: { Accept: 'application/json' } });
    let data = null;
    try { data = JSON.parse(prepare.text); } catch { /* not json */ }
    check.eq('offline prepare returns token', Boolean(data && data.token), true);
    if (data?.token) {
      const zip = await fetch(`${server.url}/doc.md?__mirador=offline&token=${encodeURIComponent(data.token)}`);
      const bytes = Buffer.from(await zip.arrayBuffer());
      const zipPath = join(tempDir, 'offline.zip');
      await writeFile(zipPath, bytes);
      check.eq('offline package download status', zip.status, 200);
      check.eq('offline package zip magic', bytes.subarray(0, 2).toString(), 'PK');
      check.includes('offline package contains assets dir', bytes.toString('latin1'), '_mirador/');
      check.includes('offline package contains linked doc', bytes.toString('latin1'), 'guide.md');
      const indexHtml = readZipEntry(zipPath, 'index.html');
      check.includes('offline package writes dark theme', indexHtml, 'data-theme="dark"');
      check.includes('offline package writes selected palette', indexHtml, 'data-palette="rose"');
      check.includes('offline package embeds marked content', indexHtml, 'Export Doc');
      check.includes('offline package rewrites relative link', indexHtml, 'guide.md.html');
    }

    // F-119: safe mode disables the offline option in the export menu.
    const safeServer = await startServer({ root: join(FIXTURES, 'export/root'), extraArgs: ['--safe'] });
    try {
      const safePage = await browser.openPage();
      await safePage.goto(`${safeServer.url}/doc.md`);
      await safePage.evaluate(`document.getElementById('export-html').click()`);
      check.eq('safe mode offline export option disabled', await safePage.waitFor(`document.getElementById('export-offline')?.disabled === true && (document.getElementById('export-offline')?.textContent || '').includes('当前模式下不可用')`, 2000), true);
      await safePage.close();
    } finally {
      await safeServer.stop();
    }

    const rawRender = await fetchText(`${server.url}/doc.md?__mirador=export`);
    check.eq('export render endpoint status', rawRender.status, 200);
    check.includes('export render contains article', rawRender.text, 'markdown-body');
  } finally {
    await browser.close();
    await server.stop();
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
