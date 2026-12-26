import { FIXTURES, startServer, launchBrowser, withTempRoot, fetchText, sleep } from './harness.mjs';
import { join } from 'node:path';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { preservesContent } from '../../web/src/format/content.ts';

/** Delay the format worker's reply so the 180ms anti-flash overlay is visible. */
async function delayFormatWorker(page, delayMs = 600) {
  await page.evaluate(`(() => {
    const RealWorker = window.Worker;
    window.__realWorker = RealWorker;
    window.Worker = class {
      constructor(url, options) {
        this.inner = new RealWorker(url, options);
        this.inner.onmessage = (event) => window.setTimeout(() => { if (this.onmessage) this.onmessage(event); }, ${delayMs});
        this.inner.onerror = (event) => { if (this.onerror) this.onerror(event); };
      }
      postMessage(message) { this.inner.postMessage(message); }
      terminate() { this.inner.terminate(); }
    };
  })()`);
}

// 测试侧独立的 token 视图：注释/字面量原文逐字保留，其余非空白字符序列一致。
// 它与实现共用同一套断言口径，但自行扫描，避免只依赖生产校验自证。
const RAW_LEX = {
  js: { line: ['//'], block: [['/*', '*/']], quotes: ["'", '"', '`'] },
  json: { line: [], block: [], quotes: ['"'] },
  json5: { line: ['//'], block: [['/*', '*/']], quotes: ["'", '"'] },
  java: { line: ['//'], block: [['/*', '*/']], quotes: ["'", '"'] },
  css: { line: [], block: [['/*', '*/']], quotes: ["'", '"'] },
  scss: { line: ['//'], block: [['/*', '*/']], quotes: ["'", '"'] },
  less: { line: ['//'], block: [['/*', '*/']], quotes: ["'", '"'] },
  html: { line: [], block: [['<!--', '-->']], quotes: ["'", '"'] },
  xml: { line: [], block: [['<!--', '-->']], quotes: ["'", '"'] },
  yaml: { line: ['#'], block: [], quotes: ["'", '"'] },
  graphql: { line: ['#'], block: [], quotes: ['"'] },
  properties: { line: ['#', '!'], block: [], quotes: [] },
  ini: { line: [';', '#'], block: [], quotes: [] },
  md: { line: [], block: [], quotes: [] },
};

function rawTokenAt(text, index, mode) {
  const rules = RAW_LEX[mode];
  for (const [open, close] of rules.block) {
    if (text.startsWith(open, index)) {
      const end = text.indexOf(close, index + open.length);
      return end < 0 ? text.length : end + close.length;
    }
  }
  for (const open of rules.line) {
    if (text.startsWith(open, index)) {
      let end = index;
      while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end += 1;
      return end;
    }
  }
  for (const quote of rules.quotes) {
    if (text[index] !== quote) continue;
    let cursor = index + 1;
    while (cursor < text.length) {
      if (text[cursor] === '\\' && quote !== '`') {
        cursor += 2;
        continue;
      }
      if (text[cursor] === quote) return cursor + 1;
      cursor += 1;
    }
    return -1;
  }
  return -1;
}

function contentSignature(text, mode) {
  const parts = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (/\s/.test(text[cursor])) {
      cursor += 1;
      continue;
    }
    const end = rawTokenAt(text, cursor, mode);
    if (end > cursor) {
      parts.push(`\u0000R${end - cursor}:${text.slice(cursor, end)}`);
      cursor = end;
      continue;
    }
    parts.push(text[cursor]);
    cursor += 1;
  }
  return parts.join('');
}

// 每个格式化夹具的独立断言口径：[测试侧词法模式, 服务端声明的 parser]。
const FORMAT_CONTENT = {
  'data.json': ['json', 'json'],
  'script.js': ['js', 'babel'],
  'no-semi.js': ['js', 'babel'],
  'mixed-quotes.js': ['js', 'babel'],
  'module.mjs': ['js', 'babel'],
  'legacy.cjs': ['js', 'babel'],
  'component.jsx': ['js', 'babel'],
  'types.ts': ['js', 'typescript'],
  'component.tsx': ['js', 'typescript'],
  'styles.css': ['css', 'css'],
  'normal.css': ['css', 'css'],
  'styles.scss': ['scss', 'scss'],
  'styles.less': ['less', 'less'],
  'page.html': ['html', 'html'],
  'legacy.htm': ['html', 'html'],
  'page.xhtml': ['html', 'html'],
  'page.xht': ['html', 'html'],
  'tag.vue': ['html', 'vue'],
  'widget.svelte': ['html', 'svelte'],
  'notes.md': ['md', 'markdown'],
  'guide.markdown': ['md', 'markdown'],
  'doc.mdx': ['md', 'mdx'],
  'config.yaml': ['yaml', 'yaml'],
  'config.yml': ['yaml', 'yaml'],
  'mixed.yaml': ['yaml', 'yaml'],
  'data.json5': ['json5', 'json5'],
  'data.jsonc': ['json5', 'jsonc'],
  'schema.graphql': ['graphql', 'graphql'],
  'query.gql': ['graphql', 'graphql'],
  'config.xml': ['xml', 'xml'],
  'settings.ini': ['ini', 'ini'],
  'legacy.cfg': ['ini', 'ini'],
  'legacy.conf': ['ini', 'ini'],
  '.editorconfig': ['ini', 'ini'],
  'app.properties': ['properties', 'dot-properties'],
  'long.properties': ['properties', 'dot-properties'],
  'app.env': ['properties', 'dot-properties'],
  'Sample.java': ['java', 'java'],
};

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'source/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    // 显式声明无减弱动效：部分 macOS runner 的系统设置会让 headless Chrome 默认报告 reduce，
    // 导致场景动画名断言失败（产品应正确显示静态代表帧）。
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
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
    check.eq('fast format does not flash loading overlay', await page.evaluate(`document.querySelector('.loading-overlay') === null`), true);
    check.eq('format view appears', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('\\n  "name"')`, 5000), true);
    check.eq('format loading overlay removed after completion', await page.evaluate(`document.querySelector('.loading-overlay') === null`), true);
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
    await page.setViewport(1440, 900);
    await delayFormatWorker(page, 600);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('slow format hides overlay before threshold', await page.evaluate(`document.querySelector('.loading-overlay') === null`), true);
    check.eq('slow format shows unified loading card after delay', await page.waitFor(`(() => {
      const overlay = document.querySelector('.loading-overlay');
      const card = overlay?.querySelector('.loading-card');
      return !!overlay && !!card && card.getAttribute('role') === 'status' &&
        card.getAttribute('aria-live') === 'polite' &&
        card.textContent.includes('正在格式化') &&
        card.querySelector('.loading-stage[data-scene="format"] .scene') !== null;
    })()`, 1500), true);
    check.eq('slow format uses the format scene animation', await page.evaluate(`(() => {
      const scene = document.querySelector('.loading-stage[data-scene="format"] .scene');
      if (!scene) return false;
      const names = Array.from(scene.querySelectorAll('*')).map((el) => getComputedStyle(el).animationName);
      return names.includes('fm-l2') && names.includes('fm-check');
    })()`), true);
    check.eq('format loading card shows no explanatory detail line', await page.evaluate(`document.querySelector('.loading-detail')?.hidden === true`), true);
    await new Promise((r) => setTimeout(r, 60));
    const overlayMetrics = await page.evaluate(`(() => {
      const overlayEl = document.querySelector('.loading-overlay');
      const overlay = overlayEl?.getBoundingClientRect();
      const card = document.querySelector('.loading-card')?.getBoundingClientRect();
      const source = document.querySelector('.source-wrap')?.getBoundingClientRect();
      const minimap = document.querySelector('.minimap')?.getBoundingClientRect();
      if (!overlayEl || !overlay || !card || !source) return { ok: false };
      const style = getComputedStyle(overlayEl);
      const bg = style.backgroundColor;
      const translucent = bg.startsWith('rgba(')
        ? Number.parseFloat(bg.slice(bg.lastIndexOf(',') + 1)) < 1
        : /\\/\\s*0?\\.\\d+\\s*\\)/.test(bg);
      return {
        full: Math.abs(overlay.left) <= 1 && Math.abs(overlay.top) <= 1 &&
          Math.abs(overlay.width - innerWidth) <= 1 && Math.abs(overlay.height - innerHeight) <= 1,
        fixed: style.position === 'fixed',
        centered: Math.abs((card.left + card.width / 2) - innerWidth / 2) <= 2 &&
          Math.abs((card.top + card.height / 2) - innerHeight / 2) <= 2,
        compact: card.width < Math.min(innerWidth * 0.45, 420) && card.height < 160 &&
          card.width < source.width - 100,
        translucent,
        z: Number.parseInt(style.zIndex, 10) > 100,
        avoidsMinimapColumn: !minimap || minimap.width === 0 ||
          card.right <= minimap.left || card.left >= minimap.right,
      };
    })()`);
    check(
      'format loading overlay is a full-screen translucent scrim with a compact centered card',
      overlayMetrics.ok === undefined &&
        overlayMetrics.full && overlayMetrics.fixed && overlayMetrics.centered &&
        overlayMetrics.compact && overlayMetrics.translucent && overlayMetrics.z &&
        overlayMetrics.avoidsMinimapColumn,
      JSON.stringify(overlayMetrics),
    );
    check.eq('format loading overlay has no opaque block over the code area', await page.evaluate(`document.querySelector('.source-skeleton, .source-loading-overlay') === null`), true);
    check.eq('slow format completes and removes overlay', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('\\n  "name"') && document.querySelector('.loading-overlay') === null`, 5000), true);
    // prefers-reduced-motion drops the keyframes but keeps the static
    // representative frame (aligned lines + visible check mark).
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.goto(`${server.url}/format.json`);
    await delayFormatWorker(page, 600);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('reduced-motion format keeps the static format scene frame', await page.waitFor(`(() => {
      const scene = document.querySelector('.loading-stage[data-scene="format"] .scene');
      if (!scene) return false;
      const parts = Array.from(scene.querySelectorAll('*'));
      const animations = parts.map((el) => getComputedStyle(el).animationName).filter((name) => name !== 'none');
      const check = scene.querySelector('.fm-check');
      const line = scene.querySelector('.fm-2 rect');
      return animations.length === 0 && !!check && getComputedStyle(check).opacity === '1' &&
        !!line && getComputedStyle(line).opacity === '0.82';
    })()`, 1500), true);
    check.eq('reduced-motion format completes and removes overlay', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('\\n  "name"') && document.querySelector('.loading-overlay') === null`, 5000), true);
    await page.send('Emulation.setEmulatedMedia', { features: [] });
    const expectedLines = {
      'data.json': 10,
      'script.js': 8,
      'module.mjs': 5,
      'legacy.cjs': 5,
      'component.jsx': 3,
      'types.ts': 8,
      'component.tsx': 3,
      'styles.css': 12,
      'normal.css': 4,
      'styles.scss': 12,
      'styles.less': 10,
      'page.html': 12,
      'legacy.htm': 12,
      'page.xhtml': 10,
      'page.xht': 10,
      'notes.md': 8,
      'guide.markdown': 7,
      'config.yaml': 4,
      'config.yml': 3,
      'doc.mdx': 3,
      'data.jsonc': 4,
      'tag.vue': 7,
      'widget.svelte': 2,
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
      'Sample.java': 9,
      'no-semi.js': 8,
      'mixed-quotes.js': 7,
      'mixed.yaml': 9,
      'long.properties': 4,
    };
    const formatFixtures = [
      ['/format/data.json', 'data.json'],
      ['/format/script.js', 'script.js'],
      ['/format/no-semi.js', 'no-semi.js'],
      ['/format/mixed-quotes.js', 'mixed-quotes.js'],
      ['/format/module.mjs', 'module.mjs'],
      ['/format/legacy.cjs', 'legacy.cjs'],
      ['/format/component.jsx', 'component.jsx'],
      ['/format/types.ts', 'types.ts'],
      ['/format/component.tsx', 'component.tsx'],
      ['/format/styles.css', 'styles.css'],
      ['/format/normal.css', 'normal.css'],
      ['/format/styles.scss', 'styles.scss'],
      ['/format/styles.less', 'styles.less'],
      ['/format/page.html?raw=1', 'page.html'],
      ['/format/legacy.htm?raw=1', 'legacy.htm'],
      ['/format/page.xhtml?raw=1', 'page.xhtml'],
      ['/format/page.xht?raw=1', 'page.xht'],
      ['/format/notes.md?raw=1', 'notes.md'],
      ['/format/guide.markdown?raw=1', 'guide.markdown'],
      ['/format/config.yaml', 'config.yaml'],
      ['/format/config.yml', 'config.yml'],
      ['/format/mixed.yaml', 'mixed.yaml'],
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
      ['/format/long.properties', 'long.properties'],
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
      const formattedText = await page.evaluate(`document.querySelector('.source-format-view code')?.textContent || ''`);
      const sourceText = await readFile(join(FIXTURES, 'source/root/format', label), 'utf8');
      const content = FORMAT_CONTENT[label];
      if (content) {
        const [mode, parser] = content;
        check.eq(`${label} keeps token sequence and raw literals`, contentSignature(formattedText, mode), contentSignature(sourceText, mode));
        check.eq(`${label} passes content-preservation gate`, preservesContent(sourceText, formattedText, parser), true);
        check.eq(`${label} formatted text drops trailing newline`, formattedText.endsWith('\n'), false);
        const anchors = await page.evaluate(`document.querySelectorAll('.source-format-view .gutter a').length`);
        check.eq(`${label} line numbers match formatted lines`, anchors, formattedText.split('\n').length);
      }
      if (expectedLines[label]) {
        const lineCount = await page.evaluate(`(document.querySelector('.source-format-view code')?.textContent || '').split('\\n').length`);
        check.eq(`${label} formats into multiple lines`, lineCount >= expectedLines[label], true);
      }
      if (label === 'script.js') {
        const semis = (text) => (text.match(/;/g) || []).length;
        check.eq('script.js keeps original mixed semicolon positions', semis(formattedText), semis(sourceText));
        check.eq('script.js gets no Prettier-added semicolon after return', formattedText.includes('return prefix+" world"\n  }'), true);
      }
      if (label === 'no-semi.js') {
        check.eq('no-semi.js keeps zero semicolons', formattedText.includes(';'), false);
        check.eq('no-semi.js keeps single quotes', formattedText.includes("'HELLO'") && !formattedText.includes('"'), true);
        check.eq('no-semi.js uses style-matched Prettier layout', formattedText.includes("  const prefix = options && options.upper ? 'HELLO' : 'hello'"), true);
      }
      if (label === 'mixed-quotes.js') {
        check.eq('mixed-quotes.js keeps double-quoted first literal', formattedText.includes('const label="mirador";'), true);
        check.eq('mixed-quotes.js keeps single-quoted second literal', formattedText.includes("const mode='compact';"), true);
        check.eq('mixed-quotes.js keeps original semicolon count', (formattedText.match(/;/g) || []).length, (sourceText.match(/;/g) || []).length);
      }
      if (label === 'app.properties') {
        check.eq('properties colon separator is not rewritten to equals', formattedText.includes('app.version: 3.4.1'), true);
      }
      if (label === 'long.properties') {
        check.includes('properties long comment keeps .aspx URL intact', formattedText, 'aa752574(v=vs.85).aspx');
        check.eq('properties long comments are not folded into extra comment lines', (formattedText.match(/^# /gm) || []).length, 2);
        check.eq('properties long URL stays on one line', formattedText.includes('width?with=query&and=more'), true);
        check.eq('properties long value stays on one line', (formattedText.split('\n').find((line) => line.startsWith('description')) || '').length > 100, true);
      }
      if (label === 'mixed.yaml') {
        check.eq('YAML single quote preserved', formattedText.includes("name: 'mirador'"), true);
        check.eq('YAML double quote preserved', formattedText.includes('owner: "perry"'), true);
        check.eq('YAML mixed quotes are not normalized', formattedText.includes('name: "mirador"') || formattedText.includes("owner: 'perry'"), false);
        check.eq('YAML flow map keeps single-quoted host', formattedText.includes("host:'127.0.0.1'"), true);
        check.eq('YAML flow list keeps double-quoted item', formattedText.includes('"search"'), true);
        check.eq('YAML block scalar keeps indentation and lines', formattedText.includes('  block scalar lines\n  must keep their indentation\n  exactly as written'), true);
        check.eq('YAML comment raw text preserved', formattedText.includes("# keep 'single' and \"double\" quotes verbatim: https://example.com/docs?view=1&mode=full"), true);
      }
      if (label === 'config.yaml') {
        check.eq('YAML double-quoted values stay double quoted', formattedText.includes('server: { host: "127.0.0.1", port: 8000, safe: false }') && !formattedText.includes("'"), true);
      }
      if (label === 'data.json5') {
        check.eq('JSON5 keeps its original trailing comma', formattedText.includes('  ],\n}'), true);
      }
      if (label === 'data.jsonc') {
        check.eq('JSONC does not gain a trailing comma', formattedText.includes(',\n}'), false);
        check.eq('JSONC comment raw text preserved', formattedText.includes('// preview limit'), true);
      }
      if (label === 'normal.css') {
        check.eq('normal CSS still formats through Prettier', formattedText.includes('  margin: 0;') && formattedText.includes('  color: #1f2933;'), true);
      }
      if (label === 'styles.css') {
        check.eq('CSS fallback adds no semicolons', (formattedText.match(/;/g) || []).length, (sourceText.match(/;/g) || []).length);
        check.eq('CSS fallback keeps selector/value spacing', formattedText.includes('  grid-template-columns:240px 1fr;') && formattedText.includes('@media (max-width:900px) {'), true);
      }
      if (label === 'styles.scss' || label === 'styles.less') {
        check.eq(`${label} fallback adds no semicolons`, (formattedText.match(/;/g) || []).length, (sourceText.match(/;/g) || []).length);
      }
      if (label === 'page.html' || label === 'legacy.htm') {
        check.eq(`${label} does not get self-closing void slashes added`, formattedText.includes('/>'), false);
      }
      if (label === 'tag.vue') {
        check.eq('Vue script content is preserved verbatim', formattedText.includes('<script setup>const title="Vue Fixture";let count=0</script>'), true);
      }
      if (label === 'widget.svelte') {
        check.eq('Svelte script content is preserved verbatim without added semicolons', formattedText.includes('<script>let count=0;function inc(){count+=1}</script>'), true);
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
    // #221: no available formatter => neither the format action nor any
    // "missing formatter / install shfmt" notice. The feature area stays clean.
    for (const [fixturePath, label, expectedClass] of [
      ['/format/legacy.dtd', 'DTD', 'language-xml'],
      ['/format/script.bat', 'BAT', 'language-dos'],
      ['/format/helper.cmd', 'BAT', 'language-dos'],
    ]) {
      await page.goto(`${server.url}${fixturePath}`);
      await page.waitFor(`document.querySelectorAll('code.hljs span').length > 0`, 4000);
      const unsupported = await page.evaluate(`(() => ({
        label: document.querySelector('.source-kind')?.textContent || '',
        highlight: document.querySelector('.source-wrap code')?.className || '',
        hasFormatButton: document.getElementById('format-toggle') !== null,
        hasFormatAttrs: document.querySelector('.source-wrap')?.hasAttribute('data-format-provider') || false,
        noteCount: document.querySelectorAll('.source-format-note, [data-format-unsupported], .source-note').length,
        pageText: document.body.innerText,
        highlighted: document.querySelectorAll('code.hljs span').length > 0,
      }))()`);
      check.eq(`${label} label for ${fixturePath}`, unsupported.label, label);
      check.includes(`${label} highlight class for ${fixturePath}`, unsupported.highlight, expectedClass);
      check.eq(`${label} source highlights for ${fixturePath}`, unsupported.highlighted, true);
      check.eq(`${label} hides format button for ${fixturePath}`, unsupported.hasFormatButton, false);
      check.eq(`${label} exposes no format provider attrs for ${fixturePath}`, unsupported.hasFormatAttrs, false);
      check.eq(`${label} renders no formatter notice for ${fixturePath}`, unsupported.noteCount, 0);
      check.excludes(`${label} page copy does not mention a missing builtin formatter for ${fixturePath}`, unsupported.pageText, '无内置格式化器');
      check.excludes(`${label} page copy does not tell users to install shfmt for ${fixturePath}`, unsupported.pageText, 'shfmt');
      check.excludes(`${label} page copy does not point at the plugin directory for ${fixturePath}`, unsupported.pageText, '插件目录清单');
    }
    await page.goto(`${server.url}/minimap-long.rs`);
    const codeLeftBefore = await page.evaluate(`document.querySelector('.source-wrap .code code')?.getBoundingClientRect().left || 0`);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('large formatted view uses chunks', await page.waitFor(`document.querySelectorAll('.source-format-view .source-chunk').length > 0`, 8000), true);
    check.eq('large formatted view restores lazy highlight', await page.waitFor(`document.querySelectorAll('.source-format-view code.hljs span').length > 0`, 8000), true);
    const largeFormatted = await page.evaluate(`(() => {
      const chunks = Array.from(document.querySelectorAll('.source-format-view .source-chunk'));
      const codes = chunks.map((chunk) => chunk.querySelector('.code code')?.textContent || '');
      return {
        rows: chunks.reduce((sum, chunk) => sum + Number(chunk.dataset.rows || 0), 0),
        joined: codes.join('\\n'),
      };
    })()`);
    const largeSource = await readFile(join(FIXTURES, 'source/root/minimap-long.rs'), 'utf8');
    check.eq('large formatted view chunks cover every line', largeFormatted.joined.split('\n').length, largeFormatted.rows);
    check.eq('large formatted view drops the trailing newline line', largeFormatted.joined.endsWith('\n'), false);
    check.eq('large formatted view keeps token content', preservesContent(largeSource, largeFormatted.joined, 'rs'), true);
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
    // #221: shell/DTD/BAT/CMD without any tool: button hidden, no page notice,
    // while the regular source actions remain intact.
    for (const [fixturePath, label] of [
      ['/format/deploy.sh', 'Shell'],
      ['/format/legacy.dtd', 'DTD'],
      ['/format/script.bat', 'BAT'],
      ['/format/helper.cmd', 'BAT'],
    ]) {
      const sourcePage = await fetchText(`${noTools.url}${fixturePath}`);
      check.includes(`${label} source label without tools (${fixturePath})`, sourcePage.text, `>${label}<`);
      check.excludes(`${label} hides format button without a formatter (${fixturePath})`, sourcePage.text, 'format-toggle');
      check.excludes(`${label} exposes no format provider attrs without a formatter (${fixturePath})`, sourcePage.text, 'data-format-provider');
      check.excludes(`${label} renders no formatter note without a formatter (${fixturePath})`, sourcePage.text, 'source-format-note');
      check.excludes(`${label} renders no formatter marker without a formatter (${fixturePath})`, sourcePage.text, 'data-format-unsupported');
      check.excludes(`${label} never tells users to install shfmt (${fixturePath})`, sourcePage.text, 'shfmt');
      check.excludes(`${label} never says a builtin formatter is missing (${fixturePath})`, sourcePage.text, '无内置格式化器');
      check.excludes(`${label} never points at the plugin directory (${fixturePath})`, sourcePage.text, '插件目录清单');
      check.includes(`${label} keeps the copy action without a formatter (${fixturePath})`, sourcePage.text, 'copy-file');
      check.includes(`${label} keeps the find action without a formatter (${fixturePath})`, sourcePage.text, 'find-open');
    }
  } finally {
    await noTools.stop();
  }
  // #221: a matched tool still exposes the format action; `--safe` excludes
  // system providers (falling back to builtin Prettier) and never shows a note.
  const toolBin = await mkdtemp(join(tmpdir(), 'mirador-source-tools-'));
  await writeFile(join(toolBin, 'shfmt'), '#!/bin/sh\n/bin/cat\n');
  await chmod(join(toolBin, 'shfmt'), 0o755);
  await writeFile(join(toolBin, 'biome'), "#!/bin/sh\nprintf '    '\n/bin/cat\n");
  await chmod(join(toolBin, 'biome'), 0o755);
  const toolServer = await startServer({ root: join(FIXTURES, 'source/root'), env: { PATH: toolBin }, noSettings: true });
  try {
    const shellPage = await fetchText(`${toolServer.url}/format/deploy.sh`);
    check.includes('shfmt presence exposes the shell formatter provider', shellPage.text, 'data-format-provider="system-shfmt"');
    check.includes('shfmt presence shows the format action', shellPage.text, 'format-toggle');
    check.excludes('shfmt presence adds no missing-formatter note', shellPage.text, 'source-format-note');
    const jsonPage = await fetchText(`${toolServer.url}/format/data.json`);
    check.includes('system tool outranks builtin prettier when present', jsonPage.text, 'data-format-provider="system-biome-json"');
    const notesPage = await fetchText(`${toolServer.url}/format/notes.md?raw=1`);
    check.includes('system tool outranks builtin prettier for markdown', notesPage.text, 'data-format-provider="system-biome"');
  } finally {
    await toolServer.stop();
  }
  const safeServer = await startServer({ root: join(FIXTURES, 'source/root'), env: { PATH: toolBin }, extraArgs: ['--safe'], noSettings: true });
  try {
    // `--safe` 只放行 md/markdown/html/htm/图片；Shell/JSON 等文本在入口即 404。
    const safeShell = await fetchText(`${safeServer.url}/format/deploy.sh`);
    check.eq('safe mode keeps non-whitelisted shell text hidden', safeShell.status, 404);
    check.excludes('safe mode 404 page shows no missing-formatter note', safeShell.text, '无内置格式化器');
    check.excludes('safe mode 404 page shows no formatter install hint', safeShell.text, 'shfmt');
    const safeNotes = await fetchText(`${safeServer.url}/format/notes.md?raw=1`);
    check.includes('safe markdown source stays a rendered source page', safeNotes.text, 'source-wrap');
    check.includes('safe mode falls back from system tool to builtin prettier', safeNotes.text, 'data-format-provider="prettier-markdown"');
    check.includes('safe mode keeps the builtin prettier button', safeNotes.text, 'format-toggle');
    check.excludes('safe mode shows no missing-formatter note for markdown', safeNotes.text, 'source-format-note');
    check.excludes('safe mode shows no missing-formatter copy for markdown', safeNotes.text, '无内置格式化器');
    const safeHtml = await fetchText(`${safeServer.url}/format/page.html?raw=1`);
    check.includes('safe html source keeps its builtin prettier provider', safeHtml.text, 'data-format-provider="prettier-html"');
    const safeFormat = await fetch(`${safeServer.url}/_format?__mirador=format`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'system-shfmt', filename: 'deploy.sh', content: 'echo hi' }),
    });
    check.eq('safe mode rejects server-side formatter execution', safeFormat.status, 403);
    await safeFormat.body?.cancel?.();
  } finally {
    await safeServer.stop();
    await rm(toolBin, { recursive: true, force: true });
  }
  const temp = await withTempRoot('source', async (root) => {
    const lines = Array.from({ length: 8000 }, (_, i) => `line ${i + 1} the quick brown fox jumps over the lazy dog`);
    await writeFile(join(root, 'large.txt'), lines.join('\n') + '\nlast-line-marker\n');
    await writeFile(join(root, 'oversized.txt'), 'x'.repeat(4096) + '\n');
    const longLine = JSON.stringify(
      Array.from({ length: 80000 }, (_, i) => ({ i, name: `row-${i}`, value: i * 3 })),
    );
    await writeFile(join(root, 'longline.json'), longLine);
    await writeFile(join(root, 'mixed-long.txt'), 'x'.repeat(5000) + '\nsecond\nthird');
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

    // #233: Chromium caps a line box at 16.7M px. A multi-megabyte single
    // line previously painted nothing; the source island now wraps the
    // highlighted lines into block spans and keeps gutter heights in sync.
    const longBrowser = await launchBrowser();
    try {
      const page = await longBrowser.openPage();
      await page.setViewport(1440, 900);
      await page.goto(`${chunkServer.url}/longline.json#L1`);
      check.eq('long single line advertises soft wrap', await page.waitFor(`document.querySelector('.source-wrap')?.dataset.softWrap === '1'`, 3000), true);
      // The 80,000-object single line runs through the 3s worker-timeout
      // fallback; leave room for the initial layout on slow CI runners.
      check.eq('long single line is wrapped and reaches a highlight outcome', await page.waitFor(`(() => { const code = document.querySelector('.source .code code'); return document.querySelectorAll('.source-text-line').length > 0 && !!code && (code.classList.contains('hljs') || code.dataset.highlightSkipped === '1'); })()`, 30000), true);
      await sleep(200);
      const longLineView = await page.evaluate(`(() => {
        const code = document.querySelector('.source .code code');
        const lines = Array.from(code.querySelectorAll(':scope > .source-text-line'));
        const anchor = document.querySelector('.source .gutter a');
        return {
          firstHeight: Math.round(lines[0]?.getBoundingClientRect().height || 0),
          anchorHeight: Math.round(anchor?.getBoundingClientRect().height || 0),
          firstTop: Math.round(lines[0]?.getBoundingClientRect().top || 0),
          textMatches: code.textContent === ${JSON.stringify(JSON.stringify(Array.from({ length: 80000 }, (_, i) => ({ i, name: `row-${i}`, value: i * 3 }))))} + '\\n',
          noDocOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
          hasTargetOverlay: document.querySelector('.source-target-line') !== null,
        };
      })()`);
      check.eq('long single line paints a tall but visible first line', longLineView.firstHeight > 1000 && longLineView.firstTop > 0 && longLineView.firstTop < 900, true);
      check.eq('long single line gutter follows the wrapped height', longLineView.anchorHeight === longLineView.firstHeight, true);
      check.eq('long single line keeps its exact text', longLineView.textMatches, true);
      check.eq('long single line does not overflow the document', longLineView.noDocOverflow, true);
      check.eq('long single line keeps the L1 target overlay', longLineView.hasTargetOverlay, true);
      const scrolled = await page.evaluate(`(() => { const card = document.querySelector('.content-card'); card.scrollTop = 50000; return card.scrollTop; })()`);
      check.eq('long single line can scroll through its wrapped height', scrolled > 1000, true);
      await page.evaluate(`document.getElementById('find-open')?.click()`);
      await page.evaluate(`(() => { const input = document.getElementById('find-input'); input.value = 'row-79999'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      check.eq('long single line stays searchable', await page.waitFor(`document.getElementById('find-count')?.textContent !== '0/0'`, 5000), true);

      await page.goto(`${chunkServer.url}/mixed-long.txt#L2`);
      await page.waitFor(`document.querySelector('.source-wrap')?.dataset.softWrap === '1' && document.querySelectorAll('.source-text-line').length > 3`, 4000);
      await sleep(200);
      const mixed = await page.evaluate(`(() => {
        const code = document.querySelector('.source .code code');
        const lines = Array.from(code.querySelectorAll(':scope > .source-text-line'));
        const anchors = Array.from(document.querySelectorAll('.source .gutter a'));
        const overlay = document.querySelector('.source-target-line');
        return {
          aligns: anchors.every((anchor, i) => Math.abs(anchor.getBoundingClientRect().top - lines[i].getBoundingClientRect().top) <= 1 && Math.abs(anchor.getBoundingClientRect().height - lines[i].getBoundingClientRect().height) <= 1),
          firstWrapped: lines[0].getBoundingClientRect().height > 100,
          overlayAligned: overlay !== null && Math.abs(overlay.getBoundingClientRect().top - anchors[1].getBoundingClientRect().top) <= 1,
        };
      })()`);
      check.eq('mixed long lines keep every gutter number aligned', mixed.aligns, true);
      check.eq('mixed long line actually wraps', mixed.firstWrapped, true);
      check.eq('mixed long line L2 overlay follows the wrapped line', mixed.overlayAligned, true);
      await page.close();
    } finally {
      await longBrowser.close();
    }
  } finally {
    await chunkServer.stop();
    await temp.cleanup();
  }
}
