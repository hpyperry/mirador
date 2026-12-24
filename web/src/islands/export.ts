import { COPY_FEEDBACK_MS, copyWithFeedback, createCopyGlyph } from '../copy-feedback';
import { abortAfter, showToast } from '../utils';
import { bindHelpTip, createInfoGlyph, type HelpTipHandle } from '../help-tip';
import { resolvedPalette, resolvedTheme } from '../theme';
import { pushLayer } from '../ui/layers';
import { showLoading, type LoadingHandle } from '../ui/loading';
import { openModal, type ModalHandle } from '../ui/modal';
import { highlightInWorker } from '../worker-highlight';
import { DEFAULT_EXPORT_MAX_BYTES, ExportBudget, EXPORT_FETCH_TIMEOUT_MS, IMAGE_WAIT_MS, MAX_AREA, MAX_SCALE, MAX_SIDE, ExportLinkIssue, ExportIssues, createExportIssues, createExportBudget, readExportMaxBytes, readExportMaxPages, readExportMaxDepth, embedImages, collectCss, paletteFor, embeddedExportFontFaces, needsItalicFont, needsMonoFont, collectExportCss, prepareCodeBlocks, exportRuntimeScript } from './export/embed';
import { BuildResult, ExportDoc, normalizeDocKey, collectDocLinks, rewriteDocLinks, embedStylesheets, embedScripts, absolutizeAttributes, rewriteStyleAttributes, highlightMarkdownCode, countMediaElements, serializeHtmlDocument, fetchLinkedDoc } from './export/assets';


/** Walk the link graph from the root article, fetching linked docs. */
async function collectExportPages(
  article: HTMLElement,
  maxPages: number,
  maxDepth: number,
  followLinks: boolean,
  budget: ExportBudget,
  issues: ExportIssues,
  advance: (value: number, label: string) => void,
): Promise<ExportDoc[]> {
  const base = window.location.origin + window.location.pathname;
  const rootKey = normalizeDocKey(new URL(base).pathname);
  const rootClone = article.cloneNode(true) as HTMLElement;
  rootClone.querySelectorAll('.media-viewer, .totop').forEach((node) => node.remove());
  const pages: ExportDoc[] = [{
    id: 1,
    key: rootKey,
    kind: 'markdown',
    base,
    depth: 0,
    markdown: rootClone,
  }];
  const pageIds = new Map<string, number>([[rootKey, 1]]);
  const skipped = new Set<string>();
  const queue: ExportDoc[] = [pages[0]];
  let nextId = 2;
  let processedLinks = 0;
  const bumpCollect = (): void => {
    processedLinks += 1;
    const ratio = processedLinks / (processedLinks + 8);
    advance(0.1 + 0.25 * ratio, `收集链接文档（${Math.max(0, pages.length - 1)} 篇）`);
  };

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (!followLinks) continue;
    const rootNode: ParentNode = current.kind === 'markdown' ? current.markdown! : current.htmlDoc!;
    const links = collectDocLinks(rootNode, current.base);
    for (const link of links) {
      if (pageIds.has(link.key) || skipped.has(link.key)) continue;
      bumpCollect();
      const nextDepth = current.depth + 1;
      if (maxDepth > 0 && nextDepth > maxDepth) {
        issues.limitReached = true;
        issues.pages += 1;
        issues.linkIssues.push({ path: link.key, reason: 'depth-limit' });
        skipped.add(link.key);
        continue;
      }
      if (maxPages > 0 && pages.length - 1 >= maxPages) {
        issues.limitReached = true;
        issues.pages += 1;
        issues.linkIssues.push({ path: link.key, reason: 'page-limit' });
        skipped.add(link.key);
        continue;
      }
      skipped.add(link.key);
      const fetched = await fetchLinkedDoc(link, budget);
      if (!fetched.ok) {
        issues.pages += 1;
        issues.linkIssues.push({
          path: link.key,
          reason: fetched.reason,
          ...(fetched.status === undefined ? {} : { status: fetched.status }),
        });
        continue;
      }
      const entry: ExportDoc = {
        id: nextId,
        key: link.key,
        kind: link.kind === 'html' ? 'html' : 'markdown',
        base: fetched.base,
        depth: nextDepth,
        markdown: fetched.markdown,
        htmlDoc: fetched.htmlDoc,
      };
      nextId += 1;
      pageIds.set(link.key, entry.id);
      pages.push(entry);
      queue.push(entry);
    }
  }
  return pages;
}

/** Embed images/styles/scripts for every collected page. */
async function embedPageResources(
  pages: ExportDoc[],
  budget: ExportBudget,
  issues: ExportIssues,
  advance: (value: number, label: string) => void,
): Promise<void> {
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = pages[pageIndex];
    const pageLabel = `内嵌资源（${pageIndex + 1}/${pages.length}）`;
    advance(0.36 + (0.42 * pageIndex) / pages.length, pageLabel);
    if (page.kind === 'markdown') {
      const markdown = page.markdown!;
      await highlightMarkdownCode(markdown);
      await embedImages(markdown, page.base, budget, issues);
      rewriteDocLinks(markdown, page.base, page.id, pageIdsFor(pages));
      prepareCodeBlocks(markdown);
      issues.media += countMediaElements(markdown);
    } else {
      const doc = page.htmlDoc!;
      await embedImages(doc, page.base, budget, issues);
      await embedStylesheets(doc, page.base, budget, issues);
      await embedScripts(doc, page.base, budget, issues);
      await rewriteStyleAttributes(doc, page.base, budget, issues);
      absolutizeAttributes(doc, page.base, [
        'audio[src]',
        'video[src]',
        'audio source[src]',
        'video source[src]',
        'track[src]',
        'iframe[src]',
        'frame[src]',
        'embed[src]',
        'object[data]',
        'video[poster]',
        'link[href]',
        'area[href]',
      ]);
      rewriteDocLinks(doc, page.base, page.id, pageIdsFor(pages));
      issues.media += countMediaElements(doc);
    }
    advance(0.36 + (0.42 * (pageIndex + 1)) / pages.length, pageLabel);
  }
}

function pageIdsFor(pages: ExportDoc[]): Map<string, number> {
  return new Map(pages.map((page) => [page.key, page.id]));
}

/** Final standalone document around the rendered root article. */
function exportDocumentHtml(
  title: string,
  css: string,
  extra: string,
  scope: HTMLElement,
  runtimePages: unknown[],
  theme: string,
  palette: string,
): string {
  return `<!doctype html><html lang="zh-CN" class="no-export-js" data-theme="${theme}" data-palette="${palette}">` +
    `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>${css}\n${extra}</style></head>` +
    `<body>${scope.outerHTML}${exportRuntimeScript(runtimePages)}</body></html>`;
}

/** Print-oriented styles and embedded font faces for the exported file. */
async function exportExtraCss(cssScope: HTMLElement): Promise<string> {
  const fontFaces = await embeddedExportFontFaces(needsItalicFont(cssScope), needsMonoFont(cssScope));
  return `
${fontFaces}
html, body { height: auto; overflow: visible; }
html { background: var(--surface); } body { margin: 0; background: var(--surface); color: var(--fg); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body > .doc-prose { padding: 0 16px 48px; }
.doc-prose .markdown-body { max-width: min(1200px, calc(100vw - 32px)); margin: 0 auto; padding: 25px 30px 40px; }
html.no-export-js .copy-btn { display: none; }
@media print {
  @page { margin: 16mm 14mm; }
  html { color-scheme: light; } html, body { background: #ffffff !important; color: var(--fg) !important; }
  .code-bar, .copy-btn { display: none; } body > .doc-prose { padding: 0; }
  .doc-prose .markdown-body { max-width: none; padding: 0; }
  /* 单文件导出不含 app.css 的 @media print；这里补齐表格打印兜底，避免宽表裁列/横向溢出。 */
  .markdown-body .table-scroll { overflow: visible !important; background: transparent !important; } .markdown-body table, .markdown-body .table-scroll > table { display: table !important; width: 100% !important; min-width: 0 !important; max-width: 100% !important; table-layout: fixed !important; overflow: visible !important; break-inside: auto; }
  .markdown-body th, .markdown-body td { min-width: 0 !important; white-space: normal !important; overflow-wrap: anywhere !important; word-break: break-word !important; } .markdown-body th *, .markdown-body td * { white-space: normal !important; overflow-wrap: anywhere !important; word-break: break-word !important; }
}`;
}

export async function buildStandaloneHtml(
  article: HTMLElement,
  title: string,
  maxBytes: number,
  maxPages: number,
  maxDepth: number,
  followLinks: boolean,
  onProgress?: (value: number, label: string) => void,
): Promise<BuildResult> {
  const issues = createExportIssues();
  const budget = createExportBudget(maxBytes, () => {
    issues.budgetExceeded = true;
  });
  const theme = resolvedTheme();
  const palette = resolvedPalette();
  let lastProgress = 0;
  const advance = (value: number, label: string): void => {
    if (!onProgress) return;
    lastProgress = Math.max(lastProgress, value);
    onProgress(lastProgress, label);
  };
  advance(0.05, '读取正文');
  const pages = await collectExportPages(article, maxPages, maxDepth, followLinks, budget, issues, advance);
  await embedPageResources(pages, budget, issues, advance);

  advance(0.8, '生成样式');
  const runtimePages = pages.map((page) => (
    page.kind === 'markdown'
      ? { id: page.id, kind: 'markdown', html: page.id === 1 ? '' : page.markdown!.outerHTML }
      : { id: page.id, kind: 'html', html: serializeHtmlDocument(page.htmlDoc!) }
  ));

  const scope = document.createElement('div');
  scope.className = 'doc-prose';
  scope.setAttribute('data-mirador-markdown', '1');
  scope.appendChild(pages[0].markdown!.cloneNode(true));
  const cssScope = document.createElement('div');
  cssScope.className = 'doc-prose';
  for (const page of pages) {
    if (page.kind === 'markdown') cssScope.appendChild(page.markdown!.cloneNode(true));
  }
  const css = collectExportCss({ root: cssScope, theme, palette });
  advance(0.86, '内嵌字体');
  const extra = await exportExtraCss(cssScope);
  const html = exportDocumentHtml(title, css, extra, scope, runtimePages, theme, palette);
  advance(0.9, '组装文件');
  return { html, issues };
}

interface ExportIssueGroup {
  label: string;
  hint: string;
  reason: string;
  advice: string;
  code: string;
  paths: string[];
}

interface ExportIssueReport {
  subtitle: string;
  message: string;
  groups: ExportIssueGroup[];
  feedback: string;
}

function formatExportLimitBytes(bytes: number): string {
  if (bytes <= 0) return '不限制';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} ${units[unit]}`;
}

function buildExportLinkIssueGroups(
  linkIssues: ExportLinkIssue[],
  maxBytes: number,
  maxPages: number,
  maxDepth: number,
): ExportIssueGroup[] {
  const groups = new Map<string, ExportIssueGroup>();
  for (const issue of linkIssues) {
    let key = issue.reason as string;
    let label = '';
    let hint = '';
    let reason = '';
    let advice = '';
    let code = '';
    if (issue.reason === 'http') {
      const status = issue.status ?? 0;
      key = `http:${status}`;
      code = status ? `HTTP ${status}` : 'HTTP 请求失败';
      if (status === 404) {
        label = '文档不存在或已移动';
        reason = '导出时需要读取该链接指向的文档，但服务器上没有找到它。该情况与导出设置无关。';
        advice = '请检查文档中的链接是否正确。如果这是站点内容问题，可反馈给文档维护者或站点管理员。';
      } else if (status === 401 || status === 403) {
        label = '没有访问权限';
        reason = '导出时没有权限读取该链接指向的文档。';
        advice = '请确认该链接是否需要登录或授权；如为公开文档，可将此信息反馈给站点管理员检查访问权限。';
      } else if (status >= 500) {
        label = '服务器暂时无法响应';
        reason = '服务器暂时无法响应读取该链接的请求。';
        advice = '请稍后重试；若问题持续，可将此信息反馈给站点管理员。';
      } else {
        label = '链接暂时无法访问';
        reason = '导出时无法读取该链接指向的文档。';
        advice = '请稍后重试；若问题持续，可将此信息反馈给站点管理员。';
      }
    } else if (issue.reason === 'timeout') {
      label = '读取超时';
      reason = '读取该链接文档时等待超过 3 秒，已跳过该文档。';
      advice = '请刷新页面后重试，或改用导出离线包。';
    } else if (issue.reason === 'network') {
      label = '网络连接失败';
      reason = '导出时未能连接到服务器。';
      advice = '请检查网络后重试；若问题持续，可将此信息反馈给站点管理员。';
    } else if (issue.reason === 'missing-content') {
      label = '页面中没有可导出的正文';
      reason = '该链接返回的页面中没有可供导出的正文内容。';
      advice = '请确认链接指向的是 Markdown 文档、HTML 页面或目录。';
    } else if (issue.reason === 'not-directory') {
      label = '链接目标不是文档或目录';
      reason = '该链接没有返回目录页面，无法作为目录内容内嵌。';
      advice = '请检查该链接是否正确。';
    } else if (issue.reason === 'page-limit') {
      label = '超过单文件页数上限';
      hint = `导出最大页数：当前 ${maxPages === 0 ? '不限制' : maxPages}（可在设置页「导出」分组调整）`;
      reason = '为保证导出的单文件可以正常打开，最多内嵌指定数量的链接文档；超出的文档将保留原地址。';
      advice = '可在设置页「导出」调高「导出最大页数」后重试，或改用导出离线包。';
    } else if (issue.reason === 'depth-limit') {
      label = '超过导出深度上限';
      hint = `导出最大深度：当前 ${maxDepth === 0 ? '不限制' : maxDepth}（可在设置页「导出」分组调整）`;
      reason = '链接文档的嵌套层级超过了导出最大深度，超出的文档将保留原地址。';
      advice = '可在设置页「导出」调高「导出最大深度」后重试，或改用导出离线包。';
    } else if (issue.reason === 'budget') {
      label = '超出导出资源上限';
      hint = `导出资源上限：当前 ${formatExportLimitBytes(maxBytes)}（可在设置页「导出」分组调整）`;
      reason = '导出时内嵌资源的总大小超过了导出资源上限，超出部分将保留原地址。';
      advice = '可在设置页「导出」调高「导出资源上限」后重试，或改用导出离线包。';
    }
    let group = groups.get(key);
    if (!group) {
      group = { label, hint, reason, advice, code, paths: [] };
      groups.set(key, group);
    }
    if (!group.paths.includes(issue.path)) group.paths.push(issue.path);
  }
  return [...groups.values()];
}

export function exportIssuesMessage(
  issues: ExportIssues,
  maxBytes: number,
  maxPages: number,
  maxDepth: number,
): ExportIssueReport | null {
  const parts: string[] = [];
  if (issues.images > 0) parts.push(`${issues.images} 张图片`);
  if (issues.styles > 0) parts.push(`${issues.styles} 项样式资源`);
  if (issues.scripts > 0) parts.push(`${issues.scripts} 个脚本`);
  if (issues.pages > 0) parts.push(`${issues.pages} 篇链接文档`);
  if (issues.media > 0) parts.push(`${issues.media} 个音视频`);
  if (parts.length === 0) return null;
  const reasons: string[] = [];
  if (issues.budgetExceeded) reasons.push('超出导出大小上限');
  if (issues.limitReached) reasons.push('超过链接文档页数或深度限制');
  const reason = reasons.length > 0 ? `（${reasons.join('，')}）` : '';
  const groups = buildExportLinkIssueGroups(issues.linkIssues, maxBytes, maxPages, maxDepth);
  if (issues.budgetExceeded && !groups.some((group) => group.label === '超出导出资源上限')) {
    groups.push({
      label: '部分资源超出导出资源上限',
      hint: `导出资源上限：当前 ${formatExportLimitBytes(maxBytes)}（可在设置页「导出」分组调整）`,
      reason: '部分图片、样式表、脚本或音视频资源超出导出资源上限，未能内嵌，将保留原地址。',
      advice: '可在设置页「导出」调高「导出资源上限」后重试，或改用导出离线包。',
      code: '',
      paths: [],
    });
  }
  const feedback = [
    '单文件 HTML 导出未内嵌内容反馈',
    `来源页面：${window.location.origin}${window.location.pathname}`,
    '',
    ...groups.flatMap((group) => [
      `【${group.label}】`,
      `原因：${group.reason}`,
      `建议：${group.advice}`,
      ...(group.code ? [`诊断信息：${group.code}`] : []),
      ...(group.paths.length ? ['未内嵌链接：', ...group.paths.map((path) => `- ${path}`)] : []),
      '',
    ]),
    `未内嵌汇总：${parts.join('、')}`,
    `导出设置：导出资源上限 ${formatExportLimitBytes(maxBytes)}；导出最大页数 ${maxPages === 0 ? '不限制' : maxPages}；导出最大深度 ${maxDepth === 0 ? '不限制' : maxDepth}`,
  ].join('\n');
  return {
    subtitle: `有 ${parts.join('、')}未内嵌${reason}。`,
    message: '继续导出会保留原地址，离线打开会缺失；也可改用导出离线包。仍要继续吗？',
    groups,
    feedback,
  };
}

function feedbackCopyButton(report: ExportIssueReport): HTMLButtonElement {
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'action export-confirm-copy';
  copy.id = 'export-confirm-copy';
  copy.setAttribute('aria-label', '复制反馈信息');
  const copyLabel = document.createElement('span');
  copyLabel.className = 'copy-label';
  copyLabel.textContent = '复制反馈信息';
  copy.append(createCopyGlyph(), copyLabel);
  copy.addEventListener('click', () => {
    void copyWithFeedback(copy, report.feedback, {
      onError: () => showToast('复制失败，请重试'),
    });
  });
  return copy;
}

export function confirmPartialExport(
  report: ExportIssueReport,
  returnFocus: HTMLElement | null,
): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'export-confirm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'export-confirm';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'export-confirm-title');
    dialog.setAttribute('aria-describedby', 'export-confirm-subtitle export-confirm-message');
    const head = document.createElement('div');
    head.className = 'export-confirm-head';
    const icon = document.createElement('span');
    icon.className = 'export-confirm-icon';
    icon.setAttribute('aria-hidden', 'true');
    const iconGlyph = document.createElement('span');
    iconGlyph.className = 'icon material-symbols-rounded';
    iconGlyph.setAttribute('data-icon', 'error');
    icon.appendChild(iconGlyph);
    const heading = document.createElement('div');
    heading.className = 'export-confirm-heading';
    const title = document.createElement('h2');
    title.className = 'export-confirm-title';
    title.id = 'export-confirm-title';
    title.textContent = '部分内容未内嵌';
    const subtitle = document.createElement('p');
    subtitle.className = 'export-confirm-desc';
    subtitle.id = 'export-confirm-subtitle';
    subtitle.textContent = report.subtitle;
    heading.append(title, subtitle);
    head.append(icon, heading);
    const text = document.createElement('p');
    text.className = 'export-confirm-message';
    text.id = 'export-confirm-message';
    text.textContent = report.message;
    const details = document.createElement('div');
    details.className = 'export-confirm-groups';
    details.id = 'export-confirm-groups';
    const infoHandles: HelpTipHandle[] = [];
    report.groups.forEach((group, index) => {
      const section = document.createElement('section');
      section.className = 'export-confirm-group';
      const head = document.createElement('div');
      head.className = 'export-confirm-group-head';
      const heading = document.createElement('h3');
      heading.className = 'export-confirm-group-title';
      heading.textContent = group.paths.length > 0 ? `${group.label}（${group.paths.length}）` : group.label;
      const info = document.createElement('span');
      info.className = 'settings-help export-confirm-info';
      info.id = `export-confirm-info-${index}`;
      info.tabIndex = 0;
      info.setAttribute('role', 'note');
      info.setAttribute('aria-label', `${group.label}：查看原因与建议`);
      info.appendChild(createInfoGlyph());
      head.append(heading, info);
      const list = document.createElement('ul');
      list.className = 'export-confirm-paths';
      for (const path of group.paths) {
        const item = document.createElement('li');
        item.textContent = path;
        list.appendChild(item);
      }
      section.append(head, list);
      if (group.hint) {
        const hint = document.createElement('p');
        hint.className = 'export-confirm-hint';
        hint.textContent = group.hint;
        section.appendChild(hint);
      }
      details.appendChild(section);
      const helpText = [
        `原因：${group.reason}`,
        `建议：${group.advice}`,
        ...(group.code ? [`诊断信息：${group.code}`] : []),
      ].join('\n');
      infoHandles.push(bindHelpTip(info, helpText, {
        onOpen: (host, tip) => {
          const rect = host.getBoundingClientRect();
          const width = tip.offsetWidth;
          const height = tip.offsetHeight;
          let left = rect.left - 8;
          if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
          if (left < 8) left = 8;
          let top = rect.bottom + 8;
          if (top + height > window.innerHeight - 8) top = rect.top - height - 8;
          if (top < 8) top = 8;
          tip.style.left = `${Math.round(left)}px`;
          tip.style.top = `${Math.round(top)}px`;
        },
      }));
    });
    const actions = document.createElement('div');
    actions.className = 'export-confirm-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'action';
    cancel.id = 'export-confirm-cancel';
    cancel.textContent = '取消';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'action primary';
    confirm.id = 'export-confirm-continue';
    confirm.textContent = '继续导出';
    if (report.groups.length > 0) actions.appendChild(feedbackCopyButton(report));
    actions.append(cancel, confirm);
    if (report.groups.length > 0) dialog.classList.add('has-details');
    dialog.append(head, text);
    if (report.groups.length > 0) dialog.appendChild(details);
    dialog.appendChild(actions);
    overlay.appendChild(dialog);

    const closeOpenInfo = (): void => {
      for (const handle of infoHandles) handle.close();
    };
    window.addEventListener('scroll', closeOpenInfo, true);
    window.addEventListener('resize', closeOpenInfo);
    let modal: ModalHandle | null = null;
    const close = (result: boolean): void => {
      window.removeEventListener('scroll', closeOpenInfo, true);
      window.removeEventListener('resize', closeOpenInfo);
      for (const handle of infoHandles) handle.dispose();
      overlay.remove();
      modal?.close();
      resolve(result);
    };
    cancel.addEventListener('click', () => close(false));
    confirm.addEventListener('click', () => close(true));
    document.body.appendChild(overlay);
    modal = openModal({
      id: 'export-confirm',
      overlay,
      dialog,
      initialFocus: cancel,
      returnFocus,
      onDismiss: () => close(false),
    });
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch] as string));
}

function waitForImages(root: HTMLElement): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'));
  return Promise.all(images.map((img) => new Promise<void>((resolve) => {
    if (img.complete) {
      resolve();
      return;
    }
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      img.removeEventListener('load', finish);
      img.removeEventListener('error', finish);
      resolve();
    };
    const timeout = window.setTimeout(finish, IMAGE_WAIT_MS);
    img.addEventListener('load', finish);
    img.addEventListener('error', finish);
  }))).then(() => undefined);
}

function inlineImages(source: HTMLElement, clone: HTMLElement): void {
  const originals = Array.from(source.querySelectorAll('img'));
  const copies = Array.from(clone.querySelectorAll('img'));
  originals.forEach((img, index) => {
    const copy = copies[index];
    if (!copy || !img.complete || !img.naturalWidth || !img.naturalHeight) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.drawImage(img, 0, 0);
      copy.removeAttribute('srcset');
      copy.src = canvas.toDataURL('image/png');
    } catch {
      // Keep the original source; the renderer will simply skip it.
    }
  });
}

function loadImage(svg: string): Promise<HTMLImageElement> {
  const image = new Image();
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法渲染导出图像'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

export function safeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned || 'document';
}

const DONE_MS = 500;
const doneTimers = new WeakMap<HTMLElement, number>();

/// Swap the action icon to a check, disable it briefly, then restore it.
/// The short lock prevents a second click/tap from firing the same action.
export function flashDone(target: HTMLElement): void {
  if (target.classList.contains('is-done')) return;
  const icon = target.querySelector<HTMLElement>('.icon');
  if (!icon) return;
  if (!target.dataset.originalIcon) target.dataset.originalIcon = icon.dataset.icon || '';
  icon.dataset.icon = 'check';
  target.classList.add('is-done');
  if (target instanceof HTMLButtonElement) {
    target.disabled = true;
  } else {
    target.setAttribute('aria-disabled', 'true');
  }
  const existing = doneTimers.get(target);
  if (existing) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    const current = target.querySelector<HTMLElement>('.icon');
    if (current && target.dataset.originalIcon) current.dataset.icon = target.dataset.originalIcon;
    target.classList.remove('is-done');
    target.removeAttribute('aria-disabled');
    if (target instanceof HTMLButtonElement) target.disabled = false;
    delete target.dataset.originalIcon;
    doneTimers.delete(target);
  }, DONE_MS);
  doneTimers.set(target, timer);
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Rendered {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  background: string;
}

export type Progress = (value: number, label: string, options?: { indeterminate?: boolean }) => void;

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else window.setTimeout(resolve, 0);
  });

async function renderCanvas(
  article: HTMLElement,
  theme: 'light' | 'dark',
  maxScale: number,
  progress: Progress,
): Promise<Rendered> {
  progress(0.02, '准备字体');
  await document.fonts.ready;
  progress(0.04, '等待图片');
  await waitForImages(article);

  const rect = article.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  if (!width) throw new Error('正文为空');

  progress(0.08, '复制正文');
  const clone = article.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.code-bar .copy-btn, .copy-btn, .media-viewer, .totop').forEach((node) => node.remove());
  inlineImages(article, clone);
  clone.style.maxWidth = 'none';
  clone.style.width = `${width}px`;
  clone.style.margin = '0';
  clone.style.background = 'transparent';
  clone.style.color = 'inherit';

  // 用真实 DOM 量克隆后的高度：原 article 位于 .doc-prose 内（padding-bottom:0），
  // 克隆体在导出 wrapper 中会套用基础 .markdown-body 的 padding，且末尾外边距不再
  // 折叠；继续用 article.scrollHeight 会在底部裁掉最后几行。
  progress(0.12, '测量高度');
  const measureHost = document.createElement('div');
  measureHost.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;';
  measureHost.appendChild(clone);
  document.body.appendChild(measureHost);
  const height = Math.ceil(clone.getBoundingClientRect().height);
  measureHost.removeChild(clone);
  measureHost.remove();
  if (!height) throw new Error('正文为空');

  const limit = Math.min(
    maxScale,
    MAX_SIDE / width,
    MAX_SIDE / height,
    Math.sqrt(MAX_AREA / (width * height)),
  );
  const scale = Math.floor(limit * 2) / 2;
  if (!Number.isFinite(scale) || scale < 1) {
    throw new Error('文档过长');
  }

  progress(0.16, '收集样式');
  const fontFaces = await embeddedExportFontFaces(needsItalicFont(article), needsMonoFont(article));
  const style = document.createElement('style');
  style.textContent = `${fontFaces}\n${collectCss()}`;

  const wrapper = document.createElement('div');
  wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  const bodyFont = getComputedStyle(document.body).font;
  const paletteVars = paletteFor(theme, resolvedPalette());
  const background = theme === 'dark' ? '#111317' : '#ffffff';
  wrapper.setAttribute(
    'style',
    `width:${width}px;background:${background};color:var(--fg);font:${bodyFont};${paletteVars}`,
  );
  wrapper.appendChild(style);
  wrapper.appendChild(clone);

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(wrapper)}` +
    `</foreignObject></svg>`;
  progress(0.26, '绘制画布');
  await nextFrame();
  const image = await loadImage(svg);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建画布');
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.drawImage(image, 0, 0);
  progress(0.5, '排版分页');
  await nextFrame();

  return { canvas, width, height, background };
}

export async function renderPng(article: HTMLElement, name: string, progress: Progress): Promise<void> {
  const { canvas } = await renderCanvas(article, 'light', MAX_SCALE, progress);
  progress(0.9, '编码图片');
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法生成图片');
  download(blob, `${safeName(name)}.png`);
}

interface ExportMenu {
  root: HTMLElement;
  single: HTMLButtonElement;
  offline: HTMLButtonElement;
  open: () => void;
  close: (restoreFocus?: boolean) => void;
  isOpen: () => boolean;
}

export function createExportMenu(button: HTMLButtonElement): ExportMenu {
  const root = document.createElement('div');
  root.className = 'export-menu';
  root.id = 'export-menu';
  root.setAttribute('role', 'menu');
  root.setAttribute('aria-label', '导出 HTML');
  root.hidden = true;

  const makeItem = (
    choice: 'single' | 'offline',
    title: string,
    description: string,
  ): HTMLButtonElement => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'export-choice';
    item.id = `export-${choice}`;
    item.dataset.exportChoice = choice;
    item.setAttribute('role', 'menuitem');
    const titleNode = document.createElement('span');
    titleNode.className = 'export-choice-title';
    titleNode.textContent = title;
    const descNode = document.createElement('span');
    descNode.className = 'export-choice-desc';
    descNode.textContent = description;
    item.append(titleNode, descNode);
    root.appendChild(item);
    return item;
  };

  const single = makeItem('single', '单文件 HTML', '当前文档与图片，导出为单个 HTML 文件');
  const offline = makeItem('offline', '离线包', '当前文档和可达资源，打包为 ZIP 文件');
  if (button.dataset.exportOfflineDisabled === '1' || !button.dataset.exportOfflineUrl) {
    offline.disabled = true;
    const desc = offline.querySelector<HTMLElement>('.export-choice-desc');
    if (desc) desc.textContent = '当前模式下不可用';
  }

  document.body.appendChild(root);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-controls', root.id);
  button.setAttribute('aria-expanded', 'false');

  let offLayer: (() => void) | null = null;
  const close = (restoreFocus = false): void => {
    if (root.hidden) return;
    root.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    offLayer?.();
    offLayer = null;
    if (restoreFocus) button.focus();
  };

  const open = (): void => {
    if (!root.hidden) return;
    root.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    offLayer = pushLayer({
      id: 'export-menu',
      contains: (target) => root.contains(target) || button.contains(target),
      onDismiss: (reason) => close(reason === 'escape'),
    });
    const rect = button.getBoundingClientRect();
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    const margin = 8;
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    let top = rect.bottom + 8;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - height - 8);
    }
    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${Math.round(top)}px`;
    single.focus({ preventScroll: true });
  };

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [single, offline].filter((item) => !item.disabled);
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    items[(current + delta + items.length) % items.length].focus();
  });

  return { root, single, offline, open, close, isOpen: () => !root.hidden };
}

/** Busy flag plus the shared loading dock for one export run. */

export { mountExport } from './export/run';
