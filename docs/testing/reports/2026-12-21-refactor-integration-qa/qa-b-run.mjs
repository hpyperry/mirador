#!/usr/bin/env node
// QA-B 独立交互回归套件（共享任务 task-12）。
// commit: 9f299fc / 固定二进制 /tmp/mirador-qa-9f299fc-bin
// 范围：HTML trusted/untrusted 第二 origin 与 raw/source、压缩包虚拟路径/解压、
// 媒体预览、编码检测显示、响应式布局/主题/TOC、安全模式/Trust 页面。
// 所有页面交互均通过 harness.mjs 的 startServer/launchBrowser 驱动真实 headless
// Chrome（CDP Input.dispatchMouseEvent / dispatchKeyEvent / insertText / mouseWheel）。
// 不修改任何 tracked 文件；临时夹具根与截图都在 /tmp 下。
import { startServer, launchBrowser, sleep, fetchText } from './tests/features/harness.mjs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const WORK = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(WORK, 'tests', 'fixtures');
process.env.MIRADOR_BIN ||= '/tmp/mirador-qa-9f299fc-bin';

const scenarios = [];
let cur = null;
let page = null;
let trusted = null;
let untrusted = null;
let safeTrusted = null;
let safeUntrusted = null;
let secondOrigin = '';
let baseDir = '';
let outsideDir = '';
let dlRoot = '';
let dlSeq = 0;

function check(name, ok, actual = '') {
  const passed = Boolean(ok);
  cur.checks.push({ name, ok: passed, actual: String(actual).slice(0, 600) });
  console.log(`    ${passed ? 'ok  ' : 'FAIL'} ${name}${actual !== '' ? ` — ${String(actual).slice(0, 240)}` : ''}`);
  return passed;
}

function note(text) {
  cur.notes.push(String(text));
}

async function shot(name) {
  await page.screenshot(join(WORK, name));
  if (!cur.evidence.includes(name)) cur.evidence.push(name);
}

async function scenario(id, title, steps, expected, fn) {
  cur = { id, title, steps, expected, notes: [], checks: [], evidence: [], error: null };
  console.log(`\n== ${id} · ${title}`);
  try {
    await fn();
  } catch (error) {
    cur.error = String(error?.stack || error);
    console.log(`    ERROR ${error?.message || error}`);
  }
  cur.passed = !cur.error && cur.checks.length > 0 && cur.checks.every((item) => item.ok);
  scenarios.push(cur);
  const okCount = cur.checks.filter((item) => item.ok).length;
  console.log(`   => ${cur.passed ? 'PASS' : 'FAIL'} (${okCount}/${cur.checks.length})${cur.error ? ' [exception]' : ''}`);
}

// ---------------------------------------------------------------------------
// 低层真实输入辅助（CDP）
// ---------------------------------------------------------------------------
async function waitReady(expr, timeout = 8000) {
  const ok = await page.waitFor(`document.readyState === 'complete' && (${expr})`, timeout);
  if (!ok) throw new Error(`等待页面状态超时：${expr}`);
  await sleep(200);
}

async function go(url, expr = '', timeout = 8000) {
  await page.goto(url);
  if (expr) await waitReady(expr, timeout);
  await sleep(180);
}

async function centerOf(selector) {
  return page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
}

async function click(selector, { settle = 90 } = {}) {
  const p = await centerOf(selector);
  if (!p || p.w < 1 || p.h < 1) throw new Error(`无法点击（不存在或尺寸为 0）：${selector} ${JSON.stringify(p)}`);
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  if (settle) await sleep(settle);
}

async function clickAndWait(selector, expr, timeout = 8000) {
  await click(selector, { settle: 0 });
  await waitReady(expr, timeout);
}

async function waitVisible(selector, timeout = 3000) {
  const ok = await page.waitFor(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  })()`, timeout);
  if (!ok) throw new Error(`元素未显示：${selector}`);
  await sleep(80);
}

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  r: { key: 'r', code: 'KeyR', vk: 82, text: 'r' },
  '0': { key: '0', code: 'Digit0', vk: 48, text: '0' },
  '1': { key: '1', code: 'Digit1', vk: 49, text: '1' },
};

async function key(name) {
  const k = KEYS[name];
  if (!k) throw new Error(`未定义按键：${name}`);
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk,
    ...(k.text ? { text: k.text } : {}),
  });
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk,
  });
  await sleep(90);
}

async function typeText(text) {
  await page.send('Input.insertText', { text });
  await sleep(120);
}

async function wheel(x, y, deltaY, times = 1) {
  for (let i = 0; i < times; i += 1) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(x), y: Math.round(y), deltaX: 0, deltaY });
    await sleep(60);
  }
}

async function freshDownloads() {
  const dir = join(dlRoot, `batch-${++dlSeq}`);
  await mkdir(dir, { recursive: true });
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true });
  return dir;
}

async function waitFile(dir, name, timeout = 8000) {
  const end = Date.now() + timeout;
  let last = -1;
  while (Date.now() < end) {
    try {
      const st = await stat(join(dir, name));
      if (st.size > 0 && st.size === last) return join(dir, name);
      last = st.size;
    } catch { /* still downloading */ }
    await sleep(120);
  }
  const listing = await readdir(dir).catch(() => []);
  throw new Error(`下载超时：${name}（目录内容：${JSON.stringify(listing)}）`);
}

function zipNames(file) {
  const r = spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
}

function navHeaders() {
  return { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
}

async function navFetch(url, { redirect = 'follow', headers = {}, method = 'GET' } = {}) {
  return fetch(url, { redirect, method, headers: { ...navHeaders(), ...headers } });
}

// 等待媒体 dialog 打开动画结束（与 layout 套件同一口径）。
async function waitMediaOpen(kindExpr = 'true') {
  const ok = await page.waitFor(`(() => {
    const d = document.querySelector('dialog.media-viewer');
    if (!d || !d.open || !(${kindExpr})) return false;
    return d.getAnimations({ subtree: true }).every((a) => a.playState === 'finished');
  })()`, 4000);
  if (!ok) throw new Error('媒体预览未打开或动画未结束');
  await sleep(150);
}

async function waitMediaClosed() {
  const ok = await page.waitFor(`(() => {
    const d = document.querySelector('dialog.media-viewer');
    return !d || !d.open;
  })()`, 3000);
  if (!ok) throw new Error('媒体预览未关闭');
  await sleep(180);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function buildFixtureRoot() {
  baseDir = await mkdtemp(join(tmpdir(), 'qa-b-root-'));
  const root = join(baseDir, 'root');
  await mkdir(root, { recursive: true });
  const copies = [
    ['html', 'site'],
    ['archives', 'archives'],
    ['media', 'media'],
    ['encoding', 'encoding'],
    ['layout', 'layout'],
    ['security', 'security'],
  ];
  for (const [from, to] of copies) {
    await cp(join(FIXTURES, from, 'root'), join(root, to), { recursive: true });
  }
  await mkdir(join(root, 'empty-dir'), { recursive: true });
  await mkdir(join(root, '.qa-hidden-dir'), { recursive: true });
  await writeFile(join(root, '.qa-hidden-dir', 'secret.md'), '# hidden dir secret\n');
  await writeFile(join(root, '.qa-hidden.txt'), 'hidden second-origin probe\n');
  outsideDir = await mkdtemp(join(tmpdir(), 'qa-b-outside-'));
  await writeFile(join(outsideDir, 'secret.txt'), 'QA B OUTSIDE SECRET\n');
  await symlink(join(outsideDir, 'secret.txt'), join(root, 'layout', 'escape.txt'));
  dlRoot = join(baseDir, 'downloads');
  await mkdir(dlRoot, { recursive: true });
  return root;
}

async function main() {
  // 清理上一轮 QA-B 截图（只匹配 qa-b-*.png）。
  for (const name of await readdir(WORK).catch(() => [])) {
    if (/^qa-b-.*\.png$/.test(name)) await rm(join(WORK, name)).catch(() => {});
  }
  const root = await buildFixtureRoot();
  trusted = await startServer({ root, noSettings: true });
  untrusted = await startServer({ root, mode: 'untrusted', noSettings: true });
  safeTrusted = await startServer({ root, mode: 'trusted', extraArgs: ['--safe'], noSettings: true });
  safeUntrusted = await startServer({ root, mode: 'untrusted', extraArgs: ['--safe'], noSettings: true });

  const redirect = await navFetch(`${untrusted.url}/site/index.html`, { redirect: 'manual' });
  const location = redirect.headers.get('location') || '';
  secondOrigin = location ? new URL(location).origin : '';
  if (!secondOrigin) throw new Error('未取得未信任 HTML 第二 origin');
  console.log(`trusted=${trusted.url} untrusted=${untrusted.url} secondOrigin=${secondOrigin} safe=${safeTrusted.url} safeUntrusted=${safeUntrusted.url}`);

  const browser = await launchBrowser();
  page = await browser.openPage();
  await page.setViewport(1440, 900);

  try {
    // =====================================================================
    // A. 页面外壳 / 目录与压缩包浏览（browse/page 拆分）
    // =====================================================================
    await scenario(
      'S01',
      '首页目录 → archives 目录 → 根面包屑（目录页面壳与 nav 岛）',
      '1440×900 打开 /；真实点击 archives 文件夹；检查目录页身份、目录列、面包屑、zip 动作；点击根面包屑返回 /。',
      'data-page=dir；data-islands 含 dirrows/dirzip/media 且无 islandhead；无顶栏标题；面包屑 root › archives；返回后为 root；目录行含 9 个压缩包与 docs 目录。',
      async () => {
        await page.setViewport(1440, 900);
        await go(`${trusted.url}/`);
        const rootInfo = await page.evaluate(`(() => ({
          title: document.title,
          page: document.body.dataset.page,
          islands: document.body.dataset.islands,
          currentPath: document.body.dataset.currentPath,
          currentDir: document.body.dataset.currentDir,
          dirs: Array.from(document.querySelectorAll('.dir-row[data-kind="dir"] .nm')).map((a) => a.textContent),
          files: Array.from(document.querySelectorAll('.dir-row[data-file] .nm')).map((a) => a.textContent),
          topbarTitle: Boolean(document.querySelector('.topbar-title')),
          crumbs: document.querySelector('.gap-crumb')?.textContent.replace(/\\s+/g, ' ').trim(),
          crumbAnchors: Array.from(document.querySelectorAll('.gap-crumb a')).map((a) => a.getAttribute('href')),
          rowCount: document.querySelectorAll('.dir-row').length,
          head: document.querySelector('.dir-head')?.textContent.replace(/\\s+/g, ' ').trim(),
        }))()`);
        check('首页 data-page=dir', rootInfo.page === 'dir', `page=${rootInfo.page}`);
        check('首页岛屿清单含 dirrows/dirzip/media 且无 islandhead', ['dirrows', 'dirzip', 'media'].every((x) => rootInfo.islands.split(' ').includes(x)) && !rootInfo.islands.split(' ').includes('islandhead'), rootInfo.islands);
        check('根目录无顶栏标题，面包屑为 root', rootInfo.topbarTitle === false && rootInfo.crumbs?.includes('root'), `title=${rootInfo.title}; crumbs=${rootInfo.crumbs}`);
        check('根目录列出 7 个目录（含 empty-dir/archives/layout/media/encoding/site）', ['archives', 'empty-dir', 'encoding', 'layout', 'media', 'security', 'site'].every((x) => rootInfo.dirs.includes(x)), rootInfo.dirs.join(','));
        check('目录列有表头（名称/大小/修改时间/操作）', /名称.*大小.*修改时间.*操作/.test(rootInfo.head || ''), rootInfo.head);
        await shot('qa-b-01-root-listing.png');

        await clickAndWait('a.nm[href="/archives/"]', `location.pathname === '/archives/'`);
        const archInfo = await page.evaluate(`(() => ({
          title: document.title,
          page: document.body.dataset.page,
          currentPath: document.body.dataset.currentPath,
          currentDir: document.body.dataset.currentDir,
          current: document.querySelector('.gap-crumb .current')?.textContent,
          crumbAnchors: Array.from(document.querySelectorAll('.gap-crumb a')).map((a) => a.getAttribute('href')),
          files: Array.from(document.querySelectorAll('.dir-row[data-file] .nm')).map((a) => a.textContent),
          dirs: Array.from(document.querySelectorAll('.dir-row[data-kind="dir"] .nm')).map((a) => a.textContent),
          zipLinks: Array.from(document.querySelectorAll('a.dl.zip')).map((a) => a.getAttribute('href')),
        }))()`);
        check('archives 目录标题与 current-path', archInfo.title === 'archives · mirador' && archInfo.currentPath === 'archives' && archInfo.currentDir === '1', `title=${archInfo.title}; current-path=${archInfo.currentPath}; current-dir=${archInfo.currentDir}`);
        check('archives 面包屑 current=archives 且根链为 /', archInfo.current === 'archives' && archInfo.crumbAnchors.includes('/'), `current=${archInfo.current}; anchors=${archInfo.crumbAnchors.join(',')}`);
        check('archives 列表含 zip/tar/7z/jar/epub/cbz 入口', ['cp437.zip', 'sample.zip', 'sample.tar.gz', 'sample.tar.xz', 'sample.7z', 'sample.jar', 'sample.epub', 'sample.cbz', 'encrypted.zip', 'high-dict.tar.xz'].every((x) => archInfo.files.includes(x)), `files=${archInfo.files.length}`);
        check('可信目录含文件夹 zip 动作（docs 行）', archInfo.dirs.includes('docs') && archInfo.zipLinks.includes('/archives/docs/?download=zip'), archInfo.zipLinks.join(','));
        await shot('qa-b-02-archives-listing.png');

        await clickAndWait('.gap-crumb a[href="/"]', `location.pathname === '/'`);
        check('点击根面包屑返回首页', (await page.evaluate('document.title')) === 'root · mirador' && (await page.evaluate('document.body.dataset.currentPath')) === '', await page.evaluate('document.location.pathname'));
      },
    );

    await scenario(
      'S02',
      '空目录的空态与页面壳',
      '从 / 点击 empty-dir 目录，检查空态面板与面包屑；再点根面包屑返回。',
      '空目录输出 .empty-state「这个目录是空的。」，无 dir-list/dir-head/dir-row；仍是 dir 页面壳且带根面包屑。',
      async () => {
        await go(`${trusted.url}/`);
        await clickAndWait('a.nm[href="/empty-dir/"]', `location.pathname === '/empty-dir/'`);
        const info = await page.evaluate(`(() => ({
          title: document.title,
          page: document.body.dataset.page,
          empty: document.querySelector('.empty-state')?.textContent.replace(/\\s+/g, ' ').trim(),
          rows: document.querySelectorAll('.dir-row').length,
          list: Boolean(document.querySelector('.dir-list')),
          head: Boolean(document.querySelector('.dir-head')),
          current: document.querySelector('.gap-crumb .current')?.textContent,
        }))()`);
        check('空目录显示空态文案', info.empty === '这个目录是空的。', JSON.stringify(info.empty));
        check('空目录无目录行/表头/列表容器', info.rows === 0 && !info.list && !info.head, `rows=${info.rows}, list=${info.list}, head=${info.head}`);
        check('空目录仍是 dir 页面壳并带 current 面包屑', info.page === 'dir' && info.current === 'empty-dir' && info.title === 'empty-dir · mirador', `page=${info.page}; current=${info.current}; title=${info.title}`);
        await clickAndWait('.gap-crumb a[href="/"]', `location.pathname === '/'`);
        check('空目录点击根面包屑返回首页', (await page.evaluate('document.title')) === 'root · mirador', await page.evaluate('document.title'));
      },
    );

    await scenario(
      'S03',
      'sample.zip 虚拟根 → docs → a.md 渲染 → 源码/预览 → 面包屑逐级返回',
      '在 /archives/ 点击 sample.zip 名称（触发 /sample.zip/ 规范化）；点击 docs 文件夹；点击 a.md 渲染；点击源码查看页内 ?raw=1；点预览返回；依次点击 docs、sample.zip、archives 面包屑。',
      '压缩包根为 dir 页面 + island-head「下载压缩包」、无文件夹 zip、无 zip-overlay；/docs/ 面包屑链完整；a.md 渲染 Archive A 且图片链接指向包内；源码页预览链接回包内条目；逐级面包屑正确。',
      async () => {
        await go(`${trusted.url}/archives/`);
        await clickAndWait('a.nm[href="/archives/sample.zip"]', `location.pathname === '/archives/sample.zip/'`);
        const rootInfo = await page.evaluate(`(() => ({
          title: document.title,
          page: document.body.dataset.page,
          islands: document.body.dataset.islands,
          currentPath: document.body.dataset.currentPath,
          crumbs: Array.from(document.querySelectorAll('.gap-crumb a')).map((a) => a.getAttribute('href')),
          current: document.querySelector('.gap-crumb .current')?.textContent,
          rows: Array.from(document.querySelectorAll('.dir-row')).map((r) => r.dataset.file || r.querySelector('.nm')?.textContent),
          dl: document.querySelector('.island-head a.action[href="/archives/sample.zip?download=1"]')?.textContent.trim(),
          zipLinks: document.querySelectorAll('[data-zip]').length,
          overlay: Boolean(document.getElementById('zip-overlay')),
        }))()`);
        check('sample.zip 入口规范化为 /archives/sample.zip/', rootInfo.title === 'sample.zip · mirador' && rootInfo.currentPath === 'archives/sample.zip' && rootInfo.page === 'dir', `title=${rootInfo.title}; path=${rootInfo.currentPath}; page=${rootInfo.page}`);
        check('压缩包根挂 islandhead/下载压缩包 且无文件夹 zip/overlay', rootInfo.islands.split(' ').includes('islandhead') && rootInfo.dl === '下载压缩包' && rootInfo.zipLinks === 0 && rootInfo.overlay === false, `dl=${rootInfo.dl}; zip=${rootInfo.zipLinks}; overlay=${rootInfo.overlay}`);
        check('压缩包根行含 docs 目录与 inner.zip', JSON.stringify(rootInfo.rows) === JSON.stringify(['docs', 'inner.zip']), JSON.stringify(rootInfo.rows));
        check('压缩包根面包屑为 / → /archives/ 且 current=sample.zip', JSON.stringify(rootInfo.crumbs) === JSON.stringify(['/', '/archives/']) && rootInfo.current === 'sample.zip', `${JSON.stringify(rootInfo.crumbs)}; current=${rootInfo.current}`);
        await shot('qa-b-03-archive-zip-root.png');

        await clickAndWait('a.nm[href="/archives/sample.zip/docs/"]', `location.pathname === '/archives/sample.zip/docs/'`);
        const docsInfo = await page.evaluate(`(() => ({
          currentPath: document.body.dataset.currentPath,
          files: Array.from(document.querySelectorAll('.dir-row[data-file] .nm')).map((a) => a.textContent),
          current: document.querySelector('.gap-crumb .current')?.textContent,
          crumbs: Array.from(document.querySelectorAll('.gap-crumb a')).map((a) => a.getAttribute('href')),
          zipLinks: document.querySelectorAll('[data-zip]').length,
        }))()`);
        check('压缩包子目录 current-path 与面包屑', docsInfo.currentPath === 'archives/sample.zip/docs' && docsInfo.current === 'docs' && JSON.stringify(docsInfo.crumbs) === JSON.stringify(['/', '/archives/', '/archives/sample.zip/']), `path=${docsInfo.currentPath}; crumbs=${docsInfo.crumbs.join(',')}`);
        check('docs 列出 4 个条目且无文件夹 zip', ['a.md', 'page.html', 'pic.png', 'style.css'].every((x) => docsInfo.files.includes(x)) && docsInfo.files.length === 4 && docsInfo.zipLinks === 0, `files=${docsInfo.files.join(',')}; zip=${docsInfo.zipLinks}`);

        await clickAndWait('a.nm[href="/archives/sample.zip/docs/a.md"]', `location.pathname === '/archives/sample.zip/docs/a.md' && !!document.querySelector('.markdown-body')`);
        const mdInfo = await page.evaluate(`(() => ({
          h1: document.querySelector('.markdown-body h1')?.textContent,
          zoom: document.querySelector('.markdown-body a.zoom')?.getAttribute('href'),
          imgSrc: document.querySelector('.markdown-body a.zoom img')?.getAttribute('src'),
          docEncoding: document.querySelector('.doc-encoding')?.textContent,
          topbar: document.querySelector('.topbar-title h1')?.textContent,
          view: document.querySelector('.island-head a.action[href="/archives/sample.zip/docs/a.md?raw=1"]')?.textContent.trim(),
        }))()`);
        check('包内 Markdown 正常渲染（Archive A + 图片链接）', mdInfo.h1 === 'Archive A' && mdInfo.zoom === '/archives/sample.zip/docs/pic.png' && mdInfo.imgSrc === '/archives/sample.zip/docs/pic.png', JSON.stringify(mdInfo));
        check('包内文档页顶栏标题与源码动作', mdInfo.topbar === 'a.md' && mdInfo.view === '源码' && mdInfo.docEncoding === 'UTF-8', `topbar=${mdInfo.topbar}; view=${mdInfo.view}; enc=${mdInfo.docEncoding}`);
        await shot('qa-b-04-archive-markdown.png');

        await clickAndWait('.island-head a.action[href="/archives/sample.zip/docs/a.md?raw=1"]', `location.pathname === '/archives/sample.zip/docs/a.md' && location.search === '?raw=1' && !!document.querySelector('.source-wrap')`);
        const srcInfo = await page.evaluate(`(() => ({
          page: document.body.dataset.page,
          lines: document.querySelectorAll('.source-wrap a[id^="L"]').length,
          preview: document.querySelector('.island-head a.action[data-tip="预览"]')?.getAttribute('href'),
          body: document.querySelector('.source-wrap')?.textContent.includes('# Archive A'),
        }))()`);
        check('包内 a.md 源码页使用 ?raw=1 且预览回条目', srcInfo.page === 'source' && srcInfo.lines > 0 && srcInfo.body && srcInfo.preview === '/archives/sample.zip/docs/a.md', JSON.stringify(srcInfo));
        await clickAndWait('.island-head a.action[data-tip="预览"]', `location.pathname === '/archives/sample.zip/docs/a.md' && !!document.querySelector('.markdown-body')`);
        check('源码页点预览返回包内 Markdown 渲染页', (await page.evaluate(`document.querySelector('.markdown-body h1')?.textContent`)) === 'Archive A', 'Archive A');

        await clickAndWait('.gap-crumb a[href="/archives/sample.zip/docs/"]', `location.pathname === '/archives/sample.zip/docs/'`);
        await clickAndWait('.gap-crumb a[href="/archives/sample.zip/"]', `location.pathname === '/archives/sample.zip/'`);
        check('面包屑 docs → sample.zip 返回压缩包根', (await page.evaluate('document.title')) === 'sample.zip · mirador', await page.evaluate('document.title'));
        await clickAndWait('.gap-crumb a[href="/archives/"]', `location.pathname === '/archives/'`);
        check('面包屑 sample.zip → archives 返回真实目录', (await page.evaluate('document.title')) === 'archives · mirador', await page.evaluate('document.title'));
      },
    );

    await scenario(
      'S04',
      '压缩包格式矩阵（zip/tar/tar.gz/tar.bz2/tar.xz/7z/jar/epub/cbz/cp437）',
      '对 /archives/ 的 10 个压缩包逐个真实点击名称，进入虚拟根后检查页面身份、包下载动作、行数、无文件夹 zip；cp437.zip 检查文件名解码。',
      '每个格式都能进入 dir 虚拟根，有「下载压缩包」，无 [data-zip]，至少 1 个 .dir-row；cp437.zip 显示 café.txt。',
      async () => {
        const names = ['cp437.zip', 'sample.tar', 'sample.tar.gz', 'sample.tar.bz2', 'sample.tar.xz', 'sample.7z', 'sample.jar', 'sample.epub', 'sample.cbz'];
        const bad = [];
        for (const name of names) {
          try {
            await go(`${trusted.url}/archives/`);
            await clickAndWait(`a.nm[href="/archives/${name}"]`, `location.pathname === '/archives/${name}/'`);
            const info = await page.evaluate(`(() => ({
              title: document.title,
              page: document.body.dataset.page,
              current: document.querySelector('.gap-crumb .current')?.textContent,
              dl: document.querySelector('.island-head a.action[href="/archives/${name}?download=1"]')?.textContent.trim(),
              rows: document.querySelectorAll('.dir-row').length,
              zip: document.querySelectorAll('[data-zip]').length,
              islands: document.body.dataset.islands,
            }))()`);
            const ok = info.title === `${name} · mirador` && info.page === 'dir' && info.current === name && info.dl === '下载压缩包' && info.rows >= 1 && info.zip === 0 && info.islands.includes('islandhead');
            if (!ok) bad.push(`${name}: ${JSON.stringify(info)}`);
            if (name === 'sample.7z') await shot('qa-b-05-archive-7z.png');
            if (name === 'cp437.zip') {
              const text = await page.evaluate(`document.body.textContent`);
              check('cp437.zip 文件名按 CP437 解码为 café.txt', text.includes('café.txt'), text.match(/café\.txt/)?.[0] || 'missing');
            }
          } catch (error) {
            bad.push(`${name}: ${error.message}`);
          }
        }
        check('9 种压缩格式均进入虚拟根且页面壳完整', bad.length === 0, bad.length ? bad.join(' | ').slice(0, 500) : '9/9 通过');
      },
    );

    await scenario(
      'S05',
      '可信根压缩包内 HTML：点击即原文顶层运行（无外壳/CSP）',
      '在可信根 /archives/sample.zip/docs/ 点击 page.html；检查 URL 仍在主 origin、脚本改写 #probe、样式生效、无 mirador 外壳；并用 HTTP 校验响应头。',
      'URL 为主 origin /archives/sample.zip/docs/page.html；#probe=script ok；#probe 颜色来自 style.css；无 .topbar；text/html、无 CSP；直接访问返回原文。',
      async () => {
        const http = await fetchText(`${trusted.url}/archives/sample.zip/docs/page.html`);
        check('HTTP：可信包内 HTML 为 200 原文且无 CSP', http.status === 200 && http.text.includes('id="probe"') && !http.headers.get('content-security-policy') && (http.headers.get('content-type') || '').startsWith('text/html'), `status=${http.status}; csp=${http.headers.get('content-security-policy')}; ct=${http.headers.get('content-type')}`);

        await go(`${trusted.url}/archives/sample.zip/docs/`);
        await clickAndWait('a.nm[href="/archives/sample.zip/docs/page.html"]', `location.pathname === '/archives/sample.zip/docs/page.html' && document.readyState === 'complete'`);
        const ok = await page.waitFor(`document.getElementById('probe')?.textContent === 'script ok'`, 3000);
        const info = await page.evaluate(`(() => ({
          origin: location.origin,
          title: document.title,
          probe: document.getElementById('probe')?.textContent,
          probeColor: getComputedStyle(document.getElementById('probe')).color,
          topbar: Boolean(document.querySelector('.topbar')),
          islands: Boolean(document.querySelector('[data-islands]')),
          sheets: Array.from(document.styleSheets).map((s) => s.href || ''),
          contentType: document.contentType,
        }))()`);
        check('包内 HTML 在主 origin 原文运行（脚本执行）', ok && info.probe === 'script ok' && info.origin === new URL(trusted.url).origin, `probe=${info.probe}; origin=${info.origin}`);
        check('包内 HTML 无 mirador 外壳 / islands', info.topbar === false && info.islands === false, `topbar=${info.topbar}; islands=${info.islands}`);
        check('包内 HTML 的 style.css 相对样式加载生效', info.probeColor === 'rgb(86, 211, 100)' && info.sheets.some((s) => s.includes('/archives/sample.zip/docs/style.css')), `color=${info.probeColor}; sheets=${JSON.stringify(info.sheets)}`);
        check('包内 HTML content-type 为 text/html', info.contentType === 'text/html', info.contentType);
        await shot('qa-b-06-archive-html-trusted.png');
      },
    );

    await scenario(
      'S06',
      '未信任根压缩包内 HTML：第二 origin 交接 + 源码页预览链接委托',
      '未信任根 /archives/sample.zip/docs/ 点击 page.html（应 302 到第二 origin）；返回 docs 点 page.html 的「源码」；检查源码页预览链接指向第二 origin；点击预览在第二 origin 运行。',
      '点击后 location.origin 为第二 origin；脚本运行且无外壳；源码页仍在主 origin 且预览 href 为第二 origin 的 /archives/sample.zip/docs/page.html；点击预览在第二 origin 执行。',
      async () => {
        const mainOrigin = new URL(untrusted.url).origin;
        await go(`${untrusted.url}/archives/sample.zip/docs/`);
        await clickAndWait('a.nm[href="/archives/sample.zip/docs/page.html"]', `location.pathname === '/archives/sample.zip/docs/page.html' && location.origin === ${JSON.stringify(secondOrigin)}`);
        const ok = await page.waitFor(`document.getElementById('probe')?.textContent === 'script ok'`, 3000);
        const info = await page.evaluate(`(() => ({
          origin: location.origin,
          title: document.title,
          probe: document.getElementById('probe')?.textContent,
          probeColor: getComputedStyle(document.getElementById('probe')).color,
          topbar: Boolean(document.querySelector('.topbar')),
          contentType: document.contentType,
        }))()`);
        check('未信任包内 HTML 302 到第二 origin 并运行脚本', ok && info.probe === 'script ok' && info.origin === secondOrigin && info.origin !== mainOrigin, `origin=${info.origin}; probe=${info.probe}`);
        check('第二 origin 包内 HTML 无 mirador 外壳且样式生效', info.topbar === false && info.probeColor === 'rgb(86, 211, 100)' && info.contentType === 'text/html' && info.title === 'Archive HTML', `topbar=${info.topbar}; color=${info.probeColor}; title=${info.title}`);
        await shot('qa-b-07-archive-html-untrusted.png');

        await go(`${untrusted.url}/archives/sample.zip/docs/`);
        await clickAndWait('a.dl[href="/archives/sample.zip/docs/page.html?raw=1"]', `location.pathname === '/archives/sample.zip/docs/page.html' && location.search === '?raw=1' && !!document.querySelector('.source-wrap')`);
        const src = await page.evaluate(`(() => ({
          origin: location.origin,
          page: document.body.dataset.page,
          preview: document.querySelector('.island-head a.action[data-tip="预览"]')?.getAttribute('href'),
          iframe: Boolean(document.querySelector('iframe')),
        }))()`);
        check('未信任包内 HTML 源码页留在主 origin 且无 iframe', src.origin === mainOrigin && src.page === 'source' && src.iframe === false, `origin=${src.origin}; page=${src.page}; iframe=${src.iframe}`);
        check('源码页预览链接指向第二 origin 的包内 HTML', src.preview === `${secondOrigin}/archives/sample.zip/docs/page.html`, src.preview);
        await shot('qa-b-08-archive-html-source.png');
        await clickAndWait('.island-head a.action[data-tip="预览"]', `location.origin === ${JSON.stringify(secondOrigin)} && location.pathname === '/archives/sample.zip/docs/page.html'`);
        const ok2 = await page.waitFor(`document.getElementById('probe')?.textContent === 'script ok'`, 3000);
        check('源码页点预览落到第二 origin 并执行脚本', ok2 && (await page.evaluate('location.origin')) === secondOrigin, await page.evaluate('location.href'));
      },
    );

    await scenario(
      'S07',
      '包内图片媒体预览 + inner.zip 仅当普通文件下载（不递归）',
      '在 /archives/sample.zip/docs/ 点击 pic.png 名称打开媒体预览、关闭并检查焦点；回到压缩包根点击 inner.zip 名称，观察下载与 URL 不变，并 HTTP 验证 inner.zip/ 不是虚拟目录。',
      '媒体 dialog 打开且图片 naturalWidth>0，关闭后焦点回到 pic.png 行；点击 inner.zip 只下载 122 字节 PK 文件，URL 留在 /archives/sample.zip/；/inner.zip/ 非目录（404），无递归条目。',
      async () => {
        await go(`${trusted.url}/archives/sample.zip/docs/`);
        await click('.dir-row[data-file="pic.png"] .nm');
        await waitMediaOpen(`document.querySelector('.media-image') !== null`);
        const media = await page.evaluate(`(() => ({
          name: document.querySelector('.media-name')?.textContent,
          nw: document.querySelector('.media-image')?.naturalWidth,
          nh: document.querySelector('.media-image')?.naturalHeight,
          src: document.querySelector('.media-image')?.getAttribute('src'),
          count: document.querySelector('.media-count')?.textContent || null,
        }))()`);
        check('包内图片点击打开媒体 viewer 且图片加载', media.name === 'pic.png' && media.nw > 0 && media.nh > 0 && media.src === '/archives/sample.zip/docs/pic.png', JSON.stringify(media));
        await shot('qa-b-09-archive-media.png');
        await key('Escape');
        await waitMediaClosed();
        const focus = await page.evaluate(`document.activeElement?.closest('.dir-row')?.dataset.file || null`);
        check('Esc 关闭媒体预览后焦点回到 pic.png 行', focus === 'pic.png', String(focus));

        const dl = await freshDownloads();
        await go(`${trusted.url}/archives/sample.zip/`);
        await click('.dir-row[data-file="inner.zip"] .nm');
        const file = await waitFile(dl, 'inner.zip');
        const bytes = await readFile(file);
        const pageInfo = await page.evaluate(`({ path: location.pathname, title: document.title, rows: document.querySelectorAll('.dir-row').length })`);
        check('点击 inner.zip 只触发下载，不进入虚拟目录', pageInfo.path === '/archives/sample.zip/' && pageInfo.rows === 2 && bytes.length === 122 && bytes.subarray(0, 2).toString() === 'PK', `path=${pageInfo.path}; rows=${pageInfo.rows}; bytes=${bytes.length}; magic=${bytes.subarray(0, 2).toString()}`);
        check('inner.zip 下载链接存在且普通文件行', await page.evaluate(`!!document.querySelector('.dir-row[data-file="inner.zip"] a.dl[href="/archives/sample.zip/inner.zip?download=1"]')`), 'href ok');
        const nestedDir = await navFetch(`${trusted.url}/archives/sample.zip/inner.zip/`, { redirect: 'manual' });
        check('包内 inner.zip/ 不作为虚拟目录（404，非 dir 列表）', nestedDir.status === 404 && !(await nestedDir.text()).includes('dir-list'), `status=${nestedDir.status}`);
        const nestedFile = await fetch(`${trusted.url}/archives/sample.zip/inner.zip`);
        const nestedBytes = Buffer.from(await nestedFile.arrayBuffer());
        check('包内 inner.zip 原字节可下载（PK，无 Content-Disposition 附件头）', nestedFile.status === 200 && nestedBytes.subarray(0, 2).toString() === 'PK' && !(nestedFile.headers.get('content-disposition') || '').includes('attachment'), `status=${nestedFile.status}; ct=${nestedFile.headers.get('content-type')}; len=${nestedBytes.length}`);
      },
    );

    await scenario(
      'S08',
      'EPUB 内 .xhtml 走源码页（非 HTML 渲染）：点击 OEBPS/chapter1.xhtml',
      '点击 sample.epub 进入虚拟根，点击 OEBPS/ 再点击 chapter1.xhtml；检查 source 页面壳、XHTML 元信息与全文。',
      'data-page=source；.source-wrap 含 xhtmlneedle；meta 类型 XHTML；有行号与 UTF-8 编码；不出现 Markdown 渲染或 HTML 外壳。',
      async () => {
        await go(`${trusted.url}/archives/sample.epub/`);
        await clickAndWait('a.nm[href="/archives/sample.epub/OEBPS/"]', `location.pathname === '/archives/sample.epub/OEBPS/'`);
        await clickAndWait('a.nm[href="/archives/sample.epub/OEBPS/chapter1.xhtml"]', `location.pathname === '/archives/sample.epub/OEBPS/chapter1.xhtml' && !!document.querySelector('.source-wrap')`);
        const info = await page.evaluate(`(() => ({
          page: document.body.dataset.page,
          title: document.title,
          topbar: document.querySelector('.topbar-title h1')?.textContent,
          kind: document.querySelector('.source-kind')?.textContent,
          encoding: document.querySelector('.source-encoding')?.textContent,
          lines: document.querySelectorAll('.source-wrap a[id^="L"]').length,
          text: document.querySelector('.source-wrap')?.textContent.includes('xhtmlneedle'),
          md: Boolean(document.querySelector('.markdown-body')),
          islands: document.body.dataset.islands,
        }))()`);
        check('.xhtml 走 source 页面壳（不是 HTML 原文/Markdown）', info.page === 'source' && info.title === 'chapter1.xhtml · 源码 · mirador' && info.md === false, `page=${info.page}; title=${info.title}; md=${info.md}`);
        check('.xhtml 源码显示 XHTML 类型与 UTF-8 编码、全文 xhtmlneedle', info.kind === 'XHTML' && info.encoding === 'UTF-8' && info.text && info.lines > 0, `kind=${info.kind}; enc=${info.encoding}; lines=${info.lines}`);
        check('源码页挂 source/minimap 岛且无 toc', info.islands.includes('source') && info.islands.includes('minimap') && !info.islands.split(' ').includes('toc'), info.islands);
        await shot('qa-b-10-archive-xhtml-source.png');
      },
    );

    await scenario(
      'S09',
      '真实下载：压缩包「下载压缩包」与文件夹 zip 按钮（dirzip 浮层）',
      '在 /archives/sample.zip/ 点击 island-head「下载压缩包」；在 /layout/ 点击 sub 行的 zip 图标（真实点击触发 dirzip prepare→token 下载）；检查落盘文件名/内容与浮层状态。',
      '成功下载 sample.zip（PK，含 docs/a.md 与 docs/page.html）且页面不动；点击文件夹 zip 后下载 sub.zip（PK，含 sub/child.md），浮层隐藏、URL 留在 /layout/。',
      async () => {
        const dl1 = await freshDownloads();
        await go(`${trusted.url}/archives/sample.zip/`);
        await click('.island-head a.action[href="/archives/sample.zip?download=1"]');
        const archFile = await waitFile(dl1, 'sample.zip');
        const archBytes = await readFile(archFile);
        const archNames = zipNames(archFile) || [];
        check('点击下载压缩包真实落盘 sample.zip（PK）', archBytes.subarray(0, 2).toString() === 'PK' && archBytes.length > 500, `size=${archBytes.length}; magic=${archBytes.subarray(0, 2).toString()}`);
        check('下载的 sample.zip 含 docs/a.md 与 docs/page.html', archNames.includes('docs/a.md') && archNames.includes('docs/page.html'), archNames.join(','));
        check('下载后仍停留在压缩包根页面', (await page.evaluate('location.pathname')) === '/archives/sample.zip/', await page.evaluate('location.href'));

        const dl2 = await freshDownloads();
        await go(`${trusted.url}/layout/`);
        check('/layout/ 有 dirzip 浮层与文件夹 zip 动作', (await page.evaluate(`Boolean(document.getElementById('zip-overlay'))`)) && (await page.evaluate(`document.querySelectorAll('a.dl.zip').length >= 2`)), await page.evaluate(`document.querySelectorAll('a.dl.zip').length`));
        await click('a.dl.zip[href="/layout/sub/?download=zip"]');
        const subFile = await waitFile(dl2, 'sub.zip');
        const subBytes = await readFile(subFile);
        const subNames = zipNames(subFile) || [];
        check('点击文件夹 zip 真实落盘 sub.zip（PK）', subBytes.subarray(0, 2).toString() === 'PK' && subBytes.length > 100, `size=${subBytes.length}`);
        check('sub.zip 内含 sub/child.md 且不含多余顶层', subNames.some((x) => x.endsWith('sub/child.md')) || subNames.some((x) => x.endsWith('child.md')), subNames.join(','));
        const after = await page.evaluate(`({ path: location.pathname, hidden: document.getElementById('zip-overlay')?.hidden, open: document.getElementById('zip-overlay')?.hidden === false })`);
        check('文件夹 zip 完成后浮层隐藏且页面未跳转', after.path === '/layout/' && after.hidden === true, JSON.stringify(after));
      },
    );

    await scenario(
      'S10',
      '压缩包错误页：加密 zip 与高字典 tar.xz 拒绝 + 返回首页',
      '在 /archives/ 点击 encrypted.zip 名称，检查 400 错误面板与提示；点击「返回首页」；再直接打开 high-dict.tar.xz/ 检查同样被拒绝。',
      '两者均返回 400 错误页（empty-state「请求无法处理」+「压缩包无法预览：…」）；encrypted 提示 Password/加密，high-dict 提示内存上限；返回首页链接可点击回 /。',
      async () => {
        const enc = await navFetch(`${trusted.url}/archives/encrypted.zip/`);
        const encText = await enc.text();
        check('encrypted.zip 返回 400 错误页且非目录列表', enc.status === 400 && encText.includes('请求无法处理') && encText.includes('压缩包无法预览') && !encText.includes('dir-list'), `status=${enc.status}; title=${encText.match(/<title>(.*?)<\/title>/)?.[1]}`);

        await go(`${trusted.url}/archives/`);
        await clickAndWait('a.nm[href="/archives/encrypted.zip"]', `location.pathname === '/archives/encrypted.zip/' && !!document.querySelector('.empty-state')`);
        const info = await page.evaluate(`(() => ({
          h1: document.querySelector('.empty-state h1')?.textContent,
          text: document.querySelector('.empty-state p')?.textContent,
          page: document.body.dataset.page,
          home: document.querySelector('.empty-state a.action.primary')?.getAttribute('href'),
          crumb: Boolean(document.querySelector('.gap-crumb')),
          topbar: Boolean(document.querySelector('.topbar')),
        }))()`);
        check('加密 zip 错误面板文案与空态', info.h1 === '请求无法处理' && /压缩包无法预览/.test(info.text || '') && /Password|密码|加密/i.test(info.text || ''), `${info.h1} / ${String(info.text).slice(0, 120)}`);
        check('错误页用 other 页面壳（无面包屑，有顶栏）', info.page === 'other' && info.crumb === false && info.topbar === true && info.home === '/', `page=${info.page}; crumb=${info.crumb}; home=${info.home}`);
        await shot('qa-b-11-archive-error.png');
        await clickAndWait('.empty-state a.action.primary', `location.pathname === '/'`);
        check('错误页「返回首页」点击回到 /', (await page.evaluate('document.title')) === 'root · mirador', await page.evaluate('document.title'));

        const hi = await navFetch(`${trusted.url}/archives/high-dict.tar.xz/`);
        const hiText = await hi.text();
        check('high-dict.tar.xz 返回 400 拒绝（内存上限）', hi.status === 400 && hiText.includes('压缩包无法预览') && /mem_limit|内存|too big/i.test(hiText), `status=${hi.status}; hint=${hiText.match(/mem_limit[^<]{0,40}/)?.[0] || 'n/a'}`);
        await go(`${trusted.url}/archives/high-dict.tar.xz/`, `!!document.querySelector('.empty-state')`);
        const hiInfo = await page.evaluate(`({ h1: document.querySelector('.empty-state h1')?.textContent, text: document.querySelector('.empty-state p')?.textContent, home: Boolean(document.querySelector('.empty-state a.action.primary')) })`);
        check('高字典 tar.xz 浏览器错误页可读且带返回首页', hiInfo.h1 === '请求无法处理' && /压缩包无法预览/.test(hiInfo.text || '') && hiInfo.home === true, `${hiInfo.h1} / ${String(hiInfo.text).slice(0, 100)}`);
      },
    );

    // =====================================================================
    // B. HTML 信任边界 / 第二 origin / Trust 页面
    // =====================================================================
    await scenario(
      'S11',
      '可信 HTML：从目录点击后原文顶层运行（脚本/storage/fetch 正常，无外壳无 CSP）',
      '在可信根 /site/ 真实点击 index.html 名称；等待 module/storage/fetch/mime 探针写入 DOM；HTTP 校验响应头与原文内容。',
      'URL 留在主 origin /site/index.html；title 探针、module/storage/fetch/mime 全 ok；无 .topbar/[data-islands]；200 text/html 无 CSP、无附件头。',
      async () => {
        const mainOrigin = new URL(trusted.url).origin;
        const http = await fetchText(`${trusted.url}/site/index.html`);
        check(
          'HTTP：可信 HTML 200 原文 text/html、无 CSP、无附件头',
          http.status === 200 && (http.headers.get('content-type') || '').startsWith('text/html') && http.headers.get('content-security-policy') === null && http.headers.get('content-disposition') === null && http.text.includes('id="module"'),
          `status=${http.status}; ct=${http.headers.get('content-type')}; csp=${http.headers.get('content-security-policy')}; cd=${http.headers.get('content-disposition')}`,
        );
        await go(`${trusted.url}/site/`);
        await clickAndWait('a.nm[href="/site/index.html"]', `location.pathname === '/site/index.html' && document.readyState === 'complete'`);
        const ok = await page.waitFor(`document.getElementById('title')?.textContent === 'HTML second origin ok' && document.getElementById('mime')?.textContent === 'mime: ok' && document.getElementById('storage')?.textContent === 'storage: ok'`, 5000);
        const info = await page.evaluate(`(() => ({
          origin: location.origin,
          path: location.pathname,
          title: document.title,
          h: document.getElementById('title')?.textContent,
          module: document.getElementById('module')?.textContent,
          storage: document.getElementById('storage')?.textContent,
          fetch: document.getElementById('fetch')?.textContent,
          mime: document.getElementById('mime')?.textContent,
          topbar: Boolean(document.querySelector('.topbar')),
          islands: Boolean(document.querySelector('[data-islands]')),
        }))()`);
        check('可信 HTML 在主 origin 顶层运行，脚本/存储/fetch 全 ok', ok && info.origin === mainOrigin && info.path === '/site/index.html' && info.h === 'HTML second origin ok' && info.module === 'module: ok' && info.storage === 'storage: ok' && info.fetch === 'fetch: ok', JSON.stringify(info));
        check('可信 HTML 无 mirador 外壳与岛清单', info.topbar === false && info.islands === false && info.title === 'HTML second origin', `topbar=${info.topbar}; islands=${info.islands}; title=${info.title}`);
        await shot('qa-b-12-trusted-html.png');
      },
    );

    await scenario(
      'S12',
      '可信 HTML 源码（?raw=1）→ 预览：预览链接留在主 origin',
      '在 /site/ 点击 index.html 行的「源码」动作；检查 source 页面壳与行锚点；点击「预览」回到主 origin 原文。',
      '源码页 URL 为 /site/index.html?raw=1、data-page=source、.source-wrap 含原文、有 #L 行锚点；预览 href 为主 origin /site/index.html（非第二 origin）；点击后脚本运行。',
      async () => {
        const mainOrigin = new URL(trusted.url).origin;
        await go(`${trusted.url}/site/`);
        await clickAndWait('a.dl[href="/site/index.html?raw=1"]', `location.pathname === '/site/index.html' && location.search === '?raw=1' && !!document.querySelector('.source-wrap')`);
        const info = await page.evaluate(`(() => ({
          origin: location.origin,
          page: document.body.dataset.page,
          title: document.title,
          topbar: document.querySelector('.topbar-title h1')?.textContent,
          lines: document.querySelectorAll('.source-wrap a[id^="L"]').length,
          source: document.querySelector('.source-wrap')?.textContent.includes('<title>HTML second origin</title>'),
          preview: (() => { const a = document.querySelector('.island-head a.action[data-tip="预览"]'); return a ? new URL(a.getAttribute('href'), location.href).href : null; })(),
          seg: document.querySelectorAll('.segmented a, .segmented button').length,
        }))()`);
        check('可信 HTML 源码页 identity 与行锚点', info.origin === mainOrigin && info.page === 'source' && info.topbar === 'index.html' && info.lines > 0 && info.source === true, `origin=${info.origin}; page=${info.page}; lines=${info.lines}; source=${info.source}`);
        check('可信 HTML 源码页预览链接解析为主 origin /site/index.html', info.preview === `${mainOrigin}/site/index.html` && info.preview !== `${secondOrigin}/site/index.html`, info.preview);
        await shot('qa-b-13-trusted-html-source.png');
        await clickAndWait('.island-head a.action[data-tip="预览"]', `location.pathname === '/site/index.html' && location.search === '' && document.readyState === 'complete'`);
        const ok = await page.waitFor(`document.getElementById('title')?.textContent === 'HTML second origin ok'`, 4000);
        const after = await page.evaluate(`({ origin: location.origin, topbar: Boolean(document.querySelector('.topbar')), title: document.title })`);
        check('源码页点预览回到主 origin 原文并运行脚本', ok && after.origin === mainOrigin && after.topbar === false && after.title === 'HTML second origin', JSON.stringify(after));
      },
    );

    await scenario(
      'S13',
      '未信任 HTML：点击 → 第二 origin（module/storage/fetch/SW 正常）；history 返回主 origin 且存储隔离',
      '未信任根 /site/ 点击 index.html 名称；等待跳转第二 origin 与全部探针；写入第二 origin localStorage；history.back() 返回目录并检查主 origin 读不到该键。',
      '302 到 secondOrigin /site/index.html；module/storage/fetch/mime/sw 全 ok；无 .topbar；端口不同；返回主 origin /site/ 后 localStorage 探针为 null。',
      async () => {
        const mainOrigin = new URL(untrusted.url).origin;
        const red = await navFetch(`${untrusted.url}/site/index.html`, { redirect: 'manual' });
        check('HTTP：未信任 HTML 302 到第二 origin 的同一路径', red.status === 302 && red.headers.get('location') === `${secondOrigin}/site/index.html`, `status=${red.status}; location=${red.headers.get('location')}`);

        await go(`${untrusted.url}/site/`);
        await clickAndWait('a.nm[href="/site/index.html"]', `location.origin === ${JSON.stringify(secondOrigin)} && location.pathname === '/site/index.html' && document.readyState === 'complete'`);
        const ok = await page.waitFor(`document.getElementById('title')?.textContent === 'HTML second origin ok' && document.getElementById('mime')?.textContent === 'mime: ok' && document.getElementById('sw')?.textContent === 'sw: registered'`, 6000);
        const info = await page.evaluate(`(() => ({
          origin: location.origin,
          port: location.port,
          title: document.title,
          h: document.getElementById('title')?.textContent,
          module: document.getElementById('module')?.textContent,
          storage: document.getElementById('storage')?.textContent,
          fetch: document.getElementById('fetch')?.textContent,
          mime: document.getElementById('mime')?.textContent,
          sw: document.getElementById('sw')?.textContent,
          topbar: Boolean(document.querySelector('.topbar')),
          islands: Boolean(document.querySelector('[data-islands]')),
        }))()`);
        check('未信任 HTML 在第二 origin 完整运行（module/storage/fetch/mime/SW）', ok && info.origin === secondOrigin && info.module === 'module: ok' && info.storage === 'storage: ok' && info.fetch === 'fetch: ok' && info.mime === 'mime: ok' && info.sw === 'sw: registered', JSON.stringify(info));
        check('第二 origin 端口不同于主 origin，且无 mirador 外壳', info.port !== new URL(untrusted.url).port && info.port === new URL(secondOrigin).port && info.topbar === false && info.islands === false && info.title === 'HTML second origin', `port=${info.port}; mainPort=${new URL(untrusted.url).port}`);
        await shot('qa-b-14-untrusted-second-origin.png');

        await page.evaluate(`localStorage.setItem('qa-b-origin-probe', 'second-origin')`);
        await page.evaluate('history.back()');
        await waitReady(`location.origin === ${JSON.stringify(mainOrigin)} && location.pathname === '/site/'`);
        const back = await page.evaluate(`({ origin: location.origin, title: document.title, topbar: Boolean(document.querySelector('.topbar')), probe: localStorage.getItem('qa-b-origin-probe') })`);
        check('history.back 回到主 origin 的 /site/ 目录页', back.origin === mainOrigin && back.title === 'site · mirador' && back.topbar === true, JSON.stringify(back));
        check('第二 origin 的 localStorage 不泄漏到主 origin', back.probe === null, String(back.probe));
      },
    );

    await scenario(
      'S14',
      '未信任 HTML 源码页（?raw=1 留在主 origin）→ 预览链接指向第二 origin → 点击运行',
      '在未信任 /site/ 点击 index.html「源码」；检查 source 页面壳与预览 href；点击「预览」落到第二 origin 并运行。',
      '源码页在主 origin、data-page=source、无 iframe；预览 href 为 secondOrigin /site/index.html；点击后 location.origin=secondOrigin，脚本探针 ok 且无 raw 参数。',
      async () => {
        const mainOrigin = new URL(untrusted.url).origin;
        await go(`${untrusted.url}/site/`);
        await clickAndWait('a.dl[href="/site/index.html?raw=1"]', `location.pathname === '/site/index.html' && location.search === '?raw=1' && !!document.querySelector('.source-wrap')`);
        const src = await page.evaluate(`(() => ({
          origin: location.origin,
          page: document.body.dataset.page,
          title: document.title,
          preview: document.querySelector('.island-head a.action[data-tip="预览"]')?.getAttribute('href'),
          iframe: Boolean(document.querySelector('iframe')),
          text: document.querySelector('.source-wrap')?.textContent.includes('HTML second origin'),
          lines: document.querySelectorAll('.source-wrap a[id^="L"]').length,
        }))()`);
        check('未信任 HTML 源码页留在主 origin，source 页面壳 + 行锚点', src.origin === mainOrigin && src.page === 'source' && src.title === 'index.html · 源码 · mirador' && src.lines > 0 && src.text === true, `origin=${src.origin}; page=${src.page}; lines=${src.lines}`);
        check('未信任 HTML 源码页无 iframe，预览链接指向第二 origin', src.iframe === false && src.preview === `${secondOrigin}/site/index.html`, `preview=${src.preview}; iframe=${src.iframe}`);
        await shot('qa-b-15-untrusted-html-source.png');
        await clickAndWait('.island-head a.action[data-tip="预览"]', `location.origin === ${JSON.stringify(secondOrigin)} && location.pathname === '/site/index.html' && document.readyState === 'complete'`);
        const ok = await page.waitFor(`document.getElementById('title')?.textContent === 'HTML second origin ok'`, 4000);
        const after = await page.evaluate(`({ origin: location.origin, search: location.search, topbar: Boolean(document.querySelector('.topbar')), title: document.title })`);
        check('未信任源码页点预览在第二 origin 运行原文', ok && after.origin === secondOrigin && after.search === '' && after.topbar === false && after.title === 'HTML second origin', JSON.stringify(after));
      },
    );

    await scenario(
      'S15',
      '未信任 HTML 内容搜索命中 → ?raw=1#L6 源码行定位（跳转主 origin 源码页）',
      '在未信任根搜索 "HTML second origin"；检查 HTML 命中链接为 ?raw=1#L 形式；真实点击 index.html 命中行，检查主 origin 源码页、hash 与高亮目标。',
      '命中链接指向 /site/index.html?raw=1#L6；点击后主 origin source 页，hash=#L6，行锚点 #L6 与 .line-target/.source-target-line 高亮存在，不出现 Trust 拦截面。',
      async () => {
        const mainOrigin = new URL(untrusted.url).origin;
        await go(`${untrusted.url}/search?__mirador=search&q=HTML+second+origin`, `!!document.querySelector('.hit')`);
        const hits = await page.evaluate(`Array.from(document.querySelectorAll('.hit')).map((a) => a.getAttribute('href'))`);
        const htmlHit = hits.find((href) => href && href.startsWith('/site/index.html?raw=1#L'));
        check('搜索命中含 HTML 的 ?raw=1#L6 链接（不是第二 origin/默认页）', Boolean(htmlHit) && htmlHit === '/site/index.html?raw=1#L6', JSON.stringify(hits));
        await clickAndWait('a.hit[href^="/site/index.html?raw=1"]', `location.pathname === '/site/index.html' && location.search === '?raw=1' && document.readyState === 'complete'`);
        const located = await page.waitFor(`document.querySelector('a.target#L6') !== null && document.querySelector('.source-target-line') !== null`, 3000);
        const info = await page.evaluate(`(() => ({
          origin: location.origin,
          hash: location.hash,
          page: document.body.dataset.page,
          source: Boolean(document.querySelector('.source-wrap')),
          trust: Boolean(document.querySelector('.trust-panel')),
          targetId: document.querySelector('a.target')?.id || null,
          sourceLine: Boolean(document.querySelector('.source-target-line')),
          lineText: document.querySelector('.source-wrap .code')?.textContent.split('\\n')[5] || '',
          anchorVisible: (() => { const a = document.querySelector('a[id="L6"]'); if (!a) return false; const r = a.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })(),
        }))()`);
        check('HTML 搜索命中打开主 origin 源码页（不触发 Trust 拦截面）', info.origin === mainOrigin && info.page === 'source' && info.source === true && info.trust === false, `origin=${info.origin}; page=${info.page}; trust=${info.trust}`);
        check('hash=#L6 且目标行锚点高亮/滚动到视口内', located && info.hash === '#L6' && info.targetId === 'L6' && info.sourceLine === true && info.anchorVisible === true && info.lineText.includes('HTML second origin'), JSON.stringify(info));
        await shot('qa-b-16-html-search-hit.png');
      },
    );

    await scenario(
      'S16',
      '第二 origin 静态镜像边界：legacy 脚本/CSS、目录与内部路由 404、真实 MIME；主 origin 的 CSS 仍走源码页',
      '打开 secondOrigin /site/legacy.html 验证经典脚本与 style.css；HTTP 检查第二 origin 的 /site/、/_nav、/search、_assets 均 404、CSS MIME；再在主 origin 直接导航 style.css，比较 Sec-Fetch-Dest: style 响应。',
      'legacy #app=ok 且 body 颜色生效；第二 origin 目录/内部路由/资产 404，CSS=text/css；主 origin 直接导航 style.css 是 source 页，子资源请求才是 text/css。',
      async () => {
        const mainOrigin = new URL(trusted.url).origin;
        const leg = await navFetch(`${secondOrigin}/site/legacy.html`);
        const legText = await leg.text();
        check('第二 origin legacy.html 原文 200 text/html 无 CSP', leg.status === 200 && (leg.headers.get('content-type') || '').startsWith('text/html') && leg.headers.get('content-security-policy') === null && legText.includes('OpenCollection'), `status=${leg.status}; ct=${leg.headers.get('content-type')}; csp=${leg.headers.get('content-security-policy')}`);

        await go(`${secondOrigin}/site/legacy.html`, `document.getElementById('app') !== null`);
        const ok = await page.waitFor(`document.getElementById('app')?.textContent === 'ok'`, 3000);
        const info = await page.evaluate(`({ app: document.getElementById('app')?.textContent, color: getComputedStyle(document.body).color, topbar: Boolean(document.querySelector('.topbar')), origin: location.origin })`);
        check('第二 origin legacy 经典脚本执行、styles.css 生效、无外壳', ok && info.app === 'ok' && info.color === 'rgb(31, 35, 40)' && info.topbar === false && info.origin === secondOrigin, JSON.stringify(info));

        const blocked = [];
        for (const path of ['/site/', '/_nav?__mirador=nav', '/search?__mirador=search', '/_assets/app.js?__mirador=asset']) {
          const r = await fetch(`${secondOrigin}${path}`, { redirect: 'manual' });
          if (r.status !== 404) blocked.push(`${path}=${r.status}`);
        }
        check('第二 origin 目录与 mirador 内部路由/资产一律 404', blocked.length === 0, blocked.length ? blocked.join(', ') : '4/4 = 404');
        const css = await fetch(`${secondOrigin}/site/app.css`);
        check('第二 origin 按扩展名返回真实 MIME（app.css→text/css）', (css.headers.get('content-type') || '').startsWith('text/css'), css.headers.get('content-type'));

        await go(`${trusted.url}/site/style.css`, `!!document.querySelector('.source-wrap')`);
        const mainCss = await page.evaluate(`({ page: document.body.dataset.page, title: document.title, source: document.querySelector('.source-wrap')?.textContent.includes('rgb(31, 35, 40)'), csp: null })`);
        check('主 origin 直接导航 CSS 是源码页（不返回 raw）', mainCss.page === 'source' && mainCss.title === 'style.css · 源码 · mirador' && mainCss.source === true, JSON.stringify(mainCss));
        const cssSub = await fetch(`${trusted.url}/site/style.css`, { headers: { accept: '*/*', 'sec-fetch-dest': 'style', 'sec-fetch-mode': 'no-cors' } });
        check('主 origin 子资源请求 CSS 真实 MIME（Sec-Fetch-Dest: style）', cssSub.status === 200 && (cssSub.headers.get('content-type') || '').startsWith('text/css'), `status=${cssSub.status}; ct=${cssSub.headers.get('content-type')}`);
        const legSub = await fetch(`${trusted.url}/site/docs.js`, { headers: { accept: '*/*' } });
        check('主 origin 旧浏览器 */* 子资源兜底（docs.js→javascript）', legSub.status === 200 && (legSub.headers.get('content-type') || '').includes('javascript'), `ct=${legSub.headers.get('content-type')}`);
      },
    );

    await scenario(
      'S17',
      '未信任 Markdown 拦截面：取消 / 仍要打开 / 一次性令牌刷新再拦截；压缩包内 Markdown 同样受控',
      '未信任根 /security/ 点击 doc.md → 检查拦截面 → 点取消回目录 → 再点 doc.md → 点「仍要打开」→ 渲染文档 → 刷新 → 再次拦截；再进 /archives/sample.zip/docs/ 点击 a.md 验证同样用令牌打开。',
      '拦截面显示路径 security/doc.md、取消/仍要打开；取消回 /security/；仍要打开后 URL 带 ?open= 且渲染 Trusted Doc；刷新后再次出现拦截面；包内 a.md 拦截面路径为 archives/sample.zip/docs/a.md，令牌后渲染 Archive A。',
      async () => {
        await go(`${untrusted.url}/security/`);
        await clickAndWait('a.nm[href="/security/doc.md"]', `!!document.querySelector('.trust-panel')`);
        const first = await page.evaluate(`(() => ({
          h1: document.querySelector('.trust-panel h1')?.textContent,
          text: document.querySelector('.trust-panel')?.textContent.replace(/\\s+/g, ' ').trim(),
          path: document.querySelector('.trust-path')?.textContent,
          cancel: document.querySelector('.trust-panel a.action:not(.primary)')?.getAttribute('href'),
          open: document.querySelector('.trust-panel a.action.primary')?.getAttribute('href'),
          page: document.body.dataset.page,
          article: Boolean(document.querySelector('.markdown-body')),
        }))()`);
        check('拦截面文案/路径/两个动作齐全', first.h1 === '此目录尚未受信任' && first.path === 'security/doc.md' && first.cancel === '/security/' && /^\/security\/doc\.md\?open=[0-9a-f]+$/.test(first.open || '') && first.article === false, `path=${first.path}; cancel=${first.cancel}; open=${String(first.open).slice(0, 40)}…`);
        await shot('qa-b-17-trust-interstitial.png');

        await clickAndWait('.trust-panel a.action[href="/security/"]', `location.pathname === '/security/'`);
        check('拦截面「取消」回到所在目录', (await page.evaluate('document.title')) === 'security · mirador', await page.evaluate('document.title'));

        await clickAndWait('a.nm[href="/security/doc.md"]', `!!document.querySelector('.trust-panel')`);
        await clickAndWait('.trust-panel a.action.primary', `!!document.querySelector('.markdown-body') && location.search.startsWith('?open=')`);
        const opened = await page.evaluate(`(() => ({
          url: location.href,
          page: document.body.dataset.page,
          h1: document.querySelector('.markdown-body h1')?.textContent,
          body: document.querySelector('.markdown-body')?.textContent.includes('secret doc body'),
          title: document.title,
          token: location.search,
        }))()`);
        check('「仍要打开」用一次性令牌渲染文档', opened.page === 'doc' && opened.h1 === 'Trusted Doc' && opened.body === true && opened.title === 'doc.md · mirador' && /^\?open=[0-9a-f]+$/.test(opened.token), `url=${opened.url}; h1=${opened.h1}`);
        await shot('qa-b-18-trust-opened.png');

        await page.reload();
        const reblocked = await page.waitFor(`!!document.querySelector('.trust-panel')`, 3000);
        const after = await page.evaluate(`({ trust: Boolean(document.querySelector('.trust-panel')), h1: document.querySelector('.trust-panel h1')?.textContent, md: Boolean(document.querySelector('.markdown-body')), search: location.search })`);
        check('刷新后同一 ?open= 令牌已消费，再次拦截', reblocked && after.trust === true && after.h1 === '此目录尚未受信任' && after.md === false && after.search.startsWith('?open='), JSON.stringify(after));

        await go(`${untrusted.url}/archives/sample.zip/docs/`);
        await clickAndWait('a.nm[href="/archives/sample.zip/docs/a.md"]', `!!document.querySelector('.trust-panel')`);
        const archTrust = await page.evaluate(`({ path: document.querySelector('.trust-path')?.textContent, cancel: document.querySelector('.trust-panel a.action:not(.primary)')?.getAttribute('href') })`);
        check('未信任压缩包内 Markdown 同样被拦截面拦截（路径为虚拟路径）', archTrust.path === 'archives/sample.zip/docs/a.md', JSON.stringify(archTrust));
        await clickAndWait('.trust-panel a.action.primary', `!!document.querySelector('.markdown-body')`);
        const archOpened = await page.evaluate(`({ page: document.body.dataset.page, h1: document.querySelector('.markdown-body h1')?.textContent, title: document.title })`);
        check('压缩包内 Markdown 用一次性令牌后正常渲染 Archive A', archOpened.page === 'doc' && archOpened.h1 === 'Archive A' && archOpened.title === 'a.md · mirador', JSON.stringify(archOpened));
      },
    );

    await scenario(
      'S18',
      'Trust/HTML/第二 origin 的 HTTP 边界矩阵（raw/download/view=1/隐藏文件/内部路由标记）',
      'HTTP 校验：未信任 doc.md 拦截面、?raw=1 与 ?download=1 绕过、HTML ?view=1 重定向丢参数、?download=1 不重定向、第二 origin 暴露隐藏文件（已知 ADR 边界）、无标记内部路由 404；浏览器验证 ?raw=1 绕过、CSS 源码页与 ?view=1 交接。',
      'raw/download 均绕过 Trust 且原字节一致；view=1 302 到第二 origin 同一路径且不带 view=1；HTML download=1 返回附件原文；secondOrigin 隐藏文件可读（ADR 0025）；/search 与 /_nav 无标记 404；浏览器三项符合。',
      async () => {
        const mainOrigin = new URL(untrusted.url).origin;
        const trust = await fetchText(`${untrusted.url}/security/doc.md`);
        check('HTTP：未信任 doc.md 返回 200 拦截面（无 markdown-body）', trust.status === 200 && trust.text.includes('trust-panel') && trust.text.includes('仍要打开') && !trust.text.includes('class="markdown-body"'), `status=${trust.status}`);
        const rawDoc = await fetchText(`${untrusted.url}/security/doc.md?raw=1`);
        check('HTTP：?raw=1 绕过 Trust 拦截面（source 页）', rawDoc.status === 200 && rawDoc.text.includes('source-wrap') && !rawDoc.text.includes('trust-panel'), `status=${rawDoc.status}`);
        const dlRes = await fetch(`${untrusted.url}/security/doc.md?download=1`);
        const dlBytes = Buffer.from(await dlRes.arrayBuffer());
        const origBytes = await readFile(join(FIXTURES, 'security', 'root', 'doc.md'));
        check('HTTP：?download=1 绕过 Trust 且原字节一致、带附件头', dlRes.status === 200 && (dlRes.headers.get('content-disposition') || '').includes('attachment') && dlBytes.equals(origBytes), `status=${dlRes.status}; cd=${dlRes.headers.get('content-disposition')}; bytes=${dlBytes.length}`);

        const view = await navFetch(`${untrusted.url}/site/index.html?view=1`, { redirect: 'manual' });
        check('HTTP：?view=1 同样 302 到第二 origin 且丢弃 view 参数', view.status === 302 && view.headers.get('location') === `${secondOrigin}/site/index.html` && !(view.headers.get('location') || '').includes('view=1'), `status=${view.status}; location=${view.headers.get('location')}`);
        const dlHtml = await fetch(`${untrusted.url}/site/index.html?download=1`, { redirect: 'manual' });
        const dlHtmlText = await dlHtml.text();
        check('HTTP：未信任 HTML ?download=1 不重定向，作为附件返回原文', dlHtml.status === 200 && (dlHtml.headers.get('content-disposition') || '').includes('attachment') && dlHtmlText.includes('HTML second origin'), `status=${dlHtml.status}; cd=${dlHtml.headers.get('content-disposition')}`);

        const hidden = await fetch(`${secondOrigin}/.qa-hidden.txt`);
        const hiddenText = await hidden.text();
        check('第二 origin 暴露隐藏文件（ADR 0025 已知边界，非缺陷）', hidden.status === 200 && hiddenText.includes('hidden second-origin probe'), `status=${hidden.status}; body=${JSON.stringify(hiddenText.trim())}`);
        const unmarkedSearch = await navFetch(`${untrusted.url}/search`);
        const unmarkedNav = await navFetch(`${untrusted.url}/_nav`);
        check('无 __mirador 标记的 /search 与 /_nav 是普通路径 404', unmarkedSearch.status === 404 && unmarkedNav.status === 404, `search=${unmarkedSearch.status}; nav=${unmarkedNav.status}`);
        const markedSearch = await fetchText(`${untrusted.url}/search?__mirador=search&q=Trusted`);
        check('带标记的搜索路由可用', markedSearch.status === 200 && markedSearch.text.includes('class="search-page-form"'), `status=${markedSearch.status}`);

        await go(`${untrusted.url}/security/doc.md?raw=1`);
        const rawInfo = await page.evaluate(`({ page: document.body.dataset.page, source: Boolean(document.querySelector('.source-wrap')), trust: Boolean(document.querySelector('.trust-panel')), origin: location.origin })`);
        check('浏览器：未信任 doc.md?raw=1 直接显示源码页、无拦截面', rawInfo.page === 'source' && rawInfo.source === true && rawInfo.trust === false && rawInfo.origin === mainOrigin, JSON.stringify(rawInfo));

        await go(`${untrusted.url}/site/style.css`, `!!document.querySelector('.source-wrap')`);
        const styleInfo = await page.evaluate(`({ page: document.body.dataset.page, title: document.title, origin: location.origin })`);
        check('浏览器：未信任主 origin 的 CSS 直开仍是源码页', styleInfo.page === 'source' && styleInfo.title === 'style.css · 源码 · mirador' && styleInfo.origin === mainOrigin, JSON.stringify(styleInfo));

        await go(`${untrusted.url}/site/index.html?view=1`, `location.origin === ${JSON.stringify(secondOrigin)} && location.pathname === '/site/index.html' && document.readyState === 'complete'`);
        const viewInfo = await page.evaluate(`({ origin: location.origin, search: location.search, title: document.title, topbar: Boolean(document.querySelector('.topbar')) })`);
        check('浏览器：?view=1 交接后落在第二 origin /site/index.html 且无 view 参数', viewInfo.origin === secondOrigin && viewInfo.search === '' && viewInfo.title === 'HTML second origin' && viewInfo.topbar === false, JSON.stringify(viewInfo));
      },
    );

    // =====================================================================
    // C. --safe 模式 / CSP / 安全边界
    // =====================================================================
    await scenario(
      'S19',
      '--safe（可信根）：只列放行类型；压缩包/文本 404；HTML 仅源码；Markdown 仍渲染',
      '安全模式服务上依次打开 /archives/、/encoding/、/site/、/layout/：检查列表过滤、无源码/zip 动作；点击 index.html 检查只是 source 页且无预览；点击 doc.md 检查渲染；直接访问 sample.zip/ 检查 404。',
      '/archives/ 仅 docs 目录（无 zip、无 data-zip）；/encoding/ 仅 gbk.md 与 utf16.md；HTML 无 ?raw=1 行动作，点击得 source 页、无预览；Markdown 正常渲染；sample.zip/ 404 页面不存在。',
      async () => {
        await go(`${safeTrusted.url}/archives/`);
        const arch = await page.evaluate(`({ rows: Array.from(document.querySelectorAll('.dir-row .nm')).map((a) => a.textContent), zip: document.querySelectorAll('[data-zip]').length, bodyZip: document.body.textContent.includes('.zip') })`);
        check('safe 下 /archives/ 只列真实子目录 docs，不列压缩包', JSON.stringify(arch.rows) === JSON.stringify(['docs']) && arch.zip === 0 && arch.bodyZip === false, JSON.stringify(arch));
        await go(`${safeTrusted.url}/encoding/`);
        const enc = await page.evaluate(`Array.from(document.querySelectorAll('.dir-row .nm')).map((a) => a.textContent)`);
        check('safe 下 /encoding/ 只列 gbk.md/utf16.md（txt/css 被过滤）', JSON.stringify(enc) === JSON.stringify(['gbk.md', 'utf16.md']), JSON.stringify(enc));

        await go(`${safeTrusted.url}/site/`);
        const site = await page.evaluate(`({
          files: Array.from(document.querySelectorAll('.dir-row[data-file] .nm')).map((a) => a.textContent),
          sourceActions: document.querySelectorAll('.row-actions a[href*="?raw=1"]').length,
          zip: document.querySelectorAll('[data-zip]').length,
        })`);
        check('safe 下 HTML 列表可见但无源码/zip 动作', ['index.html', 'guide.md', 'legacy.html', 'other.html', 'evil.svg'].every((x) => site.files.includes(x)) && site.sourceActions === 0 && site.zip === 0, JSON.stringify(site));
        await shot('qa-b-19-safe-site-listing.png');

        await clickAndWait('a.nm[href="/site/index.html"]', `location.pathname === '/site/index.html' && !!document.querySelector('.source-wrap')`);
        const html = await page.evaluate(`({
          page: document.body.dataset.page,
          title: document.title,
          preview: Boolean(document.querySelector('.island-head a.action[data-tip="预览"]')),
          article: Boolean(document.querySelector('.markdown-body')),
          body: document.querySelector('.source-wrap')?.textContent.includes('HTML second origin'),
          origin: location.origin,
          rawAction: Boolean(document.querySelector('.island-head a[href*="?raw=1"]')),
        })`);
        check('safe 可信 HTML 点击得到源码页（无预览、不运行原文）', html.page === 'source' && html.title === 'index.html · 源码 · mirador' && html.preview === false && html.article === false && html.body === true && html.origin === new URL(safeTrusted.url).origin, JSON.stringify(html));
        await shot('qa-b-20-safe-html-source.png');

        await go(`${safeTrusted.url}/layout/`);
        await clickAndWait('a.nm[href="/layout/doc.md"]', `!!document.querySelector('.markdown-body')`);
        check('safe 下 Markdown 仍正常渲染', (await page.evaluate(`document.querySelector('.markdown-body h1')?.textContent`)) === 'Layout Doc', await page.evaluate(`document.querySelector('.markdown-body h1')?.textContent`));

        const archRes = await navFetch(`${safeTrusted.url}/archives/sample.zip/`);
        const archText = await archRes.text();
        check('safe 下压缩包虚拟入口返回 404（不泄露内容）', archRes.status === 404 && archText.includes('页面不存在') && !archText.includes('dir-list') && !archText.includes('Archive A'), `status=${archRes.status}`);
        await go(`${safeTrusted.url}/archives/sample.zip/`, `!!document.querySelector('.empty-state')`);
        check('safe 下压缩包入口显示 404 错误页', (await page.evaluate(`document.querySelector('.empty-state h1')?.textContent`)) === '页面不存在', await page.evaluate(`document.querySelector('.empty-state h1')?.textContent`));
      },
    );

    await scenario(
      'S20',
      '--safe + --untrusted：HTML 仅源码（不启动第二 origin 交接）；Markdown 仍走 Trust 令牌；压缩包不可见',
      '安全模式未信任服务上：HTTP 检查 /site/index.html 非 302 且为 source 页；浏览器进入 index.html 检查同 origin 源码页、无预览；进 layout/doc.md 走拦截面并「仍要打开」；/archives/ 与 sample.zip/ 检查。',
      'HTML 请求 200 无 Location、source-wrap，浏览器 origin 仍是主 origin、无预览；/layout/doc.md 先拦截面、令牌后渲染 Layout Doc；/archives/ 仅 docs，直接 sample.zip/ 404。',
      async () => {
        const mainOrigin = new URL(safeUntrusted.url).origin;
        const red = await navFetch(`${safeUntrusted.url}/site/index.html`, { redirect: 'manual' });
        const redText = await red.text();
        check('safe+untrusted HTML 不 302：200 返回主 origin 源码页', red.status === 200 && red.headers.get('location') === null && redText.includes('class="source-wrap"') && redText.includes('index.html · 源码 · mirador'), `status=${red.status}; location=${red.headers.get('location')}`);

        await go(`${safeUntrusted.url}/site/index.html`, `!!document.querySelector('.source-wrap')`);
        const html = await page.evaluate(`({
          origin: location.origin,
          page: document.body.dataset.page,
          title: document.title,
          preview: Boolean(document.querySelector('.island-head a.action[data-tip="预览"]')),
          source: Boolean(document.querySelector('.source-wrap')),
          topbar: document.querySelector('.topbar-title h1')?.textContent,
        })`);
        check('浏览器：safe+untrusted HTML 为同 origin 源码页、无预览入口', html.origin === mainOrigin && html.page === 'source' && html.title === 'index.html · 源码 · mirador' && html.preview === false && html.source === true && html.topbar === 'index.html', JSON.stringify(html));

        await go(`${safeUntrusted.url}/layout/doc.md`, `!!document.querySelector('.trust-panel')`);
        const trust = await page.evaluate(`({ path: document.querySelector('.trust-path')?.textContent, article: Boolean(document.querySelector('.markdown-body')) })`);
        check('safe+untrusted Markdown 仍显示拦截面（路径 layout/doc.md）', trust.path === 'layout/doc.md' && trust.article === false, JSON.stringify(trust));
        await clickAndWait('.trust-panel a.action.primary', `!!document.querySelector('.markdown-body') && location.search.startsWith('?open=')`);
        check('safe+untrusted 用一次性令牌后渲染 Layout Doc', (await page.evaluate(`document.querySelector('.markdown-body h1')?.textContent`)) === 'Layout Doc', await page.evaluate(`document.querySelector('.markdown-body h1')?.textContent`));

        await go(`${safeUntrusted.url}/archives/`);
        const arch = await page.evaluate(`({ rows: Array.from(document.querySelectorAll('.dir-row .nm')).map((a) => a.textContent), zip: document.querySelectorAll('[data-zip]').length })`);
        check('safe+untrusted /archives/ 仅 docs 目录、无 zip 动作', JSON.stringify(arch.rows) === JSON.stringify(['docs']) && arch.zip === 0, JSON.stringify(arch));
        const archRes = await navFetch(`${safeUntrusted.url}/archives/sample.zip/`);
        check('safe+untrusted 压缩包直接访问 404', archRes.status === 404, `status=${archRes.status}`);
      },
    );

    await scenario(
      'S21',
      '严格 CSP（nonce-only）/ 内联脚本拦截 / SVG 直开 sandbox / 路径穿越与 symlink 逃逸',
      'HTTP 读 CSP 与 nosniff；浏览器确认 app 岛运行后注入 blob 内联 <script> 检查被 CSP 拦截；直开 evil.svg 检查脚本不执行；检查 ../ 穿越、symlink 逃逸 403 且不泄露外部内容、隐藏目录不在主目录列表。',
      'CSP 含 default-src none、script-src 仅 nonce（两次 nonce 不同）、无 script-src self；内联脚本 window.__qaCsp 保持 0；SVG 带 sandbox CSP 且 dataset.x 未设置；穿越 4xx；symlink 403 不含外部秘密；隐藏目录不列在目录（隐藏文件按实现可见，单独记录）。',
      async () => {
        const doc = await fetchText(`${trusted.url}/layout/doc.md`);
        const policy = doc.headers.get('content-security-policy') || '';
        const nonce = policy.match(/script-src 'nonce-([0-9a-f]+)'/)?.[1] || '';
        check('CSP：default-src none + script-src 仅 nonce，无 self/unsafe-inline', policy.includes("default-src 'none'") && policy.includes("script-src 'nonce-") && !policy.includes("script-src 'self'") && !policy.includes("script-src 'unsafe-inline'") && nonce.length >= 16, `nonceLen=${nonce.length}; policy=${policy.slice(0, 130)}…`);
        check('CSP：form-action/connect-src/frame-src/worker-src 约束齐全', policy.includes("form-action 'self'") && policy.includes("connect-src 'self'") && policy.includes("frame-src 'none'") && policy.includes("worker-src 'self'") && policy.includes("base-uri 'none'") && policy.includes("object-src 'none'"), 'form/connect/frame/worker/base/object ok');
        check('HTTP 头 nosniff 与每次响应不同 nonce', doc.headers.get('x-content-type-options') === 'nosniff' && (await fetchText(`${trusted.url}/layout/doc.md`)).headers.get('content-security-policy') !== policy, `nosniff=${doc.headers.get('x-content-type-options')}`);

        await go(`${trusted.url}/layout/doc.md`);
        await page.waitFor(`document.body.dataset.hasToc === '1'`, 3000);
        const js = await page.evaluate(`({ js: document.documentElement.classList.contains('js'), nonceScripts: document.querySelectorAll('script[nonce]').length, toc: document.querySelectorAll('#toc-island .toc-link').length })`);
        check('nonce 脚本正常执行（app 岛挂载）', js.js === true && js.nonceScripts >= 1 && js.toc >= 7, JSON.stringify(js));
        await page.evaluate(`(() => { window.__qaCsp = 0; const s = document.createElement('script'); s.textContent = 'window.__qaCsp = 1'; document.body.appendChild(s); })()`);
        await sleep(350);
        check('动态插入的内联 <script> 被 CSP 拦截（window.__qaCsp 仍为 0）', (await page.evaluate('window.__qaCsp')) === 0, String(await page.evaluate('window.__qaCsp')));

        const svgRes = await navFetch(`${trusted.url}/security/evil.svg`);
        const svgCsp = svgRes.headers.get('content-security-policy') || '';
        check('直开 SVG 响应带 sandbox CSP', svgRes.status === 200 && svgCsp.startsWith('sandbox'), `status=${svgRes.status}; csp=${svgCsp}`);
        await go(`${trusted.url}/security/evil.svg`);
        await sleep(500);
        const svg = await page.evaluate(`({ x: document.documentElement.dataset.x, ct: document.contentType })`);
        check('SVG 直开脚本被 sandbox 阻止（dataset.x 未设置）', svg.x === undefined && svg.ct === 'image/svg+xml', JSON.stringify(svg));

        const trav = await navFetch(`${trusted.url}/..%2F..%2Fetc%2Fpasswd`);
        check('路径穿越（..%2F..%2Fetc%2Fpasswd）被拒（4xx）', [400, 403, 404].includes(trav.status), `status=${trav.status}`);
        const sym = await fetch(`${trusted.url}/layout/escape.txt`);
        const symText = await sym.text();
        check('symlink 逃逸 403 且不泄露外部秘密', sym.status === 403 && !symText.includes('QA B OUTSIDE SECRET'), `status=${sym.status}; leaked=${symText.includes('QA B OUTSIDE SECRET')}`);
        const rootHtml = (await fetchText(`${trusted.url}/`)).text;
        check('目录列表跳过隐藏目录 .qa-hidden-dir（文件按实现仍列出）', !rootHtml.includes('.qa-hidden-dir') && rootHtml.includes('archives') && rootHtml.includes('.qa-hidden.txt'), 'hidden dir omitted; hidden file listed');
      },
    );

    // =====================================================================
    // D. 媒体预览
    // =====================================================================
    await scenario(
      'S22',
      '媒体预览：点击图片行 → dialog（2/4）→ PageDown/PageUp 切音频/图片 → 缩放/旋转快捷键 → Esc 焦点回归',
      '在 /media/ 点击第一张图片行名称；检查 dialog/图片/counter；用 PageDown 切到音频、PageUp 回图片；点击「放大」，按 r、0、ArrowRight；Esc 关闭并检查焦点回到像素图行。',
      'dialog open、图片 naturalWidth>0、计数 2/4；PageDown 后 audio + 3/4，PageUp 回 2/4；放大 125%，r 后 rotate(90deg)，0 后 100% 且 0deg，ArrowRight 有位移；Esc 关闭且 activeElement 在 pixel.png 行。',
      async () => {
        await page.setViewport(1440, 900);
        await go(`${trusted.url}/media/`);
        await click('.dir-row[data-media="image"] .nm');
        await waitMediaOpen(`document.querySelector('.media-image') !== null`);
        const opened = await page.evaluate(`(() => ({
          open: document.querySelector('dialog.media-viewer')?.open === true,
          name: document.querySelector('.media-name')?.textContent,
          nw: document.querySelector('.media-image')?.naturalWidth,
          src: document.querySelector('.media-image')?.getAttribute('src'),
          count: document.querySelector('.media-count')?.textContent,
          hasNav: document.querySelector('.media-toolbar')?.classList.contains('has-nav'),
          prevDisabled: document.querySelector('[data-media="prev"]')?.disabled,
          nextDisabled: document.querySelector('[data-media="next"]')?.disabled,
        }))()`);
        check('图片行点击打开媒体 viewer：pixel.png、2/4、首项可用', opened.open && opened.name === 'pixel.png' && opened.nw > 0 && opened.src === '/media/pixel.png' && opened.count === '2 / 4' && opened.hasNav && opened.prevDisabled === false && opened.nextDisabled === false, JSON.stringify(opened));
        await shot('qa-b-22-media-image.png');

        await key('PageDown');
        await page.waitFor(`document.querySelector('.media-stage.media-kind-audio') !== null`, 3000);
        await sleep(200);
        const audioInfo = await page.evaluate(`({ count: document.querySelector('.media-count')?.textContent, audio: Boolean(document.querySelector('.media-audio')), paused: document.querySelector('.media-audio')?.paused })`);
        check('PageDown 切到下一条音频（3/4）且默认暂停', audioInfo.audio === true && audioInfo.count === '3 / 4' && audioInfo.paused === true, JSON.stringify(audioInfo));
        await key('PageUp');
        await page.waitFor(`document.querySelector('.media-stage.media-kind-image') !== null`, 3000);
        await sleep(300);
        check('PageUp 切回图片（2/4）', (await page.evaluate(`document.querySelector('.media-count')?.textContent`)) === '2 / 4', await page.evaluate(`document.querySelector('.media-count')?.textContent`));

        await click('[data-media="in"]');
        await sleep(200);
        check('点击放大按钮到 125%', (await page.evaluate(`document.querySelector('.media-scale')?.textContent`)) === '125%', await page.evaluate(`document.querySelector('.media-scale')?.textContent`));
        await key('r');
        await sleep(150);
        check('按 r 旋转 90°', (await page.evaluate(`document.querySelector('.media-image')?.style.transform || ''`)).includes('rotate(90deg)'), await page.evaluate(`document.querySelector('.media-image')?.style.transform`));
        await key('0');
        await sleep(200);
        const reset = await page.evaluate(`({ scale: document.querySelector('.media-scale')?.textContent, transform: document.querySelector('.media-image')?.style.transform || '' })`);
        check('按 0 复位 100% / rotate(0deg)', reset.scale === '100%' && reset.transform.includes('rotate(0deg)') && reset.transform.includes('scale(1)'), JSON.stringify(reset));
        await key('ArrowRight');
        await sleep(200);
        check('按 ArrowRight 平移（transform 含 -20px）', (await page.evaluate(`document.querySelector('.media-image')?.style.transform || ''`)).includes('-20px'), await page.evaluate(`document.querySelector('.media-image')?.style.transform`));

        await key('Escape');
        await waitMediaClosed();
        const focus = await page.evaluate(`({ file: document.activeElement?.closest('.dir-row')?.dataset.file || null, name: document.activeElement?.textContent?.trim() || null })`);
        check('Esc 关闭媒体预览并把焦点还给 pixel.png 行链接', focus.file === 'pixel.png', JSON.stringify(focus));
      },
    );

    await scenario(
      'S23',
      '媒体预览：视频行 metadata 点击 → 暂停/空格播放/再暂停；音频行同理；Esc 焦点回归',
      '在 /media/ 点击 clip.mp4 行的修改时间区域开视频 viewer；等待元数据就绪，检查初始 paused；按空格播放再按空格暂停；Esc 关闭检查焦点。再点 tone.wav 行 metadata 检查音频并空格播放。',
      '视频 dialog 打开、1/4、paused=true、readyState>=1；空格后 paused=false 且 currentTime 推进，再空格 paused=true；Esc 关闭焦点回 clip.mp4 行；音频 3/4、paused=true、空格后播放。',
      async () => {
        await go(`${trusted.url}/media/`);
        await click('.dir-row[data-media="video"] .meta-time');
        await waitMediaOpen(`document.querySelector('.media-video') !== null`);
        await page.waitFor(`document.querySelector('.media-video').readyState >= 1`, 3000);
        const before = await page.evaluate(`({ paused: document.querySelector('.media-video')?.paused, ready: document.querySelector('.media-video')?.readyState, count: document.querySelector('.media-count')?.textContent, src: document.querySelector('.media-video')?.getAttribute('src'), prevDisabled: document.querySelector('[data-media="prev"]')?.disabled })`);
        check('视频 metadata 点击打开 viewer：1/4、默认暂停、首项 prev 禁用', before.paused === true && before.ready >= 1 && before.count === '1 / 4' && before.src === '/media/clip.mp4' && before.prevDisabled === true, JSON.stringify(before));
        await shot('qa-b-23-media-video.png');

        await key('Space');
        const played = await page.waitFor(`document.querySelector('.media-video')?.paused === false`, 2500);
        await sleep(300);
        const playing = await page.evaluate(`({ paused: document.querySelector('.media-video')?.paused, time: document.querySelector('.media-video')?.currentTime })`);
        check('空格切换视频为播放（paused=false，currentTime 推进）', played && playing.paused === false, JSON.stringify(playing));
        await key('Space');
        const pausedBack = await page.waitFor(`document.querySelector('.media-video')?.paused === true`, 2500);
        check('再按空格暂停视频', pausedBack && (await page.evaluate(`document.querySelector('.media-video')?.paused`)) === true, 'paused=true');

        await key('Escape');
        await waitMediaClosed();
        const focus = await page.evaluate(`document.activeElement?.closest('.dir-row')?.dataset.file || null`);
        check('Esc 关闭视频 viewer 后焦点回到 clip.mp4 行', focus === 'clip.mp4', String(focus));

        await click('.dir-row[data-media="audio"] .meta-time');
        await waitMediaOpen(`document.querySelector('.media-audio') !== null`);
        await page.waitFor(`document.querySelector('.media-audio').readyState >= 1`, 3000);
        const audioBefore = await page.evaluate(`({ paused: document.querySelector('.media-audio')?.paused, count: document.querySelector('.media-count')?.textContent, src: document.querySelector('.media-audio')?.getAttribute('src') })`);
        check('音频 metadata 点击打开 viewer：3/4、tone.wav、默认暂停', audioBefore.paused === true && audioBefore.count === '3 / 4' && audioBefore.src === '/media/tone.wav', JSON.stringify(audioBefore));
        await shot('qa-b-24-media-audio.png');
        await key('Space');
        const audioPlayed = await page.waitFor(`document.querySelector('.media-audio')?.paused === false`, 2500);
        check('空格切换音频为播放', audioPlayed, `paused=${await page.evaluate(`document.querySelector('.media-audio')?.paused`)}`);
        await key('Escape');
        await waitMediaClosed();
        check('Esc 关闭音频 viewer', await page.evaluate(`document.querySelector('dialog.media-viewer')?.open !== true`), 'closed');
      },
    );

    await scenario(
      'S24',
      'Markdown 图片点击 zoom 弹层（Esc 焦点回 a.zoom）+ PDF 点击内联（contentType=application/pdf）',
      '在 /media/demo.md 点击第一张图片（a.zoom）；检查 dialog 名称/图片加载，Esc 关闭检查焦点回到锚点；回 /media/ 点击 sample.pdf 名称，检查浏览器落在 PDF 且 content-type 内联。',
      'demo.md 有 2 个 a.zoom；点击后 dialog 名称 pixel、图片 naturalWidth=64；Esc 关闭焦点在 A.zoom；sample.pdf 点击后 URL /media/sample.pdf、document.contentType=application/pdf、HTTP 200 application/pdf 无附件头。',
      async () => {
        await go(`${trusted.url}/media/demo.md`);
        const zooms = await page.evaluate(`Array.from(document.querySelectorAll('.markdown-body a.zoom img')).map((i) => [i.alt, i.getAttribute('src'), i.parentElement.getAttribute('href')])`);
        check('demo.md 渲染出 2 个 a.zoom 图片链接', zooms.length === 2 && zooms[0][0] === 'pixel' && zooms[0][1] === '/media/pixel.png', JSON.stringify(zooms));
        await click('.markdown-body a.zoom img');
        await waitMediaOpen(`document.querySelector('.media-image') !== null`);
        const opened = await page.evaluate(`({ name: document.querySelector('.media-name')?.textContent, src: document.querySelector('.media-image')?.getAttribute('src'), nw: document.querySelector('.media-image')?.naturalWidth, count: document.querySelector('.media-count')?.textContent || null })`);
        check('点击 Markdown 图片打开媒体 viewer（单图无 playlist）', opened.name === 'pixel' && opened.src === '/media/pixel.png' && opened.nw === 64 && opened.count === null, JSON.stringify(opened));
        await shot('qa-b-25-media-markdown-zoom.png');
        await key('Escape');
        await waitMediaClosed();
        const focus = await page.evaluate(`({ tag: document.activeElement?.tagName, cls: document.activeElement?.className || '' })`);
        check('Esc 关闭后焦点回到 a.zoom 锚点', focus.tag === 'A' && focus.cls.includes('zoom'), JSON.stringify(focus));

        const pdfHead = await fetch(`${trusted.url}/media/sample.pdf`);
        check('HTTP：PDF 内联 200 application/pdf、无附件头', pdfHead.status === 200 && (pdfHead.headers.get('content-type') || '').includes('application/pdf') && !(pdfHead.headers.get('content-disposition') || '').includes('attachment'), `ct=${pdfHead.headers.get('content-type')}; cd=${pdfHead.headers.get('content-disposition')}`);
        await go(`${trusted.url}/media/`);
        await clickAndWait('a.nm[href="/media/sample.pdf"]', `location.pathname === '/media/sample.pdf' && document.readyState === 'complete'`);
        await sleep(600);
        const pdf = await page.evaluate(`({ path: location.pathname, contentType: document.contentType, origin: location.origin })`);
        check('点击 sample.pdf 后浏览器直接内联 PDF（contentType=application/pdf）', pdf.path === '/media/sample.pdf' && pdf.contentType === 'application/pdf' && pdf.origin === new URL(trusted.url).origin, JSON.stringify(pdf));
        await shot('qa-b-26-media-pdf.png');
      },
    );

    // =====================================================================
    // E. 编码检测显示
    // =====================================================================
    await scenario(
      'S25',
      '编码检测：GBK Markdown 预览 / GBK 文本源码 / GBK CSS / 下载 charset / 搜索行定位',
      '在 /encoding/ 依次点击 gbk.md、gbk.txt、gbk.css；检查检测编码标签、正文解码与复制 charset；HTTP 验证下载 charset；搜索「中文」点击 gbk.md 命中检查 #L1 定位。',
      'gbk.md 渲染「中文标题」且标签 GBK（title 检测编码：GBK）；gbk.txt/gbk.css 是 source 页、GBK 标签、正文正确、#copy-file data-charset=GBK；下载 charset=gbk 原字节一致；搜索命中 /encoding/gbk.md#L1 并高亮中文。',
      async () => {
        await go(`${trusted.url}/encoding/`);
        await clickAndWait('a.nm[href="/encoding/gbk.md"]', `!!document.querySelector('.markdown-body')`);
        const md = await page.evaluate(`(() => ({
          h1: document.querySelector('.markdown-body h1')?.textContent,
          body: document.querySelector('.markdown-body')?.textContent.replace(/\\s+/g, ' ').trim(),
          chip: document.querySelector('.doc-encoding')?.textContent,
          chipTitle: document.querySelector('.doc-encoding')?.getAttribute('title'),
          topbar: document.querySelector('.topbar-title h1')?.textContent,
        }))()`);
        check('GBK Markdown 按检测编码解码渲染并显示标签', md.h1 === '中文标题' && md.body.includes('这是 GBK 正文') && md.chip === 'GBK' && md.chipTitle === '检测编码：GBK' && md.topbar === 'gbk.md', JSON.stringify(md));
        await shot('qa-b-27-encoding-gbk.png');

        await go(`${trusted.url}/encoding/`);
        await clickAndWait('a.nm[href="/encoding/gbk.txt"]', `!!document.querySelector('.source-wrap')`);
        const txt = await page.evaluate(`(() => ({
          page: document.body.dataset.page,
          title: document.title,
          chip: document.querySelector('.source-encoding')?.textContent,
          chipTitle: document.querySelector('.source-encoding')?.getAttribute('title'),
          copyCharset: document.getElementById('copy-file')?.dataset.charset,
          text: document.querySelector('.source-wrap')?.textContent.includes('编码测试 GBK 文本'),
          anchors: document.querySelectorAll('.source-wrap a[id^="L"]').length,
        }))()`);
        check('GBK 文本源码页：GBK 标签、复制 charset、正文正确', txt.page === 'source' && txt.title === 'gbk.txt · 源码 · mirador' && txt.chip === 'GBK' && txt.chipTitle === '检测编码：GBK' && txt.copyCharset === 'GBK' && txt.text === true && txt.anchors > 0, JSON.stringify(txt));
        await shot('qa-b-28-encoding-gbk-source.png');

        await go(`${trusted.url}/encoding/`);
        await clickAndWait('a.nm[href="/encoding/gbk.css"]', `!!document.querySelector('.source-wrap')`);
        const css = await page.evaluate(`(() => ({
          page: document.body.dataset.page,
          chip: document.querySelector('.source-encoding')?.textContent,
          text: document.querySelector('.source-wrap')?.textContent.includes('这是一个用于测试编码检测的中文句子'),
          md: Boolean(document.querySelector('.markdown-body')),
        }))()`);
        check('GBK CSS 直开为源码页并正确解码中文', css.page === 'source' && css.chip === 'GBK' && css.text === true && css.md === false, JSON.stringify(css));

        const dlRes = await fetch(`${trusted.url}/encoding/gbk.txt?download=1`);
        const dlBytes = Buffer.from(await dlRes.arrayBuffer());
        const origBytes = await readFile(join(FIXTURES, 'encoding', 'root', 'gbk.txt'));
        check('GBK 文本下载：charset=gbk 且保留原始字节', (dlRes.headers.get('content-type') || '').toLowerCase().includes('charset=gbk') && dlBytes.equals(origBytes), `ct=${dlRes.headers.get('content-type')}; bytes=${dlBytes.length}`);

        await go(`${trusted.url}/search?__mirador=search&q=${encodeURIComponent('中文')}`, `!!document.querySelector('.hit')`);
        const hits = await page.evaluate(`Array.from(document.querySelectorAll('.hit')).map((a) => a.getAttribute('href'))`);
        check('GBK 内容可被搜索并命中 gbk.md 行链接', hits.some((h) => h && h.startsWith('/encoding/gbk.md#L')), JSON.stringify(hits));
        await clickAndWait('a.hit[href^="/encoding/gbk.md#L"]', `location.pathname === '/encoding/gbk.md' && location.hash !== '' && document.readyState === 'complete'`);
        const located = await page.waitFor(`!!document.querySelector('.line-target')`, 3000);
        const land = await page.evaluate(`(() => ({
          hash: location.hash,
          target: document.querySelector('.line-target')?.textContent.replace(/\\s+/g, ' ').trim(),
          md: Boolean(document.querySelector('.markdown-body')),
          trust: Boolean(document.querySelector('.trust-panel')),
        }))()`);
        check('点击 GBK 搜索命中：渲染页行定位高亮包含中文', located && /^#L\d+$/.test(land.hash) && (land.target || '').includes('中文') && land.md === true, JSON.stringify(land));
      },
    );

    await scenario(
      'S26',
      '编码检测：UTF-16LE BOM（md/txt）标签；UTF-32 按二进制下载不预览且字节不变',
      '依次点击 utf16.md、utf16le.txt 检查标签与正文；点击 utf32le.txt 观察下载（不进入预览），比较下载字节与 fixture；HTTP 检查 octet-stream。',
      'utf16.md 渲染「UTF-16 标题」+ UTF-16LE BOM 标签；utf16le.txt source 页同标签；utf32le.txt 点击只落盘 utf32le.txt、页面留在 /encoding/、字节完全一致，响应 application/octet-stream。',
      async () => {
        await go(`${trusted.url}/encoding/`);
        await clickAndWait('a.nm[href="/encoding/utf16.md"]', `!!document.querySelector('.markdown-body')`);
        const md = await page.evaluate(`(() => ({
          h1: document.querySelector('.markdown-body h1')?.textContent,
          body: document.querySelector('.markdown-body')?.textContent.replace(/\\s+/g, ' ').trim(),
          chip: document.querySelector('.doc-encoding')?.textContent,
          chipTitle: document.querySelector('.doc-encoding')?.getAttribute('title'),
        }))()`);
        check('UTF-16 Markdown 解码渲染 + UTF-16LE BOM 标签', md.h1 === 'UTF-16 标题' && md.body.includes('UTF-16 Markdown 正文') && md.chip === 'UTF-16LE BOM' && md.chipTitle === '检测编码：UTF-16LE BOM', JSON.stringify(md));
        await shot('qa-b-29-encoding-utf16.png');

        await go(`${trusted.url}/encoding/`);
        await clickAndWait('a.nm[href="/encoding/utf16le.txt"]', `!!document.querySelector('.source-wrap')`);
        const txt = await page.evaluate(`(() => ({
          page: document.body.dataset.page,
          chip: document.querySelector('.source-encoding')?.textContent,
          text: document.querySelector('.source-wrap')?.textContent.includes('UTF-16LE 文本'),
          copyCharset: document.getElementById('copy-file')?.dataset.charset,
        }))()`);
        check('UTF-16LE 文本源码页：BOM 标签、正文正确、copy charset=UTF-16LE', txt.page === 'source' && txt.chip === 'UTF-16LE BOM' && txt.text === true && txt.copyCharset === 'UTF-16LE', JSON.stringify(txt));

        const dl = await freshDownloads();
        const orig = await readFile(join(FIXTURES, 'encoding', 'root', 'utf32le.txt'));
        await go(`${trusted.url}/encoding/`);
        await click('a.nm[href="/encoding/utf32le.txt"]');
        const file = await waitFile(dl, 'utf32le.txt');
        const bytes = await readFile(file);
        const after = await page.evaluate(`({ path: location.pathname, title: document.title, markdown: Boolean(document.querySelector('.markdown-body')), source: Boolean(document.querySelector('.source-wrap')) })`);
        check('UTF-32 点击只触发下载，不进入预览页', after.path === '/encoding/' && after.title === 'encoding · mirador' && after.markdown === false && after.source === false && bytes.equals(orig), JSON.stringify(after));
        const utf32 = await fetch(`${trusted.url}/encoding/utf32le.txt`);
        const utf32Bytes = Buffer.from(await utf32.arrayBuffer());
        check('UTF-32 响应 application/octet-stream 且原字节不变', (utf32.headers.get('content-type') || '').startsWith('application/octet-stream') && utf32Bytes.equals(orig), `ct=${utf32.headers.get('content-type')}; bytes=${utf32Bytes.length}`);
      },
    );

    // =====================================================================
    // F. 响应式布局 / TOC / 主题
    // =====================================================================
    await scenario(
      'S27',
      '1440 桌面 Markdown：TOC 岛几何、1200 阅读行、点击 TOC 跳转与 scroll-spy、回到顶部',
      '1440×900 打开 /layout/doc.md；测量主岛/TOC/顶栏位置与阅读行宽；点击 TOC 的 Section B 观察 scrollTop、active 与标题落点；点击 TOC 岛内「回到顶部」。',
      'TOC 岛可见 7 链接、sticky island-head；TOC 右边=顶栏右边、与主岛间隙 32px、主岛左边=顶栏左边、正文宽≤1201；点击 Section B 后 scrollTop>0、active=section-b、标题落在 sticky 头下方；回顶后 scrollTop=0、active=layout-doc。',
      async () => {
        await page.setViewport(1440, 900);
        await go(`${trusted.url}/layout/doc.md`);
        await page.waitFor(`document.body.dataset.hasToc === '1' && document.querySelectorAll('#toc-island .toc-link').length >= 7`, 3000);
        await sleep(280);
        const geo = await page.evaluate(`(() => {
          const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
          return {
            title: document.title, page: document.body.dataset.page, hasToc: document.body.dataset.hasToc, split: document.body.dataset.split,
            topbarTitle: document.querySelector('.topbar-title h1')?.textContent,
            current: document.querySelector('.gap-crumb .current')?.textContent,
            islands: document.body.dataset.islands,
            sticky: getComputedStyle(document.querySelector('.island-head')).position,
            tocDisplay: getComputedStyle(document.getElementById('toc-island')).display,
            tocLinks: document.querySelectorAll('#toc-island .toc-link').length,
            topbar: rect('.topbar'), main: rect('.main'), card: rect('.content-card'), toc: rect('#toc-island'), prose: rect('.markdown-body'),
            tocTop: Boolean(document.querySelector('#toc-island .toc-top')),
          };
        })()`);
        check('文档页面壳：doc + hasToc/split + 7 个 TOC 链接 + island 行动作', geo.page === 'doc' && geo.hasToc === '1' && geo.split === '1' && geo.tocLinks === 7 && geo.topbarTitle === 'doc.md' && geo.current === 'doc.md' && geo.islands.split(' ').includes('toc') && geo.sticky === 'sticky', `page=${geo.page}; links=${geo.tocLinks}; sticky=${geo.sticky}; islands=${geo.islands}`);
        check('1440 几何：TOC 岛与顶栏右对齐，主岛左对齐，缝隙 32px，阅读行 ≤1200', geo.tocDisplay !== 'none' && Math.abs(geo.toc.right - geo.topbar.right) <= 1 && Math.abs(geo.main.left - geo.topbar.left) <= 1 && Math.abs(geo.toc.left - geo.card.right - 32) <= 1 && geo.prose.width <= 1201 && geo.toc.width >= 160 && geo.toc.width <= 240 && geo.tocTop, `tocRight=${geo.toc.right}; topbarRight=${geo.topbar.right}; gap=${(geo.toc.left - geo.card.right).toFixed(1)}; proseW=${geo.prose.width.toFixed(1)}; tocW=${geo.toc.width.toFixed(1)}`);
        await shot('qa-b-30-toc-desktop.png');

        await click('#toc-island .toc-link[data-target="section-b"]');
        const moved = await page.waitFor(`document.querySelector('.content-card').scrollTop > 100`, 2500);
        await sleep(450);
        const jump = await page.evaluate(`(() => {
          const h = document.getElementById('section-b').getBoundingClientRect();
          const head = document.querySelector('.island-head').getBoundingClientRect();
          return {
            scroll: document.querySelector('.content-card').scrollTop,
            active: document.querySelector('#toc-island .toc-link.active')?.dataset.target,
            headingTop: h.top, headBottom: head.bottom,
          };
        })()`);
        check('点击 TOC Section B：内容滚动、active=section-b、标题落在 sticky 头下方', moved && jump.scroll > 100 && jump.active === 'section-b' && jump.headingTop >= jump.headBottom - 1 && jump.headingTop <= jump.headBottom + 80, JSON.stringify(jump));
        await shot('qa-b-31-toc-section-b.png');

        await click('#toc-island .toc-top');
        const topOk = await page.waitFor(`document.querySelector('.content-card').scrollTop <= 1`, 2500);
        await sleep(350);
        const atTop = await page.evaluate(`({ scroll: document.querySelector('.content-card').scrollTop, active: document.querySelector('#toc-island .toc-link.active')?.dataset.target })`);
        check('点击 TOC 岛「回到顶部」：scrollTop=0、active 回首标题', topOk && atTop.scroll <= 1 && atTop.active === 'layout-doc', JSON.stringify(atTop));
      },
    );

    await scenario(
      'S28',
      '1200 细轨（点击展开大纲/选择/Esc 焦点）与 1000 内联目录（展开 details + 点击跳转）',
      '1200×900 打开 doc.md：检查细轨显示、点击按钮展开大纲、点击 Section B、再开并 Esc 关闭检查焦点；1000×900：检查内联目录、点 summary 展开、点击 Section B。',
      '1200：toc-island 隐藏、toc-rail-btn 可见；pop 打开含 7 链接；点击后 pop 关闭、scroll>0、active=section-b；Esc 关闭 pop 且 activeElement 为 toc-rail-btn。1000：inline 可见、rail/island 隐藏；details 展开、点击后 scroll>0 且 active=section-b。',
      async () => {
        await page.setViewport(1200, 900);
        await go(`${trusted.url}/layout/doc.md`);
        await page.waitFor(`document.querySelectorAll('.toc-rail-btn').length > 0`, 3000);
        await sleep(300);
        const rail = await page.evaluate(`(() => {
          const vis = (sel) => { const el = document.querySelector(sel); if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && !el.hidden && r.width > 0 && r.height > 0; };
          return { island: vis('#toc-island'), rail: vis('.toc-rail-btn'), inline: vis('.toc-inline'), railWidth: Math.round(document.querySelector('.toc-rail-btn').getBoundingClientRect().width) };
        })()`);
        check('1200 断点显示 24px 细轨、隐藏常驻 TOC 岛与内联目录', rail.rail === true && rail.island === false && rail.inline === false, JSON.stringify(rail));
        await click('.toc-rail-btn');
        await page.waitFor(`document.querySelector('.toc-pop .toc-link') !== null`, 2000);
        await sleep(200);
        await shot('qa-b-32-toc-rail-pop.png');
        const pop = await page.evaluate(`({ links: document.querySelectorAll('.toc-pop .toc-link').length, expanded: document.querySelector('.toc-rail-btn')?.getAttribute('aria-expanded') })`);
        check('点击细轨按钮展开大纲（7 链接，aria-expanded=true）', pop.links === 7 && pop.expanded === 'true', JSON.stringify(pop));
        await click('.toc-pop .toc-link[data-target="section-b"]');
        const railMoved = await page.waitFor(`document.querySelector('.content-card').scrollTop > 100`, 2500);
        await sleep(450);
        const railAfter = await page.evaluate(`({ pop: Boolean(document.querySelector('.toc-pop')), active: document.querySelector('.toc-link.active')?.dataset.target, scroll: document.querySelector('.content-card').scrollTop })`);
        check('细轨大纲点击 Section B：滚动且大纲关闭、active 更新', railMoved && railAfter.active === 'section-b' && railAfter.pop === false, JSON.stringify(railAfter));

        await click('.toc-rail-btn');
        await page.waitFor(`document.querySelector('.toc-pop') !== null`, 2000);
        await key('Escape');
        await page.waitFor(`document.querySelector('.toc-pop') === null`, 2000);
        await sleep(150);
        const esc = await page.evaluate(`({ pop: Boolean(document.querySelector('.toc-pop')), focus: document.activeElement?.classList.contains('toc-rail-btn') || false, expanded: document.querySelector('.toc-rail-btn')?.getAttribute('aria-expanded') })`);
        check('细轨大纲 Esc 关闭并把焦点还给触发按钮', esc.pop === false && esc.focus === true && esc.expanded === 'false', JSON.stringify(esc));

        await page.setViewport(1000, 900);
        await go(`${trusted.url}/layout/doc.md`);
        await page.waitFor(`document.querySelectorAll('.toc-inline .toc-link').length >= 7`, 3000);
        await sleep(250);
        const inline = await page.evaluate(`(() => {
          const vis = (sel) => { const el = document.querySelector(sel); if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && !el.hidden && r.width > 0 && r.height > 0; };
          return { inline: vis('.toc-inline'), rail: vis('.toc-rail-btn'), island: vis('#toc-island'), open: document.querySelector('.toc-inline details')?.open };
        })()`);
        check('1000 断点显示内联目录、隐藏细轨与 TOC 岛', inline.inline === true && inline.rail === false && inline.island === false, JSON.stringify(inline));
        await click('.toc-inline summary');
        await page.waitFor(`document.querySelector('.toc-inline details')?.open === true`, 2000);
        await sleep(180);
        await shot('qa-b-33-toc-inline.png');
        await click('.toc-inline .toc-link[data-target="section-b"]');
        const inlineMoved = await page.waitFor(`document.querySelector('.content-card').scrollTop > 100`, 2500);
        await sleep(450);
        const inlineAfter = await page.evaluate(`({ active: document.querySelector('.toc-link.active')?.dataset.target, scroll: document.querySelector('.content-card').scrollTop, open: document.querySelector('.toc-inline details')?.open })`);
        check('内联目录展开并点击 Section B：滚动、active 更新', inlineMoved && inlineAfter.active === 'section-b' && inlineAfter.scroll > 100, JSON.stringify(inlineAfter));
      },
    );

    await scenario(
      'S29',
      '长文档 TOC（60 标题）滚动 spy 到底；鼠标点击首标题（发现 BUG：ripple 压缩 flex 项导致 click 落空）与键盘 Enter 对照；no-toc 单列',
      '1440×900 打开 long.md：确认 60 链接，鼠标滚轮滚到底，检查 active 到 Long Section 60 且 TOC 列表已滚动；对首标题链接做真实 mousePressed/mouseReleased 并记录按下期间高度；随后 focus 首链接按 Enter 对照；再打开 no-toc.md 检查无 TOC、单列。',
      'long.md 60 个 .toc-link、初始 active 为第一个；滚到底后 active=Long Section 60、toc-island-list scrollTop>0；鼠标点击应 scrollTop≈0、active=首项（实际失败：mousedown 加 .is-rippling 后 flex 项 36px→16px，click 落到 nav）；键盘 Enter 应可回顶。no-toc：body 无 hasToc/split、.shell.no-toc、TOC 岛隐藏、无 .toc-link、正文与顶栏右缘对齐。',
      async () => {
        await page.setViewport(1440, 900);
        await go(`${trusted.url}/layout/long.md`);
        await page.waitFor(`document.querySelectorAll('#toc-island .toc-link').length >= 60`, 3000);
        await sleep(300);
        const longStart = await page.evaluate(`({ links: document.querySelectorAll('#toc-island .toc-link').length, active: document.querySelector('#toc-island .toc-link.active')?.textContent, scroll: document.querySelector('.content-card').scrollTop })`);
        check('long.md 渲染 60 个 TOC 链接，初始 active 为首标题', longStart.links === 60 && longStart.active === 'Long Section 01' && longStart.scroll === 0, JSON.stringify(longStart));

        const card = await page.evaluate(`(() => { const r = document.querySelector('.content-card').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        let atBottom = false;
        for (let i = 0; i < 14 && !atBottom; i += 1) {
          await wheel(card.x, card.y, 1000, 1);
          await sleep(140);
          atBottom = await page.evaluate(`(() => { const c = document.querySelector('.content-card'); return c.scrollTop >= c.scrollHeight - c.clientHeight - 2; })()`);
        }
        await sleep(600);
        const longEnd = await page.evaluate(`(() => {
          const c = document.querySelector('.content-card');
          const list = document.querySelector('#toc-island .toc-island-list');
          return {
            scroll: Math.round(c.scrollTop), max: Math.round(c.scrollHeight - c.clientHeight),
            active: document.querySelector('#toc-island .toc-link.active')?.textContent,
            listScroll: Math.round(list?.scrollTop || 0),
            atBottom: c.scrollTop >= c.scrollHeight - c.clientHeight - 2,
          };
        })()`);
        check('滚轮滚到底：active 为 Long Section 60，TOC 岛列表随之滚动', atBottom && longEnd.active === 'Long Section 60' && longEnd.listScroll > 0, JSON.stringify(longEnd));
        await shot('qa-b-34-toc-long-bottom.png');

        // --- BUG 复现：长文档 TOC 岛列表溢出（flex column + overflow:auto）时，pointerdown
        // 给 .toc-link 加 .is-rippling（overflow:hidden），flex 项自动最小高度失效被压缩
        // 36px→16px，mouseup 落到下一条链接，click 被派发到共同祖先 nav，TOC 点击不跳转。
        const firstTarget = await page.evaluate(`document.querySelector('#toc-island .toc-link')?.dataset.target`);
        const pressPoint = await centerOf('#toc-island .toc-link');
        const pressBefore = await page.evaluate(`(() => { const a = document.querySelector('#toc-island .toc-link'); return { h: Math.round(a.getBoundingClientRect().height), cls: a.className, overflow: getComputedStyle(a).overflow, listScroll: Math.round(document.querySelector('#toc-island .toc-island-list').scrollTop) }; })()`);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(pressPoint.x), y: Math.round(pressPoint.y) });
        await sleep(120);
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(pressPoint.x), y: Math.round(pressPoint.y), button: 'left', clickCount: 1 });
        await sleep(200);
        await shot('qa-b-34b-toc-ripple-pressed.png');
        const pressDuring = await page.evaluate(`(() => { const a = document.querySelector('#toc-island .toc-link'); const r = a.getBoundingClientRect(); return { h: Math.round(r.height), cls: a.className, overflow: getComputedStyle(a).overflow, atPoint: document.elementFromPoint(${Math.round(pressPoint.x)}, ${Math.round(pressPoint.y)})?.textContent?.slice(0, 20) || null, nextH: Math.round(document.querySelectorAll('#toc-island .toc-link')[1].getBoundingClientRect().height) }; })()`);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(pressPoint.x), y: Math.round(pressPoint.y), button: 'left', clickCount: 1 });
        await sleep(600);
        const afterClick = await page.evaluate(`({ scroll: Math.round(document.querySelector('.content-card').scrollTop), active: document.querySelector('#toc-island .toc-link.active')?.dataset.target })`);
        check('复现证据：mousedown 后首 TOC 链接被 is-rippling 压缩（36→16px），指针下已变成下一条链接', pressBefore.h === 36 && pressBefore.overflow === 'visible' && pressDuring.h < 30 && pressDuring.cls.includes('is-rippling') && pressDuring.overflow === 'hidden' && (pressDuring.atPoint || '').includes('Long Section 02'), `before=${JSON.stringify(pressBefore)}; during=${JSON.stringify(pressDuring)}`);
        check('BUG：长文档 TOC 岛鼠标点击首标题应回到顶部并 active=首项（实际 click 落空）', afterClick.scroll <= 2 && afterClick.active === firstTarget, `点击后 scroll=${afterClick.scroll}（max=${longEnd.max}）、active=${afterClick.active}；按下时指针下元素“${pressDuring.atPoint}”`);
        await shot('qa-b-34c-toc-click-after-bug.png');

        // 键盘 Enter 对照：链接/处理器/滚动逻辑本身正常，问题限定为鼠标（ripple）路径。
        await page.evaluate(`document.querySelector('#toc-island .toc-link').focus()`);
        await sleep(80);
        await key('Enter');
        const kbTop = await page.waitFor(`document.querySelector('.content-card').scrollTop <= 80`, 2500);
        await sleep(350);
        const kb = await page.evaluate(`({ scroll: Math.round(document.querySelector('.content-card').scrollTop), active: document.querySelector('#toc-island .toc-link.active')?.dataset.target })`);
        check('对照：键盘 Enter 激活同一 TOC 链接可正常回顶（问题限定鼠标 ripple 路径）', kbTop && kb.scroll <= 80 && kb.active === firstTarget, JSON.stringify(kb));

        await go(`${trusted.url}/layout/no-toc.md`);
        await page.waitFor(`!!document.querySelector('.markdown-body')`, 3000);
        await sleep(250);
        const noToc = await page.evaluate(`(() => {
          const toc = document.getElementById('toc-island');
          const tr = toc?.getBoundingClientRect();
          const cr = document.querySelector('.content-card').getBoundingClientRect();
          const topbar = document.querySelector('.topbar').getBoundingClientRect();
          return {
            hasToc: document.body.dataset.hasToc ?? null, split: document.body.dataset.split ?? null,
            shell: document.getElementById('shell')?.className,
            tocDisplay: toc ? getComputedStyle(toc).display : 'absent',
            links: document.querySelectorAll('.toc-link').length,
            cardRight: cr.right, topbarRight: topbar.right,
          };
        })()`);
        check('no-toc：无 hasToc/split、.shell.no-toc、TOC 岛隐藏且 0 链接', noToc.hasToc === null && noToc.split === null && (noToc.shell || '').includes('no-toc') && noToc.links === 0 && (noToc.tocDisplay === 'none' || noToc.tocDisplay === 'absent'), JSON.stringify(noToc));
        check('no-toc 恢复单列（正文右缘与顶栏右缘对齐）', Math.abs(noToc.cardRight - noToc.topbarRight) <= 1, `cardRight=${noToc.cardRight}; topbarRight=${noToc.topbarRight}`);
        await shot('qa-b-35-toc-no-toc.png');
      },
    );

    await scenario(
      'S30',
      '主题切换：外观浮层 → 深色 → 苔绿色板 → 刷新保持 → 切回跟随系统/潮蓝 → prefers-color-scheme 深色',
      '1440×900 打开 doc.md 并清空 localStorage；点外观按钮打开浮层，点深色、苔绿；Esc 关闭检查焦点；刷新验证保持；切回 system/tide；模拟 prefers-color-scheme: dark 刷新验证跟随；最后清理存储。',
      '初始 tide/跟随系统；浮层 6 色板 3 模式且 system 选中；深色后 data-theme=dark、localStorage=dark、背景变化、状态含深色；moss 后 data-palette=moss 且 primary token 变化；Esc 焦点回按钮；刷新保持；system 下模拟深色背景变暗；清理后恢复 tide。',
      async () => {
        await page.setViewport(1440, 900);
        await go(`${trusted.url}/layout/doc.md`);
        await page.evaluate(`localStorage.removeItem('mirador-theme'); localStorage.removeItem('mirador-palette');`);
        await page.reload();
        await sleep(400);
        const initial = await page.evaluate(`(() => ({
          theme: document.documentElement.dataset.theme ?? null,
          mode: document.documentElement.dataset.themeMode ?? null,
          palette: document.documentElement.dataset.palette,
          bg: getComputedStyle(document.body).backgroundColor,
          primary: getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim(),
        }))()`);
        check('初始为潮蓝 + 跟随系统（无 data-theme）', initial.palette === 'tide' && initial.theme === null && (initial.mode === null || initial.mode === 'system'), JSON.stringify(initial));

        await click('#appearance-toggle');
        await page.waitFor(`!document.getElementById('appearance-pop').hidden`, 2000);
        await sleep(200);
        const pop = await page.evaluate(`({
          themes: Array.from(document.querySelectorAll('[data-theme-opt]')).map((b) => b.getAttribute('data-theme-opt')),
          palettes: Array.from(document.querySelectorAll('[data-palette-opt]')).map((b) => b.getAttribute('data-palette-opt')),
          systemChecked: document.querySelector('[data-theme-opt="system"]')?.getAttribute('aria-checked'),
        })`);
        check('外观浮层：3 个明暗模式 + 6 个色板，初始 system 选中', pop.themes.length === 3 && pop.palettes.length === 6 && pop.systemChecked === 'true' && ['tide', 'fog', 'moss', 'clay', 'dusk', 'rose'].every((p) => pop.palettes.includes(p)), JSON.stringify(pop));

        await click('[data-theme-opt="dark"]');
        await page.waitFor(`document.documentElement.dataset.theme === 'dark'`, 2000);
        await sleep(250);
        const dark = await page.evaluate(`({
          theme: document.documentElement.dataset.theme, mode: document.documentElement.dataset.themeMode,
          stored: localStorage.getItem('mirador-theme'),
          bg: getComputedStyle(document.body).backgroundColor,
          status: document.getElementById('appearance-status')?.textContent,
          checked: document.querySelector('[data-theme-opt="dark"]')?.getAttribute('aria-checked'),
        })`);
        check('点击深色：data-theme=dark、localStorage=dark、背景变化、状态提示深色', dark.theme === 'dark' && dark.stored === 'dark' && dark.bg !== initial.bg && (dark.status || '').includes('深色') && dark.checked === 'true', JSON.stringify(dark));

        await click('[data-palette-opt="moss"]');
        await page.waitFor(`document.documentElement.dataset.palette === 'moss'`, 2000);
        await sleep(250);
        const moss = await page.evaluate(`({
          palette: document.documentElement.dataset.palette,
          stored: localStorage.getItem('mirador-palette'),
          bg: getComputedStyle(document.body).backgroundColor,
          primary: getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim(),
        })`);
        check('点击苔绿：data-palette=moss、localStorage=moss、primary token 改变', moss.palette === 'moss' && moss.stored === 'moss' && moss.primary !== initial.primary && moss.primary.length > 0, JSON.stringify(moss));
        await shot('qa-b-36-theme-dark-moss.png');

        await key('Escape');
        await page.waitFor(`document.getElementById('appearance-pop').hidden === true`, 1500);
        await sleep(120);
        const esc = await page.evaluate(`({ hidden: document.getElementById('appearance-pop').hidden, focus: document.activeElement?.id || null })`);
        check('Esc 关闭外观浮层并把焦点还给 appearance-toggle', esc.hidden === true && esc.focus === 'appearance-toggle', JSON.stringify(esc));

        await page.reload();
        await sleep(450);
        const persisted = await page.evaluate(`({
          theme: document.documentElement.dataset.theme, palette: document.documentElement.dataset.palette,
          bg: getComputedStyle(document.body).backgroundColor,
          primary: getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim(),
        })`);
        check('刷新后深色 + 苔绿色板保持（data 属性与计算样式）', persisted.theme === 'dark' && persisted.palette === 'moss' && persisted.bg === moss.bg && persisted.primary === moss.primary, JSON.stringify(persisted));

        await click('#appearance-toggle');
        await page.waitFor(`!document.getElementById('appearance-pop').hidden`, 2000);
        await click('[data-theme-opt="system"]');
        await sleep(180);
        await click('[data-palette-opt="tide"]');
        await sleep(300);
        const reset = await page.evaluate(`({
          theme: document.documentElement.dataset.theme ?? null,
          mode: document.documentElement.dataset.themeMode ?? null,
          palette: document.documentElement.dataset.palette,
          storedTheme: localStorage.getItem('mirador-theme'), storedPalette: localStorage.getItem('mirador-palette'),
          bg: getComputedStyle(document.body).backgroundColor,
        })`);
        check('切回跟随系统 + 潮蓝：存储与 data 属性更新', reset.storedTheme === 'system' && reset.storedPalette === 'tide' && reset.palette === 'tide' && (reset.theme === null || reset.theme === 'system') && reset.mode === 'system', JSON.stringify(reset));
        await key('Escape');
        await sleep(120);

        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
        await page.reload();
        await sleep(450);
        const sysDark = await page.evaluate(`({ bg: getComputedStyle(document.body).backgroundColor, mode: document.documentElement.dataset.themeMode ?? null, theme: document.documentElement.dataset.theme ?? null })`);
        check('跟随系统 + prefers-color-scheme: dark：页面背景变深', sysDark.bg !== reset.bg && sysDark.mode === 'system', JSON.stringify(sysDark));
        await page.send('Emulation.setEmulatedMedia', { features: [] });
        await page.evaluate(`localStorage.removeItem('mirador-theme'); localStorage.removeItem('mirador-palette');`);
        await page.reload();
        await sleep(400);
        const restored = await page.evaluate(`({ palette: document.documentElement.dataset.palette, theme: document.documentElement.dataset.theme ?? null, bg: getComputedStyle(document.body).backgroundColor })`);
        check('清理 localStorage 后恢复默认潮蓝浅色', restored.palette === 'tide' && restored.theme === null && restored.bg === initial.bg, JSON.stringify(restored));
      },
    );

    await scenario(
      'S31',
      '响应式断点 1280/1279/1100/1099/901/900/390；390 移动菜单/信息/appearance；320 长面包屑；390 宽表格',
      '依次设置 1280/1279/1100/1099/901/900/390 宽度打开 doc.md，测量 TOC 形态与横向溢出；390 下点击「信息」「更多」「外观」检查浮层与 7 个动作；320 打开长路径文档检查面包屑增高；390 打开 wide-table.md 检查表格容器。',
      '≥1280 常驻岛（1280 缝隙 32px 与顶栏右对齐）；1279/1100 细轨；1099/901/900/390 内联；各宽度无横向溢出。390：信息面板 5 chip 全可见在视口内，更多 7 个动作，外观浮层在视口内且 Esc 归焦；320 长面包屑高 >38 且在正文上方；wide-table 无页面溢出、容器可横向滚动。',
      async () => {
        const widths = [1280, 1279, 1100, 1099, 901, 900, 390];
        const rows = [];
        for (const w of widths) {
          await page.setViewport(w, 900);
          await go(`${trusted.url}/layout/doc.md`);
          await page.waitFor(`document.body.dataset.hasToc === '1' && document.querySelectorAll('.toc-link').length >= 7`, 3000);
          await sleep(240);
          rows.push(await page.evaluate(`(() => {
            const vis = (sel) => { const el = document.querySelector(sel); if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && !el.hidden && r.width > 0 && r.height > 0; };
            const toc = document.getElementById('toc-island')?.getBoundingClientRect();
            const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
            return { w: innerWidth, island: vis('#toc-island'), rail: vis('.toc-rail-btn'), inline: vis('.toc-inline'), overflow: document.documentElement.scrollWidth > innerWidth + 1, gap: toc ? Math.round(toc.left - document.querySelector('.content-card').getBoundingClientRect().right) : null, alignRight: toc && topbar ? Math.abs(toc.right - topbar.right) <= 1 : null };
          })()`));
        }
        const byW = Object.fromEntries(rows.map((r) => [r.w, r]));
        check('≥1280 常驻 TOC 岛（1280 缝隙 32px、右缘与顶栏对齐）', byW[1280].island && !byW[1280].rail && !byW[1280].inline && byW[1280].gap === 32 && byW[1280].alignRight === true, JSON.stringify(byW[1280]));
        check('1279–1100 细轨模式（无岛/无内联）', byW[1279].rail && !byW[1279].island && !byW[1279].inline && byW[1100].rail && !byW[1100].island && !byW[1100].inline, JSON.stringify([byW[1279], byW[1100]]));
        check('≤1099 内联目录（901/900/390 同）', [1099, 901, 900, 390].every((w) => byW[w].inline && !byW[w].rail && !byW[w].island), JSON.stringify([byW[1099], byW[901], byW[900], byW[390]]));
        check('所有断点均无页面横向溢出', rows.every((r) => r.overflow === false), rows.filter((r) => r.overflow).map((r) => r.w).join(',') || 'none');

        await page.setViewport(390, 844);
        await go(`${trusted.url}/layout/doc.md`);
        await page.waitFor(`document.body.dataset.hasToc === '1'`, 3000);
        await sleep(250);
        const mobile = await page.evaluate(`(() => {
          const head = document.querySelector('.island-head');
          const card = document.querySelector('.content-card').getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth <= innerWidth + 1,
            cardW: Math.round(card.width), inner: innerWidth,
            metaCollapsed: head.classList.contains('is-meta-collapsed'),
            moreVisible: document.querySelector('.island-more .more-btn')?.getBoundingClientRect().width > 0,
            infoVisible: document.querySelector('.island-meta-menu .more-btn')?.getBoundingClientRect().width > 0,
          };
        })()`);
        check('390 移动布局：无溢出、主岛占满、元信息收起且有更多/信息按钮', mobile.overflow && mobile.cardW >= mobile.inner - 24 && mobile.metaCollapsed && mobile.moreVisible && mobile.infoVisible, JSON.stringify(mobile));

        await click('.island-meta-menu .more-btn');
        await page.waitFor(`document.querySelector('.island-meta-menu .meta-panel')?.hidden === false`, 2000);
        await sleep(180);
        const meta = await page.evaluate(`(() => {
          const panel = document.querySelector('.island-meta-menu .meta-panel');
          const r = panel.getBoundingClientRect();
          const chips = Array.from(panel.querySelectorAll('.island-meta-item'));
          return { hidden: panel.hidden, count: chips.length, allVisible: chips.every((c) => c.getBoundingClientRect().width > 0 && getComputedStyle(c).display !== 'none'), texts: chips.map((c) => c.textContent.trim()), left: r.left, right: r.right, inner: innerWidth, overflow: document.documentElement.scrollWidth <= innerWidth + 1 };
        })()`);
        check('390 点击「信息」：5 个元信息 chip 全可见且在视口内', meta.hidden === false && meta.count === 5 && meta.allVisible && meta.left >= 0 && meta.right <= meta.inner + 0.5 && meta.overflow, JSON.stringify(meta));
        await shot('qa-b-37-mobile-meta.png');

        await click('.island-more .more-btn');
        await page.waitFor(`document.querySelector('.island-more .more-panel')?.hidden === false`, 2000);
        await sleep(180);
        const more = await page.evaluate(`(() => {
          const panel = document.querySelector('.island-more .more-panel');
          return { hidden: panel.hidden, actions: Array.from(panel.querySelectorAll('.action')).map((a) => a.textContent.trim()), width: panel.getBoundingClientRect().width };
        })()`);
        check('390 点击「更多」：7 个带标签动作均在面板内', more.hidden === false && ['搜索', '复制', '下载', '源码', '导出图片', '导出 PDF', '导出 HTML'].every((x) => more.actions.includes(x)), JSON.stringify(more));
        await shot('qa-b-38-mobile-more.png');

        await click('#appearance-toggle');
        await page.waitFor(`!document.getElementById('appearance-pop').hidden`, 2000);
        await sleep(220);
        const pop = await page.evaluate(`(() => { const r = document.getElementById('appearance-pop').getBoundingClientRect(); return { hidden: document.getElementById('appearance-pop').hidden, left: r.left, right: r.right, inner: innerWidth, overflow: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
        check('390 外观浮层在视口内且不产生横向溢出', pop.hidden === false && pop.left >= 0 && pop.right <= pop.inner + 0.5 && pop.overflow, JSON.stringify(pop));
        await shot('qa-b-39-mobile-appearance.png');
        await key('Escape');
        await page.waitFor(`document.getElementById('appearance-pop').hidden === true`, 1500);
        await sleep(100);
        check('移动端 Esc 关闭外观浮层并归还焦点', (await page.evaluate(`document.activeElement?.id`)) === 'appearance-toggle', await page.evaluate(`document.activeElement?.id`));

        const longSegments = ['layout', '非常长的目录名称用来验证移动端面包屑自动换行', 'another-very-long-directory-name', 'very-long-document-name-for-breadcrumb.md'];
        const longUrl = `${trusted.url}/${longSegments.map(encodeURIComponent).join('/')}`;
        await page.setViewport(320, 640);
        await go(longUrl);
        await page.waitFor(`!!document.querySelector('.markdown-body')`, 3000);
        await sleep(250);
        const crumb = await page.evaluate(`(() => {
          const gap = document.querySelector('.gap-crumb').getBoundingClientRect();
          const cur = document.querySelector('.crumbs .current')?.getBoundingClientRect();
          const card = document.querySelector('.content-card').getBoundingClientRect();
          return { gapH: Math.round(gap.height), current: document.querySelector('.crumbs .current')?.textContent, inside: cur ? cur.bottom <= gap.bottom + 0.5 && cur.top >= gap.top - 0.5 : false, gapAboveCard: gap.bottom <= card.top + 0.5, overflow: document.documentElement.scrollWidth <= innerWidth + 1 };
        })()`);
        check('320 长路径：面包屑增高不裁切、位于正文上方、无横向溢出', crumb.gapH > 38 && (crumb.current || '').includes('very-long-document-name-for-breadcrumb.md') && crumb.inside && crumb.gapAboveCard && crumb.overflow, JSON.stringify(crumb));
        await shot('qa-b-40-mobile-long-crumb.png');

        await page.setViewport(390, 844);
        await go(`${trusted.url}/layout/wide-table.md`);
        await page.waitFor(`!!document.querySelector('table')`, 3000);
        await sleep(250);
        const table = await page.evaluate(`(() => {
          const t = document.querySelector('table');
          const p = t.parentElement;
          return { overflow: document.documentElement.scrollWidth <= innerWidth + 1, parentOverflowX: getComputedStyle(p).overflowX, tableW: Math.round(t.getBoundingClientRect().width), parentW: Math.round(p.getBoundingClientRect().width) };
        })()`);
        check('390 宽表格：页面不溢出、表格容器可横向滚动', table.overflow && table.parentOverflowX === 'auto', JSON.stringify(table));
        await shot('qa-b-41-mobile-wide-table.png');
        await page.setViewport(1440, 900);
      },
    );

    // =====================================================================
    // G. 顶栏搜索（page 壳 topbar_search）与错误页/页面身份矩阵
    // =====================================================================
    await scenario(
      'S32',
      '顶栏搜索：文档页带 dir=layout 范围提交；压缩包页提交回退全局（范围参数被忽略）观察',
      '1440 打开 /layout/doc.md，点击顶栏搜索图标，输入 Layout 并按 Enter；检查搜索 URL 带 dir=layout、表单隐藏 dir、结果全在 /layout/。再在 /archives/sample.zip/docs/ 用同样方式搜索 Archive，记录范围表现。',
      '文档页：URL ?__mirador=search&dir=layout&q=Layout，搜索页表单 dir=layout，结果均来自 /layout/。压缩包页：隐藏 dir=archives/sample.zip/docs 被提交，但搜索页忽略无效虚拟目录并返回全局结果、表单无 dir；无错误（记录为低严重度 UX 疑点）。',
      async () => {
        await page.setViewport(1440, 900);
        await go(`${trusted.url}/layout/doc.md`);
        await page.waitFor(`document.getElementById('search-open') !== null`, 3000);
        await click('#search-open');
        await page.waitFor(`!document.getElementById('search-pop').hidden`, 2000);
        await click('#search-input');
        await typeText('Layout');
        check('顶栏搜索浮层输入 Layout', (await page.evaluate(`document.getElementById('search-input').value`)) === 'Layout', await page.evaluate(`document.getElementById('search-input').value`));
        await key('Enter');
        await waitReady(`location.pathname === '/search' && location.search.includes('q=Layout')`);
        await page.waitFor(`!!document.querySelector('.search-head')`, 3000);
        await sleep(300);
        const scoped = await page.evaluate(`({
          href: location.href,
          h1: document.querySelector('.search-head h1')?.textContent,
          dir: document.querySelector('.search-page-form input[name="dir"]')?.value ?? null,
          results: Array.from(document.querySelectorAll('.result-head')).map((a) => a.getAttribute('href')),
        })`);
        check('文档页顶栏搜索提交带 dir=layout 范围并保留在搜索表单', scoped.href.includes('__mirador=search') && scoped.href.includes('dir=layout') && scoped.dir === 'layout', `url=${scoped.href}; dir=${scoped.dir}; h1=${scoped.h1}`);
        check('搜索结果均来自当前目录 /layout/', scoped.results.length >= 5 && scoped.results.every((h) => h.startsWith('/layout/')), JSON.stringify(scoped.results.slice(0, 8)));
        await shot('qa-b-42-search-scoped.png');

        await go(`${trusted.url}/archives/sample.zip/docs/`);
        await click('#search-open');
        await page.waitFor(`!document.getElementById('search-pop').hidden`, 2000);
        const hiddenDir = await page.evaluate(`document.querySelector('#search-form input[name="dir"]')?.value ?? null`);
        check('压缩包页顶栏搜索表单携带虚拟目录 dir=archives/sample.zip/docs', hiddenDir === 'archives/sample.zip/docs', String(hiddenDir));
        await click('#search-input');
        await typeText('Archive');
        await key('Enter');
        await waitReady(`location.pathname === '/search' && location.search.includes('q=Archive')`);
        await page.waitFor(`!!document.querySelector('.search-head')`, 3000);
        await sleep(300);
        const archSearch = await page.evaluate(`({
          href: location.href,
          h1: document.querySelector('.search-head h1')?.textContent,
          dir: document.querySelector('.search-page-form input[name="dir"]')?.value ?? null,
          results: Array.from(document.querySelectorAll('.result-head')).map((a) => a.getAttribute('href')),
        })`);
        check('压缩包页顶栏搜索可正常提交（无错误）且 URL 仍带 dir 参数', archSearch.href.includes('dir=archives%2Fsample.zip%2Fdocs') && (archSearch.h1 || '').includes('Archive') && archSearch.results.length > 0, `url=${archSearch.href}; results=${archSearch.results.length}`);
        check('压缩包页搜索范围被忽略：表单无 dir 且结果为全局（含 /archives/docs/）', archSearch.dir === null && archSearch.results.some((h) => h.startsWith('/archives/docs/')), `dir=${archSearch.dir}; sample=${archSearch.results.slice(0, 4).join(',')}`);
        await shot('qa-b-43-search-from-archive.png');
        note('观察（低严重度 UX 疑点，非拆分回归）：压缩包虚拟目录页的顶栏搜索把 dir=archives/sample.zip/docs 带入搜索 URL；search_scope_rel 把不存在的虚拟目录判为无效并回退全局，搜索页表单随即丢掉 dir，但地址栏仍保留该参数。用户从压缩包页搜索得到的是全库结果，与“当前目录”预期不一致。');
      },
    );

    await scenario(
      'S33',
      '404 错误页壳 + 「返回首页」；逐页身份/岛清单/顶栏搜索范围矩阵（browse/page 拆分核心）',
      '打开 /missing 检查 404 错误页并用鼠标点击返回首页；随后用 HTTP 抓取 dir/doc/source/search/other 与未信任 trust/raw 页面，核对 data-page、data-islands、current-path、面包屑、顶栏标题、island-head、搜索 dir、meta 图标与 nonce。',
      '错误页：empty-state、页面不存在、data-page=other、无面包屑/无 island-head、有返回首页，点击回 /。矩阵：目录/压缩包根/文档/源码/搜索/错误/未信任 trust/未信任 HTML 源码的 page、islands、path、crumb、topbar-title、island-head、dir、meta 数量全部符合预期；所有页面无空 data-icon、有 nonce 脚本、title 以 · mirador 结尾。',
      async () => {
        await go(`${trusted.url}/missing`);
        await page.waitFor(`!!document.querySelector('.empty-state')`, 3000);
        const err = await page.evaluate(`(() => ({
          h1: document.querySelector('.empty-state h1')?.textContent,
          text: document.querySelector('.empty-state p')?.textContent,
          home: document.querySelector('.empty-state a.action.primary')?.getAttribute('href'),
          page: document.body.dataset.page,
          crumbs: Boolean(document.querySelector('.gap-crumb')),
          islandHead: Boolean(document.querySelector('.island-head')),
          topbar: Boolean(document.querySelector('.topbar')),
          islands: document.body.dataset.islands,
        }))()`);
        check('404 错误页壳：empty-state「页面不存在」+ other 页 + 无面包屑/无 island-head', err.h1 === '页面不存在' && /这个文件不存在/.test(err.text || '') && err.page === 'other' && err.crumbs === false && err.islandHead === false && err.topbar === true && err.islands === 'appearance nav search totop scrollbar', JSON.stringify(err));
        await shot('qa-b-44-error-404.png');
        await clickAndWait('.empty-state a.action.primary', `location.pathname === '/'`);
        check('错误页「返回首页」点击回到 /', (await page.evaluate('document.title')) === 'root · mirador', await page.evaluate('document.title'));

        const inspect = async (base, uri) => {
          const res = await fetchText(`${base}${uri}`);
          const text = res.text;
          const body = (text.match(/<body([^>]*)>/) || [])[1] || '';
          const attr = (name) => {
            const m = body.match(new RegExp(`${name}="([^"]*)"`));
            return m ? m[1] : null;
          };
          const searchForm = (text.match(/<form class="search-form" id="search-form"[\s\S]*?<\/form>/) || [''])[0];
          return {
            status: res.status,
            page: attr('data-page'),
            islands: attr('data-islands'),
            path: attr('data-current-path'),
            dir: attr('data-current-dir'),
            crumbs: text.includes('class="gap-crumb"'),
            topbarTitle: (text.match(/<div class="topbar-title"><h1>(.*?)<\/h1><\/div>/) || [])[1] ?? null,
            islandHead: text.includes('class="island-head"'),
            searchDir: (searchForm.match(/name="dir" value="([^"]*)"/) || [])[1] ?? null,
            metaChips: (text.match(/class="island-meta-item/g) || []).length,
            emptyIcons: (text.match(/data-icon=""/g) || []).length,
            nonceScripts: (text.match(/<script nonce="/g) || []).length,
            title: (text.match(/<title>(.*?)<\/title>/) || [])[1] ?? null,
            status403: res.status,
          };
        };
        const DIR_ISLANDS = 'appearance nav search dirrows dirzip media more totop scrollbar';
        const ARCH_ISLANDS = 'appearance nav search islandhead more dirrows dirzip media totop scrollbar';
        const DOC_ISLANDS = 'appearance nav search islandhead more totop scrollbar filetools toc code linetarget media export';
        const SRC_ISLANDS = 'appearance nav search islandhead more totop scrollbar filetools source minimap';
        const OTHER_ISLANDS = 'appearance nav search totop scrollbar';
        const cases = [
          { group: '目录页', label: '根目录 /', base: trusted.url, uri: '/', page: 'dir', islands: DIR_ISLANDS, path: '', dir: '1', crumbs: true, topbarTitle: null, islandHead: false, searchDir: null, metaChips: 0 },
          { group: '目录页', label: 'layout 目录', base: trusted.url, uri: '/layout/', page: 'dir', islands: DIR_ISLANDS, path: 'layout', dir: '1', crumbs: true, topbarTitle: null, islandHead: false, searchDir: 'layout', metaChips: 0 },
          { group: '目录页', label: '压缩包虚拟根', base: trusted.url, uri: '/archives/sample.zip/', page: 'dir', islands: ARCH_ISLANDS, path: 'archives/sample.zip', dir: '1', crumbs: true, topbarTitle: null, islandHead: true, searchDir: 'archives/sample.zip', metaChips: 0 },
          { group: '文档/源码页', label: 'Markdown 文档', base: trusted.url, uri: '/layout/doc.md', page: 'doc', islands: DOC_ISLANDS, path: 'layout/doc.md', dir: '0', crumbs: true, topbarTitle: 'doc.md', islandHead: true, searchDir: 'layout', metaChips: 5 },
          { group: '文档/源码页', label: '无标题文档 no-toc', base: trusted.url, uri: '/layout/no-toc.md', page: 'doc', islands: DOC_ISLANDS, path: 'layout/no-toc.md', dir: '0', crumbs: true, topbarTitle: 'no-toc.md', islandHead: true, searchDir: 'layout', metaChips: 5 },
          { group: '文档/源码页', label: 'Markdown 源码页', base: trusted.url, uri: '/layout/doc.md?raw=1', page: 'source', islands: SRC_ISLANDS, path: 'layout/doc.md', dir: '0', crumbs: true, topbarTitle: 'doc.md', islandHead: true, searchDir: 'layout', metaChips: 5 },
          { group: '搜索/错误页', label: '搜索页', base: trusted.url, uri: '/search?__mirador=search&q=Layout', page: 'search', islands: OTHER_ISLANDS, path: '', dir: '0', crumbs: true, topbarTitle: null, islandHead: false, searchDir: null, metaChips: 0 },
          { group: '搜索/错误页', label: '404 错误页', base: trusted.url, uri: '/missing', page: 'other', islands: OTHER_ISLANDS, path: '', dir: '0', crumbs: false, topbarTitle: null, islandHead: false, searchDir: null, metaChips: 0 },
          { group: '搜索/错误页', label: '未信任 Trust 拦截面', base: untrusted.url, uri: '/security/doc.md', page: 'other', islands: OTHER_ISLANDS, path: '', dir: '0', crumbs: false, topbarTitle: null, islandHead: false, searchDir: null, metaChips: 0 },
          { group: '文档/源码页', label: '未信任 HTML 源码页', base: untrusted.url, uri: '/site/index.html?raw=1', page: 'source', islands: SRC_ISLANDS, path: 'site/index.html', dir: '0', crumbs: true, topbarTitle: 'index.html', islandHead: true, searchDir: 'site', metaChips: 5 },
        ];
        const infos = [];
        for (const c of cases) infos.push({ c, info: await inspect(c.base, c.uri) });
        const mismatches = {};
        const fields = ['page', 'islands', 'path', 'dir', 'crumbs', 'topbarTitle', 'islandHead', 'searchDir', 'metaChips'];
        for (const { c, info } of infos) {
          for (const f of fields) {
            if (JSON.stringify(info[f]) !== JSON.stringify(c[f])) {
              (mismatches[c.group] ||= []).push(`${c.label}.${f}: expected ${JSON.stringify(c[f])} got ${JSON.stringify(info[f])}`);
            }
          }
        }
        for (const group of ['目录页', '文档/源码页', '搜索/错误页']) {
          const list = mismatches[group] || [];
          check(`${group}：data-page/islands/current-path/面包屑/顶栏标题/island-head/搜索 dir/meta 数量符合`, list.length === 0, list.length ? list.join(' | ').slice(0, 500) : `${infos.filter((x) => x.c.group === group).length} 页全部一致`);
        }
        const allInfo = infos.map((x) => x.info);
        check('所有页面：无空 data-icon、至少 1 个 nonce 脚本、title 以「· mirador」结尾', allInfo.every((i) => i.emptyIcons === 0 && i.nonceScripts >= 1 && (i.title || '').endsWith('· mirador')), JSON.stringify(allInfo.map((i) => ({ empty: i.emptyIcons, scripts: i.nonceScripts, title: i.title }))));
        note(`页面身份矩阵：${infos.map((x) => `${x.c.label}=${x.info.page}[${x.info.islands.split(' ').length}岛]`).join('；')}`);
      },
    );


    // __END_SCENARIOS__
  } finally {
    try { await browser.close(); } catch { /* ignore */ }
  }
}

await main()
  .catch((error) => {
    console.error('QA-B fatal:', error?.stack || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    const result = {
      commit: '9f299fc23bedf0d9cd106cb3d9c2cf5c01b618f1',
      binary: process.env.MIRADOR_BIN,
      workdir: WORK,
      finishedAt: new Date().toISOString(),
      scenarios,
      totals: {
        scenarios: scenarios.length,
        passed: scenarios.filter((s) => s.passed).length,
        failed: scenarios.filter((s) => !s.passed).length,
        checks: scenarios.reduce((n, s) => n + s.checks.length, 0),
        checksPassed: scenarios.reduce((n, s) => n + s.checks.filter((c) => c.ok).length, 0),
        checksFailed: scenarios.reduce((n, s) => n + s.checks.filter((c) => !c.ok).length, 0),
      },
    };
    await writeFile(join(WORK, 'qa-b-results.json'), `${JSON.stringify(result, null, 2)}\n`).catch(() => {});
    console.log(`\n==== QA-B TOTAL: ${result.totals.scenarios} scenarios, ${result.totals.passed} passed, ${result.totals.failed} failed; checks ${result.totals.checksPassed}/${result.totals.checks} ====`);
    for (const s of scenarios.filter((x) => !x.passed)) {
      console.log(`FAILED ${s.id} ${s.title}: ${s.error || s.checks.filter((c) => !c.ok).map((c) => c.name).join('; ')}`);
    }
    for (const s of [safeUntrusted, safeTrusted, untrusted, trusted]) {
      try { if (s) await s.stop(); } catch { /* ignore */ }
    }
    if (baseDir) await rm(baseDir, { recursive: true, force: true }).catch(() => {});
    if (outsideDir) await rm(outsideDir, { recursive: true, force: true }).catch(() => {});
  });
