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
  const click = async (sel, clickCount=1) => {
    const r = await rect(sel);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount });
    await sleep(150);
  };
  await click('details.settings-group summary');
  await click('input[name="port"]');
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4, commands: ['selectAll'] });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 });
  await sleep(100);
  console.log('selection after commands selectAll', await page.evaluate(`document.querySelector('input[name="port"]').selectionStart + ',' + document.querySelector('input[name="port"]').selectionEnd`));
  await page.send('Input.insertText', { text: '99999' });
  console.log('value after insert', await page.evaluate(`document.querySelector('input[name="port"]').value`));
  // triple click approach
  await click('input[name="port"]', 3);
  console.log('selection after triple', await page.evaluate(`document.querySelector('input[name="port"]').selectionStart + ',' + document.querySelector('input[name="port"]').selectionEnd`));
} finally { await browser.close(); await server.stop(); }
