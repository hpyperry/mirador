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
      await page.goto(`${emptyServer.url}/empty/`);
      check.eq('empty directory renders redesigned empty state', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        if (!el) return false;
        return el.dataset.emptyKind === 'empty' && el.dataset.emptyFiltered === '0' &&
          el.querySelector('h1')?.textContent === '这个目录是空的' &&
          el.querySelector('.empty-icon .icon')?.dataset.icon === 'folder' &&
          !document.querySelector('.dir-list') && !document.querySelector('.dir-head');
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
          el?.dataset.emptyRoot === undefined;
      })()`), true);
      await page.evaluate(`document.querySelector('[data-empty-action="parent"]').click()`);
      check.eq('nested empty directory parent click returns up', await page.waitFor(`location.pathname === '/parent/' && Array.from(document.querySelectorAll('.dir-row[data-kind="dir"]')).some((row) => row.querySelector('.nm')?.textContent === 'child-empty')`, 3000), true);

      await page.goto(`${emptyServer.url}/filtered/`);
      check.eq('filtered-only directory is not called empty', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        return el?.dataset.emptyKind === 'filtered' && Number(el.dataset.emptyFiltered) >= 1 &&
          el.querySelector('h1')?.textContent === '没有可显示的内容' &&
          el.textContent.includes('隐藏或跳过') && !el.textContent.includes('这个目录是空的') &&
          document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/';
      })()`), true);
      await page.goto(`${emptyServer.url}/skipped-only/`);
      check.eq('SKIP_DIRS-only directory is filtered-empty', await page.evaluate(`document.querySelector('.empty-state')?.dataset.emptyKind === 'filtered' && document.querySelector('.empty-state')?.textContent.includes('隐藏或跳过')`), true);

      await page.goto(`${emptyServer.url}/${encodeURIComponent('中文 目录')}/${encodeURIComponent('空')}/`);
      check.eq('encoded empty directory returns to encoded parent', await page.evaluate(`document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/%E4%B8%AD%E6%96%87%20%E7%9B%AE%E5%BD%95/'`), true);

      await page.goto(`${emptyServer.url}/filled/`);
      check.eq('filled directory keeps table header and rows', await page.evaluate(`!!document.querySelector('.dir-head') && !!document.querySelector('.dir-row[data-file="a.md"]') && document.querySelector('.empty-state') === null`), true);

      await page.goto(`${rootEmptyServer.url}/`);
      check.eq('empty root shows empty state without parent actions', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        return el?.dataset.emptyKind === 'empty' && el.dataset.emptyRoot === '1' &&
          document.querySelector('[data-empty-action]') === null &&
          !document.querySelector('.dir-list') && document.querySelectorAll('.empty-state .page-actions').length === 0;
      })()`), true);

      await page.goto(`${safeServer.url}/safe-only/`);
      check.eq('safe-filtered directory is distinguished from true empty', await page.evaluate(`(() => {
        const el = document.querySelector('.empty-state');
        return el?.dataset.emptyKind === 'filtered' && el.textContent.includes('安全模式') &&
          el.querySelector('h1')?.textContent === '没有可显示的内容' &&
          document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/';
      })()`), true);
      await page.goto(`${safeServer.url}/`);
      check.eq('safe server keeps allowed directory content', await page.evaluate(`!!document.querySelector('.dir-row[data-file="allowed.md"]') && document.querySelector('.empty-state') === null`), true);
    } finally {
      await emptyServer?.stop();
      await rootEmptyServer?.stop();
      await safeServer?.stop();
      await rm(emptyRoot, { recursive: true, force: true });
      await rm(emptyRootOnly, { recursive: true, force: true });
      await rm(safeRoot, { recursive: true, force: true });
    }
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
