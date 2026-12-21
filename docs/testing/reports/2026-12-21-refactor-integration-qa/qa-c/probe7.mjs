import { FIXTURES, startServer, launchBrowser, sleep } from '../tests/features/harness.mjs';
import { join } from 'node:path';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { withUi } from './lib.mjs';
const server = await startServer({ root: join(FIXTURES, 'export/root') });
const dl = await mkdtemp(join(tmpdir(),'qa-c-probe7-dl-'));
const browser = await launchBrowser();
try {
  const page = await browser.openPage(); const ui = withUi(page);
  await ui.viewport(1440,1000);
  await page.cdp.send('Browser.setDownloadBehavior', { behavior:'allow', downloadPath: dl, eventsEnabled:true });
  await page.goto(`${server.url}/missing-links.md`);
  await page.waitFor(`document.getElementById('export-html') !== null`, 4000);
  await ui.click('#export-html'); await sleep(300); await ui.click('#export-single');
  await page.waitFor(`document.querySelector('.export-confirm') !== null`, 15000); await sleep(200);
  await ui.click('#export-confirm-continue');
  let files=[]; for(let i=0;i<80;i++){ await sleep(250); files=(await readdir(dl)).filter(f=>!f.endsWith('.crdownload')); if(files.length) break; }
  console.log('files', files);
  await sleep(700);
  console.log('state', await ui.js(`JSON.stringify({dialog:!!document.querySelector('.export-confirm'), toast:document.getElementById('mirador-toast')?.textContent||'', disabled:document.getElementById('export-html')?.disabled, toastVisible: !!document.getElementById('mirador-toast')})`));
  if(files.length){ const h=await readFile(join(dl,files[0]),'utf8'); console.log('size', h.length, 'doctype', h.includes('<!doctype html>'), 'missingA', h.includes('Missing A'), 'missing-a.md', h.includes('missing-a.md'), 'text excerpt', h.slice(0,80)); console.log('has Missing', h.includes('Missing')); }
} finally { await browser.close(); await server.stop(); process.exit(0); }
