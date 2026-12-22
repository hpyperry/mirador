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
    await page.waitFor(`document.getElementById('copy-file') !== null`, 2000);
    await page.evaluate(`(() => {
      window.__copiedSource = '';
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copiedSource = text; } } });
      document.getElementById('copy-file').click();
    })()`);
    check.eq('file copy action enters copied state', await page.waitFor(`(() => { const b = document.getElementById('copy-file'); return b?.dataset.copyState === 'copied' && b.querySelector('.icon')?.dataset.icon === 'check' && b.querySelector('span:not(.icon)')?.textContent === '已复制' && b.getAttribute('aria-label') === '已复制' && b.dataset.tip === '已复制'; })()`, 3000), true);
    check.includes('file copy action copies decoded source', await page.evaluate(`window.__copiedSource || ''`), 'pub fn add');
    check.eq('file copy action returns to idle after feedback delay', await page.waitFor(`(() => { const b = document.getElementById('copy-file'); return b?.dataset.copyState === 'idle' && b.querySelector('.icon')?.dataset.icon === 'content_copy' && b.querySelector('span:not(.icon)')?.textContent === '复制' && b.getAttribute('aria-label') === '复制全文' && b.dataset.tip === '复制'; })()`, 4500), true);
    await page.evaluate(`document.getElementById('find-open')?.click()`);
    check.eq('find panel opens', await page.waitFor(`document.getElementById('find-panel')?.hidden === false`, 2000), true);
    await page.evaluate(`(() => { const i = document.getElementById('find-input'); i.value = 'add'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    check.eq('find returns matches', await page.waitFor(`document.getElementById('find-count')?.textContent !== '0/0'`, 3000), true);
    await page.goto(`${server.url}/format.json`);
    check.eq('format button present for json', await page.evaluate(`document.getElementById('format-toggle') !== null`), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('format button reflects active state immediately', await page.evaluate(`document.getElementById('format-toggle').classList.contains('is-active')`), true);
    check.eq('fast format does not flash loading overlay', await page.evaluate(`document.querySelector('.source-loading-overlay') === null`), true);
    check.eq('format view appears', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('\\n  "name"')`, 5000), true);
    check.eq('format loading overlay removed after completion', await page.evaluate(`document.querySelector('.source-loading-overlay') === null`), true);
    check.eq('format view has formatted line numbers', await page.evaluate(`document.querySelectorAll('.source-format-view .gutter a').length >= 5`), true);
    check.eq('format view line numbers keep 21px line spacing', await page.evaluate(`(() => { const a = Array.from(document.querySelectorAll('.source-format-view .gutter a')); if (a.length < 2) return false; const gap = a[1].getBoundingClientRect().top - a[0].getBoundingClientRect().top; const codeGap = document.querySelector('.source-format-view .code').getBoundingClientRect().height / Math.max(1, a.length); return Math.abs(gap - 21) <= 1; })()`), true);
    check.eq('format view line anchors are unique and active', await page.evaluate(`(() => {
      const ids = Array.from(document.querySelectorAll('[id^="L"]')).map((el) => el.id);
      return ids.length > 0 && ids.length === new Set(ids).size && document.getElementById('L1')?.closest('.source-format-view') !== null;
    })()`), true);
    await page.evaluate(`document.getElementById('find-open')?.click()`);
    await page.evaluate(`(() => { const i = document.getElementById('find-input'); i.value = 'name'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.waitFor(`document.querySelectorAll('.source-format-view mark.find-hit').length > 0`, 2000);
    check.eq('find marks formatted view without duplicating hidden roots', await page.evaluate(`document.querySelectorAll('.source-format-view mark.find-hit').length > 0 && document.querySelector('.source-wrap[hidden] mark.find-hit') === null`), true);
    await page.evaluate(`document.querySelector('.find-close')?.click()`);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('format toggle restores original', await page.evaluate(`document.querySelector('.source-format-view') === null && document.querySelector('.source-wrap:not([hidden]) code')?.textContent.includes('"items":[1,2,3,4,5]')`), true);
    check.eq('format toggle restores original line anchors', await page.evaluate(`document.getElementById('L1')?.closest('.source-format-view') === null && document.querySelectorAll('.source-wrap[hidden]').length === 0`), true);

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
      'schema.xsd': 8,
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
      ['/format/schema.xsd', 'schema.xsd'],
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
      if (label === 'schema.xsd') {
        check.eq('xsd label shown', await page.evaluate(`document.querySelector('.source-kind')?.textContent`), 'XSD');
        check.eq('xsd highlights as xml', await page.evaluate(`document.querySelector('.source-wrap code')?.className.includes('language-xml')`), true);
      }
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
      if (label === 'schema.xsd') {
        check.eq('XSD formatting expands nested schema tags', await page.evaluate(`(() => {
          const text = document.querySelector('.source-format-view code')?.textContent || '';
          return text.includes('<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">\\n  <xs:element name="note" type="noteType" />') &&
            text.includes('    <xs:sequence>\\n      <xs:element name="to" type="xs:string" />');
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
    for (const [fixturePath, label, expectedClass, noteNeedle] of [
      ['/format/legacy.dtd', 'DTD', 'language-xml', 'DTD 无内置格式化器'],
      ['/format/script.bat', 'BAT', 'language-dos', 'BAT/CMD 无内置格式化器'],
      ['/format/helper.cmd', 'BAT', 'language-dos', 'BAT/CMD 无内置格式化器'],
    ]) {
      await page.goto(`${server.url}${fixturePath}`);
      await page.waitFor(`document.querySelectorAll('code.hljs span').length > 0`, 4000);
      const unsupported = await page.evaluate(`(() => ({
        label: document.querySelector('.source-kind')?.textContent || '',
        highlight: document.querySelector('.source-wrap code')?.className || '',
        hasFormatButton: document.getElementById('format-toggle') !== null,
        note: document.querySelector('.source-format-note')?.textContent || '',
        noteMarked: document.querySelector('.source-format-note')?.dataset.formatUnsupported === '1',
        highlighted: document.querySelectorAll('code.hljs span').length > 0,
      }))()`);
      check.eq(`${label} label for ${fixturePath}`, unsupported.label, label);
      check.includes(`${label} highlight class for ${fixturePath}`, unsupported.highlight, expectedClass);
      check.eq(`${label} source highlights for ${fixturePath}`, unsupported.highlighted, true);
      check.eq(`${label} hides format button for ${fixturePath}`, unsupported.hasFormatButton, false);
      check.includes(`${label} explains missing formatter for ${fixturePath}`, unsupported.note, noteNeedle);
      check.eq(`${label} marks formatter note for ${fixturePath}`, unsupported.noteMarked, true);
      check.includes(`${label} points at plugin directory for ${fixturePath}`, unsupported.note, '插件目录清单');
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
    await page.setViewport(320, 640);
    await page.goto(`${server.url}/minimap.rs`);
    const mobileSource = await page.evaluate(`(() => {
      const head = document.querySelector('.island-head');
      const more = document.querySelector('.island-more .more-btn').getBoundingClientRect();
      const info = document.querySelector('.island-meta-menu .more-btn').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        collapsed: head.classList.contains('is-collapsed') && head.classList.contains('is-meta-collapsed'),
        aligned: Math.abs(more.top - info.top) <= 0.5 && Math.abs(more.height - info.height) <= 0.5,
        chipCount: document.querySelectorAll('.island-meta-item').length,
      };
    })()`);
    check.eq('320 source collapses actions and metadata into aligned rows', mobileSource.overflow && mobileSource.collapsed && mobileSource.aligned && mobileSource.chipCount >= 5, true);
    await page.evaluate(`document.querySelector('.island-meta-menu .more-btn').click()`);
    check.eq('320 source info menu keeps all metadata chips', await page.waitFor(`(() => { const panel = document.querySelector('.island-meta-menu .meta-panel'); if (!panel || panel.hidden) return false; const chips = Array.from(panel.querySelectorAll('.island-meta-item')); return chips.length >= 5 && chips.every((chip) => getComputedStyle(chip).display !== 'none' && chip.getBoundingClientRect().width > 0) && chips.some((chip) => chip.classList.contains('source-encoding')); })()`, 2000), true);
    await page.evaluate(`document.querySelector('.island-more .more-btn')?.click()`);
    check.eq('320 source more menu shows labeled actions', await page.waitFor(`(() => { const panel = document.querySelector('.island-more .more-panel'); if (!panel || panel.hidden) return false; const labels = Array.from(panel.querySelectorAll('.action')).map((el) => el.textContent.trim()); return labels.includes('搜索') && labels.includes('复制'); })()`, 2000), true);
    await page.evaluate(`(() => { const card = document.querySelector('.content-card'); card.scrollTop = 300; })()`);
    check.eq('320 source scrollbar stays inside island without page bounce', await page.waitFor(`(() => {
      const rail = Array.from(document.querySelectorAll('.card-scrollbar')).find((el) => getComputedStyle(el).display !== 'none');
      if (!rail) return false;
      const cardEl = document.querySelector('.content-card');
      const card = cardEl.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      const thumb = rail.querySelector('.card-scrollbar-thumb').getBoundingClientRect();
      return getComputedStyle(cardEl).overflowY === 'auto' && getComputedStyle(cardEl).overscrollBehaviorY === 'none' &&
        rr.right <= card.right - 8 && rr.left >= card.left + 8 && thumb.right <= card.right - 10 &&
        rr.top >= card.top + 4 && rr.bottom <= card.bottom - 4;
    })()`, 2000), true);
    await page.goto(`${server.url}/format/data.json`);
    await page.waitFor(`document.getElementById('format-toggle') !== null`, 2000);
    const topBeforeFormat = await page.evaluate(`(() => {
      const top = document.querySelector('.totop').getBoundingClientRect();
      const rail = Array.from(document.querySelectorAll('.card-scrollbar')).find((el) => getComputedStyle(el).display !== 'none');
      return { right: Math.round(top.right), railLeft: Math.round(rail.getBoundingClientRect().left) };
    })()`);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    await page.waitFor(`document.body.dataset.sourceFormatted === '1'`, 6000);
    await new Promise((r) => setTimeout(r, 300));
    const topAfterFormat = await page.evaluate(`(() => {
      const top = document.querySelector('.totop').getBoundingClientRect();
      const rail = Array.from(document.querySelectorAll('.card-scrollbar')).find((el) => getComputedStyle(el).display !== 'none');
      return { right: Math.round(top.right), railLeft: Math.round(rail.getBoundingClientRect().left) };
    })()`);
    check.eq('320 format keeps back-to-top position and scrollbar gap', topBeforeFormat.right === topAfterFormat.right && topAfterFormat.right <= topAfterFormat.railLeft - 8, true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  const noTools = await startServer({ root: join(FIXTURES, 'source/root'), env: { PATH: '' }, noSettings: true });
  try {
    const shellPage = await fetchText(`${noTools.url}/format/deploy.sh`);
    check.includes('shell source label', shellPage.text, '>Shell<');
    check.includes('shell source explains missing formatter', shellPage.text, 'Shell 无内置格式化器');
    check.includes('shell source points at shfmt', shellPage.text, 'shfmt');
    check.includes('shell source points at settings path', shellPage.text, '插件与能力');
    check.excludes('shell source hides format button without shfmt', shellPage.text, 'format-toggle');
  } finally {
    await noTools.stop();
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
