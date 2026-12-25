import { FIXTURES, fetchText, waitHttp, sleep, openSettingsLink, freePort } from './harness.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsText } from './settings-helpers.mjs';

/** `mirador run <name>` followed by `mirador settings-link <name>`. */
export async function runNamedSettingsLinkScenario(check, server) {
  const namedConfig = await mkdtemp(join(tmpdir(), 'mirador-run-name-'));
  const namedPort = await freePort();
  const namedChild = spawn(
    server.binary,
    ['run', 'named-unit', '--root', join(FIXTURES, 'settings/root'), '--host', '127.0.0.1', '--port', String(namedPort), '--trust', '--security-level', '0'],
    { env: { ...process.env, MIRADOR_CONFIG_DIR: namedConfig }, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let namedLog = '';
  namedChild.stderr.on('data', (chunk) => { namedLog += chunk.toString(); });
  try {
    check.eq('named run-unit starts', await waitHttp(`http://127.0.0.1:${namedPort}/`, 10000), namedLog || true);
    const byName = spawnSync(server.binary, ['settings-link', 'named-unit'], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: namedConfig }, encoding: 'utf8', timeout: 10000,
    });
    check.eq('settings-link accepts the run-unit name', byName.status, 0);
    const namedLink = (/设置页链接：(\S+)/.exec(byName.stdout) || [])[1] || '';
    check.eq('named run-unit link is printed', namedLink.length > 0, true);
    const namedOpen = await openSettingsLink(namedLink);
    check.eq('named run-unit link opens a settings session', namedOpen.status, 303);
    const namedClean = `${new URL(namedLink).origin}/settings?__mirador=settings`;
    const namedPage = await fetchText(namedClean, { headers: { cookie: namedOpen.cookie } });
    check.eq('named run-unit settings page loads', namedPage.status, 200);
    check.includes('settings page shows the run-unit name', settingsText(namedPage.text, 'settings-profile-name'), 'named-unit');
    const namedClosed = await fetchText(namedClean);
    check.includes('expired settings page names the run unit', namedClosed.text, 'settings-link named-unit');
  } finally {
    namedChild.kill('SIGTERM');
    await new Promise((resolve) => {
      if (namedChild.exitCode !== null) resolve();
      else {
        namedChild.once('exit', resolve);
        setTimeout(resolve, 1500);
      }
    });
    await sleep(700);
    await rm(namedConfig, { recursive: true, force: true }).catch(() => {});
  }
}
