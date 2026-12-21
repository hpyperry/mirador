import { COPY_FEEDBACK_MS, copyWithFeedback, createCopyGlyph } from '../copy-feedback';
import { abortAfter, showToast } from '../utils';
import { bindHelpTip, createInfoGlyph, type HelpTipHandle } from '../help-tip';
import { highlightInWorker } from '../worker-highlight';

const MAX_SIDE = 16000;
const MAX_AREA = 120_000_000;
const MAX_SCALE = 2;
const IMAGE_WAIT_MS = 3000;
const DEFAULT_EXPORT_MAX_BYTES = 50 * 1024 * 1024;
const EXPORT_FETCH_TIMEOUT_MS = 3000;

interface ExportBudget {
  limit: number;
  used: number;
  onExceeded?: () => void;
}

type ExportLinkIssueReason =
  | 'http'
  | 'timeout'
  | 'network'
  | 'missing-content'
  | 'not-directory'
  | 'page-limit'
  | 'depth-limit'
  | 'budget';

interface ExportLinkIssue {
  path: string;
  reason: ExportLinkIssueReason;
  status?: number;
}

interface ExportIssues {
  images: number;
  styles: number;
  scripts: number;
  pages: number;
  media: number;
  budgetExceeded: boolean;
  limitReached: boolean;
  linkIssues: ExportLinkIssue[];
}

function createExportIssues(): ExportIssues {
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

function createExportBudget(limit: number, onExceeded?: () => void): ExportBudget {
  return { limit, used: 0, onExceeded };
}

function reserveExportBytes(budget: ExportBudget, bytes: number): boolean {
  if (budget.limit > 0 && budget.used + bytes > budget.limit) {
    budget.onExceeded?.();
    return false;
  }
  budget.used += Math.max(0, bytes);
  return true;
}

function releaseExportBytes(budget: ExportBudget, bytes: number): void {
  budget.used = Math.max(0, budget.used - Math.max(0, bytes));
}

function readExportMaxBytes(button: HTMLButtonElement | null): number {
  const raw = button?.dataset.exportMaxBytes;
  if (raw === undefined || raw.trim() === '') return DEFAULT_EXPORT_MAX_BYTES;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_EXPORT_MAX_BYTES;
}

function readExportMaxPages(button: HTMLButtonElement | null): number {
  const raw = button?.dataset.exportMaxPages;
  if (raw === undefined || raw.trim() === '') return 200;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 200;
}

function readExportMaxDepth(button: HTMLButtonElement | null): number {
  const raw = button?.dataset.exportMaxDepth;
  if (raw === undefined || raw.trim() === '') return 16;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 16;
}

const IMAGE_EXTENSION_MIME: Record<string, string> = {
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

function normalizeImageMime(value: string | null | undefined): string {
  if (!value) return '';
  const mime = value.split(';')[0].trim().toLowerCase();
  return /^image\/[a-z0-9.+-]+$/.test(mime) ? mime : '';
}

function imageMimeFromUrl(url: string): string {
  try {
    const match = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname);
    return match ? IMAGE_EXTENSION_MIME[match[1].toLowerCase()] || '' : '';
  } catch {
    return '';
  }
}

function sniffImageMime(bytes: Uint8Array): string {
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

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

async function fetchImageAsDataUri(url: string, budget: ExportBudget): Promise<string | null> {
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

async function rewriteImageUrl(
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

interface SrcsetCandidate {
  url: string;
  descriptor: string;
}

function parseSrcset(value: string): SrcsetCandidate[] | null {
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

async function rewriteSrcset(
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

async function embedImages(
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

function collectCss(): string {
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

function paletteFor(theme: 'light' | 'dark', palette: string): string {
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
type ExportTheme = 'light' | 'dark';

interface CssFilter {
  root: HTMLElement;
  theme: ExportTheme;
  palette: string;
}

const DYNAMIC_PSEUDO =
  /:(hover|focus-visible|focus-within|focus|active|visited|target|checked|disabled|enabled|indeterminate|valid|invalid|required|optional|read-only|read-write|placeholder-shown|autofill|link|any-link|default|fullscreen|user-invalid|user-valid)(?![-\w])(?:\([^)]*\))?/gi;
const PSEUDO_ELEMENT =
  /::[\w-]+(?:\([^)]*\))?|:(before|after|first-line|first-letter)\b/gi;

/// 选择器可能带顶层逗号，但 :is()/:not() 内部也会出现逗号。
function splitSelectorList(text: string): string[] {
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
function isRootSelector(selector: string): boolean {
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

function rootSelectorAllowed(selector: string, filter: CssFilter): boolean {
  const base = selector.replace(/:not\([^)]*\)/g, '');
  const style = /\[data-style=["']?([\w-]+)/.exec(base);
  if (style && style[1] !== 'material') return false;
  const theme = /\[data-theme=["']?([\w-]+)/.exec(base);
  if (theme && theme[1] !== filter.theme) return false;
  const palette = /\[data-palette=["']?([\w-]+)/.exec(base);
  if (palette && palette[1] !== filter.palette) return false;
  return true;
}

function selectorMatches(selector: string, root: HTMLElement): boolean {
  const cleaned = selector.replace(PSEUDO_ELEMENT, '').replace(DYNAMIC_PSEUDO, '').trim();
  if (!cleaned) return false;
  try {
    return root.matches(cleaned) || root.querySelector(cleaned) !== null;
  } catch {
    // 旧内核不认识的选择器保留下来，交给浏览器自己忽略。
    return true;
  }
}

function keepExportRule(selectorText: string, filter: CssFilter): boolean {
  return splitSelectorList(selectorText).some((selector) => {
    if (isRootSelector(selector)) return rootSelectorAllowed(selector, filter);
    // Copy feedback rules describe states that do not exist in the static
    // template yet; keep them so the inline copy script can animate.
    if (selector.includes('[data-copy-state')) return true;
    return selectorMatches(selector, filter.root);
  });
}

const exportFontCache = new Map<string, Promise<string | null>>();

function loadExportFontData(name: string): Promise<string | null> {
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
async function embeddedExportFontFaces(needItalic: boolean, needMono: boolean): Promise<string> {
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

function needsItalicFont(root: ParentNode): boolean {
  return root.querySelector('em, i, cite, var, dfn') !== null;
}

function needsMonoFont(root: ParentNode): boolean {
  return root.querySelector('code, pre, kbd, samp') !== null;
}

/// 导出 HTML 用的样式：跳过 `@media print`，并按导出正文与当前主题裁剪规则。
function collectExportCss(filter: CssFilter): string {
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

const CODE_LANG_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 9-3 3 3 3"/><path d="m16 9 3 3-3 3"/></svg>';
const COPY_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

const EXPORT_COPY_SCRIPT = `<script>(function () {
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

function codeLanguage(code: HTMLElement): string {
  const match = (code.className || '').match(/(?:^|\s)language-([\w-]+)/);
  return match ? match[1] : '代码';
}

/// 导出页没有 mirador 的 code island，给每个代码块补上语言条与复制按钮结构。
function prepareCodeBlocks(root: HTMLElement): void {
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

function resolvedTheme(): 'light' | 'dark' {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function resolvedPalette(): string {
  const value = document.documentElement.dataset.palette;
  return value === 'fog' || value === 'moss' || value === 'tide' ||
    value === 'clay' || value === 'dusk' || value === 'rose' ? value : 'tide';
}

const EXPORT_NAVIGATION_SCRIPT = `(function () {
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

function exportRuntimeScript(pages: unknown[]): string {
  const json = JSON.stringify(pages)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const copyBody = EXPORT_COPY_SCRIPT.replace(/^<script>/, '').replace(/<\/script>$/, '');
  return `<script>var __MIRADOR_PAGES_LIST = ${json};\n${EXPORT_NAVIGATION_SCRIPT}\n${copyBody}</script>`;
}

interface BuildResult {
  html: string;
  issues: ExportIssues;
}

type ExportDocKind = 'markdown' | 'html';
type ExportLinkKind = ExportDocKind | 'directory';

interface ExportDoc {
  id: number;
  key: string;
  kind: ExportDocKind;
  base: string;
  depth: number;
  markdown?: HTMLElement;
  htmlDoc?: Document;
}

interface ParsedDocLink {
  kind: 'keep' | 'anchor' | 'doc' | 'directory' | 'url';
  url?: string;
  key?: string;
  docKind?: ExportDocKind;
  fragment?: string;
}

function normalizeDocKey(pathname: string): string {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // keep raw when percent-encoding is malformed
  }
  return decoded.startsWith('/') ? decoded : `/${decoded}`;
}

function docKindFromPath(pathname: string): ExportDocKind | null {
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

function isInternalDocQuery(url: URL): boolean {
  return ['raw', 'download', 'view', 'open', '__mirador'].some((key) => url.searchParams.has(key));
}

function parseDocLink(rawHref: string, docBase: string): ParsedDocLink {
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

function pageHash(pageId: number, fragment = ''): string {
  if (!fragment) return `#p${pageId}`;
  let anchor = fragment;
  try {
    anchor = decodeURIComponent(fragment);
  } catch {
    // keep raw
  }
  return `#p${pageId}-${encodeURIComponent(anchor)}`;
}

function collectDocLinks(root: ParentNode, docBase: string): Array<{ key: string; kind: ExportLinkKind; url: string; base: string }> {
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

function rewriteDocLinks(root: ParentNode, docBase: string, currentId: number, pageIds: Map<string, number>): void {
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

async function withExportTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = abortAfter(EXPORT_FETCH_TIMEOUT_MS);
  try {
    return await run(timeout.signal);
  } finally {
    timeout.cancel();
  }
}

function reserveCssResult(budget: ExportBudget, before: number, css: string): boolean {
  const alreadyReserved = Math.max(0, budget.used - before);
  const total = new TextEncoder().encode(css).length;
  const extra = Math.max(0, total - alreadyReserved);
  if (!reserveExportBytes(budget, extra)) {
    budget.used = before;
    return false;
  }
  return true;
}

const RESOURCE_EXTENSION_MIME: Record<string, string> = {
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

function normalizeResourceMime(value: string | null | undefined): string {
  if (!value) return '';
  const mime = value.split(';')[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime) ? mime : '';
}

function resourceMimeFromUrl(url: string): string {
  try {
    const match = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname);
    return match ? RESOURCE_EXTENSION_MIME[match[1].toLowerCase()] || '' : '';
  } catch {
    return '';
  }
}

async function fetchResourceAsDataUri(url: string, budget: ExportBudget, fallbackMime = ''): Promise<string | null> {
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

function resolveHttpUrl(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || /^data:/i.test(trimmed)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, base).href;
  } catch {
    return null;
  }
}

async function fetchStylesheetText(url: string): Promise<string | null> {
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

async function rewriteCssText(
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

async function embedStylesheets(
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

async function embedScripts(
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

function absolutizeAttributes(root: ParentNode, base: string, selectors: string[]): void {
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

async function rewriteStyleAttributes(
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

async function highlightMarkdownCode(root: HTMLElement): Promise<void> {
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

function countMediaElements(root: ParentNode): number {
  return root.querySelectorAll('audio, video').length;
}

function serializeHtmlDocument(doc: Document): string {
  const doctype = doc.doctype ? `<!doctype ${doc.doctype.name}>` : '';
  return `${doctype}${doc.documentElement.outerHTML}`;
}

function buildDirectoryArticle(source: Document, targetUrl: string): HTMLElement | null {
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

type ExportLinkedDocResult =
  | { ok: true; markdown?: HTMLElement; htmlDoc?: Document; base: string }
  | { ok: false; reason: ExportLinkIssueReason; status?: number };

async function fetchLinkedDoc(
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

async function buildStandaloneHtml(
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

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = pages[pageIndex];
    const pageLabel = `内嵌资源（${pageIndex + 1}/${pages.length}）`;
    advance(0.36 + (0.42 * pageIndex) / pages.length, pageLabel);
    if (page.kind === 'markdown') {
      const markdown = page.markdown!;
      await highlightMarkdownCode(markdown);
      await embedImages(markdown, page.base, budget, issues);
      rewriteDocLinks(markdown, page.base, page.id, pageIds);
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
      rewriteDocLinks(doc, page.base, page.id, pageIds);
      issues.media += countMediaElements(doc);
    }
    advance(0.36 + (0.42 * (pageIndex + 1)) / pages.length, pageLabel);
  }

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
  const fontFaces = await embeddedExportFontFaces(needsItalicFont(cssScope), needsMonoFont(cssScope));

  const extra = `
${fontFaces}
html, body { height: auto; overflow: visible; }
html { background: var(--surface); }
body { margin: 0; background: var(--surface); color: var(--fg); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body > .doc-prose { padding: 0 16px 48px; }
.doc-prose .markdown-body { max-width: min(1200px, calc(100vw - 32px)); margin: 0 auto; padding: 25px 30px 40px; }
html.no-export-js .copy-btn { display: none; }
@media print {
  @page { margin: 16mm 14mm; }
  html { color-scheme: light; }
  html, body { background: #ffffff !important; color: var(--fg) !important; }
  .code-bar, .copy-btn { display: none; }
  body > .doc-prose { padding: 0; }
  .doc-prose .markdown-body { max-width: none; padding: 0; }
}`;

  const html = `<!doctype html><html lang="zh-CN" class="no-export-js" data-theme="${theme}" data-palette="${palette}">` +
    `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>${css}\n${extra}</style></head>` +
    `<body>${scope.outerHTML}${exportRuntimeScript(runtimePages)}</body></html>`;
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
      advice = '站点管理员可在设置页「导出」分组调整「导出最大页数」后重试；也可改用导出离线包。';
    } else if (issue.reason === 'depth-limit') {
      label = '超过导出深度上限';
      hint = `导出最大深度：当前 ${maxDepth === 0 ? '不限制' : maxDepth}（可在设置页「导出」分组调整）`;
      reason = '链接文档的嵌套层级超过了导出最大深度，超出的文档将保留原地址。';
      advice = '站点管理员可在设置页「导出」分组调整「导出最大深度」后重试；也可改用导出离线包。';
    } else if (issue.reason === 'budget') {
      label = '超出导出资源上限';
      hint = `导出资源上限：当前 ${formatExportLimitBytes(maxBytes)}（可在设置页「导出」分组调整）`;
      reason = '导出时内嵌资源的总大小超过了导出资源上限，超出部分将保留原地址。';
      advice = '站点管理员可在设置页「导出」分组调整「导出资源上限」后重试；也可改用导出离线包。';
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

function exportIssuesMessage(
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
      advice: '站点管理员可在设置页「导出」分组调整「导出资源上限」后重试；也可改用导出离线包。',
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
    message: `检测到有 ${parts.join('、')}未内嵌${reason}。继续导出会保留原地址，离线打开会缺失；建议改用导出离线包。仍要继续导出单文件 HTML 吗？`,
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

function confirmPartialExport(report: ExportIssueReport): Promise<boolean> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement('div');
    overlay.className = 'export-confirm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'export-confirm';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'export-confirm-title');
    dialog.setAttribute('aria-describedby', 'export-confirm-message');
    const title = document.createElement('h2');
    title.className = 'export-confirm-title';
    title.id = 'export-confirm-title';
    title.textContent = '部分内容未内嵌';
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
    dialog.append(title, text);
    if (report.groups.length > 0) dialog.appendChild(details);
    dialog.appendChild(actions);
    overlay.appendChild(dialog);

    const closeOpenInfo = (): void => {
      for (const handle of infoHandles) handle.close();
    };
    window.addEventListener('scroll', closeOpenInfo, true);
    window.addEventListener('resize', closeOpenInfo);
    const close = (result: boolean): void => {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', closeOpenInfo, true);
      window.removeEventListener('resize', closeOpenInfo);
      for (const handle of infoHandles) handle.dispose();
      overlay.remove();
      if (previousFocus?.isConnected) previousFocus.focus();
      resolve(result);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>('button, [tabindex]')).filter(
        (item) => !(item instanceof HTMLButtonElement && item.disabled) && item.tabIndex >= 0 && item.offsetParent !== null,
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.shiftKey
        ? current <= 0 ? items.length - 1 : current - 1
        : current < 0 || current === items.length - 1 ? 0 : current + 1;
      event.preventDefault();
      items[next].focus();
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close(false);
    });
    cancel.addEventListener('click', () => close(false));
    confirm.addEventListener('click', () => close(true));
    document.body.appendChild(overlay);
    cancel.focus();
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

function safeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned || 'document';
}

const DONE_MS = 500;
const doneTimers = new WeakMap<HTMLElement, number>();

/// Swap the action icon to a check, disable it briefly, then restore it.
/// The short lock prevents a second click/tap from firing the same action.
function flashDone(target: HTMLElement): void {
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

function download(blob: Blob, name: string): void {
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

type Progress = (value: number, label: string, options?: { indeterminate?: boolean }) => void;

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

async function renderPng(article: HTMLElement, name: string, progress: Progress): Promise<void> {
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

function createExportMenu(button: HTMLButtonElement): ExportMenu {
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

  const close = (restoreFocus = false): void => {
    if (root.hidden) return;
    root.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
  };

  const open = (): void => {
    if (!root.hidden) return;
    root.hidden = false;
    button.setAttribute('aria-expanded', 'true');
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

export function mountExport(): void {
  const pngButton = document.getElementById('export-png') as HTMLButtonElement | null;
  const pdfButton = document.getElementById('export-pdf') as HTMLButtonElement | null;
  const htmlButton = document.getElementById('export-html') as HTMLButtonElement | null;
  if (!pngButton && !pdfButton && !htmlButton) return;

  const name = pngButton?.dataset.exportName || document.title.replace(/ · mirador$/, '');
  const exportMaxBytes = readExportMaxBytes(htmlButton);
  const exportMaxPages = readExportMaxPages(htmlButton);
  const exportMaxDepth = readExportMaxDepth(htmlButton);
  const followExportLinks = htmlButton?.dataset.exportFollowLinks === '1';
  const downloadLink = document.querySelector<HTMLAnchorElement>(
    '.island-actions a.action[href*="?download=1"], .more-panel a.action[href*="?download=1"]',
  );
  const buttons = [pngButton, pdfButton, htmlButton].filter(Boolean) as HTMLButtonElement[];
  const exportMenu = htmlButton ? createExportMenu(htmlButton) : null;
  let busy = false;
  let bar: HTMLElement | null = null;
  let fill: HTMLElement | null = null;

  const updateProgress: Progress = (value, label, options) => {
    if (!bar || !fill) return;
    const text = bar.querySelector<HTMLElement>('.export-progress-label');
    if (options?.indeterminate) {
      bar.classList.add('is-indeterminate');
      bar.removeAttribute('aria-valuenow');
      bar.setAttribute('aria-valuetext', label);
      if (text) text.textContent = `${label}…`;
      fill.style.width = '';
      return;
    }
    bar.classList.remove('is-indeterminate');
    bar.removeAttribute('aria-valuetext');
    const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
    bar.setAttribute('aria-valuenow', String(pct));
    if (text) text.textContent = `${label}… ${pct}%`;
    fill.style.width = `${pct}%`;
  };

  const startProgress = (label: string): void => {
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'export-progress';
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-label', '导出进度');
      const text = document.createElement('div');
      text.className = 'export-progress-label';
      const track = document.createElement('div');
      track.className = 'export-progress-track';
      fill = document.createElement('div');
      fill.className = 'export-progress-fill';
      track.appendChild(fill);
      bar.append(text, track);
      document.body.appendChild(bar);
    }
    bar.hidden = false;
    updateProgress(0, label);
    for (const button of buttons) button.disabled = true;
  };

  const endProgress = (): void => {
    if (bar) {
      const node = bar;
      bar = null;
      fill = null;
      node.remove();
    }
    for (const button of buttons) {
      if (!button.classList.contains('is-done')) button.disabled = false;
    }
  };

  const begin = (label: string): boolean => {
    if (busy) return false;
    exportMenu?.close();
    busy = true;
    startProgress(label);
    return true;
  };

  const finish = (): void => {
    busy = false;
    endProgress();
  };

  downloadLink?.addEventListener('click', (event) => {
    if (downloadLink.classList.contains('is-done')) {
      event.preventDefault();
      return;
    }
    flashDone(downloadLink);
  });

  pdfButton?.addEventListener('click', () => {
    // 交给浏览器打印：打印样式已隐藏顶栏、岛页头、面包屑与 TOC，只留正文。
    window.print();
  });

  const runSingleHtml = async (): Promise<void> => {
    const article = document.querySelector<HTMLElement>('.markdown-body');
    if (!article || !begin('打包文件')) return;
    try {
      const result = await buildStandaloneHtml(
        article,
        name,
        exportMaxBytes,
        exportMaxPages,
        exportMaxDepth,
        followExportLinks,
        updateProgress,
      );
      const warning = exportIssuesMessage(
        result.issues,
        exportMaxBytes,
        exportMaxPages,
        exportMaxDepth,
      );
      if (warning) {
        endProgress();
        for (const button of buttons) button.disabled = true;
        const confirmed = await confirmPartialExport(warning);
        if (!confirmed) return;
        startProgress('写入文件');
      }
      updateProgress(0.94, '写入文件');
      download(new Blob([result.html], { type: 'text/html;charset=utf-8' }), `${safeName(name)}.html`);
      if (htmlButton) flashDone(htmlButton);
    } catch (error) {
      console.error('[mirador] export html failed', error);
      showToast('导出失败，请重试');
    } finally {
      finish();
    }
  };

  const runOffline = async (): Promise<void> => {
    const article = document.querySelector<HTMLElement>('.markdown-body');
    if (!article || !begin('生成离线包')) return;
    try {
      const baseUrl = htmlButton?.dataset.exportOfflineUrl;
      if (!baseUrl) throw new Error('导出离线包失败，请重试');
      const prepare = new URL(baseUrl, location.href);
      prepare.searchParams.set('__mirador', 'offline');
      prepare.searchParams.set('prepare', '1');
      prepare.searchParams.set('theme', resolvedTheme());
      prepare.searchParams.set('palette', resolvedPalette());
      const openToken = htmlButton?.dataset.exportOfflineOpen;
      if (openToken) prepare.searchParams.set('open', openToken);
      updateProgress(0, '生成离线包', { indeterminate: true });
      const response = await fetch(prepare.toString(), { credentials: 'same-origin' });
      const data = await response.json().catch(() => ({})) as {
        token?: unknown;
        name?: unknown;
        size?: unknown;
        error?: unknown;
      };
      if (!response.ok || typeof data.token !== 'string') {
        throw new Error(typeof data.error === 'string' ? data.error : '导出离线包失败，请重试');
      }
      const size = typeof data.size === 'number' ? data.size : 0;
      if (size > 1024 * 1024 * 1024) {
        const gb = (size / (1024 * 1024 * 1024)).toFixed(1);
        if (!window.confirm(`离线包约 ${gb} GB，是否继续导出？`)) return;
      }
      updateProgress(0.9, '下载离线包');
      const target = new URL(baseUrl, location.href);
      target.searchParams.set('__mirador', 'offline');
      target.searchParams.set('token', data.token);
      const link = document.createElement('a');
      link.href = target.toString();
      link.download = typeof data.name === 'string' ? data.name : '';
      document.body.appendChild(link);
      link.click();
      link.remove();
      if (htmlButton) flashDone(htmlButton);
    } catch (error) {
      console.error('[mirador] export offline failed', error);
      showToast(error instanceof Error ? error.message : '导出离线包失败，请重试');
    } finally {
      finish();
    }
  };

  if (htmlButton && exportMenu) {
    htmlButton.addEventListener('click', () => {
      if (busy) return;
      if (exportMenu.isOpen()) exportMenu.close();
      else exportMenu.open();
    });
    exportMenu.single.addEventListener('click', () => {
      exportMenu.close();
      void runSingleHtml();
    });
    exportMenu.offline.addEventListener('click', () => {
      exportMenu.close();
      void runOffline();
    });
    document.addEventListener('click', (event) => {
      if (!exportMenu.isOpen()) return;
      const target = event.target as Node | null;
      if (target && (exportMenu.root.contains(target) || htmlButton.contains(target))) return;
      exportMenu.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && exportMenu.isOpen()) {
        exportMenu.close(true);
      }
    });
    window.addEventListener('resize', () => exportMenu.close());
    document.addEventListener('scroll', () => exportMenu.close(), true);
  }

  pngButton?.addEventListener('click', async () => {
    const article = document.querySelector<HTMLElement>('.markdown-body');
    if (!article || !begin('准备导出')) return;
    try {
      await renderPng(article, name, updateProgress);
      flashDone(pngButton);
    } catch (error) {
      console.error('[mirador] export png failed', error);
      showToast(error instanceof Error && error.message === '文档过长'
        ? '文档太长，请改用导出 PDF'
        : '导出失败，请重试');
    } finally {
      finish();
    }
  });
}
