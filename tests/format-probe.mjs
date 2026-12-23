#!/usr/bin/env node
// Visual/structural probe for every formatting fixture: open the source page,
// trigger formatting, check non-empty output, and optionally save a screenshot.
// Usage: node tests/format-probe.mjs [screenshot-dir]
import { FIXTURES, startServer, launchBrowser, sleep } from './features/harness.mjs';
import { join } from 'node:path';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const dir = process.argv[2] || await mkdtemp(join(tmpdir(), 'mirador-format-probe-'));
await mkdir(dir, { recursive: true });
const fixtures = [
  ['/format/data.json', 'data.json'], ['/format/script.js', 'script.js'],
  ['/format/module.mjs', 'module.mjs'], ['/format/legacy.cjs', 'legacy.cjs'],
  ['/format/component.jsx', 'component.jsx'], ['/format/types.ts', 'types.ts'],
  ['/format/component.tsx', 'component.tsx'], ['/format/styles.css', 'styles.css'],
  ['/format/styles.scss', 'styles.scss'], ['/format/styles.less', 'styles.less'],
  ['/format/page.html?raw=1', 'page.html'], ['/format/legacy.htm?raw=1', 'legacy.htm'],
  ['/format/page.xhtml?raw=1', 'page.xhtml'], ['/format/page.xht?raw=1', 'page.xht'],
  ['/format/notes.md?raw=1', 'notes.md'], ['/format/guide.markdown?raw=1', 'guide.markdown'],
  ['/format/config.yaml', 'config.yaml'], ['/format/config.yml', 'config.yml'],
  ['/format/doc.mdx', 'doc.mdx'], ['/format/data.json5', 'data.json5'],
  ['/format/data.jsonc', 'data.jsonc'], ['/format/tag.vue', 'tag.vue'],
  ['/format/widget.svelte', 'widget.svelte'], ['/format/schema.graphql', 'schema.graphql'],
  ['/format/query.gql', 'query.gql'], ['/format/config.xml', 'config.xml'],
  ['/format/schema.xsd', 'schema.xsd'],
  ['/format/settings.ini', 'settings.ini'], ['/format/legacy.cfg', 'legacy.cfg'],
  ['/format/legacy.conf', 'legacy.conf'], ['/format/app.properties', 'app.properties'],
  ['/format/app.env', 'app.env'], ['/format/.editorconfig', '.editorconfig'],
  ['/format/Sample.java', 'Sample.java'],
];
const server = await startServer({ root: join(FIXTURES, 'source/root') });
const browser = await launchBrowser();
let failed = 0;
try {
  const page = await browser.openPage();
  for (const [path, label] of fixtures) {
    await page.goto(`${server.url}${path}`);
    const hasButton = await page.evaluate(`document.getElementById('format-toggle') !== null`);
    if (!hasButton) { console.error(`FAIL ${label}: format button missing`); failed += 1; continue; }
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    const ready = await page.waitFor(`(document.querySelector('.source-format-view code')?.textContent || '').trim().length > 0`, 6000);
    if (!ready) { console.error(`FAIL ${label}: formatted view missing`); failed += 1; continue; }
    const info = await page.evaluate(`(() => { const code = document.querySelector('.source-format-view code'); const text = code?.textContent || ''; const lines = text.split('\\n').length; const view = document.querySelector('.source-format-view'); const rect = view?.getBoundingClientRect(); return { lines, chars: text.length, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, viewHeight: Math.round(rect?.height || 0) }; })()`);
    await sleep(120);
    await page.screenshot(join(dir, `${label}.png`));
    console.log(`${label}: lines=${info.lines} chars=${info.chars} viewHeight=${info.viewHeight} overflow=${info.overflow} -> ${join(dir, `${label}.png`)}`);
    if (info.overflow) { console.error(`FAIL ${label}: horizontal overflow`); failed += 1; }
  }
  await page.close();
} finally {
  await browser.close();
  await server.stop();
  if (!process.argv[2]) console.log(`screenshots: ${dir}`);
}
if (failed) { console.error(`FORMAT PROBE FAILED: ${failed}`); process.exit(1); }
console.log(`FORMAT PROBE PASSED: ${fixtures.length} fixtures`);
