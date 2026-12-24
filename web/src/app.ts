import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/m3.css';
import './styles/m3-components.css';
import './styles/settings.css';
import './styles/format.css';
import './styles/palettes-dark.css';
import './styles/loading.css';
import './styles/settings-help.css';
import { islands } from './islands';
import type { IslandDefinition } from './types';
import { installNavigationLoading } from './ui/loading';

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
};

function markMounted(name: string): void {
  const diagnostics = window.__miradorIslands;
  if (diagnostics && !diagnostics.mounted.includes(name)) diagnostics.mounted.push(name);
}

function markError(name: string, error: unknown): void {
  const diagnostics = window.__miradorIslands;
  const message = `${name}: ${error instanceof Error ? error.message : String(error)}`;
  diagnostics?.errors.push(message);
  console.error(`[mirador] island ${name} failed`, error);
}

function run(island: IslandDefinition): void {
  try {
    const result = island.mount();
    if (result && typeof (result as Promise<void>).catch === 'function') {
      (result as Promise<void>).catch((error) => markError(island.name, error));
    }
    markMounted(island.name);
  } catch (error) {
    markError(island.name, error);
  }
}

function mountVisible(island: IslandDefinition, root: Element): void {
  if (!('IntersectionObserver' in window)) {
    run(island);
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    run(island);
  }, { rootMargin: '1200px 0px' });
  observer.observe(root);
}

function mountIdle(island: IslandDefinition): void {
  const idle = (window as IdleWindow).requestIdleCallback;
  if (idle) idle(() => run(island), { timeout: 1000 });
  else window.setTimeout(() => run(island), 0);
}

/// 服务端渲染的 Markdown 表格已包在 .table-scroll 中；裸 HTML <table> 在这里补齐。
function wrapRawTables(): void {
  for (const table of Array.from(document.querySelectorAll<HTMLTableElement>('.markdown-body table'))) {
    if (table.parentElement?.classList.contains('table-scroll')) continue;
    const wrap = document.createElement('div');
    wrap.className = 'table-scroll';
    table.parentNode?.insertBefore(wrap, table);
    wrap.appendChild(table);
  }
}

const RIPPLE_SELECTOR = [
  '.icon-btn', '.action', '.nav-row', '.dir-sort', '.appearance-opt', '.export-choice',
  '.copy-btn', '.media-btn', '.toc-link', '.toc-top', '.toc-rail-btn', '.toc-close',
  '.search-submit', '.dir-row .dl', '.result-head', '.hit', '.totop',
].join(',');

function initRipple(): void {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const host = (event.target as Element | null)?.closest<HTMLElement>(RIPPLE_SELECTOR);
    if (!host || (host as HTMLButtonElement).disabled) return;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const size = Math.max(rect.width, rect.height) * 2.1;
    const ripple = document.createElement('span');
    ripple.className = 'md-ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
    host.classList.add('is-rippling');
    host.appendChild(ripple);
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      ripple.remove();
      host.classList.remove('is-rippling');
    };
    ripple.addEventListener('animationend', cleanup);
    window.setTimeout(cleanup, 650);
  });
}

interface HistoryBackNavigation {
  canGoBack?: boolean;
}

/**
 * 错误页「返回上一页」：优先回退浏览历史，没有可回退历史时回到安全入口（默认
 * 首页）。Chromium 111+ 的 Navigation API `canGoBack` 能区分「首次直接打开」
 * 与「确实有上一页」，不会像 `history.length` 那样在首个页面掉回 about:blank；
 * 不支持时退回 referrer + history.length 启发式。链接的 href 始终保留首页
 * fallback，禁用 JS 时仍可用。
 */
function initHistoryBack(): void {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element | null;
    const link = target?.closest<HTMLAnchorElement>('a[data-history-back]');
    if (!link) return;
    const fallback = link.dataset.historyFallback || link.getAttribute('href') || '/';
    const navigation = (window as unknown as { navigation?: HistoryBackNavigation }).navigation;
    const canGoBack =
      typeof navigation?.canGoBack === 'boolean'
        ? navigation.canGoBack
        : window.history.length > 1 && document.referrer !== '';
    event.preventDefault();
    if (canGoBack) {
      window.history.back();
      return;
    }
    // 没有可回退的历史时把错误页替换成安全入口，而不是再压一条记录，
    // 避免浏览器后退又回到错误页形成往返。
    window.location.replace(fallback);
  });
}

function boot(): void {
  document.documentElement.classList.remove('no-js');
  document.documentElement.classList.add('js');
  installNavigationLoading();
  wrapRawTables();
  initRipple();
  initHistoryBack();
  window.__miradorIslands = { mounted: [], errors: [] };

  const manifest = (document.body.dataset.islands || '').split(/\s+/).filter(Boolean);
  for (const name of manifest) {
    const island = islands[name];
    if (!island) continue;
    const root = island.root?.() ?? document.body;
    if (!root) continue;
    if (island.when === 'immediate') run(island);
    else if (island.when === 'idle') mountIdle(island);
    else mountVisible(island, root);
  }
  document.documentElement.dataset.islandsReady = 'ready';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
