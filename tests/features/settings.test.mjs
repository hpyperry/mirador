import { FIXTURES, startServer, launchBrowser, fetchText, waitHttp, sleep, hasCommand, newSettingsLink, openSettingsLink, freePort, readRuntimeRecords } from './harness.mjs';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import https from 'node:https';
import net from 'node:net';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'settings/root') });
  const browser = await launchBrowser();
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
    check.eq('settings content hidden without link', closed.text.includes('settings-standalone-card'), false);
    check.eq('settings origin unmarked settings is 404', (await fetch(`${server.settingsUrl}/settings`)).status, 404);
    check.eq('removed unlock endpoint is gone', (await fetch(`${server.settingsUrl}/settings/unlock?__mirador=settings`)).status, 404);
    check.eq('unmarked settings path on main is a file path', (await fetch(`${server.url}/settings`)).status, 404);
    check.eq('settings origin does not expose root files', (await fetchText(`${server.settingsUrl}/small.txt`)).status, 404);

    const cli = spawnSync(server.binary, ['settings-link', server.runtimeCode], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
    });
    check.eq('cli settings-link command succeeds', cli.status, 0);
    check.includes('cli prints one-time link', cli.stdout, '一次性设置链接：');
    check.includes('cli prints link expiry', cli.stdout, '10 分钟内有效，打开一次后失效');
    const cliLink = (/一次性设置链接：(\S+)/.exec(cli.stdout) || [])[1] || '';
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
    check.eq('one-time link cannot be opened twice', reused.status, 404);
    check.eq('reused link sets no cookie', reused.setCookie, '');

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
    check.includes('settings form exposes settings port', settingsHtml, 'name="settings_port"');
    check.includes('settings shows prominent config file banner', settingsHtml, 'id="settings-config-banner"');
    check.includes('settings banner shows current instance config', settingsHtml, '当前实例配置');
    check.includes('settings banner shows global shared config', settingsHtml, '全局共享配置');
    check.includes('settings banner shows instance config dir', settingsHtml, server.instanceDir);
    check.eq('settings banner shows settings.toml state', settingsHtml.includes('settings.toml') && settingsHtml.includes('尚未创建，使用默认值'), true);
    check.includes('settings banner shows plugins.toml path', settingsHtml, 'plugins.toml');
    check.includes('settings banner shows trust.toml path', settingsHtml, 'trust.toml');
    check.eq('settings root field is readonly', /name="root"[^>]*readonly|readonly[^>]*name="root"/.test(settingsHtml), true);
    const homePage = await fetchText(`${server.url}/`);
    check.includes('main page footer shows instance code', homePage.text, `class="app-foot" data-instance-code="${server.runtimeCode}"`);
    const footerHtml = (/<footer class="app-foot"[\s\S]*?<\/footer>/.exec(homePage.text) || [''])[0];
    check.eq('footer omits absolute root and config paths', footerHtml.includes(server.root) || footerHtml.includes(server.instanceDir), false);
    const instancesCli = spawnSync(server.binary, ['instances'], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
    });
    check.eq('instances command succeeds', instancesCli.status, 0);
    check.includes('instances lists runtime code', instancesCli.stdout, server.runtimeCode);
    check.includes('instances lists root directory', instancesCli.stdout, server.root);
    check.includes('instances lists main address', instancesCli.stdout, `http://127.0.0.1:${server.port}`);
    check.includes('instances lists settings origin', instancesCli.stdout, server.settingsUrl);
    check.includes('instances lists instance config dir', instancesCli.stdout, server.instanceDir);
    check.includes('settings config path marked read-only', settingsHtml, 'settings-config-badge">只读');
    check.includes('settings config copy action present', settingsHtml, 'data-copy-config="#settings-config-path"');
    check.eq('settings removes old subtitle text', settingsHtml.includes('设置保存到配置文件，重启服务后生效'), false);
    check.eq('settings removes old meta text', settingsHtml.includes('命令行的持久化配置'), false);
    check.includes('settings form uploads multipart', settingsHtml, 'enctype="multipart/form-data"');
    check.includes('TLS uses file picker', settingsHtml, 'type="file" name="tls_cert_file"');
    check.includes('TLS offers manual cert path input', settingsHtml, 'name="tls_cert_path"');
    check.includes('TLS offers manual key path input', settingsHtml, 'name="tls_key_path"');
    check.includes('formatter config offers executable upload input', settingsHtml, 'type="file" name="formatter_file_biome"');
    check.eq('settings page has csrf token', /name="csrf" value="[^"]+"/.test(settingsHtml), true);
    check.eq('settings assets load on settings origin', (await fetch(`${server.settingsUrl}/_assets/app.css?__mirador=asset&v=x`)).status, 200);
    const token = (/name="csrf" value="([^"]+)"/.exec(settingsHtml) || [])[1] || '';

    const ping = await fetch(`${cleanUrl}&ping=1`, { headers: { cookie } });
    check.eq('settings ping ok with session', ping.status, 200);
    const pingAnon = await fetch(`${cleanUrl}&ping=1`);
    check.eq('settings ping hidden without session', pingAnon.status, 404);

    const post = (body, headers = {}) => {
      const form = new FormData();
      for (const [key, value] of Object.entries(body)) form.append(key, value);
      return fetch(cleanUrl, {
        method: 'POST',
        headers: { cookie, ...headers },
        body: form,
        redirect: 'manual',
      });
    };
    const base = {
      csrf: token,
      host: '127.0.0.1',
      port: String(server.port),
      port_tries: '0',
      html_port: '',
      settings_port: '',
      root: server.root,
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
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const blockedPort = blocker.address().port;
    try {
      const occupied = await post({ ...base, port: String(blockedPort) });
      check.eq('settings rejects occupied listen port before restart', occupied.status, 400);
      const occupiedHtml = await occupied.text();
      check.includes('occupied port explains in Chinese', occupiedHtml, '无法监听');
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
    const stalePlugin = await post({
      ...base,
      plugins_form: '1',
      format_paths_form: '1',
      plugins_revision: 'stale-revision',
      'plugin:format-prettier': 'on',
    });
    check.eq('stale plugin config revision is rejected', stalePlugin.status, 409);
    check.includes('stale plugin config explains conflict', await stalePlugin.text(), '已被其他实例修改');
    const saveOnly = await post({ ...base, action: 'save', max_preview: '2K' });
    check.eq('settings save without restart redirects', saveOnly.status, 303);
    check.eq('settings save without restart returns to saved page', saveOnly.headers.get('location'), '/settings?__mirador=settings&saved=1');
    const savedPage = await fetchText(`${cleanUrl}&saved=1`, { headers: { cookie } });
    check.eq('save without restart keeps session alive', savedPage.status, 200);
    check.includes('save without restart shows saved notice', savedPage.text, '设置已保存，尚未重启');
    check.includes('save without restart shows saved value', savedPage.text, 'value="2K"');
    const savedConfig = await readFile(server.settingsPath, 'utf8');
    check.includes('save without restart persists config', savedConfig, 'max_preview = "2K"');
    const beforeRestart = await fetchText(`${server.url}/small.txt`);
    check.eq('save without restart does not apply runtime config yet', beforeRestart.text.includes('data-source-lite="1"'), false);
    const restart = await post(base);
    check.eq('settings save-and-restart redirects', restart.status, 303);
    check.eq('settings save-and-restart returns to restarting page', restart.headers.get('location'), '/settings?__mirador=settings&restarting=1');
    await sleep(700);
    check.eq('server answers after restart', await waitHttp(`${server.url}/`, 8000), true);
    const after = await fetchText(`${server.url}/small.txt`);
    check.includes('restart applied max-preview', after.text, 'data-source-lite="1"');
    const configText = await readFile(server.settingsPath, 'utf8');
    check.includes('settings persisted to config file', configText, 'max_preview = "1K"');
    check.eq('old session invalid after restart', (await fetchText(cleanUrl, { headers: { cookie } })).status, 404);
    check.eq('old session ping invalid after restart', (await fetch(`${cleanUrl}&ping=1`, { headers: { cookie } })).status, 404);
    const reopened = await openSettingsLink(newSettingsLink(server));
    check.eq('new link works after restart', reopened.status, 303);
    cookie = reopened.cookie;
    const settingsAfter = await fetchText(cleanUrl, { headers: { cookie } });
    check.eq('new session loads settings after restart', settingsAfter.status, 200);
    check.includes('settings page shows saved value after restart', settingsAfter.text, 'value="1K"');
    check.eq('settings banner shows saved instance config after restart', settingsAfter.text.includes('settings.toml') && settingsAfter.text.includes('is-saved">已保存'), true);
    const tokenAfter = (/name="csrf" value="([^"]+)"/.exec(settingsAfter.text) || [])[1] || '';

    const oldCookie = cookie;
    const thirdLink = newSettingsLink(server);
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
    const settingsLock = await fetch(`${server.settingsUrl}/settings/lock?__mirador=settings`, {
      method: 'POST',
      headers: { cookie },
    });
    check.eq('leave lock endpoint returns no content', settingsLock.status, 204);
    check.includes('leave lock clears cookie', settingsLock.headers.get('set-cookie') || '', 'Max-Age=0');
    check.eq('locked session loses settings access', (await fetchText(cleanUrl, { headers: { cookie } })).status, 404);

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
    await page.reload();
    check.eq('settings reload keeps session', await page.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
    check.eq('settings reload stays on settings origin', await page.evaluate(`location.origin`), server.settingsUrl);
    check.eq('settings header sticky on desktop', await page.evaluate(`getComputedStyle(document.querySelector('.settings-standalone-head')).position`), 'sticky');
    check.eq('settings summary hover corners follow rounded group', await page.evaluate(`(() => { const style = getComputedStyle(document.querySelector('.settings-summary')); return parseFloat(style.borderTopLeftRadius) > 0 && parseFloat(style.borderTopRightRadius) > 0 && parseFloat(style.borderBottomLeftRadius) > 0 && parseFloat(style.borderBottomRightRadius) > 0; })()`), true);
    await page.evaluate(`(() => { const group = document.querySelectorAll('#settings-plugins details.plugin-group')[2]; group?.querySelector('summary')?.click(); })()`);
    check.eq('settings plugin subgroup expands on click', await page.evaluate(`document.querySelectorAll('#settings-plugins details.plugin-group')[2]?.open === true`), true);
    check.eq('settings plugin path config lives inside formatter card', await page.evaluate(`(() => { const input = document.querySelector('input[name="formatter_path_biome"]'); return Boolean(input?.closest('.plugin-card .plugin-config')); })()`), true);
    await page.evaluate(`document.querySelectorAll('#settings-page details').forEach((details) => { details.open = true; })`);
    check.eq('plugin dependency tooltip anchors inside plugin card', await page.evaluate(`(() => {
      const card = Array.from(document.querySelectorAll('.plugin-card')).find((node) => node.querySelector('.plugin-id')?.textContent === 'ext-highlight');
      const deps = card?.querySelector('.plugin-deps');
      const help = deps?.querySelector('.settings-help');
      if (!help || !deps) return false;
      const pseudo = getComputedStyle(help, '::after');
      const depsRect = deps.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const width = parseFloat(pseudo.width) || 0;
      return getComputedStyle(deps).position === 'relative' &&
        getComputedStyle(help).position === 'static' &&
        pseudo.left === '0px' &&
        depsRect.left >= cardRect.left && depsRect.left + width <= cardRect.right + 1;
    })()`), true);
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
      check.eq('manual profile settings page marks saved config', profilePage.text.includes('settings.toml') && profilePage.text.includes('is-saved">已保存'), true);
    } finally {
      await profileServer.stop();
      await rm(customProfileDir, { recursive: true, force: true }).catch(() => {});
    }

    const duplicate = spawnSync(server.binary, [
      '--root', server.root, '--host', '127.0.0.1', '--port', String(await freePort()),
      '--port-tries', '0', '--trust',
    ], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8',
      timeout: 5000,
    });
    check.eq('duplicate default instance is rejected', duplicate.status === 0, false);
    check.includes('duplicate instance explains running process', `${duplicate.stderr}${duplicate.stdout}`, '已有进程在运行');

    const staleConfigDir = await mkdtemp(join(tmpdir(), 'mirador-stale-'));
    try {
      await (await import('node:fs/promises')).mkdir(join(staleConfigDir, 'run'), { recursive: true });
      await writeFile(join(staleConfigDir, 'run', 'stale1234.toml'), `code = "stale1234"\npid = 999999\nstarted_unix = 1\nroot = "/tmp"\nconfig_id = "root-x"\nconfig_dir = "/tmp/x"\nlock_path = "${join(staleConfigDir, 'run', 'locks', 'gone.lock').replaceAll('\\', '\\\\')}"\nmain_origin = "http://127.0.0.1:1"\nmain_port = 1\nsettings_origin = ""\n`);
      await writeFile(join(staleConfigDir, 'run', 'stale1234.toml.tmp'), 'partial');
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
        check.eq('two instances share base config but use separate instance dirs', multiA.instanceDir !== multiB.instanceDir && multiA.runtimeCode !== multiB.runtimeCode, true);
        const bothInstances = spawnSync(server.binary, ['instances'], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: multiConfigDir },
          encoding: 'utf8',
        });
        check.includes('instances lists first concurrent instance', bothInstances.stdout, multiA.runtimeCode);
        check.includes('instances lists second concurrent instance', bothInstances.stdout, multiB.runtimeCode);
        check.includes('instances distinguishes both instance dirs', bothInstances.stdout, multiA.instanceDir);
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
            html_port: '', settings_port: '', root: srv.root, max_preview: '20M',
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
        const sharedPlugins = await readFile(join(multiConfigDir, 'plugins.toml'), 'utf8');
        check.includes('first instance writes shared formatter path', sharedPlugins, pathA);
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
        const stillB = await fetchText(`${multiB.url}/`);
        check.eq('second concurrent instance keeps serving during first restart', stillB.status, 200);
        const afterRestartInstances = spawnSync(server.binary, ['instances'], {
          env: { ...process.env, MIRADOR_CONFIG_DIR: multiConfigDir },
          encoding: 'utf8',
        });
        check.includes('restarted instance keeps same config id', afterRestartInstances.stdout, multiA.instanceDir);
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

    await page.goto(`${server.url}/`);
    await sleep(250);
    await page.goto(cleanUrl);
    const afterLeave = await page.html();
    check.eq('leaving settings page invalidates session', afterLeave.includes('id="settings-page"'), false);

    if (hasCommand('openssl')) {
      const dir = await mkdtemp(join(tmpdir(), 'mirador-settings-tls-'));
      try {
        const certPath = join(dir, 'cert.pem');
        const keyPath = join(dir, 'key.pem');
        const generated = spawnSync('openssl', [
          'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
          '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', '/CN=localhost',
        ], { encoding: 'utf8' });
        check.eq('test tls cert generated', generated.status, 0);
        const tlsSession = await openSettingsLink(newSettingsLink(server));
        check.eq('tls test opens settings session', tlsSession.status, 303);
        cookie = tlsSession.cookie;
        const current = await fetchText(cleanUrl, { headers: { cookie } });
        const tlsToken = (/name="csrf" value="([^"]+)"/.exec(current.text) || [])[1] || '';
        const relativeCert = new FormData();
        for (const [key, value] of Object.entries({ ...base, csrf: tlsToken })) relativeCert.append(key, value);
        relativeCert.append('tls_cert_path', 'cert.pem');
        relativeCert.append('tls_key_path', keyPath);
        const relativeTls = await fetch(cleanUrl, {
          method: 'POST',
          headers: { cookie },
          body: relativeCert,
          redirect: 'manual',
        });
        check.eq('settings rejects relative TLS path', relativeTls.status, 400);
        check.includes('relative TLS path explains absolute path', await relativeTls.text(), '必须是服务器上的绝对路径');
        const badManual = new FormData();
        for (const [key, value] of Object.entries({ ...base, csrf: tlsToken })) badManual.append(key, value);
        badManual.append('tls_cert_path', certPath);
        badManual.append('tls_key_path', join(dir, 'missing-key.pem'));
        const badManualTls = await fetch(cleanUrl, {
          method: 'POST',
          headers: { cookie },
          body: badManual,
          redirect: 'manual',
        });
        check.eq('settings rejects invalid manual TLS paths', badManualTls.status, 400);
        check.includes('invalid manual TLS paths explain failure', await badManualTls.text(), 'TLS 配置无效');
        const badForm = new FormData();
        for (const [key, value] of Object.entries({ ...base, csrf: tlsToken })) badForm.append(key, value);
        badForm.append('tls_cert_file', new Blob(['not a cert'], { type: 'text/plain' }), 'bad.pem');
        badForm.append('tls_key_file', new Blob(['not a key'], { type: 'text/plain' }), 'bad.key');
        const badTls = await fetch(cleanUrl, {
          method: 'POST',
          headers: { cookie },
          body: badForm,
          redirect: 'manual',
        });
        check.eq('settings rejects invalid TLS upload', badTls.status, 400);
        const tlsForm = new FormData();
        const fields = { ...base, csrf: tlsToken, tls_cert_file: undefined };
        for (const [key, value] of Object.entries(fields)) {
          if (value !== undefined) tlsForm.append(key, value);
        }
        tlsForm.append('tls_cert_file', new Blob([await readFile(certPath)], { type: 'application/x-pem-file' }), 'cert.pem');
        tlsForm.append('tls_key_file', new Blob([await readFile(keyPath)], { type: 'application/x-pem-file' }), 'key.pem');
        const tlsSave = await fetch(cleanUrl, {
          method: 'POST',
          headers: { cookie },
          body: tlsForm,
          redirect: 'manual',
        });
        check.eq('settings saves uploaded TLS files and restarts', tlsSave.status, 303);
        await sleep(900);
        const storedTls = await readdir(join(server.instanceDir, 'tls'));
        check.eq('TLS files written under config dir', storedTls.includes('cert.pem') && storedTls.includes('key.pem'), true);
        const configWithTls = await readFile(server.settingsPath, 'utf8');
        check.includes('settings config points at stored TLS files', configWithTls, 'tls_cert =');
        const tlsOrigin = new URL(server.settingsUrl);
        const tlsUp = await new Promise((resolve) => {
          const req = https.get({
            host: tlsOrigin.hostname,
            port: tlsOrigin.port,
            path: '/settings?__mirador=settings&ping=1',
            rejectUnauthorized: false,
            timeout: 2000,
          }, (res) => {
            res.resume();
            resolve(res.statusCode === 404);
          });
          req.on('error', () => resolve(false));
          req.on('timeout', () => { req.destroy(); resolve(false); });
        });
        check.eq('server restarted with https settings origin', tlsUp, true);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  const offline = spawnSync(server.binary, ['settings-link', server.runtimeCode], {
    env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
    encoding: 'utf8',
  });
  check.eq('settings-link fails when server is stopped', offline.status === 0, false);
  check.includes('settings-link explains missing server', `${offline.stderr}${offline.stdout}`, '找不到运行码');
}
