import { FIXTURES, startServer, launchBrowser, fetchText, openSettingsSession, installLoadingRecorder, readLoadingEvents, setNetworkLatency, sleep } from './harness.mjs';
import { settingsField, settingsFormValues, postSettings, readSettingsPage } from './settings-helpers.mjs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { unlockArchive, rawPathStatus } from './archives-helpers.mjs';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'archives/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    // 显式声明无减弱动效：部分 macOS runner 的系统设置会让 headless Chrome 默认报告 reduce，
    // 导致场景动画名断言失败（产品应正确显示静态代表帧）。
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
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
    const xhtml = await fetch(`${server.url}/sample.epub/OEBPS/chapter1.xhtml`);
    const xhtmlText = await xhtml.text();
    check.eq('archive trusted xhtml status', xhtml.status, 200);
    check.eq('archive trusted xhtml mime', xhtml.headers.get('content-type'), 'application/xhtml+xml');
    check.eq('archive trusted xhtml has no CSP', xhtml.headers.get('content-security-policy'), null);
    check.includes('archive trusted xhtml raw content', xhtmlText, 'xhtmlneedle');
    check.excludes('archive trusted xhtml is not source shell', xhtmlText, 'class="source-wrap"');
    const xhtmlSource = await fetchText(`${server.url}/sample.epub/OEBPS/chapter1.xhtml?raw=1`);
    check.eq('archive xhtml raw=1 status', xhtmlSource.status, 200);
    check.includes('archive xhtml raw=1 source page', xhtmlSource.text, 'class="source-wrap"');
    check.includes('archive xhtml source preview points to archive path', xhtmlSource.text, 'href="/sample.epub/OEBPS/chapter1.xhtml"');
    const epubDir = await fetchText(`${server.url}/sample.epub/OEBPS/`);
    check.includes('archive dir xhtml source entry', epubDir.text, 'href="/sample.epub/OEBPS/chapter1.xhtml?raw=1"');
    // #217: `.xhtml` / `.xht` inside archives follow the same HTML rules and
    // `.mf` stays a source-only text file.
    const xhtmlZipRoot = await fetchText(`${server.url}/xhtml.zip/`);
    check.eq('xhtml archive virtual root', xhtmlZipRoot.status, 200);
    check.includes('xhtml archive lists xhtml', xhtmlZipRoot.text, 'page.xhtml');
    check.includes('xhtml archive xhtml source entry', xhtmlZipRoot.text, 'href="/xhtml.zip/page.xhtml?raw=1"');
    check.includes('xhtml archive xht source entry', xhtmlZipRoot.text, 'href="/xhtml.zip/page.xht?raw=1"');
    check.excludes('xhtml archive mf has no source entry', xhtmlZipRoot.text, 'manifest.mf?raw=1');
    for (const [name, needle] of [['page.xhtml', 'xhtmlzipneedle'], ['page.xht', 'xhtzipneedle']]) {
      const rawXhtml = await fetch(`${server.url}/xhtml.zip/${name}`);
      const rawXhtmlText = await rawXhtml.text();
      check.eq(`archive trusted ${name} raw status`, rawXhtml.status, 200);
      check.eq(`archive trusted ${name} xhtml mime`, rawXhtml.headers.get('content-type'), 'application/xhtml+xml');
      check.eq(`archive trusted ${name} has no CSP`, rawXhtml.headers.get('content-security-policy'), null);
      check.includes(`archive trusted ${name} raw content`, rawXhtmlText, needle);
      check.excludes(`archive trusted ${name} is not source shell`, rawXhtmlText, 'class="source-wrap"');
      const rawSource = await fetchText(`${server.url}/xhtml.zip/${name}?raw=1`);
      check.includes(`archive ${name} raw=1 source page`, rawSource.text, 'class="source-wrap"');
      check.includes(`archive ${name} source preview points to archive path`, rawSource.text, `href="/xhtml.zip/${name}"`);
    }
    const archiveMf = await fetchText(`${server.url}/xhtml.zip/manifest.mf`);
    check.includes('archive mf stays source page', archiveMf.text, 'class="source-wrap"');
    check.includes('archive mf source content', archiveMf.text, 'Manifest-Version');
    check.excludes('archive mf has no preview action', archiveMf.text, '>预览<');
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
    check.includes('multi-disk error names the limitation', multiDisk.text, '暂不支持分卷压缩包');
    check.includes('multi-disk error tells the reader what to do', multiDisk.text, '合并为一个完整压缩包');
    check.excludes('multi-disk error hides raw decoder text', multiDisk.text, 'Multi-disk ZIP files are not supported');
    check.excludes('multi-disk error is not reported as wrong password', multiDisk.text, '密码不正确');
    check.excludes('multi-disk error shows no password prompt', multiDisk.text, 'archive-unlock-dialog');
    const multiUnlock = await unlockArchive(server.url, 'encrypted-multidisk.zip/', 'aes-pass');
    check.eq('multi-disk unlock reports a format error', multiUnlock.status, 400);
    check.eq('multi-disk unlock uses the error envelope', multiUnlock.json?.status, 'error');
    check.includes('multi-disk unlock message names the limitation', multiUnlock.json?.message || '', '多个分卷组成');
    const corruptEnc = await fetchText(`${server.url}/encrypted-corrupt.zip/`);
    check.eq('corrupt encrypted zip is rejected', corruptEnc.status, 400);
    check.includes('corrupt encrypted zip reports a classified corrupt error', corruptEnc.text, '压缩包已损坏或不完整');
    check.excludes('corrupt encrypted zip hides raw decoder text', corruptEnc.text, 'ZIP 格式错误');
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
    check.includes('high-dict xz rejected', highDict.text, '压缩包超出资源限制');
    check.excludes('high-dict xz hides raw memory error', highDict.text, 'mem_limit');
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
    check.includes('nested layer notice names configured depth', richInner.text, '已达到压缩包最大嵌套层数（2 层）');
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
    check.includes('nested budget error explains limit', nestedBudget.text, '压缩包超出资源限制');
    check.includes('nested budget error keeps the concrete size', nestedBudget.text, '压缩包单个条目超过 100 MB 上限');
    check.includes('413 error page offers 返回上一页', nestedBudget.text, 'data-history-back');
    check.includes('413 error page keeps the 返回首页 entry', nestedBudget.text, '返回首页');
    const nestedEvil = await fetchText(`${server.url}/evil-nested.zip/inner-evil.zip/`);
    check.eq('nested traversal archive rejected', nestedEvil.status, 400);
    check.includes('nested traversal error explains escape', nestedEvil.text, '越界路径');
    // #216: Trusted && !safe follows archive symlinks (relative, absolute and
    // host paths) and in-archive hard links; devices/FIFOs/sockets stay skipped
    // and the notice spells out the Trust security cost.
    const nestedLinks = await fetchText(`${server.url}/nested-links.zip/inner-links.zip/`);
    check.eq('trusted nested links archive still previews', nestedLinks.status, 200);
    check.includes('trusted nested links notice aggregates followed symlinks', nestedLinks.text, '已在信任模式下处理 2 个链接文件：2 个链接可能指向压缩包以外的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted nested links skip notice counts only special', nestedLinks.text, '已跳过 1 个无法处理的文件（特殊文件 1）；其余内容可正常预览。');
    const nestedOuterLink = await fetchText(`${server.url}/nested-links.zip/outer-link`);
    check.eq('trusted nested outer symlink followed', nestedOuterLink.status, 200);
    check.includes('trusted nested outer symlink reads host target', nestedOuterLink.text, 'root:');
    const nestedInnerLeak = await fetchText(`${server.url}/nested-links.zip/inner-links.zip/leak`);
    check.eq('trusted nested inner symlink followed', nestedInnerLeak.status, 200);
    check.includes('trusted nested inner symlink reads host target', nestedInnerLeak.text, 'root:');
    const nestedLinksOk = await fetchText(`${server.url}/nested-links.zip/inner-links.zip/ok.md`);
    check.includes('trusted nested links archive keeps normal entry', nestedLinksOk.text, 'Safe inner entry');
    const nestedPipe = await fetchText(`${server.url}/nested-links.zip/inner-links.zip/pipe`);
    check.eq('trusted nested links still skips FIFO', nestedPipe.status, 404);

    // Existing link fixtures: trusted roots follow every symlink and hard link
    // and only report devices/FIFOs as skipped.
    const trustedTar = await fetchText(`${server.url}/links.tar.gz/`);
    check.eq('trusted tar links archive previews', trustedTar.status, 200);
    check.includes('trusted tar follows symlink and hardlink notice', trustedTar.text, '已在信任模式下处理 2 个链接文件：1 个链接可能指向压缩包以外的文件；1 个链接只指向压缩包内已有的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted tar notice explains host-path cost', trustedTar.text, '1 个链接可能指向压缩包以外的文件');
    check.includes('trusted tar skip notice counts devices only', trustedTar.text, '已跳过 3 个无法处理的文件（特殊文件 3）；其余内容可正常预览。');
    check.includes('trusted tar lists symlink row', trustedTar.text, 'href="/links.tar.gz/link-sym"');
    check.includes('trusted tar lists hardlink row', trustedTar.text, 'href="/links.tar.gz/link-hard"');
    const trustedTarSym = await fetchText(`${server.url}/links.tar.gz/link-sym`);
    check.eq('trusted tar absolute symlink followed', trustedTarSym.status, 200);
    check.includes('trusted tar absolute symlink reads host target', trustedTarSym.text, 'root:');
    const trustedTarHard = await fetchText(`${server.url}/links.tar.gz/link-hard`);
    check.eq('trusted tar hardlink readable', trustedTarHard.status, 200);
    check.includes('trusted tar hardlink shares target content', trustedTarHard.text, 'Safe entry');
    for (const skipped of ['pipe', 'dev-null', 'block-dev']) {
      const res = await fetchText(`${server.url}/links.tar.gz/${skipped}`);
      check.eq(`trusted tar still skips ${skipped}`, res.status, 404);
    }
    const trustedZip = await fetchText(`${server.url}/links.zip/`);
    check.includes('trusted zip counts followed symlink', trustedZip.text, '已在信任模式下处理 1 个链接文件：1 个链接可能指向压缩包以外的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted zip skip notice counts devices only', trustedZip.text, '已跳过 3 个无法处理的文件（特殊文件 3）；其余内容可正常预览。');
    const trustedZipSym = await fetchText(`${server.url}/links.zip/link-sym`);
    check.eq('trusted zip symlink followed', trustedZipSym.status, 200);
    check.includes('trusted zip symlink reads host target', trustedZipSym.text, 'root:');
    const trustedSeven = await fetchText(`${server.url}/links.7z/`);
    check.includes('trusted 7z counts followed symlink', trustedSeven.text, '已在信任模式下处理 1 个链接文件：1 个链接可能指向压缩包以外的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted 7z skip notice counts FIFO only', trustedSeven.text, '已跳过 1 个无法处理的文件（特殊文件 1）；其余内容可正常预览。');
    const trustedSevenLeak = await fetchText(`${server.url}/links.7z/leak`);
    check.eq('trusted 7z symlink followed', trustedSevenLeak.status, 200);
    check.includes('trusted 7z symlink reads host target', trustedSevenLeak.text, 'root:');

    // New trusted-links fixtures: relative in-archive symlinks, directory
    // symlinks, in-archive hard links, missing hardlinks and special entries.
    const trustedLinksTar = await fetchText(`${server.url}/trusted-links.tar.gz/`);
    check.eq('trusted-links tar previews', trustedLinksTar.status, 200);
    check.includes('trusted-links tar followed counts', trustedLinksTar.text, '已在信任模式下处理 5 个链接文件：4 个链接可能指向压缩包以外的文件；1 个链接只指向压缩包内已有的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted-links tar skipped counts', trustedLinksTar.text, '已跳过 4 个无法处理的文件（链接文件 1、特殊文件 3）；其余内容可正常预览。');
    check.includes('trusted-links tar lists alias symlink', trustedLinksTar.text, 'href="/trusted-links.tar.gz/alias.md"');
    check.includes('trusted-links tar lists hardlink', trustedLinksTar.text, 'href="/trusted-links.tar.gz/hard-copy.md"');
    const trustedLinksTarDocs = await fetchText(`${server.url}/trusted-links.tar.gz/docs/`);
    check.includes('trusted-links tar docs list directory symlink', trustedLinksTarDocs.text, 'href="/trusted-links.tar.gz/docs/sub-link/"');
    const tarAlias = await fetchText(`${server.url}/trusted-links.tar.gz/alias.md`);
    check.eq('trusted tar relative symlink status', tarAlias.status, 200);
    check.includes('trusted tar relative symlink renders markdown', tarAlias.text, '<article');
    check.includes('trusted tar relative symlink content', tarAlias.text, 'Safe entry');
    const tarRel = await fetchText(`${server.url}/trusted-links.tar.gz/docs/rel.md`);
    check.eq('trusted tar sibling-relative symlink status', tarRel.status, 200);
    check.includes('trusted tar sibling-relative symlink content', tarRel.text, 'Safe entry');
    const tarSubLink = await fetchText(`${server.url}/trusted-links.tar.gz/docs/sub-link/`);
    check.eq('trusted tar directory symlink lists target', tarSubLink.status, 200);
    check.includes('trusted tar directory symlink lists x.md', tarSubLink.text, 'href="/trusted-links.tar.gz/docs/sub-link/x.md"');
    const tarSubEntry = await fetchText(`${server.url}/trusted-links.tar.gz/docs/sub-link/x.md`);
    check.eq('trusted tar directory symlink entry readable', tarSubEntry.status, 200);
    check.includes('trusted tar directory symlink entry content', tarSubEntry.text, 'Sub entry');
    const tarHard = await fetchText(`${server.url}/trusted-links.tar.gz/hard-copy.md`);
    check.eq('trusted tar in-archive hardlink status', tarHard.status, 200);
    check.includes('trusted tar in-archive hardlink content', tarHard.text, 'Safe entry');
    const tarHost = await fetchText(`${server.url}/trusted-links.tar.gz/host-link`);
    check.eq('trusted tar host symlink status', tarHost.status, 200);
    check.includes('trusted tar host symlink reads host target', tarHost.text, 'root:');
    for (const absent of ['missing-hard', 'pipe', 'dev-null', 'block-dev']) {
      const res = await fetchText(`${server.url}/trusted-links.tar.gz/${absent}`);
      check.eq(`trusted tar ${absent} not materialized`, res.status, 404);
    }
    const trustedLinksZip = await fetchText(`${server.url}/trusted-links.zip/`);
    check.eq('trusted-links zip previews', trustedLinksZip.status, 200);
    check.includes('trusted-links zip followed counts', trustedLinksZip.text, '已在信任模式下处理 3 个链接文件：3 个链接可能指向压缩包以外的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted-links zip skipped counts', trustedLinksZip.text, '已跳过 4 个无法处理的文件（特殊文件 4）；其余内容可正常预览。');
    const zipAlias = await fetchText(`${server.url}/trusted-links.zip/alias.md`);
    check.eq('trusted zip relative symlink status', zipAlias.status, 200);
    check.includes('trusted zip relative symlink content', zipAlias.text, 'Safe entry');
    const zipSubLink = await fetchText(`${server.url}/trusted-links.zip/docs/sub-link/`);
    check.eq('trusted zip directory symlink lists target', zipSubLink.status, 200);
    check.includes('trusted zip directory symlink lists x.md', zipSubLink.text, 'href="/trusted-links.zip/docs/sub-link/x.md"');
    const zipHost = await fetchText(`${server.url}/trusted-links.zip/host-link`);
    check.eq('trusted zip host symlink status', zipHost.status, 200);
    check.includes('trusted zip host symlink reads host target', zipHost.text, 'root:');
    for (const absent of ['pipe', 'dev-null', 'block-dev', 'socket']) {
      const res = await fetchText(`${server.url}/trusted-links.zip/${absent}`);
      check.eq(`trusted zip ${absent} not materialized`, res.status, 404);
    }
    const trustedLinksSeven = await fetchText(`${server.url}/trusted-links.7z/`);
    check.eq('trusted-links 7z previews', trustedLinksSeven.status, 200);
    check.includes('trusted-links 7z followed counts', trustedLinksSeven.text, '已在信任模式下处理 3 个链接文件：3 个链接可能指向压缩包以外的文件。请只信任来源可靠的压缩包。');
    check.includes('trusted-links 7z skipped counts', trustedLinksSeven.text, '已跳过 1 个无法处理的文件（特殊文件 1）；其余内容可正常预览。');
    const sevenAlias = await fetchText(`${server.url}/trusted-links.7z/alias.md`);
    check.eq('trusted 7z relative symlink status', sevenAlias.status, 200);
    check.includes('trusted 7z relative symlink content', sevenAlias.text, 'Safe entry');
    const sevenSubLink = await fetchText(`${server.url}/trusted-links.7z/docs/sub-link/`);
    check.eq('trusted 7z directory symlink lists target', sevenSubLink.status, 200);
    check.includes('trusted 7z directory symlink lists x.md', sevenSubLink.text, 'href="/trusted-links.7z/docs/sub-link/x.md"');
    const sevenHost = await fetchText(`${server.url}/trusted-links.7z/host-link`);
    check.eq('trusted 7z host symlink status', sevenHost.status, 200);
    check.includes('trusted 7z host symlink reads host target', sevenHost.text, 'root:');
    const sevenPipe = await fetchText(`${server.url}/trusted-links.7z/pipe`);
    check.eq('trusted 7z FIFO not materialized', sevenPipe.status, 404);

    const cleanArchive = await fetchText(`${server.url}/sample.zip/`);
    check.excludes('clean archive has no skipped-entry notice', cleanArchive.text, 'archive-notice');
    check.excludes('clean archive renders no notice marker', cleanArchive.text, 'archive-notices');
    check.eq(
      'archive header shows the archive size and entry count',
      cleanArchive.text.includes('1.1 KB') && cleanArchive.text.includes('5 个条目'),
      true,
    );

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
    // #223: an empty virtual folder reuses the shared direction A empty state
    // (deep: virtual parent + home), with no archive-specific extra button.
    const emptyArchive = await fetchText(`${server.url}/folders.zip/empty/`);
    check.eq('archive empty folder renders the shared empty state', emptyArchive.status, 200);
    check.includes('archive empty folder uses the direction A layout', emptyArchive.text, 'class="empty-state empty-a"');
    check.includes('archive empty folder is a deep empty state', emptyArchive.text, 'data-empty-state="deep"');
    check.includes('archive empty folder keeps the dedicated icon', emptyArchive.text, '<div class="empty-icon" aria-hidden="true">');
    check.includes('archive empty folder uses formal copy', emptyArchive.text, '<h1 id="empty-title">此目录为空</h1>');
    check.includes('archive empty folder primary action returns to the virtual parent', emptyArchive.text, 'href="/folders.zip/" data-empty-action="parent"');
    check.includes('archive empty folder offers a home action from deep directories', emptyArchive.text, 'data-empty-action="home"');
    check.excludes('archive empty folder does not expose internal filter rules', emptyArchive.text, '隐藏或跳过');
    check.excludes('archive empty folder is not called root', emptyArchive.text, 'data-empty-root');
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

    // #216 browser: trusted link rows are ordinary entries; a relative
    // symlink renders its markdown target and the directory symlink navigates
    // in place with the virtual URL prefix preserved.
    await page.goto(`${server.url}/trusted-links.tar.gz/`);
    const trustedLinkRows = await page.evaluate(`({
      alias: !!document.querySelector('a.nm[href="/trusted-links.tar.gz/alias.md"]'),
      hard: !!document.querySelector('a.nm[href="/trusted-links.tar.gz/hard-copy.md"]'),
      notice: document.querySelector('.archive-link-notice')?.textContent || '',
    })`);
    check.eq(
      'browser trusted archive exposes followed link rows',
      trustedLinkRows.alias && trustedLinkRows.hard,
      true,
    );
    check.includes('browser trusted archive shows the outside-package link notice', trustedLinkRows.notice, '压缩包以外的文件');
    const noticeShape = await page.evaluate(`(() => {
      const details = document.querySelector('.archive-notices');
      const trigger = details?.querySelector('.archive-notices-trigger');
      const panel = details?.querySelector('.archive-notices-panel');
      const head = document.querySelector('.island-head');
      const list = document.querySelector('.dir-list');
      if (!details || !trigger || !panel || !head || !list) return null;
      const t = trigger.getBoundingClientRect();
      const h = head.getBoundingClientRect();
      const visibleControls = [...head.querySelectorAll('a, button, .island-meta-item')]
        .filter((element) => !details.contains(element))
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
        });
      return {
        titles: Array.from(panel.querySelectorAll('.archive-notice-title')).map((el) => el.textContent),
        itemCount: panel.querySelectorAll('.archive-notice').length,
        count: details.querySelector('.archive-notices-count')?.textContent || '',
        absolute: getComputedStyle(details).position === 'absolute',
        inHead: details.parentElement === head,
        topRight: t.right <= h.right && t.top >= h.top && t.bottom <= h.bottom && t.left >= h.left + h.width / 2,
        panelHidden: getComputedStyle(panel).visibility === 'hidden',
        belowHead: list.getBoundingClientRect().top >= h.bottom - 1,
        noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        hasVisibleControls: visibleControls.length > 0,
        noOverlap: visibleControls.every((element) => {
          const r = element.getBoundingClientRect();
          return r.right <= t.left || r.left >= t.right || r.bottom <= t.top || r.top >= t.bottom;
        }),
      };
    })()`);
    check.eq('archive notices merge into one top-right marker', [noticeShape?.absolute, noticeShape?.inHead, noticeShape?.topRight, noticeShape?.noOverflow], [true, true, true, true]);
    check.eq('archive notice bubble lists both notice kinds', noticeShape?.titles, ['已跳过部分条目', '链接文件已按信任模式处理']);
    check.eq('archive notice marker count matches the merged items', [noticeShape?.itemCount, noticeShape?.count], [2, '2']);
    check.eq('archive notice bubble starts closed', noticeShape?.panelHidden, true);
    check.eq('archive notice marker does not push the directory header', noticeShape?.belowHead, true);
    check.eq('archive notice marker does not overlap visible header controls', [noticeShape?.hasVisibleControls, noticeShape?.noOverlap], [true, true]);
    const noticePoint = await page.evaluate(`(() => {
      const rect = document.querySelector('.archive-notices-trigger').getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: noticePoint.x, y: noticePoint.y });
    await sleep(200);
    check.eq('archive notice bubble opens on hover', await page.evaluate(`(() => { const panel = document.querySelector('.archive-notices-panel'); const style = getComputedStyle(panel); return style.visibility === 'visible' && parseFloat(style.opacity) === 1; })()`), true);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await sleep(220);
    check.eq('archive notice bubble closes after hover leaves', await page.evaluate(`getComputedStyle(document.querySelector('.archive-notices-panel')).visibility === 'hidden'`), true);
    await page.evaluate(`document.querySelector('.archive-notices-trigger').focus()`);
    await sleep(150);
    check.eq('archive notice bubble opens on keyboard focus', await page.evaluate(`getComputedStyle(document.querySelector('.archive-notices-panel')).visibility === 'visible'`), true);
    await page.evaluate(`document.querySelector('.archive-notices-trigger').blur(); document.querySelector('.archive-notices-trigger').click()`);
    check.eq('archive notice bubble opens on touch-style click', await page.evaluate(`document.querySelector('.archive-notices').open === true && getComputedStyle(document.querySelector('.archive-notices-panel')).visibility === 'visible'`), true);
    await page.goto(`${server.url}/trusted-links.tar.gz/docs/`);
    check.eq(
      'browser trusted archive exposes directory symlink row',
      await page.evaluate(`!!document.querySelector('a.nm[href="/trusted-links.tar.gz/docs/sub-link/"]')`),
      true,
    );
    await page.goto(`${server.url}/trusted-links.tar.gz/alias.md`);
    check.includes('browser trusted relative symlink renders markdown', await page.html(), '<article');
    await page.goto(`${server.url}/trusted-links.tar.gz/docs/sub-link/`);
    check.includes(
      'browser trusted directory symlink lists target entries',
      await page.html(),
      'href="/trusted-links.tar.gz/docs/sub-link/x.md"',
    );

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
        card.querySelector('.loading-stage[data-scene="generic"] .scene') !== null &&
        card.querySelector('.sc-zip') === null &&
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

    // A failed prepare reuses the same card: static error icon, error-tone
    // title, same geometry and a "关闭" action instead of a new dialog.
    await page.evaluate(`(() => {
      window.fetch = () => Promise.resolve({
        ok: false,
        status: 500,
        json: async () => ({ error: '压缩失败，请稍后重试' }),
      });
      document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    check.eq('archive folder zip failure keeps the unified card in error tone', await page.waitFor(`(() => {
      const overlay = document.querySelector('.loading-overlay');
      const stage = overlay?.querySelector('.loading-stage');
      const card = overlay?.querySelector('.loading-card');
      return !!overlay && overlay.dataset.tone === 'error' && overlay.dataset.dock !== 'bottom' &&
        stage?.dataset.scene === 'error' && !!stage.querySelector('.icon[data-icon="error"]') &&
        stage.querySelector('.scene') === null &&
        overlay.querySelector('.loading-message')?.textContent.includes('压缩失败') &&
        overlay.querySelector('.loading-cancel')?.textContent === '关闭';
    })()`, 2000), true);
    await new Promise((r) => setTimeout(r, 250));
    check.eq('archive folder zip error stays until dismissed', await page.evaluate(`document.querySelector('.loading-overlay')?.dataset.tone === 'error'`), true);
    await page.evaluate(`document.querySelector('.loading-cancel').click()`);
    check.eq('archive folder zip error closes from its button', await page.waitFor(`document.querySelector('.loading-overlay') === null`, 2000), true);
    await page.evaluate(`document.querySelector('a[data-zip]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`);
    check.eq('archive folder zip second failure shows the error card', await page.waitFor(`document.querySelector('.loading-overlay')?.dataset.tone === 'error' && document.querySelector('.loading-cancel')?.textContent === '关闭'`, 2000), true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    check.eq('archive folder zip error dismisses with Escape through the layer stack', await page.waitFor(`document.querySelector('.loading-overlay') === null`, 2000), true);

    // #223: archive virtual empty folder: same server-rendered component,
    // centered icon, parent link back to /folders.zip/ and home link.
    await page.goto(`${server.url}/folders.zip/empty/`);
    check.eq('archive empty folder renders the redesigned empty state in Chrome', await page.evaluate(`(() => {
      const el = document.querySelector('.empty-state');
      const circle = el?.querySelector('.empty-icon');
      const glyph = circle?.querySelector('.icon');
      if (!el || !circle || !glyph) return false;
      const c = circle.getBoundingClientRect();
      const g = glyph.getBoundingClientRect();
      return el.dataset.emptyState === 'deep' && el.dataset.emptyKind === 'empty' &&
        el.querySelector('h1')?.textContent === '此目录为空' &&
        el.querySelector('.empty-desc')?.textContent === '暂无文件或子目录。' &&
        glyph.dataset.icon === 'folder' &&
        Math.abs((c.left + c.width / 2) - (g.left + g.width / 2)) <= 0.5 &&
        Math.abs((c.top + c.height / 2) - (g.top + g.height / 2)) <= 0.5 &&
        document.querySelector('[data-empty-action="parent"]')?.getAttribute('href') === '/folders.zip/' &&
        document.querySelector('[data-empty-action="home"]')?.getAttribute('href') === '/' &&
        !document.querySelector('.dir-list');
    })()`), true);
    await page.evaluate(`document.querySelector('[data-empty-action="parent"]').click()`);
    check.eq('archive empty folder parent action returns to the virtual parent', await page.waitFor(`location.pathname === '/folders.zip/' && document.readyState === 'complete' && document.querySelector('.dir-row[data-kind="dir"]') !== null`, 5000), true);

    // #209: archive entry and nested-folder navigation show "正在解压…" after
    // the anti-flash delay; leaving the archive returns to "正在加载…".
    const navPage = await browser.openPage();
    await navPage.setViewport(1440, 900);
    // 显式声明无减弱动效：部分 macOS runner 的系统设置会让 headless Chrome 默认报告 reduce，
    // 导致场景动画名断言失败（产品应正确显示静态代表帧）。
    await navPage.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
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
      check.eq('archive entry shows the unified 正在解压 loading card with the extract scene', Boolean(navShow && navShow.text.includes('正在解压') && navShow.role === 'status' && navShow.stage && navShow.scene === 'extract' && navShow.sceneAnimations.includes('ex-item')), true, JSON.stringify(navShow && { scene: navShow.scene, animations: navShow.sceneAnimations }));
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
      check.eq('nested archive directory entry shows the 正在解压 loading card', Boolean(navShow && navShow.text.includes('正在解压') && navShow.scene === 'extract'), true);

      await navPage.goto(`${server.url}/sample.zip/`);
      await installLoadingRecorder(navPage);
      await setNetworkLatency(navPage, 900);
      await navPage.evaluate(`sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now()))); document.querySelector('.crumbs a[href="/"]')?.click();`);
      check.eq('leaving the archive lands on the real root', await navPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 9000), true);
      await setNetworkLatency(navPage, 0);
      navLog = await readLoadingEvents(navPage);
      navShow = showsOf(navLog)[0] || null;
      check.eq('leaving an archive uses the generic 正在加载 fallback, not the extract scene', Boolean(navShow && navShow.text.includes('正在加载') && !navShow.text.includes('正在解压') && navShow.scene === 'generic'), true);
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
      const untrustedZip = await fetchText(`${untrusted.url}/folders.zip/docs/?download=zip`);
      check.eq('untrusted archive folder zip forbidden', untrustedZip.status, 403);
      check.includes('403 error page offers 返回上一页', untrustedZip.text, 'data-history-back');
      check.includes('403 error page keeps the 返回首页 entry', untrustedZip.text, '返回首页');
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
      for (const [name, needle] of [['page.xhtml', 'xhtmlzipneedle'], ['page.xht', 'xhtzipneedle']]) {
        const untrustedXhtml = await fetch(`${untrusted.url}/xhtml.zip/${name}`, { redirect: 'manual' });
        check.eq(`untrusted archive ${name} redirects to second origin`, untrustedXhtml.status, 302);
        const xhtmlLocation = untrustedXhtml.headers.get('location') || '';
        check.includes(`untrusted archive ${name} second-origin location keeps archive path`, xhtmlLocation, `/xhtml.zip/${name}`);
        const untrustedXhtmlRaw = await fetchText(xhtmlLocation);
        check.eq(`untrusted archive ${name} second origin raw status`, untrustedXhtmlRaw.status, 200);
        check.eq(`untrusted archive ${name} second origin xhtml mime`, untrustedXhtmlRaw.headers.get('content-type'), 'application/xhtml+xml');
        check.eq(`untrusted archive ${name} second origin has no CSP`, untrustedXhtmlRaw.headers.get('content-security-policy'), null);
        check.includes(`untrusted archive ${name} second origin raw content`, untrustedXhtmlRaw.text, needle);
      }
      const untrustedNestedZip = await fetch(`${untrusted.url}/nested.zip/inner.zip/docs/?download=zip`, { redirect: 'manual' });
      check.eq('untrusted nested folder zip forbidden', untrustedNestedZip.status, 403);
      // #216: untrusted roots keep the pre-existing safe skip for every link
      // and special entry, never materialize them and keep the old notice.
      for (const [name, notice, skippedPaths] of [
        [
          'links.tar.gz',
          '已跳过 5 个无法处理的文件（链接文件 2、特殊文件 3）；其余内容可正常预览。',
          ['link-sym', 'link-hard', 'pipe', 'dev-null', 'block-dev'],
        ],
        [
          'links.zip',
          '已跳过 4 个无法处理的文件（链接文件 1、特殊文件 3）；其余内容可正常预览。',
          ['link-sym', 'pipe', 'dev-null', 'block-dev'],
        ],
        [
          'links.7z',
          '已跳过 2 个无法处理的文件（链接文件 1、特殊文件 1）；其余内容可正常预览。',
          ['leak', 'pipe'],
        ],
      ]) {
        const rootPage = await fetchText(`${untrusted.url}/${name}/`);
        check.eq(`untrusted ${name} with links/devices still previews`, rootPage.status, 200);
        check.includes(`untrusted ${name} shows skipped-entry notice`, rootPage.text, notice);
        check.includes(`untrusted ${name} notice uses archive-notice`, rootPage.text, 'class="archive-notice"');
        check.excludes(`untrusted ${name} has no trust link notice`, rootPage.text, '链接文件已按信任模式处理');
        check.includes(
          `untrusted ${name} keeps normal directory row`,
          rootPage.text,
          `href="/${name}/docs/"`,
        );
        const ok = await fetchText(`${untrusted.url}/${name}/docs/ok.md`);
        check.eq(`untrusted ${name} normal entry readable`, ok.status, 200);
        check.includes(`untrusted ${name} normal entry uses trust interstitial`, ok.text, '仍要打开');
        const note = await fetchText(`${untrusted.url}/${name}/docs/note.txt`);
        check.eq(`untrusted ${name} normal text entry readable`, note.status, 200);
        for (const skipped of skippedPaths) {
          const res = await fetchText(`${untrusted.url}/${name}/${skipped}`);
          check.eq(`untrusted ${name} ${skipped} not extracted`, res.status, 404);
        }
      }
      const nestedNotice = await fetchText(`${untrusted.url}/links.tar.gz/docs/`);
      check.includes(
        'untrusted archive nested directory repeats skipped-entry notice',
        nestedNotice.text,
        '已跳过 5 个无法处理的文件',
      );
      const untrustedNestedLinks = await fetchText(`${untrusted.url}/nested-links.zip/inner-links.zip/`);
      check.eq('untrusted nested links archive still previews', untrustedNestedLinks.status, 200);
      check.includes('untrusted nested links notice aggregates layers', untrustedNestedLinks.text, '已跳过 3 个无法处理的文件（链接文件 2、特殊文件 1）；其余内容可正常预览。');
      for (const skipped of ['/nested-links.zip/outer-link', '/nested-links.zip/inner-links.zip/leak', '/nested-links.zip/inner-links.zip/pipe']) {
        const res = await fetchText(`${untrusted.url}${skipped}`);
        check.eq(`untrusted nested skipped entry not extracted ${skipped}`, res.status, 404);
      }
      const untrustedLinksTar = await fetchText(`${untrusted.url}/trusted-links.tar.gz/`);
      check.eq('untrusted trusted-links tar previews', untrustedLinksTar.status, 200);
      check.includes('untrusted trusted-links tar keeps all links skipped', untrustedLinksTar.text, '已跳过 9 个无法处理的文件（链接文件 6、特殊文件 3）；其余内容可正常预览。');
      check.excludes('untrusted trusted-links tar has no trust link notice', untrustedLinksTar.text, '链接文件已按信任模式处理');
      for (const absent of ['alias.md', 'docs/rel.md', 'docs/sub-link', 'hard-copy.md', 'host-link']) {
        const res = await fetchText(`${untrusted.url}/trusted-links.tar.gz/${absent}`);
        check.eq(`untrusted trusted-links tar ${absent} not extracted`, res.status, 404);
      }
      const untrustedLinksZip = await fetchText(`${untrusted.url}/trusted-links.zip/`);
      check.includes('untrusted trusted-links zip keeps all links skipped', untrustedLinksZip.text, '已跳过 7 个无法处理的文件（链接文件 3、特殊文件 4）；其余内容可正常预览。');
      for (const absent of ['alias.md', 'docs/sub-link', 'host-link', 'socket']) {
        const res = await fetchText(`${untrusted.url}/trusted-links.zip/${absent}`);
        check.eq(`untrusted trusted-links zip ${absent} not extracted`, res.status, 404);
      }
      const untrustedLinksSeven = await fetchText(`${untrusted.url}/trusted-links.7z/`);
      check.includes('untrusted trusted-links 7z keeps all links skipped', untrustedLinksSeven.text, '已跳过 4 个无法处理的文件（链接文件 3、特殊文件 1）；其余内容可正常预览。');
      for (const absent of ['alias.md', 'docs/sub-link', 'host-link', 'pipe']) {
        const res = await fetchText(`${untrusted.url}/trusted-links.7z/${absent}`);
        check.eq(`untrusted trusted-links 7z ${absent} not extracted`, res.status, 404);
      }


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
      for (const uri of ['/nested.zip/', '/nested.zip/inner.zip', '/nested.zip/inner.zip/note.md', '/trusted-links.tar.gz/', '/trusted-links.zip/alias.md', '/trusted-links.7z/']) {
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
      archive_max_depth: '6', action: 'save',
    }));
    check.eq('settings rejects out-of-range archive depth', invalidDepth.status, 400);
    const invalidDepthHtml = await invalidDepth.text();
    check.includes('settings archive depth range error', invalidDepthHtml, '压缩包最大嵌套深度必须是 1–5 的整数');
    const retryHtml = await readSettingsPage(server, settingsSession.cookie);
    const validDepth = await postSettings(server, settingsSession.cookie, settingsFormValues(retryHtml, {
      archive_max_depth: '3', action: 'save',
    }));
    check.eq('settings saves archive depth', validDepth.status, 303);
    const savedDepthHtml = await readSettingsPage(server, settingsSession.cookie);
    check.eq('settings page reflects saved archive depth', settingsField(savedDepthHtml, 'archive_max_depth'), '3');

    // #208: --archive-max-depth range and lazy layer entry.
    const badDepth = spawnSync(server.binary, ['run', 'bad-depth', '--root', join(FIXTURES, 'archives/root'), '--archive-max-depth', '6'], {
      env: { ...process.env, MIRADOR_CONFIG_DIR: server.configDir },
      encoding: 'utf8', timeout: 5000,
    });
    check.eq('archive max depth CLI rejects out of range', badDepth.status !== 0, true);
    check.includes('archive max depth CLI explains the range error', `${badDepth.stderr}${badDepth.stdout}`, '--archive-max-depth');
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
          check.includes('archive-max-depth 1 explains limit on outer root', outer.text, '已达到压缩包最大嵌套层数（1 层）');
        }
        if (depth === 3) {
          const deepRoot = await fetchText(`${deeper.url}/nested.zip/inner.zip/deep.zip/`);
          check.eq('archive-max-depth 3 enters third layer', deepRoot.status, 200);
          check.includes('archive-max-depth 3 lists deep entries', deepRoot.text, 'deeper.zip');
          check.includes('archive-max-depth 3 explains boundary', deepRoot.text, '已达到压缩包最大嵌套层数（3 层）');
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

    // #219: 从真实目录进入压缩包/嵌套压缩包/包内条目，或从包内返回父虚拟目录时，
    // 浏览器返回与面包屑返回都要恢复滚动位置并短暂高亮原行。来源记录以 pathname
    // 为键：真实目录与虚拟目录（以及各嵌套层）互不覆盖。
    const returnPage = await browser.openPage();
    try {
      await returnPage.setViewport(1440, 620);
      const clearReturn = () => returnPage.evaluate(`sessionStorage.removeItem('mirador:dir-return')`);
      const storedReturn = () => returnPage.evaluate(`(() => { try { return JSON.parse(sessionStorage.getItem('mirador:dir-return') || '[]'); } catch { return null; } })()`);
      const rowState = (selector) => returnPage.evaluate(`(() => {
        const row = document.querySelector(${JSON.stringify(selector)});
        const card = document.querySelector('.content-card');
        const rect = row?.getBoundingClientRect();
        return { exists: !!row, ret: !!row && row.classList.contains('is-return'), y: Math.round(card?.scrollTop ?? -1), visible: !!rect && rect.top >= 0 && rect.bottom <= window.innerHeight + 1 };
      })()`);
      const clickRow = (selector) => returnPage.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

      // (a) 长真实目录 → 压缩包 → 浏览器返回：恢复滚动并短暂高亮压缩包行。
      await returnPage.goto(`${server.url}/`);
      await clearReturn();
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      const scrolled = await returnPage.evaluate(`(() => {
        const row = document.querySelector('.dir-row[data-file="sample.zip"]');
        row.scrollIntoView({ block: 'center' });
        return new Promise((resolve) => requestAnimationFrame(() => {
          const card = document.querySelector('.content-card');
          const rect = row.getBoundingClientRect();
          resolve({ y: Math.round(card.scrollTop), max: card.scrollHeight - card.clientHeight, visible: rect.top >= 0 && rect.bottom <= window.innerHeight });
        }));
      })()`);
      check.eq('long archive directory scrolls before the archive row is clicked', scrolled.y > 100 && scrolled.max > 100 && scrolled.visible, true, JSON.stringify(scrolled));
      await clickRow('.dir-row[data-file="sample.zip"] a.nm');
      check.eq('clicking the archive row opens the archive virtual root', await returnPage.waitFor(`location.pathname === '/sample.zip/' && document.readyState === 'complete'`, 6000), true);
      check.eq('the archive virtual root does not consume the real directory record', await returnPage.evaluate(`document.querySelectorAll('.dir-row.is-return').length === 0 && JSON.parse(sessionStorage.getItem('mirador:dir-return') || '[]').some((entry) => entry.dir === '/' && entry.file === 'sample.zip')`), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back returns from the archive to the real directory', await returnPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="sample.zip"]')?.classList.contains('is-return')`, 2000);
      const afterArchiveBack = await rowState('.dir-row[data-file="sample.zip"]');
      check.eq('browser back restores the real directory scroll offset and highlights the archive row', afterArchiveBack.ret && Math.abs(afterArchiveBack.y - scrolled.y) <= 2 && afterArchiveBack.visible, true, JSON.stringify({ scrolled, afterArchiveBack }));
      await new Promise((resolve) => setTimeout(resolve, 2400));
      check.eq('the archive row highlight is temporary', await returnPage.evaluate(`document.querySelectorAll('.dir-row.is-return').length === 0`), true);

      // (b) 真实目录 → 压缩包 → 包内目录 → 面包屑回真实根：记录仍在，定位原行。
      await clearReturn();
      await returnPage.goto(`${server.url}/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      const crumbScroll = await returnPage.evaluate(`(() => {
        const row = document.querySelector('.dir-row[data-file="sample.zip"]');
        row.scrollIntoView({ block: 'center' });
        return new Promise((resolve) => requestAnimationFrame(() => resolve(Math.round(document.querySelector('.content-card').scrollTop))));
      })()`);
      await clickRow('.dir-row[data-file="sample.zip"] a.nm');
      await returnPage.waitFor(`location.pathname === '/sample.zip/' && document.readyState === 'complete'`, 6000);
      await clickRow('.dir-row[data-name="docs"] a.nm');
      check.eq('entering an archive inner directory lands on the virtual path', await returnPage.waitFor(`location.pathname === '/sample.zip/docs/' && document.readyState === 'complete'`, 6000), true);
      const virtualStored = await storedReturn();
      check.eq('real and virtual directories keep separate source records', Array.isArray(virtualStored) && virtualStored.some((entry) => entry.dir === '/' && entry.file === 'sample.zip') && virtualStored.some((entry) => entry.dir === '/sample.zip/' && entry.file === 'docs'), true, JSON.stringify(virtualStored));
      await returnPage.evaluate(`document.querySelector('.crumbs a[href="/"]').click()`);
      check.eq('breadcrumb from inside an archive returns to the real directory', await returnPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="sample.zip"]')?.classList.contains('is-return')`, 2000);
      const afterCrumbReturn = await rowState('.dir-row[data-file="sample.zip"]');
      check.eq('breadcrumb return restores the real directory scroll offset and highlights the archive row', afterCrumbReturn.ret && Math.abs(afterCrumbReturn.y - crumbScroll) <= 2 && afterCrumbReturn.visible, true, JSON.stringify({ crumbScroll, afterCrumbReturn }));

      // (c) 嵌套压缩包：/nested.zip/ → inner.zip → 浏览器返回高亮 inner.zip 行。
      await clearReturn();
      await returnPage.goto(`${server.url}/nested.zip/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      await clickRow('.dir-row[data-file="inner.zip"] a.nm');
      check.eq('nested archive row opens the inner virtual root', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back returns from the nested archive to its outer virtual directory', await returnPage.waitFor(`location.pathname === '/nested.zip/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="inner.zip"]')?.classList.contains('is-return')`, 2000);
      const nestedBack = await rowState('.dir-row[data-file="inner.zip"]');
      check.eq('nested archive return highlights the inner archive row', nestedBack.ret, true, JSON.stringify(nestedBack));

      // (c2) 包内文件：浏览器返回与面包屑都回到父虚拟目录并高亮文件行。
      await clearReturn();
      await returnPage.goto(`${server.url}/nested.zip/inner.zip/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      await clickRow('.dir-row[data-file="note.md"] a.nm');
      check.eq('archive inner markdown opens', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/note.md' && document.readyState === 'complete'`, 6000), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back from an archive file returns to its virtual directory', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="note.md"]')?.classList.contains('is-return')`, 2000);
      check.eq('browser back from an archive file highlights its row', await returnPage.evaluate(`document.querySelector('.dir-row[data-file="note.md"]')?.classList.contains('is-return') === true`), true);
      await clickRow('.dir-row[data-file="note.md"] a.nm');
      await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/note.md' && document.readyState === 'complete'`, 6000);
      await returnPage.evaluate(`(() => { const links = Array.from(document.querySelectorAll('.gap-crumb .crumbs a')); links[links.length - 1].click(); })()`);
      check.eq('archive file breadcrumb returns to the parent virtual directory', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="note.md"]')?.classList.contains('is-return')`, 2000);
      check.eq('archive file breadcrumb highlights the source row', await returnPage.evaluate(`document.querySelector('.dir-row[data-file="note.md"]')?.classList.contains('is-return') === true`), true);

      // (d) 包内目录：浏览器返回父虚拟目录 / 面包屑回包内根都定位原行。
      await clearReturn();
      await returnPage.goto(`${server.url}/nested.zip/inner.zip/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      await clickRow('.dir-row[data-name="docs"] a.nm');
      await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/docs/' && document.readyState === 'complete'`, 6000);
      await clickRow('.dir-row[data-name="sub"] a.nm');
      check.eq('an archive inner folder opens its virtual subdirectory', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/docs/sub/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back returns to the parent virtual directory', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/docs/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-name="sub"]')?.classList.contains('is-return')`, 2000);
      check.eq('browser back to the parent virtual directory highlights the folder row', await returnPage.evaluate(`document.querySelector('.dir-row[data-name="sub"]').classList.contains('is-return')`), true);
      await returnPage.evaluate(`document.querySelector('.crumbs a[href="/nested.zip/inner.zip/"]').click()`);
      check.eq('breadcrumb returns to the parent archive virtual root', await returnPage.waitFor(`location.pathname === '/nested.zip/inner.zip/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-name="docs"]')?.classList.contains('is-return')`, 2000);
      check.eq('breadcrumb back to the archive virtual root highlights the folder row', await returnPage.evaluate(`document.querySelector('.dir-row[data-name="docs"]').classList.contains('is-return')`), true);

      // (e) 真实 /docs/ 与虚拟 /sample.zip/docs/ 同名条目互不串。
      await clearReturn();
      await returnPage.goto(`${server.url}/docs/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      await clickRow('.dir-row[data-file="a.md"] a.nm');
      check.eq('real docs directory file opens', await returnPage.waitFor(`location.pathname === '/docs/a.md' && document.readyState === 'complete'`, 6000), true);
      await returnPage.goto(`${server.url}/sample.zip/docs/`);
      await new Promise((resolve) => setTimeout(resolve, 250));
      check.eq('a real directory record never applies to the same-named virtual directory', await returnPage.evaluate(`document.querySelectorAll('.dir-row.is-return').length === 0 && JSON.parse(sessionStorage.getItem('mirador:dir-return') || '[]').some((entry) => entry.dir === '/docs/' && entry.file === 'a.md')`), true);
      await clickRow('.dir-row[data-file="page.html"] a.nm');
      await returnPage.waitFor(`location.pathname === '/sample.zip/docs/page.html' && document.readyState === 'complete'`, 6000);
      await returnPage.evaluate(`history.back()`);
      check.eq('browser back returns to the virtual docs directory', await returnPage.waitFor(`location.pathname === '/sample.zip/docs/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="page.html"]')?.classList.contains('is-return')`, 2000);
      check.eq('only the virtual directory row is highlighted, not the real directory target', await returnPage.evaluate(`document.querySelectorAll('.dir-row.is-return').length === 1 && document.querySelector('.dir-row.is-return')?.dataset.file === 'page.html' && JSON.parse(sessionStorage.getItem('mirador:dir-return') || '[]').some((entry) => entry.dir === '/docs/' && entry.file === 'a.md')`), true);
      await returnPage.goto(`${server.url}/docs/`);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="a.md"]')?.classList.contains('is-return')`, 2000);
      check.eq('the preserved real directory record applies only when returning to the real directory', await returnPage.evaluate(`document.querySelectorAll('.dir-row.is-return').length === 1 && document.querySelector('.dir-row.is-return')?.dataset.file === 'a.md'`), true);

      // (g) 真实目录 → 压缩包 → 包内目录 → 包内文件 → 连续浏览器返回：逐层定位，
      // 最后回到真实目录仍恢复原滚动并高亮压缩包行。
      await clearReturn();
      await returnPage.goto(`${server.url}/`);
      await returnPage.waitFor(`window.__miradorIslands?.mounted.includes('dirrows')`, 3000);
      const deepScroll = await returnPage.evaluate(`(() => {
        const row = document.querySelector('.dir-row[data-file="sample.zip"]');
        row.scrollIntoView({ block: 'center' });
        return new Promise((resolve) => requestAnimationFrame(() => resolve(Math.round(document.querySelector('.content-card').scrollTop))));
      })()`);
      await clickRow('.dir-row[data-file="sample.zip"] a.nm');
      await returnPage.waitFor(`location.pathname === '/sample.zip/' && document.readyState === 'complete'`, 6000);
      await clickRow('.dir-row[data-name="docs"] a.nm');
      await returnPage.waitFor(`location.pathname === '/sample.zip/docs/' && document.readyState === 'complete'`, 6000);
      await clickRow('.dir-row[data-file="a.md"] a.nm');
      check.eq('deep archive file opens from the virtual directory', await returnPage.waitFor(`location.pathname === '/sample.zip/docs/a.md' && document.readyState === 'complete'`, 6000), true);
      await returnPage.evaluate(`history.back()`);
      await returnPage.waitFor(`location.pathname === '/sample.zip/docs/' && document.readyState === 'complete'`, 6000);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="a.md"]')?.classList.contains('is-return')`, 2000);
      check.eq('first browser back locates the archive file row', await returnPage.evaluate(`document.querySelector('.dir-row[data-file="a.md"]')?.classList.contains('is-return') === true`), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('second browser back returns to the archive virtual root', await returnPage.waitFor(`location.pathname === '/sample.zip/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-name="docs"]')?.classList.contains('is-return')`, 2000);
      check.eq('second browser back highlights the archive folder row', await returnPage.evaluate(`document.querySelector('.dir-row[data-name="docs"]')?.classList.contains('is-return') === true`), true);
      await returnPage.evaluate(`history.back()`);
      check.eq('third browser back returns to the real directory', await returnPage.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 6000), true);
      await returnPage.waitFor(`document.querySelector('.dir-row[data-file="sample.zip"]')?.classList.contains('is-return')`, 2000);
      const deepBack = await rowState('.dir-row[data-file="sample.zip"]');
      check.eq('multi-level browser back restores the real directory scroll and archive row', deepBack.ret && Math.abs(deepBack.y - deepScroll) <= 2, true, JSON.stringify({ deepScroll, deepBack }));
    } finally {
      await returnPage.close();
    }

    // (f) 无 JS：真实目录 → 压缩包 → 面包屑回到目录的原生链接仍可用。
    const noJsReturn = await browser.openPage();
    try {
      await noJsReturn.send('Emulation.setScriptExecutionDisabled', { value: true });
      await noJsReturn.goto(`${server.url}/`);
      check.eq('no-JS directory keeps real archive links', await noJsReturn.evaluate(`!!document.querySelector('.dir-row a.nm[href="/sample.zip"]') && document.documentElement.classList.contains('no-js')`), true);
      await noJsReturn.evaluate(`document.querySelector('.dir-row a.nm[href="/sample.zip"]').click()`);
      check.eq('no-JS archive entry still navigates to the virtual root', await noJsReturn.waitFor(`location.pathname === '/sample.zip/' && document.readyState === 'complete'`, 6000), true);
      await noJsReturn.evaluate(`document.querySelector('.crumbs a[href="/"]').click()`);
      check.eq('no-JS breadcrumb still returns to the real directory', await noJsReturn.waitFor(`location.pathname === '/' && document.readyState === 'complete'`, 6000), true);
    } finally {
      await noJsReturn.close();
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
