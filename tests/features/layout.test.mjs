import { FIXTURES, startServer, launchBrowser } from './harness.mjs';
import { join } from 'node:path';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'layout/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('topbar shows filename', await page.evaluate(`document.querySelector('.topbar-title h1')?.textContent`), 'doc.md');
    check.eq('gap breadcrumb present', await page.evaluate(`document.querySelector('.gap-crumb .crumbs') !== null`), true);
    check.eq('island head is sticky', await page.evaluate(`getComputedStyle(document.querySelector('.island-head')).position`), 'sticky');
    check.eq('toc island visible at 1440', await page.waitFor(`document.body?.dataset.hasToc === '1' && getComputedStyle(document.getElementById('toc-island')).display !== 'none'`, 3000), true);
    check.eq('toc lists headings', await page.evaluate(`document.querySelectorAll('#toc-island .toc-link').length >= 6`), true);
    check.eq('reading width capped at 1200', await page.evaluate(`document.querySelector('.markdown-body').getBoundingClientRect().width <= 1201`), true);
    check.eq('blockquote padding symmetric', await page.evaluate(`(() => { const q = document.querySelector('.markdown-body blockquote'); const s = getComputedStyle(q); return s.paddingTop === s.paddingBottom && parseFloat(s.paddingTop) > 0; })()`), true);
    await page.setViewport(1200, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('toc rail at 1200', await page.evaluate(`getComputedStyle(document.getElementById('toc-rail')).display !== 'none'`), true);
    await page.setViewport(1000, 900);
    await page.goto(`${server.url}/doc.md`);
    check.eq('inline toc below 1100', await page.evaluate(`document.querySelector('.toc-inline') !== null`), true);
    await page.setViewport(390, 844);
    await page.goto(`${server.url}/doc.md`);
    check.eq('no horizontal overflow on mobile', await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true);
    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    check.eq('appearance popover opens', await page.waitFor(`document.getElementById('appearance-pop')?.hidden === false`, 2000), true);
    await page.evaluate(`document.querySelector('[data-theme-opt="dark"]').click()`);
    check.eq('dark theme persists to localStorage', await page.evaluate(`localStorage.getItem('mirador-theme')`), 'dark');
    check.eq('dark theme applied', await page.evaluate(`document.documentElement.dataset.theme`), 'dark');
    check.eq('palette options available', await page.evaluate(`document.querySelectorAll('[data-palette-opt]').length`), 6);
    check.eq('default palette is tide', await page.evaluate(`document.documentElement.dataset.palette`), 'tide');
    const basePrimary = await page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-primary').trim()`);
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
    await page.goto(`${server.url}/no-toc.md`);
    check.eq('no-toc stays single column', await page.evaluate(`document.body.dataset.hasToc !== '1'`), true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
