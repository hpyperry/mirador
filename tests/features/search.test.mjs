import { FIXTURES, startServer, launchBrowser, withTempRoot, fetchText } from './harness.mjs';
import { join } from 'node:path';
import { writeFile, mkdir } from 'node:fs/promises';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'search/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    await page.goto(`${server.url}/search?__mirador=search&q=needle`);
    const html = await page.html();
    check.includes('results grouped by file', html, 'class="result-group"');
    check.includes('markdown content result links to line', html, '/doc.md#L3');
    check.includes('text result links to source line', html, '/plain.txt#L1');
    check.eq('results use 条结果 wording', html.includes('条结果') && !html.includes('命中'), true);
    await page.goto(`${server.url}/search?__mirador=search&q=CaseNeedle`);
    check.includes('case insensitive filename and body', await page.html(), 'CaseFile.md');
    await page.goto(`${server.url}/search?__mirador=search&q=HIDDENNEEDLE`);
    const hiddenHtml = await page.html();
    check.eq('hidden and node_modules skipped', hiddenHtml.includes('secret.md') || hiddenHtml.includes('skip.md'), false);
    const zh = await fetchText(`${server.url}/search?__mirador=search&q=${encodeURIComponent('关键词')}`);
    check.includes('chinese search', zh.text, '关键词.md');
    const unknown = await fetchText(`${server.url}/search?__mirador=search&q=UnknownExtNeedle`);
    check.includes('unknown extension text file searched by content', unknown.text, 'notes.foo');
    check.includes('unknown extension text file links to line', unknown.text, '/notes.foo#L1');
    const binary = await fetchText(`${server.url}/search?__mirador=search&q=Needle`);
    check.excludes('binary file skipped for content search', binary.text, 'blob.dat');
    const scoped = await fetchText(`${server.url}/search?__mirador=search&q=needle&dir=nested`);
    const scopedHtml = scoped.text;
    check.eq('current directory results rank before other results', scopedHtml.indexOf('nested/child.md') >= 0 && scopedHtml.indexOf('nested/child.md') < scopedHtml.indexOf('doc.md'), true);
    // #188: real directories keep their scope in the topbar search; invalid or
    // virtual `dir` values fall back to global search without leaving a stale
    // `dir` in the address bar.
    const nestedDoc = await fetchText(`${server.url}/nested/child.md`);
    check.includes('real directory keeps topbar search dir', nestedDoc.text, 'id="search-open" href="/search?__mirador=search&dir=nested"');
    check.includes('real directory keeps hidden search dir input', nestedDoc.text, 'name="dir" value="nested"');
    const fallback = await fetchText(`${server.url}/search?__mirador=search&q=needle&dir=nested%2Fmissing`, { redirect: 'manual' });
    check.eq('invalid search dir redirects to canonical global search', fallback.status, 302);
    check.eq('invalid search dir redirect drops dir and keeps q', fallback.headers.get('location'), '/search?__mirador=search&q=needle');
    const fallbackPage = await fetchText(`${server.url}/search?__mirador=search&q=needle&dir=nested%2Fmissing`);
    check.includes('invalid search dir fallback renders global results', fallbackPage.text, 'doc.md');
    check.excludes('invalid search dir fallback form has no dir input', fallbackPage.text, 'name="dir"');
    check.includes('search form uses marker', await page.evaluate(`document.querySelector('form')?.querySelector('input[name="__mirador"]')?.value`), 'search');
    await page.setViewport(390, 844);
    await page.goto(`${server.url}/search?__mirador=search&q=needle`);
    const mobileSearch = await page.evaluate(`(() => {
      const head = document.querySelector('.search-head h1').getBoundingClientRect();
      const form = document.querySelector('.search-page-form').getBoundingClientRect();
      const inner = document.querySelector('.search-head .head-inner');
      return { overflow: document.documentElement.scrollWidth <= window.innerWidth + 1, align: getComputedStyle(inner).alignItems, leftDelta: Math.abs(head.left - form.left), headWidth: head.width };
    })()`);
    check.eq('mobile search header stays left aligned', mobileSearch.overflow && mobileSearch.align === 'stretch' && mobileSearch.leftDelta <= 1 && mobileSearch.headWidth > 250, true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  const temp = await withTempRoot('search', async (root) => {
    await mkdir(join(root, 'many'), { recursive: true });
    for (let i = 0; i < 45; i += 1) {
      await writeFile(join(root, 'many', `batch-${String(i).padStart(2, '0')}.md`), `# batchneedle ${i}\n`);
    }
  });
  const batchServer = await startServer({ root: temp.root });
  try {
    const first = await fetchText(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    check.includes('progressive first batch capped', first.text, '继续搜索');
    const match = /\/search\?__mirador=search[^"]*cursor=\d+/.exec(first.text);
    check.eq('next cursor link present', Boolean(match), true);
    if (match) {
      const next = await fetchText(`${batchServer.url}${match[0].replaceAll('&amp;', '&')}`);
      check.includes('progressive second batch appends', next.text, 'batch-4');
    }
  } finally {
    await batchServer.stop();
    await temp.cleanup();
  }
}
