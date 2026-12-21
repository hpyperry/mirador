import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';
import { withUi } from './lib.mjs';
const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  const ui = withUi(page);
  await ui.viewport(1440, 1000);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  // expand content group by real click
  const sum = await ui.rectOf('details.settings-group:nth-of-type(2) > summary');
  await ui.click('details.settings-group:nth-of-type(2) > summary');
  await sleep(300);
  await ui.fill('input[name="max_preview_value"]', '1');
  console.log('after fill active=', await ui.js(`document.activeElement?.name`), 'unit=', await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`));
  await ui.pressKey('ArrowUp');
  console.log('after ArrowUp: unit=', await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`), 'active=', await ui.js(`document.activeElement?.name`));
  await ui.pressKey('Enter');
  await sleep(200);
  console.log('after Enter: unit=', await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`), 'active=', await ui.js(`document.activeElement?.name`), 'hidden=', await ui.js(`document.querySelector('input[name="max_preview"]').value`));
  // try 'k' key
  await ui.pressKey('Tab');
  await sleep(150);
  console.log('after Tab active=', await ui.js(`document.activeElement?.name`));
  await ui.key('k', {code:'KeyK', vk:75});
  await sleep(200);
  console.log('after k: unit=', await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`));
  await ui.key('ArrowDown', {code:'ArrowDown', vk:40});
  await sleep(200);
  console.log('after down: unit=', await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`));
  await ui.pressKey('Escape');
  await sleep(200);
  console.log('after esc: unit=', await ui.js(`document.querySelector('select[name="max_preview_unit"]').value`), 'active=', await ui.js(`document.activeElement?.name`));
} finally { await browser.close(); await server.stop(); process.exit(0); }
