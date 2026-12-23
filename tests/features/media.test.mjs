import { FIXTURES, startServer, launchBrowser, fetchText } from './harness.mjs';
import { join } from 'node:path';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'media/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/`);
    check.eq('media rows marked', await page.evaluate(`['image','video','audio'].every((kind) => document.querySelector('.dir-row[data-media="' + kind + '"]') !== null)`), true);
    await page.evaluate(`document.querySelector('.dir-row[data-media="image"] a.nm').click()`);
    check.eq('media viewer opens on image click', await page.waitFor(`document.querySelector('dialog.media-viewer')?.open === true`, 3000), true);
    check.eq('media viewer is marked aria-modal', await page.evaluate(`document.querySelector('dialog.media-viewer')?.getAttribute('aria-modal') === 'true'`), true);
    check.eq('media viewer shows image', await page.evaluate(`document.querySelector('dialog.media-viewer img') !== null`), true);
    check.eq('media viewer playlist counter shows position', await page.evaluate(`document.querySelector('.media-count')?.textContent.replace(/\s+/g, ' ').trim()`), '2 / 4');
    check.eq('playlist toolbar marks nav layout', await page.evaluate(`document.querySelector('.media-toolbar')?.classList.contains('has-nav')`), true);
    check.eq('media viewer open animation settles', await page.waitFor(`(() => { const d = document.querySelector('dialog.media-viewer'); return d && d.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'); })()`, 2000), true);
    const navBefore = await page.evaluate(`(() => {
      const pos = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; };
      return { prev: pos('[data-media="prev"]'), next: pos('[data-media="next"]'), name: pos('.media-name') };
    })()`);
    await page.evaluate(`document.querySelector('button[data-media="next"]').click()`);
    check.eq('next switches to audio media', await page.waitFor(`document.querySelector('dialog.media-viewer .media-audio') !== null`, 2000), true);
    await page.waitFor(`(() => { const d = document.querySelector('dialog.media-viewer'); return d && d.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'); })()`, 2000);
    const navAfter = await page.evaluate(`(() => {
      const pos = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; };
      return { prev: pos('[data-media="prev"]'), next: pos('[data-media="next"]'), name: pos('.media-name') };
    })()`);
    check.eq('playlist nav stays fixed when media name and actions change', JSON.stringify(navBefore), JSON.stringify(navAfter));
    await page.evaluate(`document.querySelector('button[data-media="prev"]').click()`);
    check.eq('prev returns to image media', await page.waitFor(`document.querySelector('dialog.media-viewer img') !== null`, 2000), true);
    const close = await page.evaluate(`(() => { const b = document.querySelector('dialog.media-viewer .media-close, dialog.media-viewer [data-media-close], dialog.media-viewer button[aria-label*="关闭"]'); if (b) b.click(); return Boolean(b); })()`);
    check.eq('media viewer has close button', close, true);
    check.eq('media viewer closes', await page.waitFor(`document.querySelector('dialog.media-viewer')?.open !== true`, 2000), true);
    await page.evaluate(`document.querySelector('.dir-row[data-media="video"] .meta-time').click()`);
    check.eq('media row metadata opens row preview', await page.waitFor(`document.querySelector('dialog.media-viewer')?.open === true && document.querySelector('dialog.media-viewer .media-video') !== null`, 2000), true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    check.eq('media viewer Esc closes through native dialog cancel', await page.waitFor(`document.querySelector('dialog.media-viewer')?.open !== true`, 2000), true);
    await page.goto(`${server.url}/demo.md`);
    check.eq('markdown image zoom link present', await page.evaluate(`document.querySelector('.markdown-body a.zoom img') !== null`), true);
    const pdf = await fetch(`${server.url}/sample.pdf`);
    check.includes('pdf inline mime', pdf.headers.get('content-type') || '', 'application/pdf');
    const video = await fetch(`${server.url}/clip.mp4`);
    check.includes('video mime', video.headers.get('content-type') || '', 'video/mp4');
    const audio = await fetch(`${server.url}/tone.wav`);
    check.includes('audio mime', audio.headers.get('content-type') || '', 'audio/');

    // #217: `.xhtml` is an HTML document, not a media row; its relative media
    // and inline script run like `.html` on a trusted root.
    const xhtml = await fetch(`${server.url}/embed.xhtml`);
    check.eq('trusted xhtml media page status', xhtml.status, 200);
    check.eq('trusted xhtml media page mime', xhtml.headers.get('content-type'), 'application/xhtml+xml');
    check.eq('trusted xhtml media page has no CSP', xhtml.headers.get('content-security-policy'), null);
    await page.goto(`${server.url}/`);
    check.eq('xhtml row is not marked as media', await page.evaluate(`document.querySelector('.dir-row[data-file="embed.xhtml"]')?.hasAttribute('data-media') === false`), true);
    check.eq('xhtml row keeps the html source entry', await page.evaluate(`document.querySelector('.dir-row[data-file="embed.xhtml"] a.dl[href$="?raw=1"]') !== null`), true);
    await page.goto(`${server.url}/embed.xhtml`);
    check.eq('trusted xhtml page runs inline script', await page.waitFor(`document.getElementById('media-title')?.textContent === 'XHTML media ok'`, 3000), true);
    check.eq('trusted xhtml page loads its relative media', await page.waitFor(`(document.getElementById('media-image')?.naturalWidth || 0) > 0`, 3000), true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
