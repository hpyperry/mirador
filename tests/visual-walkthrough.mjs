#!/usr/bin/env node
// Visual walkthrough: drive mirador like a person clicking through every major
// surface, capture a screenshot per state, and report layout/console/network
// problems. Complements the module feature suites (deep behavioural assertions) with a
// reviewable image trail.
//
// Usage:
//   node tests/visual-walkthrough.mjs
//   MIRADOR_BIN=target/release/mirador WALKTHROUGH_OUT=/tmp/out node tests/visual-walkthrough.mjs
//
// Requires Node 22 and a Chrome/Chromium binary (CHROME=... overrides).

import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const path of candidates) if (existsSync(path)) return path;
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    const found = spawnSync('which', [name], { encoding: 'utf8' });
    if (found.status === 0) return found.stdout.trim();
  }
  return null;
}

function findBinary() {
  if (process.env.MIRADOR_BIN) return process.env.MIRADOR_BIN;
  const exe = process.platform === 'win32' ? '.exe' : '';
  const release = join(REPO, `target/release/mirador${exe}`);
  if (existsSync(release)) return release;
  const debug = join(REPO, `target/debug/mirador${exe}`);
  if (existsSync(debug)) return debug;
  const built = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: REPO, stdio: 'inherit' });
  if (built.status !== 0) throw new Error('cargo build failed');
  return release;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitHttp(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // server still starting
    }
    await sleep(100);
  }
  return false;
}

class CDP {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  static async connect(url) {
    const cdp = new CDP(url);
    cdp.ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      cdp.ws.addEventListener('open', resolve, { once: true });
      cdp.ws.addEventListener('error', reject, { once: true });
    });
    cdp.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && cdp.pending.has(message.id)) {
        const { resolve, reject } = cdp.pending.get(message.id);
        cdp.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
        return;
      }
      const handler = cdp.listeners.get(message.method);
      if (handler) handler(message.params, message.sessionId);
    });
    return cdp;
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, handler) {
    this.listeners.set(method, handler);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

function launchChrome(chrome, profile) {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    'about:blank',
  ];
  const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not expose DevTools:\n${buffer}`)), 30000);
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString();
      const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${buffer}`));
    });
  });
  return { child, wsUrl };
}

async function writeTourFixture(root) {
  await mkdir(join(root, 'sub'), { recursive: true });
  await mkdir(join(root, 'empty'), { recursive: true });
  await copyFile(join(REPO, 'tests', 'fixtures', 'archives', 'root', 'sample.zip'), join(root, 'sample.zip'));
  await copyFile(join(REPO, 'tests', 'fixtures', 'media', 'root', 'wide.png'), join(root, 'wide.png'));
  await copyFile(join(REPO, 'tests', 'fixtures', 'media', 'root', 'tone.wav'), join(root, 'tone.wav'));
  await copyFile(join(REPO, 'tests', 'fixtures', 'media', 'root', 'clip.mp4'), join(root, 'clip.mp4'));
  await copyFile(join(REPO, 'tests', 'fixtures', 'export', 'root', 'pic.png'), join(root, 'diagram.png'));
  await writeFile(
    join(root, 'large.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1600" viewBox="0 0 2400 1600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4F5F73"/><stop offset="1" stop-color="#B9C8DD"/></linearGradient></defs><rect width="2400" height="1600" fill="url(#g)"/><text x="1200" y="840" text-anchor="middle" font-family="sans-serif" font-size="120" fill="#ffffff">Large Image 2400 x 1600</text></svg>\n',
  );
  await writeFile(join(root, 'large-image.md'), '# 大图预览\n\n![large](large.svg)\n');
  await writeFile(
    join(root, 'README.md'),
    `# Material 3 视觉巡览

这是自动视觉巡检的主文档，用来模拟真实阅读页面：标题、段落、链接、表格、代码、引用、提示块、任务列表与图片。

## 颜色与主题

浅色与深色使用同一低饱和雾蓝灰种子色（#5E6E82）的 Material 3 tonal roles。可见链接：[子文档](sub/child.md) · [源码](small.rs) · [压缩包](sample.zip/) · [HTML 页面](demo.html)。

| 角色 | 浅色 | 深色 |
|---|---|---|
| 背景 | #F8F9FB | #121417 |
| 主色 | #4F5F73 | #B9C8DD |
| 容器 | #DDE5F0 | #37475A |
| 错误 | #B3261E | #F2B8B5 |

## 宽表格与短列

| 列一 | 列二 | 列三 | 列四 |
| --- | --- | --- | --- |
| AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA | https://example.com/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb | 短 | 末尾很长的一段中文内容用来测试打印分页与列宽分配是否会被裁切 |

## 代码块

\`\`\`rust
fn main() {
    let theme = "Fog Blue / Material 3";
    println!("{theme}");
}
\`\`\`

## 引用与提示

> 引用块使用 accent container 底色与 4px 强调边，内容和底色之间保持对称留白。

> [!NOTE]
> Material 3 提示块跟随当前主题的 color roles。

> [!TIP]
> 这条提示使用 success / 绿色容器。

> [!WARNING]
> 这条警告在浅色与深色下都有自己的 warning 容器。

## 任务与图片

- [x] 按钮、菜单、浮层与状态层
- [x] 字体与 Material Symbols Rounded
- [ ] 人工最终确认

![示意图片](wide.png)

### 三级标题

#### 四级标题

##### 五级标题

###### 六级标题

## 长文滚动

${Array.from({ length: 32 }, (_, i) => `第 ${i + 1} 段正文，用来让文档页可以滚动并触发目录跟随与回顶按钮。`).join('\n\n')}

<mark>高亮文本</mark>、<kbd>Ctrl</kbd>+<kbd>K</kbd> 与 \`行内代码\`。

术语
: 定义列表条目

脚注引用[^1]

[^1]: 脚注正文。
`,
  );
  await writeFile(join(root, 'sub', 'child.md'), '# 子文档\n\n用于检查面包屑、返回目录与嵌套路径。\n\n![图片](../wide.png)\n');
  await writeFile(join(root, 'search-a.md'), '# Material 搜索样例 A\n\n这里有 Material 关键词与普通正文。\n');
  await writeFile(join(root, 'search-b.md'), '# Material 搜索样例 B\n\n第二处 Material 搜索结果。\n');
  await writeFile(join(root, 'notes.txt'), 'plain text notes\nsecond line\n');
  await writeFile(
    join(root, 'small.rs'),
    `// Rust 源码页样例
pub struct Theme {
    pub name: &'static str,
}

impl Theme {
    pub fn material() -> Self {
        Self { name: "Material 3" }
    }

    pub fn describe(&self) -> String {
        format!("theme = {}", self.name)
    }
}

fn main() {
    let theme = Theme::material();
    println!("{}", theme.describe());
}
`,
  );
  const bigRows = ['// 用于检查大文件滚动与结构', ...Array.from({ length: 260 }, (_, i) => `pub fn line_${String(i + 1).padStart(3, '0')}() -> usize { ${i + 1} }`)];
  await writeFile(join(root, 'big.rs'), bigRows.join('\n'));
  await writeFile(
    join(root, 'demo.html'),
    `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>HTML 页面样例</title>
<style>
body { font-family: system-ui, sans-serif; margin: 0; padding: 48px; background: #f6f8fa; color: #1f2328; }
main { max-width: 720px; margin: 0 auto; padding: 32px; background: #fff; border: 1px solid #d1d9e0; border-radius: 16px; }
h1 { margin-top: 0; }
</style></head>
<body><main><h1>HTML 页面样例</h1><p>受信任根下的 HTML 文件按原字节直接打开，不套 mirador 外壳。</p><p id="script-state">等待脚本…</p></main>
<script>document.getElementById('script-state').textContent = '内联脚本已执行';</script></body></html>
`,
  );
  await writeFile(join(root, '长文件名用于检查目录在窄屏下的两行截断与操作按钮布局的示例文档-2026-12-17.md'), '# 长文件名\n');
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.error('Chrome/Chromium not found; set CHROME=...');
    process.exit(2);
  }
  const binary = findBinary();
  const today = new Date().toISOString().slice(0, 10);
  const outDir = process.env.WALKTHROUGH_OUT || join(REPO, 'docs', 'testing', 'evidence', today, 'walkthrough');
  await mkdir(outDir, { recursive: true });
  const tmp = await mkdtemp(join(tmpdir(), 'mirador-tour-'));
  const root = join(tmp, 'root');
  const profile = join(tmp, 'chrome');
  await mkdir(root, { recursive: true });
  await writeTourFixture(root);

  const trustedPort = await freePort();
  const trustedBase = `http://127.0.0.1:${trustedPort}`;
  const trustedServer = spawn(
    binary,
    ['--root', root, '--host', '127.0.0.1', '--port', String(trustedPort), '--port-tries', '0', '--trust'],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, MIRADOR_CONFIG_DIR: join(tmp, 'config-trusted') },
    },
  );
  let trustedErr = '';
  trustedServer.stderr.on('data', (chunk) => { trustedErr += chunk.toString(); });

  const untrustedPort = await freePort();
  const untrustedBase = `http://127.0.0.1:${untrustedPort}`;
  let htmlPort = await freePort();
  while (htmlPort === untrustedPort || htmlPort === trustedPort) htmlPort = await freePort();
  const untrustedServer = spawn(
    binary,
    [
      '--root', root,
      '--host', '127.0.0.1',
      '--port', String(untrustedPort),
      '--port-tries', '0',
      '--untrusted',
      '--html-port', String(htmlPort),
    ],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, MIRADOR_CONFIG_DIR: join(tmp, 'config-untrusted') },
    },
  );
  let untrustedErr = '';
  untrustedServer.stderr.on('data', (chunk) => { untrustedErr += chunk.toString(); });

  const { child: chromeChild, wsUrl } = launchChrome(chrome, profile);
  const results = [];
  let browser;
  try {
    if (!(await waitHttp(`${trustedBase}/`))) throw new Error(`trusted server failed: ${trustedErr}`);
    if (!(await waitHttp(`${untrustedBase}/`))) throw new Error(`untrusted server failed: ${untrustedErr}`);
    browser = await CDP.connect(await wsUrl);
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const page = {
      send: (method, params = {}) => browser.send(method, params, sessionId),
    };
    const errors = { runtime: [], console: [], failed: [], status: [] };
    let activeAllowStatus = [];
    browser.on('Runtime.exceptionThrown', (params, sid) => {
      if (sid !== sessionId) return;
      errors.runtime.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception');
    });
    browser.on('Runtime.consoleAPICalled', (params, sid) => {
      if (sid !== sessionId) return;
      if (params.type === 'error') {
        errors.console.push(params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
      }
    });
    browser.on('Network.loadingFailed', (params, sid) => {
      if (sid !== sessionId) return;
      if (params.errorText === 'net::ERR_ABORTED') return;
      errors.failed.push(`${params.errorText} (${params.type})`);
    });
    browser.on('Network.responseReceived', (params, sid) => {
      if (sid !== sessionId) return;
      const status = params.response.status;
      if (status >= 400 && !activeAllowStatus.includes(status) && !params.response.url.endsWith('/favicon.ico')) {
        errors.status.push(`${status} ${params.response.url}`);
      }
    });

    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    await page.send('Page.bringToFront');
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    try {
      await browser.send('Browser.grantPermissions', {
        origin: trustedBase,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      });
    } catch { /* clipboard not critical for screenshots */ }

    const evaluate = async (expression) => {
      const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    };
    const waitFor = async (expression, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await evaluate(expression)) return true;
        await sleep(60);
      }
      return false;
    };
    const resetErrors = () => {
      errors.runtime.length = 0;
      errors.console.length = 0;
      errors.failed.length = 0;
      errors.status.length = 0;
    };
    const goto = async (path, base = trustedBase) => {
      await page.send('Page.navigate', { url: `${base}${path}` });
      await sleep(450);
      await evaluate('document.readyState');
      await evaluate('document.fonts.ready.then(() => true)');
      await sleep(250);
    };
    const setTheme = async (theme) => {
      await evaluate(`(() => {
        const option = document.querySelector('[data-theme-opt="${theme}"]');
        if (option) option.click();
        else if ('${theme}' === 'system') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = '${theme}';
      })()`);
      await sleep(180);
    };
    const viewport = async (width, height, mobile = false) => {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
      await sleep(120);
    };
    const clickSelector = async (selector) => {
      const point = await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return null;
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      if (!point) throw new Error(`click target not visible: ${selector}`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await sleep(40);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    };
    const shot = async (name) => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await writeFile(join(outDir, name), Buffer.from(data, 'base64'));
    };

    const step = async (name, title, fn, opts = {}) => {
      resetErrors();
      activeAllowStatus = opts.allowStatus || [];
      const started = Date.now();
      let thrown = '';
      try {
        await fn();
        if (opts.waitFor && !(await waitFor(opts.waitFor, 4000))) thrown = `waitFor timeout: ${opts.waitFor}`;
        await sleep(opts.settle ?? 180);
      } catch (error) {
        thrown = error.message || String(error);
      }
      const metrics = await evaluate(`(() => {
        const root = document.documentElement;
        const badImgs = [...document.images].filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.getAttribute('src'));
        const iconEls = [...document.querySelectorAll('.material-symbols-rounded')];
        const badIcons = iconEls.filter((el) => !getComputedStyle(el).fontFamily.includes('Material Symbols Rounded')).length;
        return {
          overflow: root.scrollWidth > innerWidth + 1,
          badImgs,
          badIcons,
          style: root.getAttribute('data-style'),
          bodyBg: getComputedStyle(document.body).backgroundColor,
          textLen: (document.body.innerText || '').trim().length,
          fonts: (() => {
            const declared = [...document.fonts].map((face) => face.family.replace(/[\"']/g, ''));
            const bodyFamily = getComputedStyle(document.body).fontFamily;
            return {
              roboto: bodyFamily.includes('Roboto') && declared.some((family) => family.includes('Roboto') && !family.includes('Roboto Mono')),
              mono: declared.some((family) => family.includes('Roboto Mono')),
              symbols: declared.some((family) => family.includes('Material Symbols Rounded')) && badIcons === 0,
            };
          })(),
          images: document.images.length,
        };
      })()`).catch(() => null);
      const filename = `${String(results.length + 1).padStart(2, '0')}-${name}.png`;
      await shot(filename).catch((error) => { thrown = `${thrown} screenshot: ${error.message}`; });
      const issues = [];
      if (thrown) issues.push(thrown);
      if (!metrics) issues.push('metrics unavailable');
      else {
        if (metrics.overflow) issues.push('horizontal overflow');
        if (metrics.badImgs.length) issues.push(`broken images: ${metrics.badImgs.join(', ')}`);
        if (metrics.badIcons) issues.push(`${metrics.badIcons} icons without Material Symbols font`);
        if (metrics.style) issues.push(`legacy data-style=${metrics.style}`);
        if (metrics.textLen < 10) issues.push('empty page text');
        if (!opts.skipFonts && !(metrics.fonts.roboto && metrics.fonts.mono && metrics.fonts.symbols)) {
          issues.push(`fonts missing: ${JSON.stringify(metrics.fonts)}`);
        }
      }
      if (errors.runtime.length) issues.push(`JS error: ${errors.runtime.join(' | ')}`);
      if (errors.console.length) issues.push(`console error: ${errors.console.join(' | ')}`);
      if (errors.failed.length) issues.push(`network failed: ${errors.failed.join(' | ')}`);
      if (errors.status.length) issues.push(`HTTP error: ${errors.status.join(' | ')}`);
      const result = {
        name,
        title,
        screenshot: filename,
        url: await evaluate('location.pathname + location.search').catch(() => ''),
        theme: await evaluate('document.documentElement.dataset.theme || "system"').catch(() => ''),
        viewport: await evaluate('`${innerWidth}x${innerHeight}`').catch(() => ''),
        bodyBg: metrics?.bodyBg || '',
        issues,
        ms: Date.now() - started,
      };
      results.push(result);
      const mark = issues.length ? '\x1b[31mFAIL\x1b[0m' : '\x1b[32mok\x1b[0m  ';
      console.log(`  ${mark} ${String(results.length).padStart(2, '0')} ${title}${issues.length ? ` :: ${issues.join('; ')}` : ''}`);
    };

    console.log(`Visual walkthrough → ${outDir}`);
    await viewport(1440, 900, false);

    await step('directory-light', '目录页（浅色）', async () => {
      await goto('/');
      await setTheme('light');
    }, { waitFor: 'document.querySelectorAll(".dir-row").length >= 8' });

    await step('directory-dark', '目录页（深色潮蓝）', async () => {
      await setTheme('dark');
    }, { waitFor: 'getComputedStyle(document.body).backgroundColor === "rgb(16, 20, 23)"' });

    await step('directory-nav-open', '目录页：全站导航浮层', async () => {
      await setTheme('light');
      await evaluate('document.getElementById("nav-toggle").click()');
    }, { waitFor: 'getComputedStyle(document.getElementById("nav-panel")).display === "flex"' });

    await step('directory-search-pop', '目录页：全局搜索浮层', async () => {
      await goto('/');
      await evaluate('document.getElementById("search-open").click()');
    }, { waitFor: '!document.getElementById("search-pop").hidden' });

    await step('directory-appearance-pop', '目录页：外观浮层（Material 3 / 明暗）', async () => {
      await goto('/');
      await evaluate('document.getElementById("appearance-toggle").click()');
    }, { waitFor: '!document.getElementById("appearance-pop").hidden' });

    await step('directory-row-action', '目录页：文件行源码入口', async () => {
      await goto('/');
      await evaluate('document.querySelector(\'.dir-row[data-file="demo.html"] a[href*="?raw=1"]\')?.focus()');
    }, { waitFor: 'document.activeElement?.matches(\'.dir-row[data-file="demo.html"] a[href*="?raw=1"]\') === true' });

    await step('directory-media-preview', '目录页：图片媒体预览弹层', async () => {
      await goto('/');
      await evaluate('document.querySelector(\'.dir-row[data-media="image"] .nm\')?.click()');
    }, { waitFor: 'document.querySelector("dialog.media-viewer")?.open === true' });

    await step('directory-sort', '目录页：按大小排序后的表头状态', async () => {
      await goto('/');
      await evaluate('document.querySelector(\'.dir-head [data-sort="size"]\')?.click()');
    }, { waitFor: 'document.querySelector(\'.dir-head [aria-sort="ascending"]\') !== null' });

    await step('archive-directory', '压缩包虚拟目录页', async () => {
      await goto('/sample.zip/');
      await setTheme('light');
    }, { waitFor: 'document.querySelector(".island-actions .action") !== null' });

    await step('doc-light', 'Markdown 文档页（浅色）', async () => {
      await goto('/README.md');
      await setTheme('light');
    }, { waitFor: 'document.getElementById("toc-island") !== null && document.querySelectorAll(".idx, .toc-link").length > 0' });

    await step('doc-dark', 'Markdown 文档页（深色潮蓝）', async () => {
      await setTheme('dark');
    }, { waitFor: 'getComputedStyle(document.body).backgroundColor === "rgb(16, 20, 23)"' });

    await step('doc-code-copied', '文档页：代码块复制反馈', async () => {
      await setTheme('light');
      await evaluate('document.querySelector(".copy-btn")?.click()');
    }, { waitFor: 'document.querySelector(".copy-btn")?.textContent.includes("已复制")' });

    await step('doc-find-panel', '文档页：页内查找面板', async () => {
      await goto('/README.md');
      await evaluate('document.getElementById("find-open")?.click()');
      await evaluate(`(() => {
        const input = document.getElementById('find-input');
        if (input) {
          input.value = 'Material';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()`);
    }, { waitFor: '(() => { const panel = document.getElementById("find-panel"); const count = document.getElementById("find-count"); return !!panel && !panel.hidden && !!count && count.textContent !== "0/0"; })()' });

    await step('doc-export-menu', '文档页：导出菜单', async () => {
      await goto('/README.md');
      await evaluate('document.getElementById("export-html")?.click()');
    }, { waitFor: '(() => { const menu = document.getElementById("export-menu"); return !!menu && !menu.hidden; })()' });

    await step('doc-media-dialog', '文档页：图片放大预览', async () => {
      await goto('/README.md');
      await evaluate('document.querySelector("a.zoom")?.click()');
    }, { waitFor: 'document.querySelector("dialog.media-viewer")?.open === true' });

    await step('doc-large-image', '文档页：大图预览自适应居中（2400×1600）', async () => {
      await goto('/large-image.md');
      await clickSelector('a.zoom');
      await sleep(250);
      const geom = await evaluate(`(() => {
        const img = document.querySelector('.media-image');
        const stage = document.querySelector('.media-stage');
        if (!img || !stage || !img.complete || !img.naturalWidth) return null;
        const ir = img.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        return {
          dx: Math.abs((ir.left + ir.width / 2) - (sr.left + sr.width / 2)),
          dy: Math.abs((ir.top + ir.height / 2) - (sr.top + sr.height / 2)),
          inside: ir.left >= sr.left - 1 && ir.right <= sr.right + 1 && ir.top >= sr.top - 1 && ir.bottom <= sr.bottom + 1,
          label: document.querySelector('.media-scale')?.textContent || '',
        };
      })()`);
      if (!geom) throw new Error('large image not ready');
      if (geom.dx > 2 || geom.dy > 2 || !geom.inside || geom.label === '100%') {
        throw new Error(`large image not fit/centered: ${JSON.stringify(geom)}`);
      }
    }, { waitFor: 'document.querySelector("dialog.media-viewer")?.open === true && document.querySelector(".media-image")?.complete === true' });

    await step('doc-thin-toc', '文档页：1200 宽细轨目录', async () => {
      await viewport(1200, 900, false);
      await goto('/README.md');
      await setTheme('light');
    }, { waitFor: 'getComputedStyle(document.querySelector(".toc-rail")).display !== "none"' });

    await step('doc-thin-toc-pop', '文档页：1200 细轨展开大纲浮层', async () => {
      await clickSelector('.toc-rail-btn');
    }, { waitFor: 'document.querySelector(".toc-pop") !== null' });

    await step('doc-thin-toc-click', '文档页：真实鼠标点击浮层大纲链接', async () => {
      const before = await evaluate('document.querySelector(".content-card").scrollTop');
      const expected = await evaluate('document.querySelectorAll(".toc-pop .toc-link")[4]?.textContent || ""');
      await clickSelector('.toc-pop .toc-link:nth-child(5)');
      await sleep(320);
      const after = await evaluate(`(() => ({
        top: document.querySelector('.content-card').scrollTop,
        active: document.querySelector('#toc-island .toc-link.active')?.textContent || '',
      }))()`);
      if (Math.abs(after.top - before) < 2) throw new Error(`TOC click did not scroll (${before} -> ${after.top})`);
      if (after.active !== expected) throw new Error(`TOC active mismatch: ${after.active} != ${expected}`);
    });

    await step('doc-tablet-1180', '文档页：1180 宽细轨与悬停刻度', async () => {
      await viewport(1180, 900, false);
      await goto('/README.md');
      await evaluate('document.querySelector(".toc-tick.is-h2")?.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }))');
      await sleep(150);
      const tipRect = await evaluate(`(() => { const t = document.querySelector('.toc-tip'); if (!t) return null; const r = t.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight }; })()`);
      if (!tipRect) throw new Error('toc-tip missing');
      if (tipRect.left < 0 || tipRect.right > tipRect.vw || tipRect.top < 0 || tipRect.bottom > tipRect.vh) {
        throw new Error(`toc-tip outside viewport: ${JSON.stringify(tipRect)}`);
      }
    }, { waitFor: 'document.querySelector(".toc-tip") !== null' });

    await step('doc-mobile', '文档页：390px 移动布局', async () => {
      await viewport(390, 844, true);
      await goto('/README.md');
      await setTheme('light');
    }, { waitFor: 'innerWidth === 390 && document.getElementById("toc-island") !== null' });

    await step('directory-mobile', '目录页：390px 移动布局', async () => {
      await viewport(390, 844, true);
      await goto('/');
      await setTheme('light');
    }, { waitFor: 'innerWidth === 390 && document.querySelectorAll(".dir-row").length >= 8' });

    await step('search-results', '搜索页：结果列表', async () => {
      await viewport(1440, 900, false);
      await goto('/search?__mirador=search&q=Material');
      await setTheme('light');
    }, { waitFor: 'document.querySelectorAll(".result-group").length >= 2' });

    await step('search-empty', '搜索页：无结果空态', async () => {
      await goto('/search?__mirador=search&q=zzzz-no-such-keyword');
      await setTheme('light');
    }, { waitFor: 'document.querySelector(".empty-state") !== null' });

    await step('search-dark', '搜索页：深色潮蓝', async () => {
      await goto('/search?__mirador=search&q=Material');
      await setTheme('dark');
    }, { waitFor: 'document.querySelectorAll(".result-group").length >= 2 && getComputedStyle(document.body).backgroundColor === "rgb(16, 20, 23)"' });

    await step('source-light', '源码页：Rust + minimap（浅色）', async () => {
      await goto('/small.rs');
      await setTheme('light');
    }, { waitFor: 'document.querySelector(".minimap") !== null && window.__miradorIslands?.mounted.includes("minimap")' });

    await step('source-dark', '源码页：深色潮蓝', async () => {
      await setTheme('dark');
    }, { waitFor: 'getComputedStyle(document.body).backgroundColor === "rgb(16, 20, 23)"' });

    await step('source-find', '源码页：页内查找命中', async () => {
      await goto('/small.rs');
      await setTheme('light');
      await evaluate('document.getElementById("find-open")?.click()');
      await evaluate(`(() => {
        const input = document.getElementById('find-input');
        if (input) {
          input.value = 'Theme';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()`);
    }, { waitFor: '(() => { const count = document.getElementById("find-count"); return !!count && count.textContent !== "0/0"; })()' });

    await step('source-large', '大源码页：260 行分块/滚动容器', async () => {
      await goto('/big.rs');
      await setTheme('dark');
    }, { waitFor: 'document.querySelector(".source") !== null' });

    await step('source-html', 'HTML 源码页：?raw=1 预览入口', async () => {
      await goto('/demo.html?raw=1');
      await setTheme('light');
    }, { waitFor: 'document.querySelector(".island-actions") !== null' });

    await step('html-standalone', '受信任 HTML 原文页（不套外壳）', async () => {
      await goto('/demo.html');
    }, { skipFonts: true, waitFor: 'document.getElementById("script-state")?.textContent.includes("已执行")' });

    await step('trust-interstitial', '未信任中断页（一次性令牌）', async () => {
      await goto('/README.md', untrustedBase);
    }, { waitFor: 'document.querySelector(".trust-panel") !== null' });

    await step('error-404', '错误页：404', async () => {
      await goto('/no-such-file.md');
    }, { allowStatus: [404], waitFor: 'document.querySelector(".empty-state") !== null' });

    await viewport(1440, 900, false);
    await step('print-doc', '文档页：打印介质布局', async () => {
      await goto('/README.md');
      await page.send('Emulation.setEmulatedMedia', { media: 'print' });
      await setTheme('light');
    }, { waitFor: 'getComputedStyle(document.querySelector(".topbar")).display === "none"', settle: 200 });
    await page.send('Emulation.setEmulatedMedia', { media: '' });

  } finally {
    try { browser?.close(); } catch { /* ignore */ }
    try { chromeChild.kill(); } catch { /* ignore */ }
    try { trustedServer.kill(); } catch { /* ignore */ }
    try { untrustedServer.kill(); } catch { /* ignore */ }
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }

  const failed = results.filter((item) => item.issues.length);
  const manifest = {
    generatedAt: new Date().toISOString(),
    binary,
    chrome: spawnSync(chrome, ['--version'], { encoding: 'utf8' }).stdout.trim() || chrome,
    outDir,
    total: results.length,
    failed: failed.length,
    results,
  };
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const cards = results.map((item) => `
    <article class="card ${item.issues.length ? 'bad' : ''}">
      <header><strong>${item.screenshot}</strong><span>${item.title}</span><small>${item.viewport} · ${item.theme} · ${item.bodyBg}</small></header>
      ${item.issues.length ? `<p class="issues">${item.issues.join('<br>')}</p>` : '<p class="ok">检查通过</p>'}
      <a href="${item.screenshot}" target="_blank"><img src="${item.screenshot}" alt="${item.title}" loading="lazy"></a>
    </article>`).join('\n');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>mirador 视觉巡览 ${today}</title>
<style>
body { margin: 0; padding: 24px; background: #eef1f8; color: #1f2328; font-family: "Roboto", "PingFang SC", sans-serif; }
h1 { font-size: 24px; margin: 0 0 8px; }
.summary { margin: 0 0 20px; color: #59636e; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
.card { background: #fff; border: 1px solid #d1d9e0; border-radius: 12px; overflow: hidden; }
.card.bad { border-color: #cf222e; }
.card header { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-bottom: 1px solid #d1d9e0; }
.card header strong { font-size: 12px; color: #59636e; }
.card header span { font-size: 14px; font-weight: 600; }
.card header small { font-size: 11px; color: #59636e; }
.card .ok, .card .issues { margin: 0; padding: 6px 12px; font-size: 11px; }
.card .ok { color: #1a7f37; }
.card .issues { color: #cf222e; background: #ffebe9; }
.card img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: top center; border-top: 1px solid #d1d9e0; }
</style></head><body>
<h1>mirador 视觉巡览</h1>
<p class="summary">共 ${results.length} 个状态，失败 ${failed.length} 个 · 生成于 ${manifest.generatedAt} · ${manifest.chrome}</p>
<div class="grid">${cards}</div>
</body></html>`;
  await writeFile(join(outDir, 'index.html'), html);
  console.log(`\nTOTAL=${results.length} PASS=${results.length - failed.length} FAIL=${failed.length}`);
  console.log(`截图与画册：${join(outDir, 'index.html')}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
