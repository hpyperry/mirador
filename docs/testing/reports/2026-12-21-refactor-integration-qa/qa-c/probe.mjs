import { FIXTURES, startServer, launchBrowser, sleep, newSettingsLink } from '../tests/features/harness.mjs';
import { join } from 'node:path';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const server = await startServer({ root: join(FIXTURES, 'settings/root') });
const exportServer = await startServer({ root: join(FIXTURES, 'export/root') });
const browser = await launchBrowser();
try {
  const page = await browser.openPage();
  await page.setViewport(1440, 1000);
  await page.goto(newSettingsLink(server));
  await page.waitFor(`document.getElementById('settings-page') !== null`, 4000);
  console.log('settings loaded', await page.evaluate(`location.href`));
  // clipboard permission
  try {
    await page.cdp.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: server.settingsUrl });
    console.log('granted');
  } catch (e) { console.log('grant err', e.message); }
  const rect = await page.evaluate(`(() => { const e = document.querySelector('[data-copy-config="#settings-plugins-path"]'); e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  await sleep(200);
  const r2 = await page.evaluate(`(() => { const e = document.querySelector('[data-copy-config="#settings-plugins-path"]'); const r = e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  console.log('rect', r2);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r2.x, y: r2.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r2.x, y: r2.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r2.x, y: r2.y, button: 'left', clickCount: 1 });
  await sleep(300);
  console.log('toast', await page.evaluate(`document.getElementById('mirador-toast')?.textContent`));
  try {
    console.log('clipboard', await page.evaluate(`navigator.clipboard.readText()`));
  } catch (e) { console.log('clipread err', e.message); }

  // download probe
  const dl = await mkdtemp(join(tmpdir(), 'qa-c-dl-'));
  await page.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl, eventsEnabled: true });
  await page.goto(`${exportServer.url}/doc.md`);
  await sleep(300);
  const btn = await page.evaluate(`(() => { const e = document.getElementById('export-html'); const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  console.log('btn', btn);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btn.x, y: btn.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await sleep(500);
  console.log('menu hidden', await page.evaluate(`document.getElementById('export-menu')?.hidden`));
  const item = await page.evaluate(`(() => { const e = document.getElementById('export-single'); const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  console.log('item', item);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: item.x, y: item.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: item.x, y: item.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: item.x, y: item.y, button: 'left', clickCount: 1 });
  let files = [];
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    files = (await readdir(dl)).filter((n) => !n.endsWith('.crdownload'));
    if (files.length) break;
  }
  console.log('downloads', files, await readdir(dl));
  for (const f of files) { const b = await readFile(join(dl, f)); console.log(f, b.length, b.subarray(0, 40).toString()); }
} finally {
  await browser.close();
  await server.stop();
  await exportServer.stop();
}
