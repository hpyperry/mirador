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
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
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
    await page.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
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
        const root = document.querySelector('.loading-overlay[data-dock="bottom"]');
        if (!root) return;
        const bar = root.querySelector('.loading-progress');
        const stage = root.querySelector('.loading-stage');
        const scene = stage?.querySelector('.scene');
        const state = {
          text: root.querySelector('.loading-message')?.textContent || '',
          detail: root.querySelector('.loading-detail')?.textContent || '',
          scene: stage?.dataset.scene || '',
          sceneAnimated: !!scene && Array.from(scene.querySelectorAll('*')).some((el) => getComputedStyle(el).animationName !== 'none'),
          now: bar?.getAttribute('aria-valuenow') ?? null,
          indeterminate: bar?.classList.contains('is-indeterminate') || false,
        };
        const last = window.__progressLog[window.__progressLog.length - 1];
        if (!last || last.text !== state.text || last.detail !== state.detail || last.scene !== state.scene || last.now !== state.now || last.indeterminate !== state.indeterminate) {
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
    const progressDetail = progressLog.map((item) => item.detail).join(' | ');
    check.eq('single html progress reports collection stages', progressDetail.includes('收集链接文档') && progressDetail.includes('内嵌资源'), true);
    check.eq('single html export title uses 正在导出 with the real percentage', progressLog.some((item) => item.text.includes('正在导出') && item.text.includes('%')) && progressLog.every((item) => item.scene === 'export'), true, JSON.stringify(progressLog.slice(0, 4)));
    check.eq('single html export uses the export scene animation', progressLog.some((item) => item.sceneAnimated), true);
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
    check.eq('exported copy button uses copied state and check path', await page.evaluate(`(() => { const b = document.querySelector('.copy-btn'); return b?.dataset.copyState === 'copied' && b.querySelector('svg path')?.getAttribute('d') === 'M20 6 9 17l-5-5' && b.getAttribute('aria-label') === '已复制'; })()`), true);
    check.includes('exported copy button runs pop animation', await page.evaluate(`getComputedStyle(document.querySelector('.copy-btn svg')).animationName`), 'copy-feedback-pop');
    check.eq('exported copy button returns to idle after delay', await page.waitFor(`(() => { const b = document.querySelector('.copy-btn'); return b?.dataset.copyState === 'idle' && b.querySelector('svg rect') !== null && b.querySelector('.copy-label')?.textContent === '复制' && b.getAttribute('aria-label') === '复制代码'; })()`, 4500), true);

    // F-113: raw HTML behavior survives standalone export.
    await page.goto(`${server.url}/raw.md`);
    await page.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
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
    const attemptSingleFrom = async (url, decision, probeCopy = false) => {
      await warnPage.goto(url);
      await warnPage.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
      await warnPage.evaluate(`document.getElementById('mirador-toast')?.remove()`);
      await installCapture(warnPage);
      await warnPage.evaluate(`document.getElementById('export-html').click()`);
      await warnPage.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
      await warnPage.evaluate(`document.getElementById('export-single').click()`);
      const dialogShown = await warnPage.waitFor(`document.querySelector('.export-confirm') !== null`, 10000);
      const message = await warnPage.evaluate(`document.querySelector('.export-confirm-message')?.textContent || ''`);
      const subtitle = await warnPage.evaluate(`document.querySelector('.export-confirm-desc')?.textContent || ''`);
      const title = await warnPage.evaluate(`document.querySelector('.export-confirm-title')?.textContent || ''`);
      const detailsText = await warnPage.evaluate(`document.getElementById('export-confirm-groups')?.textContent || ''`);
      const groupLabels = await warnPage.evaluate(`Array.from(document.querySelectorAll('.export-confirm-group-title')).map((node) => node.textContent || '').join('|')`);
      const pathsCount = await warnPage.evaluate(`document.querySelectorAll('.export-confirm-paths li').length`);
      const info = await warnPage.evaluate(`(async () => {
        const host = document.querySelector('.export-confirm-info');
        if (!host) return null;
        const tip = host.querySelector('.help-tip');
        if (!tip) return null;
        const before = { open: host.classList.contains('is-open'), visible: getComputedStyle(tip).visibility };
        const hostRectBefore = host.getBoundingClientRect();
        host.dispatchEvent(new MouseEvent('mouseenter'));
        await new Promise((resolve) => setTimeout(resolve, 160));
        const panelRect = tip.getBoundingClientRect();
        const midpointX = (panelRect.left + panelRect.right) / 2;
        const topHit = document.elementFromPoint(midpointX, panelRect.top + 2);
        const bottomHit = document.elementFromPoint(midpointX, panelRect.bottom - 2);
        const hovered = {
          open: host.classList.contains('is-open'),
          visible: getComputedStyle(tip).visibility === 'visible',
          text: tip.textContent || '',
          clipped: panelRect.top < 0 || panelRect.bottom > innerHeight || panelRect.left < 0 || panelRect.right > innerWidth,
          unobscured: Boolean(topHit && (topHit === tip || tip.contains(topHit)) && bottomHit && (bottomHit === tip || tip.contains(bottomHit))),
          hostMoved: Math.abs(host.getBoundingClientRect().top - hostRectBefore.top) > 0.5,
        };
        const range = document.createRange();
        range.selectNodeContents(tip);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const selectedText = selection.toString();
        selection.removeAllRanges();
        host.dispatchEvent(new MouseEvent('mouseleave'));
        tip.dispatchEvent(new MouseEvent('mouseenter'));
        await new Promise((resolve) => setTimeout(resolve, 220));
        const staysOpenOnTip = host.classList.contains('is-open');
        tip.dispatchEvent(new MouseEvent('mouseleave'));
        await new Promise((resolve) => setTimeout(resolve, 220));
        const hiddenAfterLeave = !host.classList.contains('is-open');
        host.click();
        const clickOpen = host.classList.contains('is-open');
        host.click();
        const clickClosed = !host.classList.contains('is-open');
        host.click();
        const selectRange = document.createRange();
        selectRange.selectNodeContents(tip);
        selection.removeAllRanges();
        selection.addRange(selectRange);
        document.querySelector('.export-confirm')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const staysOnSelection = host.classList.contains('is-open');
        selection.removeAllRanges();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const escaped = !host.classList.contains('is-open') && document.querySelector('.export-confirm') !== null;
        return { before, hovered, staysOpenOnTip, hiddenAfterLeave, selectedMatches: selectedText === tip.textContent, selectedLength: selectedText.length, hasInfoGlyph: host.querySelector('.icon.material-symbols-rounded')?.getAttribute('data-icon') === 'info', clickOpen, clickClosed, staysOnSelection, escaped };
      })()`);
      let feedback = null;
      let feedbackRestored = null;
      if (probeCopy) {
        feedback = await warnPage.evaluate(`(async () => {
          window.__miradorCopied = '';
          try {
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: { writeText: async (text) => { window.__miradorCopied = text; } },
            });
          } catch { /* use the real clipboard if it cannot be replaced */ }
          document.getElementById('export-confirm-copy')?.click();
          await new Promise((resolve) => setTimeout(resolve, 40));
          const toast = document.getElementById('mirador-toast');
          const button = document.getElementById('export-confirm-copy');
          return {
            copied: window.__miradorCopied || '',
            toast: toast?.textContent || '',
            toastZ: toast ? getComputedStyle(toast).zIndex : '',
            state: button?.dataset.copyState || '',
            icon: button?.querySelector('.icon')?.dataset.icon || '',
            label: button?.querySelector('.copy-label')?.textContent || '',
            aria: button?.getAttribute('aria-label') || '',
          };
        })()`);
        feedbackRestored = await warnPage.waitFor(`(() => { const b = document.getElementById('export-confirm-copy'); return b?.dataset.copyState === 'idle' && b.querySelector('.icon')?.dataset.icon === 'content_copy' && b.querySelector('.copy-label')?.textContent === '复制反馈信息' && b.getAttribute('aria-label') === '复制反馈信息'; })()`, 4500);
      }
      const capturesBefore = await warnPage.evaluate(`window.__captures.length`);
      const progressHidden = await warnPage.evaluate(`document.querySelector('.loading-overlay') === null`);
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
      return { dialogShown, message, subtitle, title, detailsText, groupLabels, pathsCount, info, feedback, feedbackRestored, capturesBefore, progressHidden, focused, dialogClosed, output, capturesAfter, toast };
    };
    const mediaCancel = await attemptSingleFrom(`${server.url}/media.md`, 'cancel');
    check.eq('partial export opens confirmation dialog before download', mediaCancel.dialogShown && mediaCancel.title === '部分内容未内嵌', true);
    check.eq('confirmation dialog appears before any download', mediaCancel.capturesBefore === 0 && mediaCancel.progressHidden, true);
    check.eq('confirmation dialog focuses cancel by default', mediaCancel.focused, 'export-confirm-cancel');
    check.includes('partial export dialog names missing image', mediaCancel.subtitle, '1 张图片');
    check.includes('partial export dialog names media', mediaCancel.subtitle, '1 个音视频');
    check.includes('partial export dialog explains offline missing', mediaCancel.message, '离线打开会缺失');
    check.includes('partial export dialog keeps offline package suggestion', mediaCancel.message, '也可改用导出离线包');
    check.includes('partial export dialog asks to continue', mediaCancel.message, '仍要继续吗');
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
      check.includes('page limit dialog names linked docs', pageLimit.subtitle, '篇链接文档未内嵌');
      check.includes('page limit dialog states limit reason', pageLimit.subtitle, '超过链接文档页数或深度限制');
      check.includes('page limit details name page setting', pageLimit.detailsText, '导出最大页数：当前 1');
      check.includes('page limit details keep group label', pageLimit.detailsText, '超过单文件页数上限');
      check.includes('page limit details show each skipped path', pageLimit.detailsText, '/sub/child.md');
      check.includes('page limit tooltip explains the cap', pageLimit.info?.hovered.text || '', '最多内嵌指定数量的链接文档');
      check.includes('page limit tooltip names the setting', pageLimit.info?.hovered.text || '', '导出最大页数');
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
      check.includes('budget limit dialog names missing items', budgetLimit.subtitle, '未内嵌');
      check.includes('budget limit dialog states size reason', budgetLimit.subtitle, '超出导出大小上限');
      check.includes('budget limit details name byte setting', budgetLimit.detailsText, '导出资源上限：当前 1 B');
      check.eq('budget limit details list skipped paths', budgetLimit.pathsCount > 0, true);
      const imageBudget = await attemptSingleFrom(`${budgetServer.url}/image-only.md`, 'cancel');
      check.includes('image-only budget dialog names byte setting', imageBudget.detailsText, '导出资源上限：当前 1 B');
      check.eq('image-only budget dialog adds a limit group', imageBudget.groupLabels, '部分资源超出导出资源上限');
      check.includes('image-only budget dialog explains missing resources', imageBudget.detailsText, '部分图片、样式表、脚本或音视频资源超出导出资源上限');
    } finally {
      await budgetServer.stop();
    }

    const brokenPage = await attemptSingleFrom(`${server.url}/missing-links.md`, 'cancel', true);
    check.eq('broken link export opens the details dialog', brokenPage.dialogShown, true);
    check.includes('broken link dialog still counts linked docs', brokenPage.subtitle, '2 篇链接文档未内嵌');
    check.includes('broken link details name HTTP status group', brokenPage.detailsText, 'HTTP 404');
    check.includes('broken link details list first path', brokenPage.detailsText, '/missing-a.md');
    check.includes('broken link details list second path', brokenPage.detailsText, '/missing-b.md');
    check.eq('broken link group lists both paths once', brokenPage.pathsCount, 2);
    check.eq('broken link group uses plain-language label', brokenPage.groupLabels, '文档不存在或已移动（2）');
    check.eq('broken link details do not blame export limits', brokenPage.detailsText.includes('导出最大') || brokenPage.detailsText.includes('导出资源上限'), false);
    check.eq('broken link info starts collapsed', brokenPage.info?.before.open === false && brokenPage.info?.before.visible === 'hidden', true);
    check.eq('broken link info opens on hover', brokenPage.info?.hovered.open === true && brokenPage.info?.hovered.visible === true, true);
    check.includes('broken link tooltip explains cause in plain language', brokenPage.info?.hovered.text || '', '服务器上没有找到它');
    check.eq('broken link info trigger uses the homepage info glyph', brokenPage.info?.hasInfoGlyph, true);
    check.includes('broken link tooltip separates cause and advice into lines', brokenPage.info?.hovered.text || '', '\n建议：');
    check.includes('broken link tooltip says settings are unrelated', brokenPage.info?.hovered.text || '', '与导出设置无关');
    check.includes('broken link tooltip suggests next step', brokenPage.info?.hovered.text || '', '请检查文档中的链接是否正确');
    check.includes('broken link tooltip keeps status code as diagnostic', brokenPage.info?.hovered.text || '', '诊断信息：HTTP 404');
    check.eq('broken link tooltip stays inside the viewport', brokenPage.info?.hovered.clipped, false);
    check.eq('broken link tooltip is unobscured at its edges', brokenPage.info?.hovered.unobscured, true);
    check.eq('broken link tooltip does not move the hover trigger', brokenPage.info?.hovered.hostMoved, false);
    check.eq('broken link tooltip stays open when pointer moves into it', brokenPage.info?.staysOpenOnTip, true);
    check.eq('broken link tooltip text is selectable DOM text', brokenPage.info?.selectedMatches, true);
    check.eq('broken link info closes after pointer leaves', brokenPage.info?.hiddenAfterLeave, true);
    check.includes('broken link feedback includes source page', brokenPage.feedback?.copied || '', '来源页面：');
    check.includes('broken link feedback includes missing path', brokenPage.feedback?.copied || '', '/missing-a.md');
    check.includes('broken link feedback states cause and advice', brokenPage.feedback?.copied || '', '原因：导出时需要读取该链接指向的文档');
    check.includes('broken link feedback includes diagnostic code', brokenPage.feedback?.copied || '', '诊断信息：HTTP 404');
    check.eq('broken link copy feedback enters copied state', brokenPage.feedback?.state, 'copied');
    check.eq('broken link copy feedback swaps to check icon', brokenPage.feedback?.icon, 'check');
    check.eq('broken link copy feedback updates label', brokenPage.feedback?.label, '已复制');
    check.eq('broken link copy feedback updates aria label', brokenPage.feedback?.aria, '已复制');
    check.eq('broken link copy feedback shows no success toast', brokenPage.feedback?.toast, '');
    check.eq('broken link copy feedback returns to idle after delay', brokenPage.feedbackRestored, true);
    check.eq('broken link click pins then closes tooltip', brokenPage.info?.clickOpen === true && brokenPage.info?.clickClosed === true, true);
    check.eq('broken link tooltip stays open while its text is selected', brokenPage.info?.staysOnSelection, true);
    check.eq('broken link Escape closes tooltip without closing dialog', brokenPage.info?.escaped, true);

    // Shared modal lifecycle: aria-modal, Tab trap over every focusable child,
    // and focus restoration to the export trigger after closing.
    await warnPage.goto(`${server.url}/media.md`);
    await warnPage.evaluate(`document.getElementById('export-html').click()`);
    await warnPage.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
    await warnPage.evaluate(`document.getElementById('export-single').click()`);
    check.eq('focus trap dialog opens for keyboard test', await warnPage.waitFor(`document.querySelector('.export-confirm') !== null`, 10000), true);
    const trap = await warnPage.evaluate(`(() => {
      const dialog = document.querySelector('.export-confirm');
      if (!dialog) return null;
      const items = Array.from(dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
      const start = document.activeElement;
      const sequence = [];
      for (let i = 0; i < items.length; i += 1) {
        (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        sequence.push(document.activeElement);
      }
      const wrapped = sequence[sequence.length - 1] === start;
      const trapped = sequence.every((el) => Boolean(el && dialog.contains(el)));
      const visited = items.every((el) => sequence.includes(el));
      items[0].focus();
      items[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
      const shiftWrapped = document.activeElement === items[items.length - 1];
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      const forwardWrapped = document.activeElement === items[0];
      return {
        ariaModal: dialog.getAttribute('aria-modal') === 'true',
        startId: start?.id || '',
        itemCount: items.length,
        wrapped,
        trapped,
        visited,
        shiftWrapped,
        forwardWrapped,
      };
    })()`);
    check.eq('export confirm exposes aria-modal', trap?.ariaModal, true);
    check.eq('export confirm starts focus on cancel', trap?.startId, 'export-confirm-cancel');
    check.eq('export confirm Tab trap visits every focusable child', trap?.visited && trap?.itemCount >= 2, true);
    check.eq('export confirm Tab stays inside and loops back to the start', trap?.trapped && trap?.wrapped, true);
    check.eq('export confirm Shift+Tab wraps to the last focusable child', trap?.shiftWrapped, true);
    check.eq('export confirm Tab wraps from the last focusable child to the first', trap?.forwardWrapped, true);
    await warnPage.evaluate(`document.getElementById('export-confirm-cancel')?.click()`);
    check.eq('closing export confirm restores focus to the export trigger', await warnPage.waitFor(`document.querySelector('.export-confirm') === null && document.activeElement?.id === 'export-html'`, 2000), true);

    await warnPage.goto(`${server.url}/doc.md`);
    await warnPage.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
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
      const root = document.querySelector('.loading-overlay[data-dock="bottom"]');
      const bar = root?.querySelector('.loading-progress');
      const title = root?.querySelector('.loading-message')?.textContent || '';
      const detail = root?.querySelector('.loading-detail')?.textContent || '';
      const stage = root?.querySelector('.loading-stage');
      return Boolean(root && bar && bar.classList.contains('is-indeterminate') && title.includes('正在导出') && detail.includes('生成离线包') && stage?.dataset.scene === 'export' && bar.getAttribute('aria-valuenow') === null);
    })()`, 2000), true);
    check.eq('offline indeterminate bar is animated', await warnPage.evaluate(`getComputedStyle(document.querySelector('.loading-progress.is-indeterminate .loading-progress-fill')).animationName`) !== 'none', true);
    await warnPage.evaluate(`window.fetch = window.__realFetch; window.__releaseOffline?.();`);
    check.eq('offline export completes after indeterminate phase', await warnPage.waitFor(`Boolean(window.__offlineHref?.includes('token=')) && document.querySelector('.loading-overlay') === null`, 3000), true);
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
      const offlineDir = join(tempDir, 'offline-package');
      spawnSync('unzip', ['-q', zipPath, '-d', offlineDir]);
      const offlinePage = await browser.openPage();
      try {
        await offlinePage.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await offlinePage.goto(`file://${join(offlineDir, 'index.html')}`);
        await offlinePage.waitFor(`document.querySelector('.copy-btn') !== null`, 5000);
        await offlinePage.evaluate(`document.execCommand = () => true; document.querySelector('.copy-btn').click();`);
        check.eq('offline package copy enters copied state with check icon', await offlinePage.waitFor(`(() => { const b = document.querySelector('.copy-btn'); return b?.dataset.copyState === 'copied' && b.querySelector('svg path')?.getAttribute('d') === 'M20 6 9 17l-5-5' && b.querySelector('.copy-label')?.textContent === '已复制' && b.getAttribute('aria-label') === '已复制'; })()`, 2000), true);
        check.includes('offline package copy runs pop animation', await offlinePage.evaluate(`getComputedStyle(document.querySelector('.copy-btn svg')).animationName`), 'copy-feedback-pop');
        check.eq('offline package copy returns to idle after delay', await offlinePage.waitFor(`(() => { const b = document.querySelector('.copy-btn'); return b?.dataset.copyState === 'idle' && b.querySelector('svg rect') !== null && b.querySelector('.copy-label')?.textContent === '复制' && b.getAttribute('aria-label') === '复制代码'; })()`, 4500), true);
      } finally {
        await offlinePage.close();
      }
    }

    // #204A: the standalone HTML export skips every app.css @media print rule
    // (collectExportCss), so its own extra @media print must carry the table
    // fixed-layout + anywhere fallback. The offline package embeds app.css and
    // must keep the same fallback. Verify both at file:// print media.
    const tableMetrics = (target) => target.evaluate(`(() => {
      const table = document.querySelector('.markdown-body table');
      const scroll = table?.closest('.table-scroll');
      const wrap = table?.closest('.markdown-body');
      if (!table || !scroll || !wrap) return null;
      const wr = wrap.getBoundingClientRect();
      const tr = table.getBoundingClientRect();
      const cells = Array.from(table.querySelectorAll('th, td'));
      const ths = Array.from(table.querySelectorAll('thead th'));
      const firstRow = Array.from(table.querySelectorAll('tbody tr:first-child td'));
      return {
        tableLayout: getComputedStyle(table).tableLayout,
        overflowX: getComputedStyle(scroll).overflowX,
        docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        contentLeft: Math.round(wr.left),
        contentWidth: Math.round(wr.width),
        tableFits: tr.left >= wr.left - 1 && tr.right <= wr.right + 1,
        cellsFit: cells.every((cell) => cell.scrollWidth <= cell.clientWidth + 1 && cell.getBoundingClientRect().right <= wr.right + 1),
        thNormalWrap: ths.every((th) => getComputedStyle(th).whiteSpace === 'normal' && getComputedStyle(th).overflowWrap === 'anywhere'),
        cellsAnywhere: cells.every((cell) => getComputedStyle(cell).overflowWrap === 'anywhere' && getComputedStyle(cell).wordBreak === 'break-word' && getComputedStyle(cell).minWidth === '0px'),
        urlWrapped: firstRow[4].getBoundingClientRect().height > 60,
      };
    })()`);
    const tablePage = await browser.openPage();
    try {
      await tablePage.setViewport(1440, 900);
      await tablePage.goto(`${server.url}/jdbc-table.md`);
      await tablePage.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
      await installCapture(tablePage);
      await tablePage.evaluate(`document.getElementById('export-html').click()`);
      await tablePage.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1000);
      await tablePage.evaluate(`document.getElementById('export-single').click()`);
      const tableStandalone = await waitCapture(tablePage, 10000);
      const tableHtml = tableStandalone?.text || '';
      check.eq('wide table single html export completes', Boolean(tableStandalone && tableStandalone.name.endsWith('.html') && tableStandalone.type.includes('text/html')), true);
      check.includes('single html extra print carries table fixed layout', tableHtml, 'table-layout: fixed !important');
      check.includes('single html extra print carries table anywhere wrapping', tableHtml, 'overflow-wrap: anywhere !important');
      check.includes('single html extra print keeps table cells able to shrink', tableHtml, 'min-width: 0 !important');
      const tableExportPath = join(tempDir, 'jdbc-table-export.html');
      await writeFile(tableExportPath, tableHtml);
      await tablePage.goto(`file://${tableExportPath}`);
      const exportScreen = await tablePage.evaluate(`(() => {
        const scroll = document.querySelector('.table-scroll');
        const table = scroll?.querySelector('table');
        const singleLine = (el) => { const range = document.createRange(); range.selectNodeContents(el); return new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0.5).map((r) => Math.round(r.top))).size === 1; };
        const ths = Array.from(table?.querySelectorAll('thead th') || []);
        return {
          scrollable: Boolean(scroll && scroll.scrollWidth > scroll.clientWidth + 1),
          overflowX: scroll ? getComputedStyle(scroll).overflowX : '',
          shortHeadersSingle: ths.slice(0, 4).every((th) => singleLine(th) && getComputedStyle(th).whiteSpace === 'nowrap'),
          docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        };
      })()`);
      check.eq('exported html screen keeps the wide table inside table-scroll', exportScreen.scrollable && exportScreen.overflowX === 'auto' && exportScreen.shortHeadersSingle && exportScreen.docOverflow, true);
      await tablePage.setViewport(688, 1000);
      await tablePage.send('Emulation.setEmulatedMedia', { media: 'print' });
      await tablePage.goto(`file://${tableExportPath}`);
      const exportPrint = await tableMetrics(tablePage);
      check.eq('exported html print: JDBC table uses fixed layout', exportPrint?.tableLayout, 'fixed');
      check.eq('exported html print: table fills the printable content box without clipping cells', exportPrint.tableFits && exportPrint.cellsFit && exportPrint.docOverflow && exportPrint.contentWidth >= 680, true);
      check.eq('exported html print: fixed table relaxes wrapping to anywhere', exportPrint.thNormalWrap && exportPrint.cellsAnywhere, true);
      check.eq('exported html print: long JDBC URL wraps inside its column instead of clipping', exportPrint.urlWrapped, true);
      check.eq('exported html print: table-scroll overflow becomes visible', exportPrint.overflowX, 'visible');
      const exportPdf = await tablePage.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
      const exportPdfBytes = Buffer.from(exportPdf.data, 'base64');
      check.eq('exported html print produces a PDF', exportPdfBytes.subarray(0, 5).toString() === '%PDF-' && exportPdfBytes.length > 5000, true);
      await tablePage.send('Emulation.setEmulatedMedia', { media: 'screen' });
    } finally {
      await tablePage.close();
    }

    const tableOfflinePrepare = await fetchText(`${server.url}/jdbc-table.md?__mirador=offline&prepare=1`, { headers: { Accept: 'application/json' } });
    let tableOfflineData = null;
    try { tableOfflineData = JSON.parse(tableOfflinePrepare.text); } catch { /* not json */ }
    check.eq('offline package prepare for wide table returns token', Boolean(tableOfflineData?.token), true);
    if (tableOfflineData?.token) {
      const tableZipResponse = await fetch(`${server.url}/jdbc-table.md?__mirador=offline&token=${encodeURIComponent(tableOfflineData.token)}`);
      const tableZipPath = join(tempDir, 'jdbc-table-offline.zip');
      await writeFile(tableZipPath, Buffer.from(await tableZipResponse.arrayBuffer()));
      const offlineCss = readZipEntry(tableZipPath, '_mirador/offline.css').replace(/\s+/g, '');
      check.includes('offline package print css keeps table fixed layout', offlineCss, 'table-layout:fixed!important');
      check.includes('offline package print css keeps anywhere wrapping', offlineCss, 'overflow-wrap:anywhere!important');
      const tableOfflineDir = join(tempDir, 'jdbc-table-offline');
      spawnSync('unzip', ['-q', tableZipPath, '-d', tableOfflineDir]);
      const offlineTablePage = await browser.openPage();
      try {
        await offlineTablePage.setViewport(688, 1000);
        await offlineTablePage.send('Emulation.setEmulatedMedia', { media: 'print' });
        await offlineTablePage.goto(`file://${join(tableOfflineDir, 'index.html')}`);
        const offlinePrint = await tableMetrics(offlineTablePage);
        check.eq('offline package print: JDBC table uses fixed layout', offlinePrint?.tableLayout, 'fixed');
        check.eq('offline package print: table fills the printable content box without clipping cells', offlinePrint.tableFits && offlinePrint.cellsFit && offlinePrint.docOverflow && offlinePrint.contentWidth >= 680, true);
        check.eq('offline package print: fixed table relaxes wrapping to anywhere', offlinePrint.thNormalWrap && offlinePrint.cellsAnywhere, true);
        check.eq('offline package print: long JDBC URL wraps inside its column instead of clipping', offlinePrint.urlWrapped, true);
        check.eq('offline package print: table-scroll overflow becomes visible', offlinePrint.overflowX, 'visible');
        const offlinePdf = await offlineTablePage.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
        const offlinePdfBytes = Buffer.from(offlinePdf.data, 'base64');
        check.eq('offline package print produces a PDF', offlinePdfBytes.subarray(0, 5).toString() === '%PDF-' && offlinePdfBytes.length > 5000, true);
      } finally {
        await offlineTablePage.close();
      }
    }

    // F-119: safe mode disables the offline option in the export menu.
    const safeServer = await startServer({ root: join(FIXTURES, 'export/root'), extraArgs: ['--safe'] });
    try {
      const safePage = await browser.openPage();
      await safePage.goto(`${safeServer.url}/doc.md`);
      await safePage.waitFor(`window.__miradorIslands?.mounted.includes('export')`, 4000);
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
