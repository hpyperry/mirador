import { COPY_FEEDBACK_MS, copyWithFeedback, createCopyGlyph } from '../../copy-feedback';
import { abortAfter, showToast } from '../../utils';

export const MAX_SIDE = 16000;
export const MAX_AREA = 120_000_000;
export const MAX_SCALE = 2;
export const IMAGE_WAIT_MS = 3000;
export const DEFAULT_EXPORT_MAX_BYTES = 50 * 1024 * 1024;
export const EXPORT_FETCH_TIMEOUT_MS = 3000;

export interface ExportBudget {
  limit: number;
  used: number;
  onExceeded?: () => void;
}

export type ExportLinkIssueReason =
  | 'http'
  | 'timeout'
  | 'network'
  | 'missing-content'
  | 'not-directory'
  | 'page-limit'
  | 'depth-limit'
  | 'budget';

export interface ExportLinkIssue {
  path: string;
  reason: ExportLinkIssueReason;
  status?: number;
}

export interface ExportIssues {
  images: number;
  styles: number;
  scripts: number;
  pages: number;
  media: number;
  budgetExceeded: boolean;
  limitReached: boolean;
  linkIssues: ExportLinkIssue[];
}

export function createExportIssues(): ExportIssues {
  return {
    images: 0,
    styles: 0,
    scripts: 0,
    pages: 0,
    media: 0,
    budgetExceeded: false,
    limitReached: false,
    linkIssues: [],
  };
}

export function createExportBudget(limit: number, onExceeded?: () => void): ExportBudget {
  return { limit, used: 0, onExceeded };
}

export function reserveExportBytes(budget: ExportBudget, bytes: number): boolean {
  if (budget.limit > 0 && budget.used + bytes > budget.limit) {
    budget.onExceeded?.();
    return false;
  }
  budget.used += Math.max(0, bytes);
  return true;
}

export function releaseExportBytes(budget: ExportBudget, bytes: number): void {
  budget.used = Math.max(0, budget.used - Math.max(0, bytes));
}

export function readExportMaxBytes(button: HTMLButtonElement | null): number {
  const raw = button?.dataset.exportMaxBytes;
  if (raw === undefined || raw.trim() === '') return DEFAULT_EXPORT_MAX_BYTES;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_EXPORT_MAX_BYTES;
}

export function readExportMaxPages(button: HTMLButtonElement | null): number {
  const raw = button?.dataset.exportMaxPages;
  if (raw === undefined || raw.trim() === '') return 200;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 200;
}

export function readExportMaxDepth(button: HTMLButtonElement | null): number {
  const raw = button?.dataset.exportMaxDepth;
  if (raw === undefined || raw.trim() === '') return 16;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 16;
}

export const IMAGE_EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

export function normalizeImageMime(value: string | null | undefined): string {
  if (!value) return '';
  const mime = value.split(';')[0].trim().toLowerCase();
  return /^image\/[a-z0-9.+-]+$/.test(mime) ? mime : '';
}

export function imageMimeFromUrl(url: string): string {
  try {
    const match = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname);
    return match ? IMAGE_EXTENSION_MIME[match[1].toLowerCase()] || '' : '';
  } catch {
    return '';
  }
}

export function sniffImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) return 'image/x-icon';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 1024)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return '';
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

export async function fetchImageAsDataUri(url: string, budget: ExportBudget): Promise<string | null> {
  const timeout = abortAfter(EXPORT_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { credentials: 'same-origin', signal: timeout.signal });
    if (!response.ok) return null;
    const rawBlob = await response.blob();
    let bytes: ArrayBuffer | null = null;
    let mime = normalizeImageMime(rawBlob.type) || imageMimeFromUrl(url);
    if (!mime) {
      bytes = await rawBlob.arrayBuffer();
      mime = sniffImageMime(new Uint8Array(bytes));
    }
    if (!mime) return null;
    const prefix = `data:${mime};base64,`;
    const estimate = prefix.length + 4 * Math.ceil(rawBlob.size / 3);
    if (!reserveExportBytes(budget, estimate)) return null;
    try {
      const typed = rawBlob.type === mime
        ? rawBlob
        : new Blob([bytes ?? await rawBlob.arrayBuffer()], { type: mime });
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
  } finally {
    timeout.cancel();
  }
}

export async function rewriteImageUrl(
  value: string,
  base: string,
  budget: ExportBudget,
  onMissing?: () => void,
): Promise<string> {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('#') || /^data:/i.test(trimmed)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return value;
  let resolved: string;
  try {
    resolved = new URL(trimmed, base).href;
  } catch {
    return value;
  }
  const embedded = await fetchImageAsDataUri(resolved, budget);
  if (embedded === null) onMissing?.();
  return embedded ?? resolved;
}

export interface SrcsetCandidate {
  url: string;
  descriptor: string;
}

export function parseSrcset(value: string): SrcsetCandidate[] | null {
  const candidates: SrcsetCandidate[] = [];
  let index = 0;
  const length = value.length;
  while (index < length) {
    while (index < length && (/[\s,]/.test(value[index]))) index += 1;
    if (index >= length) break;
    const start = index;
    const isData = value.slice(index, index + 5).toLowerCase() === 'data:';
    while (index < length && !(isData ? /\s/.test(value[index]) : /[\s,]/.test(value[index]))) index += 1;
    const url = value.slice(start, index);
    if (!url) return null;
    while (index < length && /\s/.test(value[index])) index += 1;
    const descriptorStart = index;
    while (index < length && value[index] !== ',') index += 1;
    const descriptor = value.slice(descriptorStart, index).trim();
    if (index < length && value[index] === ',') index += 1;
    candidates.push({ url, descriptor });
  }
  return candidates.length > 0 ? candidates : null;
}

export async function rewriteSrcset(
  value: string,
  base: string,
  budget: ExportBudget,
  onMissing?: () => void,
): Promise<string> {
  const candidates = parseSrcset(value);
  if (!candidates) return value;
  const rewritten: string[] = [];
  for (const candidate of candidates) {
    const url = await rewriteImageUrl(candidate.url, base, budget, onMissing);
    rewritten.push(candidate.descriptor ? `${url} ${candidate.descriptor}` : url);
  }
  return rewritten.join(', ');
}

export async function embedImages(
  root: ParentNode,
  base: string,
  budget: ExportBudget,
  issues: ExportIssues,
): Promise<void> {
  const markMissing = (): void => {
    issues.images += 1;
  };
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('img[src], img[srcset], picture source[srcset]'));
  for (const node of nodes) {
    const src = node.getAttribute('src');
    if (src !== null) node.setAttribute('src', await rewriteImageUrl(src, base, budget, markMissing));
    const srcset = node.getAttribute('srcset');
    if (srcset !== null) node.setAttribute('srcset', await rewriteSrcset(srcset, base, budget, markMissing));
  }
}

export function collectCss(): string {
  const parts: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        // 站点字体 URL 在 data: SVG 里不可用，由 embeddedExportFontFaces() 换成 data URI。
        if (rule instanceof CSSFontFaceRule) continue;
        parts.push(rule.cssText);
      }
    } catch {
      // Cross-origin stylesheets are not used by mirador.
    }
  }
  return parts.join('\n');
}

export function paletteFor(theme: 'light' | 'dark', palette: string): string {
  const vars: string[] = [];
  const want = (selector: string): boolean => {
    const text = selector.replace(/\s+/g, ' ');
    const paletteMatch = /\[data-palette=["']?([\w-]+)/.exec(text);
    const selectorPalette = paletteMatch ? paletteMatch[1] : null;
    if (selectorPalette && selectorPalette !== palette) return false;
    const isRoot = text === ':root';
    const isDark =
      text.includes('[data-theme="dark"]') ||
      text.includes(':not([data-theme="light"])');
    if (theme === 'dark') {
      if (isRoot) return true;
      if (selectorPalette === palette) return true;
      return isDark && selectorPalette === null;
    }
    if (isDark) return false;
    if (isRoot) return true;
    return selectorPalette === palette;
  };
  const walk = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSMediaRule) {
        if (/prefers-color-scheme:\s*dark/.test(rule.media.mediaText) && theme === 'dark') {
          walk(rule.cssRules);
        }
        continue;
      }
      if (!(rule instanceof CSSStyleRule) || !want(rule.selectorText)) continue;
      for (let index = 0; index < rule.style.length; index += 1) {
        const name = rule.style.item(index);
        if (name.startsWith('--')) vars.push(`${name}:${rule.style.getPropertyValue(name)}`);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      // 跨域样式表用不到。
    }
  }
  // 浅色基础 token 在前，当前色板与深色覆盖在后。
  return vars.length > 0 ? `${vars.join(';')};` : '';
}
export type ExportTheme = 'light' | 'dark';

export interface CssFilter {
  root: HTMLElement;
  theme: ExportTheme;
  palette: string;
}

export const DYNAMIC_PSEUDO =
  /:(hover|focus-visible|focus-within|focus|active|visited|target|checked|disabled|enabled|indeterminate|valid|invalid|required|optional|read-only|read-write|placeholder-shown|autofill|link|any-link|default|fullscreen|user-invalid|user-valid)(?![-\w])(?:\([^)]*\))?/gi;
export const PSEUDO_ELEMENT =
  /::[\w-]+(?:\([^)]*\))?|:(before|after|first-line|first-letter)\b/gi;

/// 选择器可能带顶层逗号，但 :is()/:not() 内部也会出现逗号。
export function splitSelectorList(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote && text[index - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

/// 只命中 html/body/:root 本身的选择器（不含后代/子元素组合）。
export function isRootSelector(selector: string): boolean {
  const text = selector.trim();
  if (!/^(?::root|html|body)(?=$|[.#[:])/.test(text)) return false;
  let depth = 0;
  let quote = '';
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote && text[index - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (depth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) return false;
  }
  return true;
}

export function rootSelectorAllowed(selector: string, filter: CssFilter): boolean {
  const base = selector.replace(/:not\([^)]*\)/g, '');
  const style = /\[data-style=["']?([\w-]+)/.exec(base);
  if (style && style[1] !== 'material') return false;
  const theme = /\[data-theme=["']?([\w-]+)/.exec(base);
  if (theme && theme[1] !== filter.theme) return false;
  const palette = /\[data-palette=["']?([\w-]+)/.exec(base);
  if (palette && palette[1] !== filter.palette) return false;
  return true;
}

export function selectorMatches(selector: string, root: HTMLElement): boolean {
  const cleaned = selector.replace(PSEUDO_ELEMENT, '').replace(DYNAMIC_PSEUDO, '').trim();
  if (!cleaned) return false;
  try {
    return root.matches(cleaned) || root.querySelector(cleaned) !== null;
  } catch {
    // 旧内核不认识的选择器保留下来，交给浏览器自己忽略。
    return true;
  }
}

export function keepExportRule(selectorText: string, filter: CssFilter): boolean {
  return splitSelectorList(selectorText).some((selector) => {
    if (isRootSelector(selector)) return rootSelectorAllowed(selector, filter);
    // Copy feedback rules describe states that do not exist in the static
    // template yet; keep them so the inline copy script can animate.
    if (selector.includes('[data-copy-state')) return true;
    return selectorMatches(selector, filter.root);
  });
}

export const exportFontCache = new Map<string, Promise<string | null>>();

export function loadExportFontData(name: string): Promise<string | null> {
  const cached = exportFontCache.get(name);
  if (cached) return cached;
  const task = (async () => {
    try {
      const response = await fetch(`/_assets/${name}?__mirador=asset`, { credentials: 'same-origin' });
      if (!response.ok) return null;
      return await blobToDataUrl(await response.blob());
    } catch {
      return null;
    }
  })();
  exportFontCache.set(name, task);
  return task;
}

/// 只内嵌导出文档实际会用到的字体：正体总是需要；斜体按 em/i 等元素决定；
/// Roboto Mono 仅在出现代码块/行内代码等元素时内嵌，减小导出体积。
export async function embeddedExportFontFaces(needItalic: boolean, needMono: boolean): Promise<string> {
  const [normal, italic, mono] = await Promise.all([
    loadExportFontData('roboto-latin-wght-normal.woff2'),
    needItalic ? loadExportFontData('roboto-latin-wght-italic.woff2') : Promise.resolve(null),
    needMono ? loadExportFontData('roboto-mono-latin-wght-normal.woff2') : Promise.resolve(null),
  ]);
  if (!normal) return '';
  const faces = [
    `@font-face { font-family: "Roboto"; font-style: normal; font-weight: 100 900; font-display: swap; src: url("${normal}") format("woff2"); }`,
  ];
  if (italic) {
    faces.push(`@font-face { font-family: "Roboto"; font-style: italic; font-weight: 100 900; font-display: swap; src: url("${italic}") format("woff2"); }`);
  }
  if (mono) {
    faces.push(`@font-face { font-family: "Roboto Mono"; font-style: normal; font-weight: 100 700; font-display: swap; src: url("${mono}") format("woff2"); }`);
  }
  return faces.join('\n');
}

export function needsItalicFont(root: ParentNode): boolean {
  return root.querySelector('em, i, cite, var, dfn') !== null;
}

export function needsMonoFont(root: ParentNode): boolean {
  return root.querySelector('code, pre, kbd, samp') !== null;
}

/// 导出 HTML 用的样式：跳过 `@media print`，并按导出正文与当前主题裁剪规则。
export function collectExportCss(filter: CssFilter): string {
  const collect = (rules: CSSRuleList): string[] => {
    const parts: string[] = [];
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSMediaRule) {
        const media = rule.media.mediaText;
        if (/print/i.test(media)) continue;
        if (/prefers-color-scheme:\s*dark/i.test(media) && filter.theme !== 'dark') continue;
        const inner = collect(rule.cssRules);
        if (inner.length > 0) parts.push(`@media ${media} {\n${inner.join('\n')}\n}`);
        continue;
      }
      if (rule instanceof CSSSupportsRule) {
        const inner = collect(rule.cssRules);
        if (inner.length > 0) parts.push(`@supports ${rule.conditionText} {\n${inner.join('\n')}\n}`);
        continue;
      }
      if (rule instanceof CSSFontFaceRule) continue;
      if (rule instanceof CSSStyleRule) {
        if (keepExportRule(rule.selectorText, filter)) parts.push(rule.cssText);
        continue;
      }
      if (rule.cssText) parts.push(rule.cssText);
    }
    return parts;
  };

  const parts: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    parts.push(...collect(rules));
  }
  return parts.join('\n');
}

export const CODE_LANG_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 9-3 3 3 3"/><path d="m16 9 3 3-3 3"/></svg>';
export const COPY_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

export const EXPORT_COPY_SCRIPT = `<script>(function () {
  var NS = 'http://www.w3.org/2000/svg';
  document.documentElement.classList.remove('no-export-js');
  function legacyCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var copied = false;
    try { copied = typeof document.execCommand === 'function' && document.execCommand('copy'); } catch (error) { copied = false; }
    area.remove();
    if (!copied) throw new Error('copy failed');
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      try {
        return navigator.clipboard.writeText(text).catch(function () { legacyCopy(text); });
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return new Promise(function (resolve, reject) {
      try { legacyCopy(text); resolve(); } catch (error) { reject(error); }
    });
  }
  function setIcon(button, state) {
    var svg = button.querySelector('svg');
    if (!svg) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (state === 'copied') {
      var check = document.createElementNS(NS, 'path');
      check.setAttribute('d', 'M20 6 9 17l-5-5');
      svg.appendChild(check);
      return;
    }
    if (state === 'failed') {
      var cross = document.createElementNS(NS, 'path');
      cross.setAttribute('d', 'M4 4l16 16M20 4 4 20');
      svg.appendChild(cross);
      return;
    }
    var rect = document.createElementNS(NS, 'rect');
    rect.setAttribute('x', '9');
    rect.setAttribute('y', '9');
    rect.setAttribute('width', '11');
    rect.setAttribute('height', '11');
    rect.setAttribute('rx', '2');
    svg.appendChild(rect);
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
    svg.appendChild(path);
  }
  function setState(button, state) {
    var label = button.querySelector('.copy-label');
    button.setAttribute('data-copy-state', state);
    if (label) label.textContent = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制';
    if (!button.__miradorCopyAria) button.__miradorCopyAria = button.getAttribute('aria-label') || '复制代码';
    button.setAttribute('aria-label', state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : button.__miradorCopyAria);
    setIcon(button, state);
    if (button.__miradorCopyTimer) window.clearTimeout(button.__miradorCopyTimer);
    if (state === 'idle') {
      button.__miradorCopyTimer = 0;
      return;
    }
    button.__miradorCopyTimer = window.setTimeout(function () { setState(button, 'idle'); }, ${COPY_FEEDBACK_MS});
  }
  document.addEventListener('click', function (event) {
    var target = event.target;
    var button = target && target.closest ? target.closest('.copy-btn') : null;
    if (!button || !button.closest('[data-mirador-markdown]')) return;
    var block = button.closest('.code-block');
    var code = block ? block.querySelector('pre > code') : null;
    if (!code) return;
    event.preventDefault();
    var text = code.textContent || '';
    copyText(text).then(function () { setState(button, 'copied'); }, function () { setState(button, 'failed'); });
  });
})();</script>`;

export function codeLanguage(code: HTMLElement): string {
  const match = (code.className || '').match(/(?:^|\s)language-([\w-]+)/);
  return match ? match[1] : '代码';
}

/// 导出页没有 mirador 的 code island，给每个代码块补上语言条与复制按钮结构。
export function prepareCodeBlocks(root: HTMLElement): void {
  const codes = Array.from(root.querySelectorAll<HTMLElement>('pre > code'));
  for (const code of codes) {
    const pre = code.parentElement;
    if (!pre) continue;
    let block = pre.closest<HTMLElement>('.code-block');
    if (!block) {
      block = document.createElement('div');
      block.className = 'code-block';
      pre.parentNode?.insertBefore(block, pre);
      block.appendChild(pre);
    }
    let bar = Array.from(block.children).find(
      (child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains('code-bar'),
    ) || null;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'code-bar';
      block.insertBefore(bar, pre);
    }
    const skipped = code.dataset.highlightSkipped === '1'
      || Boolean(code.textContent && code.textContent.length > 256 * 1024);
    const lang = document.createElement('span');
    lang.className = 'lang';
    lang.innerHTML = CODE_LANG_ICON;
    lang.appendChild(document.createTextNode(`${codeLanguage(code)}${skipped ? ' · 高亮已关闭' : ''}`));
    const button = document.createElement('button');
    button.className = 'copy-btn';
    button.type = 'button';
    button.setAttribute('aria-label', '复制代码');
    button.setAttribute('aria-live', 'polite');
    button.innerHTML = `${COPY_ICON}<span class="copy-label">复制</span>`;
    bar.textContent = '';
    bar.append(lang, button);
  }
}

export const EXPORT_NAVIGATION_SCRIPT = `(function () {
  document.documentElement.classList.remove('no-export-js');
  var rootMarkdown = document.querySelector('[data-mirador-markdown] .markdown-body');
  if (rootMarkdown) {
    for (var rp = 0; rp < __MIRADOR_PAGES_LIST.length; rp += 1) {
      if (__MIRADOR_PAGES_LIST[rp].id === 1 && !__MIRADOR_PAGES_LIST[rp].html) {
        __MIRADOR_PAGES_LIST[rp].html = rootMarkdown.outerHTML;
      }
    }
  }
  var PAGES = {};
  for (var p = 0; p < __MIRADOR_PAGES_LIST.length; p += 1) {
    PAGES[String(__MIRADOR_PAGES_LIST[p].id)] = __MIRADOR_PAGES_LIST[p];
  }
  var currentPage = 1;
  var currentKind = 'markdown';
  function copyAttributes(target, source) {
    while (target.attributes.length) target.removeAttribute(target.attributes[0].name);
    for (var i = 0; i < source.length; i += 1) {
      var attr = source[i];
      var name = attr.name !== undefined ? attr.name : attr[0];
      var value = attr.value !== undefined ? attr.value : attr[1];
      target.setAttribute(name, value);
    }
  }
  function attrPairs(element) {
    var pairs = [];
    for (var i = 0; i < element.attributes.length; i += 1) {
      pairs.push([element.attributes[i].name, element.attributes[i].value]);
    }
    return pairs;
  }
  function cloneAttributes(target, sourceElement) {
    while (target.attributes.length) target.removeAttribute(target.attributes[0].name);
    for (var i = 0; i < sourceElement.attributes.length; i += 1) {
      target.setAttribute(sourceElement.attributes[i].name, sourceElement.attributes[i].value);
    }
  }
  var initialHtmlAttrs = attrPairs(document.documentElement);
  var initialBodyAttrs = attrPairs(document.body);
  var initialHeadNodes = [];
  for (var h = 0; h < document.head.childNodes.length; h += 1) {
    initialHeadNodes.push(document.head.childNodes[h].cloneNode(true));
  }
  function mountNode(parent, source) {
    if (source.nodeType === 3 || source.nodeType === 8) {
      parent.appendChild(source.cloneNode(false));
      return;
    }
    if (source.nodeType !== 1) return;
    var tag = source.tagName.toUpperCase();
    if (tag === 'SCRIPT') {
      var script = document.createElement('script');
      for (var a = 0; a < source.attributes.length; a += 1) {
        script.setAttribute(source.attributes[a].name, source.attributes[a].value);
      }
      script.textContent = source.textContent || '';
      parent.appendChild(script);
      return;
    }
    if (tag === 'TEMPLATE') {
      parent.appendChild(source.cloneNode(true));
      return;
    }
    var clone = source.cloneNode(false);
    parent.appendChild(clone);
    var children = source.childNodes;
    for (var c = 0; c < children.length; c += 1) mountNode(clone, children[c]);
  }
  function mountChildren(parent, nodes) {
    for (var i = 0; i < nodes.length; i += 1) mountNode(parent, nodes[i]);
  }
  function scrollToAnchor(anchor) {
    if (!anchor) {
      window.scrollTo(0, 0);
      return;
    }
    var target = document.getElementById(anchor);
    if (!target) {
      try { target = document.getElementById(decodeURIComponent(anchor)); } catch (error) { target = null; }
    }
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView();
    else window.scrollTo(0, 0);
  }
  function parseRoute(hash) {
    var raw = hash || '';
    if (raw.charAt(0) === '#') raw = raw.slice(1);
    if (!raw || raw.charAt(0) !== 'p') return null;
    var rest = raw.slice(1);
    var dash = rest.indexOf('-');
    var digits = dash >= 0 ? rest.slice(0, dash) : rest;
    if (!digits) return null;
    for (var i = 0; i < digits.length; i += 1) {
      var code = digits.charCodeAt(i);
      if (code < 48 || code > 57) return null;
    }
    var anchor = dash >= 0 ? rest.slice(dash + 1) : '';
    if (anchor) {
      try { anchor = decodeURIComponent(anchor); } catch (error) {}
    }
    return { id: Number(digits), anchor: anchor };
  }
  function showMarkdown(page, anchor) {
    copyAttributes(document.documentElement, initialHtmlAttrs);
    copyAttributes(document.body, initialBodyAttrs);
    document.head.textContent = '';
    document.body.textContent = '';
    for (var i = 0; i < initialHeadNodes.length; i += 1) {
      document.head.appendChild(initialHeadNodes[i].cloneNode(true));
    }
    document.documentElement.classList.remove('no-export-js');
    var wrapper = document.createElement('div');
    wrapper.className = 'doc-prose';
    wrapper.setAttribute('data-mirador-markdown', '1');
    var parsed = new DOMParser().parseFromString(page.html, 'text/html');
    mountChildren(wrapper, parsed.body.childNodes);
    document.body.appendChild(wrapper);
    currentPage = page.id;
    currentKind = 'markdown';
    try { document.dispatchEvent(new Event('DOMContentLoaded')); } catch (error) {}
    scrollToAnchor(anchor);
  }
  function showHtml(page, anchor) {
    var parsed = new DOMParser().parseFromString(page.html, 'text/html');
    cloneAttributes(document.documentElement, parsed.documentElement);
    document.head.textContent = '';
    document.body.textContent = '';
    cloneAttributes(document.body, parsed.body);
    mountChildren(document.head, parsed.head.childNodes);
    mountChildren(document.body, parsed.body.childNodes);
    currentPage = page.id;
    currentKind = 'html';
    try {
      document.dispatchEvent(new Event('DOMContentLoaded'));
      var loadEvent = document.createEvent('Event');
      loadEvent.initEvent('load', false, false);
      window.dispatchEvent(loadEvent);
    } catch (error) {}
    scrollToAnchor(anchor);
  }
  function renderPage(id, anchor) {
    var page = PAGES[String(id)];
    if (!page) return false;
    if (currentPage === id && currentKind === page.kind) {
      scrollToAnchor(anchor);
      return true;
    }
    if (page.kind === 'html') showHtml(page, anchor);
    else showMarkdown(page, anchor);
    return true;
  }
  function syncFromHash() {
    var route = parseRoute(window.location.hash);
    if (route) {
      renderPage(route.id, route.anchor);
    } else if (!window.location.hash || window.location.hash === '#') {
      renderPage(1, '');
    }
  }
  window.addEventListener('hashchange', syncFromHash);
  var initialRoute = parseRoute(window.location.hash);
  if (initialRoute) {
    if (initialRoute.id === 1) {
      currentPage = 1;
      currentKind = 'markdown';
      scrollToAnchor(initialRoute.anchor);
    } else {
      renderPage(initialRoute.id, initialRoute.anchor);
    }
  }
})();`;

export function exportRuntimeScript(pages: unknown[]): string {
  const json = JSON.stringify(pages)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const copyBody = EXPORT_COPY_SCRIPT.replace(/^<script>/, '').replace(/<\/script>$/, '');
  return `<script>var __MIRADOR_PAGES_LIST = ${json};\n${EXPORT_NAVIGATION_SCRIPT}\n${copyBody}</script>`;
}
