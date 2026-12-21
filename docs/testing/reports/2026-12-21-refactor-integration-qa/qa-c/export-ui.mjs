// QA-C export menu / single-file HTML / offline package / partial-export dialog / nav & shell.
import { FIXTURES, startServer, launchBrowser, sleep } from '../tests/features/harness.mjs';
import { cp, mkdtemp, rm, readdir, readFile, stat, copyFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createQa, withUi, summarize, logLine, EVIDENCE_DIR } from './lib.mjs';

const qa = createQa('export-ui');
const dir = await mkdtemp(join(tmpdir(), 'mirador-qa-c-export-'));
const root = join(dir, 'root');
await cp(join(FIXTURES, 'export/root'), root, { recursive: true });
const dlDir = await mkdtemp(join(tmpdir(), 'mirador-qa-c-dl-'));
const extractDir = join(dir, 'offline-extract');

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

let server;
let browser;
let page;
let ui;
let docHtmlPath = '';
let offlineZipPath = '';

const listDownloads = async () => (await readdir(dlDir).catch(() => [])).filter((name) => !name.endsWith('.crdownload')).sort();
const waitNewDownload = async (before, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const all = await readdir(dlDir).catch(() => []);
    const done = all.filter((name) => !name.endsWith('.crdownload')).sort();
    const fresh = done.filter((name) => !before.has(name));
    if (fresh.length) {
      // Let Chrome finish flushing the file.
      let lastSize = -1;
      for (let i = 0; i < 20; i += 1) {
        const full = join(dlDir, fresh[0]);
        const s = await stat(full).catch(() => null);
        if (s && s.size === lastSize && s.size > 0) return full;
        lastSize = s?.size ?? -1;
        await sleep(150);
      }
      return join(dlDir, fresh[0]);
    }
    await sleep(150);
  }
  return null;
};

try {
  server = await startServer({ root, mode: 'trusted' });
  browser = await launchBrowser();
  page = await browser.openPage();
  ui = withUi(page);
  await ui.viewport(1440, 1000);
  await ui.grantClipboard(server.url);
  await page.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir, eventsEnabled: true });
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.goto(`${server.url}/doc.md`);
  await page.waitFor(`document.getElementById('export-html') !== null`, 4000);
  await sleep(300);

  /* ============================================================ */
  /* EXP-01: export menu with real click / keyboard / outside      */
  /* ============================================================ */
  await qa.step('EXP-01', '导出菜单', '在 /doc.md 真实点击导出 HTML 按钮，键盘 ArrowDown、Esc，再点外部关闭', '菜单显示单文件 HTML 与离线包（含说明）；打开后焦点在首项，ArrowDown 到离线包，Esc 关闭并还焦点，外部点击关闭；页面外壳/导出操作正常', async () => {
    const shell = await ui.js(`({
      title: document.title,
      topbarTitle: document.querySelector('.topbar-title')?.textContent?.trim() || '',
      gapCrumb: Boolean(document.querySelector('.gap-crumb')),
      islandHead: Boolean(document.querySelector('.island-head')),
      instanceBtn: Boolean(document.getElementById('instance-toggle')),
      buttons: ['export-png', 'export-pdf', 'export-html'].map((id) => Boolean(document.getElementById(id))),
      h1: document.querySelector('.markdown-body h1')?.textContent?.trim() || '',
    })`);
    await ui.click('#export-html');
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
    const open = await ui.js(`(() => {
      const menu = document.getElementById('export-menu');
      return {
        hidden: menu.hidden,
        expanded: document.getElementById('export-html').getAttribute('aria-expanded'),
        items: Array.from(menu.querySelectorAll('.export-choice')).map((b) => ({ id: b.id, title: b.querySelector('.export-choice-title')?.textContent, desc: b.querySelector('.export-choice-desc')?.textContent, disabled: b.disabled })),
        focused: document.activeElement?.id,
        role: menu.getAttribute('role'),
      };
    })()`);
    const shot = await ui.screenshot('50-export-menu.png');
    await ui.key('ArrowDown', { code: 'ArrowDown', vk: 40 });
    const downFocus = await ui.js(`document.activeElement?.id`);
    await ui.pressKey('Escape');
    await sleep(250);
    const afterEsc = await ui.js(`({ hidden: document.getElementById('export-menu').hidden, expanded: document.getElementById('export-html').getAttribute('aria-expanded'), focused: document.activeElement?.id })`);
    await ui.click('#export-html');
    await sleep(250);
    await ui.clickAt(720, 560);
    await sleep(250);
    const afterOutside = await ui.js(`({ hidden: document.getElementById('export-menu').hidden, expanded: document.getElementById('export-html').getAttribute('aria-expanded') })`);
    const ok = shell.buttons.every(Boolean) && shell.topbarTitle.includes('doc.md') && shell.gapCrumb && shell.islandHead && shell.instanceBtn
      && shell.h1 === 'Export Doc'
      && open.expanded === 'true' && open.role === 'menu' && open.focused === 'export-single'
      && open.items.length === 2 && open.items[0].id === 'export-single' && open.items[0].title === '单文件 HTML' && open.items[0].desc.includes('单个 HTML')
      && open.items[1].id === 'export-offline' && open.items[1].title === '离线包' && open.items[1].desc.includes('ZIP') && !open.items[1].disabled
      && downFocus === 'export-offline' && afterEsc.hidden && afterEsc.expanded === 'false' && afterEsc.focused === 'export-html'
      && afterOutside.hidden && afterOutside.expanded === 'false';
    return { ok, actual: `shell: title=「${shell.title}」 topbar=「${shell.topbarTitle}」 crumb=${shell.gapCrumb} islandHead=${shell.islandHead} h1=「${shell.h1}」 buttons=${shell.buttons.join(',')}；menu items=${open.items.map((i) => i.id + ':' + i.title + ':' + i.desc).join(' | ')}；openFocus=${open.focused}；ArrowDown→${downFocus}；Esc后 hidden=${afterEsc.hidden} focus=${afterEsc.focused}；外部点击 hidden=${afterOutside.hidden}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* EXP-02: single-file HTML real download                        */
  /* ============================================================ */
  await qa.step('EXP-02', '单文件 HTML', '真实点击导出菜单 → 单文件 HTML，等待浏览器下载完成并检查文件', '下载得到 doc.html；自包含：doctype、图片/font data URI、链接文档内嵌、运行时脚本；无 /_assets 外链与导出失败 toast', async () => {
    const before = new Set(await listDownloads());
    await ui.click('#export-html');
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
    await ui.click('#export-single');
    docHtmlPath = await waitNewDownload(before, 25000);
    if (!docHtmlPath) throw new Error('单文件 HTML 下载超时');
    const html = await readFile(docHtmlPath, 'utf8');
    await sleep(300);
    const state = await ui.js(`({ toast: document.getElementById('mirador-toast')?.textContent || '', htmlDisabled: document.getElementById('export-html')?.disabled === true, menuHidden: document.getElementById('export-menu')?.hidden })`);
    const shot = await ui.screenshot('51-single-export-done.png');
    await copyFile(docHtmlPath, join(EVIDENCE_DIR, 'export-doc.html'));
    const checks = {
      name: docHtmlPath.endsWith('/doc.html'),
      size: html.length > 50000,
      doctype: html.trimStart().toLowerCase().startsWith('<!doctype html>'),
      title: html.includes('Export Doc'),
      png: html.includes('data:image/png;base64,'),
      svg: html.includes('data:image/svg+xml'),
      fonts: html.includes('data:font/woff2;base64,'),
      guide: html.includes('Guide'),
      runtime: html.includes('var __MIRADOR_PAGES_LIST'),
      noAssets: !html.includes('src="/_assets') && !html.includes('href="/_assets'),
      noJsCopy: html.includes('html.no-export-js .copy-btn'),
    };
    const ok = Object.values(checks).every(Boolean) && state.menuHidden === true && state.toast === '';
    return { ok, actual: `文件=${docHtmlPath.split('/').pop()} (${html.length} bytes) 自包含检查=${JSON.stringify(checks)}；toast=「${state.toast}」 menuHidden=${state.menuHidden}`, evidence: [shot, 'qa-c/evidence/export-doc.html'] };
  });

  /* ============================================================ */
  /* EXP-03: exported HTML offline, in-file navigation, copy label */
  /* ============================================================ */
  await qa.step('EXP-03', '单文件 HTML', '用浏览器 file:// 打开导出的 doc.html；真实点击 Guide 内嵌链接；真实点击代码块复制按钮', '离线可读 Export Doc；点击 Guide 切到 Guide 页；代码复制按钮文字变「已复制」并恢复（当前 copy 反馈）', async () => {
    const fileUrl = pathToFileURL(docHtmlPath).href;
    const fp = await browser.openPage();
    try {
      const fui = withUi(fp);
      await fui.viewport(1440, 1000);
      await fp.goto(fileUrl);
      await fdWaitText(fp, 'Export Doc', 4000);
      await sleep(400);
      const before = await fui.js(`({
        origin: location.origin,
        h1: document.querySelector('h1')?.textContent?.trim() || '',
        hasProse: Boolean(document.querySelector('.doc-prose')),
        guideHref: Array.from(document.querySelectorAll('a')).find((a) => a.textContent.trim() === 'Guide')?.getAttribute('href') || '',
      })`);
      const shotBefore = await fui.screenshot('52-exported-html-offline.png');
      // Copy-button feedback in the offline single-file runtime (on Export Doc, which has a code block).
      const copyBtn = await fui.js(`(() => { const b = document.querySelector('.copy-btn'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: b.querySelector('.copy-label')?.textContent || '' }; })()`);
      let labelAfter = '';
      let labelRecovered = '';
      if (copyBtn) {
        await sleep(250);
        await fui.clickAt(copyBtn.x, copyBtn.y);
        await fdWaitLabel(fp, '已复制', 1500);
        labelAfter = await fui.js(`document.querySelector('.copy-label')?.textContent || ''`);
        await fui.screenshot('54-exported-code-copy.png');
        await sleep(1400);
        labelRecovered = await fui.js(`document.querySelector('.copy-label')?.textContent || ''`);
      }
      // real click on the embedded Guide link
      const linkPoint = await fui.js(`(() => { const a = Array.from(document.querySelectorAll('a')).find((x) => x.textContent.trim() === 'Guide'); if (!a) return null; a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await sleep(250);
      await fui.clickAt(linkPoint.x, linkPoint.y);
      await sleep(600);
      await fdWaitText(fp, 'Guide', 2500);
      const after = await fui.js(`({ hash: location.hash, h1: document.querySelector('h1')?.textContent?.trim() || '', bodyText: document.body.innerText.slice(0, 120) })`);
      const shotGuide = await fui.screenshot('53-exported-guide.png');
      const ok = before.hasProse && before.h1 === 'Export Doc' && /^#p\d+/.test(before.guideHref)
        && /^#p\d+/.test(after.hash) && after.h1 === 'Guide'
        && copyBtn && labelAfter === '已复制' && labelRecovered === '复制';
      return { ok, actual: `离线打开 origin=${before.origin} h1=「${before.h1}」 Guide href=「${before.guideHref}」；复制按钮初始=「${copyBtn?.label}」 点击后=「${labelAfter}」 1.4s 后=「${labelRecovered}」；点击 Guide 后 hash=${after.hash} h1=「${after.h1}」`, evidence: [shotBefore, shotGuide, 'qa-c/shots/54-exported-code-copy.png'] };
    } finally {
      await fp.close();
    }
  });

  /* ============================================================ */
  /* EXP-04: offline package real download                         */
  /* ============================================================ */
  await qa.step('EXP-04', '离线包', '回到 /doc.md，真实点击导出菜单 → 离线包，等待 ZIP 下载并检查包内容', '下载得到 ZIP；包含 index.html、guide.md.html、_mirador 离线资产、图片；index.html 含当前主题、导出正文与改写后的链接', async () => {
    await page.goto(`${server.url}/doc.md`);
    await page.waitFor(`document.getElementById('export-html') !== null`, 4000);
    await sleep(250);
    const before = new Set(await listDownloads());
    await ui.click('#export-html');
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
    await ui.click('#export-offline');
    offlineZipPath = await waitNewDownload(before, 25000);
    if (!offlineZipPath) throw new Error('离线包下载超时');
    const bytes = await readFile(offlineZipPath);
    const listing = spawnSync('unzip', ['-l', offlineZipPath], { encoding: 'utf8' });
    const index = spawnSync('unzip', ['-p', offlineZipPath, 'index.html'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const guide = spawnSync('unzip', ['-p', offlineZipPath, 'guide.md.html'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const indexText = index.stdout || '';
    const names = listing.stdout || '';
    await copyFile(offlineZipPath, join(EVIDENCE_DIR, 'export-offline.zip'));
    await logLine('export-ui-notes.txt', `EXP-04 zip=${offlineZipPath} bytes=${bytes.length}\n${names}`);
    await sleep(300);
    const state = await ui.js(`({ toast: document.getElementById('mirador-toast')?.textContent || '', menuHidden: document.getElementById('export-menu')?.hidden === true })`);
    const shot = await ui.screenshot('55-offline-export-done.png');
    const ok = bytes.subarray(0, 2).toString() === 'PK' && bytes.length > 10000
      && names.includes('index.html') && names.includes('guide.md.html') && names.includes('_mirador/')
      && index.status === 0 && indexText.includes('Export Doc') && indexText.includes('guide.md.html') && indexText.includes('_mirador/offline.css')
      && indexText.includes('data-palette=') && indexText.includes('data-theme=')
      && guide.status === 0 && guide.stdout.includes('Guide')
      && state.toast === '' && state.menuHidden;
    return { ok, actual: `zip=${offlineZipPath.split('/').pop()} ${bytes.length} bytes magic=${bytes.subarray(0, 2).toString()}；条目含 index.html=${names.includes('index.html')} guide.md.html=${names.includes('guide.md.html')} _mirador/=${names.includes('_mirador/')}；index 含 Export Doc=${indexText.includes('Export Doc')} 改写链接=${indexText.includes('guide.md.html')} 主题色板=${indexText.includes('data-palette=') && indexText.includes('data-theme=')}；toast=「${state.toast}」`, evidence: [shot, 'qa-c/evidence/export-offline.zip'] };
  });

  /* ============================================================ */
  /* EXP-05: extracted offline package works with file://          */
  /* ============================================================ */
  await qa.step('EXP-05', '离线包', '解压离线包后用 file:// 打开 index.html，真实点击 Guide 链接', '离线包在无服务器环境下显示 Export Doc；点击链接进入 Guide 页', async () => {
    await mkdir(extractDir, { recursive: true });
    const un = spawnSync('unzip', ['-q', offlineZipPath, '-d', extractDir], { encoding: 'utf8' });
    const indexPath = join(extractDir, 'index.html');
    const op = await browser.openPage();
    try {
      const oui = withUi(op);
      await oui.viewport(1440, 1000);
      await op.goto(pathToFileURL(indexPath).href);
      await fdWaitText(op, 'Export Doc', 4000);
      await sleep(350);
      const before = await oui.js(`({ origin: location.origin, h1: document.querySelector('h1')?.textContent?.trim() || '', hasArticle: Boolean(document.querySelector('.markdown-body')) })`);
      const shotIndex = await oui.screenshot('56-offline-package-index.png');
      const point = await oui.js(`(() => { const a = Array.from(document.querySelectorAll('a')).find((x) => x.textContent.trim() === 'Guide'); if (!a) return null; a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await sleep(250);
      await oui.clickAt(point.x, point.y);
      await sleep(700);
      const after = await oui.js(`({ href: location.href.split('/').pop(), h1: document.querySelector('h1')?.textContent?.trim() || '', text: document.body.innerText.slice(0, 100) })`);
      const shotGuide = await oui.screenshot('57-offline-package-guide.png');
      const ok = un.status === 0 && before.origin === 'file://' && before.hasArticle && before.h1 === 'Export Doc'
        && after.href === 'guide.md.html' && after.h1 === 'Guide';
      return { ok, actual: `unzip=${un.status}；离线打开 origin=${before.origin} h1=「${before.h1}」 article=${before.hasArticle}；点击 Guide 后 url=${after.href} h1=「${after.h1}」`, evidence: [shotIndex, shotGuide] };
    } finally {
      await op.close();
    }
  });

  /* ============================================================ */
  /* EXP-06: partial export confirmation dialog (missing links)    */
  /* ============================================================ */
  await qa.step('EXP-06', '导出确认弹窗', '打开 /missing-links.md，真实点击导出菜单 → 单文件 HTML，等待「部分内容未内嵌」弹窗', '先弹窗后下载；标题/说明/未内嵌清单完整（2 篇链接文档、缺失路径、HTTP 404）；焦点默认在取消；弹窗无障碍属性正确', async () => {
    await page.goto(`${server.url}/missing-links.md`);
    await page.waitFor(`document.getElementById('export-html') !== null`, 4000);
    await sleep(250);
    const downloadsBefore = await listDownloads();
    await ui.click('#export-html');
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
    await ui.click('#export-single');
    const shown = await page.waitFor(`document.querySelector('.export-confirm') !== null`, 15000);
    if (!shown) throw new Error('未出现导出确认弹窗');
    await sleep(250);
    const info = await ui.js(`(() => {
      const d = document.querySelector('.export-confirm');
      const r = d.getBoundingClientRect();
      return {
        title: d.querySelector('.export-confirm-title')?.textContent?.trim(),
        message: d.querySelector('.export-confirm-message')?.textContent?.trim(),
        groups: Array.from(d.querySelectorAll('.export-confirm-group')).map((g) => ({
          title: g.querySelector('.export-confirm-group-title')?.textContent?.trim(),
          hasInfo: Boolean(g.querySelector('.export-confirm-info')),
          hint: g.querySelector('.export-confirm-hint')?.textContent?.trim() || '',
        })),
        paths: Array.from(d.querySelectorAll('.export-confirm-paths li')).map((n) => n.textContent.trim()),
        detailsText: d.querySelector('.export-confirm-groups')?.innerText || '',
        detailsTextContent: d.querySelector('.export-confirm-groups')?.textContent || '',
        focused: document.activeElement?.id,
        role: d.getAttribute('role'),
        ariaModal: d.getAttribute('aria-modal'),
        labelledby: d.getAttribute('aria-labelledby'),
        describedby: d.getAttribute('aria-describedby'),
        inViewport: r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1,
        overlay: Boolean(document.querySelector('.export-confirm-overlay')),
      };
    })()`);
    const downloadsAfter = await listDownloads();
    const shot = await ui.screenshot('58-export-confirm-dialog.png');
    const ok = info.title === '部分内容未内嵌'
      && info.message.includes('2 篇链接文档未内嵌') && info.message.includes('离线打开会缺失') && info.message.includes('建议改用导出离线包') && info.message.includes('仍要继续导出单文件 HTML 吗')
      && info.groups.length === 1 && info.groups[0].title === '文档不存在或已移动（2）' && info.groups[0].hasInfo
      && info.paths.length === 2 && info.paths.includes('/missing-a.md') && info.paths.includes('/missing-b.md')
      && info.detailsTextContent.includes('HTTP 404') && !info.detailsText.includes('导出最大页数') && !info.detailsTextContent.includes('导出最大页数')
      && info.focused === 'export-confirm-cancel' && info.role === 'dialog' && info.ariaModal === 'true'
      && info.labelledby === 'export-confirm-title' && info.describedby === 'export-confirm-message'
      && info.inViewport && info.overlay && downloadsAfter.length === downloadsBefore.length;
    return { ok, actual: `title=「${info.title}」 message=「${norm(info.message)}」 groups=${JSON.stringify(info.groups)} paths=${JSON.stringify(info.paths)} 含HTTP404(textContent)=${info.detailsTextContent.includes('HTTP 404')} innerText含HTTP404=${info.detailsText.includes('HTTP 404')}；focus=${info.focused} role=${info.role} modal=${info.ariaModal} inViewport=${info.inViewport}；弹窗前下载数=${downloadsBefore.length} 弹窗后=${downloadsAfter.length}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* EXP-07: confirm dialog info tooltip real hover/select/copy     */
  /* ============================================================ */
  await qa.step('EXP-07', '导出确认弹窗', '在确认弹窗真实 hover 未内嵌清单 info → 指针移入气泡 → 拖选 → Cmd+C → Esc', '气泡显示原因/建议/诊断信息；可拖选复制；Esc 只关气泡，弹窗保持打开', async () => {
    await ui.js(`document.querySelector('.export-confirm-info').setAttribute('data-qa', 'export-info')`);
    const r = await ui.rectOf('[data-qa="export-info"]', { scroll: false });
    await ui.mouseMoved(r.x - 8, r.y - 4);
    await ui.mouseMoved(r.x, r.y);
    await sleep(300);
    const opened = await ui.js(`(() => {
      const h = document.querySelector('[data-qa="export-info"]');
      const t = h.querySelector('.help-tip');
      const s = getComputedStyle(t);
      return { open: h.classList.contains('is-open'), vis: s.visibility, opacity: s.opacity, role: t.getAttribute('role'), text: t.textContent, aria: h.getAttribute('aria-describedby') === t.id };
    })()`);
    const shot = await ui.screenshot('59-export-confirm-tooltip.png');
    const tr = await ui.rectOf('[data-qa="export-info"] .help-tip', { scroll: false });
    await ui.mouseMoved(tr.x - 10, tr.y - 4);
    await ui.mouseMoved(tr.x, tr.y);
    await sleep(320);
    const afterEnter = await ui.js(`document.querySelector('[data-qa="export-info"]').classList.contains('is-open')`);
    const selected = await ui.dragSelect('[data-qa="export-info"] .help-tip', { start: [0.025, 0.16], end: [0.97, 0.86] });
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 4, commands: ['copy'] });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 4 });
    await sleep(250);
    const clip = await ui.readClipboard();
    await ui.pressKey('Escape');
    await sleep(250);
    const afterEsc = await ui.js(`({ tipOpen: document.querySelector('[data-qa="export-info"]').classList.contains('is-open'), dialog: Boolean(document.querySelector('.export-confirm')), focused: document.activeElement?.id || document.activeElement?.className || '' })`);
    const sameSelection = norm(selected) === norm(opened.text) && norm(selected).length > 20;
    const sameClip = norm(clip) === norm(selected);
    const ok = opened.open && opened.vis === 'visible' && opened.role === 'tooltip' && opened.aria
      && opened.text.includes('服务器上没有找到它') && opened.text.includes('与导出设置无关') && opened.text.includes('诊断信息：HTTP 404')
      && afterEnter && sameSelection && sameClip && !afterEsc.tipOpen && afterEsc.dialog;
    return { ok, actual: `hover open=${opened.open} vis=${opened.vis} role=${opened.role}；text=「${norm(opened.text).slice(0, 130)}…」；移入仍开=${afterEnter}；拖选 len=${selected.length} 与气泡一致=${sameSelection}；Cmd+C 剪贴板一致=${sameClip}；Esc后 tipOpen=${afterEsc.tipOpen} 弹窗仍在=${afterEsc.dialog}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* EXP-08: copy feedback inside confirm dialog                   */
  /* ============================================================ */
  await qa.step('EXP-08', '导出确认弹窗', '真实点击「复制反馈信息」按钮', '剪贴板得到完整反馈文本；出现「已复制反馈信息」toast 且层级高于弹窗遮罩', async () => {
    await ui.click('#export-confirm-copy');
    await sleep(350);
    const info = await ui.js(`(() => {
      const toast = document.getElementById('mirador-toast');
      return { toast: toast?.textContent || '', z: toast ? getComputedStyle(toast).zIndex : '', overlayZ: getComputedStyle(document.querySelector('.export-confirm-overlay')).zIndex, role: toast?.getAttribute('role') || '' };
    })()`);
    const clip = await ui.readClipboard();
    const shot = await ui.screenshot('60-export-confirm-copy-toast.png');
    const checks = {
      header: clip.includes('单文件 HTML 导出未内嵌内容反馈'),
      source: clip.includes('来源页面：'),
      cause: clip.includes('原因：导出时需要读取该链接指向的文档'),
      advice: clip.includes('建议：'),
      diag: clip.includes('诊断信息：HTTP 404'),
      path: clip.includes('/missing-a.md') && clip.includes('/missing-b.md'),
      summary: clip.includes('未内嵌汇总：2 篇链接文档'),
      settings: clip.includes('导出设置：'),
    };
    const ok = Object.values(checks).every(Boolean) && info.toast === '已复制反馈信息' && Number(info.z) > Number(info.overlayZ) && info.role === 'status';
    return { ok, actual: `toast=「${info.toast}」 role=${info.role} z=${info.z} overlayZ=${info.overlayZ}；剪贴板文本 ${clip.length} chars 检查=${JSON.stringify(checks)}；片段=「${norm(clip).slice(0, 120)}…」`, evidence: [shot, 'qa-c/evidence/export-feedback.txt'], note: (await (async () => { await logLine('export-feedback.txt', clip); return '完整反馈文本见 qa-c/evidence/export-feedback.txt'; })()) };
  });

  /* ============================================================ */
  /* EXP-09: Escape cancels confirm dialog, no download            */
  /* ============================================================ */
  await qa.step('EXP-09', '导出确认弹窗', '在确认弹窗按 Esc', '弹窗关闭且不产生下载；导出按钮恢复可用（取消不发导出请求）', async () => {
    const before = await listDownloads();
    await ui.pressKey('Escape');
    let closed = false;
    try { closed = await page.waitFor(`document.querySelector('.export-confirm') === null`, 2500); } catch { closed = false; }
    await sleep(500);
    const after = await listDownloads();
    const state = await ui.js(`({ dialog: Boolean(document.querySelector('.export-confirm')), overlay: Boolean(document.querySelector('.export-confirm-overlay')), htmlDisabled: document.getElementById('export-html')?.disabled === true, focus: document.activeElement?.id || '' })`);
    const shot = await ui.screenshot('61-export-confirm-cancelled.png');
    const ok = closed && !state.dialog && !state.overlay && after.length === before.length && state.htmlDisabled === false;
    return { ok, actual: `Esc 后弹窗关闭=${closed} dialog=${state.dialog} overlay=${state.overlay}；下载文件数 ${before.length}→${after.length}；export-html disabled=${state.htmlDisabled}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* EXP-10: reopen -> continue export; broken links kept          */
  /* ============================================================ */
  await qa.step('EXP-10', '导出确认弹窗', '重新打开确认弹窗并真实点击「继续导出」，等待下载', '弹窗关闭并下载 missing-links.html；导出 HTML 保留原链接地址（未内嵌），无失败 toast', async () => {
    const before = new Set(await listDownloads());
    await ui.click('#export-html');
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
    await ui.click('#export-single');
    const shown = await page.waitFor(`document.querySelector('.export-confirm') !== null`, 15000);
    if (!shown) throw new Error('第二次确认弹窗未出现');
    await sleep(200);
    const focus = await ui.js(`document.activeElement?.id`);
    await ui.click('#export-confirm-continue');
    const newFile = await waitNewDownload(before, 25000);
    if (!newFile) throw new Error('确认继续后未下载到单文件 HTML');
    const html = await readFile(newFile, 'utf8');
    await sleep(800);
    const state = await ui.js(`({ dialog: Boolean(document.querySelector('.export-confirm')), toast: document.getElementById('mirador-toast')?.textContent || '', htmlDisabled: document.getElementById('export-html')?.disabled === true })`);
    const shot = await ui.screenshot('62-export-confirm-continued.png');
    const checks = {
      focus: focus === 'export-confirm-cancel',
      dialogClosed: !state.dialog,
      noToast: state.toast === '',
      buttonEnabled: !state.htmlDisabled,
      fileName: newFile.endsWith('missing-links.html'),
      doctype: html.includes('<!doctype html>'),
      missingA: html.includes('missing-a.md'),
      missingB: html.includes('missing-b.md'),
      labelA: html.includes('Missing A'),
    };
    const ok = Object.values(checks).every(Boolean);
    return { ok, actual: `弹窗焦点=${focus}；下载=${newFile.split('/').pop()} (${html.length} bytes)；dialog=${state.dialog} toast=「${state.toast}」 htmlDisabled=${state.htmlDisabled}；检查=${JSON.stringify(checks)}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* EXP-11: explicit cancel button path                           */
  /* ============================================================ */
  await qa.step('EXP-11', '导出确认弹窗', '再次打开确认弹窗并点击「取消」按钮', '弹窗关闭、不新增下载、导出按钮恢复可用', async () => {
    const before = await listDownloads();
    await ui.click('#export-html');
    await page.waitFor(`document.getElementById('export-menu')?.hidden === false`, 1500);
    await ui.click('#export-single');
    const shown = await page.waitFor(`document.querySelector('.export-confirm') !== null`, 15000);
    if (!shown) throw new Error('第三次确认弹窗未出现');
    await sleep(200);
    await ui.click('#export-confirm-cancel');
    await page.waitFor(`document.querySelector('.export-confirm') === null`, 2500);
    await sleep(600);
    const after = await listDownloads();
    const state = await ui.js(`({ htmlDisabled: document.getElementById('export-html')?.disabled === true, overlay: Boolean(document.querySelector('.export-confirm-overlay')) })`);
    const ok = after.length === before.length && !state.htmlDisabled && !state.overlay;
    return { ok, actual: `取消后下载文件数 ${before.length}→${after.length}；overlay=${state.overlay} export-html disabled=${state.htmlDisabled}` };
  });

  /* ============================================================ */
  /* NAV-01: nav overlay after page/nav split                      */
  /* ============================================================ */
  await qa.step('NAV-01', '全站导航/页面外壳', '在 /doc.md 真实点击全站导航按钮，展开 sub 目录，再点击关闭', '导航浮层打开并加载树（doc.md、guide.md、sub）；点击 sub 展开加载 child.md；关闭按钮收起浮层', async () => {
    await page.goto(`${server.url}/doc.md`);
    await page.waitFor(`document.getElementById('nav-toggle') !== null`, 4000);
    await sleep(300);
    await ui.click('#nav-toggle');
    let treeLoaded = false;
    try { treeLoaded = await page.waitFor(`document.querySelector('#nav-panel .nav-tree') !== null`, 5000); } catch { treeLoaded = false; }
    await sleep(300);
    const open = await ui.js(`(() => {
      const panel = document.getElementById('nav-panel');
      return {
        ariaHidden: panel.getAttribute('aria-hidden'),
        expanded: document.getElementById('nav-toggle').getAttribute('aria-expanded'),
        text: panel.innerText,
        rows: Array.from(panel.querySelectorAll('.nav-row')).map((n) => n.textContent.trim()),
        closeBtn: Boolean(document.getElementById('nav-close')),
      };
    })()`);
    const shotOpen = await ui.screenshot('63-nav-open.png');
    await ui.clickText('#nav-panel .nav-dir > .nav-row', 'sub');
    let childLoaded = false;
    try { childLoaded = await page.waitFor(`Array.from(document.querySelectorAll('#nav-panel .nav-row')).some((n) => n.textContent.trim().includes('child.md'))`, 4000); } catch { childLoaded = false; }
    const subInfo = await ui.js(`(() => { const dir = Array.from(document.querySelectorAll('#nav-panel .nav-dir')).find((d) => (d.querySelector('.nav-row')?.textContent || '').trim().includes('sub')); return { expanded: dir?.querySelector('.nav-row')?.getAttribute('aria-expanded'), rows: Array.from(document.querySelectorAll('#nav-panel .nav-row')).map((n) => n.textContent.trim()) }; })()`);
    const shotSub = await ui.screenshot('64-nav-sub.png');
    await ui.click('#nav-close');
    await sleep(300);
    const closed = await ui.js(`({ hidden: document.getElementById('nav-panel').getAttribute('aria-hidden'), expanded: document.getElementById('nav-toggle').getAttribute('aria-expanded') })`);
    const ok = treeLoaded && open.ariaHidden === 'false' && open.expanded === 'true' && open.closeBtn
      && open.text.includes('doc.md') && open.text.includes('guide.md') && open.text.includes('sub')
      && childLoaded && subInfo.expanded === 'true' && subInfo.rows.some((r) => r.includes('child.md'))
      && closed.hidden === 'true' && closed.expanded === 'false';
    return { ok, actual: `浮层 aria-hidden=${open.ariaHidden} expanded=${open.expanded} rows=${JSON.stringify(open.rows)}；sub 展开=${subInfo.expanded} childLoaded=${childLoaded} rows=${JSON.stringify(subInfo.rows)}；关闭后 aria-hidden=${closed.hidden} expanded=${closed.expanded}`, evidence: [shotOpen, shotSub] };
  });

  /* ============================================================ */
  /* PAGE-01: page shell after page.rs split (404 page)            */
  /* ============================================================ */
  await qa.step('PAGE-01', '全站导航/页面外壳', '访问不存在的路径，检查 404 页面外壳', '404 页面渲染统一外壳（顶栏、实例信息按钮、内容卡、h1「页面不存在」、返回首页按钮）', async () => {
    await page.goto(`${server.url}/qa-c-no-such-page`);
    await sleep(400);
    const info = await ui.js(`({
      statusText: document.body.innerText.slice(0, 160),
      h1: document.querySelector('.empty-state h1')?.textContent?.trim() || '',
      topbar: Boolean(document.querySelector('.topbar')),
      instanceBtn: Boolean(document.getElementById('instance-toggle')),
      card: Boolean(document.querySelector('.content-card')),
      homeLink: document.querySelector('.empty-state a.action')?.getAttribute('href') || '',
      title: document.title,
    })`);
    const shot = await ui.screenshot('65-404-page.png');
    const ok = info.h1 === '页面不存在' && info.topbar && info.instanceBtn && info.card && info.homeLink === '/' && info.title.includes('页面不存在');
    return { ok, actual: `h1=「${info.h1}」 title=「${info.title}」 topbar=${info.topbar} instanceBtn=${info.instanceBtn} card=${info.card} homeLink=${info.homeLink}；text=「${norm(info.statusText)}」`, evidence: [shot] };
  });

} catch (error) {
  await logLine('export-ui-notes.txt', `FATAL: ${error.stack || error}`);
  console.error('FATAL', error);
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  await rm(dlDir, { recursive: true, force: true }).catch(() => {});
  const out = await qa.save();
  console.log('RESULT_FILE', out);
  console.log('SUMMARY', JSON.stringify(summarize(qa.rows)));
  const code = qa.rows.some((r) => r.status === 'fail') ? 1 : 0;
  process.exit(code);
}

/* ---------- tiny local helpers used above ---------- */
async function fdWaitText(fp, text, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const ok = await fp.evaluate(`document.body && document.body.innerText.includes(${JSON.stringify(text)})`);
      if (ok) return true;
    } catch { /* navigating */ }
    await sleep(100);
  }
  return false;
}
async function fdWaitLabel(fp, text, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const ok = await fp.evaluate(`document.querySelector('.copy-label')?.textContent === ${JSON.stringify(text)}`);
      if (ok) return true;
    } catch { /* ignore */ }
    await sleep(50);
  }
  return false;
}
function joinPathShots(name) { return name; }
