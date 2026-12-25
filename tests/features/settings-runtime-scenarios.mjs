import { FIXTURES, startServer, launchBrowser, fetchText, waitHttp, sleep, hasCommand, newSettingsLink, openSettingsLink, freePort, readRuntimeRecords, refreshServerRecord, settingsCleanUrl } from './harness.mjs';
import { join } from 'node:path';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chmod, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import https from 'node:https';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { settingsField, settingsText, settingsChecked, settingsSelected, settingsFormValues, postSettings, readSettingsPage, trustRootSections } from './settings-helpers.mjs';
import { runGlobalSettingsScenario } from './settings-global.mjs';


/** Runtime/port/root/TLS/profile scenarios (split from settings.test.mjs). */
export async function runRuntimeScenarios(check, ctx) {
  const { server, browser, page, base } = ctx;
  let cookie = ctx.cookie;
    // #246: startup ports do not shift; the HTML origin port is checked only
    // when untrusted HTML actually takes effect.
    const actualConfigDir = await mkdtemp(join(tmpdir(), 'mirador-actual-ports-'));
    const actualServer = await startServer({
      root: join(FIXTURES, 'settings/root'), mode: 'untrusted', configDir: actualConfigDir,
    });
    try {
      const actualRecord = (await readRuntimeRecords(actualConfigDir)).find((item) => item.code === actualServer.runtimeCode);
      const actualPort = actualServer.port;
      const actualHtmlPort = String(actualRecord.html_port);
      const actualSession = await openSettingsLink(newSettingsLink(actualServer));
      const actualHtml = await readSettingsPage(actualServer, actualSession.cookie);
      check.eq('settings page shows actual main port', settingsField(actualHtml, 'port'), String(actualPort));
      check.eq('settings page shows actual auto html port', settingsField(actualHtml, 'html_port'), actualHtmlPort);
      check.eq('runtime card shows current running main port', settingsText(actualHtml, 'settings-running-main-port'), String(actualPort));
      check.eq('runtime card drops repeated save timing footnotes', [actualHtml.includes('端口显示启动时的实际绑定值'), actualHtml.includes('重启前保持不变'), actualHtml.includes('保存后写入 Profile，重启后生效；只保存不会改变当前运行。')], [false, false, false]);
      check.eq('runtime card hides the Profile badge and saved-pending heading before any save', [actualHtml.includes('class="settings-config-state is-saved">Profile</span>'), actualHtml.includes('已保存待重启')], [false, false]);
      check.eq('runtime card omits the empty saved column before any save', [actualHtml.includes('尚未保存'), actualHtml.includes('settings-config-grid is-single')], [false, true]);
      const actualSave = await postSettings(actualServer, actualSession.cookie, settingsFormValues(actualHtml, { profile_name: 'actuals', action: 'save' }));
      check.eq('saving actual ports without restart succeeds', actualSave.status, 303);
      const actualToml = await readFile(join(actualConfigDir, 'instances', 'actuals', 'settings.toml'), 'utf8');
      check.includes('save pins actual main port', actualToml, `port = ${actualPort}`);
      check.eq('save keeps untouched html port auto', /^html_port\s*=/m.test(actualToml), false);
      const actualAfter = await readSettingsPage(actualServer, actualSession.cookie);
      check.eq('save-only page hides saved section when it matches running', [actualAfter.includes('与当前运行一致'), actualAfter.includes('已保存配置'), actualAfter.includes('settings-saved-root')], [false, false, false]);
      const nextPort = await freePort();
      const pendingSave = await postSettings(actualServer, actualSession.cookie, settingsFormValues(actualAfter, { profile_name: 'actuals', action: 'save', port: String(nextPort) }));
      check.eq('save-only port change succeeds', pendingSave.status, 303);
      const pendingHtml = await readSettingsPage(actualServer, actualSession.cookie);
      check.eq('save-only keeps running main port', settingsText(pendingHtml, 'settings-running-main-port'), String(actualPort));
      check.eq('saved main port is the pending value', settingsText(pendingHtml, 'settings-saved-main-port'), String(nextPort));
      check.includes('pending save shows the saved-pending heading', pendingHtml, '已保存待重启');
      check.eq('pending port is shown in the form', settingsField(pendingHtml, 'port'), String(nextPort));
      check.eq('old port still serves before restart', (await fetchText(`${actualServer.url}/small.txt`)).status, 200);
      check.eq('pending port is not listening before restart', await fetchText(`http://127.0.0.1:${nextPort}/`).then(() => false).catch(() => true), true);
      const portRestart = await postSettings(actualServer, actualSession.cookie, settingsFormValues(pendingHtml, { profile_name: 'actuals', action: 'restart' }));
      check.eq('save-and-restart with changed port succeeds', portRestart.status, 303);
      check.eq('server comes back on the saved port', await waitHttp(`http://127.0.0.1:${nextPort}/`, 8000), true);
      await sleep(150);
      check.eq('old port closes after port restart', await fetchText(`${actualServer.url}/`).then(() => false).catch(() => true), true);

      const htmlBlocker = net.createServer();
      await new Promise((resolve) => htmlBlocker.listen(0, '127.0.0.1', resolve));
      const occupiedHtmlPort = htmlBlocker.address().port;
      try {
        const afterRestartSession = await openSettingsLink(newSettingsLink(actualServer));
        const afterRestartPage = await readSettingsPage(actualServer, afterRestartSession.cookie);
        const htmlSave = await postSettings(actualServer, afterRestartSession.cookie, settingsFormValues(afterRestartPage, { html_port: String(occupiedHtmlPort), action: 'save' }));
        check.eq('settings save does not preflight an occupied html port', htmlSave.status, 303);
        const htmlToml = await readFile(join(actualConfigDir, 'instances', 'actuals', 'settings.toml'), 'utf8');
        check.includes('html port is saved without a startup check', htmlToml, `html_port = ${occupiedHtmlPort}`);
      } finally {
        await new Promise((resolve) => htmlBlocker.close(resolve));
      }
    } finally {
      await actualServer.stop().catch(() => {});
      await rm(actualConfigDir, { recursive: true, force: true }).catch(() => {});
    }

    const portConflictDir = await mkdtemp(join(tmpdir(), 'mirador-port-conflict-'));
    const blockedListener = net.createServer();
    await new Promise((resolve) => blockedListener.listen(0, '127.0.0.1', resolve));
    const blockedPort = blockedListener.address().port;
    try {
      const conflictEnv = { ...process.env, MIRADOR_CONFIG_DIR: portConflictDir };
      const mainConflict = spawnSync(server.binary, ['--root', join(FIXTURES, 'settings/root'), '--host', '127.0.0.1', '--port', String(blockedPort), '--trust'], { env: conflictEnv, encoding: 'utf8', timeout: 8000 });
      check.eq('occupied main port fails startup without fallback', mainConflict.status, 1);
      check.includes('occupied main port asks for --port', mainConflict.stderr, `端口 ${blockedPort} 已被占用，请用 --port 换一个端口`);
      const htmlConflict = spawnSync(server.binary, ['--root', join(FIXTURES, 'settings/root'), '--host', '127.0.0.1', '--port', '0', '--untrusted', '--html-port', String(blockedPort)], { env: conflictEnv, encoding: 'utf8', timeout: 8000 });
      check.eq('occupied html port fails startup for untrusted html', htmlConflict.status, 1);
      check.includes('occupied html port asks for --html-port', htmlConflict.stderr, `HTML 第二 origin 端口 ${blockedPort} 已被占用，请用 --html-port 换一个端口`);
      const trustedIgnoringHtmlPort = await startServer({ root: join(FIXTURES, 'settings/root'), mode: 'trusted', extraArgs: ['--html-port', String(blockedPort)] });
      try {
        check.eq('trusted startup ignores the html port conflict', (await fetchText(`${trustedIgnoringHtmlPort.url}/`)).status, 200);
      } finally {
        await trustedIgnoringHtmlPort.stop().catch(() => {});
      }
    } finally {
      await new Promise((resolve) => blockedListener.close(resolve));
      await rm(portConflictDir, { recursive: true, force: true }).catch(() => {});
    }

    // #200: editable root saved via profile, per-new-root trust resolution.
    const rootEditConfig = await mkdtemp(join(tmpdir(), 'mirador-root-edit-'));
    const rootA = join(rootEditConfig, 'a');
    const rootB = join(rootEditConfig, 'b');
    await mkdir(rootA, { recursive: true });
    await mkdir(rootB, { recursive: true });
    await writeFile(join(rootA, 'a-only.txt'), 'root A\n');
    await writeFile(join(rootB, 'b-only.txt'), 'root B\n');
    await writeFile(join(rootB, 'page.html'), '<!doctype html><title>B</title><p>root B html</p>\n');
    const realA = await realpath(rootA);
    const realB = await realpath(rootB);
    await mkdir(join(rootEditConfig, 'instances', 'rootedit'), { recursive: true });
    await writeFile(join(rootEditConfig, 'instances', 'rootedit', 'settings.toml'), `root = "${realA}"\n`);
    await writeFile(join(rootEditConfig, 'trust.toml'), `[roots."${realA}"]\ntrusted = true\nsecurity_level = 0\n\n[roots."${realB}"]\ntrusted = false\nsecurity_level = 2\n`);
    const rootServer = await startServer({ root: realA, mode: 'none', configDir: rootEditConfig, omitRoot: true, extraArgs: ['--profile', 'rootedit'] });
    try {
      const rootSession = await openSettingsLink(newSettingsLink(rootServer));
      const rootHtml = await readSettingsPage(rootServer, rootSession.cookie);
      check.eq('profile root is the starting form value', settingsField(rootHtml, 'root'), realA);
      check.eq('trust starts from running root config', settingsChecked(rootHtml, 'trusted'), true);
      const rootSave = await postSettings(rootServer, rootSession.cookie, settingsFormValues(rootHtml, { profile_name: 'rootedit', root: realB, action: 'save' }));
      check.eq('save-only root change succeeds', rootSave.status, 303);
      const rootToml = await readFile(join(rootEditConfig, 'instances', 'rootedit', 'settings.toml'), 'utf8');
      check.includes('profile stores the edited root', rootToml, `root = "${realB}"`);
      const trustAfterRoot = await readFile(join(rootEditConfig, 'trust.toml'), 'utf8');
      const trustSections = trustRootSections(trustAfterRoot);
      check.includes('old root trust entry is kept', trustSections[realA] || '', 'trusted = true');
      check.includes('new root adopts existing trusted=false', trustSections[realB] || '', 'trusted = false');
      check.includes('new root adopts existing security_level=2', trustSections[realB] || '', 'security_level = 2');
      check.eq('old root still serves after save-only root change', (await fetchText(`${rootServer.url}/a-only.txt`)).status, 200);
      check.eq('new root is not served before restart', (await fetchText(`${rootServer.url}/b-only.txt`)).status, 404);
      const rootAfter = await readSettingsPage(rootServer, rootSession.cookie);
      check.eq('runtime card shows current running root', settingsText(rootAfter, 'settings-running-root'), realA);
      check.eq('runtime card shows saved root', settingsText(rootAfter, 'settings-saved-root'), realB);
      check.includes('pending root save shows the saved-pending heading', rootAfter, '已保存待重启');
      check.eq('root form keeps the saved root value', settingsField(rootAfter, 'root'), realB);
      check.eq('form adopts new root trust after save-only', settingsChecked(rootAfter, 'trusted'), false);
      check.eq('form adopts new root security level after save-only', settingsSelected(rootAfter, 'security_level'), '2');
      const rootRestart = await postSettings(rootServer, rootSession.cookie, settingsFormValues(rootAfter, { profile_name: 'rootedit', action: 'restart' }));
      check.eq('save-and-restart root change succeeds', rootRestart.status, 303);
      await sleep(700);
      check.eq('server answers after root restart', await waitHttp(`${rootServer.url}/`, 8000), true);
      check.eq('new root serves its file after restart', (await fetchText(`${rootServer.url}/b-only.txt`)).status, 200);
      check.eq('old root file is gone after restart', (await fetchText(`${rootServer.url}/a-only.txt`)).status, 404);
      check.eq('restarted root resolves trust from its own config', (await fetch(`${rootServer.url}/page.html`, { redirect: 'manual' })).status, 302);
      const restartedSession = await openSettingsLink(newSettingsLink(rootServer));
      const restartedHtml = await readSettingsPage(rootServer, restartedSession.cookie);
      check.eq('restarted settings page keeps saved root', settingsField(restartedHtml, 'root'), realB);
      const trustEdit = await postSettings(rootServer, restartedSession.cookie, settingsFormValues(restartedHtml, { profile_name: 'rootedit', trusted: 'on', security_level: '1', action: 'restart' }));
      check.eq('editing trust with unchanged root saves and restarts', trustEdit.status, 303);
      await sleep(700);
      check.eq('server answers after trust restart', await waitHttp(`${rootServer.url}/`, 8000), true);
      check.eq('edited trust applies to new root after restart', (await fetchText(`${rootServer.url}/page.html`)).status, 200);
      const trustEdited = trustRootSections(await readFile(join(rootEditConfig, 'trust.toml'), 'utf8'));
      check.includes('edited trust is persisted under new root', trustEdited[realB] || '', 'trusted = true');
      check.includes('edited security level is persisted under new root', trustEdited[realB] || '', 'security_level = 1');
    } finally {
      await rootServer.stop().catch(() => {});
    }

    // #200: an explicit --root override is editable; saving + restarting with
    // the profile only clears the override and applies the new root.
    const cliRootConfig = join(rootEditConfig, 'cli-config');
    const cliA = join(rootEditConfig, 'cli-a');
    const cliB = join(rootEditConfig, 'cli-b');
    const cliOld = join(rootEditConfig, 'cli-old');
    for (const dir of [cliA, cliB, cliOld]) await mkdir(dir, { recursive: true });
    await writeFile(join(cliA, 'a-only.txt'), 'cli root A\n');
    await writeFile(join(cliB, 'b-only.txt'), 'cli root B\n');
    await writeFile(join(cliOld, 'old-only.txt'), 'cli root old\n');
    const realCliA = await realpath(cliA);
    const realCliB = await realpath(cliB);
    const realCliOld = await realpath(cliOld);
    await mkdir(join(cliRootConfig, 'instances', 'cliedit'), { recursive: true });
    await writeFile(join(cliRootConfig, 'instances', 'cliedit', 'settings.toml'), `root = "${realCliOld}"\n`);
    await writeFile(join(cliRootConfig, 'trust.toml'), `[roots."${realCliA}"]\ntrusted = true\nsecurity_level = 0\n`);
    const cliRootServer = await startServer({ root: realCliA, mode: 'none', configDir: cliRootConfig, extraArgs: ['--profile', 'cliedit'] });
    try {
      const cliRootSession = await openSettingsLink(newSettingsLink(cliRootServer));
      const cliRootHtml = await readSettingsPage(cliRootServer, cliRootSession.cookie);
      check.eq('CLI --root override fills editable root field', settingsField(cliRootHtml, 'root'), realCliA);
      check.eq('CLI --root override is still marked', /data-override-field="root"/.test(cliRootHtml), true);
      const cliRootSave = await postSettings(cliRootServer, cliRootSession.cookie, settingsFormValues(cliRootHtml, { profile_name: 'cliedit', root: realCliB, action: 'restart' }));
      check.eq('CLI --root override allows editing root and restarting', cliRootSave.status, 303);
      await sleep(700);
      check.eq('server answers after CLI root override restart', await waitHttp(`${cliRootServer.url}/`, 8000), true);
      check.eq('edited CLI root serves new root after restart', (await fetchText(`${cliRootServer.url}/b-only.txt`)).status, 200);
      check.eq('old CLI root is gone after restart', (await fetchText(`${cliRootServer.url}/a-only.txt`)).status, 404);
      const cliRootToml = await readFile(join(cliRootConfig, 'instances', 'cliedit', 'settings.toml'), 'utf8');
      check.includes('CLI root override is cleared into profile', cliRootToml, `root = "${realCliB}"`);
      const cliRestartedSession = await openSettingsLink(newSettingsLink(cliRootServer));
      const cliRestartedHtml = await readSettingsPage(cliRootServer, cliRestartedSession.cookie);
      check.eq('restarted settings page drops CLI root override mark', /data-override-field="root"/.test(cliRestartedHtml), false);
      check.eq('restarted settings page shows edited root', settingsField(cliRestartedHtml, 'root'), realCliB);
    } finally {
      await cliRootServer.stop().catch(() => {});
    }

    // #200: default cwd root (ephemeral) is editable; changing it creates a
    // profile with the new root and never switches the running root.
    const cwdConfigDir = join(rootEditConfig, 'cwd-config');
    const cwdRoot = join(rootEditConfig, 'cwd-root');
    const cwdOther = join(rootEditConfig, 'cwd-other');
    await mkdir(cwdRoot, { recursive: true });
    await mkdir(cwdOther, { recursive: true });
    await writeFile(join(cwdRoot, 'cwd-only.txt'), 'cwd root\n');
    await writeFile(join(cwdOther, 'other-only.txt'), 'other root\n');
    const realCwd = await realpath(cwdRoot);
    const realCwdOther = await realpath(cwdOther);
    const cwdServer = await startServer({ root: realCwd, mode: 'trusted', configDir: cwdConfigDir, omitRoot: true, cwd: realCwd });
    try {
      const cwdSession = await openSettingsLink(newSettingsLink(cwdServer));
      const cwdHtml = await readSettingsPage(cwdServer, cwdSession.cookie);
      check.eq('default cwd root fills editable root field', settingsField(cwdHtml, 'root'), realCwd);
      const missingRoot = await postSettings(cwdServer, cwdSession.cookie, settingsFormValues(cwdHtml, { root: join(rootEditConfig, 'missing-root'), profile_name: 'cwdroot', action: 'save' }));
      check.eq('settings rejects missing root', missingRoot.status, 400);
      check.includes('missing root error explains cause', await missingRoot.text(), '根目录不存在或无法访问');
      const nonDirRoot = await postSettings(cwdServer, cwdSession.cookie, settingsFormValues(cwdHtml, { root: join(cwdRoot, 'cwd-only.txt'), profile_name: 'cwdroot', action: 'save' }));
      check.eq('settings rejects non-directory root', nonDirRoot.status, 400);
      check.includes('non-directory root error explains cause', await nonDirRoot.text(), '根目录不是目录');
      check.eq('rejected root creates no profile', existsSync(join(cwdConfigDir, 'instances', 'cwdroot')), false);
      const blockedRoot = join(rootEditConfig, 'blocked-root');
      await mkdir(blockedRoot, { recursive: true });
      await writeFile(join(blockedRoot, 'x.txt'), 'x\n');
      if (process.getuid?.() !== 0) {
        await chmod(blockedRoot, 0o000);
        try {
          const unreadable = await postSettings(cwdServer, cwdSession.cookie, settingsFormValues(cwdHtml, { root: blockedRoot, profile_name: 'cwdroot', action: 'save' }));
          check.eq('settings rejects unreadable root', unreadable.status, 400);
          check.includes('unreadable root error explains cause', await unreadable.text(), '根目录无法读取');
        } finally {
          await chmod(blockedRoot, 0o755);
        }
      }
      const cwdSave = await postSettings(cwdServer, cwdSession.cookie, settingsFormValues(cwdHtml, { root: realCwdOther, profile_name: 'cwdroot', action: 'save' }));
      check.eq('ephemeral cwd root change creates profile', cwdSave.status, 303);
      const cwdToml = await readFile(join(cwdConfigDir, 'instances', 'cwdroot', 'settings.toml'), 'utf8');
      check.includes('promoted profile stores the edited root', cwdToml, `root = "${realCwdOther}"`);
      const cwdAfter = await readSettingsPage(cwdServer, cwdSession.cookie);
      check.eq('cwd running root stays current after save-only', settingsText(cwdAfter, 'settings-running-root'), realCwd);
      check.eq('cwd saved root shows the pending root', settingsText(cwdAfter, 'settings-saved-root'), realCwdOther);
      check.eq('cwd old root still serves after save-only', (await fetchText(`${cwdServer.url}/cwd-only.txt`)).status, 200);
      check.eq('cwd new root is not served before restart', (await fetchText(`${cwdServer.url}/other-only.txt`)).status, 404);
    } finally {
      await cwdServer.stop().catch(() => {});
      await rm(rootEditConfig, { recursive: true, force: true }).catch(() => {});
    }

    await page.goto(newSettingsLink(server));
    await page.waitFor(`document.getElementById('settings-page') !== null`, 3000);
    await page.goto(`${server.url}/`);
    await sleep(500);
    await page.goto(settingsCleanUrl(server));
    const afterLeave = await page.html();
    check.eq('leaving settings page invalidates session', afterLeave.includes('id="settings-page"'), false);
    check.includes('leaving settings page shows clear expired message', afterLeave, '设置链接已失效');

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
        const current = await fetchText(settingsCleanUrl(server), { headers: { cookie } });
        const tlsToken = (/name="csrf" value="([^"]+)"/.exec(current.text) || [])[1] || '';
        const relativeCert = new FormData();
        for (const [key, value] of Object.entries({ ...base, csrf: tlsToken })) relativeCert.append(key, value);
        relativeCert.append('tls_cert_path', 'cert.pem');
        relativeCert.append('tls_key_path', keyPath);
        const relativeTls = await fetch(settingsCleanUrl(server), {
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
        const badManualTls = await fetch(settingsCleanUrl(server), {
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
        const badTls = await fetch(settingsCleanUrl(server), {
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
        const tlsSave = await fetch(settingsCleanUrl(server), {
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
        newSettingsLink(server);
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

        const tlsLink = newSettingsLink(server);
        const tlsPage = await browser.openPage();
        try {
          await tlsPage.goto(tlsLink);
          check.eq('TLS settings page opens over https', await tlsPage.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
          check.eq('TLS settings page shows actual HTTPS listener', await tlsPage.evaluate(`document.body.textContent.includes('当前监听：HTTPS')`), true);
          check.eq('TLS removal checkbox shown when TLS configured', await tlsPage.evaluate(`(() => { const box = document.querySelector('input[name="tls_clear"]'); return Boolean(box) && box.checked === false; })()`), true);
          await tlsPage.evaluate(`(() => { const box = document.querySelector('input[name="tls_clear"]'); box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); })()`);
          check.eq('checking TLS removal disables cert and key inputs', await tlsPage.evaluate(`(() => { const cert = document.querySelector('input[name="tls_cert_path"]'); const key = document.querySelector('input[name="tls_key_path"]'); return cert?.disabled === true && key?.disabled === true && cert.closest('.path-picker')?.classList.contains('is-disabled'); })()`), true);
          await tlsPage.evaluate(`(() => { const box = document.querySelector('input[name="tls_clear"]'); box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); })()`);
          check.eq('unchecking TLS removal re-enables cert and key inputs', await tlsPage.evaluate(`document.querySelector('input[name="tls_cert_path"]')?.disabled === false && document.querySelector('input[name="tls_key_path"]')?.disabled === false`), true);
          await tlsPage.evaluate(`(() => { const box = document.querySelector('input[name="tls_clear"]'); box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('button[value="save"]').click(); })()`);
          check.eq('TLS removal opens grouped confirmation', await tlsPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000), true);
          check.eq('TLS removal confirmation lists TLS section', await tlsPage.evaluate(`(() => { const group = Array.from(document.querySelectorAll('.settings-confirm-group')).find((node) => node.querySelector('.settings-confirm-group-title')?.textContent === 'TLS 与诊断'); return group?.querySelectorAll('.settings-confirm-item').length === 1 && group.textContent.includes('移除 TLS 配置（改回 HTTP）') && group.textContent.includes('开启'); })()`), true);
          await tlsPage.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
          check.eq('save-only TLS removal warns HTTPS listener stays until restart', await tlsPage.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-saved-status') !== null && document.body.textContent.includes('当前监听：HTTPS。TLS 配置已保存为移除，重启后切换为 HTTP。')`, 5000), true);
          const clearedConfig = await readFile(server.settingsPath, 'utf8');
          check.eq('save-only TLS removal clears stored TLS paths', clearedConfig.includes('tls_cert') || clearedConfig.includes('tls_key'), false);
          check.eq('save-only TLS removal deletes managed profile TLS files', existsSync(join(server.instanceDir, 'tls', 'cert.pem')), false);
          check.eq('save-only TLS removal hides clearing controls and paths', await tlsPage.evaluate(`document.querySelector('input[name="tls_clear"]') === null && document.querySelector('input[name="tls_cert_path"]')?.value === '' && document.querySelector('input[name="tls_key_path"]')?.value === ''`), true);
          const stillHttps = await new Promise((resolve) => {
            const req = https.get({
              host: '127.0.0.1',
              port: server.port,
              path: '/',
              rejectUnauthorized: false,
              timeout: 2000,
            }, (res) => { res.resume(); resolve(res.statusCode === 200); });
            req.on('error', () => resolve(false));
            req.on('timeout', () => { req.destroy(); resolve(false); });
          });
          check.eq('save-only TLS removal keeps HTTPS listener running', stillHttps, true);
          await tlsPage.evaluate(`document.querySelector('button[value="restart"]').click()`);
          check.eq('restart after TLS removal switches main listener to HTTP', await waitHttp(`${server.url}/`, 8000), true);
          check.eq('plain HTTP main page serves after TLS removal restart', (await fetchText(`${server.url}/`)).status, 200);
          const afterRemovalSession = await openSettingsLink(newSettingsLink(server));
          const afterRemovalPage = await fetchText(`${server.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: afterRemovalSession.cookie } });
          check.eq('settings link after HTTP restart uses plain HTTP origin', new URL(server.settingsUrl).protocol, 'http:');
          check.eq('settings page after TLS removal shows HTTP state', afterRemovalSession.status === 303 && afterRemovalPage.status === 200 && afterRemovalPage.text.includes('当前监听：HTTP。未配置 TLS。') && !afterRemovalPage.text.includes('name="tls_clear"'), true);
        } finally {
          await tlsPage.close();
        }

        const manualTlsProfileDir = await mkdtemp(join(tmpdir(), 'mirador-manual-tls-'));
        const manualTlsServer = await startServer({
          root: join(FIXTURES, 'settings/root'),
          mode: 'trusted',
          configDir: server.configDir,
          extraArgs: ['--profile', manualTlsProfileDir],
        });
        try {
          const manualPage = await browser.openPage();
          try {
            await manualPage.goto(newSettingsLink(manualTlsServer));
            check.eq('manual TLS settings page opens over HTTP', await manualPage.waitFor(`document.getElementById('settings-page') !== null`, 3000), true);
            check.eq('manual TLS profile starts without clear checkbox', await manualPage.evaluate(`document.querySelector('input[name="tls_clear"]') === null`), true);
            await manualPage.evaluate(`(() => {
              const cert = document.querySelector('input[name="tls_cert_path"]');
              const key = document.querySelector('input[name="tls_key_path"]');
              cert.value = ${JSON.stringify(certPath)};
              key.value = ${JSON.stringify(keyPath)};
              cert.dispatchEvent(new Event('input', { bubbles: true }));
              key.dispatchEvent(new Event('input', { bubbles: true }));
              document.querySelector('button[value="save"]').click();
            })()`);
            await manualPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
            check.eq('manual TLS confirmation shows long path group', await manualPage.evaluate(`(() => { const group = Array.from(document.querySelectorAll('.settings-confirm-group')).find((node) => node.querySelector('.settings-confirm-group-title')?.textContent === 'TLS 与诊断'); const values = Array.from(group?.querySelectorAll('.settings-confirm-value') || []); return group?.querySelectorAll('.settings-confirm-item').length === 2 && values.every((node) => node.classList.contains('is-path') && node.querySelectorAll('wbr').length > 0) && values.some((node) => node.textContent === ${JSON.stringify(certPath)}) && values.some((node) => node.textContent === ${JSON.stringify(keyPath)}); })()`), true);
            await manualPage.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
            check.eq('save-only manual TLS shows saved config waits for restart', await manualPage.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-saved-status') !== null && document.body.textContent.includes('当前监听：HTTP。TLS 配置已保存，重启后切换为 HTTPS。')`, 5000), true);
            const manualStored = await readFile(join(manualTlsServer.instanceDir, 'settings.toml'), 'utf8');
            check.includes('manual TLS path stored without copying cert', manualStored, certPath);
            check.includes('manual TLS key path stored without copying key', manualStored, keyPath);
            check.eq('manual TLS paths do not create profile tls dir', existsSync(join(manualTlsServer.instanceDir, 'tls')), false);
            check.eq('saved manual TLS keeps clear checkbox visible', await manualPage.evaluate(`Boolean(document.querySelector('input[name="tls_clear"]'))`), true);
            await manualPage.evaluate(`(() => { const box = document.querySelector('input[name="tls_clear"]'); box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('button[value="save"]').click(); })()`);
            await manualPage.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000);
            await manualPage.evaluate(`document.getElementById('settings-confirm-confirm').click()`);
            check.eq('clearing manual TLS shows HTTP state', await manualPage.waitFor(`location.search === '?__mirador=settings' && document.getElementById('settings-saved-status') !== null && document.body.textContent.includes('当前监听：HTTP。未配置 TLS。')`, 5000), true);
            const manualCleared = await readFile(join(manualTlsServer.instanceDir, 'settings.toml'), 'utf8');
            check.eq('clearing manual TLS removes stored paths', manualCleared.includes('tls_cert') || manualCleared.includes('tls_key'), false);
            check.eq('clearing manual TLS leaves external cert and key untouched', existsSync(certPath) && existsSync(keyPath), true);
            check.eq('clearing manual TLS creates no profile tls dir', existsSync(join(manualTlsServer.instanceDir, 'tls')), false);
          } finally {
            await manualPage.close();
          }
        } finally {
          await manualTlsServer.stop();
          await rm(manualTlsProfileDir, { recursive: true, force: true }).catch(() => {});
        }

        const ephemeralTlsConfig = await mkdtemp(join(tmpdir(), 'mirador-ephemeral-tls-'));
        const ephemeralTls = await startServer({
          root: join(FIXTURES, 'settings/root'),
          mode: 'trusted',
          configDir: ephemeralTlsConfig,
        });
        try {
          const ephSession = await openSettingsLink(newSettingsLink(ephemeralTls));
          check.eq('ephemeral tls test opens settings session', ephSession.status, 303);
          const ephPage = await fetchText(`${ephemeralTls.settingsUrl}/settings?__mirador=settings`, { headers: { cookie: ephSession.cookie } });
          const ephToken = (/name="csrf" value="([^"]+)"/.exec(ephPage.text) || [])[1] || '';
          const ephForm = new FormData();
          for (const [key, value] of Object.entries({
            csrf: ephToken, host: '127.0.0.1', port: String(ephemeralTls.port),
            html_port: '', root: ephemeralTls.root, profile_name: 'promoted-tls',
            max_preview: '20M', export_max_bytes: '50M', export_max_pages: '200', export_max_depth: '16',
            security_level: '0', trusted: 'on', action: 'save',
          })) ephForm.append(key, value);
          ephForm.append('tls_cert_file', new Blob([await readFile(certPath)], { type: 'application/x-pem-file' }), 'cert.pem');
          ephForm.append('tls_key_file', new Blob([await readFile(keyPath)], { type: 'application/x-pem-file' }), 'key.pem');
          const ephSave = await fetch(`${ephemeralTls.settingsUrl}/settings?__mirador=settings`, {
            method: 'POST', headers: { cookie: ephSession.cookie }, body: ephForm, redirect: 'manual',
          });
          check.eq('ephemeral tls save promotes profile', ephSave.status, 303);
          const promotedDir = join(await realpath(ephemeralTlsConfig), 'instances', 'promoted-tls');
          const promotedSettings = await readFile(join(promotedDir, 'settings.toml'), 'utf8');
          check.includes('promoted profile settings stores final tls cert path', promotedSettings, join(promotedDir, 'tls', 'cert.pem'));
          check.excludes('promoted profile settings omits staging tls path', promotedSettings, '.staging-');
          const promotedTlsFiles = await readdir(join(promotedDir, 'tls'));
          check.eq('promoted profile keeps uploaded tls files', promotedTlsFiles.includes('cert.pem') && promotedTlsFiles.includes('key.pem'), true);
        } finally {
          await ephemeralTls.stop();
          await rm(ephemeralTlsConfig, { recursive: true, force: true }).catch(() => {});
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    await runGlobalSettingsScenario(check, server.binary);
}

/** `instances` CLI output scenarios (split from settings.test.mjs). */
export async function runInstancesCliScenarios(check) {
  // `instances` output: stable TSV for non-TTY, full-value JSON, aligned TTY
  // table on wide terminals and a wrapped summary on narrow ones. The settings
  // page process is deliberately not started here.
  const instancesCliDir = await mkdtemp(join(tmpdir(), 'mirador-instances-cli-'));
  const { mkdir } = await import('node:fs/promises');
  const longRoot = join(instancesCliDir, 'workspace', 'instances', 'root');
  await mkdir(longRoot, { recursive: true });
  await writeFile(join(longRoot, 'hello.txt'), 'hello\n');
  const instancesServer = await startServer({
    root: longRoot,
    mode: 'trusted',
    configDir: instancesCliDir,
    noSettings: true,
  });
  try {
    const runtime = (await readRuntimeRecords(instancesCliDir)).find((record) => record.code === instancesServer.runtimeCode);
    const canonicalRoot = runtime?.root || await realpath(longRoot);
    const cliEnv = { ...process.env, MIRADOR_CONFIG_DIR: instancesCliDir };
    const plain = spawnSync(instancesServer.binary, ['instances'], { env: cliEnv, encoding: 'utf8' });
    check.eq('instances non-tty still succeeds', plain.status, 0);
    const plainLines = plain.stdout.trimEnd().split('\n');
    check.eq('instances non-tty keeps header plus one row', plainLines.length, 2);
    check.eq('instances non-tty keeps header columns', plainLines[0], '运行码\t类型\t配置标识\t根目录\t主地址\t设置页地址\t配置目录');
    const plainFields = plainLines[1].split('\t');
    check.eq('instances non-tty keeps seven columns', plainFields.length, 7);
    check.eq('instances non-tty keeps full long root', plainFields[3], canonicalRoot);
    check.eq('instances non-tty shows settings not started with next step', plainFields[5], `未启动（mirador settings-link ${instancesServer.runtimeCode}）`);
    check.eq('instances non-tty keeps ephemeral config markers', `${plainFields[2]}|${plainFields[6]}`, '无（内存配置）|—');

    const jsonRun = spawnSync(instancesServer.binary, ['instances', '--json'], { env: cliEnv, encoding: 'utf8' });
    check.eq('instances --json succeeds', jsonRun.status, 0);
    let jsonRows = [];
    try { jsonRows = JSON.parse(jsonRun.stdout); } catch { jsonRows = []; }
    const jsonRow = jsonRows.find((row) => row.code === instancesServer.runtimeCode) || {};
    check.eq('instances --json returns full long root', jsonRow.root, canonicalRoot);
    check.eq('instances --json marks settings not started', jsonRow.settings_started, false);
    check.eq('instances --json omits empty settings origin', jsonRow.settings_origin, '');
    check.eq('instances --json provides settings next step', jsonRow.settings_link_command, `mirador settings-link ${instancesServer.runtimeCode}`);
    check.eq('instances --json keeps ephemeral kind and markers', `${jsonRow.kind}|${jsonRow.kind_label}|${jsonRow.config_id}|${jsonRow.config_dir}`, 'ephemeral|临时|无（内存配置）|—');

    if (hasCommand('expect')) {
      const ttyScript = fileURLToPath(new URL('../instances-tty.exp', import.meta.url));
      const runInstancesTty = (columns) => spawnSync('expect', [ttyScript], {
        env: { ...process.env, BIN: instancesServer.binary, CONFIG_DIR: instancesCliDir, COLUMNS: String(columns) },
        encoding: 'utf8',
        timeout: 20000,
      });
      const ttyWidth = (line) => [...line].reduce((total, char) => total + (char.codePointAt(0) >= 0x2e80 ? 2 : 1), 0);
      const cleanTty = (raw) => (raw || '').replaceAll('\r', '').split('\n').filter((line) => !line.startsWith('spawn env ')).join('\n');
      const narrowRun = runInstancesTty(60);
      const narrow = cleanTty(narrowRun.stdout);
      check.eq('instances tty narrow exits cleanly', narrowRun.status, 0);
      check.includes('instances tty narrow uses summary layout', narrow, `运行码 ${instancesServer.runtimeCode} · 临时`);
      check.includes('instances tty narrow shows root label', narrow, '根目录');
      check.includes('instances tty narrow shows settings label', narrow, '设置页地址');
      check.includes('instances tty narrow marks not started', narrow, '未启动');
      check.includes('instances tty narrow prints next step', narrow, `mirador settings-link ${instancesServer.runtimeCode}`);
      check.includes('instances tty narrow truncates long root', narrow, '…');
      check.eq('instances tty narrow omits full long root', narrow.includes(canonicalRoot), false);
      check.includes('instances tty narrow hints at json full values', narrow, '--json');
      check.eq('instances tty narrow keeps every line within width', narrow.split('\n').filter((line) => line.trim().length > 0).every((line) => ttyWidth(line) <= 60), true);

      const mediumRun = runInstancesTty(120);
      const medium = cleanTty(mediumRun.stdout);
      check.eq('instances tty medium exits cleanly', mediumRun.status, 0);
      check.includes('instances tty medium uses table header', medium, '设置页地址');
      check.includes('instances tty medium truncates long root', medium, '…');
      check.eq('instances tty medium omits full long root', medium.includes(canonicalRoot), false);
      check.includes('instances tty medium tells the next step', medium, `设置页未启动：运行 mirador settings-link ${instancesServer.runtimeCode}`);
      check.includes('instances tty medium hints at json full values', medium, '--json');
      check.eq('instances tty medium keeps every line within width', medium.split('\n').filter((line) => line.trim().length > 0).every((line) => ttyWidth(line) <= 120), true);

      const wideRun = runInstancesTty(300);
      const wide = cleanTty(wideRun.stdout);
      check.eq('instances tty wide exits cleanly', wideRun.status, 0);
      check.includes('instances tty wide stays a table', wide, '运行码');
      check.includes('instances tty wide shows full long root', wide, canonicalRoot);
      check.includes('instances tty wide marks not started in cell', wide, '未启动');
      check.includes('instances tty wide prints next step', wide, `mirador settings-link ${instancesServer.runtimeCode}`);
    }
  } finally {
    await instancesServer.stop();
    await rm(instancesCliDir, { recursive: true, force: true }).catch(() => {});
  }
}
