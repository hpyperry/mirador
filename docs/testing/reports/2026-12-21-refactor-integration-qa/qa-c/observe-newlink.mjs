// Observation O-01: after save-only (no restart), a freshly generated settings link
// reads the runtime record startup snapshot, not the just-saved settings.toml.
import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink, refreshServerRecord } from '../tests/features/harness.mjs';
import { cp, mkdtemp, rm, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withUi } from './lib.mjs';
const dir = await mkdtemp(join(tmpdir(), 'mirador-qa-c-obs-'));
const root = join(dir, 'root'); await cp(join(FIXTURES, 'settings/root'), root, { recursive: true });
const server = await startServer({ root, mode: 'trusted' });
const browser = await launchBrowser();
try {
  const page = await browser.openPage(); const ui = withUi(page);
  await ui.viewport(1440, 1000);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  await ui.click('details.settings-group:nth-of-type(2) > summary'); await sleep(250);
  await ui.fill('input[name="max_preview_value"]', '1');
  await ui.js(`(() => { const s=document.querySelector('select[name="max_preview_unit"]'); s.value='K'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(200);
  await ui.click('button[type="submit"][value="save"]');
  await page.waitFor(`document.getElementById('settings-profile-dialog')?.open === true`, 2500);
  await ui.fill('#settings-profile-input', 'qa-c-obs', { blur: false });
  await ui.click('#settings-profile-confirm');
  await page.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 4000);
  await ui.click('#settings-confirm-confirm');
  await page.waitFor(`document.getElementById('settings-saved-status') !== null`, 8000);
  await sleep(300);
  const sameSession = await ui.js(`({ value: document.querySelector('input[name="max_preview_value"]').value, unit: document.querySelector('select[name="max_preview_unit"]').value, saved: document.getElementById('settings-saved-status')?.textContent || '', banner: document.getElementById('settings-config-banner')?.innerText || '' })`);
  const newLink = newSettingsLink(server);
  await page.goto(newLink);
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  await sleep(350);
  const fresh = await ui.js(`({ value: document.querySelector('input[name="max_preview_value"]')?.value, unit: document.querySelector('select[name="max_preview_unit"]')?.value, pages: document.querySelector('input[name="export_max_pages"]')?.value, banner: document.getElementById('settings-config-banner')?.innerText || '', savedNotice: Boolean(document.getElementById('settings-saved-status')) })`);
  const shot = await ui.screenshot('70-observation-newlink.png');
  await ui.click('details.settings-group:nth-of-type(2) > summary');
  await sleep(300);
  const shotExpanded = await ui.screenshot('71-observation-newlink-expanded.png');
  const record = refreshServerRecord(server);
  const cfgRoot = await realpath(server.configDir);
  const toml = await readFile(join(cfgRoot, 'instances', 'qa-c-obs', 'settings.toml'), 'utf8');
  const out = {
    sameSession: { value: sameSession.value, unit: sameSession.unit, saved: sameSession.saved, bannerHasSaved: sameSession.banner.includes('已保存') },
    newLink: { value: fresh.value, unit: fresh.unit, pages: fresh.pages, savedNotice: fresh.savedNotice, banner: fresh.banner.replace(/\s+/g, ' ').slice(0, 300) },
    tomlHas1K: toml.includes('max_preview = "1K"'),
    record: { kind: record?.kind, code: record?.code },
  };
  out.screenshot = shot; out.shotExpanded = shotExpanded;
  console.log(JSON.stringify(out, null, 1));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(process.cwd(), 'qa-c', 'evidence', 'observation-newlink.json'), JSON.stringify(out, null, 2));
} finally {
  await browser.close(); await server.stop(); await rm(dir, { recursive: true, force: true }).catch(() => {}); process.exit(0);
}
