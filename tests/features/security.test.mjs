import { FIXTURES, startServer, launchBrowser, fetchText, withTempRoot, newSettingsLink, newGlobalSettingsLink, openSettingsLink } from './harness.mjs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';

export default async function run(check) {
  const root = join(FIXTURES, 'security/root');
  const trusted = await startServer({ root, mode: 'trusted' });
  const untrusted = await startServer({ root, mode: 'untrusted' });
  const safe = await startServer({ root, mode: 'trusted', extraArgs: ['--safe'] });
  const browser = await launchBrowser();
  try {
    const csp = await fetchText(`${trusted.url}/doc.md`);
    const policy = csp.headers.get('content-security-policy') || '';
    check.includes('strict csp default-src none', policy, "default-src 'none'");
    check.includes('strict csp script nonce only', policy, "script-src 'nonce-");
    check.excludes('strict csp script no self', policy, "script-src 'self'");
    check.includes('strict csp form-action self', policy, "form-action 'self'");
    check.includes('strict csp connect-src self', policy, "connect-src 'self'");
    check.includes('nosniff header', csp.headers.get('x-content-type-options') || '', 'nosniff');
    const interstitial = await fetchText(`${untrusted.url}/doc.md`);
    check.includes('untrusted markdown shows interstitial', interstitial.text, '尚未受信任');
    const raw = await fetchText(`${untrusted.url}/doc.md?raw=1`);
    check.includes('raw bypasses trust interstitial', raw.text, 'class="source-wrap"');
    const download = await fetch(`${untrusted.url}/doc.md?download=1`);
    check.includes('download bypasses trust interstitial', download.headers.get('content-disposition') || '', 'attachment');
    const traversal = await fetch(`${trusted.url}/..%2F..%2Fetc%2Fpasswd`);
    check.eq('traversal rejected', [400, 403, 404].includes(traversal.status), true);
    const marked = await fetchText(`${trusted.url}/search?__mirador=search&q=trusted`);
    check.includes('search marker works', marked.text, '结果');
    const unmarked = await fetch(`${trusted.url}/search`);
    check.eq('unmarked search is file path 404', unmarked.status, 404);
    const navUnmarked = await fetch(`${trusted.url}/_nav`);
    check.eq('unmarked nav is file path 404', navUnmarked.status, 404);
    const safeText = await fetch(`${safe.url}/secret.txt`);
    check.eq('safe mode blocks text', safeText.status, 404);
    const safeMd = await fetch(`${safe.url}/doc.md`);
    check.eq('safe mode allows markdown', safeMd.status, 200);
    const page = await browser.openPage();
    await page.goto(`${trusted.url}/doc.md`);
    check.includes('page csp nonce script renders', await page.html(), 'markdown-body');
    await page.goto(`${trusted.url}/evil.svg`);
    check.eq('direct svg script blocked', await page.waitFor(`document.documentElement.dataset.x === undefined`, 500), true);

    const helpOut = spawnSync(trusted.binary, ['run', '--help'], { encoding: 'utf8' });
    check.eq('cli help succeeds', helpOut.status, 0);
    check.includes('cli help warns 0.0.0.0 has no auth and exposes root', helpOut.stdout, '无认证，整个 root 可读');
    check.includes('cli help warns trust runs same-origin html scripts', helpOut.stdout, '同源脚本');

    const link = newSettingsLink(trusted);
    const opened = await openSettingsLink(link);
    const settingsOrigin = new URL(link).origin;
    const settingsHtml = (await fetchText(`${settingsOrigin}/settings?__mirador=settings`, { headers: { cookie: opened.cookie } })).text;
    check.includes('settings page warns 0.0.0.0 exposes entire root without auth', settingsHtml, '无登录认证');
    check.includes('settings page warns 0.0.0.0 exposes entire root without auth detail', settingsHtml, '局域网设备可读取整个根目录（含隐藏文件与 .git）');
    await page.goto(link);
    check.eq('settings browser page renders host consequence notes', await page.evaluate(`(() => {
      const body = document.body.textContent || '';
      return body.includes('局域网设备可读取整个根目录（含隐藏文件与 .git）');
    })()`), true);
    const globalLink = newGlobalSettingsLink(trusted);
    const globalOpened = await openSettingsLink(globalLink);
    const globalSettingsHtml = (await fetchText(`${new URL(globalLink).origin}/settings?__mirador=settings`, { headers: { cookie: globalOpened.cookie } })).text;
    check.includes('global settings page warns trust allows same-origin html scripts', globalSettingsHtml, '主站点直接执行脚本（无 CSP）');
    check.includes('global settings page warns trust can read all site data', globalSettingsHtml, '可读取全站数据');
    await page.goto(globalLink);
    check.eq('global settings browser page renders trust consequence notes', await page.evaluate(`(() => {
      const body = document.body.textContent || '';
      return body.includes('主站点直接执行脚本（无 CSP）') && body.includes('可读取全站数据');
    })()`), true);
    await page.close();

    // F-60: FIFO/symlink filesystem boundaries must not block or escape.
    const outside = await mkdtemp(join(tmpdir(), 'mirador-outside-'));
    await writeFile(join(outside, 'secret.txt'), 'outside secret');
    const temp = await withTempRoot('security', async (root) => {
      const fifo = spawnSync('mkfifo', [join(root, 'pipe.fifo')], { encoding: 'utf8' });
      if (fifo.status !== 0) throw new Error(`mkfifo failed: ${fifo.stderr}`);
      await symlink(join(outside, 'secret.txt'), join(root, 'escape.txt'));
    });
    const boundaryServer = await startServer({ root: temp.root });
    try {
      const started = Date.now();
      const fifoResponse = await fetch(`${boundaryServer.url}/pipe.fifo`, { signal: AbortSignal.timeout(1500) });
      check.eq('fifo path returns 404 without blocking', fifoResponse.status, 404);
      check.eq('fifo request does not hang', Date.now() - started < 1400, true);
      const escape = await fetch(`${boundaryServer.url}/escape.txt`, { signal: AbortSignal.timeout(1500) });
      check.eq('symlink escape is forbidden', escape.status, 403);
      const escapeBody = await escape.text();
      check.excludes('symlink escape leaks no bytes', escapeBody, 'outside secret');
    } finally {
      await boundaryServer.stop();
      await temp.cleanup();
      await rm(outside, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await browser.close();
    await safe.stop();
    await untrusted.stop();
    await trusted.stop();
  }
}
