import { FIXTURES, startServer, launchBrowser, fetchText, openSettingsSession } from './harness.mjs';
import { settingsField, settingsFormValues, postSettings, readSettingsPage } from './settings-helpers.mjs';
import { join } from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

// WHATWG URL normalizes literal `..` segments before fetch sends them, so use
// a raw HTTP request to exercise the server's own archive path validation.
function rawPathStatus(server, path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.port, path, method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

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
    // #208: nested archives are enterable virtual directories. The bare URL
    // redirects into the nested root just like the outer container does.
    const nestedRedirect = await fetch(`${server.url}/sample.zip/inner.zip`, { redirect: 'manual' });
    check.eq('nested zip redirects into virtual root', nestedRedirect.status, 301);
    check.eq('nested zip redirect location', nestedRedirect.headers.get('location'), '/sample.zip/inner.zip/');
    const nestedRoot = await fetchText(`${server.url}/sample.zip/inner.zip/`);
    check.eq('nested zip virtual root', nestedRoot.status, 200);
    check.includes('nested zip lists inner entries', nestedRoot.text, 'inner.txt');
    check.includes('nested zip root breadcrumb keeps outer archive', nestedRoot.text, 'href="/sample.zip/"');
    const nestedEntry = await fetchText(`${server.url}/sample.zip/inner.zip/inner.txt`);
    check.eq('nested zip entry readable', nestedEntry.status, 200);
    check.includes('nested zip entry rendered as text source', nestedEntry.text, 'class="source-wrap"');

    // Rich nested fixture: outer -> inner -> deep -> deeper -> deepest -> beyond.
    const richOuter = await fetchText(`${server.url}/nested.zip/`);
    check.eq('rich nested outer root', richOuter.status, 200);
    check.excludes('outer root below depth limit shows no limit notice', richOuter.text, 'archive-depth-notice');
    const richOuterMd = await fetchText(`${server.url}/nested.zip/outer.md`);
    check.includes('outer markdown link into nested archive', richOuterMd.text, 'href="/nested.zip/inner.zip/note.md"');
    const richInner = await fetchText(`${server.url}/nested.zip/inner.zip/`);
    check.eq('nested layer virtual root', richInner.status, 200);
    check.includes('nested layer lists markdown', richInner.text, 'note.md');
    check.includes('nested layer lists directory', richInner.text, 'href="/nested.zip/inner.zip/docs/"');
    check.includes('nested layer breadcrumb links outer archive', richInner.text, 'href="/nested.zip/"');
    check.includes('nested layer breadcrumb current', richInner.text, 'class="current">inner.zip');
    check.includes('nested layer downloads inner archive', richInner.text, 'href="/nested.zip/inner.zip?download=1"');
    check.includes('nested layer keeps zip overlay', richInner.text, 'id="zip-overlay"');
    check.includes('nested layer shows depth limit notice', richInner.text, 'archive-depth-notice');
    check.includes('nested layer notice names configured depth', richInner.text, '最深嵌套层（2 层）');
    const richInnerMd = await fetchText(`${server.url}/nested.zip/inner.zip/note.md`);
    check.eq('nested markdown status', richInnerMd.status, 200);
    check.includes('nested markdown rendered', richInnerMd.text, '<article');
    check.includes('nested markdown content', richInnerMd.text, 'Inner note');
    check.includes('nested markdown rewrites relative image', richInnerMd.text, 'src="/nested.zip/inner.zip/pic.png"');
    check.includes('nested markdown rewrites relative link', richInnerMd.text, 'href="/nested.zip/inner.zip/docs/sub/b.md"');
    check.includes('nested markdown breadcrumb outer root', richInnerMd.text, 'href="/nested.zip/"');
    check.includes('nested markdown breadcrumb inner root', richInnerMd.text, 'href="/nested.zip/inner.zip/"');
    const richInnerImg = await fetch(`${server.url}/nested.zip/inner.zip/pic.png`);
    check.eq('nested media image status', richInnerImg.status, 200);
    check.includes('nested media image type', richInnerImg.headers.get('content-type') || '', 'image/png');
    const richInnerHtml = await fetchText(`${server.url}/nested.zip/inner.zip/page.html`);
    check.eq('nested trusted html status', richInnerHtml.status, 200);
    check.includes('nested trusted html raw content', richInnerHtml.text, '<h1>Nested HTML</h1>');
    const richDocs = await fetchText(`${server.url}/nested.zip/inner.zip/docs/`);
    check.eq('nested directory status', richDocs.status, 200);
    check.includes('nested directory breadcrumb outer archive', richDocs.text, 'href="/nested.zip/inner.zip/"');
    check.includes('nested directory folder zip link', richDocs.text, 'href="/nested.zip/inner.zip/docs/sub/?download=zip"');
    check.includes('nested directory media hook', richDocs.text, 'data-media-src="/nested.zip/inner.zip/docs/pic.png"');
    const nestedDocsMd = await fetchText(`${server.url}/nested.zip/inner.zip/docs/a.md`);
    check.eq('nested directory markdown status', nestedDocsMd.status, 200);
    check.includes('nested directory markdown rewrites relative link', nestedDocsMd.text, 'href="/nested.zip/inner.zip/docs/sub/b.md"');
    check.includes('nested directory markdown breadcrumb keeps docs', nestedDocsMd.text, 'href="/nested.zip/inner.zip/docs/"');

    // Nested tar layers work the same way as nested zip layers.
    const nestedTarRoot = await fetchText(`${server.url}/nested-tar.zip/inner.tar.gz/`);
    check.eq('zip outer with tar inner root', nestedTarRoot.status, 200);
    check.includes('zip outer with tar inner lists entries', nestedTarRoot.text, 'inside.md');
    check.includes('zip outer with tar inner breadcrumb', nestedTarRoot.text, 'href="/nested-tar.zip/"');
    const nestedTarMd = await fetchText(`${server.url}/nested-tar.zip/inner.tar.gz/inside.md`);
    check.eq('tar inner markdown status', nestedTarMd.status, 200);
    check.includes('tar inner markdown rendered', nestedTarMd.text, 'Tar inside');
    check.includes('tar inner markdown rewrites image', nestedTarMd.text, 'src="/nested-tar.zip/inner.tar.gz/pic.png"');
    const nestedTarSub = await fetchText(`${server.url}/nested-tar.zip/inner.tar.gz/sub/x.md`);
    check.eq('tar inner subdirectory entry status', nestedTarSub.status, 200);
    check.includes('tar inner subdirectory entry content', nestedTarSub.text, 'Tar sub');
    const tarOuterZipInner = await fetchText(`${server.url}/sample.tar/inner.zip/inner.txt`);
    check.eq('tar outer with zip inner entry status', tarOuterZipInner.status, 200);
    check.includes('tar outer with zip inner entry content', tarOuterZipInner.text, 'inner');

    // Default depth 2: the third archive layer is an ordinary file download.
    const boundary = await fetch(`${server.url}/nested.zip/inner.zip/deep.zip`);
    check.eq('depth-limited nested archive is an ordinary file', boundary.status, 200);
    check.includes('depth-limited archive keeps zip content type', boundary.headers.get('content-type') || '', 'application/zip');
    check.eq('depth-limited archive bytes inline', Buffer.from(await boundary.arrayBuffer()).subarray(0, 2).toString('latin1'), 'PK');
    check.eq('depth-limited archive has no attachment disposition', boundary.headers.get('content-disposition') || '', '');
    for (const [label, uri] of [
      ['trailing slash', '/nested.zip/inner.zip/deep.zip/'],
      ['deeper entry', '/nested.zip/inner.zip/deep.zip/deep.md'],
    ]) {
      const res = await fetchText(`${server.url}${uri}`);
      check.eq(`depth limit rejects ${label}`, res.status, 404);
    }
    const boundaryDownload = await fetch(`${server.url}/nested.zip/inner.zip/deep.zip?download=1`);
    check.eq('depth-limited archive still downloads', boundaryDownload.status, 200);
    check.includes('depth-limited archive download attachment', boundaryDownload.headers.get('content-disposition') || '', 'attachment');

    // Nested folder download reuses the shared prepare/token flow.
    const nestedZip = await fetch(`${server.url}/nested.zip/inner.zip/docs/?download=zip`);
    check.eq('nested folder zip status', nestedZip.status, 200);
    check.includes('nested folder zip filename', nestedZip.headers.get('content-disposition') || '', 'docs.zip');
    const nestedZipBytes = Buffer.from(await nestedZip.arrayBuffer());
    for (const entry of ['docs/a.md', 'docs/pic.png', 'docs/sub/b.md']) {
      check.eq(`nested folder zip contains ${entry}`, nestedZipBytes.includes(Buffer.from(entry)), true);
    }
    const nestedPrepared = await fetchText(`${server.url}/nested.zip/inner.zip/docs/?download=zip&prepare=1`);
    check.eq('nested folder zip prepare status', nestedPrepared.status, 200);
    const nestedPreparedJson = JSON.parse(nestedPrepared.text);
    check.eq('nested folder zip prepare name', nestedPreparedJson.name, 'docs.zip');
    const nestedToken = encodeURIComponent(nestedPreparedJson.token);
    const wrongNestedFolder = await fetch(`${server.url}/nested.zip/?download=zip&token=${nestedToken}`, { redirect: 'manual' });
    check.eq('nested folder zip token bound to virtual folder', wrongNestedFolder.status, 410);
    const nestedTokenDownload = await fetch(`${server.url}/nested.zip/inner.zip/docs/?download=zip&token=${nestedToken}`);
    check.eq('nested folder zip token download status', nestedTokenDownload.status, 200);
    check.eq('nested folder zip token magic', Buffer.from(await nestedTokenDownload.arrayBuffer()).subarray(0, 2).toString('latin1'), 'PK');

    // #208 security: malformed/traversal paths and per-layer budgets.
    for (const uri of [
      '/nested.zip/inner.zip/../outer.md',
      '/nested.zip/inner.zip/docs/../../note.md',
      '/nested.zip/inner.zip/%2e%2e/outer.md',
      '/nested.zip/../sample.zip/',
    ]) {
      check.eq(`nested path safety rejects ${uri}`, await rawPathStatus(server, uri), 400);
    }
    const nestedBudget = await fetchText(`${server.url}/nested-budget.zip/big.tar/`);
    check.eq('nested layer keeps single-entry budget', nestedBudget.status, 413);
    check.includes('nested budget error explains limit', nestedBudget.text, '压缩包无法预览：压缩包单个条目超过 100 MB 上限');
    const nestedEvil = await fetchText(`${server.url}/evil-nested.zip/inner-evil.zip/`);
    check.eq('nested traversal archive rejected', nestedEvil.status, 400);
    check.includes('nested traversal error explains escape', nestedEvil.text, '越界路径');
    const nestedLinks = await fetchText(`${server.url}/nested-links.zip/inner-links.zip/`);
    check.eq('nested links archive still previews', nestedLinks.status, 200);
    check.includes('nested links notice aggregates layers', nestedLinks.text, '已跳过 3 个不支持的链接或设备条目（软链接 2、设备/FIFO 1）');
    for (const skipped of ['/nested-links.zip/outer-link', '/nested-links.zip/inner-links.zip/leak', '/nested-links.zip/inner-links.zip/pipe']) {
      const res = await fetchText(`${server.url}${skipped}`);
      check.eq(`nested skipped entry not extracted ${skipped}`, res.status, 404);
    }
    const nestedLinksOk = await fetchText(`${server.url}/nested-links.zip/inner-links.zip/ok.md`);
    check.includes('nested links archive keeps normal entry', nestedLinksOk.text, 'Safe inner entry');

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
    check.includes('archive folder page keeps zip overlay', foldersRoot.text, 'id="zip-overlay"');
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
    await page.goto(`${server.url}/nested.zip/inner.zip/note.md`);
    const nestedBrowser = await page.evaluate(`({
      crumbs: Array.from(document.querySelectorAll('.crumbs a')).map((a) => a.getAttribute('href')),
      current: document.querySelector('.crumbs .current')?.textContent || '',
      article: document.querySelector('article')?.textContent || '',
      image: document.querySelector('article img')?.getAttribute('src') || '',
      islands: document.body.getAttribute('data-islands') || '',
    })`);
    check.eq('nested browser breadcrumb chain', nestedBrowser.crumbs, ['/', '/nested.zip/', '/nested.zip/inner.zip/']);
    check.eq('nested browser current crumb', nestedBrowser.current, 'note.md');
    check.includes('nested browser renders note', nestedBrowser.article, 'Inner note');
    check.eq('nested browser resolves relative image', nestedBrowser.image, '/nested.zip/inner.zip/pic.png');
    check.includes('nested browser keeps document islands', nestedBrowser.islands, 'toc');
    await page.goto(`${server.url}/nested.zip/inner.zip/docs/`);
    check.eq('nested browser folder row exposes zip wiring', await page.evaluate(`(() => {
      const link = document.querySelector('a[data-zip]');
      return !!link && link.getAttribute('href') === '/nested.zip/inner.zip/docs/sub/?download=zip' &&
        document.getElementById('zip-overlay')?.hidden === true;
    })()`), true);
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
      const overlay = document.getElementById('zip-overlay');
      return !!link && link.getAttribute('href') === '/folders.zip/docs/sub/?download=zip' &&
        !!overlay && overlay.hidden === true;
    })()`), true);
    await page.evaluate(`(() => {
      window.__archiveZip = {};
      window.fetch = (url) => {
        window.__archiveZip.prepare = String(url);
        return Promise.resolve({ ok: true, json: async () => ({ token: 'archive-tok' }) });
      };
      HTMLAnchorElement.prototype.click = function () {
        window.__archiveZip.anchor = this.href;
      };
      document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    check.eq('archive folder zip click requests prepare for virtual folder', await page.waitFor(`window.__archiveZip?.prepare?.includes('/folders.zip/docs/sub/?download=zip&prepare=1') === true`, 3000), true);
    check.eq('archive folder zip click appends one-time token', await page.waitFor(`window.__archiveZip?.anchor?.includes('/folders.zip/docs/sub/?download=zip&token=archive-tok') === true`, 3000), true);
    check.eq('archive folder zip overlay hidden after prepare', await page.evaluate(`document.getElementById('zip-overlay').hidden`), true);

    // #202 trust/safe boundaries on a separate untrusted server and safe mode.
    const untrusted = await startServer({ root: join(FIXTURES, 'archives/root'), mode: 'untrusted' });
    try {
      const untrustedRoot = await fetchText(`${untrusted.url}/folders.zip/`);
      check.eq('untrusted archive root still previews', untrustedRoot.status, 200);
      check.excludes('untrusted archive has no folder zip link', untrustedRoot.text, 'download=zip');
      check.excludes('untrusted archive has no data-zip', untrustedRoot.text, 'data-zip');
      check.excludes('untrusted archive has no zip overlay', untrustedRoot.text, 'id="zip-overlay"');
      const untrustedZip = await fetch(`${untrusted.url}/folders.zip/docs/?download=zip`, { redirect: 'manual' });
      check.eq('untrusted archive folder zip forbidden', untrustedZip.status, 403);
      const untrustedPrepare = await fetch(`${untrusted.url}/folders.zip/docs/?download=zip&prepare=1`);
      check.eq('untrusted archive folder zip prepare forbidden', untrustedPrepare.status, 403);
      const untrustedNestedMd = await fetchText(`${untrusted.url}/nested.zip/inner.zip/note.md`);
      check.eq('untrusted nested markdown status', untrustedNestedMd.status, 200);
      check.includes('untrusted nested markdown uses trust interstitial', untrustedNestedMd.text, '仍要打开');
      const untrustedNestedHtml = await fetch(`${untrusted.url}/nested.zip/inner.zip/page.html`, { redirect: 'manual' });
      check.eq('untrusted nested html redirects to second origin', untrustedNestedHtml.status, 302);
      const nestedHtmlLocation = untrustedNestedHtml.headers.get('location') || '';
      check.includes('nested html second-origin location keeps nested path', nestedHtmlLocation, '/nested.zip/inner.zip/page.html');
      const untrustedNestedHtmlRaw = await fetchText(nestedHtmlLocation);
      check.eq('nested html second origin raw status', untrustedNestedHtmlRaw.status, 200);
      check.includes('nested html second origin raw content', untrustedNestedHtmlRaw.text, '<h1>Nested HTML</h1>');
      const untrustedNestedZip = await fetch(`${untrusted.url}/nested.zip/inner.zip/docs/?download=zip`, { redirect: 'manual' });
      check.eq('untrusted nested folder zip forbidden', untrustedNestedZip.status, 403);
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
      for (const uri of ['/nested.zip/', '/nested.zip/inner.zip', '/nested.zip/inner.zip/note.md']) {
        const res = await fetch(`${safe.url}${uri}`, { redirect: 'manual' });
        check.eq(`safe nested archive hidden ${uri}`, res.status, 404);
      }
    } finally {
      await safe.stop();
    }
    // #208 settings page: the same field is editable, validated and persisted.
    const settingsSession = await openSettingsSession(server);
    const settingsHtml = await readSettingsPage(server, settingsSession.cookie);
    check.includes('settings page exposes archive max depth field', settingsHtml, 'name="archive_max_depth"');
    check.eq('settings page default archive max depth', settingsField(settingsHtml, 'archive_max_depth'), '2');
    const invalidDepth = await postSettings(server, settingsSession.cookie, settingsFormValues(settingsHtml, {
      archive_max_depth: '6', profile_name: 'nested-depth', action: 'save',
    }));
    check.eq('settings rejects out-of-range archive depth', invalidDepth.status, 400);
    const invalidDepthHtml = await invalidDepth.text();
    check.includes('settings archive depth range error', invalidDepthHtml, '压缩包最大嵌套深度必须是 1–5 的整数');
    const retryHtml = await readSettingsPage(server, settingsSession.cookie);
    const validDepth = await postSettings(server, settingsSession.cookie, settingsFormValues(retryHtml, {
      archive_max_depth: '3', profile_name: 'nested-depth', action: 'save',
    }));
    check.eq('settings saves archive depth', validDepth.status, 303);
    const savedDepthHtml = await readSettingsPage(server, settingsSession.cookie);
    check.eq('settings page reflects saved archive depth', settingsField(savedDepthHtml, 'archive_max_depth'), '3');

    // #208: --archive-max-depth range and lazy layer entry.
    const badDepth = spawnSync(server.binary, ['--root', join(FIXTURES, 'archives/root'), '--archive-max-depth', '6'], { encoding: 'utf8', timeout: 5000 });
    check.eq('archive max depth CLI rejects out of range', badDepth.status !== 0, true);
    for (const depth of [1, 3, 5]) {
      const deeper = await startServer({
        root: join(FIXTURES, 'archives/root'),
        extraArgs: ['--archive-max-depth', String(depth)],
      });
      try {
        if (depth === 1) {
          const inner = await fetch(`${deeper.url}/nested.zip/inner.zip`);
          check.eq('archive-max-depth 1 treats nested archive as ordinary file', inner.status, 200);
          check.includes('archive-max-depth 1 nested content type', inner.headers.get('content-type') || '', 'application/zip');
          const innerDir = await fetchText(`${deeper.url}/nested.zip/inner.zip/`);
          check.eq('archive-max-depth 1 blocks nested directory', innerDir.status, 404);
          const innerEntry = await fetchText(`${deeper.url}/nested.zip/inner.zip/note.md`);
          check.eq('archive-max-depth 1 blocks nested entry', innerEntry.status, 404);
          const outer = await fetchText(`${deeper.url}/nested.zip/`);
          check.includes('archive-max-depth 1 explains limit on outer root', outer.text, '最深嵌套层（1 层）');
        }
        if (depth === 3) {
          const deepRoot = await fetchText(`${deeper.url}/nested.zip/inner.zip/deep.zip/`);
          check.eq('archive-max-depth 3 enters third layer', deepRoot.status, 200);
          check.includes('archive-max-depth 3 lists deep entries', deepRoot.text, 'deeper.zip');
          check.includes('archive-max-depth 3 explains boundary', deepRoot.text, '最深嵌套层（3 层）');
          const deepMd = await fetchText(`${deeper.url}/nested.zip/inner.zip/deep.zip/deep.md`);
          check.eq('archive-max-depth 3 renders deep markdown', deepMd.status, 200);
          check.includes('archive-max-depth 3 deep content', deepMd.text, 'Deep markdown');
          check.includes('archive-max-depth 3 parent link rewritten', deepMd.text, 'href="/nested.zip/inner.zip/note.md"');
          const boundary = await fetch(`${deeper.url}/nested.zip/inner.zip/deep.zip/deeper.zip`);
          check.eq('archive-max-depth 3 boundary is ordinary file', boundary.status, 200);
          check.includes('archive-max-depth 3 boundary content type', boundary.headers.get('content-type') || '', 'application/zip');
          const beyond = await fetchText(`${deeper.url}/nested.zip/inner.zip/deep.zip/deeper.zip/deeper.md`);
          check.eq('archive-max-depth 3 blocks fourth layer', beyond.status, 404);
        }
        if (depth === 5) {
          const deepestMd = await fetchText(`${deeper.url}/nested.zip/inner.zip/deep.zip/deeper.zip/deepest.zip/deepest.md`);
          check.eq('archive-max-depth 5 reaches fifth layer', deepestMd.status, 200);
          check.includes('archive-max-depth 5 renders deepest markdown', deepestMd.text, 'Deepest markdown');
          const beyond = await fetch(`${deeper.url}/nested.zip/inner.zip/deep.zip/deeper.zip/deepest.zip/beyond.zip`);
          check.eq('archive-max-depth 5 boundary beyond is ordinary file', beyond.status, 200);
          check.includes('archive-max-depth 5 boundary content type', beyond.headers.get('content-type') || '', 'application/zip');
          const beyondMd = await fetchText(`${deeper.url}/nested.zip/inner.zip/deep.zip/deeper.zip/deepest.zip/beyond.zip/beyond.md`);
          check.eq('archive-max-depth 5 blocks sixth layer', beyondMd.status, 404);
        }
      } finally {
        await deeper.stop();
      }
    }
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
