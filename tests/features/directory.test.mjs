import { FIXTURES, startServer, launchBrowser, fetchText } from './harness.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'directory/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/`);
    check.includes('directory header present', await page.html(), 'class="dir-head"');
    check.eq('sort controls present', await page.evaluate(`['name','size','time'].every((k) => document.querySelector('[data-sort="' + k + '"]') !== null)`), true);
    check.eq('folders and files listed', await page.evaluate(`document.querySelectorAll('.dir-row').length >= 10`), true);
    check.eq('file type icons rendered', await page.evaluate(`document.querySelectorAll('.file-type-icon').length >= 8`), true);
    check.eq('media row marked', await page.evaluate(`document.querySelector('.dir-row[data-media="image"]') !== null`), true);
    await page.goto(`${server.url}/sub/`);
    check.includes('no implicit index', await page.html(), 'index.html');
    check.includes('no group headings', await page.html(), 'class="dir-list"');
    const redirect = await fetch(`${server.url}/sub`, { redirect: 'manual' });
    check.eq('directory missing slash redirects', redirect.status, 301);
    const fileSlash = await fetch(`${server.url}/a.md/`);
    check.eq('file trailing slash is 404', fileSlash.status, 404);
    const dl = await fetch(`${server.url}/sample.rs?download=1`);
    check.includes('download disposition', dl.headers.get('content-disposition') || '', 'attachment');
    check.includes('download filename', dl.headers.get('content-disposition') || '', 'sample.rs');
    const zip = await fetch(`${server.url}/alpha/?zip=1`);
    check.eq('folder zip entry available', zip.status, 200);
    const pdf = await fetch(`${server.url}/sample.pdf`);
    check.includes('pdf inline mime', pdf.headers.get('content-type') || '', 'application/pdf');
    const img = await fetch(`${server.url}/image.png`);
    check.eq('image inline 200', img.status, 200);
    await page.goto(`${server.url}/a%23b.md`);
    check.includes('hash filename reachable', await page.html(), 'a#b.md');

    await page.setViewport(1440, 480);
    await page.goto(`${server.url}/`);
    check.eq('directory header sticky', await page.evaluate(`getComputedStyle(document.querySelector('.dir-head')).position`), 'sticky');
    check.eq('directory header opaque background', await page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('.dir-head')); return s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent'; })()`), true);
    check.eq('directory header flush at rest', await page.evaluate(`(() => { const card = document.querySelector('.content-card'); const head = document.querySelector('.dir-head'); const cr = card.getBoundingClientRect(); const hr = head.getBoundingClientRect(); return Math.abs(hr.top - (cr.top + card.clientTop)) <= 0.5; })()`), true);
    await page.evaluate(`(() => { const card = document.querySelector('.content-card'); card.scrollTop = 240; })()`);
    check.eq('directory header stays at card top after scroll', await page.waitFor(`(() => { const card = document.querySelector('.content-card'); const head = document.querySelector('.dir-head'); const cr = card.getBoundingClientRect(); const hr = head.getBoundingClientRect(); return card.scrollTop > 0 && Math.abs(hr.top - (cr.top + card.clientTop)) <= 0.5; })()`, 2000), true);
    check.eq('scrollbar stays inside island right edge', await page.evaluate(`(() => { const card = document.querySelector('.content-card').getBoundingClientRect(); const rail = document.querySelector('.card-scrollbar'); const thumb = rail.querySelector('.card-scrollbar-thumb'); return rail.getBoundingClientRect().right <= card.right - 8 && thumb.getBoundingClientRect().right <= card.right - 10; })()`), true);
    check.eq('back-to-top clears scrollbar gap', await page.evaluate(`(() => { const rail = document.querySelector('.card-scrollbar').getBoundingClientRect(); const top = document.querySelector('.totop').getBoundingClientRect(); return top.right <= rail.left - 8; })()`), true);

    await page.setViewport(1440, 700);
    await page.goto(`${server.url}/`);
    await page.evaluate(`window.__preventNav = (e) => { if (e.target.closest && e.target.closest('a')) e.preventDefault(); }; document.addEventListener('click', window.__preventNav, true);`);
    const hoverPt = await page.evaluate(`(() => { const nm = Array.from(document.querySelectorAll('.dir-row .nm')).find((el) => el.textContent === 'b.md'); const r = nm.getBoundingClientRect(); return { x: r.x + 30, y: r.y + r.height / 2 }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverPt.x, y: hoverPt.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hoverPt.x, y: hoverPt.y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hoverPt.x, y: hoverPt.y, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 80));
    check.eq('desktop row hover keeps rounded row highlight without filename outline', await page.evaluate(`(() => {
      const nm = Array.from(document.querySelectorAll('.dir-row .nm')).find((el) => el.textContent === 'b.md');
      const row = nm.closest('.dir-row');
      const s = getComputedStyle(nm);
      const rs = getComputedStyle(row);
      return row.matches(':hover') && rs.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.outlineStyle === 'none' && rs.outlineStyle === 'none';
    })()`), true);
    await page.evaluate(`document.removeEventListener('click', window.__preventNav, true)`);
    await page.setViewport(390, 600);
    await page.goto(`${server.url}/`);
    const beforeSort = await page.evaluate(`Array.from(document.querySelectorAll('.dir-row[data-file] .nm')).map((el) => el.textContent)`);
    const mobileDir = await page.evaluate(`(() => {
      const style = (selector) => getComputedStyle(document.querySelector(selector));
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const longRow = Array.from(document.querySelectorAll('.dir-row')).find((row) => (row.dataset.file || '').includes('非常非常长'));
      const nm = longRow?.querySelector('.nm');
      return {
        sizeDisplay: style('.dir-row .meta-size').display,
        timeDisplay: style('.dir-row .meta-time').display,
        headSizeDisplay: style('.dir-head .head-size').display,
        headTimeDisplay: style('.dir-head .head-time').display,
        sortSizeW: rect('.dir-head [data-sort="size"]').width,
        sortTimeW: rect('.dir-head [data-sort="time"]').width,
        labelsVisible: Array.from(document.querySelectorAll('.dir-row > .row-actions .dl-label')).every((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0),
        labelCount: document.querySelectorAll('.dir-row > .row-actions .dl-label').length,
        longName: nm?.textContent,
        longFits: Boolean(nm && nm.scrollHeight <= nm.clientHeight + 1 && nm.scrollWidth <= nm.clientWidth + 1),
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      };
    })()`);
    check.eq('mobile directory keeps size and time visible', mobileDir.sizeDisplay !== 'none' && mobileDir.timeDisplay !== 'none', true);
    check.eq('mobile directory keeps size/time sort controls visible', mobileDir.headSizeDisplay !== 'none' && mobileDir.headTimeDisplay !== 'none' && mobileDir.sortSizeW > 0 && mobileDir.sortTimeW > 0, true);
    check.eq('mobile row actions show text labels', mobileDir.labelCount >= 10 && mobileDir.labelsVisible, true);
    check.eq('mobile long filename wraps without clipping', mobileDir.longName?.includes('非常非常长') && mobileDir.longFits, true);
    check.eq('mobile directory has no horizontal overflow', mobileDir.overflow, true);
    await page.evaluate(`document.querySelector('.dir-head [data-sort="size"]').click()`);
    const afterSort = await page.evaluate(`Array.from(document.querySelectorAll('.dir-row[data-file] .nm')).map((el) => el.textContent)`);
    check.eq('mobile size sort reorders rows', JSON.stringify(beforeSort) !== JSON.stringify(afterSort), true);
    check.eq('mobile size sort marks header', await page.evaluate(`document.querySelector('.dir-head .head-size')?.getAttribute('aria-sort')`), 'ascending');
    await page.evaluate(`(() => { const card = document.querySelector('.content-card'); card.scrollTop = 240; })()`);
    check.eq('mobile directory header sticks at island top', await page.waitFor(`(() => { const card = document.querySelector('.content-card'); const head = document.querySelector('.dir-head').getBoundingClientRect(); const cr = card.getBoundingClientRect(); return card.scrollTop > 0 && Math.abs(head.top - (cr.top + card.clientTop)) <= 0.5; })()`, 2000), true);
    check.eq('mobile directory scrollbar stays inside island without page bounce', await page.waitFor(`(() => {
      const rail = document.querySelector('.card-scrollbar');
      const cardEl = document.querySelector('.content-card');
      const cs = getComputedStyle(cardEl);
      if (!rail || !rail.classList.contains('is-scrolling')) return false;
      const card = cardEl.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      const thumb = rail.querySelector('.card-scrollbar-thumb').getBoundingClientRect();
      return cs.overflowY === 'auto' && cs.overscrollBehaviorY === 'none' && getComputedStyle(rail).display !== 'none' &&
        rr.right <= card.right - 8 && rr.left >= card.left + 8 && thumb.right <= card.right - 10 &&
        rr.top >= card.top + 4 && rr.bottom <= card.bottom - 4;
    })()`, 2000), true);
    await page.goto(`${server.url}/`);
    await page.evaluate(`Array.from(document.querySelectorAll('.dir-row')).find((row) => row.dataset.kind === 'dir').querySelector('.meta-size').click()`);
    check.eq('mobile folder row metadata opens folder', await page.waitFor(`location.pathname.endsWith('/alpha/')`, 3000), true);
    await page.goto(`${server.url}/`);
    await page.evaluate(`Array.from(document.querySelectorAll('.dir-row')).find((row) => row.dataset.file === 'a.md').querySelector('.file-icon').click()`);
    check.eq('mobile file row icon opens file', await page.waitFor(`location.pathname.endsWith('/a.md')`, 3000), true);
    await page.goto(`${server.url}/`);
    await page.evaluate(`Array.from(document.querySelectorAll('.dir-row')).find((row) => row.dataset.file === 'b.md').querySelector('.meta-time').click()`);
    check.eq('mobile file row metadata opens file', await page.waitFor(`location.pathname.endsWith('/b.md')`, 3000), true);
    await page.goto(`${server.url}/sub/`);
    await page.evaluate(`document.querySelector('.dir-row[data-file="index.html"] .row-actions a[href*="?raw=1"]').click()`);
    check.eq('mobile row source action keeps its own target', await page.waitFor(`location.pathname.endsWith('/sub/index.html') && location.search.includes('raw=1')`, 3000), true);
    await page.setViewport(390, 600);
    await page.goto(`${server.url}/`);
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await page.evaluate(`window.__preventNav = (e) => { if (e.target.closest && e.target.closest('a')) e.preventDefault(); }; document.addEventListener('click', window.__preventNav, true);`);
    const pressPt = await page.evaluate(`(() => { const row = Array.from(document.querySelectorAll('.dir-row')).find((r) => r.dataset.kind === 'dir'); const r = row.querySelector('.meta-size').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pressPt.x, y: pressPt.y, id: 1, force: 1 }] });
    await new Promise((r) => setTimeout(r, 80));
    check.eq('mobile row press shows whole-row highlight', await page.evaluate(`(() => { const row = Array.from(document.querySelectorAll('.dir-row')).find((r) => r.dataset.kind === 'dir'); return row.classList.contains('is-pressed') && getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)'; })()`), true);
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 120));
    check.eq('mobile row press highlight stays briefly after release', await page.evaluate(`Array.from(document.querySelectorAll('.dir-row')).find((r) => r.dataset.kind === 'dir').classList.contains('is-pressed')`), true);
    await new Promise((r) => setTimeout(r, 500));
    check.eq('mobile row press highlight clears if navigation is blocked', await page.evaluate(`!Array.from(document.querySelectorAll('.dir-row')).find((r) => r.dataset.kind === 'dir').classList.contains('is-pressed')`), true);
    await page.evaluate(`document.removeEventListener('click', window.__preventNav, true)`);
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await page.setViewport(320, 640);
    await page.goto(`${server.url}/`);
    check.eq('320 directory keeps fields and stays within viewport', await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1 && getComputedStyle(document.querySelector('.dir-row .meta-size')).display !== 'none' && getComputedStyle(document.querySelector('.dir-row .meta-time')).display !== 'none' && document.querySelector('.dir-head .head-size').getBoundingClientRect().width > 0`), true);
    await page.setViewport(512, 600);
    await page.goto(`${server.url}/beta/inner/note.txt`);
    check.eq('mobile short source island fills viewport', await page.waitFor(`(() => {
      const card = document.querySelector('.content-card').getBoundingClientRect();
      return card.width >= window.innerWidth - 24 && card.bottom >= window.innerHeight - 64 && card.bottom <= window.innerHeight + 1 && card.height >= window.innerHeight * 0.65;
    })()`, 2000), true);
    await page.evaluate(`document.querySelector('.island-more .more-btn').click()`);
    check.eq('mobile more menu is not clipped by short island', await page.waitFor(`(() => {
      const panel = document.querySelector('.island-more .more-panel');
      const card = document.querySelector('.content-card').getBoundingClientRect();
      if (!panel || panel.hidden) return false;
      const actions = Array.from(panel.querySelectorAll('.action'));
      const last = actions[actions.length - 1]?.getBoundingClientRect();
      return Boolean(last) && last.bottom <= card.bottom && last.bottom <= window.innerHeight;
    })()`, 2000), true);

    // #203: empty directory states and parent navigation. A dedicated temp root
    // keeps truly-empty and filtered-empty directories deterministic without
    // writing into the committed fixture.
    const emptyRoot = await mkdtemp(join(tmpdir(), 'mirador-directory-empty-'));
    const emptyRootOnly = await mkdtemp(join(tmpdir(), 'mirador-directory-empty-root-'));
    const safeRoot = await mkdtemp(join(tmpdir(), 'mirador-directory-safe-'));
    let emptyServer;
    let rootEmptyServer;
    let safeServer;
    try {
      await mkdir(join(emptyRoot, 'empty'));
      await mkdir(join(emptyRoot, 'parent', 'child-empty'), { recursive: true });
      await mkdir(join(emptyRoot, 'filtered', '.hidden'), { recursive: true });
      await writeFile(join(emptyRoot, 'filtered', '.hidden', '.keep'), 'hidden\n');
      await mkdir(join(emptyRoot, 'filtered', 'node_modules'), { recursive: true });
      await writeFile(join(emptyRoot, 'filtered', 'node_modules', 'x.js'), 'module.exports = 1;\n');
      await mkdir(join(emptyRoot, 'skipped-only', 'node_modules'), { recursive: true });
      await writeFile(join(emptyRoot, 'skipped-only', 'node_modules', 'x.js'), '');
      await mkdir(join(emptyRoot, 'safe-only'), { recursive: true });
      await writeFile(join(emptyRoot, 'safe-only', 'note.txt'), 'not shown when safe\n');
      await mkdir(join(emptyRoot, 'filled'), { recursive: true });
      await writeFile(join(emptyRoot, 'filled', 'a.md'), '# A\n');
      await mkdir(join(emptyRoot, '中文 目录', '空'), { recursive: true });
      await mkdir(join(safeRoot, 'safe-only'), { recursive: true });
      await writeFile(join(safeRoot, 'safe-only', 'note.txt'), 'hidden in safe mode\n');
      await writeFile(join(safeRoot, 'allowed.md'), '# Allowed\n');
      emptyServer = await startServer({ root: emptyRoot });
      rootEmptyServer = await startServer({ root: emptyRootOnly });
      safeServer = await startServer({ root: safeRoot, mode: 'trusted', extraArgs: ['--safe'] });

      await page.setViewport(1440, 900);
      const emptyGeometry = () => page.evaluate(`(() => {
        const state = document.querySelector('.empty-state');
        const circle = state?.querySelector('.empty-icon');
        const glyph = circle?.querySelector('.icon');
        const card = document.querySelector('.content-card');
        if (!state || !circle || !glyph || !card) return null;
        const c = circle.getBoundingClientRect();
        const g = glyph.getBoundingClientRect();
        const s = state.getBoundingClientRect();
        const k = card.getBoundingClientRect();
        return {
          circle: { width: c.width, height: c.height, cx: c.left + c.width / 2, cy: c.top + c.height / 2 },
          glyph: { width: g.width, height: g.height, cx: g.left + g.width / 2, cy: g.top + g.height / 2 },
          dx: Math.abs((c.left + c.width / 2) - (g.left + g.width / 2)),
          dy: Math.abs((c.top + c.height / 2) - (g.top + g.height / 2)),
          marginBottom: getComputedStyle(glyph).marginBottom,
          circleTop: c.top, top: c.top + c.height, cardTop: k.top,
          stateCenter: s.top + s.height / 2, cardCenter: k.top + k.height / 2,
          overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        };
      })()`);
      await page.goto(`${emptyServer.url}/empty/`);
      check.eq('empty directory renders redesigned empty state', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        if (!el) return false;
        return el.classList.contains('empty-a') && el.dataset.emptyKind === 'empty' &&
          el.dataset.emptyFiltered === '0' && el.dataset.emptyState === 'shallow' &&
          el.querySelector('h1')?.textContent === '此目录为空' &&
          el.querySelector('.empty-desc')?.textContent === '该目录中暂无文件或子目录。' &&
          el.querySelector('.empty-icon .icon')?.dataset.icon === 'folder' &&
          !el.querySelector('.trust-icon') &&
          !document.querySelector('.dir-list') && !document.querySelector('.dir-head');
      })()`), true);
      const shallowGeometry = await emptyGeometry();
      check.eq('1440 empty icon is geometrically centered in its 72px circle', Boolean(shallowGeometry) &&
        shallowGeometry.circle.width === 72 && shallowGeometry.circle.height === 72 &&
        shallowGeometry.glyph.width === 36 && shallowGeometry.glyph.height === 36 &&
        shallowGeometry.dx <= 0.5 && shallowGeometry.dy <= 0.5 && shallowGeometry.marginBottom === '0px', true, JSON.stringify(shallowGeometry));
      check.eq('1440 empty state sits in the vertical middle of the content island', Boolean(shallowGeometry) &&
        Math.abs(shallowGeometry.stateCenter - shallowGeometry.cardCenter) <= 2 && shallowGeometry.overflow, true, JSON.stringify(shallowGeometry));
      check.eq('empty state never leaks old colloquial copy or internal filter rules', await page.evaluate(`(() => {
        const text = document.querySelector('.empty-state')?.textContent || '';
        return ['这里还是空的', '看看别处', 'node_modules', '隐藏或跳过', '被过滤'].every((word) => !text.includes(word));
      })()`), true);
      check.eq('empty directory primary action returns to parent', await page.evaluate(`(() => {
        const a = document.querySelector('[data-empty-action="parent"]');
        return !!a && a.getAttribute('href') === '/' && a.classList.contains('primary') && a.textContent.includes('返回上一级');
      })()`), true);
      check.eq('empty root-level directory has no separate home action', await page.evaluate(`document.querySelector('[data-empty-action="home"]') === null`), true);
      await page.evaluate(`document.querySelector('[data-empty-action="parent"]').click()`);
      check.eq('empty directory parent click lands on parent page', await page.waitFor(`location.pathname === '/' && Array.from(document.querySelectorAll('.dir-row[data-kind="dir"]')).some((row) => row.querySelector('.nm')?.textContent === 'parent')`, 3000), true);

      await page.goto(`${emptyServer.url}/parent/child-empty/`);
      check.eq('nested empty directory offers parent and home', await page.evaluate(`(() => {
        const parent = document.querySelector('[data-empty-action="parent"]');
        const home = document.querySelector('[data-empty-action="home"]');
        const el = document.querySelector('.empty-state');
        return parent?.getAttribute('href') === '/parent/' && home?.getAttribute('href') === '/' &&
          el?.dataset.emptyState === 'deep' && el?.dataset.emptyRoot === undefined &&
          el.querySelector('h1')?.textContent === '此目录为空' &&
          el.querySelector('.empty-desc')?.textContent === '该目录中暂无文件或子目录。';
      })()`), true);
      check.eq('deep empty state exposes a filled primary and a text secondary action', await page.evaluate(`(() => {
        const parent = document.querySelector('[data-empty-action="parent"]');
        const home = document.querySelector('[data-empty-action="home"]');
        const ps = getComputedStyle(parent);
        const hs = getComputedStyle(home);
        return parent.classList.contains('primary') && ps.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          !home.classList.contains('primary') && hs.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          hs.borderColor === 'rgba(0, 0, 0, 0)' && hs.color !== ps.color &&
          parent.getBoundingClientRect().height >= 42 && home.getBoundingClientRect().height >= 42;
      })()`), true);
      await page.evaluate(`document.querySelector('[data-empty-action="parent"]').click()`);
      check.eq('nested empty directory parent click returns up', await page.waitFor(`location.pathname === '/parent/' && Array.from(document.querySelectorAll('.dir-row[data-kind="dir"]')).some((row) => row.querySelector('.nm')?.textContent === 'child-empty')`, 3000), true);

      await page.goto(`${emptyServer.url}/filtered/`);
      check.eq('filtered-only directory is not called empty', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        const n = Number(el?.dataset.emptyFiltered);
        const text = el?.textContent || '';
        return el?.dataset.emptyKind === 'filtered' && el.dataset.emptyState === 'filtered' && n >= 1 &&
          el.querySelector('h1')?.textContent === '目录内容未显示' &&
          el.querySelector('.empty-desc')?.textContent === '该目录中暂无可显示的内容。' &&
          el.querySelector('.empty-chip')?.textContent.trim() === n + ' 项未显示' &&
          !text.includes('隐藏或跳过') && !text.includes('node_modules') && !text.includes('被过滤') &&
          !text.includes('这个目录是空的') && !text.includes('这里还是空的') &&
          document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/';
      })()`), true);
      await page.goto(`${emptyServer.url}/skipped-only/`);
      check.eq('SKIP_DIRS-only directory is filtered-empty', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        return el?.dataset.emptyKind === 'filtered' && el.dataset.emptyState === 'filtered' &&
          el.querySelector('.empty-chip')?.textContent.trim() === el.dataset.emptyFiltered + ' 项未显示' &&
          !el.textContent.includes('node_modules') && !el.textContent.includes('隐藏或跳过');
      })()`), true);

      await page.goto(`${emptyServer.url}/${encodeURIComponent('中文 目录')}/${encodeURIComponent('空')}/`);
      check.eq('encoded empty directory returns to encoded parent', await page.evaluate(`document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/%E4%B8%AD%E6%96%87%20%E7%9B%AE%E5%BD%95/'`), true);

      await page.goto(`${emptyServer.url}/filled/`);
      check.eq('filled directory keeps table header and rows', await page.evaluate(`!!document.querySelector('.dir-head') && !!document.querySelector('.dir-row[data-file="a.md"]') && document.querySelector('.empty-state') === null`), true);

      await page.goto(`${rootEmptyServer.url}/`);
      check.eq('empty root shows empty state without parent actions', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        return el?.dataset.emptyKind === 'empty' && el.dataset.emptyState === 'root' &&
          el.dataset.emptyRoot === '1' && el.classList.contains('empty-a') &&
          el.querySelector('h1')?.textContent === '根目录为空' &&
          el.querySelector('.empty-desc')?.textContent === '根目录中暂无文件或子目录，添加文件或文件夹后刷新页面即可查看。' &&
          document.querySelector('[data-empty-action]') === null &&
          !document.querySelector('.dir-list') && document.querySelectorAll('.empty-state .page-actions').length === 0;
      })()`), true);
      check.eq('empty root keeps the centered icon and formal copy', Boolean(await emptyGeometry()), true);

      await page.goto(`${safeServer.url}/safe-only/`);
      check.eq('safe-filtered directory is distinguished from true empty', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        const text = el?.textContent || '';
        const chip = el?.querySelector('.empty-chip');
        return el?.dataset.emptyKind === 'filtered' && el?.dataset.emptyState === 'safe' &&
          Number(el.dataset.emptyFiltered) >= 1 &&
          el.querySelector('h1')?.textContent === '安全模式已隐藏部分内容' &&
          el.querySelector('.empty-desc')?.textContent === '当前仅显示安全模式允许访问的内容。' &&
          chip?.classList.contains('is-safe') && chip.textContent.trim() === '安全模式 · ' + el.dataset.emptyFiltered + ' 项未显示' &&
          chip.querySelector('.icon')?.dataset.icon === 'lock' &&
          !text.includes('node_modules') && !text.includes('隐藏或跳过') && !text.includes('Markdown') &&
          document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/';
      })()`), true);
      check.eq('safe-filtered shallow directory keeps only the parent action', await page.evaluate(`document.querySelector('[data-empty-action="home"]') === null`), true);
      await page.goto(`${safeServer.url}/`);
      check.eq('safe server keeps allowed directory content', await page.evaluate(`!!document.querySelector('.dir-row[data-file="allowed.md"]') && document.querySelector('.empty-state') === null`), true);

      // 390 / 320: direction A stacks a full-width primary button over a
      // centered text secondary action, top-aligns the state and stays inside
      // the viewport; the icon shrinks to 64px / 30px but remains centered.
      await page.setViewport(390, 844);
      await page.goto(`${emptyServer.url}/parent/child-empty/`);
      const mobileGeometry = await emptyGeometry();
      check.eq('390 empty icon stays geometrically centered in its 64px circle', Boolean(mobileGeometry) &&
        mobileGeometry.circle.width === 64 && mobileGeometry.circle.height === 64 &&
        mobileGeometry.glyph.width === 30 && mobileGeometry.glyph.height === 30 &&
        mobileGeometry.dx <= 0.5 && mobileGeometry.dy <= 0.5 && mobileGeometry.marginBottom === '0px', true, JSON.stringify(mobileGeometry));
      check.eq('390 empty state top-aligns inside the content island', Boolean(mobileGeometry) &&
        Math.abs(mobileGeometry.circleTop - mobileGeometry.cardTop - 52) <= 1 && mobileGeometry.overflow, true, JSON.stringify(mobileGeometry));
      check.eq('390 empty actions stack with a full-width primary', await page.evaluate(`(() => {
        const parent = document.querySelector('[data-empty-action="parent"]');
        const home = document.querySelector('[data-empty-action="home"]');
        const state = document.querySelector('.empty-state');
        const pr = parent.getBoundingClientRect();
        const hr = home.getBoundingClientRect();
        const sr = state.getBoundingClientRect();
        return pr.width >= sr.width - 44 - 1 && pr.height >= 48 && hr.width < pr.width &&
          hr.height >= 40 && hr.left >= 0 && hr.right <= window.innerWidth + 0.5 &&
          Math.abs((hr.left + hr.width / 2) - (pr.left + pr.width / 2)) <= 1 &&
          pr.bottom <= hr.top;
      })()`), true);

      await page.setViewport(320, 720);
      await page.goto(`${emptyServer.url}/parent/child-empty/`);
      check.eq('320 empty state keeps both actions visible without horizontal overflow', await page.evaluate(`(() => {
        const state = document.querySelector('.empty-state');
        const actions = Array.from(document.querySelectorAll('[data-empty-action]'));
        return document.documentElement.scrollWidth <= window.innerWidth + 1 &&
          actions.length === 2 && actions.every((a) => { const r = a.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= window.innerWidth + 0.5; }) &&
          state.scrollWidth <= state.clientWidth + 1 && document.querySelector('.empty-icon .icon')?.dataset.icon === 'folder';
      })()`), true);

      // 无 JS：空态文案和返回链接仍由服务端直出，真实链接照常可用。
      await page.send('Emulation.setScriptExecutionDisabled', { value: true });
      await page.goto(`${emptyServer.url}/parent/child-empty/`);
      check.eq('no-JS empty state keeps server-rendered copy and real links', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        return el?.dataset.emptyState === 'deep' && el.querySelector('h1')?.textContent === '此目录为空' &&
          document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/parent/' &&
          document.querySelector('[data-empty-action="home"]')?.getAttribute('href') === '/';
      })()`), true);
      await page.send('Emulation.setScriptExecutionDisabled', { value: false });
    } finally {
      await emptyServer?.stop();
      await rootEmptyServer?.stop();
      await safeServer?.stop();
      await rm(emptyRoot, { recursive: true, force: true });
      await rm(emptyRootOnly, { recursive: true, force: true });
      await rm(safeRoot, { recursive: true, force: true });
    }

    // #219: 目录页来源行定位。既有「文件页面包屑返回目录」定位保留；目录/文件行
    // 进入后浏览器返回也会恢复滚动并高亮原行；无 JS 时目录与面包屑链接仍可用。
    const returnPage = await browser.openPage();
    try {
      await returnPage.setViewport(1440, 620);
      await returnPage.goto(`${server.url}/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      check.eq('folder rows expose data-name for return matching and keep data-kind', await returnPage.evaluate(`(() => { const row = document.querySelector('.dir-row[data-name="alpha"]'); return !!row && row.dataset.kind === 'dir' && !!row.querySelector('.nm[href="/alpha/"]'); })()`), true);

      // 目录行：进入子目录后浏览器返回，恢复滚动并高亮原目录行。
      const dirBefore = await returnPage.evaluate(`(() => {
        const row = document.querySelector('.dir-row[data-name="alpha"]');
        row.scrollIntoView({ block: 'center' });
        return new Promise((resolve) => requestAnimationFrame(() => resolve(Math.round(document.querySelector('.content-card').scrollTop))));
      })()`);
      await returnPage.evaluate(`document.querySelector('.dir-row[data-name="alpha"] a.nm').click()`);
      check.eq('clicking a folder row opens the subdirectory', await returnPage.waitFor(`location.pathname === '/alpha/' && document.readyState === 'complete'`, 5000), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back from a subdirectory returns to the parent directory', await returnPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-name="alpha"]')?.classList.contains('is-return')`, 2000);
      check.eq('browser back from a subdirectory highlights the folder row and restores scroll', await returnPage.evaluate(`(() => { const row = document.querySelector('.dir-row[data-name="alpha"]'); const card = document.querySelector('.content-card'); return row?.classList.contains('is-return') === true && Math.abs(Math.round(card.scrollTop) - ${dirBefore}) <= 2; })()`), true);

      // 编码目录：链接与 location.pathname 共用同一个编码 pathname，定位不丢。
      await returnPage.evaluate(`sessionStorage.removeItem('mirador:dir-return')`);
      await returnPage.goto(`${server.url}/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      await returnPage.evaluate(`document.querySelector('.dir-row[data-name="img dir"] a.nm').click()`);
      check.eq('encoded folder name opens the encoded directory URL', await returnPage.waitFor(`location.pathname === '/img%20dir/' && document.readyState === 'complete'`, 5000), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back from an encoded directory returns to the parent', await returnPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-name="img dir"]')?.classList.contains('is-return')`, 2000);
      check.eq('encoded folder row is located again after browser back', await returnPage.evaluate(`document.querySelector('.dir-row[data-name="img dir"]')?.classList.contains('is-return') === true`), true);

      // 文件行：浏览器返回恢复滚动并高亮来源文件。
      await returnPage.evaluate(`sessionStorage.removeItem('mirador:dir-return')`);
      await returnPage.goto(`${server.url}/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      const fileBefore = await returnPage.evaluate(`(() => {
        const row = document.querySelector('.dir-row[data-file="sample.yaml"]');
        row.scrollIntoView({ block: 'center' });
        return new Promise((resolve) => requestAnimationFrame(() => {
          const card = document.querySelector('.content-card');
          const rect = row.getBoundingClientRect();
          resolve({ y: Math.round(card.scrollTop), visible: rect.top >= 0 && rect.bottom <= window.innerHeight });
        }));
      })()`);
      check.eq('a lower file row is scrolled into view before clicking', fileBefore.y > 100 && fileBefore.visible, true, JSON.stringify(fileBefore));
      await returnPage.evaluate(`document.querySelector('.dir-row[data-file="sample.yaml"] a.nm').click()`);
      check.eq('clicking a file row opens the source page', await returnPage.waitFor(`location.pathname === '/sample.yaml' && document.readyState === 'complete'`, 5000), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back from a file returns to the directory', await returnPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="sample.yaml"]')?.classList.contains('is-return')`, 2000);
      check.eq('browser back from a file restores scroll and highlights the source file row', await returnPage.evaluate(`(() => { const row = document.querySelector('.dir-row[data-file="sample.yaml"]'); const card = document.querySelector('.content-card'); return row?.classList.contains('is-return') === true && Math.abs(Math.round(card.scrollTop) - ${fileBefore.y}) <= 2; })()`), true);

      // 既有行为：文件页面包屑返回目录仍定位并高亮来源文件。
      await returnPage.evaluate(`sessionStorage.removeItem('mirador:dir-return')`);
      await returnPage.goto(`${server.url}/alpha/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('filetools')`, 3000);
      await returnPage.evaluate(`document.querySelector('.dir-row[data-file="child.md"] a.nm').click()`);
      check.eq('subdirectory file opens', await returnPage.waitFor(`location.pathname === '/alpha/child.md' && document.readyState === 'complete'`, 5000), true);
      await returnPage.evaluate(`(() => { const links = Array.from(document.querySelectorAll('.gap-crumb .crumbs a')); links[links.length - 1].click(); })()`);
      check.eq('file breadcrumb returns to its directory', await returnPage.waitFor(`location.pathname === '/alpha/' && document.readyState === 'complete'`, 5000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="child.md"]')?.classList.contains('is-return')`, 2000);
      check.eq('file breadcrumb return still locates and highlights the source file', await returnPage.evaluate(`document.querySelector('.dir-row[data-file="child.md"]')?.classList.contains('is-return') === true`), true);
    } finally {
      await returnPage.close();
    }

    // 无 JS：目录行与面包屑仍是可直接跟随的链接（滚动定位为 JS 增强）。
    const noJsDir = await browser.openPage();
    try {
      await noJsDir.send('Emulation.setScriptExecutionDisabled', { value: true });
      await noJsDir.goto(`${server.url}/`);
      check.eq('no-JS directory rows keep real links', await noJsDir.evaluate(`!!document.querySelector('.dir-row[data-name="alpha"] a.nm[href="/alpha/"]') && document.documentElement.classList.contains('no-js')`), true);
      await noJsDir.evaluate(`document.querySelector('.dir-row[data-name="alpha"] a.nm').click()`);
      check.eq('no-JS folder row opens the subdirectory', await noJsDir.waitFor(`location.pathname === '/alpha/' && document.readyState === 'complete'`, 5000), true);
      check.eq('no-JS subdirectory has a real parent breadcrumb link', await noJsDir.evaluate(`document.querySelector('.crumbs a[href="/"]') !== null`), true);
      await noJsDir.evaluate(`document.querySelector('.crumbs a[href="/"]').click()`);
      check.eq('no-JS breadcrumb returns to the parent directory', await noJsDir.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);
    } finally {
      await noJsDir.close();
    }
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
