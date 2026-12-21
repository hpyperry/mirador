// QA-C settings save / profile naming / save-and-restart flow (ephemeral -> profile).
import { FIXTURES, startServer, launchBrowser, fetchText, waitHttp, sleep, newSettingsLink, refreshServerRecord } from '../tests/features/harness.mjs';
import { cp, mkdtemp, rm, readFile, realpath, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQa, withUi, summarize, logLine } from './lib.mjs';

const qa = createQa('settings-save');
const dir = await mkdtemp(join(tmpdir(), 'mirador-qa-c-save-'));
const root = join(dir, 'root');
await cp(join(FIXTURES, 'settings/root'), root, { recursive: true });
const realRoot = await realpath(root);
const PROFILE = 'qa-c-profile';

let server;
let browser;
let settingsPage;
let ui;
let oldLink = '';
let oldCookie = '';
let oldRuntimeCode = '';

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const instanceDir = () => join(server.instanceDir || '', 'instances');

try {
  server = await startServer({ root, mode: 'trusted' });
  browser = await launchBrowser();
  settingsPage = await browser.openPage();
  ui = withUi(settingsPage);
  await ui.viewport(1440, 1000);
  await ui.grantClipboard(server.settingsUrl);
  oldLink = newSettingsLink(server);
  await settingsPage.goto(oldLink);
  await settingsPage.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  await ui.js(`(() => {
    const groups = Array.from(document.querySelectorAll('details.settings-group'));
    for (const [qaName, needle] of [['group-service', '服务'], ['group-content', '内容与预览'], ['group-export', '导出'], ['group-tls', 'TLS 与诊断']]) {
      const g = groups.find((d) => (d.querySelector('.settings-summary-title')?.textContent || '').includes(needle));
      if (g) g.setAttribute('data-qa', qaName);
    }
  })()`);

  /* ============================================================ */
  /* SAVE-01: change value via real typing, click save -> profile */
  /* ============================================================ */
  await qa.step('SAVE-01', '设置表单保存', '展开内容与预览，真实输入预览上限 1 并切换单位为 KB（headless 原生下拉用 DOM change），真实点击「保存」', '摘要出现「已修改 1 项」；合法提交在临时实例上打开「保存为持久 Profile」对话框，焦点在 profile 输入框，尚未发保存请求', async () => {
    await ui.click('[data-qa="group-content"] > summary');
    await sleep(250);
    await ui.fill('input[name="max_preview_value"]', '1');
    // Native <select> keyboard/popup interaction is unreliable under headless CDP,
    // so the unit option is committed with a DOM change event (form text inputs are real keys).
    await ui.js(`(() => { const s = document.querySelector('select[name="max_preview_unit"]'); s.value = 'K'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(250);
    await ui.pressKey('Tab');
    await sleep(250);
    const form = await ui.js(`({
      value: document.querySelector('input[name="max_preview_value"]').value,
      unit: document.querySelector('select[name="max_preview_unit"]').value,
      hiddenVal: document.querySelector('input[name="max_preview"]').value,
      dirty: document.querySelector('[data-qa="group-content"] .settings-summary-flag.is-dirty')?.textContent?.trim() || '',
    })`);
    await ui.click('button[type="submit"][value="save"]');
    await settingsPage.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2500);
    await sleep(250);
    const dialog = await ui.js(`(() => {
      const d = document.getElementById('settings-profile-dialog');
      const actions = document.getElementById('settings-profile-dialog')?.closest('dialog') || d;
      return {
        open: d.open,
        title: document.getElementById('settings-profile-title')?.textContent?.trim(),
        desc: dialogDesc(),
        confirmLabel: document.getElementById('settings-profile-confirm')?.textContent?.trim(),
        focused: document.activeElement?.id,
        modal: d.matches(':modal'),
        formInDialog: Boolean(d.querySelector('form')),
        value: document.getElementById('settings-profile-input')?.value || '',
        hasTopError: Boolean(document.querySelector('.settings-form ~ .source-notice.settings-error')),
      };
      function dialogDesc() { return document.querySelector('#settings-profile-dialog .settings-profile-desc')?.textContent?.trim() || ''; }
    })()`);
    const instDir = join(await realpath(server.configDir), 'instances');
    const noInstancesYet = !existsSync(instDir);
    const shot = await ui.screenshot('30-profile-dialog.png');
    const ok = form.value === '1' && form.unit === 'K' && form.hiddenVal === '1K' && form.dirty === '已修改 1 项'
      && dialog.open && dialog.title === '保存为持久 Profile' && dialog.confirmLabel === '创建并保存'
      && dialog.focused === 'settings-profile-input' && dialog.modal
      && dialog.desc.includes('临时模式') && noInstancesYet;
    return { ok, actual: `表单 value=${form.value} unit=${form.unit} hidden=${form.hiddenVal} dirty=「${form.dirty}」；弹窗 open=${dialog.open} title=「${dialog.title}」 确认按钮=「${dialog.confirmLabel}」 focused=${dialog.focused} :modal=${dialog.modal}；尚未创建 instances=${noInstancesYet}`, evidence: [shot], note: '数值输入为真实键盘；单位下拉因 headless CDP 无法操作，用 DOM change 提交（见报告「限制」）。' };
  });

  /* ============================================================ */
  /* SAVE-02: profile name validation inside dialog, then confirm */
  /* ============================================================ */
  await qa.step('SAVE-02', '设置表单保存', '在 Profile 弹窗内真实输入非法名称 bad/name 并点击「创建并保存」，再输入 qa-c-profile 并确认', '非法名称错误显示在弹窗内部、弹窗不关闭、不落盘；合法名称后进入加宽二次确认弹窗，且只列有改动的 1 项最终值', async () => {
    await ui.fill('#settings-profile-input', 'bad/name', { blur: false });
    await ui.click('#settings-profile-confirm');
    await sleep(350);
    const bad = await ui.js(`(() => {
      const d = document.getElementById('settings-profile-dialog');
      const e = document.getElementById('settings-profile-error');
      return {
        open: d.open,
        err: e?.textContent || '',
        errHidden: e?.hidden,
        errInsideDialog: Boolean(d.querySelector('#settings-profile-error')),
        focused: document.activeElement?.id,
        topError: Boolean(document.querySelector('.source-notice.settings-error')),
        confirmDisabled: document.getElementById('settings-profile-confirm')?.disabled,
      };
    })()`);
    const instDir = join(await realpath(server.configDir), 'instances');
    const stillNoInstances = !existsSync(instDir);
    const shotBad = await ui.screenshot('31-profile-name-error.png');

    await ui.fill('#settings-profile-input', PROFILE, { blur: false });
    const cleared = await ui.js(`(() => { const e = document.getElementById('settings-profile-error'); return { err: e?.textContent || '', hidden: e?.hidden }; })()`);
    await ui.click('#settings-profile-confirm');
    let confirmOpened = false;
    try { confirmOpened = await settingsPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 4000); } catch { confirmOpened = false; }
    await sleep(250);
    const confirm = await ui.js(`(() => {
      const d = document.getElementById('settings-confirm-dialog');
      const items = Array.from(document.querySelectorAll('#settings-confirm-changes-list .settings-confirm-item')).map((n) => n.textContent.replace(/\\s+/g, ' ').trim());
      const groups = Array.from(document.querySelectorAll('#settings-confirm-changes-list .settings-confirm-group')).map((g) => ({
        title: g.querySelector('.settings-confirm-group-title')?.textContent?.trim() || '',
        count: g.querySelector('.settings-confirm-group-count')?.textContent?.trim() || '',
      }));
      return {
        open: d?.open === true,
        title: document.getElementById('settings-confirm-title')?.textContent?.trim(),
        desc: document.getElementById('settings-confirm-desc')?.textContent?.trim(),
        items,
        groups,
        confirmLabel: document.getElementById('settings-confirm-confirm')?.textContent?.trim(),
        profileOpen: document.getElementById('settings-profile-dialog')?.open === true,
        modal: d?.matches(':modal'),
      };
    })()`);
    const shot = await ui.screenshot('32-confirm-save-dialog.png');
    const ok = bad.open && bad.err === "profile 名称只能包含字母、数字、'-'、'_'、'.'" && bad.errInsideDialog
      && bad.focused === 'settings-profile-input' && !bad.topError && stillNoInstances
      && cleared.err === '' && cleared.hidden === true
      && confirmOpened && confirm.open && confirm.title === '确认保存设置'
      && confirm.desc === '共 1 项配置将写入 Profile，确认后立即保存。'
      && confirm.groups.length === 1 && confirm.groups[0].title === '内容与预览' && confirm.groups[0].count === '1 项'
      && confirm.items.length === 1 && confirm.items[0].includes('预览上限') && confirm.items[0].includes('1 KB')
      && !confirm.items[0].includes('20 MB') && !confirm.items[0].includes('原值')
      && confirm.confirmLabel === '确认保存' && !confirm.profileOpen && confirm.modal;
    return { ok, actual: `非法名：open=${bad.open} err=「${bad.err}」 弹窗内=${bad.errInsideDialog} focused=${bad.focused} 页外错误=${bad.topError} 未落盘=${stillNoInstances}；合法名清错=${cleared.err === ''}；确认弹窗 open=${confirmOpened} title=「${confirm.title}」 desc=「${confirm.desc}」 groups=${confirm.groups.map((g) => g.title + ':' + g.count).join(',')} items=${JSON.stringify(confirm.items)} 确认按钮=「${confirm.confirmLabel}」 profile弹窗仍开=${confirm.profileOpen}`, evidence: [shotBad, shot] };
  });

  /* ============================================================ */
  /* SAVE-03: cancel confirmation -> nothing persisted            */
  /* ============================================================ */
  await qa.step('SAVE-03', '设置表单保存', '在二次确认弹窗点击「取消」', '弹窗关闭；配置不落盘、无已保存提示、页面仍保持修改后的脏状态和干净的 URL', async () => {
    await ui.click('#settings-confirm-cancel');
    await sleep(300);
    const info = await ui.js(`({
      confirmOpen: document.getElementById('settings-confirm-dialog')?.open === true,
      saved: Boolean(document.getElementById('settings-saved-status')),
      dirty: document.querySelector('[data-qa="group-content"] .settings-summary-flag.is-dirty')?.textContent?.trim() || '',
      value: document.querySelector('input[name="max_preview_value"]').value,
      unit: document.querySelector('select[name="max_preview_unit"]').value,
      search: location.search,
      profileOpen: document.getElementById('settings-profile-dialog')?.open === true,
    })`);
    const instDir = join(await realpath(server.configDir), 'instances');
    const noInstances = !existsSync(instDir) || !existsSync(join(instDir, PROFILE));
    const shot = await ui.screenshot('33-confirm-cancelled.png');
    const ok = !info.confirmOpen && !info.saved && info.dirty === '已修改 1 项' && info.value === '1' && info.unit === 'K'
      && info.search === '?__mirador=settings' && !info.profileOpen && noInstances;
    return { ok, actual: `confirmOpen=${info.confirmOpen} saved=${info.saved} dirty=「${info.dirty}」 值=${info.value}${info.unit} search=${info.search}；未创建 profile 目录=${noInstances}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* SAVE-04: re-confirm -> save-only, promote to profile          */
  /* ============================================================ */
  await qa.step('SAVE-04', '设置表单保存', '再次点击「保存」（Profile 名已确认）→ 确认弹窗 → 点击「确认保存」', '服务器 303 回干净设置页并显示「设置已保存，尚未重启」；settings.toml 落盘在临时配置目录的 instances/qa-c-profile；横幅升格为共享 profile；会话保持；重启前运行行为不变', async () => {
    await ui.click('button[type="submit"][value="save"]');
    await settingsPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2500);
    const skippedProfile = await ui.js(`document.getElementById('settings-profile-dialog')?.open === true`);
    await ui.click('#settings-confirm-confirm');
    let savedOk = false;
    try { savedOk = await settingsPage.waitFor(`document.getElementById('settings-saved-status') !== null`, 8000); } catch { savedOk = false; }
    await sleep(350);
    const info = await ui.js(`(() => {
      const banner = document.getElementById('settings-config-banner');
      const t = banner.innerText;
      return {
        saved: document.getElementById('settings-saved-status')?.textContent?.trim() || '',
        href: location.href,
        search: location.search,
        banner: t,
        hasProfile: t.includes('共享 profile') && t.includes(${JSON.stringify(PROFILE)}),
        hasSavedConfig: t.includes('settings.toml') && (t.includes('已保存') || t.includes('is-saved')),
        value: document.querySelector('input[name="max_preview_value"]')?.value,
        unit: document.querySelector('select[name="max_preview_unit"]')?.value,
        form: Boolean(document.querySelector('form.settings-form')),
        profileDialogPresent: document.getElementById('settings-profile-dialog') !== null,
      };
    })()`);
    const record = refreshServerRecord(server);
    const cfgRoot = await realpath(server.configDir);
    const settingsToml = join(cfgRoot, 'instances', PROFILE, 'settings.toml');
    const tomlExists = existsSync(settingsToml);
    const toml = tomlExists ? await readFile(settingsToml, 'utf8') : '';
    const small = await fetchText(`${server.url}/small.txt`);
    const unchangedBeforeRestart = !small.text.includes('data-source-lite="1"');
    const instCli = spawnSync(server.binary, ['instances'], { env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir }, encoding: 'utf8' });
    const shot = await ui.screenshot('34-saved-notice.png');
    const ok = savedOk && info.saved === '设置已保存，尚未重启；点击“保存并重启”后生效。'
      && info.search === '?__mirador=settings' && info.hasProfile && info.hasSavedConfig
      && info.value === '1' && info.unit === 'K' && info.form && !info.profileDialogPresent
      && record?.kind === 'profile' && server.instanceKind === 'profile' && server.instanceConfigId === PROFILE
      && tomlExists && toml.includes('max_preview = "1K"') && unchangedBeforeRestart;
    await logLine('settings-save-notes.txt', `SAVE-04: record=${JSON.stringify({ kind: record?.kind, configId: record?.config_id, cfg: record?.config_dir })}; tomlPath=${settingsToml}; smallLiteBeforeRestart=${!unchangedBeforeRestart}; instancesCLI=${norm(instCli.stdout).slice(0, 220)}`);
    return { ok, actual: `saved=「${info.saved}」 search=${info.search} banner.profile=${info.hasProfile} banner.savedConfig=${info.hasSavedConfig} 值=${info.value}${info.unit} profile弹窗仍在DOM=${info.profileDialogPresent}；record.kind=${record?.kind} configId=${server.instanceConfigId}；settings.toml存在=${tomlExists} 含max_preview 1K=${toml.includes('max_preview = "1K"')}；重启前 small.txt 仍非轻量=${unchangedBeforeRestart}；instances CLI 含profile=${String(instCli.stdout).includes(PROFILE)}`, evidence: [shot], note: 'profile 名称已在同一页面确认过一次，因此再次保存时跳过 profile 命名弹窗，直接进入确认弹窗（当前行为）。' };
  });

  /* ============================================================ */
  /* SAVE-05: reload after save-only                               */
  /* ============================================================ */
  await qa.step('SAVE-05', '设置表单保存', '保存后刷新设置页', '「已保存，尚未重启」一次性提示消失；值 1 KB 保留；横幅保持共享 profile；不再出现临时实例 profile 弹窗元素', async () => {
    await settingsPage.reload();
    await settingsPage.waitFor(`document.getElementById('settings-page') !== null`, 4000);
    await sleep(300);
    const info = await ui.js(`({
      savedNotice: Boolean(document.getElementById('settings-saved-status')),
      value: document.querySelector('input[name="max_preview_value"]')?.value,
      unit: document.querySelector('select[name="max_preview_unit"]')?.value,
      exportPages: document.querySelector('input[name="export_max_pages"]')?.value,
      banner: document.getElementById('settings-config-banner')?.innerText || '',
      ephemeralDialog: document.getElementById('settings-profile-dialog') !== null,
      profileDialogOpen: document.getElementById('settings-profile-dialog')?.open === true,
    })`);
    const shot = await ui.screenshot('35-reloaded-saved.png');
    const ok = !info.savedNotice && info.value === '1' && info.unit === 'K' && info.exportPages === '200'
      && info.banner.includes('共享 profile') && info.banner.includes(PROFILE)
      && !info.ephemeralDialog && !info.profileDialogOpen;
    return { ok, actual: `savedNotice=${info.savedNotice} 值=${info.value}${info.unit} export_pages=${info.exportPages} bannerProfile=${info.banner.includes(PROFILE)} 临时profile弹窗=${info.ephemeralDialog}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* SAVE-06: save&restart confirm (export page change), cancel    */
  /* ============================================================ */
  await qa.step('SAVE-06', '保存并重启', '展开导出组，把导出最大页数 200 改 150；真实点击「保存并重启」→ 查看确认弹窗 → 点击「取消」', '确认弹窗按钮为「确认保存并重启」，仅列「导出」组 1 项（导出最大页数 150）；取消不发重启请求、配置未落盘 150', async () => {
    await ui.js(`(() => { const g = Array.from(document.querySelectorAll('details.settings-group')).find((d) => (d.querySelector('.settings-summary-title')?.textContent || '').trim() === '导出'); g?.setAttribute('data-qa', 'group-export'); })()`);
    await ui.click('[data-qa="group-export"] > summary');
    await sleep(250);
    await ui.fill('input[name="export_max_pages"]', '150');
    const dirty = await ui.js(`document.querySelector('[data-qa="group-export"] .settings-summary-flag.is-dirty')?.textContent?.trim() || ''`);
    await ui.click('button[type="submit"][value="restart"]');
    await settingsPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2500);
    await sleep(250);
    const dialog = await ui.js(`(() => {
      const items = Array.from(document.querySelectorAll('#settings-confirm-changes-list .settings-confirm-item')).map((n) => n.textContent.replace(/\\s+/g, ' ').trim());
      const groups = Array.from(document.querySelectorAll('#settings-confirm-changes-list .settings-confirm-group')).map((g) => (g.querySelector('.settings-confirm-group-title')?.textContent?.trim() || '') + ':' + (g.querySelector('.settings-confirm-group-count')?.textContent?.trim() || ''));
      return {
        title: document.getElementById('settings-confirm-title')?.textContent?.trim(),
        desc: document.getElementById('settings-confirm-desc')?.textContent?.trim(),
        items, groups,
        confirmLabel: document.getElementById('settings-confirm-confirm')?.textContent?.trim(),
      };
    })()`);
    const shot = await ui.screenshot('36-restart-confirm.png');
    await ui.click('#settings-confirm-cancel');
    await sleep(300);
    const afterCancel = await ui.js(`({
      confirmOpen: document.getElementById('settings-confirm-dialog')?.open === true,
      form: Boolean(document.querySelector('form.settings-form')),
      pages: document.querySelector('input[name="export_max_pages"]')?.value,
      dirty: document.querySelector('[data-qa="group-export"] .settings-summary-flag.is-dirty')?.textContent?.trim() || '',
    })`);
    await sleep(400);
    const cfgRoot = await realpath(server.configDir);
    const settingsToml = join(cfgRoot, 'instances', PROFILE, 'settings.toml');
    const toml = existsSync(settingsToml) ? await readFile(settingsToml, 'utf8') : '';
    const notPersisted = !toml.includes('export_max_pages = 150');
    const serviceStillUp = await waitHttp(`${server.url}/`, 2000);
    const ok = dirty === '已修改 1 项' && dialog.confirmLabel === '确认保存并重启'
      && dialog.groups.length === 1 && dialog.groups[0] === '导出:1 项'
      && dialog.items.length === 1 && dialog.items[0].includes('导出最大页数') && dialog.items[0].includes('150')
      && !afterCancel.confirmOpen && afterCancel.form && afterCancel.pages === '150' && afterCancel.dirty === '已修改 1 项'
      && notPersisted && serviceStillUp;
    return { ok, actual: `dirty=「${dirty}」 弹窗标题=「${dialog.title}」 desc=「${dialog.desc}」 按钮=「${dialog.confirmLabel}」 groups=${dialog.groups.join(',')} items=${JSON.stringify(dialog.items)}；取消后 confirmOpen=${afterCancel.confirmOpen} form=${afterCancel.form} pages=${afterCancel.pages} dirty=「${afterCancel.dirty}」；未写入150=${notPersisted} 服务仍在线=${serviceStillUp}`, evidence: [shot] };
  });

  /* ============================================================ */
  /* SAVE-07: confirm save&restart -> session ended page + restart */
  /* ============================================================ */
  await qa.step('SAVE-07', '保存并重启', '再次点击「保存并重启」→ 点击「确认保存并重启」', '页面落到「设置会话已失效或服务已重启」提示页；主服务在同一地址重启并恢复响应；运行码/进程更新', async () => {
    oldRuntimeCode = server.runtimeCode;
    let allCookies = [];
    try {
      await settingsPage.send('Network.enable');
      const res = await settingsPage.send('Network.getAllCookies');
      allCookies = res.cookies || [];
    } catch (error) {
      await logLine('settings-save-notes.txt', `SAVE-07 cookie capture via Network.getAllCookies failed: ${error.message}`);
      try {
        const res = await settingsPage.cdp.send('Storage.getCookies');
        allCookies = res.cookies || [];
      } catch (error2) {
        await logLine('settings-save-notes.txt', `SAVE-07 cookie capture via Storage.getCookies failed: ${error2.message}`);
      }
    }
    oldCookie = allCookies.filter((c) => c.name.includes('mirador_settings_session')).map((c) => `${c.name}=${c.value}`).join('; ');
    await ui.click('button[type="submit"][value="restart"]');
    await settingsPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2500);
    await ui.click('#settings-confirm-confirm');
    let ended = false;
    try { ended = await settingsPage.waitFor(`document.body.innerText.includes('设置会话已失效或服务已重启')`, 6000); } catch { ended = false; }
    await sleep(500);
    const pageInfo = await ui.js(`({
      href: location.href,
      text: document.body.innerText,
      ended: Boolean(document.querySelector('.settings-ended-message')),
      form: Boolean(document.querySelector('form.settings-form')),
      title: document.title,
    })`);
    const shot = await ui.screenshot('37-session-ended.png');
    const httpBack = await waitHttp(`${server.url}/`, 15000);
    await sleep(1100);
    const record = refreshServerRecord(server);
    const newRuntimeCode = server.runtimeCode;
    await sleep(300);
    const oldStatus = await fetchText(`${server.settingsUrl}/settings?__mirador=settings`).then((r) => r.status).catch(() => -1);
    const ok = ended && pageInfo.ended && !pageInfo.form && pageInfo.text.includes('设置会话已失效或服务已重启')
      && httpBack && Boolean(record) && record.kind === 'profile';
    return { ok, actual: `确认后 ended=${ended} .settings-ended-message=${pageInfo.ended} form=${pageInfo.form} href=${pageInfo.href} text=「${norm(pageInfo.text).slice(0, 110)}」；主服务恢复=${httpBack}；运行码 ${oldRuntimeCode}→${newRuntimeCode}（变化=${oldRuntimeCode !== newRuntimeCode}） kind=${record?.kind}；旧 cleanURL 无会话状态=${oldStatus}`, evidence: [shot], note: `oldCookie length=${oldCookie.length}` };
  });

  /* ============================================================ */
  /* SAVE-08: old link/session dead; new link shows saved values   */
  /* ============================================================ */
  await qa.step('SAVE-08', '保存并重启', '重启后用旧链接打开、用旧会话 Cookie 访问，再生成新链接打开设置页并验证 /small.txt 行为', '旧链接 404 失效；旧 Cookie 访问 404 失效；新链接设置页显示 1 KB 与 150；重启后 /small.txt 进入轻量源码（data-source-lite=1），/doc.md 正常', async () => {
    // The settings process is started on demand: generate the new link first so the
    // old-link / old-cookie requests can reach the freshly restarted settings origin.
    const newLink = newSettingsLink(server);
    const oldFetch = await fetchText(oldLink, { redirect: 'manual' });
    const oldCookieFetch = oldCookie
      ? await fetchText(`${server.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: oldCookie } })
      : { status: -1, text: '' };
    await settingsPage.goto(newLink);
    await settingsPage.waitFor(`document.getElementById('settings-page') !== null`, 5000);
    await sleep(300);
    const info = await ui.js(`({
      h1: document.querySelector('h1')?.textContent,
      value: document.querySelector('input[name="max_preview_value"]')?.value,
      unit: document.querySelector('select[name="max_preview_unit"]')?.value,
      exportPages: document.querySelector('input[name="export_max_pages"]')?.value,
      banner: document.getElementById('settings-config-banner')?.innerText || '',
      form: Boolean(document.querySelector('form.settings-form')),
    })`);
    const shot = await ui.screenshot('38-after-restart-settings.png');
    const small = await fetchText(`${server.url}/small.txt`);
    const doc = await fetchText(`${server.url}/doc.md`);
    const smallPage = await browser.openPage();
    const sui = withUi(smallPage);
    await sui.viewport(1440, 1000);
    await smallPage.goto(`${server.url}/small.txt`);
    await sleep(400);
    const lite = await sui.js(`({
      bodyLite: document.body.dataset.sourceLite || '',
      wrapLite: document.querySelector('.source-wrap')?.getAttribute('data-source-lite') || '',
      hasNote: document.body.innerText.includes('轻量') || document.body.innerText.includes('超过'),
      hasSourceIsland: Boolean(document.querySelector('#source-island')) || document.body.dataset.islands?.includes('source') || false,
      islands: document.body.dataset.islands || '',
    })`);
    const shotLite = await sui.screenshot('39-restart-applied-lite.png');
    await smallPage.close();
    const ok = oldFetch.status === 404 && oldFetch.text.includes('设置链接无效或已过期')
      && oldCookieFetch.status === 404 && oldCookieFetch.text.includes('设置会话已失效或服务已重启')
      && info.h1 === '设置' && info.form && info.value === '1' && info.unit === 'K' && info.exportPages === '150'
      && info.banner.includes('共享 profile') && info.banner.includes(PROFILE)
      && small.status === 200 && small.text.includes('data-source-lite="1"')
      && doc.status === 200 && doc.text.includes('Settings fixture')
      && lite.wrapLite === '1';
    await logLine('settings-save-notes.txt', `SAVE-08: oldLink=${oldFetch.status} oldCookie=${oldCookieFetch.status} newLink works=${info.form} lite=${JSON.stringify(lite)}`);
    return { ok, actual: `旧链接=${oldFetch.status} 旧Cookie=${oldCookieFetch.status}；新链接 h1=${info.h1} 值=${info.value}${info.unit} pages=${info.exportPages} bannerProfile=${info.banner.includes(PROFILE)}；small.txt 200=${small.status} data-source-lite=${small.text.includes('data-source-lite="1"')} DOM wrapLite=${lite.wrapLite} bodyLite=${lite.bodyLite} islands=${lite.islands}；doc.md=${doc.status}`, evidence: [shot, shotLite] };
  });

  /* ============================================================ */
  /* SAVE-09: instance popover after restart (persistent profile)  */
  /* ============================================================ */
  await qa.step('SAVE-09', '实例信息', '重启后在普通页面真实点击实例信息按钮', '浮层显示「持久实例」、profile 名 qa-c-profile 与运行码；不泄露根目录/配置目录；外观互斥仍正常', async () => {
    const p = await browser.openPage();
    try {
      const pui = withUi(p);
      await pui.viewport(1440, 1000);
      await p.goto(`${server.url}/`);
      await p.waitFor(`document.getElementById('instance-toggle') !== null`, 3000);
      await pui.click('#instance-toggle');
      await sleep(250);
      const info = await pui.js(`(() => {
        const pop = document.getElementById('instance-pop');
        const t = pop.innerText;
        return {
          open: !pop.hidden,
          kind: pop.dataset.instanceKind,
          code: pop.dataset.instanceCode,
          text: t,
          pathLeak: t.includes(${JSON.stringify(realRoot)}) || t.includes(${JSON.stringify(server.root)}) || t.includes(${JSON.stringify(server.configDir)}),
          expanded: document.getElementById('instance-toggle').getAttribute('aria-expanded'),
        };
      })()`);
      const shot = await pui.screenshot('40-instance-popover-profile.png');
      const ok = info.open && info.kind === 'profile' && info.code === server.runtimeCode
        && info.text.includes('持久实例') && info.text.includes(PROFILE) && info.text.includes(server.runtimeCode)
        && !info.pathLeak && info.expanded === 'true';
      return { ok, actual: `open=${info.open} kind=${info.kind} code=${info.code}（当前运行码=${server.runtimeCode}） pathLeak=${info.pathLeak}；text=${norm(info.text).slice(0, 220)}`, evidence: [shot] };
    } finally {
      await p.close();
    }
  });

  /* ============================================================ */
  /* SAVE-10: copy failure feedback (current behavior)            */
  /* ============================================================ */
  await qa.step('SAVE-10', '设置页复制反馈', '注入剪贴板 writeText 拒绝 + execCommand 返回 false 后，真实点击横幅复制图标', '回退也失败时显示「复制失败」toast（当前反馈只靠 toast），页面不抛未捕获错误', async () => {
    await ui.js(`window.scrollTo(0, 0)`);
    await sleep(250);
    await ui.js(`(() => {
      window.__qaOrigExecCommand = document.execCommand;
      document.execCommand = () => false;
      try {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('qa-c clipboard denied'); } } });
      } catch (error) { window.__qaClipOverrideError = String(error); }
      return true;
    })()`);
    await ui.click('[data-copy-config="#settings-plugins-path"]');
    await sleep(400);
    const info = await ui.js(`({
      toast: document.getElementById('mirador-toast')?.textContent || '',
      role: document.getElementById('mirador-toast')?.getAttribute('role') || '',
      overrideError: window.__qaClipOverrideError || '',
      password: Boolean(document.querySelector('input[type=password]')),
    })`);
    const shot = await ui.screenshot('41-copy-failed-toast.png');
    await ui.js(`(() => { document.execCommand = window.__qaOrigExecCommand; delete window.__qaOrigExecCommand; })()`);
    const ok = info.toast === '复制失败' && info.role === 'status';
    return { ok, actual: `剪贴板与回退均被拒绝后 toast=「${info.toast}」 role=${info.role} overrideError=「${info.overrideError}」`, evidence: [shot], note: '当前失败反馈也只有 toast「复制失败」，不改变按钮状态。' };
  });

} catch (error) {
  await logLine('settings-save-notes.txt', `FATAL: ${error.stack || error}`);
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
