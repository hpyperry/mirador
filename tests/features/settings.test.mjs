import {
  FIXTURES,
  startServer,
  launchBrowser,
  fetchText,
  waitHttp,
  sleep,
  newSettingsLink,
  openSettingsLink,
  settingsCleanUrl,
} from './harness.mjs';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { settingsField, settingsText, settingsFormValues, postSettings, readSettingsPage } from './settings-helpers.mjs';
import { runGlobalSettingsScenario } from './settings-global.mjs';
import { runRunCliScenario } from './settings-run-cli.mjs';
import { runNamedSettingsLinkScenario } from './settings-named-link.mjs';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'settings/root') });
  const browser = await launchBrowser({ ignoreCertificateErrors: true });
  try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/`);
    check.eq('topbar has no settings button', await page.evaluate(`document.getElementById('settings-open') === null`), true);
    check.eq('home page has no settings link', (await page.html()).includes('settings?__mirador=settings'), false);
    check.eq('run unit has a settings.toml', Boolean(server.settingsPath && server.settingsPath.endsWith(join('instances', server.unitName, 'settings.toml'))), true);

    check.eq('main origin has no settings route', (await fetchText(`${server.url}/settings?__mirador=settings`)).status, 404);
    const closed = await fetchText(settingsCleanUrl(server));
    check.eq('settings page requires a link', closed.status, 404);
    check.eq('settings content hidden without a link', closed.text.includes('settings-form'), false);
    check.includes('expired settings page explains session state', closed.text, '设置链接已失效');
    check.includes('expired settings page names the run unit', closed.text, `mirador settings-link ${server.unitName}`);
    check.eq('settings origin unmarked settings is 404', (await fetch(`${server.settingsUrl}/settings`)).status, 404);
    check.eq('settings origin does not expose root files', (await fetchText(`${server.settingsUrl}/small.txt`)).status, 404);

    const link = newSettingsLink(server);
    const opened = await openSettingsLink(link);
    check.eq('opening link redirects', opened.status, 303);
    check.eq('link redirects to clean settings url', opened.location, '/settings?__mirador=settings');
    check.eq('link sets a session cookie', opened.cookie.startsWith('mirador_settings_session_'), true);
    check.includes('session cookie is httpOnly', opened.setCookie, 'HttpOnly');
    check.includes('session cookie is same-site strict', opened.setCookie, 'SameSite=Strict');
    check.eq('session cookie is not persistent', opened.setCookie.includes('Max-Age'), false);
    const cookie = opened.cookie;
    const reused = await openSettingsLink(link);
    check.eq('settings link can be reopened within ttl', reused.status, 303);
    check.eq('first session stays valid after reopening link', (await fetchText(settingsCleanUrl(server), { headers: { cookie } })).status, 200);
    check.eq('reopened session is valid too', (await fetchText(settingsCleanUrl(server), { headers: { cookie: reused.cookie } })).status, 200);

    const settingsPage = await fetchText(settingsCleanUrl(server), { headers: { cookie } });
    check.eq('run-unit settings page loads', settingsPage.status, 200);
    const settingsHtml = settingsPage.text;
    check.includes('settings page has heading', settingsHtml, '<h1>设置</h1>');
    check.includes('settings page is standalone', settingsHtml, 'settings-standalone-card');
    check.eq('settings page has no site topbar', settingsHtml.includes('class="topbar"'), false);
    check.eq('settings page has no nav panel or search', settingsHtml.includes('id="nav-panel"') || settingsHtml.includes('id="search-pop"'), false);
    check.includes('settings page mounts only the settings island', settingsHtml, 'data-islands="settings"');
    check.includes('settings page shows the run-unit name', settingsText(settingsHtml, 'settings-unit-name'), server.unitName);
    check.eq('run-unit settings page has no profile dialog', settingsHtml.includes('id="settings-profile-dialog"'), false);
    check.eq('run-unit settings page has no profile name field', /name="profile_name"/.test(settingsHtml), false);
    check.eq('removed settings port is not rendered', settingsHtml.includes('name="settings_port"'), false);
    check.eq('removed port tries is not rendered', settingsHtml.includes('name="port_tries"'), false);
    check.includes('settings form renders max preview', settingsHtml, 'name="max_preview"');
    check.eq('run-unit settings page omits the global formatter upload limit', settingsHtml.includes('format_max_upload_bytes'), false);
    check.includes('settings page has save-and-restart action', settingsHtml, '保存并重启');
    check.includes('settings page has plain save action', settingsHtml, 'value="save"');
    check.eq('settings page has no run-unit kind badge after the heading', /class="settings-config-kind/.test(settingsHtml), false);
    check.includes('settings page exposes session expiry timer', settingsHtml, 'data-session-ms="');
    check.includes('settings CSP blocks framing', settingsPage.headers.get('content-security-policy') || '', "frame-ancestors 'none'");
    check.eq('settings sends X-Frame-Options DENY', settingsPage.headers.get('x-frame-options'), 'DENY');

    const base = settingsFormValues(settingsHtml);
    const invalidSize = await postSettings(server, cookie, { ...base, action: 'save', max_preview: 'bad' });
    check.eq('settings rejects invalid max-preview', invalidSize.status, 400);
    const missingRoot = await postSettings(server, cookie, { ...base, action: 'save', root: join(server.root, 'missing-root') });
    check.eq('settings rejects a missing root', missingRoot.status, 400);
    check.includes('missing root explains the failure', await missingRoot.text(), '根目录不存在');
    const badCsrf = await postSettings(server, cookie, { ...base, csrf: 'wrong', action: 'save' });
    check.eq('settings rejects bad csrf', badCsrf.status, 403);

    const saveOnly = await postSettings(server, cookie, { ...base, action: 'save', max_preview: '2K' });
    check.eq('settings save without restart redirects', saveOnly.status, 303);
    check.eq('save without restart returns to clean url', saveOnly.headers.get('location'), '/settings?__mirador=settings');
    const savedToml = await readFile(server.settingsPath, 'utf8');
    check.includes('save without restart persists to run-unit settings.toml', savedToml, 'max_preview = "2K"');
    const savedPage = await fetchText(settingsCleanUrl(server), { headers: { cookie } });
    check.eq('save without restart keeps the session', savedPage.status, 200);
    check.includes('save without restart shows the saved notice', savedPage.text, '设置已保存。');
    check.includes('save without restart shows the new value', savedPage.text, 'value="2"');
    const beforeRestart = await fetchText(`${server.url}/small.txt`);
    check.eq('save without restart does not apply the new value yet', beforeRestart.text.includes('data-source-lite="1"'), false);

    const savedHtml = savedPage.text;
    await writeFile(server.settingsPath, `${savedToml}\n# external change\n`);
    const stale = await postSettings(server, cookie, { ...settingsFormValues(savedHtml), action: 'save', max_preview: '3K' });
    check.eq('stale settings_revision is rejected', stale.status, 409);
    check.includes('stale revision explains the conflict', await stale.text(), '已被其他实例修改');
    check.eq('stale save does not overwrite the file', (await readFile(server.settingsPath, 'utf8')).includes('max_preview = "3K"'), false);
    const missingRevisionValues = { ...settingsFormValues(savedHtml), action: 'save', max_preview: '4K' };
    delete missingRevisionValues.settings_revision;
    const missingRevision = await postSettings(server, cookie, missingRevisionValues);
    check.eq('settings save without settings_revision is rejected', missingRevision.status, 400);
    check.includes('missing settings_revision explains the failure', await missingRevision.text(), '缺少配置版本');
    check.eq('missing revision does not write settings', (await readFile(server.settingsPath, 'utf8')).includes('max_preview = "4K"'), false);

    const refreshed = await readSettingsPage(server, cookie);
    check.includes('refreshed settings page reads the disk value', refreshed, 'value="2"');
    const restart = await postSettings(server, cookie, { ...settingsFormValues(refreshed), action: 'restart' });
    check.eq('settings save-and-restart redirects', restart.status, 303);
    await sleep(700);
    check.eq('server answers after restart', await waitHttp(`${server.url}/`, 8000), true);
    const after = await fetchText(`${server.url}/small.txt`);
    check.includes('restart applied the saved max-preview', after.text, 'data-source-lite="1"');
    check.eq('old session is invalid after restart', await fetchText(settingsCleanUrl(server), { headers: { cookie } }).then((r) => r.status === 404).catch(() => true), true);

    const newLink = newSettingsLink(server);
    const reopened = await openSettingsLink(newLink);
    check.eq('new link works after restart', reopened.status, 303);
    const afterPage = await readSettingsPage(server, reopened.cookie);
    check.includes('page shows the saved value after restart', afterPage, 'value="2"');
    check.includes('page shows the run-unit name after restart', settingsText(afterPage, 'settings-unit-name'), server.unitName);

    await page.setViewport(1440, 900);
    await page.goto(newLink);
    check.eq('browser opens the run-unit settings page', await page.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
    check.eq('browser settings page has no site topbar', await page.evaluate(`document.querySelector('.topbar') === null`), true);
    check.eq('browser lands on the clean settings url', await page.evaluate(`location.search`), '?__mirador=settings');
    await page.reload();
    check.eq('settings reload keeps the session', await page.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
    check.eq(
      'settings island mounts after the reload',
      await page.waitFor("window.__miradorIslands?.mounted.includes('settings')", 3000),
      true,
    );
    check.eq('instance settings has no island errors', await page.evaluate('window.__miradorIslands.errors.length'), 0);
    check.eq(
      'settings page exposes every field help trigger with a matching panel',
      await page.evaluate(`(() => {
        const triggers = [...document.querySelectorAll('#settings-page .field-help-trigger')];
        const panels = [...document.querySelectorAll('#settings-page .field-help')];
        const ids = new Set(triggers.map((trigger) => trigger.getAttribute('aria-controls')));
        return triggers.length === 53 && panels.length === 53 && ids.size === 53 &&
          triggers.every((trigger) => document.getElementById(trigger.getAttribute('aria-controls') || '')?.classList.contains('field-help')) &&
          panels.every((panel) => ids.has(panel.id) && Boolean(panel.querySelector('.field-help__meaning')?.textContent?.trim()));
      })()`),
      true,
    );
    const preInlineSave = JSON.parse(await page.evaluate(`JSON.stringify({
      settingsRevision: document.querySelector('[name="settings_revision"]').value,
      hasBadge: document.querySelector('#settings-config-banner .settings-config-kind') !== null,
    })`));
    check.eq('instance settings no longer renders the run-unit badge', preInlineSave.hasBadge, false);
    await page.evaluate(`(() => {
      const input = document.querySelector('input[name="max_preview_value"]');
      input.value = '3';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      window.scrollTo(0, 300);
      window.__preInlineSave = {
        node: document.getElementById('settings-page'),
        scrollY: window.scrollY,
        settingsRevision: document.querySelector('[name="settings_revision"]').value,
      };
      document.querySelector('form.settings-form button[value="save"]').click();
    })()`);
    check.eq(
      'instance save opens the confirmation dialog',
      await page.waitFor("document.getElementById('settings-confirm-dialog')?.open === true", 2000),
      true,
    );
    await page.evaluate(`(() => {
      window.__toastLog = {};
      new MutationObserver(() => {
        const toast = document.getElementById('mirador-toast');
        if (toast && !window.__toastLog.shownAt) window.__toastLog.shownAt = performance.now();
        if (!toast && window.__toastLog.shownAt && !window.__toastLog.removedAt) window.__toastLog.removedAt = performance.now();
      }).observe(document.body, { childList: true });
      document.getElementById('settings-confirm-confirm').click();
    })()`);
    check.eq(
      'instance save succeeds in place with a success toast',
      await page.waitFor("document.getElementById('mirador-toast')?.textContent === '保存成功'", 3000),
      true,
    );
    const afterInstanceSave = JSON.parse(await page.evaluate(`JSON.stringify({
      dialogOpen: document.getElementById('settings-confirm-dialog').open,
      sameNode: window.__preInlineSave.node === document.getElementById('settings-page'),
      scrollY: window.scrollY,
      savedNotice: document.getElementById('settings-saved-status') !== null,
      settingsRevision: document.querySelector('[name="settings_revision"]').value,
      errors: window.__miradorIslands.errors,
    })`));
    check.eq('instance save closes its dialog and keeps the page node', afterInstanceSave.dialogOpen === false && afterInstanceSave.sameNode, true);
    check.eq('instance save keeps the scroll position', afterInstanceSave.scrollY, 300);
    check.eq('instance save does not show a page-top saved notice', afterInstanceSave.savedNotice, false);
    check.eq('instance save refreshes the hidden settings revision', afterInstanceSave.settingsRevision !== preInlineSave.settingsRevision, true);
    await page.waitFor('window.__toastLog.removedAt', 2000);
    const instanceToastDuration = await page.evaluate('window.__toastLog.removedAt - window.__toastLog.shownAt');
    check.eq('instance success toast disappears within one second', instanceToastDuration >= 900 && instanceToastDuration <= 1150, true, `${Math.round(instanceToastDuration)}ms`);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  await runRunCliScenario(check, server.binary);
  await runNamedSettingsLinkScenario(check, server);
  await runGlobalSettingsScenario(check, server.binary);
}
