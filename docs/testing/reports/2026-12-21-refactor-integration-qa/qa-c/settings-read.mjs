// QA-C settings page read-only interactions (link, instance info, plugins, validation, copy).
import { FIXTURES, startServer, launchBrowser, fetchText, sleep, newSettingsLink, openSettingsLink } from '../tests/features/harness.mjs';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQa, withUi, summarize, logLine } from './lib.mjs';

const qa = createQa('settings-read');
const dir = await mkdtemp(join(tmpdir(), 'mirador-qa-c-read-'));
const root = join(dir, 'root');
await cp(join(FIXTURES, 'settings/root'), root, { recursive: true });
const realRoot = await realpath(root);

let server;
let browser;
let mainPage;
let settingsPage;
let ui;

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

try {
  server = await startServer({ root, mode: 'trusted' });
  browser = await launchBrowser();

  /* ============================================================ */
  /* INST-01 / INST-02: topbar instance info button (ephemeral)   */
  /* ============================================================ */
  await qa.step('INST-01', '实例信息', '首页真实点击顶栏 info 实例信息按钮', '浮层打开并显示「临时实例」、Profile「无（仅内存配置）」、运行码；不泄露根目录/配置绝对路径', async () => {
    mainPage = await browser.openPage();
    const mui = withUi(mainPage);
    await mui.viewport(1440, 1000);
    await mainPage.goto(`${server.url}/`);
    await mainPage.waitFor(`document.getElementById('instance-toggle') !== null`, 3000);
    await mui.click('#instance-toggle');
    await mainPage.waitFor(`document.getElementById('instance-pop')?.hidden === false`, 1500);
    const info = await mui.js(`(() => {
      const pop = document.getElementById('instance-pop');
      const btn = document.getElementById('instance-toggle');
      const text = pop.innerText;
      return {
        open: !pop.hidden,
        expanded: btn.getAttribute('aria-expanded'),
        text,
        kind: pop.dataset.instanceKind,
        code: pop.dataset.instanceCode,
        ariaLabel: pop.getAttribute('aria-label'),
        role: pop.getAttribute('role'),
        pathLeak: text.includes(${JSON.stringify(realRoot)}) || text.includes(${JSON.stringify(server.root)}) || text.includes(${JSON.stringify(server.configDir)}),
      };
    })()`);
    const shot = await mui.screenshot('01-instance-popover-ephemeral.png');
    const ok = info.open && info.expanded === 'true' && info.kind === 'ephemeral' && info.code === server.runtimeCode
      && info.role === 'dialog' && info.ariaLabel === '实例信息'
      && info.text.includes('临时实例') && info.text.includes('无（仅内存配置）') && info.text.includes(server.runtimeCode)
      && !info.pathLeak;
    return {
      ok,
      actual: `open=${info.open} expanded=${info.expanded} kind=${info.kind} code=${info.code} pathLeak=${info.pathLeak}；text=${norm(info.text).slice(0, 240)}`,
      evidence: [shot],
    };
  });

  await qa.step('INST-02', '实例信息', '依次真实点击外观按钮、实例信息按钮、Esc、外部点击', '外观浮层与实例浮层互斥；Esc 与外部点击均能关闭实例浮层', async () => {
    const mui = withUi(mainPage);
    // instance popover is open from INST-01; opening appearance must close it.
    await mui.click('#appearance-toggle');
    const s1 = await mui.js(`({ appearanceOpen: document.getElementById('appearance-pop').hidden === false, instanceOpen: document.getElementById('instance-pop').hidden === false })`);
    await mui.click('#instance-toggle');
    const s2 = await mui.js(`({ appearanceOpen: document.getElementById('appearance-pop').hidden === false, instanceOpen: document.getElementById('instance-pop').hidden === false, expanded: document.getElementById('instance-toggle').getAttribute('aria-expanded') })`);
    await mui.pressKey('Escape');
    await sleep(150);
    const s3 = await mui.js(`({ appearanceOpen: document.getElementById('appearance-pop').hidden === false, instanceOpen: document.getElementById('instance-pop').hidden === false, expanded: document.getElementById('instance-toggle').getAttribute('aria-expanded') })`);
    await mui.click('#instance-toggle');
    await mui.clickAt(720, 620);
    await sleep(150);
    const s4 = await mui.js(`({ instanceOpen: document.getElementById('instance-pop').hidden === false, expanded: document.getElementById('instance-toggle').getAttribute('aria-expanded') })`);
    const shot = await mui.screenshot('02-instance-closed.png');
    const ok = !s1.instanceOpen && s2.instanceOpen && !s2.appearanceOpen && s2.expanded === 'true'
      && !s3.instanceOpen && s3.expanded === 'false' && !s4.instanceOpen && s4.expanded === 'false';
    return { ok, actual: `开外观后 instance=${s1.instanceOpen}; 开实例后 appearance=${s2.appearanceOpen} instance=${s2.instanceOpen}; Esc 后 instance=${s3.instanceOpen}; 外部点击后 instance=${s4.instanceOpen}`, evidence: [shot] };
  });
  await mainPage.close();
  mainPage = null;

  /* ============================================================ */
  /* LINK-01 .. LINK-05: one-time settings link and origin scope  */
  /* ============================================================ */
  const firstLink = newSettingsLink(server);
  let currentLink = firstLink;

  await qa.step('LINK-01', '设置页一次性链接', '浏览器打开 settings-link 输出的链接', '303 落到干净 /settings?__mirador=settings；独立设置 origin；无站点顶栏/导航/搜索；仅挂 settings 岛', async () => {
    settingsPage = await browser.openPage();
    ui = withUi(settingsPage);
    await ui.viewport(1440, 1000);
    await ui.grantClipboard(server.settingsUrl);
    await settingsPage.goto(firstLink);
    await settingsPage.waitFor(`document.getElementById('settings-page') !== null`, 4000);
    const info = await ui.js(`(() => ({
      href: location.href,
      origin: location.origin,
      pathname: location.pathname,
      search: location.search,
      title: document.title,
      h1: document.querySelector('h1')?.textContent,
      islands: document.body.dataset.islands,
      topbar: Boolean(document.querySelector('.topbar')),
      nav: Boolean(document.querySelector('#nav-panel')),
      searchPop: Boolean(document.querySelector('#search-pop')),
      form: Boolean(document.querySelector('form.settings-form')),
    }))()`);
    const shot = await ui.screenshot('03-settings-landed.png');
    const ok = info.origin === server.settingsUrl && info.pathname === '/settings' && info.search === '?__mirador=settings'
      && info.h1 === '设置' && info.islands === 'settings' && info.form
      && !info.topbar && !info.nav && !info.searchPop && info.title === '设置 · mirador';
    return { ok, actual: `origin=${info.origin}（设置 origin=${server.settingsUrl}） pathname=${info.pathname} search=${info.search} h1=${info.h1} islands=${info.islands} topbar=${info.topbar} nav=${info.nav} search=${info.searchPop} title=${info.title}`, evidence: [shot] };
  });

  await qa.step('LINK-02', '设置页一次性链接', '查看临时实例设置页的配置摘要横幅', '横幅显示「临时实例」、运行码、内存来源、plugins.toml/trust.toml；根目录只在表单只读字段出现；无 profile 目录复制口', async () => {
    await ui.js(`window.scrollTo(0, 0)`);
    await sleep(200);
    const info = await ui.js(`(() => {
      const banner = document.getElementById('settings-config-banner');
      const text = banner.innerText;
      return {
        text,
        bannerHasRoot: text.includes(${JSON.stringify(realRoot)}) || text.includes(${JSON.stringify(server.root)}),
        pageHasRoot: document.body.innerText.includes(${JSON.stringify(realRoot)}) || document.body.innerText.includes(${JSON.stringify(server.root)}),
        rootValue: document.querySelector('input[name="root"]')?.value || '',
        rootReadonly: document.querySelector('input[name="root"]')?.readOnly === true,
        hasConfigPath: Boolean(document.getElementById('settings-config-path')),
        copyButtons: Array.from(document.querySelectorAll('[data-copy-config]')).map((b) => b.getAttribute('data-copy-config')),
        status: document.getElementById('settings-profile-baseline')?.value || '',
      };
    })()`);
    const shot = await ui.screenshot('04-settings-banner.png');
    const rootInReadonly = info.rootValue.includes(realRoot) || info.rootValue.includes(server.root);
    const ok = info.text.includes('临时实例') && info.text.includes(server.runtimeCode)
      && info.text.includes('内存') && info.text.includes('配置文件') && info.text.includes('plugins.toml') && info.text.includes('trust.toml')
      && !info.bannerHasRoot && rootInReadonly && info.rootReadonly && !info.hasConfigPath
      && info.copyButtons.includes('#settings-plugins-path') && info.copyButtons.includes('#settings-trust-path')
      && !info.copyButtons.includes('#settings-config-path');
    return { ok, actual: `banner=${norm(info.text).slice(0, 320)}；banner含root=${info.bannerHasRoot} 只读root输入框含root=${rootInReadonly} configPath复制口=${info.hasConfigPath} copyBtns=${info.copyButtons.join(',')}`, evidence: [shot] };
  });

  await qa.step('LINK-03', '设置页一次性链接', '同一链接在新标签页再次打开，并刷新原标签页', '有效期内链接可重复打开；新标签页进入设置页；刷新后原会话仍有效（非一次性消费）', async () => {
    const second = await browser.openPage();
    try {
      const sui = withUi(second);
      await sui.viewport(1440, 1000);
      await second.goto(firstLink);
      await second.waitFor(`document.getElementById('settings-page') !== null`, 4000);
      const secondInfo = await sui.js(`({ h1: document.querySelector('h1')?.textContent, origin: location.origin, code: document.getElementById('settings-profile-baseline')?.value ? 'baseline' : 'none' })`);
      await settingsPage.reload();
      await settingsPage.waitFor(`document.getElementById('settings-page') !== null`, 4000);
      const firstAfterReload = await ui.js(`({ h1: document.querySelector('h1')?.textContent, origin: location.origin, form: Boolean(document.querySelector('form.settings-form')) })`);
      const shot = await sui.screenshot('05-settings-second-tab.png');
      const ok = secondInfo.h1 === '设置' && secondInfo.origin === server.settingsUrl && firstAfterReload.h1 === '设置' && firstAfterReload.form;
      return { ok, actual: `第二标签 h1=${secondInfo.h1} originOK=${secondInfo.origin === server.settingsUrl}；原标签刷新后 h1=${firstAfterReload.h1} form=${firstAfterReload.form}`, evidence: [shot] };
    } finally {
      await second.close();
    }
  });

  await qa.step('LINK-04', '设置页一次性链接', '浏览器打开带篡改 access 的设置链接', '展示带样式的失效提示页（设置链接无效或已过期 + settings-link 指引），不含设置表单', async () => {
    const bad = await browser.openPage();
    try {
      const bui = withUi(bad);
      await bui.viewport(1440, 1000);
      await bad.goto(`${server.settingsUrl}/settings?__mirador=settings&access=qa-c-deadbeef`);
      await sleep(250);
      const info = await bui.js(`({
        text: document.body.innerText,
        ended: Boolean(document.querySelector('.settings-ended-message')),
        form: Boolean(document.querySelector('form.settings-form')),
        h1: document.querySelector('h1')?.textContent,
      })`);
      const shot = await bui.screenshot('06-invalid-link-page.png');
      const ok = info.ended && info.text.includes('设置链接无效或已过期') && info.text.includes('settings-link') && !info.form && info.h1 === '设置';
      return { ok, actual: `ended=${info.ended} form=${info.form} h1=${info.h1}；text=${norm(info.text).slice(0, 220)}`, evidence: [shot] };
    } finally {
      await bad.close();
    }
  });

  await qa.step('LINK-05', '设置页一次性链接', 'HTTP 检查主 origin、设置 origin 与无会话访问的边界', '主 origin /settings 404；设置 origin 不暴露 root 文件；无标记设置路径 404；无 cookie 直接访问显示会话失效页 404', async () => {
    const mainSettings = await fetchText(`${server.url}/settings?__mirador=settings`);
    const settingsRoot = await fetch(`${server.settingsUrl}/small.txt`);
    const settingsUnmarked = await fetch(`${server.settingsUrl}/settings`);
    const cleanNoCookie = await fetchText(`${server.settingsUrl}/settings?__mirador=settings`);
    const actual = `mainOrigin=${mainSettings.status}; settingsOriginRootFile=${settingsRoot.status}; settingsUnmarked=${settingsUnmarked.status}; cleanNoCookie=${cleanNoCookie.status} hasExpired=${cleanNoCookie.text.includes('设置会话已失效或服务已重启')} hasHint=${cleanNoCookie.text.includes('settings-link')}`;
    const ok = mainSettings.status === 404 && settingsRoot.status === 404 && settingsUnmarked.status === 404
      && cleanNoCookie.status === 404 && cleanNoCookie.text.includes('设置会话已失效或服务已重启') && cleanNoCookie.text.includes('settings-link');
    await logLine('settings-read-notes.txt', `LINK-05: ${actual}`);
    return { ok, actual };
  });

  /* ============================================================ */
  /* C-01: current copy feedback behavior on settings page        */
  /* ============================================================ */
  await qa.step('C-01', '设置页复制反馈', '真实点击横幅 plugins.toml 的复制图标，等待提示消失', '剪贴板得到横幅显示的路径；出现「已复制路径」toast（role=status，约 2.4s 自动消失）；按钮外观/aria-label 无「已复制」状态变化', async () => {
    await ui.js(`window.scrollTo(0, 0)`);
    await sleep(250);
    const before = await ui.js(`(() => {
      const btn = document.querySelector('[data-copy-config="#settings-plugins-path"]');
      return { aria: btn.getAttribute('aria-label'), cls: btn.className, html: btn.innerHTML, text: btn.textContent.trim(), path: document.getElementById('settings-plugins-path')?.textContent.trim() };
    })()`);
    await ui.click('[data-copy-config="#settings-plugins-path"]');
    await sleep(250);
    const after = await ui.js(`(() => {
      const btn = document.querySelector('[data-copy-config="#settings-plugins-path"]');
      const toast = document.getElementById('mirador-toast');
      return {
        aria: btn.getAttribute('aria-label'), cls: btn.className, html: btn.innerHTML, text: btn.textContent.trim(),
        toast: toast?.textContent || '', role: toast?.getAttribute('role') || '', live: toast?.getAttribute('aria-live') || '',
        toastPresent: Boolean(toast),
      };
    })()`);
    const clip = await ui.readClipboard();
    const shot = await ui.screenshot('07-copy-toast.png');
    await sleep(2700);
    const gone = await ui.js(`document.getElementById('mirador-toast') === null`);
    const ok = clip === before.path && after.toast === '已复制路径' && after.role === 'status' && after.live === 'polite'
      && after.aria === before.aria && after.cls === before.cls && after.html === before.html && after.text === before.text && gone;
    return {
      ok,
      actual: `剪贴板=${clip === before.path ? '与路径一致' : JSON.stringify(clip)} path=${before.path}；toast=「${after.toast}」 role=${after.role} live=${after.live}；按钮 aria/class/html 未变=${after.aria === before.aria && after.cls === before.cls && after.html === before.html}；2.7s 后 toast 消失=${gone}`,
      evidence: [shot],
      note: '当前 copy 反馈只有 toast，无按钮内联成功态；toast 2.4s 自动移除。',
    };
  });

  /* ============================================================ */
  /* PLG-01 .. PLG-06: plugin cards, dependencies, help tips       */
  /* ============================================================ */
  await qa.step('PLG-01', '插件卡片', '真实点击「插件与能力」摘要展开分组', '分组默认折叠，点击后展开；含 核心能力 7 项 / 内容与预览 8 项 / 格式化器 11 项；核心卡片只读「始终启用」无开关', async () => {
    await ui.js(`(() => {
      const groups = Array.from(document.querySelectorAll('details.settings-group'));
      const names = [['group-service', '服务'], ['group-content', '内容与预览'], ['group-export', '导出'], ['group-tls', 'TLS 与诊断']];
      for (const [qaName, needle] of names) {
        const g = groups.find((d) => (d.querySelector('.settings-summary-title')?.textContent || '').includes(needle));
        if (g) g.setAttribute('data-qa', qaName);
      }
      document.getElementById('settings-plugins')?.setAttribute('data-qa', 'group-plugins');
    })()`);
    const beforeOpen = await ui.js(`document.getElementById('settings-plugins')?.open`);
    await ui.click('[data-qa="group-plugins"] > summary');
    await settingsPage.waitFor(`document.getElementById('settings-plugins')?.open === true`, 1500);
    const info = await ui.js(`(() => {
      const groups = Array.from(document.querySelectorAll('#settings-plugins details.plugin-group'));
      return {
        open: document.getElementById('settings-plugins').open,
        summaries: groups.map((g) => (g.querySelector('summary')?.innerText || '').replace(/\\s+/g, ' ').trim()),
        cards: document.querySelectorAll('#settings-plugins .plugin-card').length,
        coreCards: document.querySelectorAll('#settings-plugins .plugin-card.is-core').length,
        coreLocked: Array.from(document.querySelectorAll('#settings-plugins .plugin-card.is-core')).every((c) => c.textContent.includes('始终启用') && !c.querySelector('input[type=checkbox]')),
        nonCoreToggles: document.querySelectorAll('#settings-plugins .plugin-card:not(.is-core) input[type=checkbox]').length,
      };
    })()`);
    await ui.js(`document.getElementById('settings-plugins').scrollIntoView({ block: 'start' })`);
    await sleep(250);
    const shot = await ui.screenshot('10-plugins-overview.png');
    const ok = beforeOpen === false && info.open === true && info.summaries.length === 3
      && /核心能力\s*7\s*项/.test(info.summaries[0]) && /内容与预览\s*8\s*项/.test(info.summaries[1]) && /格式化器\s*11\s*项/.test(info.summaries[2])
      && info.cards === 26 && info.coreCards === 7 && info.coreLocked && info.nonCoreToggles === 19;
    return { ok, actual: `展开前 open=${beforeOpen}; 分组=${info.summaries.join(' | ')}; cards=${info.cards} core=${info.coreCards} coreLocked=${info.coreLocked} toggles=${info.nonCoreToggles}`, evidence: [shot] };
  });

  await qa.step('PLG-02', '插件卡片', '真实点击「内容与预览」插件子分组，检查依赖芯片', '8 张扩展卡片；ext-highlight 依赖「源码查看 (ext-source)」；ext-export 依赖 Markdown 渲染 + HTML 文件处理；依赖行带 info 帮助入口', async () => {
    await ui.clickText('#settings-plugins details.plugin-group > summary', '内容与预览');
    await sleep(250);
    const info = await ui.js(`(() => {
      const groups = Array.from(document.querySelectorAll('#settings-plugins details.plugin-group'));
      const g = groups.find((x) => (x.querySelector('summary')?.innerText || '').includes('内容与预览'));
      const card = (id) => Array.from(g.querySelectorAll('.plugin-card')).find((c) => c.querySelector('.plugin-id')?.textContent?.trim() === id);
      const deps = (id) => {
        const c = card(id);
        if (!c) return null;
        const d = c.querySelector('.plugin-deps');
        return {
          text: d ? d.innerText.replace(/\\s+/g, ' ').trim() : '',
          chips: d ? Array.from(d.querySelectorAll('.plugin-dep')).map((n) => n.innerText.replace(/\\s+/g, ' ').trim()) : [],
          help: Boolean(d?.querySelector('.settings-help[data-tip]')),
          helpTip: d?.querySelector('.settings-help')?.getAttribute('data-tip') || '',
        };
      };
      return { open: g.open, cards: g.querySelectorAll('.plugin-card').length, highlight: deps('ext-highlight'), exp: deps('ext-export'), plain: deps('ext-markdown') };
    })()`);
    await ui.js(`(() => { const c = Array.from(document.querySelectorAll('.plugin-card')).find((x) => x.querySelector('.plugin-id')?.textContent?.trim() === 'ext-highlight'); c?.scrollIntoView({ block: 'center' }); })()`);
    await sleep(250);
    const shot = await ui.screenshot('11-plugin-deps.png');
    const h = info.highlight || {};
    const e = info.exp || {};
    const ok = info.open && info.cards === 8
      && (h.chips || []).some((c) => c.includes('源码查看') && c.includes('ext-source'))
      && h.help && String(h.helpTip).includes('源码查看 (ext-source)')
      && (e.chips || []).some((c) => c.includes('Markdown 渲染') && c.includes('ext-markdown'))
      && (e.chips || []).some((c) => c.includes('HTML 文件处理') && c.includes('ext-html'))
      && e.help && info.plain && (info.plain.chips || []).length === 0;
    return { ok, actual: `open=${info.open} cards=${info.cards}；ext-highlight deps=「${h.text}」；ext-export deps=「${e.text}」；无依赖卡片 deps 为空=${info.plain && info.plain.chips.length === 0}`, evidence: [shot] };
  });

  await qa.step('PLG-03', '插件卡片', '真实点击「格式化器」子分组，检查未探测工具的卡片状态与说明', '未探测到的 biome 卡片显示未生效/不可用原因且可展开「可执行文件路径」；Prettier 卡片显示已生效并有说明气泡', async () => {
    await ui.clickText('#settings-plugins details.plugin-group > summary', '格式化器');
    await sleep(300);
    const info = await ui.js(`(() => {
      const g = Array.from(document.querySelectorAll('#settings-plugins details.plugin-group')).find((x) => (x.querySelector('summary')?.innerText || '').includes('格式化器'));
      const card = (id) => g.querySelector('.plugin-card[data-plugin-id="' + id + '"]');
      const biome = card('format-system-biome');
      const prettier = card('format-prettier');
      return {
        open: g.open,
        cards: g.querySelectorAll('.plugin-card').length,
        biome: biome ? {
          state: biome.querySelector('.plugin-config-state')?.textContent?.trim(),
          alert: (biome.querySelector('.fmt-card-alert')?.innerText || '').replace(/\\s+/g, ' ').trim(),
          configSummary: (biome.querySelector('.plugin-config summary')?.innerText || '').replace(/\\s+/g, ' ').trim(),
          hasConfig: Boolean(biome.querySelector('.plugin-config')),
          hasPathInput: Boolean(biome.querySelector('input[name="formatter_path_biome"]')),
        } : null,
        prettier: prettier ? {
          state: prettier.querySelector('.plugin-config-state')?.textContent?.trim(),
          infoTip: prettier.querySelector('.fmt-card-info')?.getAttribute('data-tip') || '',
        } : null,
      };
    })()`);
    await ui.js(`(() => { const c = document.querySelector('.plugin-card[data-plugin-id="format-system-biome"]'); c?.scrollIntoView({ block: 'center' }); })()`);
    await sleep(250);
    const shot = await ui.screenshot('12-formatter-cards.png');
    const b = info.biome || {};
    const ok = info.open && info.cards === 11 && b.state === '未生效' && !!b.alert
      && b.hasConfig && b.hasPathInput && (b.configSummary || '').includes('可执行文件路径')
      && info.prettier && info.prettier.state === '已生效' && String(info.prettier.infoTip).includes('处理前端');
    return { ok, actual: `open=${info.open} cards=${info.cards}；biome state=${b.state} alert=「${b.alert}」 config=「${b.configSummary}」 pathInput=${b.hasPathInput}；prettier state=${info.prettier?.state} infoTip=${String(info.prettier?.infoTip).slice(0, 46)}…`, evidence: [shot] };
  });

  await qa.step('PLG-04', '帮助气泡', '真实 hover 依赖 info → 指针移入气泡 → 鼠标拖选文本 → Cmd+C → 读剪贴板 → 移出', 'hover 打开可选择 DOM 气泡；指针移入保持打开；可拖选全文并 Cmd+C 复制；Esc 关闭；纯 hover 移出后自动关闭（拖选后宿主获焦点时保持打开）', async () => {
    await ui.js(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((c) => c.querySelector('.plugin-id')?.textContent?.trim() === 'ext-highlight');
      const help = card.querySelector('.plugin-deps .settings-help');
      help.setAttribute('data-qa', 'dep-help');
      help.scrollIntoView({ block: 'center' });
    })()`);
    await sleep(300);
    const helper = '[data-qa="dep-help"]';
    const r = await ui.rectOf(helper, { scroll: false });
    await ui.mouseMoved(r.x - 8, r.y - 4);
    await ui.mouseMoved(r.x, r.y);
    await sleep(280);
    const opened = await ui.js(`(() => {
      const h = document.querySelector('[data-qa="dep-help"]');
      const t = h.querySelector('.help-tip');
      const s = getComputedStyle(t);
      return { open: h.classList.contains('is-open'), vis: s.visibility, opacity: s.opacity, text: t.textContent, aria: h.getAttribute('aria-describedby') === t.id, role: t.getAttribute('role'), tipId: t.id };
    })()`);
    const shot = await ui.screenshot('13-dep-tooltip.png');
    const tipRect = await ui.rectOf(`${helper} .help-tip`, { scroll: false });
    await ui.mouseMoved(tipRect.x - 10, tipRect.y - 4);
    await ui.mouseMoved(tipRect.x, tipRect.y);
    await sleep(320);
    const afterEnter = await ui.js(`document.querySelector('[data-qa="dep-help"]').classList.contains('is-open')`);
    const selected = await ui.dragSelect(`${helper} .help-tip`, { start: [0.025, 0.16], end: [0.97, 0.86] });
    // Cmd+C via CDP editing command so headless Chrome performs the real copy accelerator.
    await settingsPage.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 4, commands: ['copy'] });
    await settingsPage.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 4 });
    await sleep(250);
    const clip = await ui.readClipboard();
    const focusAfterDrag = await ui.js(`(() => { const h = document.querySelector('[data-qa="dep-help"]'); return { active: document.activeElement?.className || '', hostFocused: h.contains(document.activeElement) }; })()`);
    await ui.mouseMoved(20, 560);
    await sleep(350);
    const afterAway = await ui.js(`document.querySelector('[data-qa="dep-help"]').classList.contains('is-open')`);
    await ui.pressKey('Escape');
    await sleep(200);
    const afterEsc = await ui.js(`document.querySelector('[data-qa="dep-help"]').classList.contains('is-open')`);
    // Drop the drag-induced focus on the host, then hover again and move away: pure hover tooltip closes.
    await ui.js(`document.activeElement?.blur?.()`);
    await sleep(120);
    await ui.mouseMoved(r.x, r.y);
    await sleep(280);
    const reopened = await ui.js(`document.querySelector('[data-qa="dep-help"]').classList.contains('is-open')`);
    await ui.mouseMoved(20, 560);
    await sleep(380);
    const closedByMove = await ui.js(`document.querySelector('[data-qa="dep-help"]').classList.contains('is-open') === false`);
    const sameSelection = norm(selected) === norm(opened.text) && norm(selected).length > 30;
    const sameClip = norm(clip) === norm(selected);
    const ok = opened.open && opened.vis === 'visible' && Number(opened.opacity) > 0.9 && opened.role === 'tooltip' && opened.aria
      && String(opened.text).includes('源码查看 (ext-source)') && String(opened.text).includes('缺少依赖')
      && afterEnter && sameSelection && sameClip && afterEsc === false && reopened && closedByMove;
    return {
      ok,
      status: ok ? 'pass' : 'fail',
      actual: `hover open=${opened.open} visibility=${opened.vis} opacity=${opened.opacity} aria=${opened.aria} role=${opened.role}；移入后仍开=${afterEnter}；拖选长度=${selected.length} 与气泡全文一致=${sameSelection}；Cmd+C 剪贴板与选区一致=${sameClip}；拖选后宿主获焦点=${focusAfterDrag.hostFocused} active=「${focusAfterDrag.active}」；焦点未移时移开鼠标仍开=${afterAway}；Esc 后关闭=${afterEsc === false}；纯 hover 移出后关闭=${closedByMove}；选中片段=「${norm(selected).slice(0, 90)}…」`,
      evidence: [shot],
      note: '当前行为：真实拖选文本会使气泡宿主获得焦点；焦点仍在宿主时移开鼠标不自动关闭（设计上 focusin 打开、focus 在宿主内不隐藏），Esc 或点击外部后关闭；纯 hover 移出会自动关闭。',
    };
  });

  await qa.step('PLG-05', '帮助气泡', '真实 hover Prettier 卡片 info 气泡并按下 Esc', '气泡显示格式化器说明；Esc 仅关闭气泡，不破坏页面', async () => {
    await ui.js(`(() => {
      const card = document.querySelector('.plugin-card[data-plugin-id="format-prettier"]');
      const info = card.querySelector('.fmt-card-info');
      info.setAttribute('data-qa', 'fmt-help');
      info.scrollIntoView({ block: 'center' });
    })()`);
    await sleep(300);
    const r = await ui.rectOf('[data-qa="fmt-help"]', { scroll: false });
    await ui.mouseMoved(r.x - 8, r.y - 4);
    await ui.mouseMoved(r.x, r.y);
    await sleep(280);
    const opened = await ui.js(`(() => {
      const h = document.querySelector('[data-qa="fmt-help"]');
      const t = h.querySelector('.help-tip');
      const s = getComputedStyle(t);
      return { open: h.classList.contains('is-open'), vis: s.visibility, text: t?.textContent || '' };
    })()`);
    const shot = await ui.screenshot('14-fmt-tooltip.png');
    await ui.pressKey('Escape');
    await sleep(200);
    const afterEsc = await ui.js(`(() => { const h = document.querySelector('[data-qa="fmt-help"]'); const g = document.querySelector('.plugin-card[data-plugin-id="format-prettier"]'); return { open: h.classList.contains('is-open'), stillOnPage: Boolean(g), groupOpen: g?.closest('details.plugin-group')?.open === true }; })()`);
    const ok = opened.open && String(opened.text).includes('处理前端') && !afterEsc.open && afterEsc.stillOnPage && afterEsc.groupOpen;
    return { ok, actual: `open=${opened.open} vis=${opened.vis} text=「${norm(opened.text).slice(0, 80)}…」；Esc 后 open=${afterEsc.open} 卡片仍在=${afterEsc.stillOnPage} 分组仍展开=${afterEsc.groupOpen}`, evidence: [shot] };
  });

  await qa.step('PLG-06', '插件卡片', '真实点击 ext-highlight 的插件开关两次', '点击后 checkbox 取消、插件组摘要出现「已修改 1 项」；再次点击恢复并清除脏标记（当前非格式化器开关标签固定为「启用」）', async () => {
    await ui.js(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((c) => c.querySelector('.plugin-id')?.textContent?.trim() === 'ext-highlight');
      card.querySelector('.plugin-toggle').setAttribute('data-qa', 'highlight-toggle');
      card.scrollIntoView({ block: 'center' });
    })()`);
    await sleep(280);
    await ui.click('[data-qa="highlight-toggle"]');
    await sleep(250);
    const off = await ui.js(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((c) => c.querySelector('.plugin-id')?.textContent?.trim() === 'ext-highlight');
      return {
        checked: document.querySelector('input[name="plugin:ext-highlight"]').checked,
        label: card.querySelector('.plugin-toggle-label')?.textContent?.trim(),
        dirty: document.querySelector('#settings-plugins .settings-summary-flag.is-dirty')?.textContent?.trim() || '',
      };
    })()`);
    const shot = await ui.screenshot('15-plugin-toggle-dirty.png');
    await ui.click('[data-qa="highlight-toggle"]');
    await sleep(250);
    const on = await ui.js(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((c) => c.querySelector('.plugin-id')?.textContent?.trim() === 'ext-highlight');
      return { checked: document.querySelector('input[name="plugin:ext-highlight"]').checked, label: card.querySelector('.plugin-toggle-label')?.textContent?.trim(), dirty: document.querySelector('#settings-plugins .settings-summary-flag.is-dirty')?.textContent?.trim() || '' };
    })()`);
    // Non-formatter plugin switches keep the static label 「启用」; checked state is the source of truth.
    const ok = off.checked === false && off.label === '启用' && off.dirty === '已修改 1 项' && on.checked === true && on.label === '启用' && on.dirty === '';
    return { ok, actual: `关闭后 checked=${off.checked} label=「${off.label}」（非格式化器开关标签固定「启用」） dirty=「${off.dirty}」；恢复后 checked=${on.checked} label=「${on.label}」 dirty=「${on.dirty}」`, evidence: [shot], note: '当前行为：非格式化器插件的开关标签固定为「启用」，由滑块/checkbox 表达开关状态。' };
  });

  /* ============================================================ */
  /* F-01 .. F-04: client-side validation on real typing          */
  /* ============================================================ */
  const origPort = await ui.js(`document.querySelector('input[name="port"]').value`);

  await qa.step('F-01', '表单校验', '展开服务组；清空端口并失焦，再真实键入 99999 失焦，然后点击「保存」', '空值报「监听端口不能为空」，越界报「监听端口必须是 0–65535 的整数」；无效提交不打开弹窗、聚焦并定位到首个错误字段', async () => {
    await ui.click('[data-qa="group-service"] > summary');
    await sleep(250);
    await ui.clearField('input[name="port"]');
    const empty = await ui.js(`(() => { const i = document.querySelector('input[name="port"]'); const e = document.getElementById('settings-error-port'); return { err: e?.textContent || '', hidden: e?.hidden, invalid: i.getAttribute('aria-invalid'), active: document.activeElement?.name }; })()`);
    await ui.fill('input[name="port"]', '99999');
    const outOfRange = await ui.js(`(() => { const i = document.querySelector('input[name="port"]'); const e = document.getElementById('settings-error-port'); return { err: e?.textContent || '', hidden: e?.hidden, invalid: i.getAttribute('aria-invalid'), active: document.activeElement?.name }; })()`);
    const shotErr = await ui.screenshot('16-port-error.png');
    await ui.click('button[type="submit"][value="save"]');
    await sleep(400);
    const blocked = await ui.js(`(() => { const i = document.querySelector('input[name="port"]'); const e = document.getElementById('settings-error-port'); return { err: e?.textContent || '', visible: !!(e && !e.hidden), active: document.activeElement?.name, profileOpen: document.getElementById('settings-profile-dialog')?.open === true, confirmOpen: document.getElementById('settings-confirm-dialog')?.open === true, search: document.querySelector('form.settings-form input[name="port"]').value, inView: (() => { const r = i.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })() }; })()`);
    const shot = await ui.screenshot('17-port-error-save-blocked.png');
    await ui.fill('input[name="port"]', origPort);
    const restored = await ui.js(`(() => { const i = document.querySelector('input[name="port"]'); const e = document.getElementById('settings-error-port'); return { err: e?.textContent || '', hidden: e?.hidden, invalid: i.getAttribute('aria-invalid') }; })()`);
    const ok = empty.err === '监听端口不能为空' && empty.invalid === 'true'
      && outOfRange.err === '监听端口必须是 0–65535 的整数' && outOfRange.invalid === 'true'
      && blocked.err === '监听端口必须是 0–65535 的整数' && blocked.visible && blocked.active === 'port'
      && !blocked.profileOpen && !blocked.confirmOpen && blocked.inView
      && restored.err === '' && restored.hidden === true && restored.invalid === 'false';
    return { ok, actual: `清空后=「${empty.err}」aria-invalid=${empty.invalid}；99999 后=「${outOfRange.err}」；点保存后 err=「${blocked.err}」 active=${blocked.active} 弹窗=${blocked.profileOpen || blocked.confirmOpen} 字段在视口=${blocked.inView}；恢复后 err=「${restored.err}」 hidden=${restored.hidden}`, evidence: [shotErr, shot] };
  });

  await qa.step('F-02', '表单校验', '展开内容与预览组；检查大小字段为数值+单位；真实键入 25Msdhjsad 失焦，再输入 1 并切换单位为 KB（headless 原生下拉用 DOM change）', '大小字段拆为数值输入+B/K/M/G 单位；非法文本失焦显示「预览上限必须是 0 或正整数」；合法输入后 hidden max_preview 同步为 1K，摘要出现「已修改 1 项」', async () => {
    await ui.click('[data-qa="group-content"] > summary');
    await sleep(250);
    const structure = await ui.js(`(() => ({
      valueType: document.querySelector('input[name="max_preview_value"]')?.type,
      inputMode: document.querySelector('input[name="max_preview_value"]')?.getAttribute('inputmode'),
      hiddenExists: Boolean(document.querySelector('input[type=hidden][name="max_preview"]')),
      units: Array.from(document.querySelector('select[name="max_preview_unit"]').options).map((o) => o.value).join(','),
    }))()`);
    await ui.fill('input[name="max_preview_value"]', '25Msdhjsad');
    const invalid = await ui.js(`(() => { const i = document.querySelector('input[name="max_preview_value"]'); const e = document.getElementById('settings-error-max_preview_value'); return { err: e?.textContent || '', hidden: e?.hidden, invalid: i.getAttribute('aria-invalid') }; })()`);
    const shotErr = await ui.screenshot('18-size-error.png');
    await ui.fill('input[name="max_preview_value"]', '1');
    const afterOne = await ui.js(`(() => { const e = document.getElementById('settings-error-max_preview_value'); return { err: e?.textContent || '', hidden: e?.hidden, active: document.activeElement?.name, unit: document.querySelector('select[name="max_preview_unit"]').value, hiddenVal: document.querySelector('input[name="max_preview"]').value }; })()`);
    await ui.pressKey('ArrowUp');
    await sleep(200);
    let unit = await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`);
    let unitVia = '真实键盘 ArrowUp';
    if (unit !== 'K') {
      await ui.js(`(() => { const s = document.querySelector('select[name="max_preview_unit"]'); s.value = 'K'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(150);
      unit = await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`);
      unitVia = 'DOM change 回退';
    }
    await ui.pressKey('Tab');
    await sleep(250);
    const final = await ui.js(`(() => ({
      unit: document.querySelector('select[name="max_preview_unit"]').value,
      hiddenVal: document.querySelector('input[name="max_preview"]').value,
      value: document.querySelector('input[name="max_preview_value"]').value,
      err: document.getElementById('settings-error-max_preview_value')?.textContent || '',
      errHidden: document.getElementById('settings-error-max_preview_value')?.hidden,
      dirty: document.querySelector('[data-qa="group-content"] .settings-summary-flag.is-dirty')?.textContent?.trim() || '',
    }))()`);
    const shot = await ui.screenshot('19-size-valid.png');
    const ok = structure.valueType === 'text' && structure.inputMode === 'numeric' && structure.hiddenExists && structure.units === 'B,K,M,G'
      && invalid.err === '预览上限必须是 0 或正整数' && invalid.invalid === 'true'
      && final.unit === 'K' && final.hiddenVal === '1K' && final.value === '1' && final.err === '' && final.errHidden === true
      && final.dirty === '已修改 1 项';
    return { ok, actual: `结构：type=${structure.valueType} inputmode=${structure.inputMode} units=${structure.units} hidden=${structure.hiddenExists}；非法=「${invalid.err}」 invalid=${invalid.invalid}；输入 1 后 active=${afterOne.active} unit=${afterOne.unit}；${unitVia} 后 unit=${final.unit} hidden=${final.hiddenVal}；dirty=「${final.dirty}」`, evidence: [shotErr, shot], note: `单位切换方式：${unitVia}` };
  });

  await qa.step('F-03', '表单校验', '把设置页端口填成当前监听端口并失焦，然后点击「保存」，再清空设置页端口', '失焦时交叉冲突不报；提交时整体校验报「设置页端口不能与监听端口相同」并聚焦该字段、不打开弹窗；清空后错误清除', async () => {
    await ui.fill('input[name="settings_port"]', String(server.port));
    const afterBlur = await ui.js(`(() => ({ err: document.getElementById('settings-error-settings_port')?.textContent || '', invalid: document.querySelector('input[name="settings_port"]').getAttribute('aria-invalid') }))()`);
    await ui.click('button[type="submit"][value="save"]');
    await sleep(450);
    const blocked = await ui.js(`(() => { const e = document.getElementById('settings-error-settings_port'); const i = document.querySelector('input[name="settings_port"]'); return { err: e?.textContent || '', visible: !!(e && !e.hidden), active: document.activeElement?.name, profileOpen: document.getElementById('settings-profile-dialog')?.open === true, confirmOpen: document.getElementById('settings-confirm-dialog')?.open === true, inView: (() => { const r = i.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })() }; })()`);
    const shot = await ui.screenshot('20-port-conflict.png');
    await ui.clearField('input[name="settings_port"]');
    const cleared = await ui.js(`(() => { const e = document.getElementById('settings-error-settings_port'); return { err: e?.textContent || '', hidden: e?.hidden === true, invalid: document.querySelector('input[name="settings_port"]').getAttribute('aria-invalid') }; })()`);
    const ok = afterBlur.err === '' && blocked.err === '设置页端口不能与监听端口相同' && blocked.visible
      && blocked.active === 'settings_port' && !blocked.profileOpen && !blocked.confirmOpen && blocked.inView
      && cleared.err === '' && cleared.hidden && cleared.invalid === 'false';
    return { ok, actual: `失焦时=「${afterBlur.err}」；点保存后=「${blocked.err}」 active=${blocked.active} 弹窗=${blocked.profileOpen || blocked.confirmOpen} 字段在视口=${blocked.inView}；清空后=「${cleared.err}」 hidden=${cleared.hidden} invalid=${cleared.invalid}`, evidence: [shot] };
  });

  await qa.step('F-04', '表单校验', '展开 TLS 与诊断组；填入相对证书路径并失焦，再清空；检查未配置 TLS 时无移除勾选', '相对路径报「TLS 路径必须是服务器上的绝对路径」；清空后错误消失；HTTP 状态无 tls_clear', async () => {
    await ui.click('[data-qa="group-tls"] > summary');
    await sleep(250);
    const pre = await ui.js(`({ hasClear: Boolean(document.querySelector('input[name="tls_clear"]')), tlsState: document.querySelector('[data-qa="group-tls"] .settings-path')?.textContent?.trim() || '' })`);
    await ui.fill('input[name="tls_cert_path"]', 'certs/server.pem');
    const invalid = await ui.js(`(() => { const i = document.querySelector('input[name="tls_cert_path"]'); const e = document.getElementById('settings-error-tls_cert_path'); return { err: e?.textContent || '', hidden: e?.hidden, invalid: i.getAttribute('aria-invalid') }; })()`);
    const shot = await ui.screenshot('21-tls-path-error.png');
    await ui.clearField('input[name="tls_cert_path"]');
    const cleared = await ui.js(`(() => { const e = document.getElementById('settings-error-tls_cert_path'); return { err: e?.textContent || '', hidden: e?.hidden === true, invalid: document.querySelector('input[name="tls_cert_path"]').getAttribute('aria-invalid') }; })()`);
    const ok = invalid.err === 'TLS 路径必须是服务器上的绝对路径' && invalid.invalid === 'true' && !invalid.hidden
      && cleared.err === '' && cleared.hidden && cleared.invalid === 'false' && !pre.hasClear;
    return { ok, actual: `初始 tls_clear=${pre.hasClear} 当前监听提示=「${pre.tlsState}」；相对路径=「${invalid.err}」 invalid=${invalid.invalid}；清空后=「${cleared.err}」 hidden=${cleared.hidden}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* LINK-06 .. LINK-08: regenerate / expiry / CLI errors         */
  /* ============================================================ */
  await qa.step('LINK-06', '设置页一次性链接', '重新运行 mirador settings-link 生成新链接，然后打开旧链接并刷新旧设置页', '旧链接立即失效；旧设置页会话失效并显示失效提示；新链接可进入设置页', async () => {
    const oldLink = currentLink;
    const fresh = newSettingsLink(server);
    currentLink = fresh;
    const oldOpen = await fetchText(oldLink, { redirect: 'manual' });
    await settingsPage.reload();
    await sleep(350);
    const oldPage = await ui.js(`({ text: document.body.innerText, ended: Boolean(document.querySelector('.settings-ended-message')), form: Boolean(document.querySelector('form.settings-form')), h1: document.querySelector('h1')?.textContent })`);
    const shotOld = await ui.screenshot('22-old-session-ended.png');
    await settingsPage.goto(fresh);
    await settingsPage.waitFor(`document.getElementById('settings-page') !== null`, 4000);
    const freshInfo = await ui.js(`({ h1: document.querySelector('h1')?.textContent, form: Boolean(document.querySelector('form.settings-form')), origin: location.origin })`);
    const shotNew = await ui.screenshot('23-regenerated-link.png');
    const ok = oldOpen.status === 404 && oldOpen.text.includes('设置链接无效或已过期')
      && oldPage.ended && !oldPage.form && oldPage.text.includes('设置会话已失效或服务已重启')
      && freshInfo.h1 === '设置' && freshInfo.form && freshInfo.origin === server.settingsUrl && fresh !== oldLink;
    return { ok, actual: `新链接≠旧链接=${fresh !== oldLink}；旧链接 HTTP=${oldOpen.status} hasInvalidMsg=${oldOpen.text.includes('设置链接无效或已过期')}；刷新旧页 ended=${oldPage.ended} form=${oldPage.form}；新链接 h1=${freshInfo.h1} form=${freshInfo.form}`, evidence: [shotOld, shotNew] };
  });

  await qa.step('LINK-07', '设置页一次性链接', '把临时实例链接文件改为已过期（expires_unix=1），刷新设置页并打开原链接', '已过期的链接与会话均失效：设置页显示失效提示；再打开链接显示「设置链接无效或已过期」', async () => {
    await writeFile(server.linkPath, 'hash = "expired"\nexpires_unix = 1\n');
    await sleep(300);
    await settingsPage.reload();
    await sleep(350);
    const pageInfo = await ui.js(`({ text: document.body.innerText, ended: Boolean(document.querySelector('.settings-ended-message')), form: Boolean(document.querySelector('form.settings-form')) })`);
    const shotPage = await ui.screenshot('24-expired-session.png');
    const expired = await fetchText(currentLink, { redirect: 'manual' });
    const ok = pageInfo.ended && !pageInfo.form && pageInfo.text.includes('设置会话已失效或服务已重启')
      && expired.status === 404 && expired.text.includes('设置链接无效或已过期');
    return { ok, actual: `刷新设置页 ended=${pageInfo.ended} form=${pageInfo.form} text=「${norm(pageInfo.text).slice(0, 70)}」；打开过期链接 HTTP=${expired.status} hasInvalid=${expired.text.includes('设置链接无效或已过期')}`, evidence: [shotPage] };
  });

  await qa.step('LINK-08', '设置页一次性链接', '用不存在的运行码运行 mirador settings-link', '命令非 0 退出并给出中文「找不到运行码」提示，不打印可用链接', async () => {
    const { spawnSync } = await import('node:child_process');
    const res = spawnSync(server.binary, ['settings-link', 'zzzz9999'], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
      timeout: 10000,
    });
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    const ok = res.status !== 0 && out.includes('找不到运行码') && !out.includes('设置页链接：');
    return { ok, actual: `exit=${res.status}; output=「${norm(out).slice(0, 150)}」` };
  });

} catch (error) {
  await logLine('settings-read-notes.txt', `FATAL: ${error.stack || error}`);
  console.error('FATAL', error);
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  const out = await qa.save();
  console.log('RESULT_FILE', out);
  console.log('SUMMARY', JSON.stringify(summarize(qa.rows)));
  const code = qa.rows.some((r) => r.status === 'fail') ? 1 : 0;
  process.exit(code);
}
