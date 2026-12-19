#!/usr/bin/env node
// Optional formatting stress probe for large source files. Measures browser
// end-to-end click-to-formatted time for core Prettier, Java worker and any
// adjacent PATH providers, and fails if a format fails at the tested
// sizes. Fixtures are written to the fixed gitignored directory
// tests/tmp-format-stress/ (override with --dir) so a server can be launched
// against it directly; not part of run-all.sh.
//
// Usage:
//   MIRADOR_BIN=/path/to/mirador node tests/format-stress.mjs [--dir tests/tmp-format-stress]
import { launchBrowser, startServer } from './features/harness.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function makeJson(target) {
  const parts = ['['];
  let i = 0;
  let len = 1;
  while (len < target) {
    const s = `${i ? ',' : ''}{"id":${i},"name":"item-${i}","active":true,"tags":["alpha","beta","gamma"]}`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  parts.push(']');
  return parts.join('');
}
function makeJs(target) {
  const parts = [];
  let i = 0;
  let len = 0;
  while (len < target) {
    const s = `function fn${i}(a,b){const x=a+b;if(x>0){return x*2;}return 0;}\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  return parts.join('');
}
function makeMd(target) {
  const parts = [];
  let i = 0;
  let len = 0;
  while (len < target) {
    const s = `## Section ${i}\n\nThis is paragraph ${i} with **bold** and [link](https://example.com/${i}) and \`code\`.\n\n- item a\n- item b\n\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  return parts.join('');
}
function makeJava(target) {
  const parts = ['public class Big {\n'];
  let i = 0;
  let len = 20;
  while (len < target) {
    const s = `  public int m${i}(int x) { if (x > 0) { return x + ${i}; } return 0; }\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  parts.push('}\n');
  return parts.join('');
}
function makeToml(target) {
  const parts = [];
  let i = 0;
  let len = 0;
  while (len < target) {
    const s = `[table${i}]\nname="item${i}"\nvalue=${i}\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  return parts.join('');
}
function makePython(target) {
  const parts = [];
  let i = 0;
  let len = 0;
  while (len < target) {
    const s = `def f${i}(  x,y ):\n  z=x+y\n  return z*2\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  return parts.join('');
}
function makeShell(target) {
  const parts = [];
  let i = 0;
  let len = 0;
  while (len < target) {
    const s = `f${i}(){\nif [ -f x ]; then\necho hi\nfi\n}\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  return parts.join('');
}
function makeLua(target) {
  const parts = [];
  let i = 0;
  let len = 0;
  while (len < target) {
    const s = `local function f${i}( a,b )\nreturn a+b\nend\n`;
    parts.push(s);
    len += s.length;
    i += 1;
  }
  return parts.join('');
}

const KB = 1024;
const MB = 1024 * 1024;
const cases = [
  ['json-1m', 'data.json', makeJson(MB)],
  ['json-2m', 'data.json', makeJson(2 * MB)],
  ['json-5m', 'data.json', makeJson(5 * MB)],
  ['js-1m', 'app.js', makeJs(MB)],
  ['js-2m', 'app.js', makeJs(2 * MB)],
  ['md-500k', 'doc.md?raw=1', makeMd(500 * KB)],
  ['md-1m', 'doc.md?raw=1', makeMd(MB)],
  ['java-600k', 'Big.java', makeJava(600 * KB)],
  ['java-2m', 'Big.java', makeJava(2 * MB)],
  ['toml-2m', 'big.toml', makeToml(2 * MB)],
  ['python-2m', 'big.py', makePython(2 * MB)],
  ['shell-2m', 'big.sh', makeShell(2 * MB)],
  ['lua-2m', 'big.lua', makeLua(2 * MB)],
];

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const dirIndex = process.argv.indexOf('--dir');
const root = resolve(
  REPO,
  dirIndex >= 0 && process.argv[dirIndex + 1]
    ? process.argv[dirIndex + 1]
    : 'tests/tmp-format-stress',
);
await mkdir(root, { recursive: true });
const server = await startServer({ root, mode: 'trusted' });
const browser = await launchBrowser();
let failed = 0;
try {
  const page = await browser.openPage();
  for (const [name, file, content] of cases) {
    const path = file.split('?')[0];
    await writeFile(join(root, path), content);
    await page.goto(`${server.url}/${file}`);
    const hasButton = await page.evaluate(`document.getElementById('format-toggle') !== null`);
    if (!hasButton) {
      console.log(`  skip ${name}: no format provider for ${file}`);
      continue;
    }
    const started = Date.now();
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    const ready = await page.waitFor(
      `document.querySelector('.source-format-view') !== null && (document.querySelector('.source-format-view')?.textContent || '').trim().length > 0`,
      30000,
    );
    const ms = Date.now() - started;
    if (!ready) {
      failed += 1;
      console.error(`  FAIL ${name}: timeout/failure (${Math.round(content.length / KB)} KB, ${ms} ms)`);
      continue;
    }
    const info = await page.evaluate(`(() => {
      const view = document.querySelector('.source-format-view');
      const codes = view.querySelectorAll('code');
      return {
        chunked: view.classList.contains('source-chunked'),
        chunks: view.querySelectorAll('.source-chunk').length,
        outChars: Array.from(codes).reduce((sum, node) => sum + (node.textContent || '').length, 0),
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    })()`);
    console.log(`  ok   ${name}: ${Math.round(content.length / KB)} KB -> ${info.outChars} chars, ${ms} ms, chunked=${info.chunked}, chunks=${info.chunks}, overflow=${info.overflow}`);
    if (info.overflow) failed += 1;
    await page.goto(`${server.url}/`);
  }
} finally {
  await browser.close();
  await server.stop();
}
if (failed) {
  console.error(`format stress: ${failed} case(s) failed`);
  process.exit(1);
}
console.log(`format stress: ${cases.length} cases passed`);
