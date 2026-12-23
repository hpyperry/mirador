import { FIXTURES, startServer, launchBrowser, fetchText, openSettingsSession, installLoadingRecorder, readLoadingEvents, setNetworkLatency, sleep } from './harness.mjs';
import { settingsField, settingsFormValues, postSettings, readSettingsPage } from './settings-helpers.mjs';
import { join } from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

// #215: post a password to the internal unlock endpoint (never in the URL).
async function unlockArchive(base, target, password, cookie) {
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}/_archive?__mirador=archive`, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ path: target, query: '', password }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
  const setCookie = res.headers.get('set-cookie') || '';
  return {
    status: res.status,
    json,
    text,
    res,
    setCookie,
    cookie: setCookie ? setCookie.split(';')[0] : cookie || '',
  };
}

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
    // #215 encrypted archives: prompt before content, POST-only password and
    // per-session unlock grants that never appear in URLs, cookies or logs.
    const encPrompt = await fetchText(`${server.url}/encrypted-aes.zip/`);
    check.eq('encrypted archive prompts with the page shell', encPrompt.status, 200);
    check.includes('encrypted prompt renders dialog', encPrompt.text, 'id="archive-unlock-dialog"');
    check.includes('encrypted prompt mounts archive island', encPrompt.text, 'data-islands="appearance nav search archive totop scrollbar"');
    check.includes('encrypted prompt posts only to the internal unlock endpoint', encPrompt.text, 'action="/_archive?__mirador=archive"');
    check.includes('encrypted prompt names the archive layer', encPrompt.text, 'id="archive-unlock-layer">encrypted-aes.zip<');
    check.excludes('encrypted prompt lists no entries', encPrompt.text, 'secret.md');
    check.excludes('encrypted prompt leaks no content', encPrompt.text, 'AES ZIP 秘密');
    check.excludes('encrypted prompt contains no password', encPrompt.text, 'aes-pass');
    check.includes('encrypted prompt is no-store', encPrompt.headers.get('cache-control') || '', 'no-store');
    check.includes('encrypted prompt uses a password field', encPrompt.text, 'type="password"');
    check.includes('encrypted prompt keeps password out of autofill', encPrompt.text, 'autocomplete="off"');

    const wrongZip = await unlockArchive(server.url, 'encrypted.zip/', 'not-the-password');
    check.eq('wrong zip password is rejected', wrongZip.status, 401);
    check.eq('wrong zip password uses the error envelope', wrongZip.json?.status, 'error');
    check.includes('wrong zip password is explicit', wrongZip.json?.message || '', '密码不正确');
    check.eq('wrong password sets no session cookie', wrongZip.setCookie, '');
    check.excludes('wrong password response leaks no entry name', wrongZip.text, 'secret.txt');
    check.excludes('wrong password response leaks no content', wrongZip.text, 'secret payload');

    // ZipCrypto fixture: wrong -> 401, right -> ready + one-shot entry pass.
    const okZip = await unlockArchive(server.url, 'encrypted.zip/', 'secret');
    check.eq('zipcrypto password accepted', okZip.status, 200);
    check.eq('zipcrypto unlock returns ready', okZip.json?.status, 'ready');
    check.eq('zipcrypto unlock redirect stays on target', okZip.json?.redirect, '/encrypted.zip/');
    check.includes('unlock cookie is httponly', okZip.setCookie, 'HttpOnly');
    check.includes('unlock cookie is same-site lax', okZip.setCookie, 'SameSite=Lax');
    check.excludes('unlock cookie carries no password', okZip.setCookie, 'secret');
    check.excludes('unlock response carries no password', okZip.text, 'secret');
    const zipCookie = okZip.cookie;
    const zipLanding = await fetchText(`${server.url}/encrypted.zip/`, { headers: { cookie: zipCookie } });
    check.excludes('unlocked landing has no prompt', zipLanding.text, 'archive-unlock-dialog');
    check.includes('zipcrypto unlocked listing shows entry', zipLanding.text, 'secret.txt');
    const zipEntry = await fetchText(`${server.url}/encrypted.zip/secret.txt`, {
      headers: { cookie: zipCookie, referer: `${server.url}/encrypted.zip/` },
    });
    check.eq('zipcrypto entry readable via internal navigation', zipEntry.status, 200);
    check.includes('zipcrypto entry content', zipEntry.text, 'secret payload');
    const zipDirect = await fetchText(`${server.url}/encrypted.zip/`, { headers: { cookie: zipCookie } });
    check.includes('direct re-entry asks for the password again', zipDirect.text, 'archive-unlock-dialog');
    check.excludes('direct re-entry hides entries', zipDirect.text, 'secret.txt');
    check.includes('direct re-entry clears the saved unlock cookie', zipDirect.headers.get('set-cookie') || '', 'Max-Age=0');
    const zipStale = await fetchText(`${server.url}/encrypted.zip/secret.txt`, {
      headers: { cookie: zipCookie, referer: `${server.url}/encrypted.zip/` },
    });
    check.includes('revoked session prompt hides stale entry', zipStale.text, 'archive-unlock-dialog');
    check.excludes('revoked session does not leak entry content', zipStale.text, 'secret payload');

    // AES-256 ZIP: listing, markdown, image subresource and refresh.
    const aesOk = await unlockArchive(server.url, 'encrypted-aes.zip/', 'aes-pass');
    check.eq('aes zip password accepted', aesOk.status, 200);
    const aesCookie = aesOk.cookie;
    const aesLanding = await fetchText(`${server.url}/encrypted-aes.zip/`, { headers: { cookie: aesCookie } });
    check.includes('aes zip lists markdown entry', aesLanding.text, 'secret.md');
    check.includes('aes zip lists nested docs directory', aesLanding.text, 'href="/encrypted-aes.zip/docs/"');
    const aesDoc = await fetchText(`${server.url}/encrypted-aes.zip/secret.md`, {
      headers: { cookie: aesCookie, referer: `${server.url}/encrypted-aes.zip/` },
    });
    check.eq('aes zip markdown status', aesDoc.status, 200);
    check.includes('aes zip markdown rendered', aesDoc.text, 'AES ZIP 秘密');
    check.includes('aes zip markdown rewrites image', aesDoc.text, 'src="/encrypted-aes.zip/pic.png"');
    const aesImg = await fetch(`${server.url}/encrypted-aes.zip/pic.png`, {
      headers: { cookie: aesCookie, 'sec-fetch-dest': 'image' },
    });
    check.eq('aes zip image via session status', aesImg.status, 200);
    check.eq('aes zip image via session type', aesImg.headers.get('content-type') || '', 'image/png');
    const noCookieImg = await fetch(`${server.url}/encrypted-aes.zip/pic.png`, {
      headers: { 'sec-fetch-dest': 'image' },
    });
    check.includes('encrypted image without session is a prompt, not the image', noCookieImg.headers.get('content-type') || '', 'text/html');
    const aesHtml = await fetchText(`${server.url}/encrypted-aes.zip/docs/page.html`, {
      headers: { cookie: aesCookie, referer: `${server.url}/encrypted-aes.zip/` },
    });
    check.eq('trusted html inside an encrypted archive renders raw', aesHtml.status, 200);
    check.includes('trusted html inside an encrypted archive content', aesHtml.text, '<h1>Archive HTML</h1>');
    const aesFolderZip = await fetch(`${server.url}/encrypted-aes.zip/docs/?download=zip`, {
      headers: { cookie: aesCookie, referer: `${server.url}/encrypted-aes.zip/` },
    });
    check.eq('encrypted archive folder zip works with the session', aesFolderZip.status, 200);
    check.eq(
      'encrypted archive folder zip contains docs entry',
      Buffer.from(await aesFolderZip.arrayBuffer()).includes(Buffer.from('docs/note.txt')),
      true,
    );
    const aesDownload = await fetch(`${server.url}/encrypted-aes.zip?download=1`);
    check.eq('encrypted container still downloads without password', aesDownload.status, 200);
    check.includes('encrypted container download stays an attachment', aesDownload.headers.get('content-disposition') || '', 'attachment');
    check.eq('encrypted container download returns still-encrypted bytes', Buffer.from(await aesDownload.arrayBuffer()).subarray(0, 2).toString('latin1'), 'PK');
    const aesRefresh = await fetchText(`${server.url}/encrypted-aes.zip/`, {
      headers: {
        cookie: aesCookie,
        referer: `${server.url}/encrypted-aes.zip/`,
        'cache-control': 'max-age=0',
      },
    });
    check.includes('refresh asks for the password again', aesRefresh.text, 'archive-unlock-dialog');
    check.excludes('refresh does not leak entries', aesRefresh.text, 'secret.md');
    check.includes('refresh clears the saved unlock cookie', aesRefresh.headers.get('set-cookie') || '', 'Max-Age=0');

    // 7z: header-encrypted and data-only (plain header) both prompt.
    const wrong7z = await unlockArchive(server.url, 'encrypted.7z/', 'wrong');
    check.eq('wrong 7z password rejected', wrong7z.status, 401);
    check.includes('wrong 7z password explicit', wrong7z.json?.message || '', '密码不正确');
    const ok7z = await unlockArchive(server.url, 'encrypted.7z/', '7z-pass');
    check.eq('7z password accepted', ok7z.status, 200);
    const z7Landing = await fetchText(`${server.url}/encrypted.7z/`, { headers: { cookie: ok7z.cookie } });
    check.includes('7z lists markdown entry', z7Landing.text, 'secret.md');
    const z7Doc = await fetchText(`${server.url}/encrypted.7z/secret.md`, {
      headers: { cookie: ok7z.cookie, referer: `${server.url}/encrypted.7z/` },
    });
    check.includes('7z markdown rendered', z7Doc.text, '7z 加密 Markdown');
    const data7zPrompt = await fetchText(`${server.url}/encrypted-data.7z/`);
    check.includes('data-only encrypted 7z still prompts', data7zPrompt.text, 'archive-unlock-dialog');
    check.excludes('data-only encrypted 7z leaks entries before unlock', data7zPrompt.text, 'secret.txt');
    const wrongData7z = await unlockArchive(server.url, 'encrypted-data.7z/', 'wrong');
    check.eq('wrong data-only 7z password rejected', wrongData7z.status, 401);
    const data7z = await unlockArchive(server.url, 'encrypted-data.7z/', '7z-data-pass');
    check.eq('data-only 7z password accepted', data7z.status, 200);
    const data7zLanding = await fetchText(`${server.url}/encrypted-data.7z/`, { headers: { cookie: data7z.cookie } });
    check.includes('data-only 7z lists entries', data7zLanding.text, 'secret.txt');

    // Partially encrypted ZIP: any encrypted entry gates the whole archive,
    // plain entries are not exposed before the password verifies, and one
    // password opens both encrypted and plain entries afterwards.
    const partialPrompt = await fetchText(`${server.url}/partial-encrypted.zip/`);
    check.includes('partially encrypted zip prompts', partialPrompt.text, 'archive-unlock-dialog');
    check.excludes('partially encrypted zip hides plain entry before unlock', partialPrompt.text, '公开说明');
    const partialPlain = await fetchText(`${server.url}/partial-encrypted.zip/plain.txt`);
    check.includes('plain entry of a partial archive also prompts', partialPlain.text, 'archive-unlock-dialog');
    check.excludes('plain entry of a partial archive is not leaked', partialPlain.text, '公开说明');
    const partialWrong = await unlockArchive(server.url, 'partial-encrypted.zip/', 'wrong');
    check.eq('partial zip wrong password rejected', partialWrong.status, 401);
    check.excludes('partial zip wrong password leaks plain entry', partialWrong.text, '公开说明');
    const partialOk = await unlockArchive(server.url, 'partial-encrypted.zip/', 'partial-pass');
    check.eq('partial zip password accepted', partialOk.status, 200);
    const partialLanding = await fetchText(`${server.url}/partial-encrypted.zip/`, { headers: { cookie: partialOk.cookie } });
    check.includes('partial zip lists its plain entry', partialLanding.text, 'plain.txt');
    check.includes('partial zip lists its encrypted entry', partialLanding.text, 'locked.txt');
    const partialLocked = await fetchText(`${server.url}/partial-encrypted.zip/locked.txt`, {
      headers: { cookie: partialOk.cookie, referer: `${server.url}/partial-encrypted.zip/` },
    });
    check.includes('partial zip encrypted entry readable after unlock', partialLocked.text, '部分加密机密文本');

    // A plain outer archive with an encrypted inner archive: the outer root
    // lists normally, only the inner layer asks, and cancel returns to the
    // outer root instead of the real parent directory.
    const plainOuter = await fetchText(`${server.url}/plain-outer-encrypted.zip/`);
    check.eq('plain outer with encrypted inner lists without a prompt', plainOuter.status, 200);
    check.includes('plain outer lists its inner archive', plainOuter.text, 'inner.zip');
    check.excludes('plain outer does not prompt at its root', plainOuter.text, 'archive-unlock-dialog');
    const plainOuterInner = await fetchText(`${server.url}/plain-outer-encrypted.zip/inner.zip/`);
    check.includes('encrypted inner of a plain outer prompts', plainOuterInner.text, 'id="archive-unlock-layer">inner.zip<');
    check.includes('encrypted inner of a plain outer cancels to the outer root', plainOuterInner.text, 'data-archive-cancel="/plain-outer-encrypted.zip/"');
    check.excludes('encrypted inner of a plain outer leaks no entries', plainOuterInner.text, 'inner.md');
    const plainOuterOk = await unlockArchive(server.url, 'plain-outer-encrypted.zip/inner.zip/', 'aes-pass');
    check.eq('encrypted inner of a plain outer accepts its password', plainOuterOk.status, 200);
    const plainOuterLanding = await fetchText(`${server.url}/plain-outer-encrypted.zip/inner.zip/`, {
      headers: { cookie: plainOuterOk.cookie },
    });
    check.includes('encrypted inner of a plain outer lists entries after unlock', plainOuterLanding.text, 'secret.md');

    // Nested encrypted layers ask separately: outer ZIP -> inner AES ZIP ->
    // inner header-encrypted 7z, each with its own password.
    const outerOk = await unlockArchive(server.url, 'double-encrypted.zip/', 'outer-pass');
    check.eq('outer encrypted zip password accepted', outerOk.status, 200);
    let nestedCookie = outerOk.cookie;
    const outerLanding = await fetchText(`${server.url}/double-encrypted.zip/`, { headers: { cookie: nestedCookie } });
    check.includes('outer encrypted listing shows inner zip', outerLanding.text, 'inner.zip');
    check.includes('outer encrypted listing shows inner 7z', outerLanding.text, 'inner.7z');
    const innerPrompt = await fetchText(`${server.url}/double-encrypted.zip/inner.zip/`, {
      headers: { cookie: nestedCookie, referer: `${server.url}/double-encrypted.zip/` },
    });
    check.includes('nested encrypted zip prompts separately', innerPrompt.text, 'archive-unlock-dialog');
    check.includes('nested prompt names the inner layer', innerPrompt.text, 'id="archive-unlock-layer">inner.zip<');
    check.includes('nested prompt cancel returns to the outer layer', innerPrompt.text, 'data-archive-cancel="/double-encrypted.zip/"');
    check.excludes('nested prompt leaks inner entries', innerPrompt.text, 'inner.md');
    const innerWrong = await unlockArchive(server.url, 'double-encrypted.zip/inner.zip/', 'wrong', nestedCookie);
    check.eq('nested wrong inner password rejected', innerWrong.status, 401);
    check.eq('nested wrong inner password reports its layer', innerWrong.json?.layer, 'inner.zip');
    check.excludes('nested wrong inner password leaks nothing', innerWrong.text, '内层 ZIP 中的秘密');
    const innerOk = await unlockArchive(server.url, 'double-encrypted.zip/inner.zip/', 'inner-pass', nestedCookie);
    check.eq('nested inner password accepted', innerOk.status, 200);
    nestedCookie = innerOk.cookie || nestedCookie;
    const innerLanding = await fetchText(`${server.url}/double-encrypted.zip/inner.zip/`, { headers: { cookie: nestedCookie } });
    check.includes('nested inner landing lists entries', innerLanding.text, 'inner.md');
    const innerDoc = await fetchText(`${server.url}/double-encrypted.zip/inner.zip/inner.md`, {
      headers: { cookie: nestedCookie, referer: `${server.url}/double-encrypted.zip/inner.zip/` },
    });
    check.includes('nested inner markdown rendered', innerDoc.text, '内层 ZIP 中的秘密');
    check.includes('nested inner markdown rewrites image', innerDoc.text, 'src="/double-encrypted.zip/inner.zip/pic.png"');
    const inner7zPrompt = await fetchText(`${server.url}/double-encrypted.zip/inner.7z/`, {
      headers: { cookie: nestedCookie, referer: `${server.url}/double-encrypted.zip/inner.zip/` },
    });
    check.includes('third encrypted layer prompts separately', inner7zPrompt.text, 'id="archive-unlock-layer">inner.7z<');
    check.excludes('third encrypted layer prompt leaks entries', inner7zPrompt.text, 'inner7z.md');
    const inner7zWrong = await unlockArchive(server.url, 'double-encrypted.zip/inner.7z/', 'inner-pass', nestedCookie);
    check.eq('inner 7z rejects another layer password', inner7zWrong.status, 401);
    const inner7zOk = await unlockArchive(server.url, 'double-encrypted.zip/inner.7z/', 'inner-7z-pass', nestedCookie);
    check.eq('inner 7z password accepted', inner7zOk.status, 200);
    const inner7zLanding = await fetchText(`${server.url}/double-encrypted.zip/inner.7z/`, { headers: { cookie: nestedCookie } });
    check.includes('inner 7z landing lists entries', inner7zLanding.text, 'inner7z.md');
    const nestedRefresh = await fetchText(`${server.url}/double-encrypted.zip/inner.7z/`, {
      headers: {
        cookie: nestedCookie,
        referer: `${server.url}/double-encrypted.zip/inner.7z/`,
        'cache-control': 'max-age=0',
      },
    });
    check.includes('nested refresh asks the outermost layer again', nestedRefresh.text, 'id="archive-unlock-layer">double-encrypted.zip<');
    check.excludes('nested refresh leaks inner entries', nestedRefresh.text, 'inner7z.md');
    check.includes('nested refresh clears the session', nestedRefresh.headers.get('set-cookie') || '', 'Max-Age=0');

    // Multi-disk and corrupt encrypted archives are reported as archive
    // errors, never as a wrong password or a password prompt.
    const multiDisk = await fetchText(`${server.url}/encrypted-multidisk.zip/`);
    check.eq('multi-disk zip is rejected as an archive error', multiDisk.status, 400);
    check.includes('multi-disk error names the limitation', multiDisk.text, 'Multi-disk ZIP files are not supported');
    check.excludes('multi-disk error is not reported as wrong password', multiDisk.text, '密码不正确');
    check.excludes('multi-disk error shows no password prompt', multiDisk.text, 'archive-unlock-dialog');
    const multiUnlock = await unlockArchive(server.url, 'encrypted-multidisk.zip/', 'aes-pass');
    check.eq('multi-disk unlock reports a format error', multiUnlock.status, 400);
    check.eq('multi-disk unlock uses the error envelope', multiUnlock.json?.status, 'error');
    check.includes('multi-disk unlock message names the limitation', multiUnlock.json?.message || '', 'Multi-disk');
    const corruptEnc = await fetchText(`${server.url}/encrypted-corrupt.zip/`);
    check.eq('corrupt encrypted zip is rejected', corruptEnc.status, 400);
    check.includes('corrupt encrypted zip reports a ZIP format error', corruptEnc.text, 'ZIP 格式错误');
    check.excludes('corrupt encrypted zip is not reported as wrong password', corruptEnc.text, '密码不正确');
    check.excludes('corrupt encrypted zip leaks no content', corruptEnc.text, 'AES ZIP 秘密');

    // The unlock endpoint validates its target and stays an internal route.
    const traversal = await fetch(`${server.url}/_archive?__mirador=archive`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ path: 'encrypted-aes.zip/../sample.zip/', query: '', password: 'aes-pass' }),
    });
    check.eq('unlock endpoint rejects traversal targets', traversal.status, 400);
    const nonArchive = await fetch(`${server.url}/_archive?__mirador=archive`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ path: 'docs/a.md', query: '', password: 'aes-pass' }),
    });
    check.eq('unlock endpoint rejects non-archive targets', nonArchive.status, 404);
    const noMarkerGet = await fetch(`${server.url}/_archive`);
    check.eq('unlock path without marker is an ordinary missing file', noMarkerGet.status, 404);
    const noMarkerPost = await fetch(`${server.url}/_archive`, { method: 'POST' });
    check.eq('unlock endpoint requires the internal marker', noMarkerPost.status, 405);
    const unlockGet = await fetch(`${server.url}/_archive?__mirador=archive`);
    check.eq('unlock endpoint only accepts POST', unlockGet.status, 405);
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
    check.excludes('nested layer leaves loading overlay to shared module', richInner.text, 'id="zip-overlay"');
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
        document.querySelector('.loading-overlay') === null;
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

    // #215 browser: the server-rendered dialog becomes a modal; wrong passwords
    // stay inside it; in-archive links/subresources reuse the session; refresh,
    // direct entry and every nested encrypted layer ask again.
    const encPage = await browser.openPage();
    await encPage.setViewport(1440, 900);
    try {
      await encPage.goto(`${server.url}/encrypted-aes.zip/`);
      check.eq('browser encrypted prompt is a modal dialog', await encPage.waitFor(`(() => {
        const d = document.getElementById('archive-unlock-dialog');
        return !!d && d.open && d.matches(':modal');
      })()`, 3000), true);
      check.eq('browser encrypted prompt mounts archive island', await encPage.evaluate(`window.__miradorIslands?.mounted.includes('archive') === true`), true);
      check.eq('browser encrypted prompt focuses the password field', await encPage.evaluate(`document.activeElement?.id === 'archive-unlock-password'`), true);
      check.eq('browser encrypted prompt leaks no content', await encPage.evaluate(`!document.body.textContent.includes('secret.md') && !document.body.textContent.includes('AES ZIP 秘密')`), true);

      // client-side validation stays inside the open dialog
      await encPage.evaluate(`document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser empty password shows an inline dialog error', await encPage.waitFor(`(() => {
        const d = document.getElementById('archive-unlock-dialog');
        const e = document.getElementById('archive-unlock-error');
        return !!d && d.open && d.matches(':modal') && e && !e.hidden && e.textContent.includes('请输入密码');
      })()`, 2000), true);
      check.eq('browser empty password keeps the prompt open', await encPage.evaluate(`location.pathname === '/encrypted-aes.zip/'`), true);

      // wrong password: explicit inline error, dialog stays open, no content
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = 'wrong-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser wrong password shows an inline error', await encPage.waitFor(`(() => {
        const d = document.getElementById('archive-unlock-dialog');
        const e = document.getElementById('archive-unlock-error');
        return !!d && d.open && d.matches(':modal') && e && !e.hidden && e.textContent.includes('密码不正确');
      })()`, 3000), true);
      check.eq('browser wrong password keeps the dialog open and hides content', await encPage.evaluate(`({
        modal: document.getElementById('archive-unlock-dialog')?.matches(':modal') === true,
        path: location.pathname,
        leaked: document.body.textContent.includes('secret.md') || document.body.textContent.includes('AES ZIP 秘密'),
        focused: document.activeElement?.id === 'archive-unlock-password',
        submit: document.getElementById('archive-unlock-submit')?.disabled === false,
      })`), { modal: true, path: '/encrypted-aes.zip/', leaked: false, focused: true, submit: true });
      check.eq('browser password never appears in the URL', await encPage.evaluate(`!location.href.includes('wrong-pass') && !location.href.includes('aes-pass')`), true);

      // right password -> listing
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = 'aes-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser right password opens the listing', await encPage.waitFor(`document.querySelector('.dir-row a.nm[href="/encrypted-aes.zip/secret.md"]') !== null`, 5000), true);
      check.eq('browser listing removes the prompt and keeps the URL clean', await encPage.evaluate(`({
        dialog: !!document.getElementById('archive-unlock-dialog'),
        path: location.pathname,
        search: location.search,
        archiveIsland: document.body.dataset.islands.split(' ').includes('archive'),
      })`), { dialog: false, path: '/encrypted-aes.zip/', search: '', archiveIsland: false });

      // in-archive link click does not ask again; image subresource rides the session
      await encPage.evaluate(`document.querySelector('.dir-row a.nm[href="/encrypted-aes.zip/secret.md"]').click()`);
      check.eq('browser in-archive markdown link opens without a second prompt', await encPage.waitFor(`location.pathname === '/encrypted-aes.zip/secret.md' && document.querySelector('article') !== null`, 5000), true);
      check.eq('browser in-archive markdown renders with its image subresource', await encPage.waitFor(`(() => {
        const img = document.querySelector('article img');
        return !!img && img.getAttribute('src') === '/encrypted-aes.zip/pic.png' && img.complete && img.naturalWidth > 0 && !document.getElementById('archive-unlock-dialog');
      })()`, 4000), true);

      // reload asks again and shows no archived content
      await encPage.reload();
      check.eq('browser reload asks for the password again', await encPage.waitFor(`(() => {
        const d = document.getElementById('archive-unlock-dialog');
        return !!d && d.open && d.matches(':modal');
      })()`, 3000), true);
      check.eq('browser reload before unlocking hides archived content', await encPage.evaluate(`!document.querySelector('article') && !document.body.textContent.includes('AES ZIP 秘密')`), true);
      check.eq('browser reload prompt still names the encrypted layer', await encPage.evaluate(`document.getElementById('archive-unlock-layer')?.textContent`), 'encrypted-aes.zip');

      // nested layers: outer prompt -> outer listing -> inner prompt -> inner listing
      await encPage.goto(`${server.url}/double-encrypted.zip/`);
      check.eq('browser nested outer prompt appears', await encPage.waitFor(`document.getElementById('archive-unlock-dialog')?.open === true && document.getElementById('archive-unlock-layer')?.textContent === 'double-encrypted.zip'`, 3000), true);
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = 'outer-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser nested outer password opens the outer listing', await encPage.waitFor(`document.querySelector('.dir-row a.nm[href="/double-encrypted.zip/inner.zip"]') !== null`, 5000), true);
      await encPage.evaluate(`document.querySelector('.dir-row a.nm[href="/double-encrypted.zip/inner.zip"]').click()`);
      check.eq('browser inner archive prompts with its own layer name', await encPage.waitFor(`location.pathname === '/double-encrypted.zip/inner.zip/' && document.getElementById('archive-unlock-dialog')?.open === true && document.getElementById('archive-unlock-layer')?.textContent === 'inner.zip'`, 5000), true);
      check.eq('browser inner prompt hides inner entries', await encPage.evaluate(`!document.body.textContent.includes('inner.md') && !document.body.textContent.includes('内层 ZIP 中的秘密')`), true);
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = 'wrong'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser wrong inner password error stays in the dialog', await encPage.waitFor(`(() => {
        const d = document.getElementById('archive-unlock-dialog');
        const e = document.getElementById('archive-unlock-error');
        return !!d && d.open && e && !e.hidden && e.textContent.includes('密码不正确') && !document.body.textContent.includes('内层 ZIP 中的秘密');
      })()`, 3000), true);
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = 'inner-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser inner password opens the inner listing', await encPage.waitFor(`document.querySelector('.dir-row a.nm[href="/double-encrypted.zip/inner.zip/inner.md"]') !== null`, 5000), true);
      await encPage.evaluate(`document.querySelector('.dir-row a.nm[href="/double-encrypted.zip/inner.zip/inner.md"]').click()`);
      check.eq('browser nested inner markdown renders and loads its image', await encPage.waitFor(`(() => {
        const article = document.querySelector('article');
        const img = article?.querySelector('img');
        return location.pathname === '/double-encrypted.zip/inner.zip/inner.md' && !!article && article.textContent.includes('内层 ZIP 中的秘密') && !!img && img.complete && img.naturalWidth > 0;
      })()`, 5000), true);
      await encPage.goto(`${server.url}/double-encrypted.zip/inner.7z/`);
      check.eq('browser direct entry into nested 7z asks the outermost password again', await encPage.waitFor(`document.getElementById('archive-unlock-dialog')?.open === true && document.getElementById('archive-unlock-layer')?.textContent === 'double-encrypted.zip'`, 3000), true);

      // 7z with header encryption and data-only encryption both work in the browser
      await encPage.goto(`${server.url}/encrypted.7z/`);
      await encPage.waitFor(`document.getElementById('archive-unlock-dialog')?.open === true`, 3000);
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = '7z-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser 7z password opens the listing', await encPage.waitFor(`document.querySelector('.dir-row a.nm[href="/encrypted.7z/secret.md"]') !== null`, 5000), true);
      await encPage.evaluate(`document.querySelector('.dir-row a.nm[href="/encrypted.7z/secret.md"]').click()`);
      check.eq('browser 7z markdown renders', await encPage.waitFor(`document.querySelector('article')?.textContent.includes('7z 加密 Markdown') === true`, 5000), true);
      await encPage.goto(`${server.url}/encrypted-data.7z/`);
      check.eq('browser data-only encrypted 7z prompts', await encPage.waitFor(`document.getElementById('archive-unlock-dialog')?.open === true`, 3000), true);
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = '7z-data-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser data-only 7z password opens the listing', await encPage.waitFor(`document.querySelector('.dir-row a.nm[href="/encrypted-data.7z/secret.txt"]') !== null`, 5000), true);

      // partial archive + cancel link
      await encPage.goto(`${server.url}/partial-encrypted.zip/`);
      await encPage.waitFor(`document.getElementById('archive-unlock-dialog')?.open === true`, 3000);
      check.eq('browser partial archive prompt hides plain entries', await encPage.evaluate(`!document.body.textContent.includes('公开说明') && !document.body.textContent.includes('部分加密机密文本')`), true);
      await encPage.evaluate(`document.getElementById('archive-unlock-password').value = 'partial-pass'; document.getElementById('archive-unlock-form').requestSubmit()`);
      check.eq('browser partial archive lists both entry kinds', await encPage.waitFor(`document.querySelectorAll('.dir-row').length === 3`, 5000), true);
      await encPage.goto(`${server.url}/encrypted.zip/`);
      await encPage.waitFor(`document.getElementById('archive-unlock-dialog')?.open === true`, 3000);
      check.eq('browser prompt cancel link returns to the real parent', await encPage.evaluate(`document.getElementById('archive-unlock-cancel')?.getAttribute('href')`), '/');
      await encPage.evaluate(`document.getElementById('archive-unlock-cancel').click()`);
      check.eq('browser cancel leaves the encrypted archive', await encPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 3000), true);
    } finally {
      await encPage.close();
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

      // #215: untrusted HTML inside an encrypted archive still hands off to
      // the second origin through a one-shot entry pass; direct second-origin
      // access without an unlocked session stays a plain 403.
      const untrustedEnc = await unlockArchive(untrusted.url, 'encrypted-aes.zip/', 'aes-pass');
      check.eq('untrusted encrypted archive unlock status', untrustedEnc.status, 200);
      const untrustedEncCookie = untrustedEnc.cookie;
      await fetchText(`${untrusted.url}/encrypted-aes.zip/`, { headers: { cookie: untrustedEncCookie } });
      const untrustedEncHtml = await fetch(`${untrusted.url}/encrypted-aes.zip/docs/page.html`, {
        headers: { cookie: untrustedEncCookie, referer: `${untrusted.url}/encrypted-aes.zip/` },
        redirect: 'manual',
      });
      check.eq('untrusted encrypted html redirects to second origin', untrustedEncHtml.status, 302);
      const untrustedEncLocation = untrustedEncHtml.headers.get('location') || '';
      check.includes('untrusted encrypted html location keeps archive path', untrustedEncLocation, '/encrypted-aes.zip/docs/page.html');
      const untrustedEncRaw = await fetch(untrustedEncLocation, { headers: { cookie: untrustedEncCookie } });
      check.eq('untrusted encrypted html second origin status', untrustedEncRaw.status, 200);
      check.includes('untrusted encrypted html second origin content', await untrustedEncRaw.text(), '<h1>Archive HTML</h1>');
      const untrustedEncSource = await fetchText(`${untrusted.url}/encrypted-aes.zip/docs/page.html?raw=1`, {
        headers: { cookie: untrustedEncCookie, referer: `${untrusted.url}/encrypted-aes.zip/` },
      });
      check.includes('untrusted encrypted html source preview goes through the main origin', untrustedEncSource.text, 'href="/encrypted-aes.zip/docs/page.html"');
      check.excludes('untrusted encrypted html source preview leaks no second-origin link', untrustedEncSource.text, 'href="http://127.0.0.1:');
      const untrustedEncDirect = await fetch(untrustedEncLocation, { headers: { cookie: untrustedEncCookie } });
      check.eq('untrusted encrypted html second origin requires a fresh entry pass', untrustedEncDirect.status, 403);
      check.excludes('untrusted encrypted html second origin 403 leaks no content', await untrustedEncDirect.text(), '<h1>Archive HTML</h1>');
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
      const safeEncrypted = await fetch(`${safe.url}/encrypted-aes.zip/`, { redirect: 'manual' });
      check.eq('safe encrypted archive stays hidden', safeEncrypted.status, 404);
      const safeUnlock = await fetch(`${safe.url}/_archive?__mirador=archive`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ path: 'encrypted-aes.zip/', query: '', password: 'aes-pass' }),
      });
      check.eq('safe unlock endpoint stays hidden', safeUnlock.status, 404);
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
    // #215: verbose request logging records the unlock route but never the
    // password or the POST body.
    const verbose = await startServer({ root: join(FIXTURES, 'archives/root'), extraArgs: ['--verbose'] });
    try {
      const probePassword = 'log-probe-9f3c-secret';
      await unlockArchive(verbose.url, 'encrypted-aes.zip/', probePassword);
      await sleep(200);
      const log = verbose.log();
      check.excludes('verbose access log never contains the password', log, probePassword);
      check.includes('verbose access log records the unlock route without a body', log, 'POST /_archive?__mirador=archive');
    } finally {
      await verbose.stop();
    }
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
}
