// 4.1.0 反馈批次（#197-#210）集成 QA 视觉证据采集脚本。
// 在 QA worktree 中运行：
//   CHROME="<Chrome for Testing 路径>" \
//   MIRADOR_BIN="/tmp/mirador-410-integration/target/release/mirador" \
//   node docs/testing/evidence/2026-12-22/qa-feedback/capture.mjs
// 可用 MIRADOR_REPO 指向别的 worktree；输出写在脚本所在目录与同级的 ../instances/。
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdir, writeFile, mkdtemp, cp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import net from 'node:net';

const OUT = dirname(fileURLToPath(import.meta.url));
const INSTANCES_OUT = join(OUT, '..', 'instances');
await mkdir(OUT, { recursive: true });
await mkdir(INSTANCES_OUT, { recursive: true });

process.env.MIRADOR_BIN ||= '/tmp/mirador-410-integration/target/release/mirador';
process.env.CHROME ||= '/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome';
const REPO = process.env.MIRADOR_REPO || '/tmp/mirador-410-qa';
const BIN = process.env.MIRADOR_BIN;
const harness = await import(`${REPO}/tests/features/harness.mjs`);
const { FIXTURES, startServer, launchBrowser, sleep, fetchText, newSettingsLink } = harness;

const checks = [];
const measurements = {};
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function scrollTop(page) {
  await page.evaluate(`(() => { window.scrollTo(0, 0); const card = document.querySelector('.content-card'); if (card) card.scrollTo(0, 0); })()`);
  await sleep(160);
}
async function scrollTo(page, selector, block = 'start') {
  const found = await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: ${JSON.stringify(block)} }); return true; })()`);
  if (!found) throw new Error(`scroll target missing: ${selector}`);
  await sleep(200);
}
async function shot(page, name, selector, block = 'start') {
  if (selector) await scrollTo(page, selector, block);
  // Park the pointer so hover tooltips / row hover states do not occlude the evidence.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, pointerType: 'mouse' });
  await sleep(180);
  await page.screenshot(join(OUT, name));
}
async function clickAt(page, selector, index = 0) {
  await page.waitFor(`document.querySelectorAll(${JSON.stringify(selector)}).length > ${index}`, 5000);
  const box = await page.evaluate(`(() => { const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await sleep(140);
  const base = { x: box.x, y: box.y, button: 'left', pointerType: 'mouse' };
  await page.send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved' });
  await page.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0, clickCount: 1 });
  await sleep(240);
}
const ttyWidth = (line) => [...line].reduce((total, char) => total + (char.codePointAt(0) >= 0x2e80 ? 2 : 1), 0);
const cleanTty = (raw) => (raw || '')
  .replace(/\x1b\[[0-9;]*m/g, '')
  .replaceAll('\r', '')
  .split('\n')
  .filter((line) => !line.startsWith('spawn env '))
  .join('\n')
  .replace(/\n+$/, '\n');

const browser = await launchBrowser();
const page = await browser.openPage();
const cleanup = [];
let settingsServer = null;
let settingsConfigDir = null;
let occupied = null;
try {
  // -------------------------------------------------------------------------
  // 1. Search: ordering, highlight, exact statistics — 1440 + 390 (#198/#201)
  // -------------------------------------------------------------------------
  const searchServer = await startServer({ root: join(FIXTURES, 'search/root'), noSettings: true });
  cleanup.push(() => searchServer.stop());
  await page.setViewport(1440, 900);
  await page.goto(`${searchServer.url}/search?__mirador=search&q=needle`);
  await page.waitFor(`document.querySelectorAll('.result-group').length > 0`, 5000);
  const searchInfo = await page.evaluate(`(() => {
    const groups = Array.from(document.querySelectorAll('.result-group'));
    const marks = (root) => root ? Array.from(root.querySelectorAll('mark')).map((mark) => mark.textContent) : [];
    const meta = document.querySelector('.search-head .page-meta');
    const contentDoc = groups.find((group) => group.querySelector('.result-head')?.getAttribute('href') === '/doc.md');
    return {
      ranking: groups.slice(0, 5).map((group) => ({
        kind: group.dataset.kind,
        match: group.dataset.match,
        href: group.querySelector('.result-head')?.getAttribute('href'),
        name: group.querySelector('.result-name')?.textContent,
        dir: group.querySelector('.result-dir')?.textContent || '',
        marks: marks(group.querySelector('.result-head')),
      })),
      groupCount: groups.length,
      metaLabels: Array.from(meta?.querySelectorAll('.badge-label') || []).map((el) => el.textContent),
      exact: meta?.getAttribute('data-search-exact'),
      state: document.querySelector('.page-body')?.getAttribute('data-search-state'),
      more: document.querySelector('.search-more-wrap') !== null,
      highlight: {
        folder: marks(groups.find((group) => group.dataset.kind === 'folder')),
        basename: marks(groups.find((group) => group.dataset.match === 'name')),
        dir: marks(groups.find((group) => (group.querySelector('.result-dir')?.textContent || '').includes('needle-folder'))?.querySelector('.result-dir')),
        snippet: contentDoc ? Array.from(contentDoc.querySelectorAll('.hit-snippet')).flatMap(marks) : [],
        iconMarks: document.querySelectorAll('.result-head .icon mark').length,
        badgeMarks: document.querySelectorAll('.result-head .badge mark').length,
        nestedMarks: document.querySelectorAll('mark mark').length,
      },
      overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      scrollWidth: document.documentElement.scrollWidth,
    };
  })()`);
  measurements.search = { query: 'needle', viewport: 1440, ...searchInfo };
  check('search 1440: folder name result ranks first', searchInfo.ranking[0]?.kind === 'folder' && searchInfo.ranking[0]?.match === 'folder' && searchInfo.ranking[0]?.href === '/needle-folder/', JSON.stringify(searchInfo.ranking[0]));
  check('search 1440: basename result ranks second before content', searchInfo.ranking[1]?.match === 'name' && searchInfo.ranking[1]?.href === '/needle-notes.md', JSON.stringify(searchInfo.ranking[1]));
  check('search 1440: remaining results are content hits', searchInfo.ranking.slice(2).every((row) => row.match === 'content'), JSON.stringify(searchInfo.ranking.slice(2).map((row) => row.match)));
  check('search 1440: complete scan shows exact file/folder/result totals', JSON.stringify(searchInfo.metaLabels) === JSON.stringify(['8 个文件', '1 个文件夹', '11 条结果']) && searchInfo.exact === '1' && searchInfo.state === 'exact' && !searchInfo.more, JSON.stringify(searchInfo.metaLabels));
  check('search 1440: folder/basename/path-segment/snippet marks present', searchInfo.highlight.folder.join() === 'needle' && searchInfo.highlight.basename.join() === 'needle' && searchInfo.highlight.dir.join() === 'needle' && searchInfo.highlight.snippet.length === 3 && searchInfo.highlight.snippet.every((text) => text.toLowerCase() === 'needle'), JSON.stringify(searchInfo.highlight));
  check('search 1440: highlight never touches icons/badges or nests marks', searchInfo.highlight.iconMarks === 0 && searchInfo.highlight.badgeMarks === 0 && searchInfo.highlight.nestedMarks === 0, JSON.stringify({ iconMarks: searchInfo.highlight.iconMarks, badgeMarks: searchInfo.highlight.badgeMarks, nestedMarks: searchInfo.highlight.nestedMarks }));
  check('search 1440: no horizontal overflow', searchInfo.overflow, `scrollWidth=${searchInfo.scrollWidth}`);
  await shot(page, 'search-order-highlight-1440.png');

  await page.setViewport(390, 844);
  await page.goto(`${searchServer.url}/search?__mirador=search&q=needle`);
  await page.waitFor(`document.querySelectorAll('.result-group').length > 0`, 5000);
  const searchMobile = await page.evaluate(`(() => {
    const head = document.querySelector('.search-head h1')?.getBoundingClientRect();
    const form = document.querySelector('.search-page-form')?.getBoundingClientRect();
    const meta = document.querySelector('.search-head .page-meta');
    return {
      overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      leftDelta: head && form ? Math.round(Math.abs(head.left - form.left)) : -1,
      metaLabels: Array.from(meta?.querySelectorAll('.badge-label') || []).map((el) => el.textContent),
      markCount: document.querySelectorAll('.result-group mark').length,
    };
  })()`);
  measurements.search.mobile = searchMobile;
  check('search 390: header stays left aligned with the form', searchMobile.leftDelta >= 0 && searchMobile.leftDelta <= 1 && searchMobile.overflow, JSON.stringify(searchMobile));
  check('search 390: results and highlights still rendered', searchMobile.markCount > 3 && searchMobile.metaLabels.length === 3, JSON.stringify(searchMobile.metaLabels));
  await shot(page, 'search-order-highlight-390.png');
  await searchServer.stop();

  // -------------------------------------------------------------------------
  // 2. Search batching: 40-group first batch + 继续搜索 append (temp root, #198)
  // -------------------------------------------------------------------------
  const batchDir = await mkdtemp(join(tmpdir(), 'qa410-search-batch-'));
  await cp(join(FIXTURES, 'search/root'), join(batchDir, 'root'), { recursive: true });
  const batchRoot = join(batchDir, 'root');
  await mkdir(join(batchRoot, 'many'), { recursive: true });
  for (let i = 0; i < 45; i += 1) {
    const name = i < 40 ? `batch-${String(i).padStart(2, '0')}.md` : `batchneedle-${i}.md`;
    await writeFile(join(batchRoot, 'many', name), `# batchneedle ${i}\n`);
  }
  await writeFile(join(batchRoot, 'many', 'manyhits.md'), Array.from({ length: 7 }, (_, index) => `truncneedle line ${index + 1}`).join('\n') + '\n');
  const batchServer = await startServer({ root: batchRoot, noSettings: true });
  cleanup.push(() => batchServer.stop());
  try {
    await page.setViewport(1440, 900);
    await page.goto(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    check('search batch 1440: continue-search area rendered', await page.waitFor(`document.querySelector('.search-more-wrap') !== null`, 5000));
    const batchFirst = await page.evaluate(`(() => {
      const wrap = document.querySelector('.search-more-wrap');
      const note = wrap.querySelector('.search-note');
      const button = wrap.querySelector('a.search-more');
      const meta = document.querySelector('.search-head .page-meta');
      const wr = wrap.getBoundingClientRect();
      const nr = note.getBoundingClientRect();
      const br = button.getBoundingClientRect();
      const style = getComputedStyle(wrap);
      return {
        groupCount: document.querySelectorAll('.result-group').length,
        metaLabels: Array.from(meta?.querySelectorAll('.badge-label') || []).map((el) => el.textContent),
        exact: meta?.getAttribute('data-search-exact'),
        state: document.querySelector('.page-body')?.getAttribute('data-search-state'),
        note: note.textContent.trim(),
        label: button.textContent.trim(),
        href: button.getAttribute('href'),
        direction: style.flexDirection,
        align: style.alignItems,
        noteAbove: nr.bottom <= br.top + 1,
        noteCenter: Math.round(Math.abs((nr.left + nr.right) / 2 - (wr.left + wr.right) / 2)),
        buttonCenter: Math.round(Math.abs((br.left + br.right) / 2 - (wr.left + wr.right) / 2)),
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      };
    })()`);
    measurements.searchBatch = { first: batchFirst };
    check('search batch 1440: first batch capped at 40 groups', batchFirst.groupCount === 40, String(batchFirst.groupCount));
    check('search batch 1440: partial stats say 已显示, not a total', batchFirst.metaLabels.includes('已显示 40 个文件') && batchFirst.metaLabels.includes('已显示 40 条结果') && batchFirst.exact !== '1' && batchFirst.state === 'partial', JSON.stringify(batchFirst.metaLabels));
    check('search batch 1440: continue note copy + cursor link', batchFirst.note.includes('本批已扫描') && batchFirst.note.includes('还有更多文件尚未搜索') && batchFirst.label === '继续搜索' && /__mirador=search/.test(batchFirst.href) && /cursor=\d+/.test(batchFirst.href), JSON.stringify({ note: batchFirst.note, label: batchFirst.label, href: batchFirst.href }));
    check('search batch 1440: continue area stacks note above centered button', batchFirst.direction === 'column' && batchFirst.align === 'center' && batchFirst.noteAbove && batchFirst.noteCenter <= 2 && batchFirst.buttonCenter <= 2, JSON.stringify({ direction: batchFirst.direction, align: batchFirst.align, noteAbove: batchFirst.noteAbove, noteCenter: batchFirst.noteCenter, buttonCenter: batchFirst.buttonCenter }));
    check('search batch 1440: no horizontal overflow', batchFirst.overflow);
    await shot(page, 'search-batch-first-1440.png');
    await shot(page, 'search-batch-continue-1440.png', '.search-more-wrap', 'center');

    await clickAt(page, 'a.search-more');
    const appendedReady = await page.waitFor(`document.querySelectorAll('.result-group').length === 45 && document.querySelector('.search-more-wrap') === null`, 9000);
    check('search batch 1440: 继续搜索 appends the remaining batch', appendedReady);
    const batchAfter = await page.evaluate(`(() => {
      const meta = document.querySelector('.search-head .page-meta');
      const groups = Array.from(document.querySelectorAll('.result-group'));
      const marks = (root) => Array.from(root.querySelectorAll('mark')).map((mark) => mark.textContent.toLowerCase());
      return {
        groupCount: groups.length,
        metaLabels: Array.from(meta?.querySelectorAll('.badge-label') || []).map((el) => el.textContent),
        exact: meta?.getAttribute('data-search-exact'),
        state: document.querySelector('.page-body')?.getAttribute('data-search-state'),
        more: document.querySelector('.search-more-wrap') !== null,
        appendedNames: groups.slice(40).map((group) => group.querySelector('.result-name')?.textContent),
        appendedTitleMarks: groups.slice(40).map((group) => marks(group.querySelector('.result-head'))),
        appendedSnippetMarks: groups.slice(40).map((group) => marks(group.querySelector('.hit-snippet'))),
        iconMarks: document.querySelectorAll('.result-head .icon mark').length,
        badgeMarks: document.querySelectorAll('.result-head .badge mark').length,
      };
    })()`);
    measurements.searchBatch.afterAppend = batchAfter;
    check('search batch 1440: totals become exact after append, button gone', batchAfter.groupCount === 45 && batchAfter.exact === '1' && batchAfter.state === 'exact' && !batchAfter.more && JSON.stringify(batchAfter.metaLabels) === JSON.stringify(['45 个文件', '50 条结果']), JSON.stringify(batchAfter.metaLabels));
    check('search batch 1440: appended rows highlighted in filename and snippet', batchAfter.appendedNames.every((name) => name.startsWith('batchneedle-')) && batchAfter.appendedTitleMarks.every((items) => items.length === 1) && batchAfter.appendedSnippetMarks.every((items) => items.length === 1) && batchAfter.iconMarks === 0 && batchAfter.badgeMarks === 0, JSON.stringify(batchAfter.appendedNames));
    await scrollTop(page);
    await shot(page, 'search-batch-appended-1440.png');

    await page.setViewport(390, 844);
    await page.goto(`${batchServer.url}/search?__mirador=search&q=batchneedle`);
    await page.waitFor(`document.querySelector('.search-more-wrap') !== null`, 5000);
    const batchMobile = await page.evaluate(`(() => {
      const wrap = document.querySelector('.search-more-wrap');
      const note = wrap.querySelector('.search-note').getBoundingClientRect();
      const button = wrap.querySelector('a.search-more').getBoundingClientRect();
      const label = wrap.querySelector('a.search-more span:last-child');
      const wr = wrap.getBoundingClientRect();
      return {
        groupCount: document.querySelectorAll('.result-group').length,
        noteAbove: note.bottom <= button.top + 1,
        noteCenter: Math.round(Math.abs((note.left + note.right) / 2 - (wr.left + wr.right) / 2)),
        buttonCenter: Math.round(Math.abs((button.left + button.right) / 2 - (wr.left + wr.right) / 2)),
        label: label?.textContent.trim() || '',
        labelDisplay: label ? getComputedStyle(label).display : 'missing',
        overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    })()`);
    measurements.searchBatch.mobile = batchMobile;
    check('search batch 390: continue area stays stacked, centered, within width', batchMobile.noteAbove && batchMobile.noteCenter <= 2 && batchMobile.buttonCenter <= 2 && batchMobile.label === '继续搜索' && batchMobile.labelDisplay !== 'none' && batchMobile.overflow, JSON.stringify(batchMobile));
    await shot(page, 'search-batch-first-390.png');
    await shot(page, 'search-batch-continue-390.png', '.search-more-wrap', 'center');

    await page.setViewport(1440, 900);
    await page.goto(`${batchServer.url}/search?__mirador=search&q=truncneedle`);
    const truncated = await page.evaluate(`(() => {
      const meta = document.querySelector('.search-head .page-meta');
      return {
        metaLabels: Array.from(meta?.querySelectorAll('.badge-label') || []).map((el) => el.textContent),
        truncated: document.querySelector('.page-body')?.getAttribute('data-search-truncated'),
        exact: meta?.getAttribute('data-search-exact'),
        more: document.querySelector('.search-more-wrap') !== null,
        hitCount: document.querySelectorAll('.result-group .hit').length,
        bodyHas5Plus: document.body.textContent.includes('5+ 条结果'),
        groupTruncated: document.querySelector('.result-group')?.getAttribute('data-truncated'),
      };
    })()`);
    measurements.searchBatch.truncated = truncated;
    check('search 1440: per-file truncation shows 已显示 + 5+ 条结果, no exact total', truncated.metaLabels.includes('已显示 1 个文件') && truncated.metaLabels.includes('已显示 5 条结果') && truncated.bodyHas5Plus && truncated.groupTruncated === '1' && truncated.truncated === '1' && truncated.exact !== '1' && !truncated.more, JSON.stringify(truncated));
    await shot(page, 'search-truncated-1440.png');
  } finally {
    await batchServer.stop().catch(() => {});
    await rm(batchDir, { recursive: true, force: true }).catch(() => {});
  }

  // -------------------------------------------------------------------------
  // 3. Format content preservation (#205): long.properties + mixed.yaml
  // -------------------------------------------------------------------------
  const sourceServer = await startServer({ root: join(FIXTURES, 'source/root'), noSettings: true });
  cleanup.push(() => sourceServer.stop());
  await page.setViewport(1440, 900);

  await page.goto(`${sourceServer.url}/format/long.properties`);
  await page.waitFor(`document.getElementById('format-toggle') !== null`, 5000);
  await clickAt(page, '#format-toggle');
  check('format long.properties: formatted view rendered', await page.waitFor(`document.querySelector('.source-format-view code') !== null && (document.querySelector('.source-format-view code')?.textContent || '').length > 0`, 9000));
  await sleep(350);
  const fmtLong = await page.evaluate(`(() => {
    const code = document.querySelector('.source-format-view code');
    const text = code?.textContent || '';
    const lines = text.split('\\n');
    return {
      text,
      lineCount: lines.length,
      endsWithNewline: text.endsWith('\\n'),
      commentLines: (text.match(/^# /gm) || []).length,
      hasAspxUrl: text.includes('aa752574(v=vs.85).aspx'),
      hasLongUrl: text.includes('width?with=query&and=more'),
      descriptionLength: (lines.find((line) => line.startsWith('description')) || '').length,
      gutterAnchors: document.querySelectorAll('.source-format-view .gutter a').length,
      lastLine: lines[lines.length - 1],
      trailingBlankLines: lines.slice(1).filter((line, index, all) => index === all.length - 1 && line.trim() === '').length,
    };
  })()`);
  measurements.formatLongProperties = fmtLong;
  check('format long.properties: stays 4 lines, no extra trailing line', fmtLong.lineCount === 4 && fmtLong.gutterAnchors === 4 && fmtLong.lastLine.startsWith('description') && fmtLong.lastLine.includes('=') && fmtLong.trailingBlankLines === 0 && !!fmtLong.lastLine, JSON.stringify({ lineCount: fmtLong.lineCount, gutterAnchors: fmtLong.gutterAnchors, lastLine: fmtLong.lastLine }));
  check('format long.properties: .aspx URL comment and long URL stay unbroken on one line', fmtLong.commentLines === 2 && fmtLong.hasAspxUrl && fmtLong.hasLongUrl && fmtLong.descriptionLength > 100, JSON.stringify({ commentLines: fmtLong.commentLines, hasAspxUrl: fmtLong.hasAspxUrl, hasLongUrl: fmtLong.hasLongUrl, descriptionLength: fmtLong.descriptionLength }));
  check('format long.properties: formatted text does not end with newline', fmtLong.endsWithNewline === false);
  await shot(page, 'format-long-properties-1440.png', '.source-format-view', 'center');

  await page.goto(`${sourceServer.url}/format/mixed.yaml`);
  await page.waitFor(`document.getElementById('format-toggle') !== null`, 5000);
  await clickAt(page, '#format-toggle');
  check('format mixed.yaml: formatted view rendered', await page.waitFor(`document.querySelector('.source-format-view code') !== null && (document.querySelector('.source-format-view code')?.textContent || '').length > 0`, 9000));
  await sleep(350);
  const fmtYaml = await page.evaluate(`(() => {
    const code = document.querySelector('.source-format-view code');
    const text = code?.textContent || '';
    const lines = text.split('\\n');
    return {
      text,
      lineCount: lines.length,
      endsWithNewline: text.endsWith('\\n'),
      gutterAnchors: document.querySelectorAll('.source-format-view .gutter a').length,
      lastLine: lines[lines.length - 1],
      singleName: text.includes("name: 'mirador'"),
      doubleOwner: text.includes('owner: "perry"'),
      normalizedQuote: text.includes('name: "mirador"') || text.includes("owner: 'perry'"),
      hostSingle: text.includes("host:'127.0.0.1'"),
      searchDouble: text.includes('"search"'),
      blockScalar: text.includes('  block scalar lines\\n  must keep their indentation\\n  exactly as written'),
      commentRaw: text.includes("# keep 'single' and \\"double\\" quotes verbatim: https://example.com/docs?view=1&mode=full"),
    };
  })()`);
  measurements.formatMixedYaml = fmtYaml;
  check('format mixed.yaml: single/double quotes and flow-style literals preserved', fmtYaml.singleName && fmtYaml.doubleOwner && !fmtYaml.normalizedQuote && fmtYaml.hostSingle && fmtYaml.searchDouble, JSON.stringify({ singleName: fmtYaml.singleName, doubleOwner: fmtYaml.doubleOwner, normalizedQuote: fmtYaml.normalizedQuote, hostSingle: fmtYaml.hostSingle, searchDouble: fmtYaml.searchDouble }));
  check('format mixed.yaml: block scalar and comment URL kept verbatim', fmtYaml.blockScalar && fmtYaml.commentRaw, JSON.stringify({ blockScalar: fmtYaml.blockScalar, commentRaw: fmtYaml.commentRaw }));
  check('format mixed.yaml: no extra trailing line, line numbers match', fmtYaml.endsWithNewline === false && fmtYaml.gutterAnchors === fmtYaml.lineCount && fmtYaml.lastLine === '  exactly as written', JSON.stringify({ lineCount: fmtYaml.lineCount, gutterAnchors: fmtYaml.gutterAnchors, lastLine: fmtYaml.lastLine }));
  await shot(page, 'format-mixed-yaml-1440.png', '.source-format-view', 'center');
  await sourceServer.stop();

  // -------------------------------------------------------------------------
  // 4. Nested archives (#208): depth notice, breadcrumb, folder download
  // -------------------------------------------------------------------------
  const archivesServer = await startServer({ root: join(FIXTURES, 'archives/root'), noSettings: true });
  cleanup.push(() => archivesServer.stop());
  await page.setViewport(1440, 900);
  await page.goto(`${archivesServer.url}/nested.zip/inner.zip/`);
  await page.waitFor(`document.querySelectorAll('.dir-row').length > 0`, 6000);
  const nestedDir = await page.evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('.dir-row'));
    const notice = document.querySelector('.archive-depth-notice');
    return {
      rows: rows.map((row) => ({
        kind: row.dataset.kind,
        name: row.querySelector('.nm')?.textContent,
        zip: Boolean(row.querySelector('[data-zip]')),
        zipHref: row.querySelector('[data-zip]')?.getAttribute('href') || '',
        zipAria: row.querySelector('[data-zip]')?.getAttribute('aria-label') || '',
      })),
      notice: (notice?.textContent || '').replace(/\\s+/g, ' ').trim(),
      crumbs: Array.from(document.querySelectorAll('.crumbs a, .crumbs .current')).map((el) => ({ text: el.textContent.trim(), href: el.getAttribute('href') || '', current: el.classList.contains('current') })),
      overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      scrollWidth: document.documentElement.scrollWidth,
    };
  })()`);
  measurements.nestedArchiveDirectory = nestedDir;
  const nestedDocsRow = nestedDir.rows.find((row) => row.name === 'docs');
  check('nested archive 1440: depth-limit notice shown at layer 2', nestedDir.notice.includes('最深嵌套层（2 层）') && nestedDir.notice.includes('按普通文件提供下载'), nestedDir.notice);
  check('nested archive 1440: breadcrumb marks nested.zip / inner.zip', nestedDir.crumbs.some((item) => item.href === '/nested.zip/') && nestedDir.crumbs.some((item) => item.current && item.text === 'inner.zip' && item.href === ''), JSON.stringify(nestedDir.crumbs));
  check('nested archive 1440: docs folder row exposes nested folder zip download', Boolean(nestedDocsRow && nestedDocsRow.zip && nestedDocsRow.zipHref === '/nested.zip/inner.zip/docs/?download=zip' && nestedDocsRow.zipAria === '打包下载 docs'), JSON.stringify(nestedDocsRow));
  check('nested archive 1440: file rows never get folder-zip buttons', nestedDir.rows.filter((row) => row.kind === 'file').every((row) => !row.zip), JSON.stringify(nestedDir.rows.filter((row) => row.kind === 'file').map((row) => row.name)));
  check('nested archive 1440: no horizontal overflow', nestedDir.overflow, `scrollWidth=${nestedDir.scrollWidth}`);
  await shot(page, 'archive-nested-dir-1440.png');

  const boundary = await fetch(`${archivesServer.url}/nested.zip/inner.zip/deep.zip`);
  const boundaryBytes = Buffer.from(await boundary.arrayBuffer());
  check('archive depth boundary: deep.zip is an ordinary inline zip', boundary.status === 200 && (boundary.headers.get('content-type') || '').includes('application/zip') && boundaryBytes.subarray(0, 2).toString('latin1') === 'PK' && !(boundary.headers.get('content-disposition') || ''), JSON.stringify({ status: boundary.status, type: boundary.headers.get('content-type'), disposition: boundary.headers.get('content-disposition') }));
  const deeperSlash = await fetchText(`${archivesServer.url}/nested.zip/inner.zip/deep.zip/`);
  const deeperEntry = await fetchText(`${archivesServer.url}/nested.zip/inner.zip/deep.zip/deep.md`);
  check('archive depth boundary: deeper dirs/entries are 404', deeperSlash.status === 404 && deeperEntry.status === 404, JSON.stringify({ slash: deeperSlash.status, entry: deeperEntry.status }));
  const prepared = await fetchText(`${archivesServer.url}/nested.zip/inner.zip/docs/?download=zip&prepare=1`);
  let preparedJson = {};
  try { preparedJson = JSON.parse(prepared.text); } catch { /* recorded below */ }
  const zipRes = await fetch(`${archivesServer.url}/nested.zip/inner.zip/docs/?download=zip&token=${encodeURIComponent(preparedJson.token || '')}`);
  const zipBytes = Buffer.from(await zipRes.arrayBuffer());
  check('nested archive: folder zip prepare/token downloads docs.zip', prepared.status === 200 && preparedJson.name === 'docs.zip' && Boolean(preparedJson.token) && zipRes.status === 200 && (zipRes.headers.get('content-disposition') || '').includes('docs.zip') && zipBytes.subarray(0, 2).toString('latin1') === 'PK' && zipBytes.includes(Buffer.from('docs/a.md')) && zipBytes.includes(Buffer.from('docs/sub/b.md')), JSON.stringify({ prepare: prepared.status, name: preparedJson.name, status: zipRes.status, disposition: zipRes.headers.get('content-disposition') }));

  await page.goto(`${archivesServer.url}/nested.zip/inner.zip/note.md`);
  await page.waitFor(`document.querySelector('.crumbs') !== null`, 5000);
  const notePage = await page.evaluate(`(() => ({
    crumbs: Array.from(document.querySelectorAll('.crumbs a, .crumbs .current')).map((el) => ({ text: el.textContent.trim(), href: el.getAttribute('href') || '', current: el.classList.contains('current') })),
    image: document.querySelector('article img')?.getAttribute('src') || '',
    article: (document.querySelector('article')?.textContent || '').trim(),
  }))()`);
  measurements.nestedArchiveNote = notePage;
  check('nested archive note: breadcrumb chain is 站点 / nested.zip / inner.zip / note.md', JSON.stringify(notePage.crumbs.map((item) => item.href || 'current')) === JSON.stringify(['/', '/nested.zip/', '/nested.zip/inner.zip/', 'current']) && notePage.crumbs.some((item) => item.current && item.text === 'note.md'), JSON.stringify(notePage.crumbs.map((item) => ({ text: item.text, href: item.href }))));
  check('nested archive note: relative image still resolves inside inner.zip', notePage.image === '/nested.zip/inner.zip/pic.png', notePage.image);
  await scrollTop(page);
  await shot(page, 'archive-nested-breadcrumb-1440.png');

  await page.goto(`${archivesServer.url}/nested.zip/inner.zip/docs/`);
  await page.waitFor(`document.querySelector('a[data-zip]') !== null`, 5000);
  const nestedDocs = await page.evaluate(`(() => {
    const link = document.querySelector('a[data-zip]');
    return {
      zipHref: link?.getAttribute('href') || '',
      zipAria: link?.getAttribute('aria-label') || '',
      crumbs: Array.from(document.querySelectorAll('.crumbs a, .crumbs .current')).map((el) => ({ text: el.textContent.trim(), href: el.getAttribute('href') || '', current: el.classList.contains('current') })),
      overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    };
  })()`);
  measurements.nestedArchiveDocs = nestedDocs;
  check('nested archive docs dir: sub folder download button points at nested virtual folder', nestedDocs.zipHref === '/nested.zip/inner.zip/docs/sub/?download=zip' && nestedDocs.zipAria === '打包下载 sub', JSON.stringify(nestedDocs));
  await shot(page, 'archive-nested-folder-zip-1440.png');

  await page.setViewport(390, 844);
  await page.goto(`${archivesServer.url}/nested.zip/inner.zip/`);
  await page.waitFor(`document.querySelectorAll('.dir-row').length > 0`, 5000);
  const nestedMobile = await page.evaluate(`(() => {
    const notice = document.querySelector('.archive-depth-notice');
    const nr = notice?.getBoundingClientRect();
    const zipLink = document.querySelector('.dir-row[data-kind="dir"] [data-zip]');
    const zr = zipLink?.getBoundingClientRect();
    return {
      noticeText: (notice?.textContent || '').replace(/\\s+/g, ' ').trim(),
      noticeVisible: Boolean(nr && nr.top >= 0 && nr.bottom <= window.innerHeight),
      zipVisible: Boolean(zr && zr.width > 0 && zr.height > 0),
      zipBox: zr ? { width: Math.round(zr.width), height: Math.round(zr.height) } : null,
      overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  })()`);
  measurements.nestedArchiveMobile = nestedMobile;
  check('nested archive 390: depth notice + folder download button visible, no overflow', nestedMobile.noticeText.includes('最深嵌套层（2 层）') && nestedMobile.zipVisible && nestedMobile.overflow, JSON.stringify(nestedMobile));
  await shot(page, 'archive-nested-dir-390.png');
  await archivesServer.stop();

  // -------------------------------------------------------------------------
  // 5. Settings (#199/#200): actual fallback port, editable root, save state
  // -------------------------------------------------------------------------
  // Short /tmp roots so the runtime card shows both roots without ellipsis.
  const settingsScratch = await mkdtemp(join('/tmp', 'qa410-'));
  settingsConfigDir = await mkdtemp(join(tmpdir(), 'qa410-settings-config-'));
  const rootA = join(settingsScratch, 'a');
  const rootB = join(settingsScratch, 'b');
  await mkdir(rootA, { recursive: true });
  await mkdir(rootB, { recursive: true });
  await writeFile(join(rootA, 'a-only.txt'), 'root A only\n');
  await writeFile(join(rootB, 'b-only.txt'), 'root B only\n');
  const realA = await realpath(rootA);
  const realB = await realpath(rootB);
  cleanup.push(() => rm(settingsScratch, { recursive: true, force: true }).catch(() => {}));
  cleanup.push(() => rm(settingsConfigDir, { recursive: true, force: true }).catch(() => {}));
  let occupiedPort = 0;
  let settingsStartError = null;
  for (let attempt = 0; attempt < 6 && !settingsServer; attempt += 1) {
    occupied = net.createServer();
    await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve));
    occupiedPort = occupied.address().port;
    try {
      settingsServer = await startServer({ root: realA, mode: 'none', configDir: settingsConfigDir, port: occupiedPort, portTries: 1, extraArgs: ['--profile', 'qa-feedback'] });
    } catch (error) {
      settingsStartError = error;
      await new Promise((resolve) => occupied.close(resolve));
      occupied = null;
    }
  }
  if (!settingsServer) throw settingsStartError;
  cleanup.push(() => settingsServer.stop());
  const settingsLink = newSettingsLink(settingsServer);
  await page.setViewport(1440, 900);
  await page.goto(settingsLink);
  check('settings: link opens the dedicated settings origin', await page.waitFor(`document.getElementById('settings-runtime-banner') !== null && location.pathname === '/settings'`, 8000));
  await sleep(300);
  const settingsInitial = await page.evaluate(`(() => ({
    runningRoot: document.getElementById('settings-running-root')?.textContent?.trim() || '',
    runningPort: document.getElementById('settings-running-main-port')?.textContent?.trim() || '',
    portState: document.getElementById('settings-running-main-port')?.parentElement?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    htmlPort: document.getElementById('settings-running-html-port')?.textContent?.trim() || '',
    settingsPort: document.getElementById('settings-running-settings-port')?.textContent?.trim() || '',
    rootInputValue: document.querySelector('input[name="root"]')?.value || '',
    rootInputReadonly: document.querySelector('input[name="root"]')?.readOnly ?? null,
    rootInputDisabled: document.querySelector('input[name="root"]')?.disabled ?? null,
    portInputValue: document.querySelector('input[name="port"]')?.value || '',
    savedState: document.getElementById('settings-saved-state')?.textContent?.trim() || '',
    profileText: document.querySelector('#settings-config-banner')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
  }))()`);
  measurements.settings = { occupiedPort, actualPort: settingsServer.port, initial: settingsInitial };
  check('settings: main port fell back to the actual bound port', settingsServer.port !== occupiedPort && settingsInitial.runningPort === String(settingsServer.port) && settingsInitial.portState.includes(`由 ${occupiedPort} 自动回退`) && settingsInitial.portInputValue === String(settingsServer.port), JSON.stringify({ occupiedPort, runningPort: settingsInitial.runningPort, portState: settingsInitial.portState }));
  const settingsOriginPort = new URL(settingsServer.settingsUrl).port;
  check('settings: runtime card shows actual HTML/settings auto ports', settingsInitial.settingsPort === settingsOriginPort && Number(settingsInitial.htmlPort) > settingsServer.port && settingsInitial.htmlPort !== settingsInitial.settingsPort, JSON.stringify({ htmlPort: settingsInitial.htmlPort, settingsPort: settingsInitial.settingsPort, settingsUrl: settingsServer.settingsUrl }));
  check('settings: runtime root and editable root field both show the running root', settingsInitial.runningRoot === realA && settingsInitial.rootInputValue === realA && settingsInitial.rootInputReadonly === false && settingsInitial.rootInputDisabled === false, JSON.stringify({ runningRoot: settingsInitial.runningRoot, rootInputValue: settingsInitial.rootInputValue, readonly: settingsInitial.rootInputReadonly }));
  await shot(page, 'settings-runtime-actual-port-1440.png', '#settings-runtime-banner', 'start');

  // Expand 服务 and edit the root field through the visible form.
  await clickAt(page, '.settings-group summary', 0);
  await page.waitFor(`document.querySelector('.settings-group')?.open === true`, 3000);
  await scrollTo(page, 'input[name="root"]', 'center');
  await sleep(200);
  await shot(page, 'settings-root-editable-1440.png');
  await page.evaluate(`(() => { const el = document.querySelector('input[name="root"]'); el.focus(); el.select(); })()`);
  await page.send('Input.insertText', { text: realB });
  await sleep(150);
  const rootEditedValue = await page.evaluate(`document.querySelector('input[name="root"]')?.value || ''`);
  check('settings: root field accepts the new root path', rootEditedValue === realB, rootEditedValue);

  await clickAt(page, 'form.settings-form button[type="submit"][value="save"]');
  const dialogOpen = await page.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 4000);
  check('settings: save opens the confirmation dialog', dialogOpen);
  const confirmInfo = await page.evaluate(`(() => {
    const dialog = document.getElementById('settings-confirm-dialog');
    return {
      title: dialog?.querySelector('#settings-confirm-title')?.textContent?.trim() || '',
      text: (dialog?.textContent || '').replace(/\\s+/g, ' ').trim(),
      confirmLabel: dialog?.querySelector('#settings-confirm-confirm')?.textContent?.trim() || '',
    };
  })()`);
  measurements.settings.confirmDialog = confirmInfo;
  check('settings: confirmation dialog lists the root change', confirmInfo.text.includes('根目录') && confirmInfo.text.includes(realB) && confirmInfo.confirmLabel === '确认保存', JSON.stringify({ title: confirmInfo.title, confirmLabel: confirmInfo.confirmLabel, hasRoot: confirmInfo.text.includes('根目录'), hasNewRoot: confirmInfo.text.includes(realB) }));
  await shot(page, 'settings-root-confirm-1440.png');

  await clickAt(page, '#settings-confirm-confirm');
  const afterSaveReady = await page.waitFor(`document.readyState === 'complete' && document.getElementById('settings-runtime-banner') !== null && document.getElementById('settings-confirm-dialog')?.open !== true && document.querySelector('input[name="root"]')?.value === ${JSON.stringify(realB)}`, 12000);
  check('settings: save-only reloads with the saved root in the form', afterSaveReady);
  await sleep(350);
  const settingsAfterSave = await page.evaluate(`(() => ({
    runningRoot: document.getElementById('settings-running-root')?.textContent?.trim() || '',
    savedRoot: document.getElementById('settings-saved-root')?.textContent?.trim() || '',
    savedState: document.getElementById('settings-saved-state')?.textContent?.trim() || '',
    pendingSummary: (document.getElementById('settings-pending-summary')?.textContent || '').replace(/\\s+/g, ' ').trim(),
    rootInputValue: document.querySelector('input[name="root"]')?.value || '',
    runtimeText: (document.getElementById('settings-runtime-banner')?.textContent || '').replace(/\\s+/g, ' ').trim(),
    overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
  }))()`);
  measurements.settings.afterSave = settingsAfterSave;
  check('settings: save-only keeps current running root and shows saved pending root', settingsAfterSave.runningRoot === realA && settingsAfterSave.savedRoot === realB && settingsAfterSave.rootInputValue === realB && settingsAfterSave.runtimeText.includes('已保存待重启：根目录') && settingsAfterSave.pendingSummary.includes('根目录'), JSON.stringify({ runningRoot: settingsAfterSave.runningRoot, savedRoot: settingsAfterSave.savedRoot, pendingSummary: settingsAfterSave.pendingSummary }));
  const rootAStatus = (await fetchText(`${settingsServer.url}/a-only.txt`)).status;
  const rootBStatus = (await fetchText(`${settingsServer.url}/b-only.txt`)).status;
  check('settings: save-only does not switch the served root before restart', rootAStatus === 200 && rootBStatus === 404, JSON.stringify({ rootA: rootAStatus, rootB: rootBStatus }));
  const settingsToml = await (await import('node:fs/promises')).readFile(join(settingsConfigDir, 'instances', 'qa-feedback', 'settings.toml'), 'utf8').catch(() => '');
  check('settings: profile settings.toml persists the edited root', settingsToml.includes(`root = "${realB}"`), `toml has root=${settingsToml.includes(`root = "${realB}"`)}`);
  await scrollTo(page, '#settings-runtime-banner', 'start');
  await shot(page, 'settings-root-pending-1440.png');

  await page.setViewport(390, 844);
  await scrollTo(page, '#settings-runtime-banner', 'start');
  await sleep(200);
  const settingsMobile = await page.evaluate(`(() => ({
    overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    runningRoot: document.getElementById('settings-running-root')?.textContent?.trim() || '',
    savedRoot: document.getElementById('settings-saved-root')?.textContent?.trim() || '',
  }))()`);
  measurements.settings.mobile = settingsMobile;
  check('settings 390: pending root state visible, no horizontal overflow', settingsMobile.overflow && settingsMobile.runningRoot === realA && settingsMobile.savedRoot === realB, JSON.stringify(settingsMobile));
  await shot(page, 'settings-root-pending-390.png');
  await page.setViewport(1440, 900);

  // -------------------------------------------------------------------------
  // 6. `mirador instances`: TTY (60/120/300), plain TSV, --json (#197)
  // -------------------------------------------------------------------------
  const instancesConfigDir = await mkdtemp(join(tmpdir(), 'qa410-instances-'));
  cleanup.push(() => rm(instancesConfigDir, { recursive: true, force: true }).catch(() => {}));
  const longRoot = join(instancesConfigDir, 'workspace', 'instances', 'root');
  await mkdir(longRoot, { recursive: true });
  await writeFile(join(longRoot, 'hello.txt'), 'hello\n');
  const instancesServer = await startServer({ root: longRoot, mode: 'trusted', configDir: instancesConfigDir, noSettings: true });
  cleanup.push(() => instancesServer.stop());
  try {
    const canonicalRoot = await realpath(longRoot);
    const cliEnv = { ...process.env, MIRADOR_CONFIG_DIR: instancesConfigDir };
    const plain = spawnSync(BIN, ['instances'], { env: cliEnv, encoding: 'utf8', timeout: 20000 });
    await writeFile(join(INSTANCES_OUT, 'instances-plain.tsv.txt'), plain.stdout);
    const plainLines = plain.stdout.trimEnd().split('\n');
    const plainFields = (plainLines[1] || '').split('\t');
    check('instances non-TTY: 7-column TSV with full values', plain.status === 0 && plainLines.length === 2 && plainLines[0] === '运行码\t类型\t配置标识\t根目录\t主地址\t设置页地址\t配置目录' && plainFields.length === 7 && plainFields[3] === canonicalRoot && plainFields[5] === `未启动（mirador settings-link ${instancesServer.runtimeCode}）` && plainFields[2] === '无（内存配置）' && plainFields[6] === '—', JSON.stringify({ header: plainLines[0], fields: plainFields.length }));

    const jsonRun = spawnSync(BIN, ['instances', '--json'], { env: cliEnv, encoding: 'utf8', timeout: 20000 });
    await writeFile(join(INSTANCES_OUT, 'instances.json.txt'), jsonRun.stdout);
    let jsonRows = [];
    try { jsonRows = JSON.parse(jsonRun.stdout); } catch { jsonRows = []; }
    const jsonRow = jsonRows.find((row) => row.code === instancesServer.runtimeCode) || {};
    check('instances --json: full root, not-started state and next-step command', jsonRun.status === 0 && jsonRow.root === canonicalRoot && jsonRow.settings_started === false && jsonRow.settings_origin === '' && jsonRow.settings_link_command === `mirador settings-link ${instancesServer.runtimeCode}` && jsonRow.kind === 'ephemeral' && jsonRow.kind_label === '临时', JSON.stringify({ settings_started: jsonRow.settings_started, settings_link_command: jsonRow.settings_link_command }));

    const runTty = (columns, configDir) => {
      const res = spawnSync('expect', [join(REPO, 'tests/instances-tty.exp')], {
        env: { ...process.env, BIN, CONFIG_DIR: configDir, COLUMNS: String(columns) },
        encoding: 'utf8',
        timeout: 20000,
      });
      return { status: res.status, text: cleanTty(res.stdout) };
    };
    const writeTty = async (name, run) => writeFile(join(INSTANCES_OUT, name), run.text);
    const narrow = runTty(60, instancesConfigDir);
    await writeTty('instances-tty-60.txt', narrow);
    const narrowLines = narrow.text.split('\n').filter((line) => line.trim().length > 0);
    check('instances TTY 60: narrow summary layout, truncation, next step within width', narrow.status === 0 && narrow.text.includes(`运行码 ${instancesServer.runtimeCode} · 临时`) && narrow.text.includes('根目录') && narrow.text.includes('设置页地址') && narrow.text.includes('未启动') && narrow.text.includes(`mirador settings-link ${instancesServer.runtimeCode}`) && narrow.text.includes('…') && narrow.text.includes('--json') && !narrow.text.includes(canonicalRoot) && narrowLines.every((line) => ttyWidth(line) <= 60), `maxWidth=${Math.max(...narrowLines.map(ttyWidth))}`);

    const medium = runTty(120, instancesConfigDir);
    await writeTty('instances-tty-120.txt', medium);
    const mediumLines = medium.text.split('\n').filter((line) => line.trim().length > 0);
    check('instances TTY 120: aligned table header, truncation and next step within width', medium.status === 0 && medium.text.includes('设置页地址') && medium.text.includes('…') && medium.text.includes(`设置页未启动：运行 mirador settings-link ${instancesServer.runtimeCode}`) && medium.text.includes('--json') && !medium.text.includes(canonicalRoot) && mediumLines.every((line) => ttyWidth(line) <= 120), `maxWidth=${Math.max(...mediumLines.map(ttyWidth))}`);

    const wide = runTty(300, instancesConfigDir);
    await writeTty('instances-tty-300.txt', wide);
    check('instances TTY 300: wide table keeps the full long root and next step', wide.status === 0 && wide.text.includes('运行码') && wide.text.includes(canonicalRoot) && wide.text.includes('未启动') && wide.text.includes(`mirador settings-link ${instancesServer.runtimeCode}`), JSON.stringify({ width: Math.max(...wide.text.split('\n').map(ttyWidth)) }));

    // Same commands against the settings-started profile instance from section 5.
    const startedJson = spawnSync(BIN, ['instances', '--json'], { env: { ...process.env, MIRADOR_CONFIG_DIR: settingsConfigDir }, encoding: 'utf8', timeout: 20000 });
    await writeFile(join(INSTANCES_OUT, 'instances-settings-started.json.txt'), startedJson.stdout);
    let startedRows = [];
    try { startedRows = JSON.parse(startedJson.stdout); } catch { startedRows = []; }
    const startedRow = startedRows.find((row) => row.code === settingsServer.runtimeCode) || {};
    check('instances --json: settings-started instance exposes origin and link command', startedJson.status === 0 && startedRow.settings_started === true && startedRow.settings_origin === settingsServer.settingsUrl && startedRow.settings_link_command === `mirador settings-link ${settingsServer.runtimeCode}`, JSON.stringify({ settings_started: startedRow.settings_started, settings_origin: startedRow.settings_origin }));

    const startedTty = runTty(300, settingsConfigDir);
    await writeTty('instances-settings-started-tty-300.txt', startedTty);
    check('instances TTY: settings-started row shows the actual settings origin', startedTty.status === 0 && startedTty.text.includes(settingsServer.settingsUrl) && startedTty.text.includes(settingsServer.runtimeCode), JSON.stringify({ settingsUrl: settingsServer.settingsUrl }));
  } finally {
    await instancesServer.stop().catch(() => {});
  }
} catch (error) {
  console.error('CAPTURE ERROR:', error?.stack || error);
  checks.push({ name: 'capture script completed', ok: false, detail: String(error?.message || error) });
  process.exitCode = 1;
} finally {
  try { await browser.close(); } catch { /* ignore */ }
  if (occupied) await new Promise((resolve) => occupied.close(resolve)).catch(() => {});
  for (const stop of cleanup.reverse()) {
    try { await stop(); } catch { /* ignore */ }
  }
  const passed = checks.filter((item) => item.ok).length;
  const failed = checks.length - passed;
  const lines = checks.map((item) => `${item.ok ? 'ok  ' : 'FAIL'} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  await writeFile(join(OUT, 'checks.txt'), lines.join('\n') + `\n\nPASS=${passed} FAIL=${failed}\n`);
  await writeFile(join(OUT, 'measurements.json'), JSON.stringify({ generatedAt: new Date().toISOString(), binary: BIN, passed, failed, checks, measurements }, null, 2) + '\n');
  console.log(`\nQA capture: PASS=${passed} FAIL=${failed}`);
  if (failed) process.exitCode = 1;
}
