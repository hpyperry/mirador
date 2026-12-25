import { FIXTURES, startServer, launchBrowser, fetchText, fetchStatus, waitHttp, sleep, newSettingsLink, openSettingsLink } from './harness.mjs';
import { join } from 'node:path';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

async function writeExecutable(path, script) {
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
}

export default async function run(check) {
  const binDir = await mkdtemp(join(tmpdir(), 'mirador-fakebin-'));
  await writeExecutable(join(binDir, 'rustfmt'), `printf '\\n\\n'\ncat`);
  await writeExecutable(join(binDir, 'fakefmt'), `printf ' '\ncat`);
  await writeExecutable(join(binDir, 'badfmt'), `cat >/dev/null\nprintf 'formatter exploded' >&2\nexit 2`);
  const env = { PATH: `${binDir}:${process.env.PATH || ''}` };
  const priorityBin = await mkdtemp(join(tmpdir(), 'mirador-prioritybin-'));
  await writeExecutable(join(priorityBin, 'biome'), `printf '  '\n/bin/cat`);
  const customBinDir = await mkdtemp(join(tmpdir(), 'mirador-custombin-'));
  const customBiome = join(customBinDir, 'custom-biome');
  await writeExecutable(customBiome, `printf '\\n'\n/bin/cat`);
  const emptyBinDir = await mkdtemp(join(tmpdir(), 'mirador-emptybin-'));
  const failBiomeDir = await mkdtemp(join(tmpdir(), 'mirador-failbiome-'));
  await writeExecutable(join(failBiomeDir, 'biome'), `/bin/cat >/dev/null\nprintf 'biome exploded' >&2\nexit 2`);
  const failRustfmtDir = await mkdtemp(join(tmpdir(), 'mirador-failrustfmt-'));
  await writeExecutable(join(failRustfmtDir, 'rustfmt'), `/bin/cat >/dev/null\nprintf 'rustfmt exploded' >&2\nexit 2`);
  const manifest = (id, name, extension, command) => `api_version = 1
id = "${id}"
name = "${name}"
description = "测试插件 ${id}"
extensions = ["${extension}"]
command = "${command}"
timeout_ms = 5000
`;
  const browser = await launchBrowser();
  try {
    const server = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env,
      setupConfig: async (configDir) => {
        const dir = join(configDir, 'plugins');
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'fakefmt.toml'), manifest('fakefmt', 'Fake Formatter', 'fake', 'fakefmt'));
        await writeFile(join(dir, 'badfmt.toml'), manifest('badfmt', 'Bad Formatter', 'bad', 'badfmt'));
        await writeFile(join(dir, 'broken.toml'), 'not = [valid');
        await writeFile(join(dir, 'missing.toml'), manifest('missing', 'Missing Tool', 'missing', 'definitely-not-a-real-formatter-xyz'));
        await mkdir(join(dir, 'bin'), { recursive: true });
        await writeExecutable(join(dir, 'bin', 'relfmt'), `printf '\\t'\ncat`);
        await writeFile(join(dir, 'relfmt.toml'), manifest('relfmt', 'Relative Formatter', 'rel', 'bin/relfmt'));
      },
    });
    try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/`);
    await page.goto(newSettingsLink(server));
    check.eq('browser opens settings via one-time link', await page.waitFor(`location.pathname === '/settings' && document.getElementById('settings-page') !== null`, 3000), true);
    const settingsHtml = await page.html();
    check.includes('settings lists built-in prettier plugin', settingsHtml, 'Prettier 格式化');
    check.includes('settings lists independent prettier java plugin', settingsHtml, 'Prettier Java 格式化');
    check.eq('settings renders java plugin switch', await page.evaluate(`document.querySelector('input[name="plugin:format-prettier-java"]')?.checked === true`), true);
    check.includes('settings lists syntax highlight plugin', settingsHtml, '语法高亮');
    check.includes('source page loads bundled highlight assets', (await fetchText(`${server.url}/demo.rs`)).text, '/_assets/highlight.js');
    check.includes('settings lists detected system formatter', settingsHtml, '系统工具 · 外部能力');
    check.includes('settings lists rustfmt plugin card', settingsHtml, 'data-plugin-id="format-system-rustfmt"');
    check.includes('settings lists external manifest plugin', settingsHtml, 'Fake Formatter');
    check.includes('settings reports broken manifest diagnostic', settingsHtml, '解析失败');
    check.includes('settings reports unavailable plugin reason', settingsHtml, '找不到插件命令');
    check.includes('settings shows plugin directory', settingsHtml, '插件目录');
    check.eq('settings shows detector section id', await page.evaluate(`document.getElementById('settings-plugins') !== null`), true);
    check.includes('settings groups core capabilities', settingsHtml, '核心能力');
    check.includes('settings groups content plugins', settingsHtml, '内容与预览');
    check.includes('settings groups formatters', settingsHtml, '格式化器');
    check.eq('formatter cards do not show provider count chip', await page.evaluate(`Array.from(document.querySelectorAll('.plugin-card')).every((card) => !/个格式化器/.test(card.textContent || ''))`), true);
    check.eq('prettier help describes handled file types', await page.evaluate(`(() => {
      const text = document.getElementById('settings-help-plugin-format-prettier')?.textContent || '';
      return text.includes('JSON') && text.includes('JavaScript/TypeScript') && text.includes('Markdown') && text.includes('常见格式');
    })()`), true);
    check.eq('system formatter help describes handled languages and extensions', await page.evaluate(`(() => {
      const text = (id) => document.getElementById('settings-help-' + id)?.textContent || '';
      return text('plugin-format-system-biome').includes('JavaScript') && text('plugin-format-system-biome').includes('JSON/JSONC') &&
        text('plugin-format-system-clang-format').includes('Java') && text('plugin-format-system-clang-format').includes('.proto') &&
        text('plugin-format-system-rustfmt').includes('.rs') && text('plugin-format-system-ruff').includes('.py');
    })()`), true);
    check.eq('formatter capabilities live in the `?` panel not the visible card body', await page.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('.plugin-card.fmt-card'));
      return document.querySelectorAll('.plugin-card.fmt-card .plugin-desc').length === 0 &&
        cards.length > 0 && cards.every((card) => {
          const trigger = card.querySelector('.fmt-card-title .field-help-trigger');
          const panel = document.getElementById(trigger?.getAttribute('aria-controls') || '');
          return Boolean(trigger && panel) && panel.getAttribute('role') === 'dialog' && panel.hidden;
        });
    })()`), true);
    check.eq('every plugin card exposes its own `?` help', await page.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('#settings-plugins .plugin-card'));
      return cards.length > 0 && cards.every((card) => {
        const trigger = card.querySelector('.plugin-card-title .field-help-trigger, .fmt-card-title .field-help-trigger');
        const panel = document.getElementById(trigger?.getAttribute('aria-controls') || '');
        return Boolean(trigger && panel) && panel.getAttribute('role') === 'dialog' && (panel.textContent || '').trim().length > 20;
      });
    })()`), true);
    check.eq('settings renders plugin switch checked', await page.evaluate(`document.querySelector('input[name="plugin:format-prettier"]')?.checked === true`), true);
    check.eq('settings sections are collapsible details', await page.evaluate(`document.querySelectorAll('#settings-page details.settings-disclosure').length`), 6);
    check.eq('settings sections start collapsed', await page.evaluate(`document.querySelectorAll('#settings-page details.settings-disclosure[open]').length`), 0);
    check.eq('settings summaries omit question help icons', await page.evaluate(`document.querySelectorAll('#settings-page details.settings-disclosure > summary .settings-help[data-tip]').length`), 0);
    await page.evaluate(`document.querySelector('#settings-plugins > summary').click()`);
    check.eq('settings plugin section expands', await page.evaluate(`document.getElementById('settings-plugins')?.open === true`), true);
    check.eq('plugin capability groups are nested disclosures', await page.evaluate(`(() => {
      const groups = Array.from(document.querySelectorAll('#settings-plugins details.plugin-group'));
      return groups.length === 3 && groups.every((group) => !group.open) &&
        groups.map((group) => group.querySelector('.plugin-group-title')?.textContent).join('|') === '核心能力|内容与预览|格式化器';
    })()`), true);
    check.eq('formatter plugin cards expose per-tool path config', await page.evaluate(`(() => {
      const biome = document.querySelector('input[name="formatter_path_biome"]');
      const clang = document.querySelector('input[name="formatter_path_clang-format"]');
      const ruff = document.querySelector('input[name="formatter_path_ruff"]');
      return document.getElementById('formatter-paths') === null &&
        biome?.placeholder === '/usr/local/bin/biome' &&
        clang?.placeholder === '/usr/local/bin/clang-format' &&
        ruff?.placeholder === '/usr/local/bin/ruff' &&
        document.querySelector('input[name="formatter_path_ktfmt"]') === null;
    })()`), true);
    await page.evaluate(`document.querySelector('input[name="formatter_path_biome"]')?.closest('details.plugin-config')?.querySelector('summary')?.click()`);
    check.eq('formatter path config expands inside plugin card', await page.evaluate(`document.querySelector('input[name="formatter_path_biome"]')?.closest('details.plugin-config')?.open === true`), true);
    await page.evaluate(`document.querySelector('input[name="formatter_path_biome"]')?.closest('details.plugin-config')?.querySelector('summary')?.click()`);
    await page.evaluate(`document.querySelectorAll('#settings-plugins details.plugin-group')[2].open = true`);
    await page.evaluate(`(() => { const details = document.querySelector('input[name="formatter_path_biome"]')?.closest('details.plugin-config'); if (details) details.open = true; })()`);
    check.eq('expanded formatter path config keeps small typography', await page.evaluate(`(() => {
      const body = document.querySelector('input[name="formatter_path_biome"]')?.closest('.plugin-config-body');
      const label = body?.querySelector('.settings-field > span');
      const input = body?.querySelector('.path-picker-input');
      const px = (el) => parseFloat(getComputedStyle(el).fontSize);
      return px(label) <= 12 && px(input) <= 12;
    })()`), true);
    await page.evaluate(`(() => { const details = document.querySelector('input[name="formatter_path_biome"]')?.closest('details.plugin-config'); if (details) details.open = false; })()`);
    check.eq('all formatter titles match capability group title size', await page.evaluate(`(() => { const size = (el) => getComputedStyle(el).fontSize; const group = size(document.querySelector('#settings-plugins .plugin-group-title')); const title = size(document.querySelector('.plugin-card.fmt-card .fmt-card-title .plugin-name')); const pathTitle = size(document.querySelector('.plugin-card.fmt-card .plugin-config-label')); const alertTitle = size(document.querySelector('.plugin-card.fmt-card .fmt-card-alert-title')); return group === '14px' && title === group && pathTitle === group && alertTitle === group; })()`), true);
    await page.evaluate(`document.querySelector('.plugin-card[data-plugin-id="format-system-biome"] .fmt-card-title .field-help-trigger')?.focus()`);
    await sleep(180);
    check.eq('formatter help opens from keyboard focus inside its card', await page.waitFor(`document.getElementById('settings-help-plugin-format-system-biome')?.classList.contains('is-open')`, 2000), true);
    check.eq('formatter help panel floats without being clipped by its card', await page.evaluate(`(() => {
      const trigger = document.querySelector('.plugin-card[data-plugin-id="format-system-biome"] .fmt-card-title .field-help-trigger');
      const panel = document.getElementById(trigger?.getAttribute('aria-controls') || '');
      const rect = panel.getBoundingClientRect();
      return panel.classList.contains('is-floating') && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        (panel.textContent || '').includes('JavaScript') && panel.querySelector('.field-help__close') !== null;
    })()`), true);
    const formatterHelp = await page.evaluate(`(() => {
      const trigger = document.querySelector('.plugin-card[data-plugin-id="format-system-biome"] .fmt-card-title .field-help-trigger');
      const panel = document.getElementById(trigger?.getAttribute('aria-controls') || '');
      const meaning = panel.querySelector('.field-help__meaning');
      const range = document.createRange();
      range.selectNodeContents(meaning);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const selected = selection.toString();
      selection.removeAllRanges();
      return {
        textMatches: selected === meaning.textContent && selected.length > 10,
        describedBy: trigger.getAttribute('aria-describedby') === panel.id,
        userSelect: getComputedStyle(panel).userSelect,
      };
    })()`);
    check.eq('formatter help text is selectable DOM text', formatterHelp.textMatches, true);
    check.eq('formatter help panel is linked by aria-describedby', formatterHelp.describedBy, true);
    check.eq('formatter help text is not user-select disabled', formatterHelp.userSelect !== 'none', true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(100);
    check.eq('formatter help closes on Escape and returns focus', await page.evaluate(`document.querySelectorAll('.field-help.is-open').length === 0 && document.activeElement === document.querySelector('.plugin-card[data-plugin-id="format-system-biome"] .fmt-card-title .field-help-trigger')`), true);
    check.eq('formatter path config carries its own `?` help', await page.evaluate(`(() => { const input = document.querySelector('input[name="formatter_path_biome"]'); const panel = document.getElementById('settings-help-plugin-path-biome'); return Boolean(input?.closest('.settings-field')?.querySelector('.field-help-trigger')) && panel?.getAttribute('role') === 'dialog' && (panel.textContent || '').includes('biome'); })()`), true);
    check.includes('settings shows plugin dependency chips', settingsHtml, 'plugin-deps');
    check.eq('export plugin card lists markdown and html dependencies with help', await page.evaluate(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((node) => node.querySelector('.plugin-id')?.textContent === 'ext-export');
      const tip = card?.querySelector('.plugin-deps .settings-help')?.getAttribute('data-tip') || '';
      return tip.includes('Markdown 渲染') && tip.includes('HTML 文件处理');
    })()`), true);
    check.eq('settings core plugin has no switch', await page.evaluate(`document.querySelector('input[name="plugin:core-fs"]') === null`), true);

    await page.goto(`${server.url}/plain.txt`);
    check.eq('no format button without provider', await page.evaluate(`document.getElementById('format-toggle') === null`), true);
    check.eq('no formatter notice without provider', await page.evaluate(`document.querySelector('.source-format-note, [data-format-unsupported]') === null && !document.body.innerText.includes('无内置格式化器') && !document.body.innerText.includes('shfmt')`), true);

    await page.goto(`${server.url}/demo.rs`);
    check.eq('system tool adds format button', await page.evaluate(`document.getElementById('format-toggle') !== null`), true);
    check.eq('system provider attrs exposed', await page.evaluate(`(() => { const s = document.querySelector('.source-wrap'); return s?.dataset.formatEngine === 'system' && s?.dataset.formatProvider === 'system-rustfmt'; })()`), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('system formatter formats via server endpoint', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.startsWith('\\n\\nfn main(){println!("hi");}')`, 5000), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('system format toggle restores original', await page.evaluate(`document.querySelector('.source-format-view') === null && document.querySelector('.source-wrap:not([hidden]) code')?.textContent.includes('fn main')`), true);

    await page.goto(`${server.url}/demo.fake`);
    check.eq('manifest plugin adds format button', await page.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider === 'plugin-fakefmt'`), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('manifest plugin formatter executes', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.startsWith(' function demo(){return 1}')`, 5000), true);

    await page.goto(`${server.url}/demo.rel`);
    check.eq('relative manifest plugin adds format button', await page.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider === 'plugin-relfmt'`), true);
    await page.evaluate(`document.getElementById('format-toggle').click()`);
    check.eq('relative manifest plugin executes from plugin dir', await page.waitFor(`document.querySelector('.source-format-view code')?.textContent.startsWith('\\tvalue:1')`, 5000), true);

    await page.goto(`${server.url}/demo.bad`);
    const failed = await fetch(`${server.url}/_format?__mirador=format`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'plugin-badfmt', filename: 'demo.bad', content: '<?php echo 1; ?>' }),
    });
    check.eq('failing formatter returns error status', failed.status, 422);
    const failedBody = await failed.json();
    check.eq('failing formatter returns a classified failure', failedBody.kind, 'unknown');
    check.includes('failing formatter explains itself in product language', failedBody.message, '格式化器没有返回结果');
    check.eq('failing formatter hides raw stderr', JSON.stringify(failedBody).includes('formatter exploded'), false);
    check.eq('unmarked _format is a file path', await fetchStatus(`${server.url}/_format`), 404);
    check.eq('unknown provider rejected', (await fetch(`${server.url}/_format?__mirador=format`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'nope', filename: 'x', content: 'x' }),
    })).status, 400);
    const formatPage = await fetchText(`${server.url}/demo.fake`);
    check.includes('source page keeps plain HTML fallback', formatPage.text, 'source-wrap');
    const contentHit = await fetchText(`${server.url}/search?__mirador=search&q=formatter`);
    check.includes('content search plugin finds body matches', contentHit.text, 'plain.txt');

    await sleep(250);
    await page.goto(newSettingsLink(server));
    check.eq('new one-time link reopens settings', await page.waitFor(`location.pathname === '/settings' && document.getElementById('settings-page') !== null`, 3000), true);
    await page.evaluate(`(() => { const box = document.querySelector('input[name="plugin:format-prettier"]'); box.checked = false; const hl = document.querySelector('input[name="plugin:ext-highlight"]'); hl.checked = false; })()`);
    check.eq('settings offers save and save-and-restart', await page.evaluate(`(() => { const buttons = Array.from(document.querySelectorAll('.settings-actions button')); return buttons.length === 2 && buttons.some((button) => button.value === 'save') && buttons.some((button) => button.value === 'restart'); })()`), true);
    await page.evaluate(`document.querySelector('button[value="restart"]').click()`);
    await page.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2000);
    await page.evaluate(`(() => { const input = document.getElementById('settings-profile-input'); input.value = 'plugins-main'; input.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('settings-profile-confirm').click(); })()`);
    check.eq('save confirmation dialog opens for page edits', await page.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000), true);
    check.eq('confirmation dialog lists page edits', await page.evaluate(`document.querySelectorAll('#settings-confirm-changes-list .settings-confirm-item').length >= 2`), true);
    await page.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
    check.eq('settings save-and-restart invalidates page immediately', await page.waitFor(`location.search === '?__mirador=settings' && document.body.innerText.includes('设置链接已失效')`, 3000), true);
    check.eq('invalidated restart page hides settings form', await page.evaluate(`document.getElementById('settings-config-banner') === null && document.getElementById('settings-form') === null`), true);
    await sleep(700);
    check.eq('server answers after plugin restart', await waitHttp(`${server.url}/`, 8000), true);
    const pluginConfig = await readFile(join(server.configDir, 'instances', 'plugins-main', 'settings.toml'), 'utf8');
    check.includes('settings switch persists to run-unit settings.toml', pluginConfig, 'format-prettier = false');
    check.includes('settings highlight switch persists to run-unit settings.toml', pluginConfig, 'ext-highlight = false');
    await page.goto(`${server.url}/data.json`);
    check.eq('toggled off plugin hides format button after restart', await page.evaluate(`document.getElementById('format-toggle') === null`), true);
    check.eq('toggled off plugin leaves no missing-formatter notice', await page.evaluate(`document.querySelector('.source-format-note, [data-format-unsupported]') === null && !document.body.innerText.includes('无内置格式化器')`), true);
    const noHl = await page.html();
    check.eq('highlight plugin off omits highlight assets and language class', noHl.includes('/_assets/highlight.js') || noHl.includes('language-json'), false);
    check.eq('highlight plugin off keeps source readable', await page.evaluate(`document.querySelector('.source-wrap code')?.textContent.includes('"name":"mirador"') || false`), true);
    await page.goto(newSettingsLink(server));
    check.eq('settings shows switch off after restart', await page.evaluate(`document.querySelector('input[name="plugin:format-prettier"]')?.checked === false`), true);
    const activeDir = await fetchText(`${server.url}/`);
    check.includes('media plugin marks directory media row', activeDir.text, 'data-media="image"');
    check.includes('source plugin contributes html source link', activeDir.text, '?raw=1');
    await page.close();
    } finally {
      await server.stop();
    }

    const disabledServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env,
      setupConfig: async (configDir) => {
        await mkdir(join(configDir, 'instances', 'disabled'), { recursive: true });
        await writeFile(join(configDir, 'instances', 'disabled', 'settings.toml'), `[plugins]
format-prettier = false
format-system-rustfmt = false
ext-search-content = false
ext-source = false
ext-markdown = false
ext-media = false
ext-html = false
core-fs = false
`);
      },
      extraArgs: ['--profile', 'disabled'],
    });
    try {
      const page2 = await browser.openPage();
      await page2.goto(`${disabledServer.url}/data.json`);
      check.eq('disabled prettier hides format button', await page2.evaluate(`document.getElementById('format-toggle') === null`), true);
      await page2.goto(`${disabledServer.url}/demo.rs`);
      check.eq('disabled system formatter hides format button', await page2.evaluate(`document.getElementById('format-toggle') === null`), true);
      await page2.goto(`${disabledServer.url}/`);
      await page2.goto(newSettingsLink(disabledServer));
      const disabledHtml = await page2.html();
      check.includes('settings shows disabled state', disabledHtml, '已禁用');
      check.includes('blocked dependent plugin shown', disabledHtml, '缺少依赖: ext.markdown');
      check.includes('highlight plugin blocked by disabled source plugin', disabledHtml, '缺少依赖: ext.source');
      check.includes('plugin card marks disabled dependency', disabledHtml, 'plugin-dep is-off');
      await page2.goto(`${disabledServer.url}/search?__mirador=search&q=formatter`);
      const contentDisabled = await page2.html();
      check.eq('disabled content search plugin hides body matches', contentDisabled.includes('plain.txt'), false);
      await page2.goto(`${disabledServer.url}/search?__mirador=search&q=plain`);
      const filenameSearch = await page2.html();
      check.includes('base search still matches filenames', filenameSearch, 'plain.txt');
      check.includes('base search form says filename only', filenameSearch, 'placeholder="搜索文件名"');
      await page2.goto(`${disabledServer.url}/demo.rs`);
      const rawSource = await page2.evaluate(`document.body.textContent || ''`);
      check.eq('disabled source plugin falls back to raw file', rawSource.includes('fn main') && !rawSource.includes('source-wrap'), true);
      await page2.goto(`${disabledServer.url}/demo.md`);
      const rawMarkdown = await page2.evaluate(`document.body.textContent || ''`);
      check.eq('disabled markdown plugin falls back to raw file', rawMarkdown.includes('hello **world**') && !rawMarkdown.includes('markdown-body'), true);
      await page2.goto(`${disabledServer.url}/`);
      const disabledDirHtml = await page2.html();
      check.eq('disabled media plugin removes directory preview marker', disabledDirHtml.includes('data-media="image"'), false);
      check.eq('disabled source plugin removes html source action', disabledDirHtml.includes('?raw=1'), false);
      const disabledHtmlFile = await fetch(`${disabledServer.url}/note.html`, {
        headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        redirect: 'manual',
      });
      check.eq('disabled html plugin falls back to download', disabledHtmlFile.headers.get('content-disposition')?.startsWith('attachment') || false, true);
      disabledHtmlFile.body?.cancel?.();
      const disabledRawHtml = await fetch(`${disabledServer.url}/note.html?raw=1`, {
        headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
      });
      check.includes('disabled source plugin raw html is inert text/plain', disabledRawHtml.headers.get('content-type') || '', 'text/plain');
      check.excludes('disabled source plugin raw html is not executed as html', disabledRawHtml.headers.get('content-type') || '', 'text/html');
      await disabledRawHtml.body?.cancel?.();
      await page2.goto(`${disabledServer.url}/note.html?raw=1`);
      const rawHtmlSource = await page2.evaluate(`document.body.textContent || ''`);
      check.eq('disabled source plugin returns raw html bytes for raw=1', rawHtmlSource.includes('HTML fixture') && !rawHtmlSource.includes('source-wrap'), true);
      const disabledXhtml = await fetch(`${disabledServer.url}/note.xhtml`, {
        headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
      });
      check.includes('disabled html plugin xhtml falls back to raw download', disabledXhtml.headers.get('content-type') || '', 'application/xhtml+xml');
      check.eq('disabled html plugin xhtml is an attachment', disabledXhtml.headers.get('content-disposition')?.startsWith('attachment') || false, true);
      await disabledXhtml.body?.cancel?.();
      const disabledRawXhtml = await fetch(`${disabledServer.url}/note.xhtml?raw=1`, {
        headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
      });
      check.includes('disabled source plugin raw xhtml is inert text/plain', disabledRawXhtml.headers.get('content-type') || '', 'text/plain');
      check.excludes('disabled source plugin raw xhtml is not executed as html', disabledRawXhtml.headers.get('content-type') || '', 'text/html');
      await disabledRawXhtml.body?.cancel?.();
      check.includes('settings shows core plugin cannot be disabled diagnostic', disabledHtml, '核心插件 core-fs 不可关闭');
      await page2.close();
    } finally {
      await disabledServer.stop();
    }

    const priorityServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: `${priorityBin}:${process.env.PATH || ''}` },
    });
    try {
      const page3 = await browser.openPage();
      await page3.goto(`${priorityServer.url}/data.json`);
      check.eq('path probe outranks built-in prettier', await page3.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider`), 'system-biome-json');
      check.eq('path probe uses server engine', await page3.evaluate(`document.querySelector('.source-wrap')?.dataset.formatEngine`), 'system');
      await page3.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('path probe formatter executes', await page3.waitFor(`document.querySelector('.source-format-view code')?.textContent.startsWith('  {"name":"mirador","items":[1,2,3]}')`, 5000), true);
      await page3.close();
    } finally {
      await priorityServer.stop();
    }

    const configuredServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: priorityBin },
    });
    try {
      const page4 = await browser.openPage();
      await page4.goto(newSettingsLink(configuredServer));
      check.eq('formatter path settings page opens', await page4.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
      check.eq('PATH-probed formatter shows effective state and path', await page4.evaluate(`(() => {
        const card = document.querySelector('input[name="formatter_path_biome"]')?.closest('.plugin-card');
        const text = card?.textContent || '';
        return text.includes('已生效') && text.includes(${JSON.stringify(join(priorityBin, 'biome'))}) && text.includes('PATH 探测');
      })()`), true);
      check.eq('enabled formatter without executable shows ineffective state', await page4.evaluate(`(() => {
        const card = document.querySelector('input[name="formatter_path_ruff"]')?.closest('.plugin-card');
        const text = card?.textContent || '';
        return text.includes('未生效') && text.includes('找不到可执行文件') && text.includes('尚未配置有效的执行路径');
      })()`), true);
      check.eq('formatter status pill sits next to plugin name', await page4.evaluate(`(() => { const card = document.querySelector('input[name="formatter_path_ruff"]')?.closest('.plugin-card'); return Boolean(card?.querySelector('.fmt-card-title .plugin-config-state')) && card?.querySelector('details.plugin-config summary .plugin-config-state') === null; })()`), true);
      await page4.evaluate(`(() => {
        const input = document.querySelector('input[name="formatter_path_biome"]');
        const details = input.closest('details.plugin-config');
        if (details) details.open = true;
        input.value = ${JSON.stringify(customBiome)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page4.evaluate(`document.querySelector('button[value="restart"]').click()`);
      await page4.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2000);
      await page4.evaluate(`(() => { const input = document.getElementById('settings-profile-input'); input.value = 'configured-main'; input.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('settings-profile-confirm').click(); })()`);
      await page4.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
      await page4.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
      check.eq('formatter path save invalidates page for restart', await page4.waitFor(`location.search === '?__mirador=settings' && document.body.innerText.includes('设置链接已失效')`, 3000), true);
      await sleep(700);
      check.eq('server answers after formatter path restart', await waitHttp(`${configuredServer.url}/`, 8000), true);
      const saved = await readFile(join(configuredServer.configDir, 'plugins.toml'), 'utf8');
      check.includes('formatter path persisted to plugins.toml', saved, '[formatter_paths]');
      check.includes('configured biome path persisted', saved, `biome = ${JSON.stringify(customBiome)}`);
      await page4.goto(`${configuredServer.url}/data.json`);
      check.eq('configured path outranks PATH probe', await page4.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider`), 'system-biome-json');
      await page4.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('configured path formatter executes instead of PATH', await page4.waitFor(`document.querySelector('.source-format-view code')?.textContent.startsWith('\\n{"name":"mirador","items":[1,2,3]}')`, 5000), true);
      await page4.goto(newSettingsLink(configuredServer));
      check.eq('settings reloads saved formatter path', await page4.waitFor(`document.querySelector('input[name="formatter_path_biome"]')?.value === ${JSON.stringify(customBiome)}`, 3000), true);
      check.eq('configured formatter shows effective state and path', await page4.evaluate(`(() => {
        const card = document.querySelector('input[name="formatter_path_biome"]')?.closest('.plugin-card');
        const text = card?.textContent || '';
        return text.includes('已生效') && text.includes(${JSON.stringify(customBiome)}) && text.includes('设置路径');
      })()`), true);
      await page4.close();
    } finally {
      await configuredServer.stop();
    }

    const fallbackPathServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: `${priorityBin}:${process.env.PATH || ''}` },
      setupConfig: async (configDir) => {
        await writeFile(join(configDir, 'plugins.toml'), '[formatter_paths]\nbiome = "/definitely/missing/biome"\n');
      },
    });
    try {
      const page5 = await browser.openPage();
      await page5.goto(`${fallbackPathServer.url}/data.json`);
      check.eq('missing configured path falls back to PATH tool', await page5.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider`), 'system-biome-json');
      await page5.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('PATH fallback formatter executes', await page5.waitFor(`document.querySelector('.source-format-view code')?.textContent.startsWith('  {"name":"mirador","items":[1,2,3]}')`, 5000), true);
      await page5.close();
    } finally {
      await fallbackPathServer.stop();
    }

    const fallbackBuiltinServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: emptyBinDir },
      setupConfig: async (configDir) => {
        await writeFile(join(configDir, 'plugins.toml'), '[formatter_paths]\nbiome = "/definitely/missing/biome"\nrustfmt = "/definitely/missing/rustfmt"\n');
      },
    });
    try {
      const page6 = await browser.openPage();
      await page6.goto(`${fallbackBuiltinServer.url}/data.json`);
      check.eq('missing path and PATH fall back to builtin prettier', await page6.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider`), 'prettier-json');
      await page6.goto(`${fallbackBuiltinServer.url}/demo.rs`);
      check.eq('no builtin fallback leaves unsupported type without formatter', await page6.evaluate(`document.getElementById('format-toggle') === null`), true);
      check.eq('unsupported type renders no missing-formatter notice', await page6.evaluate(`document.querySelector('.source-format-note, [data-format-unsupported]') === null && !document.body.innerText.includes('无内置格式化器') && !document.body.innerText.includes('shfmt')`), true);
      await page6.goto(newSettingsLink(fallbackBuiltinServer));
      check.eq('enabled formatter with missing path remains ineffective', await page6.waitFor(`document.querySelector('input[name="formatter_path_biome"]')?.closest('.plugin-card')?.textContent.includes('未生效')`, 3000), true);
      await page6.close();
    } finally {
      await fallbackBuiltinServer.stop();
    }

    const fallbackChainServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: failBiomeDir },
    });
    try {
      const page7 = await browser.openPage();
      await page7.goto(`${fallbackChainServer.url}/data.json`);
      check.eq('failing external probe is primary provider', await page7.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider`), 'system-biome-json');
      check.eq('source page exposes fallback candidate list', await page7.evaluate(`(() => { const list = JSON.parse(document.querySelector('.source-wrap')?.dataset.formatCandidates || '[]'); return list.map((item) => item.provider).join(','); })()`), 'system-biome-json,prettier-json');
      await page7.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('external failure falls back to builtin formatter', await page7.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('"name": "mirador"')`, 8000), true);
      check.eq('fallback success does not show failure toast', await page7.evaluate(`document.getElementById('mirador-toast') === null`), true);
      await page7.close();
    } finally {
      await fallbackChainServer.stop();
    }

    const rewriteBin = await mkdtemp(join(tmpdir(), 'mirador-rewritebin-'));
    await writeExecutable(join(rewriteBin, 'biome'), `printf '// rewritten by biome\\n'\n/bin/cat`);
    const rewriteServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: `${rewriteBin}:${process.env.PATH || ''}` },
    });
    try {
      const pageGate = await browser.openPage();
      await pageGate.goto(`${rewriteServer.url}/data.json`);
      check.eq('content-changing system formatter is primary candidate', await pageGate.evaluate(`document.querySelector('.source-wrap')?.dataset.formatProvider`), 'system-biome-json');
      await pageGate.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('content-changing system candidate falls back to builtin formatter', await pageGate.waitFor(`document.querySelector('.source-format-view code')?.textContent.includes('"name": "mirador"')`, 8000), true);
      check.eq('content-changing system output is never shown', await pageGate.evaluate(`!((document.querySelector('.source-format-view code')?.textContent || '').includes('// rewritten by biome'))`), true);
      check.eq('content gate fallback shows no failure toast', await pageGate.evaluate(`document.getElementById('mirador-toast') === null`), true);
      await pageGate.close();
    } finally {
      await rewriteServer.stop();
      await rm(rewriteBin, { recursive: true, force: true });
    }

    const allFailServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: failRustfmtDir },
    });
    try {
      const page8 = await browser.openPage();
      await page8.goto(`${allFailServer.url}/demo.rs`);
      check.eq('unsupported fallback chain candidate list only has external probe', await page8.evaluate(`(() => { const list = JSON.parse(document.querySelector('.source-wrap')?.dataset.formatCandidates || '[]'); return list.map((item) => item.provider).join(','); })()`), 'system-rustfmt');
      await page8.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('all formatter fallbacks failing opens the failure dialog', await page8.waitFor(`document.getElementById('format-failure-dialog')?.open === true && document.getElementById('format-failure-title')?.textContent.includes('格式化未完成')`, 8000), true);
      check.eq('failure dialog explains the reason without raw stderr', await page8.evaluate(`(() => { const dialog = document.getElementById('format-failure-dialog'); const text = dialog.textContent || ''; return text.includes('格式化器没有返回结果') && text.includes('确定') && text.includes('简单格式化') && !text.includes('可以保留原文') && !text.includes('rustfmt exploded'); })()`), true);
      check.eq('failure dialog keeps the original source untouched', await page8.evaluate(`document.querySelector('.source-format-view') === null && document.querySelector('.source-wrap')?.hidden !== true`), true);
      check.eq('failure dialog omits the old settings command and hint', await page8.evaluate(`(() => { const dialog = document.getElementById('format-failure-dialog'); return !dialog.querySelector('[data-format-failure="settings"]') && !dialog.querySelector('.format-failure-hint') && !dialog.querySelector('.format-failure-command'); })()`), true);
      await page8.evaluate(`document.getElementById('format-failure-dialog').querySelector('[data-format-failure="keep"]').click()`);
      check.eq('failure dialog closes on keep', await page8.waitFor(`document.getElementById('format-failure-dialog') === null`, 1500), true);
      check.eq('all formatter fallbacks failing leaves original source visible', await page8.evaluate(`document.querySelector('.source-format-view') === null && document.querySelector('.source-wrap')?.hidden !== true`), true);
      check.eq('failed formatter keeps no missing-formatter notice', await page8.evaluate(`document.querySelector('.source-format-note, [data-format-unsupported]') === null && !document.body.innerText.includes('无内置格式化器')`), true);
      await page8.evaluate(`document.getElementById('format-toggle').click()`);
      check.eq('failure dialog offers and applies conservative layout', await page8.waitFor(`document.getElementById('format-failure-dialog')?.open === true && !!document.querySelector('[data-format-failure="conservative"]')`, 8000), true);
      await page8.evaluate(`document.querySelector('[data-format-failure="conservative"]').click()`);
      check.eq('conservative layout action renders a formatted view', await page8.waitFor(`document.body.dataset.sourceFormatted === '1' && document.querySelector('.source-format-view') !== null`, 3000), true);
      await page8.close();
    } finally {
      await allFailServer.stop();
    }

    const uploadConfigDir = await realpath(await mkdtemp(join(tmpdir(), 'mirador-uploadtool-')));
    const uploadServer = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: emptyBinDir },
      configDir: uploadConfigDir,
    });
    try {
      const uploadSession = await openSettingsLink(newSettingsLink(uploadServer));
      check.eq('upload tool settings session opens', uploadSession.status, 303);
      const uploadSettings = await fetchText(`${uploadServer.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: uploadSession.cookie } });
      const uploadToken = (/name="csrf" value="([^"]+)"/.exec(uploadSettings.text) || [])[1] || '';
      const uploadRevision = (/name="plugins_revision" value="([^"]*)"/.exec(uploadSettings.text) || [])[1] || '';
      const uploadForm = new FormData();
      for (const [key, value] of Object.entries({
        csrf: uploadToken, host: '127.0.0.1', port: String(uploadServer.port),
        html_port: '', root: uploadServer.root, profile_name: 'upload-main', max_preview: '20M',
        export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
        security_level: '0', trusted: 'on', format_paths_form: '1', plugins_revision: uploadRevision,
      })) uploadForm.append(key, value);
      uploadForm.append('formatter_file_biome', new Blob([`#!/bin/sh\n/bin/cat >/dev/null\nprintf '{"name": "mirador", "items": [1, 2, 3]}\\n'\n`], { type: 'application/octet-stream' }), 'biome');
      const uploadSave = await fetch(`${uploadServer.settingsUrl}/settings?__mirador=settings`, {
        method: 'POST',
        headers: { cookie: uploadSession.cookie },
        body: uploadForm,
        redirect: 'manual',
      });
      check.eq('settings uploads formatter executable and restarts', uploadSave.status, 303);
      await sleep(700);
      check.eq('server answers after formatter upload restart', await waitHttp(`${uploadServer.url}/`, 8000), true);
      const toolFiles = await readdir(join(uploadConfigDir, 'tools'));
      const toolFile = toolFiles.find((name) => name.startsWith('biome-'));
      check.eq('uploaded tool saved under global tools dir with content hash', Boolean(toolFile), true);
      const uploadedTool = await readFile(join(uploadConfigDir, 'tools', toolFile), 'utf8');
      check.includes('uploaded tool content saved', uploadedTool, 'mirador');
      const uploadedConfig = await readFile(join(uploadConfigDir, 'plugins.toml'), 'utf8');
      check.includes('uploaded tool path persisted to plugins.toml', uploadedConfig, join(uploadConfigDir, 'tools', toolFile));
      const uploadedPage = await fetchText(`${uploadServer.url}/data.json`);
      check.includes('uploaded tool becomes active formatter provider', uploadedPage.text, 'data-format-provider="system-biome-json"');
    } finally {
      await uploadServer.stop();
      await rm(uploadConfigDir, { recursive: true, force: true });
    }

    const sharedConfigDir = await mkdtemp(join(tmpdir(), 'mirador-unitplugins-'));
    const unitADir = join(sharedConfigDir, 'instances', 'unit-a');
    await mkdir(unitADir, { recursive: true });
    await writeFile(join(unitADir, 'settings.toml'), '[plugins]\nformat-prettier = false\n');
    const sharedA = await startServer({
      root: join(FIXTURES, 'plugins/root'),
      mode: 'trusted',
      env: { PATH: emptyBinDir },
      configDir: sharedConfigDir,
      extraArgs: ['--profile', 'unit-a'],
    });
    try {
      const sharedB = await startServer({
        root: join(FIXTURES, 'plugins/root'),
        mode: 'trusted',
        env: { PATH: emptyBinDir },
        configDir: sharedConfigDir,
        extraArgs: ['--profile', 'unit-b'],
      });
      try {
        const pageA = await fetchText(`${sharedA.url}/data.json`);
        const pageB = await fetchText(`${sharedB.url}/data.json`);
        check.eq('unit plugin toggle disables formatter only in that unit', pageA.text.includes('data-format-provider'), false);
        check.eq('other unit keeps the formatter plugin enabled', pageB.text.includes('data-format-provider'), true);
      } finally {
        await sharedB.stop();
      }
    } finally {
      await sharedA.stop();
      await rm(sharedConfigDir, { recursive: true, force: true });
    }
  } finally {
    await browser.close().catch(() => {});
    await rm(binDir, { recursive: true, force: true });
    await rm(priorityBin, { recursive: true, force: true });
    await rm(customBinDir, { recursive: true, force: true });
    await rm(emptyBinDir, { recursive: true, force: true });
    await rm(failBiomeDir, { recursive: true, force: true });
    await rm(failRustfmtDir, { recursive: true, force: true });
  }
}
