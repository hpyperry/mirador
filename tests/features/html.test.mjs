import { FIXTURES, startServer, launchBrowser, fetchText, freePort, waitHttp } from './harness.mjs';
import { join } from 'node:path';

export default async function run(check) {
  const root = join(FIXTURES, 'html/root');
  const trusted = await startServer({ root, mode: 'trusted' });
  const htmlPort = await freePort();
  const untrusted = await startServer({ root, mode: 'untrusted', extraArgs: ['--html-port', String(htmlPort)] });
  const browser = await launchBrowser();
  try {
    const raw = await fetch(`${trusted.url}/index.html`);
    const rawText = await raw.text();
    check.eq('trusted html raw status', raw.status, 200);
    check.includes('trusted html returns original', rawText, 'HTML second origin');
    check.eq('trusted html has no CSP', raw.headers.get('content-security-policy'), null);
    check.includes('trusted html mime', raw.headers.get('content-type') || '', 'text/html');

    // #217: trusted `.xhtml` / `.xht` are raw documents on the main origin,
    // with the XHTML media type and no CSP or mirador shell.
    for (const [name, needle, title] of [
      ['page.xhtml', 'xhtmlneedle', 'XHTML second origin'],
      ['page.xht', 'xhtneedle', 'XHT probe'],
    ]) {
      const xhtmlRaw = await fetch(`${trusted.url}/${name}`);
      const xhtmlText = await xhtmlRaw.text();
      check.eq(`trusted ${name} raw status`, xhtmlRaw.status, 200);
      check.eq(`trusted ${name} xhtml mime`, xhtmlRaw.headers.get('content-type'), 'application/xhtml+xml');
      check.eq(`trusted ${name} has no CSP`, xhtmlRaw.headers.get('content-security-policy'), null);
      check.includes(`trusted ${name} returns original`, xhtmlText, needle);
      check.includes(`trusted ${name} keeps document title`, xhtmlText, title);
      check.excludes(`trusted ${name} is not the source shell`, xhtmlText, 'class="source-wrap"');
      check.excludes(`trusted ${name} has no mirador toolbar`, xhtmlText, 'more-btn');

      const xhtmlRawSource = await fetchText(`${trusted.url}/${name}?raw=1`);
      check.eq(`trusted ${name} raw=1 status`, xhtmlRawSource.status, 200);
      check.includes(`trusted ${name} raw=1 stays source page`, xhtmlRawSource.text, 'class="source-wrap"');
      check.includes(`trusted ${name} raw=1 shows XHTML kind`, xhtmlRawSource.text, '>XHTML<');
      check.includes(`trusted ${name} source preview points to main origin`, xhtmlRawSource.text, `href="/${name}"`);
      check.excludes(`trusted ${name} source page is not raw`, xhtmlRawSource.text, `<h1 id="`);

      const xhtmlDownload = await fetch(`${trusted.url}/${name}?download=1`);
      check.eq(`trusted ${name} download status`, xhtmlDownload.status, 200);
      check.eq(`trusted ${name} download mime`, xhtmlDownload.headers.get('content-type'), 'application/xhtml+xml');
      check.includes(`trusted ${name} download attachment`, xhtmlDownload.headers.get('content-disposition') || '', 'attachment');
    }

    const trustedMf = await fetchText(`${trusted.url}/manifest.mf`);
    check.eq('trusted mf stays a source page', trustedMf.status, 200);
    check.includes('trusted mf source shell', trustedMf.text, 'class="source-wrap"');
    check.includes('trusted mf source content', trustedMf.text, 'Manifest-Version');
    check.excludes('trusted mf has no preview action', trustedMf.text, '>预览<');
    check.excludes('trusted mf is not raw html', trustedMf.text, '<h1 id="');

    const trustedDir = await fetchText(`${trusted.url}/`);
    check.includes('trusted dir xhtml source entry', trustedDir.text, 'href="/page.xhtml?raw=1"');
    check.includes('trusted dir xht source entry', trustedDir.text, 'href="/page.xht?raw=1"');
    check.includes('trusted dir xhtml source label', trustedDir.text, '查看 page.xhtml 源码');
    check.excludes('trusted dir mf has no source entry', trustedDir.text, 'manifest.mf?raw=1');

    const searchXhtml = await fetchText(`${trusted.url}/search?__mirador=search&q=xhtmlneedle`);
    check.includes('xhtml search hit opens raw source line', searchXhtml.text, 'href="/page.xhtml?raw=1#L');
    const searchXht = await fetchText(`${trusted.url}/search?__mirador=search&q=xhtneedle`);
    check.includes('xht search hit opens raw source line', searchXht.text, 'href="/page.xht?raw=1#L');

    const redirect = await fetch(`${untrusted.url}/index.html`, { redirect: 'manual' });
    check.eq('untrusted html redirects to second origin', redirect.status, 302);
    const location = redirect.headers.get('location') || '';
    check.includes('second origin location is separate port', location, `127.0.0.1:${htmlPort}`);
    check.eq('second origin reachable', await waitHttp(location.replace(/\/index\.html$/, '/')), true);
    const origin = location.replace(/\/index\.html$/, '');
    const originHtml = await fetchText(`${origin}/index.html`);
    check.eq('second origin html status', originHtml.status, 200);
    check.eq('second origin html has no CSP', originHtml.headers.get('content-security-policy'), null);
    const css = await fetch(`${origin}/app.css`);
    check.includes('second origin css mime', css.headers.get('content-type') || '', 'text/css');
    const dir = await fetch(`${origin}/`);
    check.eq('second origin directory 404', dir.status, 404);
    const nav = await fetch(`${origin}/_nav?__mirador=nav`);
    check.eq('second origin has no internal nav route', nav.status, 404);
    const svg = await fetch(`${trusted.url}/evil.svg`);
    check.includes('svg direct open sandbox csp', svg.headers.get('content-security-policy') || '', 'sandbox');

    // #217: untrusted XHTML follows the same 302 handoff to the static mirror.
    for (const [name, needle, title] of [
      ['page.xhtml', 'xhtmlneedle', 'XHTML second origin'],
      ['page.xht', 'xhtneedle', 'XHT probe'],
    ]) {
      const xhtmlRedirect = await fetch(`${untrusted.url}/${name}`, { redirect: 'manual' });
      check.eq(`untrusted ${name} redirects to second origin`, xhtmlRedirect.status, 302);
      const xhtmlLocation = xhtmlRedirect.headers.get('location') || '';
      check.eq(`untrusted ${name} redirects to its own path`, xhtmlLocation, `http://127.0.0.1:${htmlPort}/${name}`);

      const xhtmlSource = await fetchText(`${untrusted.url}/${name}?raw=1`);
      check.eq(`untrusted ${name} raw=1 stays on main origin`, xhtmlSource.status, 200);
      check.includes(`untrusted ${name} raw=1 stays source page`, xhtmlSource.text, 'class="source-wrap"');
      check.includes(`untrusted ${name} source preview points to second origin`, xhtmlSource.text, `href="http://127.0.0.1:${htmlPort}/${name}"`);

      const originXhtml = await fetch(`${origin}/${name}`);
      const originXhtmlText = await originXhtml.text();
      check.eq(`second origin ${name} status`, originXhtml.status, 200);
      check.eq(`second origin ${name} xhtml mime`, originXhtml.headers.get('content-type'), 'application/xhtml+xml');
      check.eq(`second origin ${name} has no CSP`, originXhtml.headers.get('content-security-policy'), null);
      check.includes(`second origin ${name} raw content`, originXhtmlText, needle);
      check.includes(`second origin ${name} keeps document title`, originXhtmlText, title);
      check.excludes(`second origin ${name} is not a mirador shell`, originXhtmlText, 'more-btn');
    }

    const untrustedMf = await fetchText(`${untrusted.url}/manifest.mf`);
    check.eq('untrusted mf stays a source page on main origin', untrustedMf.status, 200);
    check.includes('untrusted mf source shell', untrustedMf.text, 'class="source-wrap"');
    check.includes('untrusted mf source content', untrustedMf.text, 'Manifest-Version');
    check.excludes('untrusted mf has no preview action', untrustedMf.text, '>预览<');

    const source = await fetchText(`${untrusted.url}/index.html?raw=1`);
    check.includes('untrusted html source page on main origin', source.text, 'class="source-wrap"');
    check.includes('source preview points to second origin', source.text, 'http://127.0.0.1:' + htmlPort);
    const jsSub = await fetch(`${trusted.url}/docs.js`, { headers: { Accept: '*/*' } });
    check.includes('legacy subresource js mime', jsSub.headers.get('content-type') || '', 'javascript');

    const page = await browser.openPage();
    await page.goto(`${origin}/index.html`);
    check.eq('second origin module script runs', await page.waitFor(`document.getElementById('module')?.textContent === 'module: ok'`, 3000), true);
    check.eq('second origin storage works', await page.waitFor(`document.getElementById('storage')?.textContent === 'storage: ok'`, 3000), true);
    check.eq('second origin fetch works', await page.waitFor(`document.getElementById('fetch')?.textContent === 'fetch: ok'`, 3000), true);
    await page.goto(`${origin}/legacy.html`);
    check.eq('legacy script runs in second origin', await page.waitFor(`document.getElementById('app')?.textContent === 'ok'`, 3000), true);
    await page.goto(`${origin}/page.xhtml`);
    check.eq('second origin xhtml classic script runs', await page.waitFor(`document.getElementById('script')?.textContent === 'script: classic'`, 3000), true);
    check.eq('second origin xhtml storage works', await page.waitFor(`document.getElementById('storage')?.textContent === 'storage: ok'`, 3000), true);
    check.eq('second origin xhtml fetch works', await page.waitFor(`document.getElementById('fetch')?.textContent === 'fetch: ok'`, 3000), true);
    check.eq('second origin xhtml reads its CSS mime', await page.waitFor(`document.getElementById('mime')?.textContent === 'mime: ok'`, 3000), true);
    check.eq('second origin xhtml document title updates', await page.waitFor(`document.getElementById('title')?.textContent === 'XHTML second origin ok'`, 3000), true);
    await page.goto(`${origin}/page.xht`);
    check.eq('second origin xht inline script runs', await page.waitFor(`document.getElementById('xht')?.textContent === 'xht script ok'`, 3000), true);
    await page.goto(`${trusted.url}/page.xhtml`);
    check.eq('trusted xhtml classic script runs on main origin', await page.waitFor(`document.getElementById('script')?.textContent === 'script: classic'`, 3000), true);
    await page.goto(`${trusted.url}/page.xht`);
    check.eq('trusted xht inline script runs on main origin', await page.waitFor(`document.getElementById('xht')?.textContent === 'xht script ok'`, 3000), true);
    await page.close();

    // `--safe` stays source-only for XHTML (and never starts a second origin).
    const safe = await startServer({ root, mode: 'untrusted', extraArgs: ['--safe'] });
    try {
      for (const name of ['page.xhtml', 'page.xht']) {
        const safeSource = await fetchText(`${safe.url}/${name}`, { redirect: 'manual' });
        check.eq(`safe ${name} status`, safeSource.status, 200);
        check.includes(`safe ${name} stays source page`, safeSource.text, 'class="source-wrap"');
        check.includes(`safe ${name} shows XHTML kind`, safeSource.text, '>XHTML<');
        check.excludes(`safe ${name} has no preview action`, safeSource.text, '>预览<');
        check.excludes(`safe ${name} does not serve raw xhtml`, safeSource.text, '<h1 id="');
      }
      const safeDir = await fetchText(`${safe.url}/`);
      check.includes('safe dir lists xhtml', safeDir.text, 'page.xhtml');
      check.excludes('safe dir has no xhtml source entry', safeDir.text, 'href="/page.xhtml?raw=1"');
    } finally {
      await safe.stop();
    }
  } finally {
    await browser.close();
    await untrusted.stop();
    await trusted.stop();
  }
}
