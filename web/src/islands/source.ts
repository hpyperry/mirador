import { hasExplicitLanguage, languageOf, showToast, whenHljsReady } from '../utils';
import { formatInWorker, formatOnServer } from '../format';
import { conservativeFormat } from '../format/conservative';
import { preservesContent } from '../format/content';
import { highlightInWorker } from '../worker-highlight';

const CHUNK_MARGIN = 1500;
const LINE_HEIGHT = 21;
const MAX_HIGHLIGHT_CHARS = 256 * 1024;

function markHighlighted(code: HTMLElement): void {
  code.dispatchEvent(new CustomEvent('mirador:highlighted', { bubbles: true }));
}

function highlightLarge(code: HTMLElement): void {
  if (!hasExplicitLanguage(code)) {
    code.dataset.highlightSkipped = '1';
    return;
  }
  const language = languageOf(code);
  void highlightInWorker(code.textContent || '', language).then((html) => {
    if (html == null) {
      code.dataset.highlightSkipped = '1';
      return;
    }
    code.innerHTML = html;
    code.classList.add('hljs');
    markHighlighted(code);
  });
}

/**
 * Markdown 的 `_` 会让 highlight.js 把强调配到很远的位置，单个 span 跨几十行，
 * 后面的 `**加粗**` 也会被吞掉。Markdown 源码按行着色，强调不会跨行。
 */
function highlightMarkdownLines(code: HTMLElement): boolean {
  if (!window.hljs) return false;
  const lines = (code.textContent || '').split('\n');
  code.innerHTML = lines
    .map((line) => window.hljs!.highlight(line, { language: 'markdown', ignoreIllegals: true }).value)
    .join('\n');
  code.classList.add('hljs');
  markHighlighted(code);
  return true;
}

function mountSmallLineTarget(source: HTMLElement): void {
  let anchor: HTMLElement | null = null;
  let overlay: HTMLElement | null = null;

  function activeRoot(): HTMLElement {
    return document.querySelector<HTMLElement>('.source-wrap:not([hidden])') || source;
  }

  function clear(): void {
    anchor?.classList.remove('target');
    anchor = null;
    overlay?.parentNode?.removeChild(overlay);
    overlay = null;
  }

  function apply(): void {
    clear();
    const match = window.location.hash.match(/^#L(\d+)$/);
    if (!match) return;
    const line = Number.parseInt(match[1], 10);
    if (!Number.isFinite(line) || line < 1) return;
    const root = activeRoot();
    const next = root.querySelector<HTMLElement>(`#L${line}`);
    const lines = root.querySelector<HTMLElement>('.source');
    const gutter = root.querySelector<HTMLElement>('.gutter');
    if (!next || !lines || !gutter) return;
    const lineOverlay = document.createElement('div');
    lineOverlay.className = 'source-target-line';
    lineOverlay.style.top = `${14 + (line - 1) * LINE_HEIGHT}px`;
    lineOverlay.style.left = `${gutter.offsetWidth}px`;
    lineOverlay.style.right = '0';
    lines.appendChild(lineOverlay);
    next.classList.add('target');
    anchor = next;
    overlay = lineOverlay;
    window.requestAnimationFrame(() => next.scrollIntoView({ block: 'center' }));
  }

  apply();
  window.addEventListener('hashchange', apply);
  document.addEventListener('mirador:source-format-change', apply);
}
function highlightSmallSource(source: HTMLElement): void {
  const code = source.querySelector<HTMLElement>('.source .code code');
  if (!code || !hasExplicitLanguage(code)) return;
  if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
    highlightLarge(code);
    return;
  }
  if (!window.hljs) return;
  if (languageOf(code) === 'markdown' && highlightMarkdownLines(code)) return;
  try {
    window.hljs.highlightElement(code);
  } catch {
    // keep plain text
  }
  markHighlighted(code);
}

function sourceText(source: HTMLElement): string {
  const chunks = source.querySelectorAll<HTMLElement>('.source-chunk .code code');
  const text = chunks.length
    ? Array.from(chunks).map((code) => code.textContent || '').join('')
    : source.querySelector<HTMLElement>('.source .code code')?.textContent || '';
  // 服务端渲染每个 split('\n') 片段后都追加了 '\n'（含末尾空段），所以 DOM 里的
  // textContent 恒为「原文 + 一个换行」。格式化前去掉这个渲染换行，否则
  // properties 末尾空行、YAML 块标量后的空行会被当作原文内容参与格式化。
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function highlightFormatted(code: HTMLElement): void {
  if (!hasExplicitLanguage(code)) return;
  if (!window.hljs) return;
  try {
    if (languageOf(code) === 'markdown') {
      const lines = (code.textContent || '').split('\n');
      code.innerHTML = lines
        .map((line) => window.hljs!.highlight(line, { language: 'markdown', ignoreIllegals: true }).value)
        .join('\n');
      code.classList.add('hljs');
    } else {
      window.hljs.highlightElement(code);
    }
  } catch {
    // keep plain text
  }
  markHighlighted(code);
}

const FORMAT_OVERLAY_DELAY = 180;
const FORMAT_CHUNK_LINES = 500;
const FORMAT_LARGE_CHARS = 256 * 1024;
const FORMAT_LARGE_LINES = 5000;

function lazyHighlightChunks(container: HTMLElement, chunks: HTMLElement[]): () => void {
  const queue: HTMLElement[] = [];
  let scheduled = false;
  let disposed = false;
  const card = document.querySelector<HTMLElement>('.content-card');

  function nearViewport(chunk: HTMLElement): boolean {
    const current = document.querySelector<HTMLElement>('.content-card');
    const box = current && getComputedStyle(current).overflowY === 'auto'
      ? current.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight || 800 };
    const rect = chunk.getBoundingClientRect();
    return !(rect.bottom < box.top - CHUNK_MARGIN || rect.top > box.bottom + CHUNK_MARGIN);
  }

  function highlightChunk(chunk: HTMLElement): void {
    delete chunk.dataset.highlightQueued;
    if (disposed || chunk.dataset.highlightReady === '1') return;
    if (!nearViewport(chunk)) return;
    const code = chunk.querySelector<HTMLElement>('.code code');
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = '1';
      return;
    }
    chunk.dataset.highlightReady = '1';
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    if (languageOf(code) === 'markdown' && highlightMarkdownLines(code)) return;
    try {
      window.hljs.highlightElement(code);
    } catch {
      // keep plain text
    }
    markHighlighted(code);
  }

  function scheduleHighlight(): void {
    if (disposed || scheduled) return;
    scheduled = true;
    const run = (): void => {
      scheduled = false;
      if (disposed) return;
      const chunk = queue.shift();
      if (!chunk) return;
      highlightChunk(chunk);
      if (queue.length > 0) scheduleHighlight();
    };
    const idle = (window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (idle) idle(run, { timeout: 250 });
    else window.setTimeout(run, 16);
  }

  function ensureHighlight(chunk: HTMLElement): void {
    if (disposed || chunk.dataset.highlightReady === '1' || chunk.dataset.highlightQueued === '1') return;
    const code = chunk.querySelector<HTMLElement>('.code code');
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = '1';
      return;
    }
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      chunk.dataset.highlightReady = '1';
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    chunk.dataset.highlightQueued = '1';
    queue.push(chunk);
    scheduleHighlight();
  }

  function enhanceVisible(): void {
    if (disposed) return;
    chunks.forEach((chunk) => {
      if (nearViewport(chunk)) ensureHighlight(chunk);
    });
  }

  let scheduledEnhance = false;
  function scheduleEnhance(): void {
    if (disposed || scheduledEnhance) return;
    scheduledEnhance = true;
    window.setTimeout(() => {
      scheduledEnhance = false;
      enhanceVisible();
      if (!window.hljs) whenHljsReady(() => { enhanceVisible(); scheduleHighlight(); });
    }, 80);
  }

  window.addEventListener('scroll', scheduleEnhance, { passive: true });
  card?.addEventListener('scroll', scheduleEnhance, { passive: true });
  window.addEventListener('resize', scheduleEnhance);
  container.addEventListener('scroll', scheduleEnhance, { passive: true });
  enhanceVisible();
  if (!window.hljs) {
    whenHljsReady(() => {
      enhanceVisible();
      scheduleHighlight();
    });
  }
  return () => {
    disposed = true;
    queue.length = 0;
    window.removeEventListener('scroll', scheduleEnhance);
    card?.removeEventListener('scroll', scheduleEnhance);
    window.removeEventListener('resize', scheduleEnhance);
    container.removeEventListener('scroll', scheduleEnhance);
  };
}

function buildLargeFormattedView(
  source: HTMLElement,
  lines: string[],
  codeClass: string,
): { view: HTMLElement; cleanup: () => void } {
  const view = document.createElement('div');
  view.className = 'source-wrap source-format-view source-chunked';
  view.dataset.sourceFormatView = '1';
  const digits = String(lines.length).length;
  view.style.setProperty('--gutter-width', `calc(26px + ${digits}ch)`);
  const chunks: HTMLElement[] = [];
  for (let start = 0; start < lines.length; start += FORMAT_CHUNK_LINES) {
    const chunk = lines.slice(start, start + FORMAT_CHUNK_LINES);
    const section = document.createElement('section');
    section.className = 'source-chunk';
    section.dataset.start = String(start + 1);
    section.dataset.rows = String(chunk.length);
    section.style.setProperty('--rows', String(chunk.length));
    const gutter = document.createElement('pre');
    gutter.className = 'gutter';
    const numbers: string[] = [];
    for (let i = 0; i < chunk.length; i += 1) numbers.push(String(start + i + 1));
    gutter.textContent = numbers.join('\n');
    const pre = document.createElement('pre');
    pre.className = 'code';
    const code = document.createElement('code');
    if (codeClass) code.className = codeClass;
    code.textContent = chunk.join('\n');
    pre.appendChild(code);
    section.appendChild(gutter);
    section.appendChild(pre);
    view.appendChild(section);
    chunks.push(section);
  }
  source.insertAdjacentElement('afterend', view);
  const cleanup = lazyHighlightChunks(view, chunks);
  return { view, cleanup };
}

function buildFormattedView(
  source: HTMLElement,
  formatted: string,
  codeClass: string,
): { view: HTMLElement; cleanup: (() => void) | null } {
  // Prettier 以单个结尾换行收尾；直接 split('\n') 会把它变成末尾多一行（行号、
  // 分块与复制文本都不一致）。显示前只去掉这一个结尾换行。
  const body = formatted.replace(/\r?\n$/, '');
  const lines = body.split('\n');
  if (formatted.length > FORMAT_LARGE_CHARS || lines.length > FORMAT_LARGE_LINES) {
    return buildLargeFormattedView(source, lines, codeClass);
  }
  const view = document.createElement('div');
  view.className = 'source-wrap source-format-view';
  view.dataset.sourceFormatView = '1';
  const inner = document.createElement('div');
  inner.className = 'source';
  const gutter = document.createElement('pre');
  gutter.className = 'gutter';
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < lines.length; i += 1) {
    const line = i + 1;
    const anchor = document.createElement('a');
    anchor.id = `L${line}`;
    anchor.href = `#L${line}`;
    anchor.textContent = String(line);
    fragment.appendChild(anchor);
  }
  gutter.appendChild(fragment);
  const pre = document.createElement('pre');
  pre.className = 'code';
  const code = document.createElement('code');
  if (codeClass) code.className = codeClass;
  code.textContent = lines.join('\n');
  pre.appendChild(code);
  inner.appendChild(gutter);
  inner.appendChild(pre);
  view.appendChild(inner);
  source.insertAdjacentElement('afterend', view);
  highlightFormatted(code);
  return { view, cleanup: null };
}

function formattingTimeout(chars: number, server: boolean): number {
  const base = server ? 8000 : 5000;
  const extra = Math.ceil(chars / (256 * 1024)) * 2000;
  return Math.min(30000, base + extra);
}

function showFormatOverlay(
  source: HTMLElement,
): { element: HTMLElement; cleanup: () => void } | null {
  const main = document.querySelector<HTMLElement>('.main');
  if (!main) return null;
  const overlay = document.createElement('div');
  overlay.className = 'source-loading-overlay';
  overlay.setAttribute('role', 'status');
  overlay.setAttribute('aria-label', '正在格式化');
  const skeleton = document.createElement('div');
  skeleton.className = 'source-skeleton';
  const indents = [
    0, 1, 2, 1, 0, 2, 3, 1, 2, 0, 1, 3,
    2, 1, 0, 2, 1, 0,
  ];
  const tokens = [
    [76, 124, 68],
    [56, 168],
    [104, 88, 80],
    [48, 108, 136],
    [132, 144],
    [72, 92, 104],
    [40, 184, 68],
  ];
  for (let i = 0; i < indents.length; i += 1) {
    const row = document.createElement('div');
    row.className = 'source-skeleton-row';
    row.style.setProperty('--indent', String(indents[i]));
    const widths = tokens[i % tokens.length];
    for (const width of widths) {
      const token = document.createElement('span');
      token.className = 'source-skeleton-token';
      token.style.setProperty('--w', `${width}px`);
      row.appendChild(token);
    }
    skeleton.appendChild(row);
  }
  overlay.appendChild(skeleton);
  main.appendChild(overlay);
  const position = (): void => {
    const mainRect = main.getBoundingClientRect();
    const header = document.querySelector<HTMLElement>('.island-head');
    const targetRect = source.getBoundingClientRect();
    const headerBottom = header ? header.getBoundingClientRect().bottom : targetRect.top;
    const visibleTop = Math.max(targetRect.top, headerBottom, 0);
    const visibleBottom = Math.min(targetRect.bottom, window.innerHeight);
    const visibleLeft = Math.max(targetRect.left, 0);
    const visibleRight = Math.min(targetRect.right, window.innerWidth);
    const gutter = source.querySelector<HTMLElement>('.source-chunk .gutter, .source .gutter');
    const code = source.querySelector<HTMLElement>('.source-chunk .code, .source .code');
    const gutterWidth = gutter ? gutter.getBoundingClientRect().width : 48;
    const codePad = code ? parseFloat(getComputedStyle(code).paddingLeft) || 16 : 16;
    overlay.style.left = `${visibleLeft - mainRect.left}px`;
    overlay.style.top = `${visibleTop - mainRect.top}px`;
    overlay.style.width = `${Math.max(0, visibleRight - visibleLeft)}px`;
    overlay.style.height = `${Math.max(0, visibleBottom - visibleTop)}px`;
    overlay.style.paddingLeft = `${Math.round(gutterWidth + codePad)}px`;
  };
  const reposition = (): void => {
    if (!overlay.isConnected) return;
    position();
  };
  position();
  window.requestAnimationFrame(reposition);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;
  observer?.observe(main);
  observer?.observe(source);
  window.addEventListener('resize', reposition, { once: true });
  return {
    element: overlay,
    cleanup: () => {
      observer?.disconnect();
      window.removeEventListener('resize', reposition);
    },
  };
}

interface FormatCandidate {
  provider: string;
  engine: string;
  worker: string;
  language: string;
  filename: string;
}

function formatCandidates(source: HTMLElement, fallback: FormatCandidate): FormatCandidate[] {
  const raw = source.dataset.formatCandidates;
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list = parsed.filter((item): item is FormatCandidate => {
          if (!item || typeof item !== 'object') return false;
          const candidate = item as Record<string, unknown>;
          return typeof candidate.provider === 'string' &&
            typeof candidate.engine === 'string' &&
            typeof candidate.worker === 'string' &&
            typeof candidate.language === 'string' &&
            typeof candidate.filename === 'string';
        });
        if (list.length > 0) return list;
      }
    } catch {
      // Fall back to the single-provider data attributes below.
    }
  }
  return fallback.provider ? [fallback] : [];
}

function setupFormat(source: HTMLElement): void {
  const button = document.getElementById('format-toggle');
  const engine = source.dataset.formatEngine || 'prettier';
  const provider = source.dataset.formatProvider || '';
  const worker = source.dataset.formatWorker || 'core';
  const parser = source.dataset.formatLanguage || '';
  const filename = source.dataset.formatFilename || 'source.txt';
  if (!button || (engine === 'prettier' && !parser)) return;
  const candidates = formatCandidates(source, { provider, engine, worker, language: parser, filename });
  const label = button.querySelector('span:not(.icon)');
  let view: HTMLElement | null = null;
  let formatted: string | null = null;
  let busy = false;
  let overlay: HTMLElement | null = null;
  let overlayCleanup: (() => void) | null = null;
  let overlayTimer = 0;
  let cleanupHighlight: (() => void) | null = null;
  let originalAnchors: Array<{ element: HTMLElement; id: string }> = [];

  function finishOverlay(): void {
    if (overlayTimer) {
      window.clearTimeout(overlayTimer);
      overlayTimer = 0;
    }
    overlayCleanup?.();
    overlayCleanup = null;
    overlay?.remove();
    overlay = null;
  }

  function hideOriginalLineIds(): void {
    if (originalAnchors.length > 0) return;
    originalAnchors = Array.from(source.querySelectorAll<HTMLElement>('[id^="L"]')).map((element) => {
      const id = element.id;
      element.removeAttribute('id');
      return { element, id };
    });
  }

  function restoreOriginalLineIds(): void {
    for (const { element, id } of originalAnchors) {
      if (!element.id) element.id = id;
    }
    originalAnchors = [];
  }

  function notifyFormatChange(): void {
    document.dispatchEvent(new CustomEvent('mirador:source-format-change'));
  }

  function paint(active: boolean): void {
    button!.classList.toggle('is-active', active);
    button!.setAttribute('aria-pressed', String(active));
    button!.dataset.tip = active ? '原文' : '格式化';
    button!.setAttribute('aria-label', active ? '显示原文' : '临时格式化代码');
    if (label) label.textContent = active ? '原文' : '格式化';
  }

  button.addEventListener('click', () => {
    if (busy) return;
    if (view) {
      cleanupHighlight?.();
      cleanupHighlight = null;
      view.remove();
      view = null;
      source.hidden = false;
      restoreOriginalLineIds();
      delete document.body.dataset.sourceFormatted;
      finishOverlay();
      paint(false);
      notifyFormatChange();
      return;
    }
    const show = (text: string): void => {
      const rawClass = source.querySelector<HTMLElement>('.source .code code, .source-chunk .code code')?.className || '';
      const codeClass = rawClass.replace(/\bhljs\b/g, '').trim();
      cleanupHighlight?.();
      source.hidden = true;
      hideOriginalLineIds();
      const built = buildFormattedView(source, text, codeClass);
      view = built.view;
      cleanupHighlight = built.cleanup;
      document.body.dataset.sourceFormatted = '1';
      paint(true);
      notifyFormatChange();
    };
    if (formatted != null) {
      show(formatted);
      return;
    }
    busy = true;
    // Immediate active feedback stays synchronous; the skeleton overlay only
    // appears if formatting is still running after a short delay, avoiding a
    // flash for tiny files that finish quickly.
    paint(true);
    button.setAttribute('aria-disabled', 'true');
    button.dataset.tip = '格式化中…';
    if (label) label.textContent = '格式化中…';
    overlayTimer = window.setTimeout(() => {
      overlayTimer = 0;
      if (!busy) return;
      const shown = showFormatOverlay(source);
      if (shown) {
        overlay = shown.element;
        overlayCleanup = shown.cleanup;
      }
    }, FORMAT_OVERLAY_DELAY);
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const text = sourceText(source);
        const request = (async (): Promise<string | null> => {
          let contentRejected: FormatCandidate | null = null;
          for (const candidate of candidates) {
            const result = candidate.engine === 'system'
              ? await formatOnServer(text, candidate.provider, candidate.filename, formattingTimeout(text.length, true))
              : await formatInWorker(text, candidate.language, candidate.worker, formattingTimeout(text.length, false));
            if (result == null) continue;
            // 所有候选（含系统工具）都过同一道内容保持门：只要改写了非空白内容就
            // 丢弃该候选，继续降级；绝不把改过注释/引号/分号的结果交给用户。
            if (preservesContent(text, result, candidate.language)) return result;
            contentRejected = candidate;
          }
          // 有候选产出但都改写了内容：用内容保持的保守排版兜底（其内部仍会校验，
          // 不通过时返回原文）。
          if (contentRejected != null) return conservativeFormat(text, contentRejected.language);
          return null;
        })();
        void request.then((result) => {
          busy = false;
          button.removeAttribute('aria-disabled');
          finishOverlay();
          if (result == null) {
            showToast('格式化失败或超时，已保留原文');
            paint(false);
            return;
          }
          formatted = result;
          show(result);
        });
      }, 0);
    });
  });
}

export function mountSource(): void {
  const source = document.querySelector<HTMLElement>('.source-wrap');
  if (!source || source.hasAttribute('data-source-lite')) return;
  setupFormat(source);
  const card = document.querySelector<HTMLElement>('.content-card');
  const wrap = source.classList.contains('source-chunked')
    ? source
    : source.querySelector<HTMLElement>('.source-chunked');
  if (!wrap) {
    mountSmallLineTarget(source);
    whenHljsReady(() => highlightSmallSource(source));
    return;
  }
  const chunks = Array.from(wrap.querySelectorAll<HTMLElement>('.source-chunk'));
  if (!chunks.length) return;
  const chunkSize = Number.parseInt(wrap.getAttribute('data-chunk-lines') || '500', 10) || 500;
  const total = Number.parseInt(wrap.getAttribute('data-source-lines') || '0', 10) || 0;

  function startOf(chunk: HTMLElement): number {
    return Number.parseInt(chunk.getAttribute('data-start') || '1', 10) || 1;
  }

  function ensureGutter(chunk: HTMLElement): void {
    if (chunk.dataset.gutterReady === '1') return;
    const start = startOf(chunk);
    const rows = Number.parseInt(chunk.getAttribute('data-rows') || '0', 10) || 0;
    const gutter = chunk.querySelector<HTMLElement>('.gutter');
    if (!gutter || !rows) return;
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < rows; i += 1) {
      const line = start + i;
      const anchor = document.createElement('a');
      anchor.id = `L${line}`;
      anchor.href = `#L${line}`;
      anchor.textContent = String(line);
      fragment.appendChild(anchor);
    }
    if (typeof gutter.replaceChildren === 'function') {
      gutter.replaceChildren(fragment);
    } else {
      gutter.textContent = '';
      gutter.appendChild(fragment);
    }
    chunk.dataset.gutterReady = '1';
  }

  function nearViewport(chunk: HTMLElement): boolean {
    // The card becomes the scroll container only on desktop; recompute on each
    // call so crossing the 900px breakpoint does not leave a stale root.
    const current = document.querySelector<HTMLElement>('.content-card');
    const box = current && getComputedStyle(current).overflowY === 'auto'
      ? current.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight || 800 };
    const rect = chunk.getBoundingClientRect();
    return !(rect.bottom < box.top - CHUNK_MARGIN || rect.top > box.bottom + CHUNK_MARGIN);
  }

  const highlightQueue: HTMLElement[] = [];
  let highlightScheduled = false;

  function highlightChunk(chunk: HTMLElement): void {
    delete chunk.dataset.highlightQueued;
    if (chunk.dataset.highlightReady === '1') return;
    if (!nearViewport(chunk)) return;
    const code = chunk.querySelector<HTMLElement>('.code code');
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = '1';
      return;
    }
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      chunk.dataset.highlightReady = '1';
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    chunk.dataset.highlightReady = '1';
    if (languageOf(code) === 'markdown' && highlightMarkdownLines(code)) return;
    try {
      window.hljs.highlightElement(code);
    } catch {
      // keep plain text
    }
    markHighlighted(code);
  }

  function scheduleHighlight(): void {
    if (highlightScheduled) return;
    highlightScheduled = true;
    const run = (): void => {
      highlightScheduled = false;
      const chunk = highlightQueue.shift();
      if (!chunk) return;
      highlightChunk(chunk);
      if (highlightQueue.length > 0) scheduleHighlight();
    };
    const idle = (window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (idle) idle(run, { timeout: 250 });
    else window.setTimeout(run, 16);
  }

  function ensureHighlight(chunk: HTMLElement): void {
    if (chunk.dataset.highlightReady === '1' || chunk.dataset.highlightQueued === '1') return;
    const code = chunk.querySelector<HTMLElement>('.code code');
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = '1';
      return;
    }
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      chunk.dataset.highlightReady = '1';
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    chunk.dataset.highlightQueued = '1';
    highlightQueue.push(chunk);
    scheduleHighlight();
  }

  let targetAnchor: HTMLElement | null = null;
  let targetOverlay: HTMLElement | null = null;

  function clearTarget(): void {
    targetAnchor?.classList.remove('target');
    targetAnchor = null;
    targetOverlay?.parentNode?.removeChild(targetOverlay);
    targetOverlay = null;
  }

  function goHash(): void {
    const match = window.location.hash.match(/^#L(\d+)$/);
    if (!match) {
      clearTarget();
      return;
    }
    const line = Number.parseInt(match[1], 10);
    const chunk = line > 0 ? chunks[Math.floor((line - 1) / chunkSize)] : null;
    if (!line || (total && line > total) || !chunk) {
      clearTarget();
      return;
    }
    clearTarget();
    ensureGutter(chunk);
    const anchor = document.getElementById(`L${line}`);
    if (!anchor) return;
    const rows = Number.parseInt(chunk.getAttribute('data-rows') || '0', 10) || 0;
    const offset = line - startOf(chunk);
    if (offset >= 0 && offset < rows) {
      const overlay = document.createElement('div');
      overlay.className = 'source-target-line';
      overlay.style.top = `${14 + offset * LINE_HEIGHT}px`;
      chunk.appendChild(overlay);
      targetOverlay = overlay;
    }
    anchor.classList.add('target');
    targetAnchor = anchor;
    window.requestAnimationFrame(() => anchor.scrollIntoView({ block: 'center' }));
  }

  function enhanceVisible(): void {
    chunks.forEach((chunk) => {
      if (!nearViewport(chunk)) return;
      ensureGutter(chunk);
      ensureHighlight(chunk);
    });
  }

  let scheduled = false;
  function scheduleEnhance(): void {
    if (scheduled) return;
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      enhanceVisible();
    }, 80);
  }

  window.addEventListener('scroll', scheduleEnhance, { passive: true });
  card?.addEventListener('scroll', scheduleEnhance, { passive: true });
  window.addEventListener('resize', scheduleEnhance);
  enhanceVisible();
  if (!window.hljs) {
    whenHljsReady(() => {
      enhanceVisible();
      scheduleHighlight();
    });
  }
  window.addEventListener('hashchange', goHash);
  if (window.location.hash) goHash();
}
