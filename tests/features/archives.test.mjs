import { FIXTURES, startServer, launchBrowser, fetchText, installLoadingRecorder, readLoadingEvents, setNetworkLatency } from './harness.mjs';
import { join } from 'node:path';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'archives/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    for (const name of ['sample.zip', 'sample.tar.gz', 'sample.tar.bz2', 'sample.tar.xz', 'sample.7z', 'sample.jar', 'sample.epub', 'sample.cbz']) {
      const res = await fetchText(`${server.url}/${name}/`);
      check(`${name} virtual root`, res.status === 200 && res.text.includes('dir-list'));
    }
    const md = await fetchText(`${server.url}/sample.zip/docs/a.md`);
    check.eq('archive markdown status', md.status, 200);
    check.includes('archive markdown rendered', md.text, '<article');
    const img = await fetch(`${server.url}/sample.zip/docs/pic.png`);
    check.eq('archive image inline', img.status, 200);
    const html = await fetchText(`${server.url}/sample.zip/docs/page.html`);
    check.includes('archive trusted html raw', html.text, 'html');
    const xhtml = await fetchText(`${server.url}/sample.epub/OEBPS/chapter1.xhtml`);
    check.includes('archive xhtml source page', xhtml.text, 'class="source-wrap"');
    const dl = await fetch(`${server.url}/sample.zip?download=1`);
    check.eq('archive download status', dl.status, 200);
    check.includes('archive download attachment', dl.headers.get('content-disposition') || '', 'attachment');
    const encrypted = await fetchText(`${server.url}/encrypted.zip/`);
    check.includes('encrypted archive rejected', encrypted.text, '无法预览');
    const highDict = await fetchText(`${server.url}/high-dict.tar.xz/`);
    check.includes('high-dict xz rejected', highDict.text, '无法预览');
    const nested = await fetchText(`${server.url}/sample.zip/inner.zip`);
    check.eq('nested zip treated as regular file', nested.status, 200);

    // #201: link/device/FIFO entries are skipped and counted instead of
    // rejecting the whole archive or being materialized in the cache.
    for (const [name, notice, skippedPaths] of [
      [
        'links.tar.gz',
        '已跳过 5 个不支持的链接或设备条目（软链接 1、硬链接 1、设备/FIFO 3）',
        ['link-sym', 'link-hard', 'pipe', 'dev-null', 'block-dev'],
      ],
      [
        'links.zip',
        '已跳过 4 个不支持的链接或设备条目（软链接 1、设备/FIFO 3）',
        ['link-sym', 'pipe', 'dev-null', 'block-dev'],
      ],
      [
        'links.7z',
        '已跳过 2 个不支持的链接或设备条目（软链接 1、设备/FIFO 1）',
        ['leak', 'pipe'],
      ],
    ]) {
      const rootPage = await fetchText(`${server.url}/${name}/`);
      check.eq(`${name} with links/devices still previews`, rootPage.status, 200);
      check.includes(`${name} shows skipped-entry notice`, rootPage.text, notice);
      check.includes(`${name} notice uses archive-notice`, rootPage.text, 'class="archive-notice"');
      check.includes(
        `${name} keeps normal directory row`,
        rootPage.text,
        `href="/${name}/docs/"`,
      );
      const ok = await fetchText(`${server.url}/${name}/docs/ok.md`);
      check.eq(`${name} normal entry readable`, ok.status, 200);
      check.includes(`${name} normal entry rendered`, ok.text, 'Safe entry');
      const note = await fetchText(`${server.url}/${name}/docs/note.txt`);
      check.eq(`${name} normal text entry readable`, note.status, 200);
      for (const skipped of skippedPaths) {
        const res = await fetchText(`${server.url}/${name}/${skipped}`);
        check.eq(`${name} ${skipped} not extracted`, res.status, 404);
      }
    }
    const nestedNotice = await fetchText(`${server.url}/links.tar.gz/docs/`);
    check.includes(
      'archive nested directory repeats skipped-entry notice',
      nestedNotice.text,
      '已跳过 5 个不支持的链接或设备条目',
    );
    const cleanArchive = await fetchText(`${server.url}/sample.zip/`);
    check.excludes('clean archive has no skipped-entry notice', cleanArchive.text, 'archive-notice');

    // #202: virtual archive folders expose the same prepare/token folder zip
    // flow as real directories.
    const foldersRoot = await fetchText(`${server.url}/folders.zip/`);
    check.eq('archive folder root status', foldersRoot.status, 200);
    check.includes(
      'archive folder row has zip href',
      foldersRoot.text,
      'href="/folders.zip/docs/?download=zip"',
    );
    check.includes('archive folder row keeps data-zip', foldersRoot.text, 'data-zip="1"');
    check.includes('archive folder row has zip label', foldersRoot.text, 'aria-label="打包下载 docs"');
    check.excludes('archive folder page leaves the loading overlay to the shared module', foldersRoot.text, 'loading-overlay');
    const foldersNestedPage = await fetchText(`${server.url}/folders.zip/docs/`);
    check.includes(
      'archive nested folder row has zip href',
      foldersNestedPage.text,
      'href="/folders.zip/docs/sub/?download=zip"',
    );
    const folderZip = await fetch(`${server.url}/folders.zip/docs/?download=zip`);
    check.eq('archive folder zip status', folderZip.status, 200);
    check.includes(
      'archive folder zip content type',
      folderZip.headers.get('content-type') || '',
      'application/zip',
    );
    check.includes(
      'archive folder zip filename',
      folderZip.headers.get('content-disposition') || '',
      'docs.zip',
    );
    const folderZipBytes = Buffer.from(await folderZip.arrayBuffer());
    check.eq('archive folder zip magic', folderZipBytes.subarray(0, 2).toString('latin1'), 'PK');
    for (const entry of ['docs/a.md', 'docs/pic.png', 'docs/sub/b.md']) {
      check.eq(
        `archive folder zip contains ${entry}`,
        folderZipBytes.includes(Buffer.from(entry)),
        true,
      );
    }
    const nestedFolderZip = await fetch(`${server.url}/folders.zip/docs/sub/?download=zip`);
    check.eq('archive nested folder zip status', nestedFolderZip.status, 200);
    check.includes(
      'archive nested folder zip filename',
      nestedFolderZip.headers.get('content-disposition') || '',
      'sub.zip',
    );
    const nestedFolderBytes = Buffer.from(await nestedFolderZip.arrayBuffer());
    check.eq(
      'archive nested folder zip contains sub/b.md',
      nestedFolderBytes.includes(Buffer.from('sub/b.md')),
      true,
    );
    const prepared = await fetchText(`${server.url}/folders.zip/docs/?download=zip&prepare=1`);
    check.eq('archive folder zip prepare status', prepared.status, 200);
    const preparedJson = JSON.parse(prepared.text);
    check.eq('archive folder zip prepare name', preparedJson.name, 'docs.zip');
    const archiveToken = encodeURIComponent(preparedJson.token);
    const wrongFolder = await fetch(
      `${server.url}/folders.zip/?download=zip&token=${archiveToken}`,
      { redirect: 'manual' },
    );
    check.eq('archive folder zip token bound to virtual folder', wrongFolder.status, 410);
    const tokenDownload = await fetch(
      `${server.url}/folders.zip/docs/?download=zip&token=${archiveToken}`,
    );
    check.eq('archive folder zip token download status', tokenDownload.status, 200);
    check.eq(
      'archive folder zip token download magic',
      Buffer.from(await tokenDownload.arrayBuffer()).subarray(0, 2).toString('latin1'),
      'PK',
    );
    const reused = await fetch(
      `${server.url}/folders.zip/docs/?download=zip&token=${archiveToken}`,
    );
    check.eq('archive folder zip token single use', reused.status, 410);

    await page.goto(`${server.url}/sample.zip/`);
    check.includes('archive page shows breadcrumb', await page.html(), 'sample.zip');
    // #188: archive virtual directories are not real search scopes. The topbar
    // search must not pass an ignored `dir`, and a stale `dir` URL must fall
    // back to the same global scope the search form shows.
    const archiveDirPage = await fetchText(`${server.url}/sample.zip/docs/`);
    check.includes('archive dir topbar search link omits virtual dir', archiveDirPage.text, 'id="search-open" href="/search?__mirador=search"');
    check.excludes('archive dir topbar search form has no virtual dir input', archiveDirPage.text, 'name="dir"');
    const archiveDocPage = await fetchText(`${server.url}/sample.zip/docs/a.md`);
    check.excludes('archive doc topbar search form has no virtual dir input', archiveDocPage.text, 'name="dir"');
    const stale = await fetchText(`${server.url}/search?__mirador=search&q=Archive&dir=sample.zip%2Fdocs`, { redirect: 'manual' });
    check.eq('stale archive search dir redirects to canonical search', stale.status, 302);
    check.eq('stale archive search dir location drops dir', stale.headers.get('location'), '/search?__mirador=search&q=Archive');
    const global = await fetchText(`${server.url}/search?__mirador=search&q=Archive&dir=sample.zip%2Fdocs`);
    check.excludes('archive search fallback form has no dir input', global.text, 'name="dir"');
    check.includes('archive search fallback returns real global result', global.text, 'href="/docs/a.md"');

    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/sample.zip/docs/`);
    await page.waitFor(`document.getElementById('search-open') !== null`, 3000);
    const archiveTopbar = await page.evaluate(`({
      openHref: document.getElementById('search-open')?.getAttribute('href') || '',
      dirInput: document.querySelector('#search-form input[name="dir"]')?.value ?? null,
    })`);
    check.eq('archive topbar search link has no dir', archiveTopbar.openHref === '/search?__mirador=search' && archiveTopbar.dirInput === null, true);
    await page.evaluate(`document.getElementById('search-open').click()`);
    check.eq('archive topbar search popover opens without dir', await page.waitFor(`document.getElementById('search-pop')?.hidden === false && document.activeElement?.id === 'search-input'`, 2000), true);
    await page.send('Input.insertText', { text: 'Archive' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    check.eq('archive topbar search lands on canonical global search URL', await page.waitFor(`location.pathname === '/search' && location.search.includes('q=Archive') && !location.search.includes('dir=')`, 3000), true);
    check.eq('archive topbar search results match global form scope', await page.waitFor(`(() => {
      const form = document.querySelector('.search-page-form');
      return !!form && !form.querySelector('input[name="dir"]') && Array.from(document.querySelectorAll('.result-head')).some((a) => a.getAttribute('href') === '/docs/a.md');
    })()`, 3000), true);

    // #202 browser flow: archive virtual folder rows use the shared dirzip
    // overlay/prepare/token island, exactly like real folder rows.
    await page.goto(`${server.url}/folders.zip/docs/`);
    check.eq('archive folder row exposes zip island wiring', await page.evaluate(`(() => {
      const link = document.querySelector('a[data-zip]');
      return !!link && link.getAttribute('href') === '/folders.zip/docs/sub/?download=zip' &&
        document.querySelector('.loading-overlay') === null;
    })()`), true);
    await page.evaluate(`(() => {
      window.__archiveZip = {};
      window.fetch = (url) => {
        window.__archiveZip.prepare = String(url);
        return new Promise((resolve) => {
          window.__archiveZip.release = () => resolve({ ok: true, json: async () => ({ token: 'archive-tok' }) });
        });
      };
      HTMLAnchorElement.prototype.click = function () {
        window.__archiveZip.anchor = this.href;
      };
      document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    check.eq('archive folder zip shows unified loading card while preparing', await page.waitFor(`(() => {
      const overlay = document.querySelector('.loading-overlay');
      const card = overlay?.querySelector('.loading-card');
      return !!overlay && overlay.dataset.dock !== 'bottom' && !!card &&
        card.getAttribute('role') === 'status' && card.getAttribute('aria-live') === 'polite' &&
        card.textContent.includes('正在压缩文件夹') &&
        card.querySelector('.loading-cancel')?.textContent === '取消' &&
        document.activeElement?.classList.contains('loading-cancel');
    })()`, 2000), true);
    check.eq('archive folder zip click requests prepare for virtual folder', await page.waitFor(`window.__archiveZip?.prepare?.includes('/folders.zip/docs/sub/?download=zip&prepare=1') === true`, 3000), true);
    await page.evaluate(`window.__archiveZip.release()`);
    check.eq('archive folder zip click appends one-time token', await page.waitFor(`window.__archiveZip?.anchor?.includes('/folders.zip/docs/sub/?download=zip&token=archive-tok') === true`, 3000), true);
    check.eq('archive folder zip loading card removed after prepare', await page.waitFor(`document.querySelector('.loading-overlay') === null`, 2000), true);

    // The shared loading card is cancellable for folder zip preparation: the
    // cancel button (or Escape through the dismiss layer stack) aborts the
    // in-flight prepare request and tears the overlay down.
    await page.evaluate(`(() => {
      window.__archiveZipCancel = {};
      window.fetch = (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          window.__archiveZipCancel.aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
      document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    check.eq('archive folder zip cancel is reachable from the loading card', await page.waitFor(`document.querySelector('.loading-cancel') !== null && document.activeElement?.classList.contains('loading-cancel')`, 2000), true);
    await page.evaluate(`document.querySelector('.loading-cancel').click()`);
    check.eq('archive folder zip cancel aborts prepare and removes overlay', await page.waitFor(`window.__archiveZipCancel.aborted === true && document.querySelector('.loading-overlay') === null`, 2000), true);

    // Escape goes through the shared dismiss layer stack and cancels too.
    await page.evaluate(`(() => {
      window.__archiveZipCancel.aborted = false;
      document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    check.eq('archive folder zip Escape probe shows the cancelable overlay', await page.waitFor(`document.querySelector('.loading-cancel') !== null && window.__archiveZipCancel.aborted === false`, 2000), true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('archive folder zip Escape cancels prepare and removes overlay', await page.waitFor(`window.__archiveZipCancel.aborted === true && document.querySelector('.loading-overlay') === null`, 2000), true);

    // #209: archive entry and nested-folder navigation show "正在解压…" after
    // the anti-flash delay; leaving the archive returns to "正在加载…".
    const navPage = await browser.openPage();
    await navPage.setViewport(1440, 900);
    try {
      const showsOf = (log) => log.events.filter((event) => event.type === 'show');
      await navPage.goto(`${server.url}/`);
      await navPage.waitFor(`window.__miradorIslands?.mounted.includes('dirzip')`, 2000);
      await installLoadingRecorder(navPage);
      await setNetworkLatency(navPage, 900);
      await navPage.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.querySelector('.dir-row a.nm[href="/sample.zip"]')?.click();`);
      check.eq('archive entry lands on the virtual root', await navPage.waitFor(`location.pathname === '/sample.zip/' && document.readyState === 'complete'`, 9000), true);
      await setNetworkLatency(navPage, 0);
      let navLog = await readLoadingEvents(navPage);
      let navShow = showsOf(navLog)[0] || null;
      const entryDelay = navShow && navLog.clickAt ? navShow.t - navLog.clickAt : 0;
      check.eq('archive entry shows the unified 正在解压 loading card', Boolean(navShow && navShow.text.includes('正在解压') && navShow.role === 'status' && navShow.spinner), true);
      check('archive entry loading card appears after the anti-flash delay', entryDelay >= 150 && entryDelay <= 700, `delay=${entryDelay}ms`);
      check.eq('archive entry page has no leftover loading card', await navPage.evaluate(`document.querySelector('.loading-overlay') === null`), true);

      await navPage.goto(`${server.url}/folders.zip/docs/`);
      await installLoadingRecorder(navPage);
      await setNetworkLatency(navPage, 900);
      await navPage.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.querySelector('.dir-row a.nm[href="/folders.zip/docs/sub/"]')?.click();`);
      check.eq('nested archive directory navigation lands', await navPage.waitFor(`location.pathname === '/folders.zip/docs/sub/' && document.readyState === 'complete'`, 9000), true);
      await setNetworkLatency(navPage, 0);
      navLog = await readLoadingEvents(navPage);
      navShow = showsOf(navLog)[0] || null;
      check.eq('nested archive directory entry shows the 正在解压 loading card', Boolean(navShow && navShow.text.includes('正在解压')), true);

      await navPage.goto(`${server.url}/sample.zip/`);
      await installLoadingRecorder(navPage);
      await setNetworkLatency(navPage, 900);
      await navPage.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.querySelector('.crumbs a[href="/"]')?.click();`);
      check.eq('leaving the archive lands on the real root', await navPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 9000), true);
      await setNetworkLatency(navPage, 0);
      navLog = await readLoadingEvents(navPage);
      navShow = showsOf(navLog)[0] || null;
      check.eq('leaving an archive uses the generic 正在加载 label', Boolean(navShow && navShow.text.includes('正在加载') && !navShow.text.includes('正在解压')), true);
    } finally {
      await navPage.close();
    }

    // #202 trust/safe boundaries on a separate untrusted server and safe mode.
    const untrusted = await startServer({ root: join(FIXTURES, 'archives/root'), mode: 'untrusted' });
    try {
      const untrustedRoot = await fetchText(`${untrusted.url}/folders.zip/`);
      check.eq('untrusted archive root still previews', untrustedRoot.status, 200);
      check.excludes('untrusted archive has no folder zip link', untrustedRoot.text, 'download=zip');
      check.excludes('untrusted archive has no data-zip', untrustedRoot.text, 'data-zip');
      check.excludes('untrusted archive has no loading overlay markup', untrustedRoot.text, 'loading-overlay');
      const untrustedZip = await fetch(`${untrusted.url}/folders.zip/docs/?download=zip`, { redirect: 'manual' });
      check.eq('untrusted archive folder zip forbidden', untrustedZip.status, 403);
      const untrustedPrepare = await fetch(`${untrusted.url}/folders.zip/docs/?download=zip&prepare=1`);
      check.eq('untrusted archive folder zip prepare forbidden', untrustedPrepare.status, 403);
    } finally {
      await untrusted.stop();
    }
    const safe = await startServer({
      root: join(FIXTURES, 'archives/root'),
      mode: 'trusted',
      extraArgs: ['--safe'],
    });
    try {
      const safeRoot = await fetch(`${safe.url}/folders.zip/`, { redirect: 'manual' });
      check.eq('safe archive stays hidden', safeRoot.status, 404);
      const safeZip = await fetch(`${safe.url}/folders.zip/docs/?download=zip`, { redirect: 'manual' });
      check.eq('safe archive folder zip stays hidden', safeZip.status, 404);
    } finally {
      await safe.stop();
    }
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
