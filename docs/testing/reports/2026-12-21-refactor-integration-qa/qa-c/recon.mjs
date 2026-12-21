import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';

const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const browser = await launchBrowser();
try {
  const link = newSettingsLink(server);
  const page = await browser.openPage();
  await page.setViewport(1440, 1000);
  await page.goto(link);
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  const info = await page.evaluate(`(() => {
    const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id);
    const fields = Array.from(document.querySelectorAll('input[name], select[name], textarea[name]')).map((n) => ({tag: n.tagName, name: n.name, type: n.type, value: n.value, disabled: n.disabled}));
    const sections = Array.from(document.querySelectorAll('details')).map((d) => ({cls: d.className, id: d.id, open: d.open, summary: d.querySelector('summary')?.textContent?.trim().slice(0,80), count: d.querySelectorAll('input,select,textarea').length}));
    const plugins = Array.from(document.querySelectorAll('.plugin-card')).map((c) => ({cls: c.className, id: c.querySelector('.plugin-id')?.textContent, name: c.querySelector('.plugin-name')?.textContent, text: c.textContent.slice(0,160), deps: c.querySelector('.plugin-deps')?.textContent}));
    const tips = Array.from(document.querySelectorAll('[data-tip]')).map((n) => ({cls: n.className, tip: n.getAttribute('data-tip')?.slice(0,120)}));
    return { ids, fields, sections, plugins: plugins.slice(0,8), pluginCount: plugins.length, tips: tips.slice(0,10), tipCount: tips.length, title: document.title, h1: document.querySelector('h1')?.textContent };
  })()`);
  console.log(JSON.stringify(info, null, 1));
  console.log('CONFIGDIR', server.configDir, 'code', server.runtimeCode, 'kind', server.instanceKind, 'settingsUrl', server.settingsUrl);
} finally {
  await browser.close();
  await server.stop();
}
