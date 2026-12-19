import { FIXTURES, startServer, launchBrowser, withTempRoot, fetchText } from './harness.mjs';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'source/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/demo.rs`);
    check.eq('source title in topbar', await page.evaluate(`document.querySelector('.topbar-title h1')?.textContent`), 'demo.rs');
    check.eq('line anchor present', await page.evaluate(`document.getElementById('L3') !== null`), true);
    check.eq('line numbers rendered', await page.evaluate(`document.querySelectorAll('.gutter a').length >= 8`), true);
    check.eq('highlight.js colors source', await page.waitFor(`document.querySelectorAll('code.hljs span').length > 0`, 4000), true);
    await page.evaluate(`document.getElementById('find-open')?.click()`);
    check.eq('find panel opens', await page.waitFor(`document.getElementById('find-panel')?.hidden === false`, 2000), true);
    await page.evaluate(`(() => { const i = document.getElementById('find-input'); i.value = 'add'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await new Promise((r) => setTimeout(r, 250));
    check.eq('find returns matches', await page.evaluate(`document.getElementById('find-count')?.textContent !== '0/0'`), true);
    await page.goto(`${server.url}/format.json`);
    check.eq('format button present for json', await page.evaluate(`document.getElementById('format-toggle') !== null`), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('format button reflects active state immediately', await page.evaluate(`document.getElementById('format-toggle').classList.contains('is-active')`), true);
    check.eq('fast format does not flash loading overlay', await page.evaluate(`document.querySelector('.source-loading-overlay') === null`), true);
    check.eq('format view appears', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('\\n  "name"')`, 5000), true);
    check.eq('format loading overlay removed after completion', await page.evaluate(`document.querySelector('.source-loading-overlay') === null`), true);
    check.eq('format view has formatted line numbers', await page.evaluate(`document.querySelectorAll('.source-format-view .gutter a').length >= 5`), true);
    check.eq('format view line numbers keep 21px line spacing', await page.evaluate(`(() => { const a = Array.from(document.querySelectorAll('.source-format-view .gutter a')); if (a.length < 2) return false; const gap = a[1].getBoundingClientRect().top - a[0].getBoundingClientRect().top; const codeGap = document.querySelector('.source-format-view .code').getBoundingClientRect().height / Math.max(1, a.length); return Math.abs(gap - 21) <= 1; })()`), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('format toggle restores original', await page.evaluate(`document.querySelector('.source-format-view') === null && document.querySelector('.source-wrap:not([hidden]) code')?.textContent.includes('"items":[1,2,3,4,5]')`), true);

    await page.goto(`${server.url}/format.json`);
    await page.evaluate(`(() => {
      const RealWorker = window.Worker;
      window.__realWorker = RealWorker;
      window.Worker = class {
        constructor(url, options) {
          this.inner = new RealWorker(url, options);
          this.inner.onmessage = (event) => window.setTimeout(() => { if (this.onmessage) this.onmessage(event); }, 600);
          this.inner.onerror = (event) => { if (this.onerror) this.onerror(event); };
        }
        postMessage(message) { this.inner.postMessage(message); }
        terminate() { this.inner.terminate(); }
      };
    })()`);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('slow format hides overlay before threshold', await page.evaluate(`document.querySelector('.source-loading-overlay') === null`), true);
    check.eq('slow format shows skeleton loading overlay after delay', await page.waitFor(`document.querySelector('.source-loading-overlay .source-skeleton-token') !== null`, 1500), true);
    await new Promise((r) => setTimeout(r, 60));
    const overlayAlignment = await page.evaluate(`(() => {
      const overlay = document.querySelector('.source-loading-overlay')?.getBoundingClientRect();
      const wrap = document.querySelector('.source-wrap')?.getBoundingClientRect();
      const header = document.querySelector('.island-head')?.getBoundingClientRect();
      if (!overlay || !wrap) return { ok: false, overlay: null };
      const left = Math.max(wrap.left, 0);
      const top = header ? Math.max(wrap.top, header.bottom, 0) : Math.max(wrap.top, 0);
      const right = Math.max(left, Math.min(wrap.right, innerWidth));
      const bottom = Math.max(top, Math.min(wrap.bottom, innerHeight));
      const ok = Math.abs(overlay.left - left) <= 2 &&
        Math.abs(overlay.width - (right - left)) <= 2 &&
        Math.abs(overlay.top - top) <= 2 && Math.abs(overlay.bottom - bottom) <= 2;
      return { ok, overlay: { left: overlay.left, top: overlay.top, width: overlay.width, bottom: overlay.bottom }, expected: { left, top, width: right - left, bottom }, viewport: [innerWidth, innerHeight] };
    })()`);
    check('format overlay aligns with code area below header', overlayAlignment.ok, JSON.stringify(overlayAlignment));
    check.eq('format overlay avoids minimap column', await page.evaluate(`(() => {
      const overlay = document.querySelector('.source-loading-overlay')?.getBoundingClientRect();
      const wrap = document.querySelector('.source-wrap')?.getBoundingClientRect();
      const minimap = document.querySelector('.minimap')?.getBoundingClientRect();
      if (!overlay || !wrap) return false;
      return !minimap || minimap.width === 0 || overlay.right <= minimap.left + 1;
    })()`), true);
    check.eq('format skeleton aligns with code body after gutter', await page.evaluate(`(() => {
      const row = document.querySelector('.source-skeleton-row')?.getBoundingClientRect();
      const code = document.querySelector('.source-wrap .code code')?.getBoundingClientRect();
      if (!row || !code) return false;
      return Math.abs(row.left - code.left) <= 2;
    })()`), true);
    check.eq('slow format completes and removes overlay', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('\\n  "name"') && document.querySelector('.source-loading-overlay') === null`, 5000), true);
    const expectedLines = {
      'data.json': 10,
      'script.js': 8,
      'module.mjs': 5,
      'legacy.cjs': 5,
      'component.jsx': 10,
      'types.ts': 8,
      'component.tsx': 8,
      'styles.css': 12,
      'styles.scss': 12,
      'styles.less': 10,
      'page.html': 12,
      'legacy.htm': 12,
      'page.xhtml': 10,
      'page.xht': 10,
      'notes.md': 8,
      'guide.markdown': 7,
      'config.yaml': 4,
      'config.yml': 4,
      'doc.mdx': 3,
      'data.jsonc': 4,
      'tag.vue': 8,
      'widget.svelte': 7,
      'schema.graphql': 8,
      'query.gql': 8,
      'config.xml': 6,
      'settings.ini': 4,
      'legacy.cfg': 4,
      'legacy.conf': 3,
      'app.properties': 3,
      'app.env': 3,
      '.editorconfig': 4,
      'Sample.java': 10,
    };
    const formatFixtures = [
      ['/format/data.json', 'data.json'],
      ['/format/script.js', 'script.js'],
      ['/format/module.mjs', 'module.mjs'],
      ['/format/legacy.cjs', 'legacy.cjs'],
      ['/format/component.jsx', 'component.jsx'],
      ['/format/types.ts', 'types.ts'],
      ['/format/component.tsx', 'component.tsx'],
      ['/format/styles.css', 'styles.css'],
      ['/format/styles.scss', 'styles.scss'],
      ['/format/styles.less', 'styles.less'],
      ['/format/page.html?raw=1', 'page.html'],
      ['/format/legacy.htm?raw=1', 'legacy.htm'],
      ['/format/page.xhtml', 'page.xhtml'],
      ['/format/page.xht', 'page.xht'],
      ['/format/notes.md?raw=1', 'notes.md'],
      ['/format/guide.markdown?raw=1', 'guide.markdown'],
      ['/format/config.yaml', 'config.yaml'],
      ['/format/config.yml', 'config.yml'],
      ['/format/doc.mdx', 'doc.mdx'],
      ['/format/data.json5', 'data.json5'],
      ['/format/data.jsonc', 'data.jsonc'],
      ['/format/tag.vue', 'tag.vue'],
      ['/format/widget.svelte', 'widget.svelte'],
      ['/format/schema.graphql', 'schema.graphql'],
      ['/format/query.gql', 'query.gql'],
      ['/format/config.xml', 'config.xml'],
      ['/format/settings.ini', 'settings.ini'],
      ['/format/legacy.cfg', 'legacy.cfg'],
      ['/format/legacy.conf', 'legacy.conf'],
      ['/format/app.properties', 'app.properties'],
      ['/format/app.env', 'app.env'],
      ['/format/.editorconfig', '.editorconfig'],
      ['/format/Sample.java', 'Sample.java'],
    ];
    for (const [fixturePath, label] of formatFixtures) {
      await page.goto(`${server.url}${fixturePath}`);
      const hasButton = await page.evaluate(`document.getElementById('format-toggle') !== null`);
      if (!hasButton) {
        check.eq(`format button present for ${label}`, hasButton, true);
        continue;
      }
      await page.evaluate(`document.getElementById('format-toggle').click()`);
      const formatted = await page.waitFor(`document.querySelector('.source-format-view code') !== null && (document.querySelector('.source-format-view code')?.textContent || '').trim().length > 0`, 6000);
      check.eq(`format works for ${label}`, formatted, true);
      if (expectedLines[label]) {
        const lineCount = await page.evaluate(`(document.querySelector('.source-format-view code')?.textContent || '').split('\\n').length`);
        check.eq(`${label} formats into multiple lines`, lineCount >= expectedLines[label], true);
      }
      if (label === 'config.xml') {
        check.eq('XML formatting expands nested tags', await page.evaluate(`(() => {
          const text = document.querySelector('.source-format-view code')?.textContent || '';
          return text.includes('<project name="mirador" version="3.4.1">\\n  <modules>\\n    <module name="web" path="./web" />');
        })()`), true);
      }
      if (label === 'Sample.java') {
        check.eq('Java formatting uses dedicated worker', await page.evaluate(`(() => {
          const text = document.querySelector('.source-format-view code')?.textContent || '';
          return text.includes('public class Sample {') && text.includes('      System.out.println("hi" + y);');
        })()`), true);
      }
      if (label === 'data.json') {
        check.eq('JSON formatting expands nested objects and arrays', await page.evaluate(`(() => {
          const text = document.querySelector('.source-format-view code')?.textContent || '';
          return text.includes('  "features": [\\n    "source",') &&
            text.includes('  "limits": {\\n    "maxPreview": "20M",') &&
            text.includes('    "exportMaxPages": 200\\n  }');
        })()`), true);
      }
    }
    await page.goto(`${server.url}/minimap-long.rs`);
    const codeLeftBefore = await page.evaluate(`document.querySelector('.source-wrap .code code')?.getBoundingClientRect().left || 0`);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('large formatted view uses chunks', await page.waitFor(`document.querySelectorAll('.source-format-view .source-chunk').length > 0`, 8000), true);
    check.eq('large formatted view restores lazy highlight', await page.waitFor(`document.querySelectorAll('.source-format-view code.hljs span').length > 0`, 8000), true);
    const codeLeftAfter = await page.evaluate(`document.querySelector('.source-format-view .code code')?.getBoundingClientRect().left || 0`);
    check.eq('large formatted view keeps code column aligned', Math.abs(codeLeftBefore - codeLeftAfter) <= 1, true);
    await page.goto(`${server.url}/plain.txt`);
    check.eq('format button hidden for unsupported language', await page.evaluate(`document.getElementById('format-toggle') === null`), true);
    await page.goto(`${server.url}/notes`);
    check.includes('extensionless text source page', await page.html(), 'notes');
    await page.goto(`${server.url}/mdx.mdx`);
    check.includes('mdx source page', await page.html(), 'MDX source');
    await page.setViewport(1440, 600);
    await page.goto(`${server.url}/minimap.rs`);
    check.eq('minimap island mounted on source page', await page.waitFor(`window.__miradorIslands?.mounted.includes('minimap')`, 3000), true);
    check.eq('minimap scrollbar stays inside island', await page.evaluate(`(() => { const card = document.querySelector('.content-card').getBoundingClientRect(); const rail = document.querySelector('.card-scrollbar'); const thumb = rail.querySelector('.card-scrollbar-thumb'); return getComputedStyle(rail).display !== 'none' && rail.getBoundingClientRect().right <= card.right - 8 && thumb.getBoundingClientRect().right <= card.right - 10; })()`), true);
    check.eq('minimap blends with card surface without border', await page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('.minimap')); return s.backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(s.borderLeftWidth) === 0; })()`), true);
    check.eq('minimap back-to-top clears scrollbar', await page.evaluate(`(() => { const rail = document.querySelector('.card-scrollbar').getBoundingClientRect(); const top = document.querySelector('.totop').getBoundingClientRect(); return getComputedStyle(document.querySelector('.totop')).display !== 'none' && top.right <= rail.left - 8; })()`), true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  const temp = await withTempRoot('source', async (root) => {
    const lines = Array.from({ length: 8000 }, (_, i) => `line ${i + 1} the quick brown fox jumps over the lazy dog`);
    await writeFile(join(root, 'large.txt'), lines.join('\n') + '\nlast-line-marker\n');
    await writeFile(join(root, 'oversized.txt'), 'x'.repeat(4096) + '\n');
  });
  const largeServer = await startServer({ root: temp.root, extraArgs: ['--max-preview', '1K'] });
  try {
    const lite = await fetchText(`${largeServer.url}/oversized.txt`);
    check.includes('lightweight source mode', lite.text, 'data-source-lite="1"');
    check.excludes('lightweight mode disables format button', lite.text, 'format-toggle');
    check.excludes('lightweight mode disables highlight.js', lite.text, 'highlight.js');
    check.includes('lightweight mode keeps download', lite.text, 'download=1');
  } finally {
    await largeServer.stop();
  }
  const chunkServer = await startServer({ root: temp.root });
  try {
    const chunk = await fetchText(`${chunkServer.url}/large.txt`);
    check.includes('large source chunked', chunk.text, 'class="source-chunk"');
    check.includes('large source full text retained', chunk.text, 'last-line-marker');
  } finally {
    await chunkServer.stop();
    await temp.cleanup();
  }
}
