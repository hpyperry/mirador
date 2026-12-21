import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';
const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  await page.setViewport(1440, 1000);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  const data = await page.evaluate(`(() => {
    document.querySelectorAll('#settings-page details').forEach((d) => { d.open = true; });
    return Array.from(document.querySelectorAll('#settings-plugins details.plugin-group')).map((g) => ({
      summary: g.querySelector('summary')?.textContent?.trim().replace(/\\s+/g, ' '),
      cards: Array.from(g.querySelectorAll('.plugin-card')).map((c) => ({
        id: c.querySelector('.plugin-id')?.textContent?.trim(),
        name: c.querySelector('.plugin-name')?.textContent?.trim(),
        cls: c.className,
        status: c.querySelector('.plugin-status')?.textContent?.trim() || '',
        state: c.querySelector('.plugin-state')?.textContent?.trim() || '',
        deps: c.querySelector('.plugin-deps')?.textContent?.trim().replace(/\\s+/g, ' ') || '',
        toggle: Boolean(c.querySelector('input[type=checkbox]')),
        locked: c.querySelector('.plugin-locked')?.textContent?.trim() || '',
        hasHelp: Boolean(c.querySelector('.settings-help[data-tip]')),
        configSummary: c.querySelector('.plugin-config summary')?.textContent?.trim().replace(/\\s+/g, ' ') || '',
      })),
    }));
  })()`);
  console.log(JSON.stringify(data, null, 1).slice(0, 12000));
} finally { await browser.close(); await server.stop(); }
