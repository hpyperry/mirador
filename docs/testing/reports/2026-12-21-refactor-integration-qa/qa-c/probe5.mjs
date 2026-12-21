import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';
import { withUi } from './lib.mjs';
const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  const ui = withUi(page);
  await ui.viewport(1440, 1000);
  await ui.grantClipboard(server.settingsUrl);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  await ui.click('#settings-plugins > summary');
  await ui.clickText('#settings-plugins details.plugin-group > summary', '内容与预览');
  await sleep(300);
  await ui.js(`(() => { const card = Array.from(document.querySelectorAll('.plugin-card')).find((c) => c.querySelector('.plugin-id')?.textContent?.trim() === 'ext-highlight'); const help = card.querySelector('.plugin-deps .settings-help'); help.setAttribute('data-qa', 'dep-help'); help.scrollIntoView({ block: 'center' }); })()`);
  await sleep(300);
  const r = await ui.rectOf('[data-qa="dep-help"]', { scroll: false });
  await ui.mouseMoved(r.x - 8, r.y - 4);
  await ui.mouseMoved(r.x, r.y);
  await sleep(280);
  const tipRect = await ui.rectOf('[data-qa="dep-help"] .help-tip', { scroll: false });
  await ui.mouseMoved(tipRect.x, tipRect.y);
  await sleep(300);
  const selected = await ui.dragSelect('[data-qa="dep-help"] .help-tip', { start: [0.025, 0.16], end: [0.97, 0.86] });
  console.log('selected len', selected.length, JSON.stringify(selected.slice(0, 30)));
  console.log('after drag', await ui.js(`JSON.stringify({active: document.activeElement?.className, tag: document.activeElement?.tagName, open: document.querySelector('[data-qa="dep-help"]').classList.contains('is-open'), sel: getSelection().toString().length})`));
  // copy via commands
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 4, commands: ['copy'] });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 4 });
  await sleep(250);
  const clip = await ui.readClipboard();
  console.log('clipboard after commands copy', clip.length, JSON.stringify(String(clip).slice(0, 40)));
  console.log('clipboard matches', String(clip).replace(/\s+/g,' ').trim() === selected.replace(/\s+/g,' ').trim());
  // move mouse away
  await ui.mouseMoved(20, 560);
  await sleep(350);
  console.log('after away', await ui.js(`JSON.stringify({open: document.querySelector('[data-qa="dep-help"]').classList.contains('is-open'), active: document.activeElement?.className, hover: document.querySelector('[data-qa="dep-help"]').matches(':hover')})`));
  // Escape
  await ui.pressKey('Escape');
  await sleep(200);
  console.log('after escape', await ui.js(`JSON.stringify({open: document.querySelector('[data-qa="dep-help"]').classList.contains('is-open'), active: document.activeElement?.className})`));
  // reopen hover, click outside
  await ui.mouseMoved(r.x, r.y); await sleep(250);
  await ui.clickAt(600, 600); await sleep(200);
  console.log('after outside', await ui.js(`JSON.stringify({open: document.querySelector('[data-qa="dep-help"]').classList.contains('is-open')})`));
} finally { await browser.close(); await server.stop(); process.exit(0); }
