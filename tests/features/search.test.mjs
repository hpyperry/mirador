import { FIXTURES, startServer, launchBrowser, withTempRoot, fetchText, installLoadingRecorder, readLoadingEvents, setNetworkLatency } from './harness.mjs';
import { join } from 'node:path';
import { writeFile, mkdir } from 'node:fs/promises';

export default async function run(check) {
  const server = await startServer({ root: join(FIXTURES, 'search/root') });
  const browser = await launchBrowser();
  try {
    const page = await browser.openPage();
    // 显式声明无减弱动效：部分 macOS runner 的系统设置会让 headless Chrome 默认报告 reduce，
    // 导致场景动画名断言失败（产品应正确显示静态代表帧）。
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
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

    // #198: folder-name hits rank before file-basename hits, which rank before
    // content-only hits; ancestor directory names no longer promote files.
    await page.goto(`${server.url}/search?__mirador=search&q=needle`);
    const ranking = await page.evaluate(`Array.from(document.querySelectorAll('.result-group')).map((group) => ({
      kind: group.dataset.kind,
      match: group.dataset.match,
      href: group.querySelector('.result-head')?.getAttribute('href'),
      dir: group.querySelector('.result-dir')?.textContent,
      name: group.querySelector('.result-name')?.textContent,
    }))`);
    check.eq('folder name hit ranks first', ranking[0], { kind: 'folder', match: 'folder', href: '/needle-folder/', dir: '', name: 'needle-folder/' });
    check.eq('real file basename hit ranks second, before content', ranking[1], { kind: 'doc', match: 'name', href: '/needle-notes.md', dir: '', name: 'needle-notes.md' });
    check.eq('content-only hits follow folder and basename hits', ranking.length > 2 && ranking.slice(2).every((row) => row.match === 'content'), true);
    check.eq('folder result has no line-hit rows', await page.evaluate(`document.querySelector('.result-group[data-kind="folder"] .hit') === null`), true);
    await page.goto(`${server.url}/search?__mirador=search&q=nested`);
    const nestedOnly = await page.evaluate(`Array.from(document.querySelectorAll('.result-group')).map((group) => ({
      kind: group.dataset.kind,
      match: group.dataset.match,
      href: group.querySelector('.result-head')?.getAttribute('href'),
    }))`);
    check.eq('ancestor directory name yields only the folder result, not file basename hits', nestedOnly, [{ kind: 'folder', match: 'folder', href: '/nested/' }]);

    // #198: highlight folder names, file names, path segments and snippets
    // case-insensitively, without rewriting icons or badges.
    await page.goto(`${server.url}/search?__mirador=search&q=needle`);
    const highlight = await page.evaluate(`(() => {
      const groups = Array.from(document.querySelectorAll('.result-group'));
      const marks = (root) => Array.from(root.querySelectorAll('mark')).map((mark) => mark.textContent);
      const folder = groups.find((group) => group.dataset.kind === 'folder');
      const basename = groups.find((group) => group.dataset.match === 'name');
      const inFolder = groups.find((group) => group.dataset.kind === 'doc' && (group.querySelector('.result-dir')?.textContent || '').includes('needle-folder'));
      const doc = groups.find((group) => group.querySelector('.result-head')?.getAttribute('href') === '/doc.md');
      return {
        folder: marks(folder),
        basename: marks(basename),
        dir: marks(inFolder.querySelector('.result-dir')),
        snippet: Array.from(doc.querySelectorAll('.hit-snippet')).flatMap(marks).map((text) => text.toLowerCase()),
        iconMarks: document.querySelectorAll('.result-head .icon mark').length,
        iconText: document.querySelector('.result-head .icon')?.textContent,
        badgeMarks: document.querySelectorAll('.result-head .badge mark').length,
        nestedMarks: document.querySelectorAll('mark mark').length,
      };
    })()`);
    check.eq('folder name hit is highlighted', highlight.folder, ['needle']);
    check.eq('file basename hit is highlighted', highlight.basename, ['needle']);
    check.eq('matching directory segment in a content result path is highlighted', highlight.dir, ['needle']);
    check.eq('every snippet occurrence is highlighted case-insensitively', highlight.snippet, ['needle', 'needle', 'needle']);
    check.eq('highlighting never rewrites icons, badges or existing marks', [highlight.iconMarks, highlight.iconText, highlight.badgeMarks, highlight.nestedMarks], [0, '', 0, 0]);
    await page.goto(`${server.url}/search?__mirador=search&q=NEEDLE`);
    const upperHighlight = await page.evaluate(`(() => {
      const marks = Array.from(document.querySelectorAll('.result-group mark')).map((mark) => mark.textContent.toLowerCase());
      return { count: marks.length, all: marks.every((text) => text === 'needle') };
    })()`);
    check.eq('highlighting is case-insensitive for uppercase queries', upperHighlight.all && upperHighlight.count > 3, true);

    // #198: exact totals only for a complete, untruncated scan from the start.
    await page.goto(`${server.url}/search?__mirador=search&q=needle`);
    const exactMeta = await page.evaluate(`(() => {
      const meta = document.querySelector('.search-head .page-meta');
      return {
        exact: meta?.getAttribute('data-search-exact'),
        state: document.querySelector('.page-body')?.getAttribute('data-search-state'),
        labels: Array.from(meta?.querySelectorAll('.badge-label') || []).map((label) => label.textContent),
        more: document.querySelector('.search-more-wrap') !== null,
      };
    })()`);
    check.eq('complete untruncated scan shows exact totals without 已显示', exactMeta.exact === '1' && exactMeta.state === 'exact' && !exactMeta.more && !exactMeta.labels.join(' ').includes('已显示'), true);
    check.eq('exact totals count files, folders and results separately', exactMeta.labels, ['8 个文件', '1 个文件夹', '11 条结果']);
    const exactSimple = await fetchText(`${server.url}/search?__mirador=search&q=second`);
    check.eq('complete single-file scan gives plain totals', exactSimple.text.includes('1 个文件') && exactSimple.text.includes('1 条结果') && !exactSimple.text.includes('已显示'), true);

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

    // #209: submitting the topbar search form is a full-page navigation. The
    // unified loading card appears after the anti-flash delay with "正在搜索…".
    // A page-side recorder captures the overlay because CDP evaluate is deferred
    // while the navigation is pending.
    await page.setViewport(1440, 900);
    await page.goto(`${server.url}/doc.md`);
    await page.waitFor(`window.__miradorIslands?.mounted.includes('search')`, 2000);
    await installLoadingRecorder(page);
    await setNetworkLatency(page, 900);
    await page.evaluate(`(() => {
      sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now())));
      document.getElementById('search-input').value = 'second';
      document.getElementById('search-form').requestSubmit();
    })()`);
    check.eq('topbar search submit lands on results', await page.waitFor(`location.pathname === '/search' && location.search.includes('q=second') && document.readyState === 'complete'`, 9000), true);
    await setNetworkLatency(page, 0);
    let searchLog = await readLoadingEvents(page);
    let shows = searchLog.events.filter((event) => event.type === 'show');
    const searchShow = shows[0] || null;
    const searchSettled = (searchShow && searchShow.settled) || searchShow;
    const searchDelay = searchShow && searchLog.clickAt ? searchShow.t - searchLog.clickAt : 0;
    check.eq('search submit shows the unified loading card with 正在搜索 and the search scene', Boolean(searchShow && searchShow.text.includes('正在搜索') && searchShow.role === 'status' && searchShow.live === 'polite' && searchShow.stage && searchShow.scene === 'search' && searchShow.sceneAnimations.includes('se-lens')), true, JSON.stringify(searchShow && { scene: searchShow.scene, animations: searchShow.sceneAnimations }));
    check('search submit loading card appears after the anti-flash delay', searchDelay >= 150 && searchDelay <= 700, `delay=${searchDelay}ms`);
    check.eq('search submit loading card is compact and centered', Boolean(searchSettled && searchSettled.position === 'fixed' && searchSettled.full && searchSettled.overlayOpacity === '1' && searchSettled.card && searchSettled.card.width < Math.min(searchSettled.viewport.width * 0.45, 420) && searchSettled.card.height < 140 && Math.abs((searchSettled.card.left + searchSettled.card.width / 2) - searchSettled.viewport.width / 2) <= 2 && Math.abs((searchSettled.card.top + searchSettled.card.height / 2) - searchSettled.viewport.height / 2) <= 2), true, JSON.stringify(searchSettled));
    check.eq('search result page has no leftover loading overlay', await page.evaluate(`document.querySelector('.loading-overlay') === null`), true);

    // The search page's own form uses the same label and lifecycle.
    await installLoadingRecorder(page);
    await setNetworkLatency(page, 900);
    await page.evaluate(`(() => {
      sessionStorage.setItem('__loadingClickAt', String(Math.round(performance.now())));
      const form = document.querySelector('.search-page-form');
      form.querySelector('input[name="q"]').value = 'needle';
      form.requestSubmit();
    })()`);
    check.eq('search page form submit lands on results', await page.waitFor(`location.search.includes('q=needle') && document.readyState === 'complete'`, 9000), true);
    await setNetworkLatency(page, 0);
    searchLog = await readLoadingEvents(page);
    shows = searchLog.events.filter((event) => event.type === 'show');
    check.eq('search page form submit shows the 正在搜索 loading card', Boolean(shows[0] && shows[0].text.includes('正在搜索') && shows[0].scene === 'search'), true);
    check.eq('search page form submit removes the loading card', await page.evaluate(`document.querySelector('.loading-overlay') === null`), true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
  const temp = await withTempRoot('search', async (root) => {
    await mkdir(join(root, 'many'), { recursive: true });
    for (let i = 0; i < 45; i += 1) {
      // The last five files carry the query in their basename so JS-appended
      // results prove highlighting covers path/name as well as snippets.
      const name = i < 40 ? `batch-${String(i).padStart(2, '0')}.md` : `batchneedle-${i}.md`;
      await writeFile(join(root, 'many', name), `# batchneedle ${i}\n`);
    }
    await writeFile(join(root, 'many', 'manyhits.md'), Array.from({ length: 7 }, (_, index) => `truncneedle line ${index + 1}`).join('\n') + '\n');
  });
  const batchServer = await startServer({ root: temp.root });
  const batchBrowser = await launchBrowser();
  try {
    const first = await fetchText(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    check.includes('progressive first batch capped', first.text, '继续搜索');
    const match = /\/search\?__mirador=search[^"]*cursor=\d+/.exec(first.text);
    check.eq('next cursor link present', Boolean(match), true);
    check.includes('partial batch meta says 已显示', first.text, '已显示 40 个文件');
    check.includes('partial batch result count is shown only, not a total', first.text, '已显示 40 条结果');
    check.excludes('partial batch never claims exact totals', first.text, 'data-search-exact="1"');
    check.includes('partial batch body is marked partial', first.text, 'data-search-state="partial"');
    check.includes('empty partial scan says the per-batch count and shorter-keyword advice', first.text, '这一轮搜索了');
    check.excludes('old inaccurate scanned-prefix copy is gone', first.text, '已扫描前');
    const nextUrl = match ? `${batchServer.url}${match[0].replaceAll('&amp;', '&')}` : '';
    const next = nextUrl ? await fetchText(nextUrl) : { text: '' };
    check.includes('progressive second batch includes the remaining files', next.text, 'batchneedle-40.md');
    check.includes('cursor page only reports shown counts', next.text, '已显示 5 个文件');
    check.includes('cursor page counts only the results it displays', next.text, '已显示 10 条结果');
    check.excludes('cursor page never claims exact totals', next.text, 'data-search-exact="1"');
    check.includes('cursor page records the from-cursor state', next.text, 'data-search-from-cursor="1"');
    check.excludes('cursor page has no further continue link', next.text, 'search-more-wrap');
    const trunc = await fetchText(`${batchServer.url}/search?__mirador=search&q=truncneedle`);
    check.includes('per-file cap is reported as truncated', trunc.text, 'data-search-truncated="1"');
    check.includes('truncated scan shows 已显示 instead of exact file totals', trunc.text, '已显示 1 个文件');
    check.includes('truncated result count uses 5+', trunc.text, '5+ 条结果');
    check.excludes('truncated scan is not marked exact', trunc.text, 'data-search-exact="1"');
    check.excludes('truncated scan has no continue link', trunc.text, 'search-more-wrap');

    const page = await batchBrowser.openPage();
    await page.setViewport(1280, 900);
    await page.goto(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    const layout = await page.evaluate(`(() => {
      const wrap = document.querySelector('.search-more-wrap');
      const note = wrap.querySelector('.search-note');
      const button = wrap.querySelector('a.search-more');
      const wr = wrap.getBoundingClientRect();
      const nr = note.getBoundingClientRect();
      const br = button.getBoundingClientRect();
      const style = getComputedStyle(wrap);
      return {
        direction: style.flexDirection,
        align: style.alignItems,
        textAlign: style.textAlign,
        noteAbove: nr.bottom <= br.top + 1,
        noteCenter: Math.abs((nr.left + nr.right) / 2 - (wr.left + wr.right) / 2),
        buttonCenter: Math.abs((br.left + br.right) / 2 - (wr.left + wr.right) / 2),
        note: note.textContent,
        label: button.textContent.trim(),
        href: button.getAttribute('href'),
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      };
    })()`);
    check.eq('continue search stacks the note above the centered button', layout.direction === 'column' && layout.align === 'center' && layout.textAlign === 'center' && layout.noteAbove && layout.noteCenter <= 2 && layout.buttonCenter <= 2, true);
    check.eq('continue note copy is accurate for the batch', layout.note.includes('这一轮搜索了') && layout.note.includes('还有更多文件未搜索') && !layout.note.includes('已扫描前'), true);
    check.eq('continue button keeps the cursor link', layout.label === '继续搜索' && layout.href.includes('__mirador=search') && layout.href.includes('q=batchneedle') && layout.href.includes('cursor='), true);
    check.eq('desktop continue area has no horizontal overflow', layout.overflow, true);

    await page.evaluate(`document.querySelector('a.search-more').click()`);
    const appended = await page.waitFor(`document.querySelectorAll('.result-group').length === 45 && !document.querySelector('.search-more-wrap')`, 6000);
    check.eq('JS continue appends the final batch and removes the button', appended, true);
    const afterAppend = await page.evaluate(`(() => {
      const meta = document.querySelector('.search-head .page-meta');
      const groups = Array.from(document.querySelectorAll('.result-group'));
      const appendedGroups = groups.slice(40);
      const marks = (root) => Array.from(root.querySelectorAll('mark')).map((mark) => mark.textContent.toLowerCase());
      return {
        labels: Array.from(meta.querySelectorAll('.badge-label')).map((label) => label.textContent),
        exact: meta.getAttribute('data-search-exact'),
        state: document.querySelector('.page-body')?.getAttribute('data-search-state'),
        appendedNames: appendedGroups.map((group) => group.querySelector('.result-name')?.textContent),
        appendedTitleMarks: appendedGroups.map((group) => marks(group.querySelector('.result-head'))),
        appendedSnippetMarks: appendedGroups.map((group) => marks(group.querySelector('.hit-snippet'))),
        iconMarks: document.querySelectorAll('.result-head .icon mark').length,
        badgeMarks: document.querySelectorAll('.result-head .badge mark').length,
      };
    })()`);
    check.eq('JS append promotes totals to exact only after the scan completes', afterAppend.exact === '1' && afterAppend.state === 'exact' && afterAppend.labels.join('|') === '45 个文件|50 条结果', true);
    check.eq('appended results are highlighted in filename and snippet', afterAppend.appendedNames.every((name) => name.startsWith('batchneedle-')) && afterAppend.appendedTitleMarks.every((marks) => marks.length === 1) && afterAppend.appendedSnippetMarks.every((marks) => marks.length === 1), true);
    check.eq('JS append never highlights icons or badges', afterAppend.iconMarks === 0 && afterAppend.badgeMarks === 0, true);

    await page.setViewport(390, 844);
    await page.goto(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    const mobileLayout = await page.evaluate(`(() => {
      const wrap = document.querySelector('.search-more-wrap');
      const note = wrap.querySelector('.search-note').getBoundingClientRect();
      const button = wrap.querySelector('a.search-more').getBoundingClientRect();
      const label = wrap.querySelector('a.search-more span:last-child');
      const wr = wrap.getBoundingClientRect();
      const meta = document.querySelector('.search-head .page-meta');
      return {
        stacked: note.bottom <= button.top + 1,
        noteCenter: Math.abs((note.left + note.right) / 2 - (wr.left + wr.right) / 2),
        buttonCenter: Math.abs((button.left + button.right) / 2 - (wr.left + wr.right) / 2),
        label: label?.textContent,
        labelDisplay: label ? getComputedStyle(label).display : '',
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        metaOverflow: meta.scrollWidth <= meta.clientWidth + 1,
      };
    })()`);
    check.eq('narrow continue area stays centered, stacked and overflow-free', mobileLayout.stacked && mobileLayout.noteCenter <= 2 && mobileLayout.buttonCenter <= 2 && mobileLayout.overflow && mobileLayout.metaOverflow, true);
    check.eq('narrow continue button keeps its visible label', mobileLayout.label === '继续搜索' && mobileLayout.labelDisplay !== 'none', true);
    await page.close();

    const noJs = await batchBrowser.openPage();
    await noJs.send('Emulation.setScriptExecutionDisabled', { value: true });
    await noJs.goto(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    const noJsState = await noJs.evaluate(`(() => {
      const link = document.querySelector('a.search-more');
      return {
        hasLink: Boolean(link),
        href: link?.getAttribute('href') || '',
        highlighted: document.querySelectorAll('.result-group mark').length,
        exact: document.querySelector('.search-head .page-meta')?.getAttribute('data-search-exact'),
        meta: Array.from(document.querySelectorAll('.search-head .page-meta .badge-label')).map((label) => label.textContent),
      };
    })()`);
    check.eq('no-js page keeps the cursor link, avoids exact totals and does not fake highlighting', noJsState.hasLink && noJsState.href.includes('cursor=') && noJsState.highlighted === 0 && noJsState.exact === '0' && noJsState.meta.join('|') === '已显示 40 个文件|已显示 40 条结果', true);
    await noJs.evaluate(`document.querySelector('a.search-more').click()`);
    check.eq('no-js continue navigates to the next batch page', await noJs.waitFor(`document.querySelectorAll('.result-group').length === 5 && document.body.textContent.includes('batchneedle-44')`, 6000), true);
    const noJsNext = await noJs.evaluate(`({
      meta: Array.from(document.querySelectorAll('.search-head .page-meta .badge-label')).map((label) => label.textContent),
      more: Boolean(document.querySelector('.search-more-wrap')),
      exact: document.querySelector('.search-head .page-meta')?.getAttribute('data-search-exact'),
    })`);
    check.eq('no-js cursor page reports only shown counts', noJsNext.more === false && noJsNext.exact === '0' && noJsNext.meta.join('|') === '已显示 5 个文件|已显示 10 条结果', true);
    await noJs.close();

    // #218: 搜索关闭时的统一 404 错误页同样保留首页入口与「返回上一页」，
    // 且「返回上一页」优先 history.back() 回到之前的页面。
    const noSearch = await startServer({ root: join(FIXTURES, 'search/root'), extraArgs: ['--no-search'] });
    try {
      const blocked = await fetchText(`${noSearch.url}/search?__mirador=search&q=needle`);
      check.eq('no-search route returns the shared 404 error page', blocked.status === 404 && blocked.text.includes('data-error-page="1"'), true);
      const errPage = await batchBrowser.openPage();
      try {
        await errPage.goto(`${noSearch.url}/needle-folder/`);
        check.eq('no-search directory still opens before hitting the blocked route', await errPage.waitFor(`location.pathname === '/needle-folder/' && document.readyState === 'complete'`, 5000), true);
        await errPage.evaluate(`location.assign('/search?__mirador=search&q=needle')`);
        await errPage.waitFor(`location.pathname === '/search' && document.readyState === 'complete'`, 5000);
        const state = await errPage.evaluate(`(() => {
          const actions = Array.from(document.querySelectorAll('.empty-state[data-error-page="1"] .action'));
          return { title: document.querySelector('.empty-state[data-error-page="1"] h1')?.textContent, labels: actions.map((a) => a.textContent.trim()), hrefs: actions.map((a) => a.getAttribute('href')), back: actions[0]?.hasAttribute('data-history-back') || false, noSearchForm: document.querySelector('.search-page-form') === null };
        })()`);
        check.eq('no-search error page offers 返回上一页 and keeps 返回首页', state.title === '页面不存在' && state.labels.join('|') === '返回上一页|返回首页' && state.hrefs.join('|') === '/|/' && state.back && state.noSearchForm, true, JSON.stringify(state));
        await errPage.evaluate(`document.querySelector('[data-history-back]').click()`);
        check.eq('no-search error page 返回上一页 returns to the previous directory', await errPage.waitFor(`location.pathname === '/needle-folder/' && document.readyState === 'complete'`, 5000), true);
      } finally {
        await errPage.close();
      }
    } finally {
      await noSearch.stop();
    }
  } finally {
    await batchBrowser.close();
    await batchServer.stop();
    await temp.cleanup();
  }
}
