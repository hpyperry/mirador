import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchText, launchBrowser, openSettingsLink, sleep } from './harness.mjs';

/** Global settings page: `mirador settings-link --global`. */
export async function runGlobalSettingsScenario(check, binary) {
  const dir = await mkdtemp(join(tmpdir(), 'mirador-global-settings-'));
  const configDir = join(dir, 'config');
  const root = join(dir, 'root');
  await mkdir(configDir, { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(configDir, 'trust.toml'), `[roots.${JSON.stringify(root)}]\ntrusted = true\nsecurity_level = 1\n`);
  const env = { ...process.env, MIRADOR_CONFIG_DIR: configDir };
  const invalid = spawnSync(binary, ['settings-link', 'some-unit', '--global'], { env, encoding: 'utf8', timeout: 15000 });
  check.eq('global settings-link rejects a run-unit name', invalid.status === 0, false);
  const linkRun = spawnSync(binary, ['settings-link', '--global'], { env, encoding: 'utf8', timeout: 15000 });
  check.eq('global settings-link succeeds without a run unit', linkRun.status, 0);
  const link = (/设置页链接：(\S+)/.exec(linkRun.stdout) || [])[1] || '';
  check.eq('global settings-link prints a link', link.length > 0, true);
  try {
    const opened = await openSettingsLink(link);
    check.eq('global link opens a session', opened.status, 303);
    check.includes('global cookie is HttpOnly', opened.setCookie, 'HttpOnly');
    check.includes('global cookie is SameSite Strict', opened.setCookie, 'SameSite=Strict');
    const clean = `${new URL(link).origin}/settings?__mirador=settings`;
    const page = await fetchText(clean, { headers: { cookie: opened.cookie } });
    check.eq('global settings page loads', page.status, 200);
    check.includes('global page has its own heading', page.text, '<h1>全局设置</h1>');
    check.includes('global paths use the shared settings config banner', page.text, 'class="settings-config-banner" id="settings-config-banner"');
    check.includes('global paths use the compact path typography', page.text, 'class="settings-config-path" id="settings-plugins-path"');
    check.includes('global page edits formatter paths', page.text, 'name="formatter_path_biome"');
    check.includes('global page lists trust entries', page.text, 'name="trust_trusted_0"');
    check.includes('global page mounts the settings island', page.text, 'data-islands="settings"');
    check.includes('global page has the shared confirmation dialog', page.text, 'id="settings-confirm-dialog"');
    check.includes('global confirmation explains the restart', page.text, '保存不影响正在运行的实例，重启后生效。');
    check.eq('global page removes the plugin provider block', page.text.includes('插件提供者') || page.text.includes('plugin-provider-list'), false);
    check.includes('global formatter paths use the shared path picker', page.text, 'class="path-picker"');
    check.includes('global trust rows have editable path inputs', page.text, 'name="trust_root_0" type="text"');
    check.includes('global trust has an add button', page.text, 'id="settings-trust-add"');
    check.eq('global page omits run-unit settings fields', page.text.includes('name="settings_revision"') || page.text.includes('name="max_preview"'), false);
    const csrf = (/name="csrf" value="([^"]+)"/.exec(page.text) || [])[1] || '';
    const pluginsRevision = (/name="plugins_revision" value="([^"]*)"/.exec(page.text) || [])[1] || '';
    const trustRevision = (/name="trust_revision" value="([^"]*)"/.exec(page.text) || [])[1] || '';
    check.eq('global page exposes both revisions', csrf.length > 0 && pluginsRevision.length > 0 && trustRevision.length > 0, true);
    const form = new FormData();
    form.append('csrf', csrf);
    form.append('plugins_revision', pluginsRevision);
    form.append('trust_revision', trustRevision);
    form.append('formatter_path_biome', '/tmp/mirador-global-biome');
    form.append('trust_root_0', root);
    form.append('trust_security_0', '2');
    const saved = await fetch(clean, { method: 'POST', headers: { cookie: opened.cookie }, body: form, redirect: 'manual' });
    check.eq('global settings save succeeds', saved.status, 303);
    const pluginConfig = await readFile(join(configDir, 'plugins.toml'), 'utf8');
    check.includes('global save writes formatter path', pluginConfig, '/tmp/mirador-global-biome');
    const trustConfig = await readFile(join(configDir, 'trust.toml'), 'utf8');
    check.includes('global save writes trust state', trustConfig, 'trusted = false');
    check.includes('global save writes security level', trustConfig, 'security_level = 2');
    const savedPage = await fetchText(clean, { headers: { cookie: opened.cookie } });
    check.includes('global save shows the saved notice', savedPage.text, '全局设置已保存。');
    const staleForm = new FormData();
    for (const [key, value] of Object.entries({ csrf, plugins_revision: pluginsRevision, trust_revision: trustRevision })) staleForm.append(key, value);
    staleForm.append('formatter_path_biome', '/tmp/mirador-global-stale');
    const stale = await fetch(clean, { method: 'POST', headers: { cookie: opened.cookie }, body: staleForm, redirect: 'manual' });
    check.eq('global save rejects a stale revision', stale.status, 409);
    check.includes('global stale save explains the conflict', await stale.text(), '已被其他实例修改');
    check.eq('stale global save leaves the formatter path unchanged', (await readFile(join(configDir, 'plugins.toml'), 'utf8')).includes('/tmp/mirador-global-stale'), false);
    const missingPluginsRevisionForm = new FormData();
    missingPluginsRevisionForm.append('csrf', csrf);
    missingPluginsRevisionForm.append('trust_revision', trustRevision);
    missingPluginsRevisionForm.append('formatter_path_biome', '/tmp/mirador-global-missing-plugins-revision');
    const missingPluginsRevision = await fetch(clean, { method: 'POST', headers: { cookie: opened.cookie }, body: missingPluginsRevisionForm, redirect: 'manual' });
    check.eq('global save rejects a missing plugins_revision', missingPluginsRevision.status, 400);
    check.eq('missing plugins_revision leaves global settings unchanged', (await readFile(join(configDir, 'plugins.toml'), 'utf8')).includes('/tmp/mirador-global-missing-plugins-revision'), false);
    const missingTrustRevisionForm = new FormData();
    missingTrustRevisionForm.append('csrf', csrf);
    missingTrustRevisionForm.append('plugins_revision', pluginsRevision);
    missingTrustRevisionForm.append('formatter_path_biome', '/tmp/mirador-global-missing-trust-revision');
    const missingTrustRevision = await fetch(clean, { method: 'POST', headers: { cookie: opened.cookie }, body: missingTrustRevisionForm, redirect: 'manual' });
    check.eq('global save rejects a missing trust_revision', missingTrustRevision.status, 400);
    check.eq('missing trust_revision leaves global settings unchanged', (await readFile(join(configDir, 'plugins.toml'), 'utf8')).includes('/tmp/mirador-global-missing-trust-revision'), false);

    const newRoot = join(dir, 'root-new');
    await mkdir(newRoot, { recursive: true });
    const browser = await launchBrowser();
    const browserPage = await browser.openPage();
    try {
      await browserPage.setViewport(1440, 900);
      await browserPage.goto(link);
      check.eq(
        'browser global settings mounts the settings island',
        await browserPage.waitFor("window.__miradorIslands?.mounted.includes('settings')", 4000),
        true,
      );
      check.eq('browser global settings has no island errors', await browserPage.evaluate('window.__miradorIslands.errors.length'), 0);
      check.eq(
        'global formatter paths all use one-line path pickers',
        await browserPage.evaluate(`(() => {
          const fields = [...document.querySelectorAll('#global-settings-form .settings-field')].filter((field) => field.querySelector('.path-picker'));
          const paths = [...document.querySelectorAll('#global-settings-form input[name^="formatter_path_"]')];
          return fields.length > 0 && fields.length === paths.length && fields.every((field) => {
            const input = field.querySelector('.path-picker-input').getBoundingClientRect();
            const button = field.querySelector('.path-picker-button').getBoundingClientRect();
            return Math.abs(input.top - button.top) <= 1 && input.right <= button.x + 1 && field.querySelector('input[type="file"]');
          });
        })()`),
        true,
      );
      check.eq('global trust starts with the saved row', await browserPage.evaluate("document.querySelectorAll('[data-trust-row]').length"), 1);
      check.eq(
        'global trust keeps the path input left of the security-level select on desktop',
        await browserPage.evaluate(`(() => {
          const row = document.querySelector('[data-trust-row]');
          const path = row.querySelector('.settings-trust-path').getBoundingClientRect();
          const level = row.querySelector('.settings-trust-level').getBoundingClientRect();
          return path.y < level.bottom && path.bottom > level.y && path.right <= level.x + 1;
        })()`),
        true,
      );
      await browserPage.evaluate("document.getElementById('settings-trust-add').click()");
      check.eq(
        'adding a trust row appends and focuses its path input',
        await browserPage.evaluate(`(() => {
          const rows = [...document.querySelectorAll('[data-trust-row]')];
          return rows.length === 2 && document.activeElement === rows[1].querySelector('.settings-trust-path');
        })()`),
        true,
      );
      await browserPage.evaluate(`(() => {
        const row = [...document.querySelectorAll('[data-trust-row]')].at(-1);
        const path = row.querySelector('.settings-trust-path');
        path.value = ${JSON.stringify(newRoot)};
        path.dispatchEvent(new Event('input', { bubbles: true }));
        const level = row.querySelector('.settings-trust-level');
        level.value = '2';
        level.dispatchEvent(new Event('change', { bubbles: true }));
        document.querySelector('[data-trust-delete]').click();
        window.scrollTo(0, 400);
        window.__preInlineSave = {
          node: document.getElementById('settings-page'),
          scrollY: window.scrollY,
          trustRevision: document.querySelector('[name="trust_revision"]').value,
          pluginsRevision: document.querySelector('[name="plugins_revision"]').value,
        };
        document.querySelector('#global-settings-form button[type="submit"]').click();
      })()`);
      check.eq(
        'global save opens the confirmation dialog with the edited trust path',
        await browserPage.waitFor("document.getElementById('settings-confirm-dialog')?.open === true", 2000),
        true,
      );
      const globalConfirmText = await browserPage.evaluate("document.getElementById('settings-confirm-changes-list').innerText");
      check.includes('global confirmation lists the added trust path', globalConfirmText, newRoot);
      check.includes('global confirmation lists the removed trust path', globalConfirmText, root);
      check.includes('global confirmation labels a removed entry', globalConfirmText, '删除 Trust 目录');
      check.includes('global confirmation explains the restart', await browserPage.evaluate("document.getElementById('settings-confirm-dialog').innerText"), '保存不影响正在运行的实例，重启后生效。');
      await browserPage.evaluate(`(() => {
        window.__toastLog = {};
        new MutationObserver(() => {
          const toast = document.getElementById('mirador-toast');
          if (toast && !window.__toastLog.shownAt) window.__toastLog.shownAt = performance.now();
          if (!toast && window.__toastLog.shownAt && !window.__toastLog.removedAt) window.__toastLog.removedAt = performance.now();
        }).observe(document.body, { childList: true });
        document.getElementById('settings-confirm-confirm').click();
      })()`);
      check.eq(
        'global save succeeds in place with a success toast',
        await browserPage.waitFor("document.getElementById('mirador-toast')?.textContent === '保存成功'", 3000),
        true,
      );
      const afterGlobalSave = JSON.parse(await browserPage.evaluate(`JSON.stringify({
        dialogOpen: document.getElementById('settings-confirm-dialog').open,
        sameNode: window.__preInlineSave.node === document.getElementById('settings-page'),
        scrollY: window.scrollY,
        savedNotice: document.getElementById('settings-saved-status') !== null,
        errors: window.__miradorIslands.errors,
        trustRevision: document.querySelector('[name="trust_revision"]').value,
        pluginsRevision: document.querySelector('[name="plugins_revision"]').value,
      })`));
      check.eq('global save closes its dialog and keeps the page node', afterGlobalSave.dialogOpen === false && afterGlobalSave.sameNode, true);
      check.eq('global save keeps the scroll position', afterGlobalSave.scrollY, 400);
      check.eq('global save does not show the old page-top notice', afterGlobalSave.savedNotice, false);
      check.eq('global save refreshes both hidden revisions', afterGlobalSave.trustRevision !== JSON.parse(await browserPage.evaluate(`JSON.stringify(window.__preInlineSave)`)).trustRevision && afterGlobalSave.pluginsRevision.length > 0, true);
      await browserPage.waitFor('window.__toastLog.removedAt', 2000);
      const toastDuration = await browserPage.evaluate('window.__toastLog.removedAt - window.__toastLog.shownAt');
      check.eq('global success toast disappears within one second', toastDuration >= 900 && toastDuration <= 1150, true, `${Math.round(toastDuration)}ms`);
      const savedTrust = await readFile(join(configDir, 'trust.toml'), 'utf8');
      check.includes('saved trust config contains the new directory', savedTrust, newRoot);
      check.includes('saved trust config keeps the new trust flag', savedTrust, 'trusted = true');
      check.includes('saved trust config keeps the new security level', savedTrust, 'security_level = 2');
      check.eq('saved trust config removes the deleted directory', savedTrust.includes(`[roots.${JSON.stringify(root)}]`), false);
      await browserPage.evaluate(`(() => {
        const input = document.querySelector('[name="formatter_path_biome"]');
        input.value = '/tmp/mirador-global-browser-biome';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#global-settings-form button[type="submit"]').click();
      })()`);
      check.eq(
        'a second save after the inline save still opens the confirmation',
        await browserPage.waitFor("document.getElementById('settings-confirm-dialog')?.open === true", 2000),
        true,
      );
      await browserPage.evaluate("document.getElementById('settings-confirm-cancel').click()");
      await browserPage.evaluate(`(() => {
        for (let index = 0; index < 7; index += 1) document.getElementById('settings-trust-add').click();
      })()`);
      check.eq(
        'global trust list shows a scrollbar once its content exceeds the height limit',
        await browserPage.evaluate(`(() => {
          const list = document.getElementById('settings-trust-list');
          return list.scrollHeight > list.clientHeight && list.offsetWidth - list.clientWidth >= 8;
        })()`),
        true,
      );
      for (const [width, height] of [[768, 1024], [390, 844], [320, 720]]) {
        await browserPage.setViewport(width, height);
        await sleep(80);
        const responsive = JSON.parse(await browserPage.evaluate(`JSON.stringify({
          docWidth: document.documentElement.scrollWidth,
          addVisible: (() => { const span = document.querySelector('#settings-trust-add span:not(.icon)'); return Boolean(span) && getComputedStyle(span).display !== 'none' && span.textContent === '添加'; })(),
          row: (() => { const r = document.querySelector('[data-trust-row]'); const p = r.querySelector('.settings-trust-path').getBoundingClientRect(); const l = r.querySelector('.settings-trust-level').getBoundingClientRect(); return { pathBottom: p.bottom, levelY: l.y }; })(),
        })`));
        check.eq(`global settings has no horizontal overflow at ${width}px`, responsive.docWidth <= width, true);
        check.eq(`global trust add label stays visible at ${width}px`, responsive.addVisible, true);
        if (width <= 390) {
          check.eq(`global trust row wraps to two lines at ${width}px`, responsive.row.pathBottom <= responsive.row.levelY + 1, true);
        }
      }
      await browserPage.close();
    } finally {
      await browser.close();
    }
  } finally {
    await writeFile(join(configDir, 'run', 'global-settings.settings.stop'), '').catch(() => {});
    await sleep(500);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
