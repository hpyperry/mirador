import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';
const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  await page.setViewport(1440, 1000);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  const rect = async (sel) => {
    await page.evaluate(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({block:'center'})`);
    await sleep(120);
    return page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  };
  const click = async (sel) => {
    const r = await rect(sel);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(180);
  };
  const key = async (k, code, vk, mods = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
    await sleep(100);
  };
  await click('details.settings-group summary'); // open service group
  await click('details.settings-group:nth-of-type(2) summary'); // content group
  console.log('content open', await page.evaluate(`document.querySelectorAll('details.settings-group')[1].open`));
  await click('select[name="max_preview_unit"]');
  console.log('active', await page.evaluate(`document.activeElement?.name`));
  await key('ArrowUp', 'ArrowUp', 38);
  await key('Tab', 'Tab', 9);
  console.log('unit after arrowup', await page.evaluate(`document.querySelector('select[name="max_preview_unit"]').value`));
  // try typeahead on select
  await click('select[name="max_preview_unit"]');
  await key('k', 'KeyK', 75);
  await key('Tab', 'Tab', 9);
  console.log('unit after k', await page.evaluate(`document.querySelector('select[name="max_preview_unit"]').value`));
  // select via setting value programmatically to know
} finally { await browser.close(); await server.stop(); }
