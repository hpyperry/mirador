import { FIXTURES, startServer, launchBrowser, fetchText, waitHttp, sleep, hasCommand, newSettingsLink, openSettingsLink, freePort, readRuntimeRecords, refreshServerRecord } from './harness.mjs';
import { join } from 'node:path';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chmod, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import https from 'node:https';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { runInstancesCliScenarios, runRuntimeScenarios } from './settings-runtime-scenarios.mjs';
import { settingsField, settingsText, settingsChecked, settingsSelected, settingsFormValues, postSettings, readSettingsPage, trustRootSections } from './settings-helpers.mjs';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'settings/root') });
  const browser = await launchBrowser({ ignoreCertificateErrors: true });
  try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/`);
    check.eq('topbar has no settings button', await page.evaluate(`document.getElementById('settings-open') === null`), true);
    const homeHtml = await page.html();
    check.eq('home page has no settings link', homeHtml.includes('settings?__mirador=settings'), false);
    check.eq('settings origin uses a separate port', new URL(server.settingsUrl).port !== String(server.port), true);

    const mainSettingsUrl = `${server.url}/settings?__mirador=settings`;
    check.eq('main origin has no settings route', (await fetchText(mainSettingsUrl)).status, 404);
    const cleanUrl = `${server.settingsUrl}/settings?__mirador=settings`;
    const closed = await fetchText(cleanUrl);
    check.eq('settings page requires one-time link', closed.status, 404);
    check.eq('settings content hidden without link', closed.text.includes('settings-form'), false);
    check.includes('expired settings page explains session state', closed.text, '设置链接已失效');
    check.includes('expired settings page gives settings-link command', closed.text, `mirador settings-link ${server.runtimeCode}`);
    check.eq('settings origin unmarked settings is 404', (await fetch(`${server.settingsUrl}/settings`)).status, 404);
    check.eq('removed unlock endpoint is gone', (await fetch(`${server.settingsUrl}/settings/unlock?__mirador=settings`)).status, 404);
    check.eq('unmarked settings path on main is a file path', (await fetch(`${server.url}/settings`)).status, 404);
    check.eq('settings origin does not expose root files', (await fetchText(`${server.settingsUrl}/small.txt`)).status, 404);

    const cli = spawnSync(server.binary, ['settings-link', server.runtimeCode], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
    });
    check.eq('cli settings-link command succeeds', cli.status, 0);
    check.includes('cli prints settings link', cli.stdout, '设置页链接：');
    check.includes('cli prints link expiry', cli.stdout, '10 分钟内有效，可重复打开；保存并重启后失效');
    const cliLink = (/设置页链接：(\S+)/.exec(cli.stdout) || [])[1] || '';
    check.eq('cli link targets settings origin', cliLink.startsWith(`${cleanUrl}&access=`), true);
    const opened = await openSettingsLink(cliLink);
    check.eq('opening one-time link redirects', opened.status, 303);
    check.eq('link redirects to clean settings url', opened.location, '/settings?__mirador=settings');
    check.eq('link sets session cookie', opened.cookie.startsWith('mirador_settings_session_'), true);
    check.includes('session cookie is httpOnly', opened.setCookie, 'HttpOnly');
    check.includes('session cookie is same-site strict', opened.setCookie, 'SameSite=Strict');
    check.eq('session cookie is not persistent', opened.setCookie.includes('Max-Age'), false);
    let cookie = opened.cookie;

    const reused = await openSettingsLink(cliLink);
    check.eq('settings link can be reopened within ttl', reused.status, 303);
    check.eq('reopened link sets a new session cookie', reused.cookie.startsWith('mirador_settings_session_'), true);
    check.eq('first session stays valid after reopening link', (await fetchText(cleanUrl, { headers: { cookie } })).status, 200);
    check.eq('reopened session is valid too', (await fetchText(cleanUrl, { headers: { cookie: reused.cookie } })).status, 200);

    const settingsPage = await fetchText(cleanUrl, { headers: { cookie } });
    check.eq('unlocked settings page loads', settingsPage.status, 200);
    const settingsHtml = settingsPage.text;
    check.includes('settings standalone page has heading', settingsHtml, '<h1>设置</h1>');
    check.includes('settings standalone page has settings card', settingsHtml, 'settings-standalone-card');
    check.includes('settings standalone page excludes site topbar', settingsHtml.includes('class="topbar"'), false);
    check.includes('settings standalone page excludes nav panel', settingsHtml.includes('id="nav-panel"'), false);
    check.includes('settings standalone page excludes search', settingsHtml.includes('id="search-pop"'), false);
    check.includes('settings standalone page only mounts settings island', settingsHtml.includes('data-islands="settings"'), true);
    check.includes('settings page exposes session expiry timer', settingsHtml.includes('data-session-ms="'), true);
    check.includes('settings page has save-and-restart action', settingsHtml, '保存并重启');
    check.includes('settings page has plain save action', settingsHtml, 'value="save"');
    check.includes('settings CSP blocks framing', settingsPage.headers.get('content-security-policy') || '', "frame-ancestors 'none'");
    check.eq('settings sends X-Frame-Options DENY', settingsPage.headers.get('x-frame-options'), 'DENY');
    check.includes('settings form rendered', settingsHtml, 'name="max_preview"');
    check.includes('settings shows current HTTP TLS state', settingsHtml, '当前监听：HTTP。未配置 TLS。');
    check.eq('settings hides TLS clear checkbox when HTTP', settingsHtml.includes('name="tls_clear"'), false);
    check.eq('size fields default to numeric value and selected unit', /name="max_preview_value"[^>]*value="20"/.test(settingsHtml) && /name="max_preview_unit"[^>]*>[\s\S]*?<option value="M" selected>MB/.test(settingsHtml), true);
    check.eq('listen scope uses two-option select', /<select name="host"[^>]*>[\s\S]*?<option value="127\.0\.0\.1"[^>]*>仅本机[\s\S]*?<option value="0\.0\.0\.0"[^>]*>对外开放/.test(settingsHtml), true);
    check.includes('settings form exposes settings port', settingsHtml, 'name="settings_port"');
    check.includes('settings shows prominent config file banner', settingsHtml, 'id="settings-config-banner"');
    check.includes('settings banner shows ephemeral instance', settingsHtml, '临时实例');
    check.eq('settings banner ephemeral hides profile and file state rows', settingsHtml.includes('<dt>Profile</dt>') || settingsHtml.includes('<dt>配置文件</dt>') || settingsHtml.includes('<dt>配置来源</dt>'), false);
    check.includes('settings banner shows shared config', settingsHtml, '共享配置');
    check.eq('ephemeral instance has no config dir', server.instanceDir, null);
    check.eq('ephemeral instance has no settings.toml path', server.settingsPath, null);
    check.includes('settings page has profile dialog for ephemeral', settingsHtml, 'id="settings-profile-dialog"');
    check.includes('settings profile dialog has name input', settingsHtml, 'id="settings-profile-input"');
    check.eq('settings page has no inline profile name input', /<input[^>]*name="profile_name"/.test(settingsHtml), false);
    check.eq('settings profile dialog lives outside settings form', settingsHtml.indexOf('id="settings-profile-dialog"') > settingsHtml.indexOf('</form>'), true);
    check.eq('settings banner omits settings dir for ephemeral', settingsHtml.includes('id="settings-config-path"'), false);
    check.includes('settings banner shows plugins.toml path', settingsHtml, 'plugins.toml');
    check.includes('settings banner shows trust.toml path', settingsHtml, 'trust.toml');
    check.eq('settings root field is editable', /name="root"[^>]*readonly|readonly[^>]*name="root"/.test(settingsHtml), false);
    check.eq('settings page has theme/palette bootstrap before stylesheet', settingsHtml.indexOf("localStorage.getItem('mirador-theme')") > 0 && settingsHtml.indexOf("localStorage.getItem('mirador-theme')") < settingsHtml.indexOf('/_assets/app.css'), true);
    const homePage = await fetchText(`${server.url}/`);
    check.eq('main page no longer renders instance footer', homePage.text.includes('class="app-foot"'), false);
    check.includes('topbar has instance info button', homePage.text, 'id="instance-toggle"');
    check.includes('topbar instance info button follows appearance toggle', homePage.text.indexOf('id="instance-toggle"') > homePage.text.indexOf('id="appearance-toggle"'), true);
    check.includes('topbar info button is outside appearance pop', homePage.text.indexOf('id="instance-pop"') > homePage.text.indexOf('id="appearance-pop"'), true);
    const infoPop = (/<div class="instance-pop"[\s\S]*?<\/div><\/div><\/div>/.exec(homePage.text) || [''])[0];
    check.includes('instance info pop marks ephemeral kind', infoPop, 'data-instance-kind="ephemeral"');
    check.includes('instance info pop shows runtime code', infoPop, `data-instance-code="${server.runtimeCode}"`);
    check.includes('instance info pop shows ephemeral label', infoPop, '临时实例');
    check.includes('instance info pop shows memory profile state', infoPop, '无（仅内存配置）');
    check.eq('instance info pop omits the settings link command', infoPop.includes('mirador settings-link'), false);
    check.eq('instance info pop omits absolute root and config paths', infoPop.includes(server.root) || infoPop.includes(server.configDir), false);
    await page.evaluate(`document.getElementById('instance-toggle').click()`);
    check.eq('instance info button opens popover', await page.waitFor(`document.getElementById('instance-pop')?.hidden === false`, 2000), true);
    check.eq('instance info popover shows runtime code in browser', await page.evaluate(`document.getElementById('instance-pop').textContent.includes(${JSON.stringify(server.runtimeCode)})`), true);
    await page.evaluate(`document.getElementById('appearance-toggle').click()`);
    check.eq('opening appearance closes instance popover', await page.evaluate(`document.getElementById('instance-pop').hidden === true && document.getElementById('appearance-pop').hidden === false`), true);
    await page.evaluate(`document.getElementById('instance-toggle').click()`);
    check.eq('opening instance info closes appearance popover', await page.evaluate(`document.getElementById('appearance-pop').hidden === true && document.getElementById('instance-pop').hidden === false`), true);
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    check.eq('escape closes instance info popover', await page.evaluate(`document.getElementById('instance-pop').hidden === true`), true);
    await page.evaluate(`document.getElementById('instance-toggle').click()`);
    await page.evaluate(`document.body.click()`);
    check.eq('outside click closes instance info popover', await page.evaluate(`document.getElementById('instance-pop').hidden === true`), true);
    const instancesCli = spawnSync(server.binary, ['instances'], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
    });
    check.eq('instances command succeeds', instancesCli.status, 0);
    check.includes('instances lists runtime code', instancesCli.stdout, server.runtimeCode);
    check.includes('instances lists root directory', instancesCli.stdout, server.root);
    check.includes('instances lists main address', instancesCli.stdout, `http://127.0.0.1:${server.port}`);
    check.includes('instances lists settings origin', instancesCli.stdout, server.settingsUrl);
    check.includes('instances lists ephemeral type', instancesCli.stdout, '临时');
    check.includes('instances lists ephemeral config marker', instancesCli.stdout, '无（内存配置）');
    check.eq('instances omits ephemeral config dir', instancesCli.stdout.includes('instances/'), false);
    check.eq('settings config banner omits caption badge and shared note', settingsHtml.includes('settings-config-caption') || settingsHtml.includes('settings-config-badge') || settingsHtml.includes('所有实例共用'), false);
    check.eq('ephemeral config banner omits explanatory footnote', settingsHtml.includes('临时实例只保存在内存，退出即丢失'), false);
    check.eq('settings removes old subtitle text', settingsHtml.includes('设置保存到配置文件，重启服务后生效'), false);
    check.eq('settings removes old meta text', settingsHtml.includes('命令行的持久化配置'), false);
    check.includes('settings form uploads multipart', settingsHtml, 'enctype="multipart/form-data"');
    check.includes('TLS uses file picker', settingsHtml, 'type="file" name="tls_cert_file"');
    check.includes('TLS offers manual cert path input', settingsHtml, 'name="tls_cert_path"');
    check.includes('TLS offers manual key path input', settingsHtml, 'name="tls_key_path"');
    check.includes('formatter config offers executable upload input', settingsHtml, 'type="file" name="formatter_file_biome"');
    check.eq('settings page has csrf token', /name="csrf" value="[^"]+"/.test(settingsHtml), true);
    const settingsAsset = await fetch(`${server.settingsUrl}/_assets/app.css?__mirador=asset&v=x`);
    check.eq('settings assets load on settings origin', settingsAsset.status, 200);
    check.eq('settings assets send immutable cache', settingsAsset.headers.get('cache-control') || '', 'public, max-age=31536000, immutable');
    check.eq('settings assets send nosniff', settingsAsset.headers.get('x-content-type-options') || '', 'nosniff');
    check.eq('settings assets reject missing marker', (await fetch(`${server.settingsUrl}/_assets/app.css`)).status, 404);
    const token = (/name="csrf" value="([^"]+)"/.exec(settingsHtml) || [])[1] || '';

    const ping = await fetch(`${cleanUrl}&ping=1`, { headers: { cookie } });
    check.eq('settings ping ok with session', ping.status, 200);
    check.eq('settings ping sends nosniff', ping.headers.get('x-content-type-options') || '', 'nosniff');
    check.eq('settings ping sends content-length', ping.headers.get('content-length') || '', '2');
    const pingAnon = await fetch(`${cleanUrl}&ping=1`);
    check.eq('settings ping hidden without session', pingAnon.status, 404);
    const profileCheck = await fetch(`${cleanUrl}&check_profile=header-probe`, { headers: { cookie } });
    const profileCheckBody = await profileCheck.text();
    check.eq('profile check ok with session', profileCheck.status, 200);
    check.eq('profile check sends nosniff', profileCheck.headers.get('x-content-type-options') || '', 'nosniff');
    check.eq('profile check sends content-length', profileCheck.headers.get('content-length') || '', String(Buffer.byteLength(profileCheckBody)));

    const post = (body, headers = {}) => {
      const form = new FormData();
      for (const [key, value] of Object.entries(body)) {
        if (value !== undefined) form.append(key, value);
      }
      return fetch(cleanUrl, {
        method: 'POST',
        headers: { cookie, ...headers },
        body: form,
        redirect: 'manual',
      });
    };
    const postJson = (body, headers = {}) => post(body, { accept: 'application/json', ...headers });
    const readJson = async (response) => {
      const text = await response.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // Leave body null so the assertion below reports the unexpected HTML.
      }
      return {
        status: response.status,
        contentType: response.headers.get('content-type') || '',
        text,
        body,
      };
    };
    const base = {
      csrf: token,
      host: '127.0.0.1',
      port: String(server.port),
      port_tries: '0',
      html_port: '',
      settings_port: '',
      root: server.root,
      profile_name: 'main',
      max_preview: '1K',
      export_max_bytes: '50M',
      export_max_pages: '200',
      export_max_depth: '16',
      security_level: '0',
      trusted: 'on',
      action: 'restart',
    };
    check.eq('settings rejects save without session', (await fetch(cleanUrl, {
      method: 'POST',
      body: new FormData(),
      redirect: 'manual',
    })).status, 404);
    const noCsrf = await post({ ...base, csrf: 'wrong' });
    check.eq('settings rejects bad csrf', noCsrf.status, 403);
    const badOrigin = await post(base, { origin: 'http://evil.example' });
    check.eq('settings rejects cross origin', badOrigin.status, 403);
    const invalid = await post({ ...base, max_preview: 'bad' });
    check.eq('settings rejects invalid max-preview', invalid.status, 400);
    const conflict = await post({ ...base, settings_port: String(server.port) });
    check.eq('settings rejects settings port equal to main port', conflict.status, 400);
    const conflictHtml = await conflict.text();
    check.includes('settings port conflict explains in Chinese', conflictHtml, '设置页端口不能与监听端口相同');
    const htmlConflict = await post({ ...base, html_port: String(server.port) });
    check.eq('settings rejects html port equal to main port', htmlConflict.status, 400);
    check.includes('html port conflict explains in Chinese', await htmlConflict.text(), 'HTML 第二 origin 端口不能与监听端口相同');
    check.eq('failed port preflight creates no profile', existsSync(join(server.configDir, 'instances', 'main')), false);
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const blockedPort = blocker.address().port;
    try {
      const occupied = await post({ ...base, port: String(blockedPort) });
      check.eq('settings rejects occupied listen port before restart', occupied.status, 400);
      const occupiedHtml = await occupied.text();
      check.includes('occupied port explains in Chinese', occupiedHtml, '无法监听');
      check.includes('occupied port fallback reopens confirmation', occupiedHtml, 'data-open-confirm="1"');
      check.includes('occupied port fallback keeps pending restart action', occupiedHtml, 'data-confirm-action="restart"');
      check.includes('occupied port fallback marks the failing field', occupiedHtml, 'data-confirm-field="port"');
      check.includes('occupied port fallback preserves the submitted port', occupiedHtml, `value="${blockedPort}"`);
      check.includes('occupied port fallback keeps the error inside the dialog', occupiedHtml, 'id="settings-confirm-error" role="alert"');
      check.eq('occupied port fallback moves no error outside the dialog', occupiedHtml.includes('source-notice settings-error'), false);
      const occupiedJson = await readJson(
        await postJson({ ...base, port: String(blockedPort), action: 'restart' }),
      );
      check.eq('occupied listen port returns a JSON validation error', occupiedJson.status, 400);
      check.includes('occupied port JSON error uses application/json', occupiedJson.contentType, 'application/json');
      check.eq('occupied port JSON error explains the failure', occupiedJson.body?.error?.includes('无法监听'), true);
      check.eq('occupied port JSON error maps to the port field', occupiedJson.body?.field, 'port');
      check.eq('occupied port JSON error targets the confirmation dialog', occupiedJson.body?.dialog, 'confirm');
      check.eq('occupied port JSON error is not an HTML document', occupiedJson.text.includes('<html') || occupiedJson.text.includes('<dialog'), false);
      const occupiedHtmlPort = await post({ ...base, html_port: String(blockedPort) });
      check.eq('settings rejects occupied html port before restart', occupiedHtmlPort.status, 400);
      check.includes('occupied html port explains in Chinese', await occupiedHtmlPort.text(), '无法监听 HTML 第二 origin 端口');
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
    const readJsonError = async (overrides = {}, headers = {}) =>
      readJson(await postJson({ ...base, ...overrides }, headers));
    const missingRootJson = await readJsonError({ root: join(tmpdir(), 'mirador-missing-root-225') });
    check.eq('missing root returns a JSON validation error', missingRootJson.status, 400);
    check.eq('missing root JSON error maps to the root field', missingRootJson.body?.field, 'root');
    check.eq('missing root JSON error explains the failure', missingRootJson.body?.error?.includes('根目录不存在'), true);
    const badTlsJson = await readJsonError({
      tls_cert_path: join(tmpdir(), 'mirador-missing-cert-225.pem'),
      tls_key_path: join(tmpdir(), 'mirador-missing-key-225.pem'),
    });
    check.eq('invalid TLS returns a JSON validation error', badTlsJson.status, 400);
    check.eq('invalid TLS JSON error maps to the cert field', badTlsJson.body?.field, 'tls_cert_path');
    check.eq('invalid TLS JSON error explains the failure', badTlsJson.body?.error?.includes('TLS 配置无效'), true);
    const invalidSizeJson = await readJsonError({ max_preview: 'bad' });
    check.eq('invalid size returns a JSON validation error', invalidSizeJson.status, 400);
    check.eq('invalid size JSON error maps to the numeric size field', invalidSizeJson.body?.field, 'max_preview_value');
    check.eq('invalid size JSON error explains the failure', invalidSizeJson.body?.error?.includes('--max-preview'), true);
    const portConflictJson = await readJsonError({ settings_port: String(server.port) });
    check.eq('port conflict returns a JSON validation error', portConflictJson.status, 400);
    check.eq('port conflict JSON error maps to the settings port field', portConflictJson.body?.field, 'settings_port');
    const htmlConflictJson = await readJsonError({ html_port: String(server.port) });
    check.eq('html port conflict JSON error maps to the html port field', htmlConflictJson.body?.field, 'html_port');
    const badCsrfJson = await readJsonError({ csrf: 'wrong' });
    check.eq('bad csrf returns a JSON error', badCsrfJson.status, 403);
    check.eq('bad csrf JSON error has no HTML page', badCsrfJson.body?.error, '设置请求已失效，请刷新设置页后重试');
    const badOriginJson = await readJsonError({}, { origin: 'http://evil.example' });
    check.eq('cross-origin submit returns a JSON error', badOriginJson.status, 403);
    check.eq('cross-origin JSON error explains itself', badOriginJson.body?.error, '不允许的跨站提交');
    const noSessionJsonResponse = await fetch(cleanUrl, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new FormData(),
      redirect: 'manual',
    });
    const noSessionJson = await readJson(noSessionJsonResponse);
    check.eq('missing session returns a JSON error', noSessionJson.status, 404);
    check.eq('missing session JSON error explains expiry', noSessionJson.body?.error?.includes('设置链接已失效') && noSessionJson.body?.error?.includes(`mirador settings-link ${server.runtimeCode}`), true);
    check.eq('JSON validation failures create no profile', existsSync(join(server.configDir, 'instances', 'main')), false);
    const stalePlugin = await post({
      ...base,
      plugins_form: '1',
      format_paths_form: '1',
      plugins_revision: 'stale-revision',
      'plugin:format-prettier': 'on',
    });
    check.eq('stale plugin config revision is rejected', stalePlugin.status, 409);
    check.includes('stale plugin config explains conflict', await stalePlugin.text(), '已被其他实例修改');
    const noProfile = await post({ ...base, profile_name: undefined, action: 'save', max_preview: '2K' });
    check.eq('ephemeral save requires profile name', noProfile.status, 400);
    const noProfileHtml = await noProfile.text();
    check.includes('ephemeral save explains profile requirement in dialog', noProfileHtml, '请填写 profile 名称');
    check.includes('missing profile keeps dialog open from server', noProfileHtml, 'data-open="1"');
    check.eq('missing profile error stays inside dialog', noProfileHtml.includes('source-notice settings-error'), false);
    const badProfile = await post({ ...base, profile_name: 'bad/name', action: 'save' });
    check.eq('ephemeral save rejects path-like profile name', badProfile.status, 400);
    check.includes('invalid profile error stays inside dialog', await badProfile.text(), 'profile 名称无效');
    const reservedProfile = await post({ ...base, profile_name: '..', action: 'save' });
    check.eq('ephemeral save rejects reserved profile name', reservedProfile.status, 400);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(server.configDir, 'instances', 'existing'), { recursive: true });
    const duplicateProfile = await post({ ...base, profile_name: 'existing', action: 'restart' });
    check.eq('ephemeral save rejects existing profile name', duplicateProfile.status, 409);
    const duplicateHtml = await duplicateProfile.text();
    check.includes('duplicate profile explains conflict in dialog', duplicateHtml, 'profile 已存在：existing');
    check.includes('duplicate profile reopens dialog from server', duplicateHtml, 'data-open="1"');
    check.includes('duplicate profile keeps pending restart action', duplicateHtml, 'data-pending-action="restart"');
    check.eq('profile conflict keeps all settings sections collapsed', /<details[^>]*\bopen\b/.test(duplicateHtml), false);
    check.eq('duplicate profile error stays inside dialog', duplicateHtml.includes('source-notice settings-error'), false);
    const saveOnly = await post({ ...base, action: 'save', max_preview: '2K' });
    check.eq('settings save without restart redirects', saveOnly.status, 303);
    refreshServerRecord(server);
    check.eq('ephemeral first save promotes to profile', server.instanceKind, 'profile');
    check.eq('promoted profile uses requested name', server.instanceConfigId, 'main');
    check.eq('promoted profile dir created', server.instanceDir, await realpath(join(server.configDir, 'instances', 'main')));
    check.eq('promoted profile has settings file path', server.settingsPath, join(server.instanceDir, 'settings.toml'));
    check.eq('settings save without restart returns to clean url', saveOnly.headers.get('location'), '/settings?__mirador=settings');
    const savedPage = await fetchText(cleanUrl, { headers: { cookie } });
    check.eq('save without restart keeps session alive', savedPage.status, 200);
    check.includes('save without restart shows server-rendered saved notice', savedPage.text, '设置已保存。');
    check.eq('saved notice renders above config banner', savedPage.text.indexOf('settings-saved-status') < savedPage.text.indexOf('settings-config-banner'), true);
    const savedReload = await fetchText(cleanUrl, { headers: { cookie } });
    check.eq('saved notice is one-shot on reload', savedReload.text.includes('设置已保存。'), false);
    check.eq('saved notice does not use query flags', savedPage.text.includes('saved=1'), false);
    check.eq('plain save keeps the reusable link valid', (await openSettingsLink(cliLink)).status, 303);
    check.includes('save without restart shows saved value', savedPage.text, 'value="2K"');
    check.includes('promoted settings page shows shared config', savedPage.text, '共享配置');
    check.includes('promoted settings page shows profile name', savedPage.text, 'main');
    const promotedHome = await fetchText(`${server.url}/`);
    const promotedInfo = (/<div class="instance-pop"[\s\S]*?<\/div><\/div><\/div>/.exec(promotedHome.text) || [''])[0];
    check.includes('promoted instance info pop marks profile kind', promotedInfo, 'data-instance-kind="profile"');
    check.includes('promoted instance info pop shows profile label', promotedInfo, '持久实例');
    check.includes('promoted instance info pop shows profile name', promotedInfo, 'main');
    check.eq('promoted instance info pop still omits root path', promotedInfo.includes(server.root) || promotedInfo.includes(server.configDir), false);
    const savedConfig = await readFile(server.settingsPath, 'utf8');
    check.includes('save without restart persists config', savedConfig, 'max_preview = "2K"');
    const beforeRestart = await fetchText(`${server.url}/small.txt`);
    check.eq('save without restart does not apply runtime config yet', beforeRestart.text.includes('data-source-lite="1"'), false);
    const restart = await post(base);
    check.eq('settings save-and-restart redirects', restart.status, 303);
    check.eq('settings save-and-restart returns to clean url', restart.headers.get('location'), '/settings?__mirador=settings');
    await sleep(700);
    check.eq('server answers after restart', await waitHttp(`${server.url}/`, 8000), true);
    const after = await fetchText(`${server.url}/small.txt`);
    check.includes('restart applied max-preview', after.text, 'data-source-lite="1"');
    const configText = await readFile(server.settingsPath, 'utf8');
    check.includes('settings persisted to config file', configText, 'max_preview = "1K"');
    check.eq('save-and-restart revokes and closes the old settings link', await openSettingsLink(cliLink).then((r) => r.status === 404).catch(() => true), true);
    check.eq('old session invalid after restart', await fetchText(cleanUrl, { headers: { cookie } }).then((r) => r.status === 404).catch(() => true), true);
    check.eq('old session ping invalid after restart', await fetch(`${cleanUrl}&ping=1`, { headers: { cookie } }).then((r) => r.status === 404).catch(() => true), true);
    refreshServerRecord(server);
    check.eq('restart keeps promoted profile identity', server.instanceConfigId, 'main');
    const reopenedLink = newSettingsLink(server);
    const reopened = await openSettingsLink(reopenedLink);
    check.eq('new link works after restart', reopened.status, 303);
    cookie = reopened.cookie;
    const settingsAfter = await fetchText(cleanUrl, { headers: { cookie } });
    check.eq('new session loads settings after restart', settingsAfter.status, 200);
    check.includes('settings page shows saved value after restart', settingsAfter.text, 'value="1K"');
    check.eq('settings banner shows saved profile identity after restart', settingsText(settingsAfter.text, 'settings-profile-name'), 'main');
    const tokenAfter = (/name="csrf" value="([^"]+)"/.exec(settingsAfter.text) || [])[1] || '';

    const oldCookie = cookie;
    const thirdLink = newSettingsLink(server);
    check.eq('new link invalidates the previous link', (await openSettingsLink(reopenedLink)).status, 404);
    const thirdOpen = await openSettingsLink(thirdLink);
    check.eq('new link replaces old session', thirdOpen.status, 303);
    cookie = thirdOpen.cookie;
    check.eq('old session rejected after new link opened', (await fetchText(cleanUrl, { headers: { cookie: oldCookie } })).status, 404);
    check.eq('new session works', (await fetchText(cleanUrl, { headers: { cookie } })).status, 200);
    const lock = await fetch(`${server.url}/settings/lock?__mirador=settings`, {
      method: 'POST',
      headers: { cookie },
    });
    check.eq('main origin has no settings lock route', lock.status, 405);
    await sleep(200);
    const settingsLock = await fetch(`${server.settingsUrl}/settings/lock?__mirador=settings`, {
      method: 'POST',
      headers: { cookie },
    });
    check.eq('leave lock endpoint returns no content', settingsLock.status, 204);
    check.eq('leave lock does not rely on clearing cookie during reloads', settingsLock.headers.get('set-cookie') || '', '');
    check.eq('leave lock endpoint sends nosniff', settingsLock.headers.get('x-content-type-options') || '', 'nosniff');
    check.eq('leave lock 204 omits content-length', settingsLock.headers.get('content-length') || '', '');
    await sleep(450);
    check.eq('locked session loses settings access', (await fetchText(cleanUrl, { headers: { cookie } })).status, 404);
    const reentered = await openSettingsLink(thirdLink);
    check.eq('same link can re-enter after leaving settings', reentered.status, 303);
    check.eq('reentered session works', (await fetchText(cleanUrl, { headers: { cookie: reentered.cookie } })).status, 200);

    const expiredLink = newSettingsLink(server);
    await writeFile(server.linkPath, 'hash = "expired"\nexpires_unix = 1\n');
    check.eq('expired one-time link rejected', (await openSettingsLink(expiredLink)).status, 404);

    await page.setViewport(1440, 900);
    const browserLink = newSettingsLink(server);
    await page.goto(browserLink);
    check.eq('browser opens one-time link into settings page', await page.waitFor(`location.pathname === '/settings' && document.getElementById('settings-page') !== null`, 3000), true);
    check.eq('browser lands on clean settings url', await page.evaluate(`location.search`), '?__mirador=settings');
    check.eq('browser settings page is on settings origin', await page.evaluate(`location.origin`), server.settingsUrl);
    check.eq('browser settings page has no site topbar', await page.evaluate(`document.querySelector('.topbar') === null`), true);
    check.eq('browser settings page has heading', await page.evaluate(`document.querySelector('.settings-standalone-head h1')?.textContent`), '设置');
    check.eq('browser size field reflects saved value and unit', await page.evaluate(`(() => { const value = document.querySelector('input[name="max_preview_value"]'); const unit = document.querySelector('select[name="max_preview_unit"]'); return value?.value === '1' && unit?.value === 'K' && Array.from(unit.options).map((option) => option.value).join(',') === 'B,K,M,G'; })()`), true);
    check.eq('browser listen scope defaults to local only', await page.evaluate(`document.querySelector('select[name="host"]')?.value`), '127.0.0.1');
    check.eq('browser hides TLS removal when no TLS configured', await page.evaluate(`document.querySelector('input[name="tls_clear"]') === null`), true);
    await page.reload();
    check.eq('settings reload keeps session', await page.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
    check.eq('settings reload stays on settings origin', await page.evaluate(`location.origin`), server.settingsUrl);
    await page.evaluate(`localStorage.setItem('mirador-theme', 'dark'); localStorage.setItem('mirador-palette', 'rose');`);
    await page.goto(newSettingsLink(server));
    check.eq('settings page applies stored theme and palette', await page.waitFor(`document.getElementById('settings-page') !== null && document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.palette === 'rose'`, 3000), true);
    check.eq('settings header sticky on desktop', await page.evaluate(`getComputedStyle(document.querySelector('.settings-standalone-head')).position`), 'sticky');
    check.eq('settings summary hover corners follow rounded group', await page.evaluate(`(() => { const style = getComputedStyle(document.querySelector('.settings-summary')); return parseFloat(style.borderTopLeftRadius) > 0 && parseFloat(style.borderTopRightRadius) > 0 && parseFloat(style.borderBottomLeftRadius) > 0 && parseFloat(style.borderBottomRightRadius) > 0; })()`), true);
    await page.evaluate(`(() => { const group = document.querySelectorAll('#settings-plugins details.plugin-group')[2]; group?.querySelector('summary')?.click(); })()`);
    check.eq('settings plugin subgroup expands on click', await page.evaluate(`document.querySelectorAll('#settings-plugins details.plugin-group')[2]?.open === true`), true);
    check.eq('settings plugin path config lives inside formatter card', await page.evaluate(`(() => { const input = document.querySelector('input[name="formatter_path_biome"]'); return Boolean(input?.closest('.plugin-card .plugin-config')); })()`), true);
    await page.evaluate(`document.querySelectorAll('#settings-page details').forEach((details) => { details.open = true; })`);

    // --- #224: per-field `?` explanations on the settings page ---
    const helpCoverage = await page.evaluate(`(() => {
      const triggers = Array.from(document.querySelectorAll('#settings-page .field-help-trigger'));
      const panels = Array.from(document.querySelectorAll('#settings-page .field-help'));
      const panelFor = (trigger) => document.getElementById(trigger.getAttribute('aria-controls') || '');
      const broken = triggers.filter((trigger) => {
        const panel = panelFor(trigger);
        const title = panel?.querySelector('.field-help__title');
        return !panel ||
          panel !== document.getElementById(trigger.getAttribute('aria-describedby') || '') ||
          panel.getAttribute('role') !== 'dialog' ||
          !title?.id || panel.getAttribute('aria-labelledby') !== title.id ||
          !title.textContent?.trim() ||
          !panel.querySelector('.field-help__meaning')?.textContent?.trim() ||
          !panel.querySelector('.field-help__close');
      });
      const sectionCounts = {};
      for (const section of document.querySelectorAll('#settings-page details.settings-group')) {
        sectionCounts[section.querySelector('.settings-summary-title')?.textContent?.trim() || ''] =
          section.querySelectorAll('.field-help-trigger').length;
      }
      const cards = Array.from(document.querySelectorAll('#settings-plugins .plugin-card'));
      const pathInputs = Array.from(document.querySelectorAll('#settings-plugins input[name^="formatter_path_"]'));
      return {
        triggers: triggers.length,
        panels: panels.length,
        broken: broken.length,
        orphanPanels: panels.filter((panel) => !triggers.some((trigger) => trigger.getAttribute('aria-controls') === panel.id)).length,
        visiblePanels: panels.filter((panel) => !panel.hidden || getComputedStyle(panel).display !== 'none').length,
        expanded: triggers.filter((trigger) => trigger.getAttribute('aria-expanded') !== 'false').length,
        badLabels: triggers.filter((trigger) => trigger.getAttribute('aria-haspopup') !== 'dialog' || !/^查看「.+」的说明$/.test(trigger.getAttribute('aria-label') || '')).length,
        sectionCounts,
        pluginCards: cards.length,
        cardsWithHelp: cards.filter((card) => card.querySelector('.plugin-card-title .field-help-trigger, .fmt-card-title .field-help-trigger')).length,
        pathFields: pathInputs.length,
        pathsWithHelp: pathInputs.filter((input) => input.closest('.settings-field')?.querySelector('.field-help-trigger')).length,
      };
    })()`);
    check.eq('settings renders one `?` explanation per configuration entry', [helpCoverage.triggers, helpCoverage.panels], [67, 67]);
    check.eq('every `?` trigger controls its titled dialog panel', [helpCoverage.broken, helpCoverage.orphanPanels], [0, 0]);
    check.eq('all help panels start hidden and collapsed', [helpCoverage.visiblePanels, helpCoverage.expanded], [0, 0]);
    check.eq('help triggers expose dialog semantics and accessible names', helpCoverage.badLabels, 0);
    check.eq('every settings group exposes `?` triggers for its fields', helpCoverage.sectionCounts, { '服务': 6, '内容与预览': 6, '导出': 3, '资源限制': 14, 'TLS 与诊断': 3, '插件与能力': 35 });
    check.eq('every plugin card and formatter path field has `?` help', [helpCoverage.cardsWithHelp, helpCoverage.pluginCards, helpCoverage.pathsWithHelp, helpCoverage.pathFields], [26, 26, 9, 9]);
    const helpTriggerLook = await page.evaluate(`(() => { const style = getComputedStyle(document.querySelector('#settings-page .field-help-trigger')); return [style.width === '22px' && style.height === '22px', style.borderTopLeftRadius === '50%' || parseFloat(style.borderTopLeftRadius) >= 11, style.borderTopWidth === '1px' && style.borderTopStyle === 'solid', style.backgroundColor === 'rgba(0, 0, 0, 0)', style.fontWeight === '600' && style.fontSize === '12px']; })()`);
    check.eq('`?` triggers keep the round 22px help-button styling', helpTriggerLook, [true, true, true, true, true]);
    const helpCopy = await page.evaluate(`(() => {
      const panels = Array.from(document.querySelectorAll('#settings-page .field-help'));
      const text = panels.map((panel) => panel.textContent || '').join('\\n');
      return {
        missingDefault: panels.filter((panel) => !Array.from(panel.querySelectorAll('.field-help__facts dt')).some((dt) => dt.textContent === '默认')).length,
        missingAdvice: panels.filter((panel) => !Array.from(panel.querySelectorAll('.field-help__facts dt')).some((dt) => dt.textContent === '建议')).length,
        emptyNote: panels.filter((panel) => panel.querySelector('.field-help__note') && !panel.querySelector('.field-help__note').textContent.trim()).length,
        leaks: ['LRU', 'TTL', 'token', '同源', '例如', '素材包', 'AI '].filter((word) => text.includes(word)),
        archive: document.getElementById('settings-help-archive_max_bytes')?.textContent || '',
        maxPreview: document.getElementById('settings-help-max_preview')?.textContent || '',
        cache: document.getElementById('settings-help-archive_cache_bytes')?.textContent || '',
        prettier: document.getElementById('settings-help-plugin-format-prettier')?.textContent || '',
        rustfmtPath: document.getElementById('settings-help-plugin-path-rustfmt')?.textContent || '',
        markdownTitle: document.getElementById('settings-help-plugin-ext-markdown')?.querySelector('.field-help__title')?.textContent || '',
        resourceSummary: Array.from(document.querySelectorAll('.settings-summary-desc')).map((node) => node.textContent || '').find((text) => text.includes('压缩包、搜索')) || '',
      };
    })()`);
    check.eq('every help panel states default and advice and omits empty note rows', [helpCopy.missingDefault, helpCopy.missingAdvice, helpCopy.emptyNote], [0, 0, 0]);
    check.eq('help copy stays formal without examples or implementation terms', helpCopy.leaks, []);
    check.includes('archive help gives the raised advice', helpCopy.archive, '可提高到 2 GB'); check.includes('resource section states the positive-limit boundary once', helpCopy.resourceSummary, '数值必须大于 0，0 不表示不限制');
    check.includes('preview help explains zero as unlimited', helpCopy.maxPreview, '0 表示不限制');
    check.includes('cache help omits LRU wording and describes automatic cleanup', helpCopy.cache, '自动清理较早的缓存');
    check.includes('formatter help keeps its supported file types', helpCopy.prettier, 'TypeScript');
    check.includes('system formatter path help names the tool', helpCopy.rustfmtPath, 'rustfmt');
    check.eq('content plugin help uses the visible plugin title', helpCopy.markdownTitle, 'Markdown 渲染');
    const relocatedHelp = await page.evaluate(`(() => {
      const help = (key) => document.getElementById('settings-help-' + key)?.textContent || '', paths = Array.from(document.querySelectorAll('#settings-page .settings-disclosure-body > p.settings-path'));
      return { port: help('port'), root: help('root'), depth: help('archive_max_depth'), trusted: help('trusted'), tls: help('tls_cert_path'), pathHelp: help('plugin-path-rustfmt'), directPaths: paths.map((node) => node.textContent || ''), pluginTiming: document.querySelector('#settings-plugins .settings-summary-desc')?.textContent || '', saveHint: document.getElementById('settings-save-hint')?.textContent || '' };
    })()`);
    for (const [name, text, needle] of [
      ['port help carries the actual-binding fact', relocatedHelp.port, '页面显示实际绑定的端口'], ['root help carries profile save timing', relocatedHelp.root, '保存后写入 Profile'],
      ['depth help explains the upper limit', relocatedHelp.depth, '到上限后按普通文件下载'], ['trust help states the CSP and script consequence', relocatedHelp.trusted, '主站点直接执行脚本（无 CSP）'], ['TLS help explains upload priority', relocatedHelp.tls, '同时提供时上传优先'], ['formatter path help explains the fallback order', relocatedHelp.pathHelp, '回退内置 Prettier'],
    ]) check.includes(name, text, needle);
    check.eq('long field explanations are gone from under the controls', relocatedHelp.directPaths.length === 1 && relocatedHelp.directPaths[0].includes('当前监听'), true);
    check.eq('plugin summary no longer repeats save timing', relocatedHelp.pluginTiming.includes('保存后生效'), false); check.includes('global save hint explains plugin switch timing', relocatedHelp.saveHint, '保存后需重启 mirador 生效');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    const helpPoint = async (key) => {
      await page.evaluate(`document.querySelector('[data-help-trigger="${key}"]').scrollIntoView({ block: 'center' })`);
      await sleep(110);
      return JSON.parse(await page.evaluate(`JSON.stringify((() => { const rect = document.querySelector('[data-help-trigger="${key}"]').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })())`));
    };
    const helpClick = async (point) => {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
    };
    const helpEscape = async () => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    };
    const helpOpenIds = () => page.evaluate(`Array.from(document.querySelectorAll('.field-help.is-open')).map((panel) => panel.id)`);
    const archiveHelpPoint = await helpPoint('archive_max_bytes');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: archiveHelpPoint.x, y: archiveHelpPoint.y });
    check.eq('hovering `?` opens its explanation', await page.waitFor(`document.getElementById('settings-help-archive_max_bytes')?.classList.contains('is-open')`, 1000), true);
    const helpGeometry = await page.evaluate(`(() => {
      const panel = document.getElementById('settings-help-archive_max_bytes');
      const rect = panel.getBoundingClientRect();
      const control = document.querySelector('input[name="archive_max_bytes_value"]').getBoundingClientRect();
      return {
        floating: panel.classList.contains('is-floating'), below: panel.classList.contains('is-below'),
        overlap: !(rect.right <= control.left || rect.left >= control.right || rect.bottom <= control.top || rect.top >= control.bottom),
        inViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        width: Math.round(rect.width), arrow: getComputedStyle(panel).getPropertyValue('--arrow-x').trim(), zIndex: getComputedStyle(panel).zIndex,
      };
    })()`);
    check.eq('floating help sits below the field control without covering it', [helpGeometry.floating, helpGeometry.below, helpGeometry.overlap, helpGeometry.inViewport, helpGeometry.width, helpGeometry.zIndex], [true, true, false, true, 360, '80']);
    check.eq('floating help arrow is anchored to the trigger', helpGeometry.arrow.endsWith('px'), true);
    const panelCentre = JSON.parse(await page.evaluate(`JSON.stringify((() => { const rect = document.getElementById('settings-help-archive_max_bytes').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + 60 }; })())`));
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panelCentre.x, y: panelCentre.y });
    await sleep(260);
    check.eq('pointer can move into the help panel', await helpOpenIds(), ['settings-help-archive_max_bytes']);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await sleep(80);
    check.eq('help stays open during the leave grace delay', await helpOpenIds(), ['settings-help-archive_max_bytes']);
    check.eq('help closes 170ms after the pointer leaves', await page.waitFor(`document.querySelectorAll('.field-help.is-open').length === 0`, 1000), true);
    const archivePinPoint = await helpPoint('archive_max_bytes');
    await helpClick(archivePinPoint);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await sleep(300);
    check.eq('click pins the help panel after the pointer leaves', await helpOpenIds(), ['settings-help-archive_max_bytes']);
    const adjacentPoint = JSON.parse(await page.evaluate(`JSON.stringify((() => { const rect = document.querySelector('[data-help-trigger="archive_max_extracted_bytes"]').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })())`));
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: adjacentPoint.x, y: adjacentPoint.y });
    await sleep(150);
    check.eq('hovering another `?` does not replace a pinned panel', await helpOpenIds(), ['settings-help-archive_max_bytes']);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await helpEscape();
    await sleep(80);
    check.eq('Escape closes a pinned panel', await helpOpenIds(), []);
    check.eq('Escape returns focus to the trigger', await page.evaluate(`document.activeElement === document.querySelector('[data-help-trigger="archive_max_bytes"]')`), true);
    const outsidePinPoint = await helpPoint('archive_max_bytes');
    await helpClick(outsidePinPoint);
    await sleep(100);
    await helpClick(JSON.parse(await page.evaluate(`JSON.stringify((() => { const rect = document.querySelector('.settings-standalone-head h1').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })())`)));
    await sleep(120);
    check.eq('outside click closes the help panel', await helpOpenIds(), []);
    const scrollPoint = await helpPoint('archive_max_bytes');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: scrollPoint.x, y: scrollPoint.y });
    await sleep(80);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 300, deltaX: 0, deltaY: 180 });
    await sleep(220);
    check.eq('scrolling closes floating help', await helpOpenIds(), []);
    const closePinPoint = await helpPoint('archive_max_bytes');
    await helpClick(closePinPoint);
    await sleep(100);
    const closeButtonPoint = JSON.parse(await page.evaluate(`JSON.stringify((() => { const rect = document.querySelector('#settings-help-archive_max_bytes .field-help__close').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })())`));
    await helpClick(closeButtonPoint);
    await sleep(100);
    check.eq('close button dismisses help and returns focus', await page.evaluate(`document.querySelectorAll('.field-help.is-open').length === 0 && document.activeElement === document.querySelector('[data-help-trigger="archive_max_bytes"]')`), true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await page.evaluate(`document.querySelector('[data-help-trigger="archive_max_bytes"]').scrollIntoView({ block: 'center' })`);
    await sleep(250);
    await page.evaluate(`document.activeElement?.blur?.(); document.querySelector('[data-help-trigger="archive_max_bytes"]').focus()`);
    check.eq('keyboard focus opens the help panel', await page.waitFor(`document.getElementById('settings-help-archive_max_bytes')?.classList.contains('is-open')`, 1000), true);
    await page.evaluate(`document.querySelector('input[name="archive_max_bytes_value"]').focus()`);
    await sleep(260);
    check.eq('focus inside the same field keeps help open', await helpOpenIds(), ['settings-help-archive_max_bytes']);
    await page.evaluate(`document.activeElement.blur()`);
    check.eq('focus leaving the field closes help', await page.waitFor(`document.querySelectorAll('.field-help.is-open').length === 0`, 1000), true);
    check.eq('clicking a `?` inside a checkbox label leaves the checkbox unchanged', await page.evaluate(`(() => { const box = document.querySelector('input[name="safe"]'); const before = box.checked; document.querySelector('[data-help-trigger="safe"]').click(); return box.checked === before && document.getElementById('settings-help-safe').classList.contains('is-open'); })()`), true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await helpEscape();
    await sleep(80);
    // Narrow screens expand the same panel inline below the field.
    await page.setViewport(390, 844);
    await page.evaluate(`window.scrollTo(0, 0)`);
    check.eq('narrow screens keep the larger `?` hit target', await page.evaluate(`(() => { const style = getComputedStyle(document.querySelector('[data-help-trigger="archive_max_bytes"]')); return style.width === '28px' && style.height === '28px'; })()`), true);
    const mobileBefore = await page.evaluate(`document.documentElement.scrollHeight`);
    const mobilePoint = await helpPoint('archive_max_bytes');
    await helpClick(mobilePoint);
    await sleep(160);
    const mobileHelp = await page.evaluate(`(() => {
      const trigger = document.querySelector('[data-help-trigger="archive_max_bytes"]');
      const panel = document.getElementById(trigger.getAttribute('aria-controls'));
      const rect = panel.getBoundingClientRect();
      const control = document.querySelector('input[name="archive_max_bytes_value"]').getBoundingClientRect();
      const field = document.querySelector('input[name="archive_max_bytes_value"]').closest('.settings-field').getBoundingClientRect();
      return {
        inline: panel.classList.contains('is-inline'), floating: panel.classList.contains('is-floating'),
        overlap: !(rect.right <= control.left || rect.left >= control.right || rect.bottom <= control.top || rect.top >= control.bottom),
        belowField: rect.top >= field.bottom - 1, overflow: document.documentElement.scrollWidth > innerWidth + 1,
        width: Math.round(rect.width), fieldWidth: Math.round(field.width),
        scrollHeight: document.documentElement.scrollHeight, expanded: trigger.getAttribute('aria-expanded'),
      };
    })()`);
    check.eq('narrow screens expand help inline below the field', [mobileHelp.inline, mobileHelp.floating, mobileHelp.overlap, mobileHelp.belowField, mobileHelp.overflow, mobileHelp.expanded], [true, false, false, true, false, 'true']);
    check.eq('inline help grows the page instead of overlaying fields', mobileHelp.scrollHeight > mobileBefore, true);
    check.eq('inline help matches the field width', Math.abs(mobileHelp.width - mobileHelp.fieldWidth) <= 2, true);
    const mobileNextPoint = await helpPoint('trusted');
    await helpClick(mobileNextPoint);
    await sleep(160);
    check.eq('only one inline help panel stays open', await page.evaluate(`JSON.stringify(Array.from(document.querySelectorAll('.field-help.is-open')).map((panel) => panel.id))`), '["settings-help-trusted"]');
    await page.evaluate(`document.querySelector('#settings-help-trusted .field-help__close').focus()`);
    await helpEscape();
    await sleep(100);
    check.eq('Escape closes inline help and returns focus to its trigger', await page.evaluate(`document.querySelectorAll('.field-help.is-open').length === 0 && document.activeElement === document.querySelector('[data-help-trigger="trusted"]')`), true);
    await page.setViewport(1440, 900);
    await page.evaluate(`window.scrollTo(0, 0)`);
    await sleep(120);
    // Without JavaScript the same explanation text is revealed inline.
    const noJsPage = await browser.openPage();
    await noJsPage.send('Emulation.setScriptExecutionDisabled', { value: true });
    await noJsPage.goto(newSettingsLink(server));
    await noJsPage.waitFor(`document.querySelector('.field-help') !== null`, 4000);
    const noJsHelp = await noJsPage.evaluate(`(() => { const panel = document.querySelector('.field-help'); const trigger = document.querySelector('.field-help-trigger'); return { panel: getComputedStyle(panel).display, trigger: getComputedStyle(trigger).display, meaning: panel.querySelector('.field-help__meaning')?.textContent?.trim() || '' }; })()`);
    check.eq('without JS the help text is revealed inline', [noJsHelp.panel, noJsHelp.trigger], ['block', 'none']);
    check.includes('no-JS help keeps its explanation text', noJsHelp.meaning, 'mirador');
    await noJsPage.send('Emulation.setScriptExecutionDisabled', { value: false });
    await noJsPage.close();
    check.eq('plugin dependency tooltip anchors inside plugin card', await page.evaluate(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((node) => node.querySelector('.plugin-id')?.textContent === 'ext-highlight');
      const deps = card?.querySelector('.plugin-deps');
      const help = deps?.querySelector('.settings-help');
      const bubble = help?.querySelector('.help-tip');
      if (!help || !deps || !bubble) return false;
      const tipStyle = getComputedStyle(bubble);
      const depsRect = deps.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const width = parseFloat(tipStyle.width) || 0;
      return getComputedStyle(deps).position === 'relative' &&
        getComputedStyle(help).position === 'static' &&
        tipStyle.left === '0px' &&
        depsRect.left >= cardRect.left && depsRect.left + width <= cardRect.right + 1;
    })()`), true);
    check.eq('plugin dependency help uses selectable DOM tooltip', await page.evaluate(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((node) => node.querySelector('.plugin-id')?.textContent === 'ext-highlight');
      const help = card?.querySelector('.plugin-deps .settings-help');
      const tip = help?.querySelector('.help-tip');
      if (!help || !tip) return false;
      help.dispatchEvent(new MouseEvent('mouseenter'));
      const range = document.createRange();
      range.selectNodeContents(tip);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const selected = selection.toString();
      selection.removeAllRanges();
      help.dispatchEvent(new MouseEvent('mouseleave'));
      return help.classList.contains('has-help-tip') &&
        help.getAttribute('aria-describedby') === tip.id &&
        getComputedStyle(tip).visibility === 'visible' &&
        selected === (help.getAttribute('data-tip') || '');
    })()`), true);
    await page.evaluate(`(() => {
      window.__copiedSettingsPath = '';
      window.__settingsCopyAria = document.querySelector('[data-copy-config]').getAttribute('aria-label');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copiedSettingsPath = text; } } });
      document.querySelector('[data-copy-config]').click();
    })()`);
    check.eq('settings path copy enters copied state', await page.waitFor(`(() => { const b = document.querySelector('[data-copy-config]'); return b?.dataset.copyState === 'copied' && b.querySelector('.icon')?.dataset.icon === 'check' && b.getAttribute('aria-label') === '已复制' && b.getAttribute('title') === '已复制'; })()`, 2000), true);
    check.eq('settings path copy writes path to clipboard', await page.evaluate(`Boolean(window.__copiedSettingsPath)`), true);
    check.eq('settings path copy returns to idle after feedback delay', await page.waitFor(`(() => { const b = document.querySelector('[data-copy-config]'); return b?.dataset.copyState === 'idle' && b.querySelector('.icon')?.dataset.icon === 'content_copy' && b.getAttribute('aria-label') === window.__settingsCopyAria && b.getAttribute('title') === window.__settingsCopyAria; })()`, 4500), true);
    check.eq('settings page expands to a scrollable document', await page.evaluate(`document.documentElement.scrollHeight > innerHeight + 100`), true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 500, deltaX: 0, deltaY: 500 });
    await sleep(250);
    check.eq('settings page scrolls with mouse wheel', await page.evaluate(`window.scrollY > 100`), true);
    check.eq('settings sticky header remains pinned while scrolling', await page.evaluate(`Math.abs(document.querySelector('.settings-standalone-head').getBoundingClientRect().top) <= 1`), true);
    await page.evaluate(`document.querySelector('button[value="restart"]').scrollIntoView({ block: 'end' })`);
    await sleep(150);
    check.eq('settings save button is reachable at page bottom', await page.evaluate(`(() => { const rect = document.querySelector('button[value="restart"]').getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight + 1; })()`), true);
    await page.setViewport(390, 844);
    await page.evaluate(`window.scrollTo(0, 0)`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 400, deltaX: 0, deltaY: 400 });
    await sleep(250);
    check.eq('settings mobile layout scrolls without horizontal overflow', await page.evaluate(`window.scrollY > 100 && document.documentElement.scrollWidth <= innerWidth + 1`), true);
    await page.setViewport(1440, 900);
    check.eq('settings config banner width matches sections', await page.evaluate(`(() => {
      const banner = document.getElementById('settings-config-banner').getBoundingClientRect();
      const section = document.querySelector('.settings-form .settings-group').getBoundingClientRect();
      return Math.abs(banner.left - section.left) <= 1 && Math.abs(banner.width - section.width) <= 1;
    })()`), true);
    const customProfileDir = await mkdtemp(join(tmpdir(), 'mirador-profile-'));
    await writeFile(join(customProfileDir, 'settings.toml'), `root = "${server.root.replaceAll('\\', '\\\\')}"\nmax_preview = "777K"\n`);
    const profileServer = await startServer({
      root: server.root,
      mode: 'trusted',
      configDir: server.configDir,
      extraArgs: ['--profile', customProfileDir],
      omitRoot: true,
    });
    try {
      check.eq('manual profile uses supplied config dir', profileServer.instanceDir, await (await import('node:fs/promises')).realpath(customProfileDir));
      check.eq('manual profile reads stored root', profileServer.settingsPath, join(profileServer.instanceDir, 'settings.toml'));
      const profileInstances = spawnSync(server.binary, ['instances'], {
        env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
        encoding: 'utf8',
      });
      check.includes('instances lists manual profile code', profileInstances.stdout, profileServer.runtimeCode);
      check.includes('instances lists manual profile dir', profileInstances.stdout, profileServer.instanceDir);
      const currentMain = (await readRuntimeRecords(server.configDir)).find((record) => record.config_dir === server.instanceDir);
      check.includes('instances lists both running instances', profileInstances.stdout, currentMain?.code || server.runtimeCode);
      const profileSession = await openSettingsLink(newSettingsLink(profileServer));
      check.eq('manual profile settings link works', profileSession.status, 303);
      check.eq('settings session cookies are scoped per instance', profileSession.cookie.split('=')[0] !== cookie.split('=')[0], true);
      const profilePage = await fetchText(`${profileServer.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: profileSession.cookie } });
      check.includes('manual profile settings page shows profile dir', profilePage.text, profileServer.instanceDir);
      check.includes('manual profile settings page reads stored max preview', profilePage.text, 'value="777K"');
      check.eq('profile-backed root field is editable', /name="root"[^>]*readonly/.test(profilePage.text), false);
      check.eq('manual profile settings page shows profile identity', profilePage.text.includes('id="settings-profile-name"'), true);
    } finally {
      await profileServer.stop();
      await rm(customProfileDir, { recursive: true, force: true }).catch(() => {});
    }

    const overrideProfileDir = await mkdtemp(join(tmpdir(), 'mirador-profile-priority-'));
    try {
      await writeFile(join(overrideProfileDir, 'settings.toml'), `root = "${join(FIXTURES, 'settings/root')}"\nmax_preview = "777K"\n`);
      const priorityServer = await startServer({
        root: join(FIXTURES, 'plugins/root'),
        mode: 'trusted',
        configDir: server.configDir,
        extraArgs: ['--profile', overrideProfileDir],
      });
      try {
        check.eq('explicit CLI root overrides profile root', (await fetchText(`${priorityServer.url}/small.txt`)).status, 404);
        const prioritySession = await openSettingsLink(newSettingsLink(priorityServer));
        const priorityPage = await fetchText(`${priorityServer.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: prioritySession.cookie } });
        check.includes('profile settings still apply when not overridden', priorityPage.text, 'value="777K"');
        check.includes('settings page notices CLI overrides', priorityPage.text, 'settings-override-notice');
        check.eq('CLI root override field is editable', /name="root"[^>]*readonly/.test(priorityPage.text), false);
        check.includes('root field marked as CLI override', priorityPage.text, 'data-override-field="root"');
        check.includes('override mark shows original profile root', priorityPage.text, join(FIXTURES, 'settings/root'));
        check.eq('CLI host equal to default is not marked as override', priorityPage.text.includes('data-override-field="host"'), false);
        check.eq('CLI port override names default value', /data-override-field="port">[^<]*默认值：8000/.test(priorityPage.text), true);
        check.eq('override marks omit unexplained not-set placeholder', priorityPage.text.includes('未设置（使用默认值）'), false);
        check.includes('confirmation dialog lists final changes', priorityPage.text, 'settings-confirm-changes-list');
        const priorityBrowser = await browser.openPage();
        try {
          await priorityBrowser.goto(newSettingsLink(priorityServer));
          check.eq('override profile settings opens in browser', await priorityBrowser.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
          check.eq('collapsed groups mark CLI overrides', await priorityBrowser.evaluate(`document.querySelectorAll('[data-summary-flags] .settings-summary-flag.is-override').length > 0`), true);
          check.eq('numeric fields use text numeric input', await priorityBrowser.evaluate(`(() => { const input = document.querySelector('input[name="port"]'); return input.type === 'text' && input.inputMode === 'numeric'; })()`), true);
          check.eq('size fields use number input and unit select', await priorityBrowser.evaluate(`(() => { const value = document.querySelector('input[name="max_preview_value"]'); const unit = document.querySelector('select[name="max_preview_unit"]'); return value?.value === '777' && unit?.value === 'K' && Array.from(unit.options).map((o) => o.value).join(',') === 'B,K,M,G'; })()`), true);
          await priorityBrowser.evaluate(`(() => { const input = document.querySelector('input[name="max_preview_value"]'); input.value = '25Msdhjsad'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); })()`);
          check.eq('blur validation shows inline size error', await priorityBrowser.evaluate(`(() => { const error = document.getElementById('settings-error-max_preview_value'); return error && error.hidden === false && error.textContent.includes('0 或正整数') && document.querySelector('input[name="max_preview_value"]').getAttribute('aria-invalid') === 'true'; })()`), true);
          await priorityBrowser.evaluate(`document.querySelector('button[value="save"]').click()`);
          check.eq('save blocks on client validation error', await priorityBrowser.evaluate(`document.getElementById('settings-confirm-dialog')?.open === false && document.getElementById('settings-error-max_preview_value')?.hidden === false && location.search === '?__mirador=settings'`), true);
          await priorityBrowser.evaluate(`(() => { const input = document.querySelector('input[name="max_preview_value"]'); input.value = '888'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); })()`);
          check.eq('size error clears after fixing value', await priorityBrowser.evaluate(`document.getElementById('settings-error-max_preview_value')?.hidden === true`), true);
          await priorityBrowser.evaluate(`document.querySelector('button[value="save"]').click()`);
          check.eq('save confirmation opens for CLI overrides', await priorityBrowser.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000), true);
          check.eq('confirmation lists final values only once each', await priorityBrowser.evaluate(`(() => { const items = Array.from(document.querySelectorAll('#settings-confirm-changes-list .settings-confirm-item')); const text = items.map((item) => item.textContent).join('|'); return items.length === 5 && text.includes('888 KB') && !text.includes('888K') && !text.includes('777 KB') && !text.includes('fixtures/settings/root') && text.includes('fixtures/plugins/root'); })()`), true);
          check.eq('confirmation lists CLI-overridden fields', await priorityBrowser.evaluate(`(() => { const text = document.getElementById('settings-confirm-changes-list').textContent; return text.includes('监听端口') && text.includes('端口回退次数'); })()`), true);
          check.eq('confirmation groups final changes by settings section', await priorityBrowser.evaluate(`Array.from(document.querySelectorAll('.settings-confirm-group')).map((group) => [group.querySelector('.settings-confirm-group-title')?.textContent, group.querySelector('.settings-confirm-group-count')?.textContent].join(':')).join('|')`), '服务:3 项|内容与预览:2 项');
          check.eq('confirmation header counts final changes', await priorityBrowser.evaluate(`document.getElementById('settings-confirm-desc')?.textContent`), '共 5 项配置将写入 Profile，确认后立即保存。');
          check.eq('confirmation lays out two changes per row', await priorityBrowser.evaluate(`Array.from(document.querySelectorAll('.settings-confirm-items')).every((list) => getComputedStyle(list).gridTemplateColumns.split(' ').length === 2)`), true);
          check.eq('confirmation item stacks label above value', await priorityBrowser.evaluate(`(() => { const item = document.querySelector('.settings-confirm-item'); const label = item.querySelector('.settings-confirm-field').getBoundingClientRect(); const value = item.querySelector('.settings-confirm-value').getBoundingClientRect(); return value.top >= label.bottom - 1; })()`), true);
          check.eq('confirmation dialog title resets markdown underline', await priorityBrowser.evaluate(`parseFloat(getComputedStyle(document.querySelector('.settings-profile-title')).borderBottomWidth) === 0`), true);
          check.eq('confirmation dialog widened', await priorityBrowser.evaluate(`parseFloat(getComputedStyle(document.getElementById('settings-confirm-dialog')).width) >= 700`), true);
          await priorityBrowser.setViewport(390, 844);
          check.eq('confirmation collapses to one column on narrow screens', await priorityBrowser.evaluate(`(() => { const list = document.querySelector('.settings-confirm-items'); const dialog = document.getElementById('settings-confirm-dialog'); const rect = dialog.getBoundingClientRect(); return getComputedStyle(list).gridTemplateColumns.split(' ').length === 1 && rect.left >= 0 && rect.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`), true);
          await priorityBrowser.setViewport(1440, 900);
          check.eq('collapsed group marks page edits', await priorityBrowser.evaluate(`document.querySelectorAll('[data-summary-flags] .settings-summary-flag.is-dirty').length >= 1`), true);
          await priorityBrowser.evaluate(`document.getElementById('settings-confirm-cancel').click()`);
          check.eq('cancel confirmation keeps settings page and overrides', await priorityBrowser.evaluate(`document.getElementById('settings-confirm-dialog')?.open === false && location.search === '?__mirador=settings' && document.getElementById('settings-override-notice') !== null`), true);
          await priorityBrowser.evaluate(`(() => { const select = document.querySelector('select[name="host"]'); select.value = '0.0.0.0'; select.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('button[value="save"]').click(); })()`);
          await priorityBrowser.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
          check.eq('confirmation shows listening scope option label', await priorityBrowser.evaluate(`(() => { const item = Array.from(document.querySelectorAll('.settings-confirm-item')).find((node) => node.querySelector('.settings-confirm-field')?.textContent === '监听范围'); return item?.querySelector('.settings-confirm-value')?.textContent === '对外开放（0.0.0.0，局域网可访问）'; })()`), true);
          check.eq('confirmation regroups changed service fields', await priorityBrowser.evaluate(`Array.from(document.querySelectorAll('.settings-confirm-group')).map((group) => [group.querySelector('.settings-confirm-group-title')?.textContent, group.querySelector('.settings-confirm-group-count')?.textContent].join(':')).join('|')`), '服务:4 项|内容与预览:2 项');
          await priorityBrowser.evaluate(`document.getElementById('settings-confirm-cancel').click()`);
          await priorityBrowser.evaluate(`(() => { const select = document.querySelector('select[name="host"]'); select.value = '127.0.0.1'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
          const blocker = net.createServer();
          await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
          const blockedPort = blocker.address().port;
          let validationErrorText = '';
          try {
            await priorityBrowser.evaluate(`(() => { window.__settingsInlineMarker = 'keep'; window.__settingsInlineDocument = document; document.getElementById('settings-confirm-dialog').dataset.inlineMarker = 'keep'; const input = document.querySelector('input[name="port"]'); input.value = '${blockedPort}'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('button[value="save"]').click(); })()`);
            await priorityBrowser.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
            await priorityBrowser.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
            check.eq('server validation error stays inside confirm dialog', await priorityBrowser.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true && document.getElementById('settings-confirm-error')?.hidden === false && document.getElementById('settings-confirm-error').textContent.includes('无法监听')`, 5000), true);
            validationErrorText = await priorityBrowser.evaluate(`document.getElementById('settings-confirm-error')?.textContent || ''`);
            check.eq('server validation error reuses the open confirmation without page reload', await priorityBrowser.evaluate(`window.__settingsInlineMarker === 'keep' && window.__settingsInlineDocument === document && document.getElementById('settings-confirm-dialog').dataset.inlineMarker === 'keep'`), true);
            check.eq('server validation error keeps edited form values intact', await priorityBrowser.evaluate(`(() => { const size = document.querySelector('input[name="max_preview_value"]'); return document.querySelector('input[name="port"]').value === '${blockedPort}' && size.value === '888' && document.querySelector('select[name="max_preview_unit"]').value === 'K' && document.querySelector('input[name="max_preview"]').value === '888K'; })()`), true);
            check.eq('server validation error marks and reveals the failing field', await priorityBrowser.evaluate(`(() => { const input = document.querySelector('input[name="port"]'); const error = document.getElementById('settings-error-port'); return input.getAttribute('aria-invalid') === 'true' && error?.hidden === false && error.textContent.includes('无法监听') && input.closest('details').open === true; })()`), true);
            check.eq('server validation error offers field jump and keeps dialog focus', await priorityBrowser.evaluate(`(() => { const goto = document.getElementById('settings-confirm-goto'); return goto?.hidden === false && goto.textContent.includes('监听端口') && document.activeElement === document.getElementById('settings-confirm-confirm'); })()`), true);
            check.eq('server validation error keeps pending save action in dialog', await priorityBrowser.evaluate(`document.getElementById('settings-confirm-confirm')?.textContent === '确认保存'`), true);
            check.eq('server validation error keeps grouped final values in same dialog', await priorityBrowser.evaluate(`(() => { const groups = Array.from(document.querySelectorAll('.settings-confirm-group')); return groups.length >= 2 && groups.every((group) => group.querySelectorAll('.settings-confirm-item').length > 0) && document.querySelectorAll('.settings-confirm-item').length >= 3 && document.getElementById('settings-confirm-desc')?.textContent.startsWith('共 '); })()`), true);
            check.eq('confirm validation error does not show outside dialog', await priorityBrowser.evaluate(`document.getElementById('settings-confirm-dialog').open === true && document.querySelector('.settings-error') === null && location.search === '?__mirador=settings'`), true);
          } finally {
            await new Promise((resolve) => blocker.close(resolve));
          }
          check.includes('validation error uses formal Chinese message', validationErrorText, '无法监听');
          await priorityBrowser.evaluate(`document.getElementById('settings-confirm-goto').click()`);
          check.eq('field jump closes confirmation and focuses the invalid field', await priorityBrowser.evaluate(`document.getElementById('settings-confirm-dialog').open === false && document.activeElement === document.querySelector('input[name="port"]') && document.getElementById('settings-error-port').hidden === false`), true);
          await priorityBrowser.evaluate(`(() => { const input = document.querySelector('input[name="port"]'); input.value = '${priorityServer.port}'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('button[value="save"]').click(); })()`);
          await priorityBrowser.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
          await priorityBrowser.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
          check.eq('confirmed save persists CLI overrides', await priorityBrowser.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-saved-status') !== null && document.getElementById('settings-override-notice') === null`, 5000), true);
          const overrideSaved = await readFile(join(overrideProfileDir, 'settings.toml'), 'utf8');
          check.includes('saved profile receives CLI port override', overrideSaved, `port = ${priorityServer.port}`);
          check.includes('saved profile receives CLI root override', overrideSaved, join(FIXTURES, 'plugins/root'));
          check.includes('saved profile receives page edit', overrideSaved, 'max_preview = "888K"');
        } finally {
          await priorityBrowser.close();
        }
      } finally {
        await priorityServer.stop();
      }
    } finally {
      await rm(overrideProfileDir, { recursive: true, force: true }).catch(() => {});
    }

    // #225: server-side validation failures after confirming must stay in the
    // current dialog/page, keep form values, field context and pending action,
    // without a full page re-render. Success still saves or restarts as before.
    const inlineConfigDir = await mkdtemp(join(tmpdir(), 'mirador-settings-inline-'));
    const inlineProfileDir = await mkdtemp(join(tmpdir(), 'mirador-settings-inline-profile-'));
    try {
      await writeFile(join(inlineProfileDir, 'settings.toml'), `root = "${join(FIXTURES, 'settings/root')}"\n`);
      const inlineMissingRoot = join(tmpdir(), 'mirador-inline-missing-root-225');
      const inlineServer = await startServer({
        root: join(FIXTURES, 'settings/root'),
        mode: 'trusted',
        configDir: inlineConfigDir,
        extraArgs: ['--profile', inlineProfileDir],
      });
      try {
        const inlinePage = await browser.openPage();
        try {
          await inlinePage.goto(newSettingsLink(inlineServer));
          check.eq('inline-error settings page opens', await inlinePage.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);

          await inlinePage.evaluate(`(() => {
            window.__inlineMarker = 'client';
            window.__inlineDocument = document;
            document.getElementById('settings-confirm-dialog').dataset.inlineMarker = 'client';
            const size = document.querySelector('input[name="max_preview_value"]');
            size.value = '17';
            size.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[value="save"]').click();
          })()`);
          check.eq('inline client-error test opens confirmation', await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000), true);
          await inlinePage.evaluate(`(() => {
            const input = document.querySelector('input[name="port"]');
            input.value = 'not-a-port';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('settings-confirm-confirm').click();
          })()`);
          check.eq('client validation inside confirmation reports in the dialog', await inlinePage.waitFor(`document.getElementById('settings-confirm-error')?.hidden === false && document.getElementById('settings-confirm-error').textContent.includes('监听端口必须是')`, 2000), true);
          check.eq('client validation inside confirmation keeps dialog and page', await inlinePage.evaluate(`window.__inlineMarker === 'client' && window.__inlineDocument === document && document.getElementById('settings-confirm-dialog')?.open === true && document.getElementById('settings-confirm-dialog').dataset.inlineMarker === 'client'`), true);
          check.eq('client validation inside confirmation marks and focuses error context', await inlinePage.evaluate(`(() => { const input = document.querySelector('input[name="port"]'); const goto = document.getElementById('settings-confirm-goto'); return input.getAttribute('aria-invalid') === 'true' && document.getElementById('settings-error-port')?.hidden === false && goto?.hidden === false && goto.textContent.includes('监听端口') && document.activeElement === document.getElementById('settings-confirm-confirm'); })()`), true);
          await inlinePage.evaluate(`document.getElementById('settings-confirm-goto').click()`);
          check.eq('client validation jump focuses the invalid field', await inlinePage.evaluate(`document.getElementById('settings-confirm-dialog').open === false && document.activeElement === document.querySelector('input[name="port"]') && document.getElementById('settings-error-port').hidden === false`), true);

          await inlinePage.evaluate(`(() => {
            const port = document.querySelector('input[name="port"]');
            port.value = '${inlineServer.port}';
            port.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[value="save"]').click();
          })()`);
          await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
          await inlinePage.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
          check.eq('confirmation save after inline error navigates to saved page', await inlinePage.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-saved-status') !== null && document.getElementById('settings-inline-error') === null`, 5000), true);
          const inlineSaved = await readFile(join(inlineProfileDir, 'settings.toml'), 'utf8');
          check.includes('confirmation save after inline error persists edited value', inlineSaved, 'max_preview = "17M"');

          const blocker = net.createServer();
          await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
          const blockedPort = blocker.address().port;
          let inlineRestartError = '';
          try {
            await inlinePage.evaluate(`(() => {
              window.__inlineMarker = 'restart';
              window.__inlineDocument = document;
              document.getElementById('settings-confirm-dialog').dataset.inlineMarker = 'restart';
              const port = document.querySelector('input[name="port"]');
              port.value = '${blockedPort}';
              port.dispatchEvent(new Event('input', { bubbles: true }));
              document.querySelector('button[value="restart"]').click();
            })()`);
            await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
            check.eq('restart confirmation labels pending restart action', await inlinePage.evaluate(`document.getElementById('settings-confirm-confirm')?.textContent`), '确认保存并重启');
            await inlinePage.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
            check.eq('restart server validation error stays in current confirmation', await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true && document.getElementById('settings-confirm-error')?.hidden === false && document.getElementById('settings-confirm-error').textContent.includes('无法监听')`, 5000), true);
            inlineRestartError = await inlinePage.evaluate(`document.getElementById('settings-confirm-error')?.textContent || ''`);
            check.eq('restart server validation error reuses dialog without reload', await inlinePage.evaluate(`window.__inlineMarker === 'restart' && window.__inlineDocument === document && document.getElementById('settings-confirm-dialog').dataset.inlineMarker === 'restart'`), true);
            check.eq('restart server validation error keeps port value and pending action', await inlinePage.evaluate(`(() => { const dialog = document.getElementById('settings-confirm-dialog'); const input = document.querySelector('input[name="port"]'); const button = document.getElementById('settings-confirm-confirm'); return input.value === '${blockedPort}' && input.getAttribute('aria-invalid') === 'true' && document.getElementById('settings-error-port')?.hidden === false && button?.textContent === '确认保存并重启' && dialog.querySelectorAll('.settings-confirm-item').length >= 1 && dialog.querySelector('.settings-confirm-item .settings-confirm-field')?.textContent === '监听端口'; })()`), true);
            check.eq('restart server validation error keeps dialog focus and jump', await inlinePage.evaluate(`(() => { const goto = document.getElementById('settings-confirm-goto'); return goto?.hidden === false && goto.textContent.includes('监听端口') && document.activeElement === document.getElementById('settings-confirm-confirm'); })()`), true);
            await inlinePage.evaluate(`(() => { const error = document.getElementById('settings-confirm-error'); error.textContent = ''; error.hidden = true; document.getElementById('settings-confirm-confirm').click(); })()`);
            check.eq('retrying pending restart keeps inline error without reload', await inlinePage.waitFor(`document.getElementById('settings-confirm-confirm')?.disabled === false && document.getElementById('settings-confirm-error')?.hidden === false && document.getElementById('settings-confirm-error').textContent.includes('无法监听') && document.getElementById('settings-confirm-confirm')?.textContent === '确认保存并重启'`, 5000), true);
            check.eq('retrying pending restart still uses the same dialog', await inlinePage.evaluate(`window.__inlineMarker === 'restart' && window.__inlineDocument === document && document.getElementById('settings-confirm-dialog').dataset.inlineMarker === 'restart'`), true);
          } finally {
            await new Promise((resolve) => blocker.close(resolve));
          }
          check.includes('inline restart validation error uses formal Chinese message', inlineRestartError, '无法监听');
          await inlinePage.evaluate(`document.getElementById('settings-confirm-goto').click()`);
          check.eq('restart error jump focuses port field', await inlinePage.evaluate(`document.getElementById('settings-confirm-dialog').open === false && document.activeElement === document.querySelector('input[name="port"]')`), true);

          await inlinePage.evaluate(`(() => {
            const port = document.querySelector('input[name="port"]');
            port.value = '${inlineServer.port}';
            port.dispatchEvent(new Event('input', { bubbles: true }));
            const size = document.querySelector('input[name="max_preview_value"]');
            size.value = '18';
            size.dispatchEvent(new Event('input', { bubbles: true }));
            const root = document.querySelector('input[name="root"]');
            root.value = ${JSON.stringify(inlineMissingRoot)};
            root.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[value="save"]').click();
          })()`);
          await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
          await inlinePage.evaluate(`(() => { window.__inlineMarker = 'root'; window.__inlineDocument = document; document.getElementById('settings-confirm-dialog').dataset.inlineMarker = 'root'; document.getElementById('settings-confirm-confirm').click(); })()`);
          check.eq('missing root server error shows inside current confirmation', await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true && document.getElementById('settings-confirm-error')?.textContent.includes('根目录不存在')`, 5000), true);
          check.eq('missing root server error reuses dialog without reload', await inlinePage.evaluate(`window.__inlineMarker === 'root' && window.__inlineDocument === document && document.getElementById('settings-confirm-dialog').dataset.inlineMarker === 'root'`), true);
          check.eq('missing root server error marks and reveals root field', await inlinePage.evaluate(`(() => { const input = document.querySelector('input[name="root"]'); const error = document.getElementById('settings-error-root'); const goto = document.getElementById('settings-confirm-goto'); return input.value === ${JSON.stringify(inlineMissingRoot)} && input.getAttribute('aria-invalid') === 'true' && error?.hidden === false && goto?.hidden === false && goto.textContent.includes('根目录') && input.closest('details').open === true; })()`), true);
          await inlinePage.evaluate(`document.getElementById('settings-confirm-goto').click()`);
          check.eq('missing root jump focuses root field', await inlinePage.evaluate(`document.getElementById('settings-confirm-dialog').open === false && document.activeElement === document.querySelector('input[name="root"]')`), true);

          await inlinePage.evaluate(`(() => {
            const root = document.querySelector('input[name="root"]');
            root.value = ${JSON.stringify(join(FIXTURES, 'settings/root'))};
            root.dispatchEvent(new Event('input', { bubbles: true }));
            const cert = document.querySelector('input[name="tls_cert_path"]');
            const key = document.querySelector('input[name="tls_key_path"]');
            cert.value = ${JSON.stringify(join(tmpdir(), 'mirador-inline-missing-cert-225.pem'))};
            key.value = ${JSON.stringify(join(tmpdir(), 'mirador-inline-missing-key-225.pem'))};
            cert.dispatchEvent(new Event('input', { bubbles: true }));
            key.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[value="save"]').click();
          })()`);
          await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
          await inlinePage.evaluate(`(() => { window.__inlineMarker = 'tls'; window.__inlineDocument = document; document.getElementById('settings-confirm-dialog').dataset.inlineMarker = 'tls'; document.getElementById('settings-confirm-confirm').click(); })()`);
          check.eq('invalid TLS server error shows inside current confirmation', await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true && document.getElementById('settings-confirm-error')?.textContent.includes('TLS 配置无效')`, 5000), true);
          check.eq('invalid TLS server error reuses dialog without reload', await inlinePage.evaluate(`window.__inlineMarker === 'tls' && window.__inlineDocument === document && document.getElementById('settings-confirm-dialog').dataset.inlineMarker === 'tls'`), true);
          check.eq('invalid TLS server error marks and reveals cert field', await inlinePage.evaluate(`(() => { const input = document.querySelector('input[name="tls_cert_path"]'); const error = document.getElementById('settings-error-tls_cert_path'); const goto = document.getElementById('settings-confirm-goto'); return input.getAttribute('aria-invalid') === 'true' && error?.hidden === false && error.textContent.includes('TLS 配置无效') && goto?.hidden === false && goto.textContent.includes('TLS 证书') && input.closest('details').open === true; })()`), true);
          await inlinePage.evaluate(`document.getElementById('settings-confirm-goto').click()`);
          check.eq('invalid TLS jump focuses cert field', await inlinePage.evaluate(`document.getElementById('settings-confirm-dialog').open === false && document.activeElement === document.querySelector('input[name="tls_cert_path"]')`), true);

          const inlineCodeBeforeRestart = inlineServer.runtimeCode;
          await inlinePage.evaluate(`(() => {
            const cert = document.querySelector('input[name="tls_cert_path"]');
            const key = document.querySelector('input[name="tls_key_path"]');
            cert.value = '';
            key.value = '';
            cert.dispatchEvent(new Event('input', { bubbles: true }));
            key.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[value="restart"]').click();
          })()`);
          check.eq('restart after inline errors opens confirmation', await inlinePage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000), true);
          check.eq('restart after inline errors keeps pending restart label', await inlinePage.evaluate(`document.getElementById('settings-confirm-confirm')?.textContent`), '确认保存并重启');
          await inlinePage.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
          await sleep(700);
          check.eq('inline restart server answers after restart', await waitHttp(`${inlineServer.url}/`, 8000), true);
          const refreshedInline = refreshServerRecord(inlineServer);
          check.eq('inline restart actually restarted the instance', refreshedInline?.code !== inlineCodeBeforeRestart, true);
          const inlineRestartedConfig = await readFile(join(inlineProfileDir, 'settings.toml'), 'utf8');
          check.includes('inline restart persists edited value', inlineRestartedConfig, 'max_preview = "18M"');
          check.eq('inline restart does not persist rejected TLS paths', inlineRestartedConfig.includes('tls_cert') || inlineRestartedConfig.includes('tls_key'), false);
          const inlineReopenedLink = newSettingsLink(inlineServer);
          const inlineReopened = await openSettingsLink(inlineReopenedLink);
          check.eq('inline restart opens a new settings link', inlineReopened.status, 303);
          const inlineRestartedPage = await fetchText(`${inlineServer.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: inlineReopened.cookie } });
          check.eq('inline restarted settings page loads', inlineRestartedPage.status, 200);
          check.includes('inline restarted settings page shows saved value', inlineRestartedPage.text, 'value="18M"');
        } finally {
          await inlinePage.close();
        }
      } finally {
        await inlineServer.stop();
      }
    } finally {
      await rm(inlineConfigDir, { recursive: true, force: true }).catch(() => {});
      await rm(inlineProfileDir, { recursive: true, force: true }).catch(() => {});
    }

    const sameRootEphemeral = await startServer({
      root: server.root,
      mode: 'trusted',
      configDir: server.configDir,
    });
    try {
      check.eq('second ephemeral instance on same root starts', sameRootEphemeral.instanceKind, 'ephemeral');
      check.eq('second ephemeral has distinct runtime code', sameRootEphemeral.runtimeCode !== server.runtimeCode, true);
      check.eq('second ephemeral has no config dir', sameRootEphemeral.instanceDir, null);
    } finally {
      await sameRootEphemeral.stop();
    }

    const staleConfigDir = await mkdtemp(join(tmpdir(), 'mirador-stale-'));
    try {
      await (await import('node:fs/promises')).mkdir(join(staleConfigDir, 'run'), { recursive: true });
      await writeFile(join(staleConfigDir, 'run', 'stale1234.toml'), `code = "stale1234"\nkind = "ephemeral"\npid = 999999\nstarted_unix = 1\nversion = "test"\nroot = "/tmp"\nlock_path = "${join(staleConfigDir, 'run', 'locks', 'gone.lock').replaceAll('\\', '\\\\')}"\nmain_origin = "http://127.0.0.1:1"\nmain_port = 1\nsettings_origin = ""\n`);
      await writeFile(join(staleConfigDir, 'run', 'stale1234.toml.tmp'), 'partial');
      await writeFile(join(staleConfigDir, 'run', 'stale1234.link.toml'), 'hash = "stale"\nexpires_unix = 1\n');
      await writeFile(join(staleConfigDir, 'run', 'stale1234.link.lock'), '');
      const staleList = spawnSync(server.binary, ['instances'], {
        env: { ...process.env, MIRADOR_CONFIG_DIR: staleConfigDir },
        encoding: 'utf8',
      });
      check.eq('instances ignores stale runtime record', staleList.stdout.includes('没有正在运行的 mirador 实例'), true);
      const remaining = await readdir(join(staleConfigDir, 'run'));
      check.eq('instances cleans stale runtime and temp files', remaining.length === 0, true);
      const staleLink = spawnSync(server.binary, ['settings-link', 'stale1234'], {
        env: { ...process.env, MIRADOR_CONFIG_DIR: staleConfigDir },
        encoding: 'utf8',
      });
      check.eq('settings-link rejects stale runtime code', staleLink.status === 0, false);
    } finally {
      await rm(staleConfigDir, { recursive: true, force: true }).catch(() => {});
    }
    const urlArg = spawnSync(server.binary, ['settings-link', server.runtimeCode, '--url', 'http://127.0.0.1:1'], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
    });
    check.eq('settings-link no longer accepts --url', urlArg.status === 0, false);

    const multiConfigDir = await mkdtemp(join(tmpdir(), 'mirador-multi-'));
    const multiA = await startServer({
      root: join(FIXTURES, 'settings/root'),
      mode: 'trusted',
      env: { PATH: '' },
      configDir: multiConfigDir,
    });
    try {
      const multiB = await startServer({
        root: join(FIXTURES, 'plugins/root'),
        mode: 'trusted',
        env: { PATH: '' },
        configDir: multiConfigDir,
        extraArgs: ['--profile', 'second'],
      });
      try {
        check.eq('concurrent instances have distinct runtime codes', multiA.runtimeCode !== multiB.runtimeCode, true);
        check.eq('first concurrent instance starts ephemeral', multiA.instanceKind, 'ephemeral');
        check.eq('second concurrent instance starts with profile', multiB.instanceKind, 'profile');
        check.eq('first ephemeral instance has no config dir', multiA.instanceDir, null);
        const bothInstances = spawnSync(server.binary, ['instances'], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: multiConfigDir },
          encoding: 'utf8',
        });
        check.includes('instances lists first concurrent instance', bothInstances.stdout, multiA.runtimeCode);
        check.includes('instances lists second concurrent instance', bothInstances.stdout, multiB.runtimeCode);
        check.includes('instances lists first ephemeral type', bothInstances.stdout, '临时');
        check.includes('instances lists second profile dir', bothInstances.stdout, multiB.instanceDir);

        const linkA = newSettingsLink(multiA);
        const linkB = newSettingsLink(multiB);
        check.eq('each concurrent instance gets its own settings link', linkA.includes(multiA.settingsUrl) && linkB.includes(multiB.settingsUrl) && linkA !== linkB, true);
        await page.goto(linkA);
        check.eq('browser opens first concurrent settings session', await page.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
        check.includes('first concurrent settings shows own runtime code', await page.html(), multiA.runtimeCode);
        const pageB = await browser.openPage();
        try {
          await pageB.goto(linkB);
          check.eq('same browser opens second concurrent settings session', await pageB.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
          check.includes('second concurrent settings shows own runtime code', await pageB.html(), multiB.runtimeCode);
          await page.reload();
          check.eq('second settings session does not overwrite first cookie', await page.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
          check.includes('first concurrent settings remains accessible after second link', await page.html(), multiA.runtimeCode);
          await pageB.reload();
          check.eq('second settings session remains accessible too', await pageB.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
          check.includes('second concurrent settings remains accessible', await pageB.html(), multiB.runtimeCode);
        } finally {
          await pageB.close();
        }

        const sessionA = await openSettingsLink(newSettingsLink(multiA));
        const sessionB = await openSettingsLink(newSettingsLink(multiB));
        check.eq('concurrent settings sessions open independently', sessionA.status === 303 && sessionB.status === 303, true);
        const settingsA = await fetchText(`${multiA.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessionA.cookie } });
        const settingsB = await fetchText(`${multiB.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessionB.cookie } });
        const tokenA = (/name="csrf" value="([^"]+)"/.exec(settingsA.text) || [])[1] || '';
        const tokenB = (/name="csrf" value="([^"]+)"/.exec(settingsB.text) || [])[1] || '';
        const revisionA = (/name="plugins_revision" value="([^"]*)"/.exec(settingsA.text) || [])[1] || '';
        const revisionB = (/name="plugins_revision" value="([^"]*)"/.exec(settingsB.text) || [])[1] || '';
        const concurrentForm = (srv, token, overrides = {}) => {
          const form = new FormData();
          for (const [key, value] of Object.entries({
            csrf: token, host: '127.0.0.1', port: String(srv.port), port_tries: '0',
            html_port: '', settings_port: '', root: srv.root, profile_name: 'multi-a', max_preview: '20M',
            export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
            security_level: '0', trusted: 'on', action: 'save', ...overrides,
          })) form.append(key, value);
          return form;
        };
        const pathA = join(multiConfigDir, 'manual-a-biome');
        const pathB = join(multiConfigDir, 'manual-b-biome');
        const saveA = await fetch(`${multiA.settingsUrl}/settings?__mirador=settings`, {
          method: 'POST', headers: { cookie: sessionA.cookie },
          body: concurrentForm(multiA, tokenA, {
            format_paths_form: '1', plugins_revision: revisionA,
            formatter_path_biome: pathA, security_level: '1',
          }), redirect: 'manual',
        });
        check.eq('first instance saves shared plugin revision', saveA.status, 303);
        refreshServerRecord(multiA);
        check.eq('first ephemeral save promotes to profile', multiA.instanceKind, 'profile');
        check.eq('promoted first profile dir created', multiA.instanceDir, await realpath(join(multiConfigDir, 'instances', 'multi-a')));
        const sharedPlugins = await readFile(join(multiConfigDir, 'plugins.toml'), 'utf8');
        check.includes('first instance writes shared formatter path', sharedPlugins, pathA);
        const readIfPresent = async (path) => (existsSync(path) ? readFile(path, 'utf8') : null);
        const bSettingsPath = join(multiB.instanceDir, 'settings.toml');
        const bTrustPath = join(multiConfigDir, 'trust.toml');
        const bPluginsPath = join(multiConfigDir, 'plugins.toml');
        const bSettingsBefore = await readIfPresent(bSettingsPath);
        const trustBefore = await readIfPresent(bTrustPath);
        const pluginsBefore = await readIfPresent(bPluginsPath);
        const saveB = await fetch(`${multiB.settingsUrl}/settings?__mirador=settings`, {
          method: 'POST', headers: { cookie: sessionB.cookie },
          body: concurrentForm(multiB, tokenB, {
            format_paths_form: '1', plugins_revision: revisionB,
            formatter_path_biome: pathB, security_level: '2',
          }), redirect: 'manual',
        });
        check.eq('second instance stale plugin save conflicts', saveB.status, 409);
        check.includes('second instance conflict explains refresh', await saveB.text(), '已被其他实例修改');
        const sharedPluginsAfterConflict = await readFile(join(multiConfigDir, 'plugins.toml'), 'utf8');
        check.includes('conflicting save keeps first instance plugin path', sharedPluginsAfterConflict.includes(pathA) && !sharedPluginsAfterConflict.includes(pathB), true);
        check.eq('conflicting save leaves profile settings unchanged', await readIfPresent(bSettingsPath), bSettingsBefore);
        check.eq('conflicting save leaves global trust unchanged', await readIfPresent(bTrustPath), trustBefore);
        check.eq('conflicting save leaves shared plugins unchanged', await readIfPresent(bPluginsPath), pluginsBefore);
        const trustSaveB = await fetch(`${multiB.settingsUrl}/settings?__mirador=settings`, {
          method: 'POST', headers: { cookie: sessionB.cookie },
          body: concurrentForm(multiB, tokenB, { security_level: '2' }), redirect: 'manual',
        });
        check.eq('second instance saves global trust independently', trustSaveB.status, 303);
        const trustText = await readFile(join(multiConfigDir, 'trust.toml'), 'utf8');
        check.includes('trust config keeps first root entry', trustText, multiA.root);
        check.includes('trust config adds second root entry', trustText, multiB.root);
        check.eq('trust config keeps per-root security levels', trustText.includes('security_level = 1') && trustText.includes('security_level = 2'), true);

        const restartA = await fetch(`${multiA.settingsUrl}/settings?__mirador=settings`, {
          method: 'POST', headers: { cookie: sessionA.cookie },
          body: concurrentForm(multiA, tokenA, { action: 'restart' }), redirect: 'manual',
        });
        check.eq('first concurrent instance restarts independently', restartA.status, 303);
        await sleep(700);
        check.eq('first concurrent instance answers after restart', await waitHttp(`${multiA.url}/`, 8000), true);
        refreshServerRecord(multiA);
        const stillB = await fetchText(`${multiB.url}/`);
        check.eq('second concurrent instance keeps serving during first restart', stillB.status, 200);
        const afterRestartInstances = spawnSync(server.binary, ['instances'], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: multiConfigDir },
          encoding: 'utf8',
        });
        check.includes('restarted instance keeps promoted profile dir', afterRestartInstances.stdout, multiA.instanceDir);
        check.includes('second instance runtime record survives first restart', afterRestartInstances.stdout, multiB.runtimeCode);
        const stillSessionB = await fetchText(`${multiB.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessionB.cookie } });
        check.eq('second instance settings session survives first restart', stillSessionB.status, 200);
      } finally {
        await multiB.stop();
      }
    } finally {
      await multiA.stop();
      await rm(multiConfigDir, { recursive: true, force: true }).catch(() => {});
    }

    const sharedConfigDir = await mkdtemp(join(tmpdir(), 'mirador-shared-'));
    try {
      const ephA = await startServer({ root: join(FIXTURES, 'settings/root'), mode: 'trusted', configDir: sharedConfigDir });
      const ephB = await startServer({ root: join(FIXTURES, 'settings/root'), mode: 'trusted', configDir: sharedConfigDir });
      try {
        check.eq('two ephemeral instances share one root', ephA.instanceKind === 'ephemeral' && ephB.instanceKind === 'ephemeral', true);
        check.eq('two ephemeral instances get distinct codes', ephA.runtimeCode !== ephB.runtimeCode, true);
        check.eq('ephemeral startup creates no instances dir', existsSync(join(sharedConfigDir, 'instances')), false);
        const ephLink = newSettingsLink(ephA);
        check.eq('ephemeral settings link lives under run', existsSync(join(sharedConfigDir, 'run', `${ephA.runtimeCode}.link.toml`)), true);
        const ephOpen = await openSettingsLink(ephLink);
        check.eq('ephemeral settings link opens', ephOpen.status, 303);
        check.eq('ephemeral settings link leaves no instances dir', existsSync(join(sharedConfigDir, 'instances')), false);
        const ephList = spawnSync(server.binary, ['instances'], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: sharedConfigDir },
          encoding: 'utf8',
        });
        check.eq('instances command lists both ephemerals', ephList.stdout.includes(ephA.runtimeCode) && ephList.stdout.includes(ephB.runtimeCode), true);
        check.eq('instances command marks both as ephemeral', (ephList.stdout.match(/临时/g) || []).length >= 2, true);
        const sessionA = await openSettingsLink(newSettingsLink(ephA));
        const sessionB = await openSettingsLink(newSettingsLink(ephB));
        const pageA = await fetchText(`${ephA.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessionA.cookie } });
        const pageB = await fetchText(`${ephB.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessionB.cookie } });
        const tokenA2 = (/name="csrf" value="([^"]+)"/.exec(pageA.text) || [])[1] || '';
        const tokenB2 = (/name="csrf" value="([^"]+)"/.exec(pageB.text) || [])[1] || '';
        const raceForm = (srv, token, root) => {
          const form = new FormData();
          for (const [key, value] of Object.entries({
            csrf: token, host: '127.0.0.1', port: String(srv.port), port_tries: '0',
            html_port: '', settings_port: '', root, profile_name: 'race', max_preview: '2K',
            export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
            security_level: '0', trusted: 'on', action: 'save',
          })) form.append(key, value);
          return form;
        };
        const [raceA, raceB] = await Promise.all([
          fetch(`${ephA.settingsUrl}/settings?__mirador=settings`, { method: 'POST', headers: { cookie: sessionA.cookie }, body: raceForm(ephA, tokenA2, ephA.root), redirect: 'manual' }),
          fetch(`${ephB.settingsUrl}/settings?__mirador=settings`, { method: 'POST', headers: { cookie: sessionB.cookie }, body: raceForm(ephB, tokenB2, ephB.root), redirect: 'manual' }),
        ]);
        check.eq('concurrent profile creation allows only one winner', [raceA.status, raceB.status].sort((a, b) => a - b).join(','), '303,409');
        const raceConfig = await readFile(join(await realpath(sharedConfigDir), 'instances', 'race', 'settings.toml'), 'utf8');
        check.includes('concurrent profile creation writes settings once', raceConfig, 'max_preview = "2K"');
        const instanceEntries = await readdir(join(await realpath(sharedConfigDir), 'instances'));
        check.eq('concurrent profile creation leaves no staging dir', instanceEntries.some((name) => name.startsWith('.staging-')), false);
      } finally {
        await ephA.stop();
        await ephB.stop();
      }
      check.eq('ephemeral runtime link is removed on exit', existsSync(join(sharedConfigDir, 'run', `${ephA.runtimeCode}.link.toml`)), false);

      const blockedConfigDir = await mkdtemp(join(tmpdir(), 'mirador-blocked-instances-'));
      try {
        await writeFile(join(blockedConfigDir, 'instances'), 'not a directory');
        const blockedServer = await startServer({ root: join(FIXTURES, 'settings/root'), mode: 'trusted', configDir: blockedConfigDir });
        try {
          const blockedSession = await openSettingsLink(newSettingsLink(blockedServer));
          const blockedPage = await fetchText(`${blockedServer.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: blockedSession.cookie } });
          const blockedToken = (/name="csrf" value="([^"]+)"/.exec(blockedPage.text) || [])[1] || '';
          const blockedForm = new FormData();
          for (const [key, value] of Object.entries({
            csrf: blockedToken, host: '127.0.0.1', port: String(blockedServer.port), port_tries: '0',
            html_port: '', settings_port: '', root: blockedServer.root, profile_name: 'blocked',
            max_preview: '20M', export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
            security_level: '0', trusted: 'on', action: 'save',
          })) blockedForm.append(key, value);
          const blockedSave = await fetch(`${blockedServer.settingsUrl}/settings?__mirador=settings`, {
            method: 'POST', headers: { cookie: blockedSession.cookie }, body: blockedForm, redirect: 'manual',
          });
          check.eq('ephemeral save reports profile dir creation failure', blockedSave.status, 500);
          check.includes('profile dir failure explains cause in Chinese', await blockedSave.text(), '创建 profile 暂存目录失败');
          refreshServerRecord(blockedServer);
          check.eq('failed profile creation keeps instance ephemeral', blockedServer.instanceKind, 'ephemeral');
          check.eq('failed profile creation keeps session usable', (await fetchText(`${blockedServer.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: blockedSession.cookie } })).status, 200);
        } finally {
          await blockedServer.stop();
        }
      } finally {
        await rm(blockedConfigDir, { recursive: true, force: true }).catch(() => {});
      }

      const unwritableProfileConfig = await mkdtemp(join(tmpdir(), 'mirador-unwritable-profile-'));
      try {
        await mkdir(join(unwritableProfileConfig, 'instances', 'locked'), { recursive: true });
        await mkdir(join(unwritableProfileConfig, 'instances', 'locked', 'settings.toml.lock'));
        const lockedProfile = await startServer({
          root: join(FIXTURES, 'settings/root'), mode: 'trusted', configDir: unwritableProfileConfig,
          extraArgs: ['--profile', 'locked'],
        });
        try {
          const lockedSession = await openSettingsLink(newSettingsLink(lockedProfile));
          const lockedPage = await fetchText(`${lockedProfile.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: lockedSession.cookie } });
          const lockedToken = (/name="csrf" value="([^"]+)"/.exec(lockedPage.text) || [])[1] || '';
          const lockedForm = new FormData();
          for (const [key, value] of Object.entries({
            csrf: lockedToken, host: '127.0.0.1', port: String(lockedProfile.port), port_tries: '0',
            html_port: '', settings_port: '', root: lockedProfile.root,
            max_preview: '20M', export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
            security_level: '0', trusted: 'on', action: 'save',
          })) lockedForm.append(key, value);
          const lockedSave = await fetch(`${lockedProfile.settingsUrl}/settings?__mirador=settings`, {
            method: 'POST', headers: { cookie: lockedSession.cookie }, body: lockedForm, redirect: 'manual',
          });
          check.eq('profile save reports settings lock failure', lockedSave.status, 500);
          check.includes('profile save failure explains cause in Chinese', await lockedSave.text(), '保存设置失败');
          check.eq('profile session remains usable after failed save', (await fetchText(`${lockedProfile.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: lockedSession.cookie } })).status, 200);
        } finally {
          await lockedProfile.stop();
        }
      } finally {
        await rm(unwritableProfileConfig, { recursive: true, force: true }).catch(() => {});
      }

      const profA = await startServer({
        root: join(FIXTURES, 'settings/root'), mode: 'trusted', configDir: sharedConfigDir,
        extraArgs: ['--profile', 'shared'],
      });
      const profB = await startServer({
        root: join(FIXTURES, 'plugins/root'), mode: 'trusted', configDir: sharedConfigDir,
        extraArgs: ['--profile', 'shared'],
      });
      try {
        check.eq('two instances may share one profile', profA.instanceKind === 'profile' && profB.instanceKind === 'profile', true);
        check.eq('shared profile uses one config dir', profA.instanceDir === profB.instanceDir && profA.instanceDir === join(await realpath(sharedConfigDir), 'instances', 'shared'), true);
        check.eq('shared profile instances get distinct codes', profA.runtimeCode !== profB.runtimeCode, true);
        const sharedList = spawnSync(server.binary, ['instances'], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: sharedConfigDir },
          encoding: 'utf8',
        });
        check.eq('instances lists both shared profile instances', sharedList.stdout.includes(profA.runtimeCode) && sharedList.stdout.includes(profB.runtimeCode), true);
        const sharedLinkA = newSettingsLink(profA);
        const sharedToken = new URL(sharedLinkA).searchParams.get('access') || '';
        const sharedLinkB = `${profB.settingsUrl}/settings?__mirador=settings&access=${sharedToken}`;
        const sessA = await openSettingsLink(sharedLinkA);
        const sessB = await openSettingsLink(sharedLinkB);
        check.eq('shared profile sessions open independently', sessA.status === 303 && sessB.status === 303, true);
        const pageA = await fetchText(`${profA.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessA.cookie } });
        const pageB = await fetchText(`${profB.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessB.cookie } });
        check.includes('shared profile settings page notes sharing', pageA.text, '共享配置');
        check.includes('shared profile second instance page works', pageB.text, 'settings-config-banner');
        const tokenA = (/name="csrf" value="([^"]+)"/.exec(pageA.text) || [])[1] || '';
        const sharedForm = new FormData();
        for (const [key, value] of Object.entries({
          csrf: tokenA, host: '127.0.0.1', port: String(profA.port), port_tries: '0',
          html_port: '', settings_port: '', root: profA.root, max_preview: '3K',
          export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
          security_level: '0', trusted: 'on', action: 'save',
        })) sharedForm.append(key, value);
        const sharedSave = await fetch(`${profA.settingsUrl}/settings?__mirador=settings`, {
          method: 'POST', headers: { cookie: sessA.cookie }, body: sharedForm, redirect: 'manual',
        });
        check.eq('shared profile instance saves settings', sharedSave.status, 303);
        const sharedConfig = await readFile(join(sharedConfigDir, 'instances', 'shared', 'settings.toml'), 'utf8');
        check.includes('shared profile settings written', sharedConfig, 'max_preview = "3K"');
        const staleB = await fetchText(`${profB.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: sessB.cookie } });
        check.eq('other shared profile instance keeps startup snapshot', staleB.status, 200);
        check.eq('other shared profile instance still uses old snapshot', staleB.text.includes('value="3K"'), false);
        const tokenB = (/name="csrf" value="([^"]+)"/.exec(pageB.text) || [])[1] || '';
        const sharedFormB = new FormData();
        for (const [key, value] of Object.entries({
          csrf: tokenB, host: '127.0.0.1', port: String(profB.port), port_tries: '0',
          html_port: '', settings_port: '', root: profB.root, max_preview: '5K',
          export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
          security_level: '0', trusted: 'on', action: 'save',
        })) sharedFormB.append(key, value);
        const sharedFormA2 = new FormData();
        for (const [key, value] of Object.entries({
          csrf: tokenA, host: '127.0.0.1', port: String(profA.port), port_tries: '0',
          html_port: '', settings_port: '', root: profA.root, max_preview: '4K',
          export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
          security_level: '0', trusted: 'on', action: 'save',
        })) sharedFormA2.append(key, value);
        const [concurrentSaveA, concurrentSaveB] = await Promise.all([
          fetch(`${profA.settingsUrl}/settings?__mirador=settings`, { method: 'POST', headers: { cookie: sessA.cookie }, body: sharedFormA2, redirect: 'manual' }),
          fetch(`${profB.settingsUrl}/settings?__mirador=settings`, { method: 'POST', headers: { cookie: sessB.cookie }, body: sharedFormB, redirect: 'manual' }),
        ]);
        check.eq('concurrent shared profile saves both succeed', concurrentSaveA.status === 303 && concurrentSaveB.status === 303, true);
        const sharedConfigAfterRace = await readFile(join(await realpath(sharedConfigDir), 'instances', 'shared', 'settings.toml'), 'utf8');
        check.eq('concurrent shared profile saves keep a complete file', sharedConfigAfterRace.includes('max_preview = "4K"') || sharedConfigAfterRace.includes('max_preview = "5K"'), true);
      } finally {
        await profA.stop();
        await profB.stop();
      }
    } finally {
      await rm(sharedConfigDir, { recursive: true, force: true }).catch(() => {});
    }

    const modalConfigDir = await mkdtemp(join(tmpdir(), 'mirador-profile-dialog-'));
    const modalServer = await startServer({
      root: join(FIXTURES, 'settings/root'),
      mode: 'trusted',
      configDir: modalConfigDir,
    });
    try {
      const modalPage = await browser.openPage();
      try {
        await modalPage.goto(newSettingsLink(modalServer));
        check.eq('ephemeral settings page opens for profile dialog test', await modalPage.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
        check.eq('profile dialog starts closed', await modalPage.evaluate(`document.getElementById('settings-profile-dialog')?.open === false`), true);
        await mkdir(join(modalConfigDir, 'instances', 'taken'), { recursive: true });
        await modalPage.evaluate(`document.querySelector('button[value="save"]').click()`);
        check.eq('save button opens profile dialog', await modalPage.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2000), true);
        check.eq('profile dialog confirm label for save', await modalPage.evaluate(`document.getElementById('settings-profile-confirm')?.textContent`), '创建并保存');
        check.eq('profile dialog blocks submit until confirmed', await modalPage.evaluate(`location.search.includes('saved=1')`), false);
        await modalPage.evaluate(`(() => { const input = document.getElementById('settings-profile-input'); input.value = 'taken'; input.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('settings-profile-confirm').click(); })()`);
        check.eq('duplicate profile precheck shows error inside dialog', await modalPage.waitFor(`document.getElementById('settings-profile-error')?.textContent.includes('profile 已存在：taken') && document.getElementById('settings-profile-error')?.hidden === false`, 3000), true);
        check.eq('duplicate profile precheck keeps dialog open', await modalPage.evaluate(`document.getElementById('settings-profile-dialog')?.open === true && location.search === '?__mirador=settings'`), true);
        check.eq('duplicate profile precheck opens no settings sections', await modalPage.evaluate(`document.querySelectorAll('#settings-page details[open]').length`), 0);
        await modalPage.evaluate(`(() => {
          window.__profileInlineMarker = 'keep';
          window.__profileInlineDocument = document;
          document.getElementById('settings-profile-dialog').dataset.inlineMarker = 'keep';
          const originalFetch = window.fetch.bind(window);
          window.fetch = (input, init) => String(input).includes('check_profile')
            ? Promise.reject(new Error('skip precheck'))
            : originalFetch(input, init);
          const input = document.getElementById('settings-profile-input');
          input.value = 'taken';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('settings-profile-confirm').click();
        })()`);
        check.eq('server duplicate fallback reopens dialog with error', await modalPage.waitFor(`document.getElementById('settings-profile-dialog')?.open === true && document.getElementById('settings-profile-error')?.textContent.includes('profile 已存在：taken') && location.search === '?__mirador=settings'`, 5000), true);
        check.eq('server profile error reuses the open profile dialog without page reload', await modalPage.evaluate(`window.__profileInlineMarker === 'keep' && window.__profileInlineDocument === document && document.getElementById('settings-profile-dialog').dataset.inlineMarker === 'keep'`), true);
        check.eq('server profile error keeps profile name and focus in dialog', await modalPage.evaluate(`document.getElementById('settings-profile-dialog').open === true && document.getElementById('settings-profile-input')?.value === 'taken' && document.activeElement === document.getElementById('settings-profile-input') && document.getElementById('settings-profile-goto')?.hidden === true`), true);
        check.eq('server duplicate fallback keeps sections collapsed', await modalPage.evaluate(`document.querySelectorAll('#settings-page details[open]').length`), 0);
        await modalPage.evaluate(`document.getElementById('settings-profile-cancel').click()`);
        check.eq('cancel closes profile dialog', await modalPage.evaluate(`document.getElementById('settings-profile-dialog')?.open === false`), true);
        check.eq('cancel creates no profile directory', existsSync(join(modalConfigDir, 'instances', 'browser-profile')), false);
        await modalPage.evaluate(`document.querySelector('button[value="restart"]').click()`);
        check.eq('restart button opens profile dialog', await modalPage.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2000), true);
        check.eq('profile dialog confirm label for restart', await modalPage.evaluate(`document.getElementById('settings-profile-confirm')?.textContent`), '创建并重启');
        await modalPage.evaluate(`(() => { document.getElementById('settings-profile-input').value = 'bad/name'; document.getElementById('settings-profile-confirm').click(); })()`);
        check.eq('invalid profile name keeps dialog open', await modalPage.evaluate(`document.getElementById('settings-profile-dialog')?.open === true`), true);
        check.includes('invalid profile name shows client error', await modalPage.evaluate(`document.getElementById('settings-profile-error')?.textContent || ''`), '只能包含字母');
        await modalPage.evaluate(`document.getElementById('settings-profile-cancel').click()`);
        await modalPage.evaluate(`document.querySelector('button[value="save"]').click()`);
        await modalPage.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2000);
        await modalPage.evaluate(`(() => { const input = document.getElementById('settings-profile-input'); input.value = 'browser-profile'; input.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('settings-profile-confirm').click(); })()`);
        check.eq('confirmed profile save redirects to clean saved page', await modalPage.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-page') !== null && document.getElementById('settings-profile-dialog') === null && document.body.innerText.includes('设置已保存')`, 5000), true);
        check.eq('browser profile dialog creates profile dir', existsSync(join(await realpath(modalConfigDir), 'instances', 'browser-profile', 'settings.toml')), true);
        check.eq('profile dialog disappears after promotion', await modalPage.evaluate(`document.getElementById('settings-profile-dialog') === null`), true);
      } finally {
        await modalPage.close();
      }
    } finally {
      await modalServer.stop();
      await rm(modalConfigDir, { recursive: true, force: true }).catch(() => {});
    }

    const onDemandConfig = await mkdtemp(join(tmpdir(), 'mirador-ondemand-'));
    const onDemand = await startServer({
      root: join(FIXTURES, 'settings/root'),
      mode: 'trusted',
      configDir: onDemandConfig,
      noSettings: true,
    });
    try {
      const record = (await readRuntimeRecords(onDemandConfig)).find((item) => item.code === onDemand.runtimeCode);
      check.eq('main-only startup records no settings origin', record?.settings_origin || '', '');
      const settingsPort = onDemand.port + 2;
      check.eq('main-only startup does not listen on settings port', await fetch(`http://127.0.0.1:${settingsPort}/settings?__mirador=settings`).then(() => false).catch(() => true), true);
      const onDemandLink = newSettingsLink(onDemand);
      check.eq('settings-link uses a separate settings origin on demand', new URL(onDemandLink).origin !== onDemand.url, true);
      check.eq('on-demand settings process serves link', (await openSettingsLink(onDemandLink)).status, 303);
      const onDemandUrl = onDemand.settingsUrl;
      await onDemand.stop();
      await sleep(250);
      check.eq('settings process exits after main stops', await fetch(`${onDemandUrl}/settings?__mirador=settings`).then(() => false).catch(() => true), true);
    } finally {
      await onDemand.stop().catch(() => {});
      await rm(onDemandConfig, { recursive: true, force: true }).catch(() => {});
    }

    const portMoveConfig = await mkdtemp(join(tmpdir(), 'mirador-port-move-'));
    const portMove = await startServer({
      root: join(FIXTURES, 'settings/root'),
      mode: 'trusted',
      configDir: portMoveConfig,
    });
    try {
      const portSession = await openSettingsLink(newSettingsLink(portMove));
      const portPage = await fetchText(`${portMove.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: portSession.cookie } });
      const portToken = (/name="csrf" value="([^"]+)"/.exec(portPage.text) || [])[1] || '';
      const nextPort = await freePort();
      const portForm = new FormData();
      for (const [key, value] of Object.entries({
        csrf: portToken, host: '127.0.0.1', port: String(nextPort), port_tries: '0',
        html_port: '', settings_port: '', root: portMove.root, profile_name: 'portmove',
        max_preview: '20M', export_max_bytes: '50M', export_max_pages: '200',
        export_max_depth: '16', security_level: '0', trusted: 'on', action: 'restart',
      })) portForm.append(key, value);
      const portSave = await fetch(`${portMove.settingsUrl}/settings?__mirador=settings`, {
        method: 'POST', headers: { cookie: portSession.cookie }, body: portForm, redirect: 'manual',
      });
      check.eq('saved port change restart redirects cleanly', portSave.status, 303);
      const movedUrl = `http://127.0.0.1:${nextPort}`;
      check.eq('restart with changed port listens on new port', await waitHttp(`${movedUrl}/`, 8000), true);
      check.eq('old port no longer serves after saved port change', await fetchText(`${portMove.url}/`).then(() => false).catch(() => true), true);
      check.eq('new port serves main page', (await fetchText(`${movedUrl}/`)).status, 200);
    } finally {
      await portMove.stop().catch(() => {});
      await rm(portMoveConfig, { recursive: true, force: true }).catch(() => {});
    }

    await runRuntimeScenarios(check, { server, browser, page, cookie, cleanUrl, base });
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  await runInstancesCliScenarios(check);
  const offline = spawnSync(server.binary, ['settings-link', server.runtimeCode], {
    env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
    encoding: 'utf8',
  });
  check.eq('settings-link fails when server is stopped', offline.status === 0, false);
  check.includes('settings-link explains missing server', `${offline.stderr}${offline.stdout}`, '找不到运行码');
}
