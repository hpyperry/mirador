import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';

const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  await page.setViewport(1440, 1000);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);

  const key = async (k, code, vk, mods = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
    await sleep(40);
  };
  const rect = async (sel) => {
    await page.evaluate(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({block:'center'})`);
    await sleep(120);
    return page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,left:r.left,top:r.top,width:r.width,height:r.height}; })()`);
  };
  const click = async (sel) => {
    const r = await rect(sel);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(180);
  };
  // expand first details
  await click('details.settings-group summary');
  console.log('details open', await page.evaluate(`document.querySelector('details.settings-group').open`));
  // click port input
  await click('input[name="port"]');
  console.log('active', await page.evaluate(`document.activeElement?.name`));
  await key('a', 'KeyA', 65, 4);
  await sleep(100);
  console.log('selection', await page.evaluate(`document.querySelector('input[name="port"]').selectionStart + ',' + document.querySelector('input[name="port"]').selectionEnd`));
  await key('Backspace', 'Backspace', 8);
  await page.send('Input.insertText', { text: '99999' });
  await sleep(100);
  console.log('value', await page.evaluate(`document.querySelector('input[name="port"]').value`));
  await key('Tab', 'Tab', 9);
  await sleep(200);
  console.log('after tab', await page.evaluate(`JSON.stringify({active: document.activeElement?.name, err: document.getElementById('settings-error-port')?.textContent, invalid: document.querySelector('input[name="port"]').getAttribute('aria-invalid')})`));
} finally {
  await browser.close();
  await server.stop();
}
