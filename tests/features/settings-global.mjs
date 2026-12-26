import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchText, openSettingsLink, sleep } from './harness.mjs';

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
  } finally {
    await writeFile(join(configDir, 'run', 'global-settings.settings.stop'), '').catch(() => {});
    await sleep(500);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
