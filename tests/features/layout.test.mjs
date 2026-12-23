import { FIXTURES, startServer, launchBrowser, fetchText, installLoadingRecorder, readLoadingEvents, setNetworkLatency } from './harness.mjs';
import { join } from 'node:path';
import { createServer } from 'node:http';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'layout/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('topbar shows filename', await page.evaluate(`document.querySelector('.topbar-title h1')?.textContent`), 'doc.md');
    check.eq('desktop file preview avoids blank fade-in frame', await page.evaluate(`getComputedStyle(document.querySelector('.content-card')).animationName === 'none'`), true);
    check.eq('gap breadcrumb present', await page.evaluate(`document.querySelector('.gap-crumb .crumbs') !== null`), true);
    check.eq('island head is sticky', await page.evaluate(`getComputedStyle(document.querySelector('.island-head')).position`), 'sticky');
    check.eq('toc island visible at 1440', await page.waitFor(`document.body?.dataset.hasToc === '1' && getComputedStyle(document.getElementById('toc-island')).display !== 'none'`, 3000), true);
    check.eq('toc lists headings', await page.evaluate(`document.querySelectorAll('#toc-island .toc-link').length >= 6`), true);
    check.eq('reading width capped at 1200', await page.evaluate(`document.querySelector('.markdown-body').getBoundingClientRect().width <= 1201`), true);
    check.eq('desktop keeps metadata inline without info button', await page.evaluate(`(() => {
      const menu = document.querySelector('.island-meta-menu');
      const meta = document.querySelector('.island-meta');
      const chips = Array.from(meta.children);
      return getComputedStyle(menu).display === 'none' && meta.parentElement.classList.contains('island-head') &&
        !document.querySelector('.island-head').classList.contains('is-meta-collapsed') &&
        chips.length >= 5 && chips.every((chip) => chip.getBoundingClientRect().width > 0);
    })()`), true);
    check.eq('blockquote padding symmetric', await page.evaluate(`(() => { const q = document.querySelector('.markdown-body blockquote'); const s = getComputedStyle(q); return s.paddingTop === s.paddingBottom && parseFloat(s.paddingTop) > 0; })()`), true);
    await page.setViewport(1200, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('toc rail at 1200', await page.evaluate(`getComputedStyle(document.getElementById('toc-rail')).display !== 'none'`), true);
    await page.setViewport(1000, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('inline toc below 1100', await page.evaluate(`document.querySelector('.toc-inline') !== null`), true);
    // The island flex fix must not regress the inline TOC used below 1100px.
    await page.evaluate(`(() => { const details = document.querySelector('.toc-inline details'); details.open = true; details.scrollIntoView({ block: 'center' }); })()`);
    const inlinePoint = await page.evaluate(`(() => {
      const link = document.querySelector('.toc-inline .toc-link[data-target="section-b"]');
      const rect = link.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), visible: rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight };
    })()`);
    check.eq('inline toc target link is visible after opening details', inlinePoint.visible, true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: inlinePoint.x, y: inlinePoint.y, button: 'none' });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: inlinePoint.x, y: inlinePoint.y, button: 'left', buttons: 1, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: inlinePoint.x, y: inlinePoint.y, button: 'left', buttons: 0, clickCount: 1 });
    check.eq('inline toc link real mouse click scrolls content', await page.waitFor(`(() => {
      const card = document.querySelector('.content-card');
      const top = getComputedStyle(card).overflowY === 'auto' ? card.scrollTop : window.scrollY;
      return top > 0 && document.querySelector('.toc-inline .toc-link.active')?.dataset.target === 'section-b';
    })()`, 2000), true);
    await page.setViewport(390, 844);
    await page.goto(`${server.url}/doc.md`);
    check.eq('no horizontal overflow on mobile', await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true);
    check.eq('mobile main island spans app width', await page.evaluate(`document.querySelector('.content-card').getBoundingClientRect().width >= window.innerWidth - 24`), true);
    check.eq('mobile file preview avoids blank fade-in frame', await page.evaluate(`getComputedStyle(document.querySelector('.content-card')).animationName === 'none'`), true);
    const mobileMeta = await page.evaluate(`(() => {
      const head = document.querySelector('.island-head');
      const moreBtn = document.querySelector('.island-more .more-btn');
      const infoBtn = document.querySelector('.island-meta-menu .more-btn');
      const moreLabel = document.querySelector('.island-more .more-label');
      const infoLabel = document.querySelector('.island-meta-menu .more-label');
      const panel = document.querySelector('.island-meta-menu .meta-panel');
      const rect = (el) => el.getBoundingClientRect();
      const chips = Array.from(document.querySelectorAll('.island-meta-item'));
      return {
        count: chips.length,
        metaParent: document.querySelector('.island-meta')?.parentElement?.className,
        panelHidden: panel?.hidden,
        moreCollapsed: head.classList.contains('is-collapsed'),
        metaCollapsed: head.classList.contains('is-meta-collapsed'),
        moreVisible: rect(moreBtn).width > 0,
        infoVisible: rect(infoBtn).width > 0,
        aligned: Math.abs(rect(moreBtn).top - rect(infoBtn).top) <= 0.5 && Math.abs(rect(moreBtn).height - rect(infoBtn).height) <= 0.5 && Math.abs(rect(moreBtn).width - rect(infoBtn).width) <= 0.5,
        labels: Boolean(moreLabel && infoLabel && getComputedStyle(moreLabel).display !== 'none' && getComputedStyle(infoLabel).display !== 'none'),
        tap: getComputedStyle(document.documentElement).webkitTapHighlightColor,
        chipWidths: chips.map((chip) => Math.round(rect(chip).width)),
      };
    })()`);
    check.eq('mobile doc collapses metadata behind labeled info button', mobileMeta.count >= 5 && mobileMeta.metaCollapsed && mobileMeta.metaParent === 'meta-panel-body' && mobileMeta.panelHidden, true);
    check.eq('mobile more and info buttons share one row', mobileMeta.moreCollapsed && mobileMeta.moreVisible && mobileMeta.infoVisible && mobileMeta.aligned && mobileMeta.labels, true);
    check.eq('mobile tap highlight is disabled globally', mobileMeta.tap === 'rgba(0, 0, 0, 0)', true);
    await page.evaluate(`document.querySelector('.island-meta-menu .more-btn').click()`);
    check.eq('mobile info menu keeps every metadata chip visible', await page.waitFor(`(() => { const panel = document.querySelector('.island-meta-menu .meta-panel'); if (!panel || panel.hidden) return false; const chips = Array.from(panel.querySelectorAll('.island-meta-item')); const rect = panel.getBoundingClientRect(); return chips.length >= 5 && chips.every((chip) => getComputedStyle(chip).display !== 'none' && chip.getBoundingClientRect().width > 0) && chips.some((chip) => chip.classList.contains('doc-encoding')) && rect.left >= 0 && rect.right <= window.innerWidth + 0.5; })()`, 2000), true);
    await page.evaluate(`document.querySelector('.island-more .more-btn').click()`);
    check.eq('mobile more menu lists labeled actions', await page.waitFor(`(() => { const panel = document.querySelector('.island-more .more-panel'); const infoPanel = document.querySelector('.island-meta-menu .meta-panel'); if (!panel || panel.hidden || !infoPanel || !infoPanel.hidden) return false; const labels = Array.from(panel.querySelectorAll('.action')).map((el) => el.textContent.trim()); return ['搜索', '复制', '下载', '源码', '导出图片', '导出 PDF', '导出 HTML'].every((label) => labels.includes(label)) && panel.querySelectorAll('.action')[0].getBoundingClientRect().width > 0; })()`, 2000), true);
    await page.send('Network.enable');
    await page.send('Network.setBlockedURLs', { urls: ['*/_assets/app.js*'] });
    await page.goto(`${server.url}/doc.md`);
    const preBoot = await page.evaluate(`(() => {
      const head = document.querySelector('.island-head');
      const direct = (sel) => getComputedStyle(document.querySelector(sel)).display;
      return {
        headHeight: Math.round(head.getBoundingClientRect().height),
        actions: direct('.island-head > .island-actions'),
        meta: direct('.island-head > .island-meta'),
        more: direct('.island-head > .island-more'),
        info: direct('.island-head > .island-meta-menu'),
        proseTop: Math.round(document.querySelector('.doc-prose').getBoundingClientRect().top),
      };
    })()`);
    check.eq('mobile pre-JS island head already renders collapsed row', preBoot.headHeight <= 64 && preBoot.actions === 'none' && preBoot.meta === 'none' && preBoot.more === 'flex' && preBoot.info === 'flex', true);
    await page.send('Network.setBlockedURLs', { urls: [] });
    await page.goto(`${server.url}/doc.md`);
    check.eq('mobile post-JS island head keeps same layout', await page.evaluate(`Math.round(document.querySelector('.island-head').getBoundingClientRect().height) === ${preBoot.headHeight} && Math.round(document.querySelector('.doc-prose').getBoundingClientRect().top) === ${preBoot.proseTop}`), true);
    await page.goto(`${server.url}/search?__mirador=search&q=Layout`);
    check.eq('mobile search header is left aligned', await page.evaluate(`(() => { const h = document.querySelector('.search-head h1').getBoundingClientRect(); const form = document.querySelector('.search-page-form').getBoundingClientRect(); const inner = document.querySelector('.search-head .head-inner'); return getComputedStyle(inner).alignItems === 'stretch' && Math.abs(h.left - form.left) <= 1 && h.width > 250 && document.documentElement.scrollWidth <= innerWidth + 1; })()`), true);
    const longPath = '/非常长的目录名称用来验证移动端面包屑自动换行/another-very-long-directory-name/very-long-document-name-for-breadcrumb.md';
    const longUrl = `${server.url}${longPath.split('/').map(encodeURIComponent).join('/')}`;
    await page.goto(longUrl);
    const mobileCrumb = await page.evaluate(`(() => {
      const gap = document.querySelector('.gap-crumb').getBoundingClientRect();
      const crumb = document.querySelector('.crumbs').getBoundingClientRect();
      const current = document.querySelector('.crumbs .current').getBoundingClientRect();
      const card = document.querySelector('.content-card').getBoundingClientRect();
      return {
        gapHeight: Math.round(gap.height),
        hasFullName: document.querySelector('.crumbs .current').textContent.includes('very-long-document-name-for-breadcrumb.md'),
        currentInside: current.top >= gap.top - 0.5 && current.bottom <= gap.bottom + 0.5 && crumb.bottom <= gap.bottom + 0.5,
        noOverlap: gap.bottom <= card.top + 0.5,
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      };
    })()`);
    check.eq('mobile long breadcrumb grows instead of clipping', mobileCrumb.gapHeight > 38 && mobileCrumb.hasFullName && mobileCrumb.currentInside && mobileCrumb.noOverlap && mobileCrumb.overflow, true);
    await page.goto(`${server.url}/long.md`);
    await page.evaluate(`(() => { const card = document.querySelector('.content-card'); card.scrollTop = 400; })()`);
    check.eq('mobile inner scrollbar appears inside island', await page.waitFor(`(() => {
      const rail = document.querySelector('.card-scrollbar');
      const cardEl = document.querySelector('.content-card');
      const cs = getComputedStyle(cardEl);
      if (!rail || !rail.classList.contains('is-scrolling')) return false;
      const card = cardEl.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      const thumb = rail.querySelector('.card-scrollbar-thumb').getBoundingClientRect();
      const top = document.querySelector('.totop').getBoundingClientRect();
      return cs.overflowY === 'auto' && cs.overscrollBehaviorY === 'none' &&
        getComputedStyle(rail).display !== 'none' && getComputedStyle(rail).opacity === '1' &&
        rr.right <= card.right - 8 && rr.left >= card.left + 8 && thumb.right <= card.right - 10 &&
        rr.top >= card.top + 4 && rr.bottom <= card.bottom - 4 && top.right <= rr.left - 8;
    })()`, 2000), true);
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await page.goto(`${server.url}/doc.md`);
    await page.waitFor('document.readyState === "complete"');
    await new Promise((r) => setTimeout(r, 300));
    check.eq('touch device disables hover styles', await page.evaluate(`window.matchMedia('(hover: none)').matches && !window.matchMedia('(hover: hover)').matches`), true);
    const tapPoint = await page.evaluate(`(() => { const r = document.querySelector('.island-more .more-btn').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tapPoint.x, y: tapPoint.y, id: 1, force: 1 }] });
    await new Promise((r) => setTimeout(r, 60));
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 120));
    check.eq('touch tap opens menu without sticky tooltip', await page.evaluate(`(() => { const btn = document.querySelector('.island-more .more-btn'); const panel = document.querySelector('.island-more .more-panel'); return !panel.hidden && getComputedStyle(btn, '::after').opacity === '0'; })()`), true);
    const totopBefore = await page.evaluate(`getComputedStyle(document.querySelector('.totop')).boxShadow`);
    const topPoint = await page.evaluate(`(() => { const r = document.querySelector('.totop').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: topPoint.x, y: topPoint.y, id: 1, force: 1 }] });
    await new Promise((r) => setTimeout(r, 60));
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 150));
    check.eq('touch tap does not leave hover shadow on back-to-top', await page.evaluate(`getComputedStyle(document.querySelector('.totop')).boxShadow`) === totopBefore, true);
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await page.setViewport(320, 640);
    await page.goto(`${server.url}/doc.md`);
    check.eq('320 doc collapses metadata in one aligned row', await page.evaluate(`(() => {
      const head = document.querySelector('.island-head');
      const more = document.querySelector('.island-more .more-btn').getBoundingClientRect();
      const info = document.querySelector('.island-meta-menu .more-btn').getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth + 1 && head.classList.contains('is-meta-collapsed') &&
        Math.abs(more.top - info.top) <= 0.5 && Math.abs(more.height - info.height) <= 0.5;
    })()`), true);
    await page.evaluate(`document.querySelector('.island-meta-menu .more-btn').click()`);
    check.eq('320 info menu keeps every metadata chip', await page.waitFor(`(() => { const panel = document.querySelector('.island-meta-menu .meta-panel'); if (!panel || panel.hidden) return false; const chips = Array.from(panel.querySelectorAll('.island-meta-item')); return chips.length >= 5 && chips.every((chip) => getComputedStyle(chip).display !== 'none' && chip.getBoundingClientRect().width > 0) && document.documentElement.scrollWidth <= innerWidth + 1; })()`, 2000), true);
    await page.goto(longUrl);
    check.eq('320 long breadcrumb stays above content', await page.evaluate(`(() => { const gap = document.querySelector('.gap-crumb').getBoundingClientRect(); const card = document.querySelector('.content-card').getBoundingClientRect(); return gap.height > 38 && gap.bottom <= card.top + 0.5 && document.documentElement.scrollWidth <= innerWidth + 1; })()`), true);
    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    check.eq('appearance popover opens', await page.waitFor(`document.getElementById('appearance-pop')?.hidden === false`, 2000), true);
    await page.evaluate(`document.querySelector('[data-theme-opt="dark"]').click()`);
    check.eq('dark theme persists to localStorage', await page.evaluate(`localStorage.getItem('mirador-theme')`), 'dark');
    check.eq('dark theme applied', await page.evaluate(`document.documentElement.dataset.theme`), 'dark');
    check.eq('palette options available', await page.evaluate(`document.querySelectorAll('[data-palette-opt]').length`), 6);
    check.eq('default palette is tide', await page.evaluate(`document.documentElement.dataset.palette`), 'tide');
    check.eq('default palette tokens live in :root for both themes', await page.evaluate(`(() => {
      const root = document.documentElement;
      const read = () => getComputedStyle(root).getPropertyValue('--md-sys-color-primary').trim();
      root.dataset.theme = 'light';
      const light = read();
      delete root.dataset.palette;
      const lightFallback = read();
      root.dataset.palette = 'tide';
      root.dataset.theme = 'dark';
      const dark = read();
      delete root.dataset.palette;
      const darkFallback = read();
      root.dataset.palette = 'tide';
      root.dataset.theme = 'dark';
      return light.length > 0 && light === lightFallback && dark.length > 0 && dark === darkFallback;
    })()`), true);
    const basePrimary = await page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim()`);
    await page.evaluate(`document.querySelector('[data-palette-opt="fog"]').click()`);
    const fogPrimary = await page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim()`);
    check.eq('fog palette has its own explicit tokens', fogPrimary.length > 0 && fogPrimary !== basePrimary, true);
    check.eq('fog palette persists to localStorage', await page.evaluate(`localStorage.getItem('mirador-palette')`), 'fog');
    await page.evaluate(`document.querySelector('[data-palette-opt="tide"]').click()`);
    await page.evaluate(`document.querySelector('[data-palette-opt="moss"]').click()`);
    check.eq('palette switches data attribute', await page.evaluate(`document.documentElement.dataset.palette`), 'moss');
    check.eq('palette persists to localStorage', await page.evaluate(`localStorage.getItem('mirador-palette')`), 'moss');
    const mossPrimary = await page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim()`);
    check.eq('palette changes computed primary token', mossPrimary !== basePrimary && mossPrimary.length > 0, true);
    await page.goto(`${server.url}/doc.md`);
    check.eq('palette survives navigation', await page.evaluate(`document.documentElement.dataset.palette`), 'moss');
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    await page.evaluate(`document.querySelector('[data-palette-opt="tide"]').click()`);
    await page.goto(`${server.url}/long.md`);
    check.eq('long document toc scrolls independently', await page.waitFor(`document.querySelectorAll('#toc-island .toc-link').length >= 60`, 3000), true);
    // #183: the persistent TOC island paints a ripple on pointerdown. Drive a
    // real mouse press/release through CDP so hit-testing and the browser
    // generated click are exercised (`el.click()` would bypass the flex shrink).
    const tocTarget = 'long-section-05';
    const tocPoint = await page.evaluate(`(() => {
      const link = document.querySelector('#toc-island .toc-link[data-target="${tocTarget}"]');
      const list = document.querySelector('.toc-island-list');
      const rect = link.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), height: rect.height, visible: rect.top >= box.top && rect.bottom <= box.bottom && rect.width > 0 };
    })()`);
    check.eq('toc island target link is visible before click', tocPoint.visible && tocPoint.height >= 30, true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tocPoint.x, y: tocPoint.y, button: 'none' });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tocPoint.x, y: tocPoint.y, button: 'left', buttons: 1, clickCount: 1 });
    const tocPressed = await page.evaluate(`(() => {
      const link = document.querySelector('#toc-island .toc-link[data-target="${tocTarget}"]');
      const hit = document.elementFromPoint(${tocPoint.x}, ${tocPoint.y});
      return { height: Math.round(link?.getBoundingClientRect().height || 0), rippling: Boolean(link?.classList.contains('is-rippling')), underPointer: hit?.closest('.toc-link')?.dataset.target || '' };
    })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tocPoint.x, y: tocPoint.y, button: 'left', buttons: 0, clickCount: 1 });
    check.eq('toc island link keeps its height while ripple is pressed', tocPressed.rippling && tocPressed.height >= tocPoint.height - 1 && tocPressed.underPointer === tocTarget, true);
    check.eq('real mouse click on toc island scrolls content and activates target', await page.waitFor(`document.querySelector('.content-card').scrollTop > 0 && document.querySelector('#toc-island .toc-link.active')?.dataset.target === '${tocTarget}'`, 2000), true);
    await page.evaluate(`document.querySelector('#toc-island .toc-link[data-target="long-section-10"]')?.focus()`);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    check.eq('keyboard enter on toc island link still navigates', await page.waitFor(`document.querySelector('#toc-island .toc-link.active')?.dataset.target === 'long-section-10'`, 2000), true);
    await page.goto(`${server.url}/no-toc.md`);
    check.eq('no-toc stays single column', await page.evaluate(`document.body.dataset.hasToc !== '1'`), true);

    // F-72: keyboard/focus contracts for overlays and modifier keys.
    await page.setViewport(1200, 900);
    await page.goto(`${server.url}/doc.md`);
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    await page.waitFor(`document.getElementById('appearance-pop')?.hidden === false`, 1000);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('appearance escape closes and restores focus', await page.waitFor(`document.getElementById('appearance-pop')?.hidden === true && document.activeElement?.id === 'appearance-toggle'`, 1000), true);

    // F-72: shared dismiss stack — Escape only closes the top layer and opening
    // another overlay dismisses the one that was open.
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    await page.waitFor(`document.getElementById('appearance-pop')?.hidden === false`, 1000);
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))`);
    check.eq('slash opens search above the appearance popover', await page.waitFor(`document.getElementById('search-pop')?.hidden === false && document.getElementById('appearance-pop')?.hidden === false`, 1000), true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('first Escape closes only the top search layer', await page.waitFor(`document.getElementById('search-pop')?.hidden === true && document.getElementById('appearance-pop')?.hidden === false`, 1000), true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('second Escape closes the remaining appearance layer and restores focus', await page.waitFor(`document.getElementById('appearance-pop')?.hidden === true && document.activeElement?.id === 'appearance-toggle'`, 1000), true);
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))`);
    await page.waitFor(`document.getElementById('search-pop')?.hidden === false`, 1000);
    await page.evaluate(`document.querySelector('.island-more .more-btn')?.click()`);
    check.eq('opening the more menu dismisses the search popover', await page.waitFor(`document.getElementById('search-pop')?.hidden === true && document.querySelector('.island-more .more-panel')?.hidden === false`, 1000), true);
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    check.eq('opening appearance dismisses the more menu', await page.waitFor(`document.querySelector('.island-more .more-panel')?.hidden === true && document.getElementById('appearance-pop')?.hidden === false`, 1000), true);
    await page.evaluate(`document.body.click()`);
    check.eq('outside click closes the top layer', await page.waitFor(`document.getElementById('appearance-pop')?.hidden === true`, 1000), true);

    await page.evaluate(`document.getElementById('nav-toggle').click()`);
    await page.waitFor(`document.getElementById('nav-panel')?.getAttribute('aria-hidden') === 'false'`, 2000);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('nav escape closes and restores focus', await page.waitFor(`document.getElementById('nav-panel')?.getAttribute('aria-hidden') === 'true' && document.activeElement?.id === 'nav-toggle'`, 2000), true);
    await page.evaluate(`document.querySelector('.toc-rail-btn')?.click()`);
    check.eq('toc overlay opens', await page.waitFor(`document.querySelector('.toc-pop') !== null`, 1000), true);
    // The thin rail popover is a separate TOC surface; a real mouse click must
    // still navigate after the island flex fix.
    const popPoint = await page.evaluate(`(() => {
      const link = document.querySelector('.toc-pop .toc-link[data-target="section-b"]');
      const rect = link.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), visible: rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight };
    })()`);
    check.eq('thin rail toc target link is visible in popover', popPoint.visible, true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: popPoint.x, y: popPoint.y, button: 'none' });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: popPoint.x, y: popPoint.y, button: 'left', buttons: 1, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: popPoint.x, y: popPoint.y, button: 'left', buttons: 0, clickCount: 1 });
    check.eq('thin rail toc link real mouse click scrolls content', await page.waitFor(`document.querySelector('.content-card').scrollTop > 0 && document.querySelector('#toc-island .toc-link.active')?.dataset.target === 'section-b'`, 2000), true);
    await page.evaluate(`document.querySelector('.toc-rail-btn')?.click()`);
    await page.waitFor(`document.querySelector('.toc-pop') !== null`, 1000);
    await page.evaluate(`document.querySelector('.toc-close')?.click()`);
    check.eq('toc close returns focus to trigger', await page.waitFor(`document.querySelector('.toc-pop') === null && document.activeElement?.classList.contains('toc-rail-btn')`, 1000), true);
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, ctrlKey: true }))`);
    check.eq('modified slash shortcut is not hijacked', await page.evaluate(`document.getElementById('search-pop')?.hidden === true`), true);
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))`);
    check.eq('plain slash opens search and focuses input', await page.waitFor(`document.getElementById('search-pop')?.hidden === false && document.activeElement?.id === 'search-input'`, 1000), true);

    // #209: unified loading overlay for full-page navigation. CDP
    // Runtime.evaluate is deferred while a navigation is pending, so a page-side
    // recorder logs overlay lifecycle events and persists them to sessionStorage;
    // the destination page reads the log after landing.
    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    await page.waitFor(`window.__miradorIslands?.mounted.includes('nav')`, 3000);
    const probeLong = () => page.evaluate(`(() => {
      if (document.getElementById('probe-long')) return;
      const a = document.createElement('a');
      a.id = 'probe-long';
      a.href = '/long.md';
      a.textContent = 'probe';
      document.body.appendChild(a);
    })()`);
    const showEvents = (log) => log.events.filter((event) => event.type === 'show');
    const hideEvents = (log) => log.events.filter((event) => event.type === 'hide');

    // Fast navigation finishes inside the ~180ms delay and must never flash.
    await probeLong();
    await installLoadingRecorder(page);
    await page.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.getElementById('probe-long').click();`);
    check.eq('fast preview navigation lands', await page.waitFor(`location.pathname === '/long.md' && document.readyState === 'complete'`, 5000), true);
    let log = await readLoadingEvents(page);
    check.eq('fast navigation below the delay never shows a loading overlay', showEvents(log).length === 0 && log.events.some((event) => event.type === 'pagehide' && event.overlay === 'absent'), true);

    // Slow navigation: the centered card appears after ~180ms, not before.
    await page.goto(`${server.url}/doc.md`);
    await probeLong();
    await installLoadingRecorder(page);
    await setNetworkLatency(page, 900);
    await page.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.getElementById('probe-long').click();`);
    check.eq('slow preview navigation lands', await page.waitFor(`location.pathname === '/long.md' && document.readyState === 'complete'`, 9000), true);
    await setNetworkLatency(page, 0);
    log = await readLoadingEvents(page);
    const slowShows = showEvents(log);
    const slowShow = slowShows[0] || null;
    const slowSettled = (slowShow && slowShow.settled) || slowShow;
    const slowDelay = slowShow && log.clickAt ? slowShow.t - log.clickAt : 0;
    check.eq('slow preview navigation shows the unified loading card once', slowShows.length === 1 && slowShow.text.includes('正在加载') && slowShow.role === 'status' && slowShow.live === 'polite' && slowShow.spinner, true);
    check('slow preview loading card appears after the ~180ms anti-flash delay', slowDelay >= 150 && slowDelay <= 700, `delay=${slowDelay}ms`);
    check.eq('navigation loading overlay uses the shared fade-in and spinner animations', slowShow.overlayAnimation === 'loading-overlay-in' && slowShow.cardAnimation === 'loading-card-in' && slowShow.spinnerAnimation === 'loading-spin', true);
    check(
      'slow preview loading overlay is a compact centered card over a full-screen fixed scrim',
      Boolean(
        slowSettled && slowSettled.position === 'fixed' && slowSettled.full && slowSettled.dock === '' &&
        slowSettled.overlayOpacity === '1' && slowSettled.card &&
        slowSettled.card.width < Math.min(slowSettled.viewport.width * 0.45, 420) && slowSettled.card.height < 140 &&
        Math.abs((slowSettled.card.left + slowSettled.card.width / 2) - slowSettled.viewport.width / 2) <= 2 &&
        Math.abs((slowSettled.card.top + slowSettled.card.height / 2) - slowSettled.viewport.height / 2) <= 2,
      ),
      JSON.stringify(slowSettled),
    );
    check.eq('pagehide clears the loading overlay before the bfcache snapshot', log.events.some((event) => event.type === 'pagehide' && event.overlay === 'absent') && hideEvents(log).length >= 1, true);

    // History back (bfcache or reload) must not leave a stale overlay or timer.
    await page.evaluate(`history.back()`);
    check.eq('history back restores the previous page', await page.waitFor(`location.pathname === '/doc.md' && document.readyState === 'complete'`, 5000), true);
    await new Promise((r) => setTimeout(r, 350));
    check.eq('history back restores the page without a stale loading overlay', await page.evaluate(`document.querySelector('.loading-overlay') === null`), true);
    log = await readLoadingEvents(page);
    check.eq('returning to the page shows no extra loading overlay', showEvents(log).length === 1, true);

    // Fallback timeout: a stalled navigation must not leave the overlay stuck.
    await page.goto(`${server.url}/doc.md`);
    await probeLong();
    await installLoadingRecorder(page);
    await setNetworkLatency(page, 900);
    await page.evaluate(`(() => {
      const real = window.setTimeout.bind(window);
      window.__realTimeout = real;
      window.setTimeout = (fn, ms, ...args) => real(fn, ms === 15000 ? 450 : ms, ...args);
      sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now())));
      document.getElementById('probe-long').click();
    })()`);
    check.eq('slow navigation with shortened fallback still lands', await page.waitFor(`location.pathname === '/long.md' && document.readyState === 'complete'`, 9000), true);
    await setNetworkLatency(page, 0);
    log = await readLoadingEvents(page);
    const timeoutShow = showEvents(log)[0] || null;
    const timeoutHide = hideEvents(log)[0] || null;
    check(
      'stalled navigation overlay auto-recovers after the fallback timeout before pagehide',
      Boolean(
        timeoutShow && timeoutHide &&
        timeoutHide.t - timeoutShow.t >= 200 && timeoutHide.t - timeoutShow.t <= 900 &&
        log.events.some((event) => event.type === 'pagehide' && event.overlay === 'absent'),
      ),
      JSON.stringify(log.events),
    );

    // Exclusions: downloads, new tabs, modifier/middle clicks, hash jumps and
    // external origins never get the full-page loading overlay.
    await page.goto(`${server.url}/doc.md`);
    await page.evaluate(`(() => {
      const add = (id, attrs) => {
        const a = document.createElement('a');
        a.id = id;
        a.textContent = id;
        for (const [key, value] of Object.entries(attrs)) a.setAttribute(key, value);
        document.body.appendChild(a);
      };
      add('probe-blank', { href: '/long.md', target: '_blank' });
      add('probe-download-attr', { href: '/long.md', download: '' });
      add('probe-download-query', { href: '/long.md?download=1' });
      add('probe-hash', { href: '#section-b' });
      add('probe-meta', { href: '/long.md' });
      const meta = document.getElementById('probe-meta');
      meta.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:9999;padding:8px 14px;background:#fff;color:#000';
    })()`);
    await page.evaluate(`document.getElementById('probe-hash').click()`);
    await new Promise((r) => setTimeout(r, 280));
    check.eq('hash-only in-page link never shows the loading overlay', await page.evaluate(`location.pathname === '/doc.md' && location.hash === '#section-b' && document.querySelector('.loading-overlay') === null`), true);
    await page.evaluate(`document.getElementById('probe-blank').click()`);
    await new Promise((r) => setTimeout(r, 280));
    check.eq('new-tab link is not intercepted by the loading overlay', await page.evaluate(`location.pathname === '/doc.md' && document.querySelector('.loading-overlay') === null`), true);
    await page.evaluate(`document.getElementById('probe-download-attr').click()`);
    await page.evaluate(`document.getElementById('probe-download-query').click()`);
    await new Promise((r) => setTimeout(r, 320));
    check.eq('download links are not intercepted by the loading overlay', await page.evaluate(`location.pathname === '/doc.md' && location.hash === '#section-b' && document.querySelector('.loading-overlay') === null`), true);
    const metaPoint = await page.evaluate(`(() => { const r = document.getElementById('probe-meta').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: metaPoint.x, y: metaPoint.y, button: 'none' });
    // 新标签页的修饰键在 macOS 是 Cmd(Meta=4)，Linux/Windows 是 Ctrl(2)；
    // 用 Meta 在 Linux 不会新开标签而会直接导航，导致断言误报。
    const openInNewTabModifier = process.platform === 'darwin' ? 4 : 2;
    const openInNewTabLabel = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: metaPoint.x, y: metaPoint.y, button: 'left', buttons: 1, clickCount: 1, modifiers: openInNewTabModifier });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: metaPoint.x, y: metaPoint.y, button: 'left', buttons: 0, clickCount: 1, modifiers: openInNewTabModifier });
    await new Promise((r) => setTimeout(r, 280));
    check.eq(`modified click (${openInNewTabLabel}) is not intercepted by the loading overlay`, await page.evaluate(`location.pathname === '/doc.md' && document.querySelector('.loading-overlay') === null`), true);
    await page.send('Page.bringToFront');
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: metaPoint.x, y: metaPoint.y, button: 'middle', buttons: 4, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: metaPoint.x, y: metaPoint.y, button: 'middle', buttons: 0, clickCount: 1 });
    await new Promise((r) => setTimeout(r, 280));
    check.eq('middle click is not intercepted by the loading overlay', await page.evaluate(`location.pathname === '/doc.md' && document.querySelector('.loading-overlay') === null`), true);
    // 新标签页（target=_blank / 修饰键 / 中键）会把原标签页设为后台；
    // 后台页的 CSS 过渡与部分计时会被节流，后续 hover/loading 断言前切回前台。
    await page.send('Page.bringToFront');

    // A slow external origin is never intercepted.
    const slowExternal = createServer((req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
        res.end('<!doctype html><title>external</title><h1>external</h1>');
      }, 700);
    });
    await new Promise((resolve) => slowExternal.listen(0, '127.0.0.1', resolve));
    const externalUrl = `http://127.0.0.1:${slowExternal.address().port}/slow`;
    try {
      await installLoadingRecorder(page);
      await page.evaluate(`(() => { const a = document.createElement('a'); a.id = 'probe-external'; a.href = '${externalUrl}'; a.textContent = 'external'; document.body.appendChild(a); a.click(); })()`);
      check.eq('external link navigates normally', await page.waitFor(`location.origin !== '${server.url}' && document.readyState === 'complete'`, 6000), true);
      await page.goto(`${server.url}/doc.md`);
      log = await readLoadingEvents(page);
      check.eq('slower external navigation never shows the loading overlay', showEvents(log).length === 0, true);
    } finally {
      slowExternal.closeAllConnections?.();
      await new Promise((resolve) => slowExternal.close(resolve));
    }

    // data-loading lets a link choose its own status copy.
    await page.evaluate(`(() => {
      const a = document.createElement('a');
      a.id = 'probe-custom';
      a.href = '/long.md';
      a.dataset.loading = '正在打开报告…';
      a.textContent = 'custom';
      document.body.appendChild(a);
    })()`);
    await installLoadingRecorder(page);
    await setNetworkLatency(page, 900);
    await page.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.getElementById('probe-custom').click();`);
    check.eq('data-loading navigation lands', await page.waitFor(`location.pathname === '/long.md' && document.readyState === 'complete'`, 9000), true);
    await setNetworkLatency(page, 0);
    log = await readLoadingEvents(page);
    const customShow = showEvents(log)[0] || null;
    check('data-loading overrides the navigation status copy', Boolean(customShow && customShow.text.includes('正在打开报告')), JSON.stringify({ customShow, clickAt: log.clickAt, events: log.events.map((event) => event.type + ':' + (event.text || '')) }));

    // F-71: no-JS baseline keeps content and search/source readable, hides dead controls.
    const noJsPage = await browser.openPage();
    await noJsPage.send('Emulation.setScriptExecutionDisabled', { value: true });
    await noJsPage.send('Page.enable');
    await noJsPage.goto(`${server.url}/doc.md`);
    check.eq('no-js keeps html no-js class', await noJsPage.evaluate(`document.documentElement.classList.contains('no-js')`), true);
    check.eq('no-js markdown content readable', await noJsPage.evaluate(`document.body.textContent.includes('Layout Doc') && document.querySelector('.markdown-body h1')?.textContent === 'Layout Doc'`), true);
    check.eq('no-js hides dead export/appearance/nav controls', await noJsPage.evaluate(`(() => {
      const hidden = (sel) => { const el = document.querySelector(sel); return !el || getComputedStyle(el).display === 'none'; };
      return hidden('#export-png') && hidden('#export-pdf') && hidden('#appearance-toggle') && hidden('#nav-toggle');
    })()`), true);
    check.eq('no-js server html carries no loading overlay markup', await noJsPage.evaluate(`document.querySelector('.loading-overlay') === null`), true);
    await noJsPage.evaluate(`(() => { document.getElementById('search-input').value = 'Layout'; document.getElementById('search-form').submit(); })()`);
    check.eq('no-js search form submits to a readable results page', await noJsPage.waitFor(`location.pathname === '/search' && document.body.textContent.includes('doc.md') && document.querySelector('.search-page-form') !== null`, 5000), true);
    check.eq('no-js search submit shows no loading overlay', await noJsPage.evaluate(`document.querySelector('.loading-overlay') === null`), true);
    await noJsPage.goto(`${server.url}/doc.md?raw=1`);
    check.eq('no-js source page full text readable', await noJsPage.evaluate(`document.querySelector('.source-wrap')?.textContent.includes('# Layout Doc') === true`), true);
    await noJsPage.close();

    // F-73: prefers-reduced-motion disables transitions/animations and ripple.
    const motionPage = await browser.openPage();
    await motionPage.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await motionPage.goto(`${server.url}/doc.md`);
    check.eq('reduced motion matches media', await motionPage.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`), true);
    check.eq('reduced motion zeroes transitions and animations', await motionPage.evaluate(`(() => {
      const card = getComputedStyle(document.querySelector('.content-card'));
      const btn = getComputedStyle(document.getElementById('appearance-toggle'));
      return card.animationName === 'none' && parseFloat(card.transitionDuration) === 0 && parseFloat(btn.transitionDuration) === 0;
    })()`), true);
    await motionPage.evaluate(`(() => { const b = document.getElementById('appearance-toggle'); const r = b.getBoundingClientRect(); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + 4, clientY: r.top + 4 })); })()`);
    check.eq('reduced motion disables ripple', await motionPage.evaluate(`document.querySelector('.md-ripple') === null`), true);
    await installLoadingRecorder(motionPage);
    await setNetworkLatency(motionPage, 900);
    await motionPage.evaluate(`(() => { const a = document.createElement("a"); a.href = "/long.md"; a.id = "motion-probe"; document.body.appendChild(a); a.click(); })()`);
    check.eq("reduced motion navigation lands", await motionPage.waitFor(`location.pathname === "/long.md" && document.readyState === "complete"`, 9000), true);
    await setNetworkLatency(motionPage, 0);
    const motionLog = await readLoadingEvents(motionPage);
    const motionShow = motionLog.events.find((event) => event.type === "show") || null;
    const motionSettled = (motionShow && motionShow.settled) || motionShow;
    check.eq("reduced motion still reveals the loading overlay", Boolean(motionShow && motionShow.text.includes("正在加载")), true);
    check.eq("reduced motion disables loading overlay, card and spinner animation", Boolean(motionSettled && motionSettled.overlayAnimation === "none" && motionSettled.cardAnimation === "none" && motionSettled.spinnerAnimation === "none" && motionSettled.overlayOpacity === "1"), true, JSON.stringify(motionShow));
    await motionPage.close();
    await page.send('Page.bringToFront');

    // #204A: 5-column JDBC table — short columns and headers keep their content
    // width on screen; the long URL column scrolls inside .table-scroll.
    const jdbcScreen = () => page.evaluate(`(() => {
      const scroll = document.querySelector('.table-scroll');
      const table = scroll?.querySelector('table');
      if (!scroll || !table) return null;
      const lineCount = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0.5).map((r) => Math.round(r.top))).size;
      };
      const ths = Array.from(table.querySelectorAll('thead th'));
      const cells = Array.from(table.querySelectorAll('tbody tr:first-child td'));
      return {
        columns: ths.length,
        docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        overflowX: getComputedStyle(scroll).overflowX,
        scrollable: scroll.scrollWidth > scroll.clientWidth + 1,
        tableWiderThanWrapper: table.getBoundingClientRect().width > scroll.clientWidth + 1,
        headers: ths.map((th) => {
          const range = document.createRange();
          range.selectNodeContents(th);
          return {
            text: th.textContent.trim(),
            lines: lineCount(th),
            width: th.getBoundingClientRect().width,
            textWidth: range.getBoundingClientRect().width,
            whiteSpace: getComputedStyle(th).whiteSpace,
            fits: th.scrollWidth <= th.clientWidth + 1,
          };
        }),
        cells: cells.map((td) => ({
          text: td.textContent.trim(),
          lines: lineCount(td),
          fits: td.scrollWidth <= td.clientWidth + 1,
        })),
      };
    })()`);
    for (const vw of [1440, 1280]) {
      await page.setViewport(vw, 900);
      await page.goto(`${server.url}/jdbc-table.md`);
      const table = await jdbcScreen();
      check.eq(`${vw}: JDBC table renders five columns`, table?.columns, 5);
      check.eq(`${vw}: short table headers stay single-line`, table.headers.slice(0, 4).every((h) => h.lines === 1 && h.whiteSpace === 'nowrap' && h.fits), true);
      check.eq(`${vw}: short table headers keep content width`, table.headers.slice(0, 4).every((h) => h.width >= h.textWidth + 20), true);
      check.eq(`${vw}: short table cells stay single-line`, table.cells.slice(0, 4).every((c) => c.lines === 1 && c.fits), true);
      check.eq(`${vw}: long JDBC URL stays on one line and is complete`, table.cells[4].lines === 1 && table.cells[4].fits && table.cells[4].text === 'jdbc:postgresql://db-prod-01.internal.example.com:5432/orders_prod?ssl=true&sslmode=verify-full&ApplicationName=orders-service', true);
      check.eq(`${vw}: long column scrolls inside table-scroll instead of squeezing short columns`, table.scrollable && table.overflowX === 'auto' && table.tableWiderThanWrapper, true);
      check.eq(`${vw}: wide table does not overflow the page`, table.docOverflow, true);
      const scrolled = await page.evaluate(`(() => { const s = document.querySelector('.table-scroll'); s.scrollLeft = 160; return s.scrollLeft > 0; })()`);
      check.eq(`${vw}: table-scroll scrolls horizontally to reveal the long URL`, scrolled, true);
    }
    await page.setViewport(390, 844);
    await page.goto(`${server.url}/jdbc-table.md`);
    const mobileTable = await jdbcScreen();
    check.eq('390: wide JDBC table keeps the page within the viewport', mobileTable.docOverflow, true);
    check.eq('390: wide JDBC table scrolls inside table-scroll', mobileTable.scrollable && mobileTable.tableWiderThanWrapper && mobileTable.overflowX === 'auto', true);
    check.eq('390: short headers stay single-line while the table scrolls', mobileTable.headers.slice(0, 4).every((h) => h.lines === 1 && h.whiteSpace === 'nowrap' && h.fits), true);
    await page.goto(`${server.url}/wide-table.md`);
    const wideProseTable = await page.evaluate(`(() => {
      const scroll = document.querySelector('.table-scroll');
      return {
        docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        scrollable: scroll.scrollWidth > scroll.clientWidth + 1,
        overflowX: getComputedStyle(scroll).overflowX,
      };
    })()`);
    check.eq('390: long-prose table also scrolls inside table-scroll without page overflow', wideProseTable.docOverflow && wideProseTable.scrollable && wideProseTable.overflowX === 'auto', true);

    // #204A: main-page PDF path (window.print()). app.css @media print must keep
    // the fixed-layout + anywhere fallback so print never clips the right column.
    const jdbcPrint = () => page.evaluate(`(() => {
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
        columns: ths.length,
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
    await page.setViewport(688, 1000);
    await page.send('Emulation.setEmulatedMedia', { media: 'print' });
    await page.goto(`${server.url}/jdbc-table.md`);
    const printTable = await jdbcPrint();
    check.eq('main page print: JDBC table uses fixed layout', printTable?.tableLayout, 'fixed');
    check.eq('main page print: table fills the printable content box without clipping cells', printTable.tableFits && printTable.cellsFit && printTable.docOverflow && printTable.contentWidth >= 680, true);
    check.eq('main page print: header and cell wrapping relaxes to anywhere', printTable.thNormalWrap && printTable.cellsAnywhere, true);
    check.eq('main page print: long JDBC URL wraps inside its column instead of clipping', printTable.urlWrapped, true);
    check.eq('main page print: table-scroll overflow becomes visible', printTable.overflowX, 'visible');
    const printCalled = await page.evaluate(`(() => { let called = 0; const original = window.print; window.print = () => { called += 1; }; document.getElementById('export-pdf')?.click(); window.print = original; return called; })()`);
    check.eq('main page export PDF button calls window.print()', printCalled, 1);
    const mainPdf = await page.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
    const mainPdfBytes = Buffer.from(mainPdf.data, 'base64');
    check.eq('main page print produces a PDF', mainPdfBytes.subarray(0, 5).toString() === '%PDF-' && mainPdfBytes.length > 5000, true);
    await page.send('Emulation.setEmulatedMedia', { media: 'screen' });

    // #204B: directory sort hover state layer gets horizontal padding without
    // shifting labels off their columns; sorting still works after the change.
    await page.setViewport(1440, 800);
    await page.goto(`${server.url}/`);
    await page.waitFor(`!document.querySelector('.dir-sort')?.disabled`, 4000);
    const dirGeometry = await page.evaluate(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      const textBox = (el) => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
      const pick = (key) => {
        const btn = document.querySelector('.dir-sort[data-sort="' + key + '"]');
        const style = getComputedStyle(btn);
        const col = btn.closest('.head-col').getBoundingClientRect();
        return { button: box(btn), text: textBox(btn), column: { left: col.left, right: col.right }, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, marginLeft: style.marginLeft, marginRight: style.marginRight };
      };
      const row = document.querySelector('.dir-row');
      return {
        name: pick('name'), size: pick('size'), time: pick('time'),
        rowName: box(row.querySelector('.nm')),
        rowSize: box(row.querySelector('.meta-size')),
        rowTime: box(row.querySelector('.meta-time')),
        docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      };
    })()`);
    check.eq('dir sort hover layer gets horizontal padding', [dirGeometry.name, dirGeometry.size, dirGeometry.time].every((g) => parseFloat(g.paddingLeft) >= 6 && parseFloat(g.paddingRight) >= 6), true);
    check.eq('dir sort negative margin keeps labels aligned to their row columns', Math.abs(dirGeometry.name.button.left + parseFloat(dirGeometry.name.paddingLeft) - dirGeometry.rowName.left) <= 1 && Math.abs(dirGeometry.size.button.right - parseFloat(dirGeometry.size.paddingRight) - dirGeometry.rowSize.right) <= 1 && Math.abs(dirGeometry.time.button.right - parseFloat(dirGeometry.time.paddingRight) - dirGeometry.rowTime.right) <= 1, true);
    check.eq('dir sort header keeps the page within the viewport', dirGeometry.docOverflow, true);
    const sortPoint = await page.evaluate(`(() => { const r = document.querySelector('.dir-sort[data-sort="size"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sortPoint.x, y: sortPoint.y });
    const hoverShown = await page.waitFor(`parseFloat(getComputedStyle(document.querySelector('.dir-sort[data-sort="size"]'), '::before').opacity) > 0.05`, 1500);
    const dirHover = await page.evaluate(`(() => {
      const btn = document.querySelector('.dir-sort[data-sort="size"]');
      const before = getComputedStyle(btn, '::before');
      const style = getComputedStyle(btn);
      const box = btn.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(btn);
      const text = range.getBoundingClientRect();
      return {
        matches: btn.matches(':hover'),
        opacity: parseFloat(before.opacity),
        top: before.top, right: before.right, bottom: before.bottom, left: before.left,
        background: style.backgroundColor,
        width: box.width, height: box.height,
        textLeft: text.left,
        textWidth: text.width,
        radius: parseFloat(style.borderTopLeftRadius),
      };
    })()`);
    check.eq('dir sort hover shows the state layer on the padded button', hoverShown && dirHover.matches && dirHover.opacity > 0.05, true);
    check.eq('dir sort hover state layer covers the expanded button box', dirHover.top === '0px' && dirHover.right === '0px' && dirHover.bottom === '0px' && dirHover.left === '0px' && Math.abs(dirHover.width - dirGeometry.size.button.width) <= 0.6 && Math.abs(dirHover.height - dirGeometry.size.button.height) <= 0.6 && dirHover.width >= dirHover.textWidth + 8 && dirHover.height >= 26, true);
    check.eq('dir sort hover keeps the button background transparent and text in place', dirHover.background === 'rgba(0, 0, 0, 0)' && Math.abs(dirHover.textLeft - dirGeometry.size.text.left) <= 0.5, true);
    await page.evaluate(`document.querySelector('.dir-sort[data-sort="size"]').click()`);
    check.eq('dir sort still sorts after the hover geometry fix', await page.waitFor(`document.querySelector('.dir-head .head-size')?.getAttribute('aria-sort') === 'ascending'`, 1500), true);
    await page.setViewport(390, 800);
    await page.goto(`${server.url}/`);
    await page.waitFor(`!document.querySelector('.dir-sort')?.disabled`, 4000);
    const mobileSort = await page.evaluate(`(() => {
      const btn = document.querySelector('.dir-sort[data-sort="name"]');
      const style = getComputedStyle(btn);
      return { paddingLeft: parseFloat(style.paddingLeft), paddingRight: parseFloat(style.paddingRight), docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1 };
    })()`);
    check.eq('390: dir sort hover layer keeps horizontal padding without page overflow', mobileSort.paddingLeft >= 4 && mobileSort.paddingRight >= 4 && mobileSort.docOverflow, true);

    // #218: 错误页在保留「返回首页」入口的同时增加「返回上一页」：有历史时
    // history.back()，直接打开没有历史时回首页，无 JS 时链接仍可回首页；
    // 360–1440、深浅色、键盘都能用且不溢出。
    const errorPage = await browser.openPage();
    try {
      await errorPage.setViewport(1440, 900);
      const missing = await fetchText(`${server.url}/missing-page`);
      check.eq('404 keeps the status and shared error template', missing.status === 404 && missing.text.includes('data-error-page="1"') && missing.text.includes('<h1>页面不存在</h1>'), true);
      await errorPage.goto(`${server.url}/missing-page`);
      const errorActions = await errorPage.evaluate(`Array.from(document.querySelectorAll('.empty-state[data-error-page="1"] .action')).map((a) => ({ label: a.textContent.trim(), href: a.getAttribute('href'), back: a.hasAttribute('data-history-back'), fallback: a.getAttribute('data-history-fallback'), primary: a.classList.contains('primary') }))`);
      check.eq('error page keeps the home entry and adds 返回上一页 with a no-JS home fallback', JSON.stringify(errorActions) === JSON.stringify([
        { label: '返回上一页', href: '/', back: true, fallback: '/', primary: true },
        { label: '返回首页', href: '/', back: false, fallback: null, primary: false },
      ]), true, JSON.stringify(errorActions));

      // 直接打开错误页（没有可回退历史）：不能掉回 about:blank，回首页且替换
      // 当前错误页记录，后退不会又回到错误页。
      const freshError = await browser.openPage();
      try {
        await freshError.goto(`${server.url}/missing-page`);
        const freshState = await freshError.evaluate(`({ canGoBack: window.navigation?.canGoBack, length: history.length })`);
        check.eq('a directly opened error page reports no history to go back to', freshState.canGoBack === false, true, JSON.stringify(freshState));
        await freshError.evaluate(`document.querySelector('[data-history-back]').click()`);
        check.eq('返回上一页 falls back to the home page without history', await freshError.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);
        check.eq('home fallback replaces the error entry instead of stacking a back loop', await freshError.evaluate(`history.length === ${freshState.length}`), true);
      } finally {
        await freshError.close();
      }

      // 有历史：优先 history.back()，回到真实上一页。
      await errorPage.goto(`${server.url}/doc.md`);
      await errorPage.evaluate(`location.assign('/missing-page')`);
      check.eq('navigating from a page to a missing URL lands on the error page', await errorPage.waitFor(`location.pathname === '/missing-page' && document.readyState === 'complete'`, 5000), true);
      await errorPage.evaluate(`document.querySelector('[data-history-back]').click()`);
      check.eq('返回上一页 prefers history.back() and returns to the real previous page', await errorPage.waitFor(`location.pathname === '/doc.md' && document.readyState === 'complete'`, 5000), true);

      // 键盘 Enter 激活与鼠标点击走同一逻辑。
      await errorPage.goto(`${server.url}/long.md`);
      await errorPage.evaluate(`location.assign('/missing-page')`);
      await errorPage.waitFor(`location.pathname === '/missing-page' && document.readyState === 'complete'`, 5000);
      await errorPage.evaluate(`document.querySelector('[data-history-back]')?.focus()`);
      await errorPage.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await errorPage.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      check.eq('keyboard Enter on 返回上一页 returns to the previous page', await errorPage.waitFor(`location.pathname === '/long.md' && document.readyState === 'complete'`, 5000), true);

      // 保留的「返回首页」始终直达首页，不受历史影响。
      await errorPage.evaluate(`location.assign('/missing-page')`);
      await errorPage.waitFor(`location.pathname === '/missing-page' && document.readyState === 'complete'`, 5000);
      await errorPage.evaluate(`Array.from(document.querySelectorAll('.empty-state[data-error-page="1"] .action')).find((a) => a.textContent.trim() === '返回首页').click()`);
      check.eq('返回首页 still navigates straight to the home page', await errorPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);

      // 360–1440、深浅色：两个按钮完整可见、不横向溢出、token 随主题变化。
      const errorThemes = [];
      for (const [width, height, theme] of [[1440, 900, 'light'], [360, 740, 'dark']]) {
        await errorPage.setViewport(width, height);
        await errorPage.evaluate(`localStorage.setItem('mirador-theme', '${theme}')`);
        await errorPage.goto(`${server.url}/missing-page`);
        const state = await errorPage.evaluate(`(() => {
          const actions = Array.from(document.querySelectorAll('.empty-state[data-error-page="1"] .action'));
          const panel = document.querySelector('.empty-state[data-error-page="1"]');
          return {
            theme: document.documentElement.dataset.theme,
            overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
            visible: actions.length === 2 && actions.every((a) => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height >= 39 && r.left >= 0 && r.right <= window.innerWidth + 0.5; }),
            colors: [getComputedStyle(panel).color, getComputedStyle(actions[0]).backgroundColor, getComputedStyle(actions[1]).backgroundColor].join('|'),
          };
        })()`);
        errorThemes.push([width, theme, state]);
      }
      check.eq('error page actions stay visible and overflow-free at 1440 light and 360 dark', errorThemes.every(([, , state]) => (state.theme === 'light' || state.theme === 'dark') && state.overflow && state.visible), true, JSON.stringify(errorThemes));
      check.eq('error page dark theme uses dark tokens', errorThemes[1][2].theme === 'dark' && errorThemes[0][2].theme === 'light' && errorThemes[0][2].colors !== errorThemes[1][2].colors, true, JSON.stringify(errorThemes));
      await errorPage.evaluate(`localStorage.setItem('mirador-theme', 'system')`);

      // 移动端触摸：360px 下点按「返回上一页」同样回到上一页。
      const touchError = await browser.openPage();
      try {
        await touchError.setViewport(360, 740);
        await touchError.goto(`${server.url}/doc.md`);
        await touchError.evaluate(`location.assign('/missing-page')`);
        await touchError.waitFor(`location.pathname === '/missing-page' && document.readyState === 'complete'`, 5000);
        await touchError.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        const touchPoint = await touchError.evaluate(`(() => { const r = document.querySelector('[data-history-back]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        await touchError.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchPoint.x, y: touchPoint.y, id: 1, force: 1 }] });
        await touchError.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        check.eq('mobile touch on 返回上一页 returns to the previous page', await touchError.waitFor(`location.pathname === '/doc.md' && document.readyState === 'complete'`, 5000), true);
      } finally {
        await touchError.close();
      }

      // 无 JS：错误页上的链接仍可回到首页（可用的 fallback）。
      const noJsError = await browser.openPage();
      try {
        await noJsError.send('Emulation.setScriptExecutionDisabled', { value: true });
        await noJsError.goto(`${server.url}/missing-page`);
        const noJsActions = await noJsError.evaluate(`(() => {
          const actions = Array.from(document.querySelectorAll('.empty-state[data-error-page="1"] .action'));
          return { nojs: document.documentElement.classList.contains('no-js'), labels: actions.map((a) => a.textContent.trim()), hrefs: actions.map((a) => a.getAttribute('href')) };
        })()`);
        check.eq('no-JS error page keeps usable 返回上一页/返回首页 home links', noJsActions.nojs && noJsActions.labels.join('|') === '返回上一页|返回首页' && noJsActions.hrefs.join('|') === '/|/', true, JSON.stringify(noJsActions));
        await noJsError.evaluate(`document.querySelector('[data-history-back]').click()`);
        check.eq('no-JS 返回上一页 falls back to the home page', await noJsError.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 5000), true);
      } finally {
        await noJsError.close();
      }
    } finally {
      await errorPage.close();
    }

    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
