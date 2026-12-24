import { abortAfter, showToast } from '../../utils';
import { highlightInWorker } from '../../worker-highlight';
import { EXPORT_FETCH_TIMEOUT_MS, ExportBudget, ExportLinkIssueReason, ExportIssues, reserveExportBytes, releaseExportBytes, IMAGE_EXTENSION_MIME, blobToDataUrl } from './embed';

export interface BuildResult {
  html: string;
  issues: ExportIssues;
}

export type ExportDocKind = 'markdown' | 'html';
export type ExportLinkKind = ExportDocKind | 'directory';

export interface ExportDoc {
  id: number;
  key: string;
  kind: ExportDocKind;
  base: string;
  depth: number;
  markdown?: HTMLElement;
  htmlDoc?: Document;
}

export interface ParsedDocLink {
  kind: 'keep' | 'anchor' | 'doc' | 'directory' | 'url';
  url?: string;
  key?: string;
  docKind?: ExportDocKind;
  fragment?: string;
}

export function normalizeDocKey(pathname: string): string {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // keep raw when percent-encoding is malformed
  }
  return decoded.startsWith('/') ? decoded : `/${decoded}`;
}

export function docKindFromPath(pathname: string): ExportDocKind | null {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // keep raw
  }
  const match = /\.([a-z0-9]+)$/i.exec(decoded);
  if (!match) return null;
  const ext = match[1].toLowerCase();
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'html' || ext === 'htm') return 'html';
  return null;
}

export function isInternalDocQuery(url: URL): boolean {
  return ['raw', 'download', 'view', 'open', '__mirador'].some((key) => url.searchParams.has(key));
}

export function parseDocLink(rawHref: string, docBase: string): ParsedDocLink {
  const trimmed = rawHref.trim();
  if (!trimmed) return { kind: 'keep' };
  if (trimmed.startsWith('#')) return { kind: 'anchor', fragment: trimmed.slice(1) };
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return { kind: 'keep' };
  let url: URL;
  try {
    url = new URL(trimmed, docBase);
  } catch {
    return { kind: 'keep' };
  }
  if (url.origin !== window.location.origin) return { kind: 'url', url: url.href };
  if (isInternalDocQuery(url)) return { kind: 'url', url: url.href };
  const docKind = docKindFromPath(url.pathname);
  if (!docKind) {
    const segments = url.pathname.split('/');
    const last = segments[segments.length - 1] || '';
    // Same-origin extensionless/relative links can be directories (`sub/` or
    // rewritten `/sub`). Keep `/` itself out to avoid following whole roots.
    if (url.pathname !== '/' && (url.pathname.endsWith('/') || !last.includes('.'))) {
      const keyPath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
      return {
        kind: 'directory',
        url: url.href,
        key: normalizeDocKey(keyPath),
        fragment: url.hash ? url.hash.slice(1) : '',
      };
    }
    return { kind: 'url', url: url.href };
  }
  return {
    kind: 'doc',
    url: url.href,
    key: normalizeDocKey(url.pathname),
    docKind,
    fragment: url.hash ? url.hash.slice(1) : '',
  };
}

export function pageHash(pageId: number, fragment = ''): string {
  if (!fragment) return `#p${pageId}`;
  let anchor = fragment;
  try {
    anchor = decodeURIComponent(fragment);
  } catch {
    // keep raw
  }
  return `#p${pageId}-${encodeURIComponent(anchor)}`;
}

export function collectDocLinks(root: ParentNode, docBase: string): Array<{ key: string; kind: ExportLinkKind; url: string; base: string }> {
  const found: Array<{ key: string; kind: ExportLinkKind; url: string; base: string }> = [];
  const seen = new Set<string>();
  for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const raw = anchor.getAttribute('href');
    if (!raw) continue;
    const parsed = parseDocLink(raw, docBase);
    if (parsed.kind !== 'doc' && parsed.kind !== 'directory') continue;
    if (!parsed.key || !parsed.url) continue;
    if (parsed.kind === 'doc' && !parsed.docKind) continue;
    if (seen.has(parsed.key)) continue;
    seen.add(parsed.key);
    const fetchUrl = new URL(parsed.url);
    fetchUrl.hash = '';
    found.push({
      key: parsed.key,
      kind: parsed.kind === 'directory' ? 'directory' : parsed.docKind!,
      url: fetchUrl.href,
      base: fetchUrl.href,
    });
  }
  return found;
}

export function rewriteDocLinks(root: ParentNode, docBase: string, currentId: number, pageIds: Map<string, number>): void {
  for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const raw = anchor.getAttribute('href');
    if (raw === null) continue;
    const parsed = parseDocLink(raw, docBase);
    if (parsed.kind === 'anchor') {
      anchor.setAttribute('href', pageHash(currentId, parsed.fragment || ''));
    } else if ((parsed.kind === 'doc' || parsed.kind === 'directory') && parsed.key) {
      const targetId = pageIds.get(parsed.key);
      if (targetId !== undefined) anchor.setAttribute('href', pageHash(targetId, parsed.fragment || ''));
      else if (parsed.url) anchor.setAttribute('href', parsed.url);
    } else if (parsed.kind === 'url' && parsed.url) {
      anchor.setAttribute('href', parsed.url);
    }
  }
}

export async function withExportTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = abortAfter(EXPORT_FETCH_TIMEOUT_MS);
  try {
    return await run(timeout.signal);
  } finally {
    timeout.cancel();
  }
}

export function reserveCssResult(budget: ExportBudget, before: number, css: string): boolean {
  const alreadyReserved = Math.max(0, budget.used - before);
  const total = new TextEncoder().encode(css).length;
  const extra = Math.max(0, total - alreadyReserved);
  if (!reserveExportBytes(budget, extra)) {
    budget.used = before;
    return false;
  }
  return true;
}

export const RESOURCE_EXTENSION_MIME: Record<string, string> = {
  ...IMAGE_EXTENSION_MIME,
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
};

export function normalizeResourceMime(value: string | null | undefined): string {
  if (!value) return '';
  const mime = value.split(';')[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime) ? mime : '';
}

export function resourceMimeFromUrl(url: string): string {
  try {
    const match = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname);
    return match ? RESOURCE_EXTENSION_MIME[match[1].toLowerCase()] || '' : '';
  } catch {
    return '';
  }
}

export async function fetchResourceAsDataUri(url: string, budget: ExportBudget, fallbackMime = ''): Promise<string | null> {
  try {
    const rawBlob = await withExportTimeout(async (signal) => {
      const response = await fetch(url, { credentials: 'same-origin', signal });
      if (!response.ok) throw new Error(`status ${response.status}`);
      return await response.blob();
    });
    const mime = normalizeResourceMime(rawBlob.type) || resourceMimeFromUrl(url) || fallbackMime;
    if (!mime) return null;
    const prefix = `data:${mime};base64,`;
    const estimate = prefix.length + Math.ceil(rawBlob.size / 3) * 4;
    if (!reserveExportBytes(budget, estimate)) return null;
    try {
      const typed = rawBlob.type === mime
        ? rawBlob
        : new Blob([await rawBlob.arrayBuffer()], { type: mime });
      const dataUrl = await blobToDataUrl(typed);
      if (!dataUrl.startsWith(prefix)) throw new Error('unexpected data uri');
      if (dataUrl.length > estimate) {
        if (!reserveExportBytes(budget, dataUrl.length - estimate)) {
          releaseExportBytes(budget, estimate);
          return null;
        }
      } else if (dataUrl.length < estimate) {
        releaseExportBytes(budget, estimate - dataUrl.length);
      }
      return dataUrl;
    } catch {
      releaseExportBytes(budget, estimate);
      return null;
    }
  } catch {
    return null;
  }
}

export function resolveHttpUrl(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || /^data:/i.test(trimmed)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, base).href;
  } catch {
    return null;
  }
}

export async function fetchStylesheetText(url: string): Promise<string | null> {
  try {
    return await withExportTimeout(async (signal) => {
      const response = await fetch(url, { credentials: 'same-origin', signal });
      if (!response.ok) return null;
      return await response.text();
    });
  } catch {
    return null;
  }
}

export async function rewriteCssText(
  cssText: string,
  cssUrl: string,
  budget: ExportBudget,
  stack: Set<string>,
  issues: ExportIssues,
): Promise<string> {
  let result = '';
  let lastIndex = 0;
  const importRegex = /@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?([^;]*);/gi;
  const imports: Array<{ index: number; end: number; target: string; media: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(cssText)) !== null) {
    imports.push({
      index: match.index,
      end: match.index + match[0].length,
      target: match[2],
      media: match[3].trim(),
    });
  }
  for (const item of imports) {
    result += cssText.slice(lastIndex, item.index);
    const absolute = resolveHttpUrl(item.target, cssUrl);
    if (!absolute) {
      result += cssText.slice(item.index, item.end);
    } else if (stack.has(absolute)) {
      issues.styles += 1;
      result += `@import url("${absolute}")${item.media ? ` ${item.media}` : ''};`;
    } else {
      const imported = await fetchStylesheetText(absolute);
      if (imported === null) {
        issues.styles += 1;
        result += `@import url("${absolute}")${item.media ? ` ${item.media}` : ''};`;
      } else {
        stack.add(absolute);
        const before = budget.used;
        const rewritten = await rewriteCssText(imported, absolute, budget, stack, issues);
        stack.delete(absolute);
        if (reserveCssResult(budget, before, rewritten)) {
          result += item.media ? `@media ${item.media} {\n${rewritten}\n}` : rewritten;
        } else {
          issues.styles += 1;
          result += `@import url("${absolute}")${item.media ? ` ${item.media}` : ''};`;
        }
      }
    }
    lastIndex = item.end;
  }
  result += cssText.slice(lastIndex);

  let output = '';
  let cursor = 0;
  const urlRegex = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;
  const urls: Array<{ index: number; end: number; target: string }> = [];
  while ((match = urlRegex.exec(result)) !== null) {
    urls.push({ index: match.index, end: match.index + match[0].length, target: match[2].trim() });
  }
  for (const item of urls) {
    output += result.slice(cursor, item.index);
    const target = item.target;
    if (/^(?:data:|#|about:|blob:)/i.test(target)) {
      output += result.slice(item.index, item.end);
    } else {
      const absolute = resolveHttpUrl(target, cssUrl);
      if (!absolute) {
        output += result.slice(item.index, item.end);
      } else {
        const embedded = await fetchResourceAsDataUri(absolute, budget);
        if (embedded === null) issues.styles += 1;
        output += `url("${embedded ?? absolute}")`;
      }
    }
    cursor = item.end;
  }
  output += result.slice(cursor);
  return output;
}

export async function embedStylesheets(
  doc: Document,
  base: string,
  budget: ExportBudget,
  issues: ExportIssues,
): Promise<void> {
  const links = Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'));
  for (const link of links) {
    const raw = link.getAttribute('href') || '';
    const absolute = resolveHttpUrl(raw, base);
    if (!absolute) continue;
    const text = await fetchStylesheetText(absolute);
    if (text === null) {
      issues.styles += 1;
      link.setAttribute('href', absolute);
      continue;
    }
    const before = budget.used;
    const rewritten = await rewriteCssText(text, absolute, budget, new Set<string>([absolute]), issues);
    if (!reserveCssResult(budget, before, rewritten)) {
      issues.styles += 1;
      link.setAttribute('href', absolute);
      continue;
    }
    const style = doc.createElement('style');
    for (const attr of Array.from(link.attributes)) {
      const name = attr.name.toLowerCase();
      if (name === 'href' || name === 'rel' || name === 'integrity' || name === 'crossorigin') continue;
      style.setAttribute(attr.name, attr.value);
    }
    style.textContent = rewritten;
    link.replaceWith(style);
  }
}

export async function embedScripts(
  doc: Document,
  base: string,
  budget: ExportBudget,
  issues: ExportIssues,
): Promise<void> {
  const scripts = Array.from(doc.querySelectorAll<HTMLScriptElement>('script[src]'));
  for (const script of scripts) {
    const raw = script.getAttribute('src') || '';
    const absolute = resolveHttpUrl(raw, base);
    if (!absolute) continue;
    const type = (script.getAttribute('type') || '').toLowerCase();
    if (type === 'module' || (type && !/^(?:text|application)\/(?:javascript|ecmascript|x-javascript)$/.test(type))) {
      issues.scripts += 1;
      script.setAttribute('src', absolute);
      continue;
    }
    try {
      const code = await withExportTimeout(async (signal) => {
        const response = await fetch(absolute, { credentials: 'same-origin', signal });
        if (!response.ok) throw new Error(`status ${response.status}`);
        return await response.text();
      }).catch(() => null);
      if (code === null) {
        issues.scripts += 1;
        script.setAttribute('src', absolute);
        continue;
      }
      const before = budget.used;
      if (!reserveExportBytes(budget, new TextEncoder().encode(code).length)) {
        budget.used = before;
        issues.scripts += 1;
        script.setAttribute('src', absolute);
        continue;
      }
      script.removeAttribute('src');
      script.removeAttribute('integrity');
      script.removeAttribute('crossorigin');
      script.textContent = code;
    } catch {
      issues.scripts += 1;
      script.setAttribute('src', absolute);
    }
  }
}

export function absolutizeAttributes(root: ParentNode, base: string, selectors: string[]): void {
  for (const selector of selectors) {
    for (const element of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      for (const name of ['src', 'href', 'data', 'poster']) {
        const raw = element.getAttribute(name);
        if (raw === null) continue;
        const absolute = resolveHttpUrl(raw, base);
        if (absolute) element.setAttribute(name, absolute);
      }
    }
  }
}

export async function rewriteStyleAttributes(
  root: ParentNode,
  base: string,
  budget: ExportBudget,
  issues: ExportIssues,
): Promise<void> {
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('[style*="url("]'))) {
    const style = element.getAttribute('style');
    if (!style) continue;
    const before = budget.used;
    const rewritten = await rewriteCssText(style, base, budget, new Set(), issues);
    if (reserveCssResult(budget, before, rewritten)) {
      element.setAttribute('style', rewritten);
    } else {
      issues.styles += 1;
    }
  }
}

export async function highlightMarkdownCode(root: HTMLElement): Promise<void> {
  const codes = Array.from(root.querySelectorAll<HTMLElement>('pre > code'));
  for (const code of codes) {
    const match = (code.className || '').match(/(?:^|\s)language-([\w-]+)/);
    if (!match) continue;
    if (!code.classList.contains('hljs')) {
      for (const lineSpan of Array.from(code.querySelectorAll('span.src-line'))) lineSpan.remove();
    }
    const text = code.textContent || '';
    if (text.length > 256 * 1024) {
      code.dataset.highlightSkipped = '1';
      continue;
    }
    if (code.classList.contains('hljs')) continue;
    const html = await highlightInWorker(text, match[1], 3000).catch(() => null);
    if (html) {
      code.innerHTML = html;
      code.classList.add('hljs');
    } else {
      code.dataset.highlightSkipped = '1';
    }
  }
}

export function countMediaElements(root: ParentNode): number {
  return root.querySelectorAll('audio, video').length;
}

export function serializeHtmlDocument(doc: Document): string {
  const doctype = doc.doctype ? `<!doctype ${doc.doctype.name}>` : '';
  return `${doctype}${doc.documentElement.outerHTML}`;
}

export function buildDirectoryArticle(source: Document, targetUrl: string): HTMLElement | null {
  const rows = Array.from(source.querySelectorAll<HTMLElement>('.dir-row'));
  const article = document.createElement('article');
  article.className = 'markdown-body';
  const url = new URL(targetUrl);
  const rawSegment = url.pathname.replace(/\/+$/, '').split('/').pop() || '目录';
  let dirName = rawSegment;
  try {
    dirName = decodeURIComponent(rawSegment);
  } catch {
    // keep raw when percent-encoding is malformed
  }
  const heading = document.createElement('h1');
  heading.textContent = url.pathname.endsWith('/') ? `${dirName}/` : dirName;
  article.appendChild(heading);
  if (rows.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = '这个目录是空的。';
    article.appendChild(empty);
    return article;
  }
  const list = document.createElement('ul');
  for (const row of rows) {
    const nameLink = row.querySelector<HTMLAnchorElement>('a.nm');
    if (!nameLink) continue;
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.setAttribute('href', nameLink.getAttribute('href') || '');
    link.textContent = nameLink.textContent || '';
    li.appendChild(link);
    const size = row.querySelector('.meta-size')?.textContent?.trim() || '';
    const time = row.querySelector('.meta-time')?.textContent?.trim() || '';
    const meta = [size, time].filter(Boolean).join(' · ');
    if (meta) {
      const span = document.createElement('span');
      span.textContent = ` — ${meta}`;
      li.appendChild(span);
    }
    list.appendChild(li);
  }
  article.appendChild(list);
  return article;
}

export type ExportLinkedDocResult =
  | { ok: true; markdown?: HTMLElement; htmlDoc?: Document; base: string }
  | { ok: false; reason: ExportLinkIssueReason; status?: number };

export async function fetchLinkedDoc(
  link: { key: string; kind: ExportLinkKind; url: string; base: string },
  budget: ExportBudget,
): Promise<ExportLinkedDocResult> {
  try {
    const requestUrl = new URL(link.url);
    if (link.kind === 'markdown' && !requestUrl.searchParams.has('__mirador')) {
      requestUrl.searchParams.set('__mirador', 'export');
    }
    const fetched = await withExportTimeout(async (signal) => {
      const response = await fetch(requestUrl.href, { credentials: 'same-origin', signal });
      if (!response.ok) return { ok: false as const, status: response.status };
      return { ok: true as const, text: await response.text(), url: response.url || requestUrl.href };
    });
    if (!fetched.ok) return { ok: false, reason: 'http', status: fetched.status };
    const parsed = new DOMParser().parseFromString(fetched.text, 'text/html');
    if (link.kind === 'markdown') {
      const article = parsed.querySelector('.markdown-body');
      if (!article) return { ok: false, reason: 'missing-content' };
      const clone = article.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('.media-viewer, .totop').forEach((node) => node.remove());
      if (!reserveExportBytes(budget, new TextEncoder().encode(clone.outerHTML).length)) {
        return { ok: false, reason: 'budget' };
      }
      return { ok: true, markdown: clone, base: link.base };
    }
    if (link.kind === 'directory') {
      if (parsed.body?.dataset.page !== 'dir') return { ok: false, reason: 'not-directory' };
      const finalUrl = new URL(fetched.url);
      if (!finalUrl.pathname.endsWith('/')) finalUrl.pathname += '/';
      finalUrl.search = '';
      finalUrl.hash = '';
      const article = buildDirectoryArticle(parsed, finalUrl.href);
      if (!article) return { ok: false, reason: 'missing-content' };
      if (!reserveExportBytes(budget, new TextEncoder().encode(article.outerHTML).length)) {
        return { ok: false, reason: 'budget' };
      }
      return { ok: true, markdown: article, base: finalUrl.href };
    }
    if (!reserveExportBytes(budget, new TextEncoder().encode(fetched.text).length)) {
      return { ok: false, reason: 'budget' };
    }
    return { ok: true, htmlDoc: parsed, base: link.base };
  } catch (error) {
    const name = (error as { name?: string } | null)?.name ?? '';
    return {
      ok: false,
      reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
    };
  }
}
