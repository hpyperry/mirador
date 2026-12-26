import { pushLayer } from '../ui/layers';
import { abortAfter, isNarrow } from '../utils';
import { saveReturnTarget } from '../return-position';

/** Search results that point at a directory use the existing directory-row
 * return target to scroll to and briefly highlight the matched file. */
function mountResultReturnTargets(): void {
  document.addEventListener('click', (event) => {
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>(
      'a.result-head[data-return-dir]',
    );
    if (!link) return;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) return;
    const dir = link.dataset.returnDir;
    const file = link.dataset.returnFile;
    if (!dir || !file) return;
    saveReturnTarget({ dir, file });
  });
}

function markNode(node: Node, needle: string): void {
  if (!needle) return;
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue || '';
    const lower = text.toLowerCase();
    let index = lower.indexOf(needle);
    if (index < 0) return;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    while (index >= 0) {
      if (index > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, index)));
      const mark = document.createElement('mark');
      mark.textContent = text.slice(index, index + needle.length);
      fragment.appendChild(mark);
      cursor = index + needle.length;
      index = lower.indexOf(needle, cursor);
    }
    if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
    node.parentNode?.replaceChild(fragment, node);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as Element;
  if (
    element.tagName === 'MARK' ||
    element.tagName === 'SCRIPT' ||
    element.tagName === 'STYLE' ||
    element.classList.contains('icon') ||
    element.hasAttribute('data-icon')
  ) return;
  Array.from(node.childNodes).forEach((child) => markNode(child, needle));
}

/** Highlight the query in result paths (directory + basename), folder results
 * and snippets. Icons and badges are never selected or rewritten. */
function highlightSearchResults(root: ParentNode, needle: string): void {
  if (!needle) return;
  root
    .querySelectorAll<HTMLElement>('.result-head .result-dir, .result-head .result-name, .hit-snippet')
    .forEach((node) => markNode(node, needle));
}

function summarizeSearch(root: ParentNode): { files: number; folders: number; hits: number } {
  let files = 0;
  let folders = 0;
  let hits = 0;
  root.querySelectorAll<HTMLElement>('.result-group').forEach((group) => {
    if (group.dataset.kind === 'folder') folders += 1;
    else files += 1;
    hits += Number(group.dataset.hits || '0');
  });
  return { files, folders, hits };
}

function searchMetaBadge(meta: HTMLElement, key: string, label: string): void {
  let badge = meta.querySelector<HTMLElement>(`[data-meta="${key}"]`);
  if (!badge) {
    if (key !== 'folders') return;
    const template = meta.querySelector<HTMLElement>('[data-meta="files"]');
    if (!template) return;
    badge = document.createElement('span');
    badge.className = 'badge';
    badge.dataset.meta = 'folders';
    const icon = template.querySelector('.icon');
    if (icon) badge.appendChild(icon.cloneNode(true));
    const text = document.createElement('span');
    text.className = 'badge-label';
    badge.appendChild(text);
    meta.insertBefore(badge, meta.querySelector('[data-meta="hits"]'));
  }
  const text = badge.querySelector<HTMLElement>('.badge-label');
  if (text) text.textContent = label;
}

/** Recompute the loaded counts from the DOM. "已显示" stays until the scan is
 * complete and was not truncated; only then are the numbers presented as totals. */
function setSearchMeta(exact: boolean): void {
  const meta = document.querySelector<HTMLElement>('.search-head .page-meta');
  if (!meta) return;
  const { files, folders, hits } = summarizeSearch(document);
  const prefix = exact ? '' : '已显示 ';
  searchMetaBadge(meta, 'files', `${prefix}${files} 个文件`);
  if (folders > 0) searchMetaBadge(meta, 'folders', `${prefix}${folders} 个文件夹`);
  searchMetaBadge(meta, 'hits', `${prefix}${hits} 条结果`);
  meta.setAttribute('data-search-exact', exact ? '1' : '0');
}

function syncEmptyState(body: Element | null, doc: Document, incoming: Element[]): void {
  if (!body) return;
  const current = body.querySelector('.empty-state');
  if (incoming.length > 0) {
    current?.remove();
    return;
  }
  const incomingEmpty = doc.querySelector('.empty-state');
  if (current && incomingEmpty) current.replaceWith(document.importNode(incomingEmpty, true));
}

export function mountSearch(): void {
  const wrap = document.querySelector<HTMLElement>('.search-wrap');
  if (!wrap) return;
  const link = document.getElementById('search-open');
  const pop = document.getElementById('search-pop');
  const input = document.getElementById('search-input') as HTMLInputElement | null;
  const form = document.getElementById('search-form') as HTMLFormElement | null;
  if (!link || !pop || !input || !form) return;

  let offLayer: (() => void) | null = null;
  function setOpen(open: boolean): void {
    pop!.hidden = !open;
    link!.setAttribute('aria-expanded', String(open));
    if (open) {
      if (!offLayer) {
        offLayer = pushLayer({
          id: 'search',
          contains: (target) => wrap!.contains(target),
          onDismiss: () => setOpen(false),
        });
      }
      window.setTimeout(() => {
        if (!pop!.hidden) input!.focus();
      }, 0);
    } else {
      offLayer?.();
      offLayer = null;
    }
  }

  link.addEventListener('click', (event) => {
    if (isNarrow() || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setOpen(pop.hidden);
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null;
    const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));
    if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      if (isNarrow()) {
        window.location.assign('/search?__mirador=search');
        return;
      }
      setOpen(true);
    }
  });

  form.addEventListener('submit', () => setOpen(false));

  if (document.body.dataset.page === 'search') mountSearchResults();
}

function mountSearchResults(): void {
  mountResultReturnTargets();
  window.addEventListener('pageshow', () => {
    document.querySelectorAll<HTMLAnchorElement>('a.search-more.is-loading').forEach((more) => {
      more.classList.remove('is-loading');
      more.removeAttribute('aria-disabled');
      const label = more.querySelector('span');
      if (label) label.textContent = '继续搜索';
    });
  });
  const query = (new URLSearchParams(window.location.search).get('q') || '').trim().toLowerCase();
  if (!query) return;
  highlightSearchResults(document, query);
  let truncatedSoFar = false;
  const initialBody = document.querySelector('.page-body');
  const fromCursor = initialBody?.getAttribute('data-search-from-cursor') === '1';

  document.addEventListener('click', async (event) => {
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a.search-more');
    if (!link) return;
    event.preventDefault();
    if (link.classList.contains('is-loading')) return;
    const wrap = link.closest('.search-more-wrap');
    if (!wrap) return;
    const label = link.querySelector('span');
    link.classList.add('is-loading');
    link.setAttribute('aria-disabled', 'true');
    if (label) label.textContent = '正在加载…';
    const timeout = abortAfter(8000);
    try {
      const response = await fetch(link.href, {
        headers: { Accept: 'text/html' },
        signal: timeout.signal,
      });
      if (!response.ok) throw new Error(String(response.status));
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const body = document.querySelector('.page-body');
      const incoming = Array.from(doc.querySelectorAll('.result-group'));
      syncEmptyState(body, doc, incoming);
      for (const group of incoming) {
        const imported = document.importNode(group, true);
        body?.insertBefore(imported, wrap);
      }
      highlightSearchResults(body || document, query);
      const incomingBody = doc.querySelector('.page-body');
      truncatedSoFar =
        truncatedSoFar ||
        wrap.getAttribute('data-search-truncated') === '1' ||
        incomingBody?.getAttribute('data-search-truncated') === '1';
      const next = doc.querySelector('.search-more-wrap');
      if (next) {
        wrap.replaceWith(document.importNode(next, true));
        setSearchMeta(false);
      } else {
        wrap.remove();
        setSearchMeta(!fromCursor && !truncatedSoFar);
      }
      body?.setAttribute('data-search-state', next || fromCursor || truncatedSoFar ? 'partial' : 'exact');
    } catch {
      if (label) label.textContent = '加载失败，重试';
      link.classList.remove('is-loading');
      link.removeAttribute('aria-disabled');
    } finally {
      timeout.cancel();
    }
  });
}
