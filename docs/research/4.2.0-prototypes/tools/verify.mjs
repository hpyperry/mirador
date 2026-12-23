// 4.2.0 原型 · 可复核的交互/几何走查（不依赖任何预览端口）。
// 用法：node docs/research/4.2.0-prototypes/tools/verify.mjs
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PROTO_ROOT, startStaticServer, openBrowser, gotoProto, centerOn, sleep,
} from './capture-lib.mjs';

const pass = [];
const fail = [];
function check(name, ok, detail = '') {
  (ok ? pass : fail).push({ name, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `  (${detail})`}`);
}

async function mouse(page, x, y) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
}
async function clickAt(page, x, y) {
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
async function key(page, keyName, code, vk) {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

const staticServer = await startStaticServer();
const browser = await openBrowser();
const page = await browser.openPage();
await page.send('Page.bringToFront');

const titles = {
  deep: '这里还是空的',
  shallow: '这里还是空的',
  root: '根目录还是空的',
  filtered: '这里的内容没有显示',
  safe: '安全模式隐藏了这里的内容',
};
const actionsExpect = {
  deep: ['parent', 'home'], shallow: ['parent'], root: [], filtered: ['parent', 'home'], safe: ['parent', 'home'],
};

// ---------------------------------------------------------------- 1. 空态
console.log('\n# 1. 空目录空态');
for (const dir of ['A', 'B']) {
  for (const state of ['deep', 'shallow', 'root', 'filtered', 'safe']) {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await gotoProto(page, `${staticServer.url}/empty-state.html?capture=1&dir=${dir}&state=${state}`, { width: w, height: h });
      const info = JSON.parse(await page.evaluate(`(() => {
        const c = document.querySelector('.empty-state');
        const icon = c.querySelector('.empty-icon');
        const glyph = icon.querySelector('.icon');
        const cr = icon.getBoundingClientRect();
        const gr = glyph.getBoundingClientRect();
        return JSON.stringify({
          w: innerWidth, scrollW: document.documentElement.scrollWidth,
          title: c.querySelector('h1').textContent.trim(),
          actions: Array.from(c.querySelectorAll('[data-empty-action]')).map(a => a.dataset.emptyAction),
          kind: c.dataset.emptyKind, root: c.dataset.emptyRoot || '', filtered: c.dataset.emptyFiltered,
          dx: Math.abs((cr.left + cr.width / 2) - (gr.left + gr.width / 2)),
          dy: Math.abs((cr.top + cr.height / 2) - (gr.top + gr.height / 2)),
          iconW: gr.width, stageW: cr.width,
          chip: c.querySelector('.empty-chip') ? c.querySelector('.empty-chip').textContent.trim() : '',
        });
      })()`));
      const tag = `${dir}/${state}/${w}`;
      check(`空态 ${tag} 标题`, info.title === titles[state], info.title);
      check(`空态 ${tag} 操作层级`, JSON.stringify(info.actions) === JSON.stringify(actionsExpect[state]), JSON.stringify(info.actions));
      check(`空态 ${tag} 图标几何居中`, info.dx <= 0.02 && info.dy <= 0.02, `dx=${info.dx} dy=${info.dy}`);
      check(`空态 ${tag} 无横向溢出`, info.scrollW <= info.w, `${info.scrollW}>${info.w}`);
      if (w === 1440) {
        check(`空态 ${tag} kind 属性`, info.kind === (state === 'filtered' || state === 'safe' ? 'filtered' : 'empty'), info.kind);
      }
      if (state === 'filtered') check(`空态 ${tag} 过滤计数徽标`, info.chip.includes('已隐藏 3 项'), info.chip);
      if (state === 'safe') check(`空态 ${tag} 安全模式徽标`, info.chip.includes('安全模式'), info.chip);
      if (state === 'root') check(`空态 ${tag} 根目录不自链`, info.actions.length === 0 && info.root === '1');
    }
  }
}
for (const dir of ['A', 'B']) {
  for (const w of [320, 360]) {
    await gotoProto(page, `${staticServer.url}/empty-state.html?capture=1&dir=${dir}&state=deep`, { width: w, height: 720 });
    const over = await page.evaluate(`document.documentElement.scrollWidth > innerWidth`);
    check(`空态 ${dir} ${w}px 无横向溢出`, over === false);
  }
}

// ---------------------------------------------------------------- 2. 设置 `?`
console.log('\n# 2. 设置页 `?` 说明');
await gotoProto(page, `${staticServer.url}/settings-help.html?capture=1&open=limits`, { width: 1440, height: 900 });
const counts = JSON.parse(await page.evaluate(`(() => {
  const items = Array.from(document.querySelectorAll('.settings-item'));
  const triggers = Array.from(document.querySelectorAll('[data-help-trigger]'));
  return JSON.stringify({
    items: items.length, triggers: triggers.length,
    missingHelp: triggers.filter(t => !document.getElementById(t.getAttribute('aria-controls'))).length,
    noDesc: triggers.filter(t => !t.hasAttribute('aria-describedby')).length,
    panels: document.querySelectorAll('.field-help').length,
    dialogs: document.querySelectorAll('.field-help[role="dialog"]').length,
  });
})()`));
check('设置：每个配置项都有 ? 触发器与说明面板', counts.missingHelp === 0 && counts.noDesc === 0 && counts.items > 20, JSON.stringify(counts));
check('设置：触发器数量覆盖全部字段（含插件示例）', counts.triggers === counts.panels && counts.triggers >= 34, JSON.stringify(counts));

await centerOn(page, '[data-field="archive_max_bytes"]', 250);
await sleep(200);
async function triggerRect(id) {
  return JSON.parse(await page.evaluate(`(() => { const r = document.querySelector('[data-help-trigger="${id}"]').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
}
const tr = await triggerRect('archive_max_bytes');
await mouse(page, tr.x, tr.y);
await sleep(220);
let st = JSON.parse(await page.evaluate(`JSON.stringify({ id: window.__settingsProto.activeId(), pinned: window.__settingsProto.isPinned(), expanded: document.querySelector('[data-help-trigger="archive_max_bytes"]').getAttribute('aria-expanded') })`));
check('设置：真实鼠标悬停打开说明', st.id === 'archive_max_bytes' && st.expanded === 'true', JSON.stringify(st));
let geo = JSON.parse(await page.evaluate(`(() => {
  const p = document.querySelector('.field-help.is-open');
  const pr = p.getBoundingClientRect();
  const control = document.querySelector('[data-field="archive_max_bytes"] .settings-size-field').getBoundingClientRect();
  const overlap = !(pr.right <= control.left || pr.left >= control.right || pr.bottom <= control.top || pr.top >= control.bottom);
  return JSON.stringify({ side: p.classList.contains('is-below') ? 'below' : 'above', overlap, panel: [pr.left, pr.top, pr.width, pr.height].map(Math.round), control: [control.left, control.top, control.width, control.height].map(Math.round), scrollW: document.documentElement.scrollWidth, innerW: innerWidth, panelTop: pr.top, panelBottom: pr.bottom, panelRight: pr.right, panelLeft: pr.left });
})()`));
check('设置：桌面浮层贴在字段下方且不遮本字段输入', geo.side === 'below' && geo.overlap === false, JSON.stringify(geo));
check('设置：浮层完整在视口内', geo.panelTop >= 0 && geo.panelBottom <= 900 && geo.panelLeft >= 0 && geo.panelRight <= 1440, JSON.stringify(geo));
const pcenter = JSON.parse(await page.evaluate(`(() => { const r = document.querySelector('.field-help.is-open').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + 80 }); })()`));
await mouse(page, pcenter.x, pcenter.y);
await sleep(300);
check('设置：鼠标可以从 ? 移入浮层而不关闭', (await page.evaluate(`window.__settingsProto.activeId()`)) === 'archive_max_bytes');
await mouse(page, tr.x, tr.y);
await sleep(100);
await clickAt(page, tr.x, tr.y);
await sleep(180);
st = JSON.parse(await page.evaluate(`JSON.stringify({ id: window.__settingsProto.activeId(), pinned: window.__settingsProto.isPinned() })`));
check('设置：点击 ? 固定浮层', st.id === 'archive_max_bytes' && st.pinned === true, JSON.stringify(st));
await mouse(page, 20, 20);
await sleep(320);
check('设置：固定后移开鼠标不关闭', (await page.evaluate(`window.__settingsProto.activeId()`)) === 'archive_max_bytes');
// Escape（真实键盘事件）
await key(page, 'Escape', 'Escape', 27);
await sleep(160);
st = JSON.parse(await page.evaluate(`JSON.stringify({ id: __settingsProto.activeId(), expanded: document.querySelector('[data-help-trigger="archive_max_bytes"]').getAttribute('aria-expanded') })`));
check('设置：Escape 关闭并同步 aria-expanded', st.id === null && st.expanded === 'false', JSON.stringify(st));
// 外部点击
await mouse(page, tr.x, tr.y);
await sleep(120);
await clickAt(page, tr.x, tr.y);
await sleep(160);
await page.evaluate(`document.querySelector('.settings-standalone-head h1').click()`);
await sleep(160);
check('设置：点击空白处关闭', (await page.evaluate(`__settingsProto.activeId()`)) === null);
// 键盘 focus：Tab 进入字段时说明保持，继续 Tab 离开字段后关闭
await page.evaluate(`document.querySelector('details[data-section="limits"] > summary').focus({ preventScroll: true })`);
await key(page, 'Tab', 'Tab', 9);
await sleep(200);
st = JSON.parse(await page.evaluate(`JSON.stringify({ id: __settingsProto.activeId(), isTrigger: document.activeElement === document.querySelector('[data-help-trigger="archive_max_bytes"]'), fv: document.querySelector('[data-help-trigger="archive_max_bytes"]').matches(':focus-visible') })`));
check('设置：键盘 Tab 聚焦 ? 自动打开说明', st.id === 'archive_max_bytes' && st.isTrigger, JSON.stringify(st));
check('设置：键盘焦点环 (:focus-visible) 命中', st.fv === true, JSON.stringify(st));
await key(page, 'Tab', 'Tab', 9);
await sleep(260);
check('设置：Tab 到本字段输入框时说明保持可见', (await page.evaluate(`__settingsProto.activeId()`)) === 'archive_max_bytes');
await key(page, 'Escape', 'Escape', 27);
await sleep(120);
check('设置：Escape 再次关闭', (await page.evaluate(`__settingsProto.activeId()`)) === null);

// 移动端内联
await gotoProto(page, `${staticServer.url}/settings-help.html?capture=1&open=limits`, { width: 390, height: 844 });
await centerOn(page, '[data-field="archive_max_bytes"]', 150);
await sleep(180);
const before = await page.evaluate(`document.querySelector('[data-field="archive_max_bytes"]').getBoundingClientRect().height`);
await page.evaluate(`document.querySelector('[data-help-trigger="archive_max_bytes"]').click()`);
await sleep(220);
let mob = JSON.parse(await page.evaluate(`(() => {
  const p = document.querySelector('.field-help.is-open');
  const pr = p.getBoundingClientRect();
  const control = document.querySelector('[data-field="archive_max_bytes"] .settings-size-field').getBoundingClientRect();
  const overlap = !(pr.right <= control.left || pr.left >= control.right || pr.bottom <= control.top || pr.top >= control.bottom);
  return JSON.stringify({ id: __settingsProto.activeId(), inline: p.classList.contains('is-inline'), floating: p.classList.contains('is-floating'), overlap, inFlow: pr.height > 100, scrollW: document.documentElement.scrollWidth, innerW: innerWidth, prTop: pr.top, prBottom: pr.bottom });
})()`));
const after = await page.evaluate(`document.querySelector('[data-field="archive_max_bytes"]').getBoundingClientRect().height`);
check('设置 390：点击 ? 在字段下方内联展开', mob.id === 'archive_max_bytes' && mob.inline === true && mob.floating === false, JSON.stringify(mob));
check('设置 390：内联说明不覆盖本字段输入', mob.overlap === false, JSON.stringify(mob));
check('设置 390：内联说明把字段撑高而非浮层', after > before + 100, `${before} -> ${after}`);
check('设置 390：无横向溢出', mob.scrollW <= mob.innerW, `${mob.scrollW}>${mob.innerW}`);
// 关闭按钮 + Escape
await page.evaluate(`document.querySelector('.field-help.is-open .field-help__close').click()`);
await sleep(160);
check('设置 390：关闭按钮可收起', (await page.evaluate(`__settingsProto.activeId()`)) === null);
await page.evaluate(`document.querySelector('[data-help-trigger="archive_max_bytes"]').click()`);
await sleep(160);
await key(page, 'Escape', 'Escape', 27);
await sleep(120);
check('设置 390：Escape 可收起内联说明', (await page.evaluate(`__settingsProto.activeId()`)) === null);

// ---------------------------------------------------------------- 3. loading
console.log('\n# 3. 按功能 loading');
const sceneCases = [
  ['extract', '正在解压…', false, 'none', 'center'],
  ['format', '正在格式化…', false, 'none', 'center'],
  ['search', '正在搜索…', false, 'none', 'center'],
  ['preview', '正在加载…', false, 'none', 'center'],
  ['zip', '正在压缩文件夹…', true, 'indeterminate', 'center'],
  ['export', '正在导出单文件 HTML… 68%', false, '68', 'bottom'],
  ['save', '正在保存…', false, 'none', 'center'],
  ['nav', '正在加载…', false, 'none', 'center'],
];
for (const [id, title, cancel, progress, dock] of sceneCases) {
  await gotoProto(page, `${staticServer.url}/loading.html?capture=1&scene=${id}`, { width: 1440, height: 900 });
  const info = JSON.parse(await page.evaluate(`(() => {
    const o = document.querySelector('.loading-overlay');
    const c = o && o.querySelector('.loading-card');
    const bar = o && o.querySelector('.loading-progress');
    const cr = c && c.getBoundingClientRect();
    return JSON.stringify({
      exists: Boolean(o), role: c && c.getAttribute('role'), live: c && c.getAttribute('aria-live'),
      text: c && c.querySelector('.loading-message').textContent,
      detail: c && c.querySelector('.loading-detail').textContent,
      scene: c && c.querySelector('.loading-stage').dataset.scene,
      hasSvg: Boolean(c && c.querySelector('.loading-stage svg')),
      cancel: Boolean(o && o.querySelector('.loading-cancel')),
      dock: o && o.dataset.dock, bar: bar ? (bar.classList.contains('is-indeterminate') ? 'indeterminate' : bar.getAttribute('aria-valuenow')) : 'none',
      spinner: document.querySelectorAll('.loading-spinner').length,
      w: cr && cr.width, h: cr && cr.height, cx: cr && (cr.left + cr.width / 2), cy: cr && (cr.top + cr.height / 2),
    });
  })()`));
  check(`loading ${id}：卡片/状态语义/文案`, info.exists && info.role === 'status' && info.live === 'polite' && info.text === title && info.scene === id, JSON.stringify(info));
  check(`loading ${id}：场景为专属 SVG 且无通用 spinner`, info.hasSvg && info.spinner === 0, JSON.stringify(info));
  check(`loading ${id}：取消/进度/dock 语义`, info.cancel === cancel && info.bar === progress && info.dock === dock, JSON.stringify(info));
  if (dock === 'center') {
    check(`loading ${id}：居中紧凑卡片`, info.w < 420 && info.h < 140 && Math.abs(info.cx - 720) <= 2 && Math.abs(info.cy - 450) <= 2, JSON.stringify(info));
  }
}
// 错误态
await gotoProto(page, `${staticServer.url}/loading.html?capture=1&scene=error`, { width: 1440, height: 900 });
const err = JSON.parse(await page.evaluate(`(() => { const o=document.querySelector('.loading-overlay'); const c=o.querySelector('.loading-card'); return JSON.stringify({tone:o.dataset.tone, text:c.querySelector('.loading-message').textContent, icon:Boolean(o.querySelector('.loading-stage .icon')), svg:Boolean(o.querySelector('.loading-stage svg')), cancel:c.querySelector('.loading-cancel')?.textContent, anim: getComputedStyle(o.querySelector('.loading-stage .icon')).animationName}); })()`));
check('loading error：静态错误图标 + 错误色 + 关闭', err.tone === 'error' && err.icon && !err.svg && err.cancel === '关闭' && err.anim === 'none', JSON.stringify(err));

// 取消 + Escape
await gotoProto(page, `${staticServer.url}/loading.html?capture=1&scene=zip`, { width: 1440, height: 900 });
await page.evaluate(`document.querySelector('.loading-cancel').click()`);
await sleep(120);
check('loading zip：取消按钮移除遮罩并给反馈', (await page.evaluate(`document.querySelector('.loading-overlay') === null && document.getElementById('protoToast').hidden === false`)) === true);
await page.evaluate(`window.__loadingProto.show('zip')`);
await sleep(120);
await key(page, 'Escape', 'Escape', 27);
await sleep(120);
check('loading zip：Escape 取消遮罩', (await page.evaluate(`document.querySelector('.loading-overlay') === null`)) === true);

// 减弱动效
await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await gotoProto(page, `${staticServer.url}/loading.html?capture=1&scene=extract`, { width: 1440, height: 900 });
const rm = JSON.parse(await page.evaluate(`(() => { const o=document.querySelector('.loading-overlay'); const item=o.querySelector('.ex-item'); const cs=getComputedStyle(item); return JSON.stringify({ anim: cs.animationName, dur: cs.transitionDuration, opacity: cs.opacity, stageSvg: Boolean(o.querySelector('.loading-stage svg')), overlayOpacity: getComputedStyle(o).opacity, text: o.querySelector('.loading-message').textContent }); })()`));
check('loading 减弱动效：揭示遮罩、保留静态代表帧且无循环', rm.anim === 'none' && rm.stageSvg && rm.overlayOpacity === '1' && rm.text.includes('正在解压') && Number(rm.opacity) > 0.5, JSON.stringify(rm));
await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

// 390 关键屏无横向溢出 & 文案不截断
for (const id of ['extract', 'format', 'search', 'preview', 'zip', 'export', 'error']) {
  await gotoProto(page, `${staticServer.url}/loading.html?capture=1&scene=${id}`, { width: 390, height: 844 });
  const over = await page.evaluate(`document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth`);
  check(`loading ${id} 390：无横向溢出`, over === false);
}

// ---------------------------------------------------------------- 4. Chromium 111 静态扫描
console.log('\n# 4. Chromium 111 静态扫描');
const css = (await Promise.all(['tokens.css', 'base.css', 'empty.css', 'settings.css', 'loading.css'].map((f) => readFile(join(PROTO_ROOT, 'assets', f), 'utf8')))).join('\n');
const forbidden = ['light-dark(', '@starting-style', '@scope', 'subgrid', 'field-sizing', 'interpolate-size', '@view-transition', 'anchor-name', 'position-anchor', 'text-wrap:', 'text-wrap-mode', '@property'];
const hits = forbidden.filter((token) => css.includes(token));
check('原型 CSS 不含 >111 裸特性（light-dark/@starting-style/@scope/subgrid/field-sizing/…）', hits.length === 0, hits.join(', '));

await browser.close();
await staticServer.close();

console.log(`\n[verify] PASS=${pass.length} FAIL=${fail.length}`);
if (fail.length) {
  console.log('\nFAILURES:');
  for (const f of fail) console.log(` - ${f.name} ${f.detail}`);
  process.exit(1);
}
