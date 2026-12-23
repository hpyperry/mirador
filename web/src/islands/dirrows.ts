import { isFreshTarget, saveReturnTarget, takeReturnTarget, type ReturnTarget } from '../return-position';

/**
 * Directory rows keep their action icons visible. The action column is fixed
 * at two slots: normally one icon per action, and when a row has more than two
 * actions the trailing ones move into the row's "more" popup.
 */
const ROW_SLOTS = 2;
/// 与 `.dir-row.is-return` 配合的短暂高亮时长。
const RETURN_FLASH_MS = 2200;

function rowName(row: HTMLElement): string {
  return row.dataset.name ?? row.dataset.file ?? '';
}

function findRow(name: string): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLElement>('.dir-row')).find(
      (node) => rowName(node) === name,
    ) ?? null
  );
}

/// 短暂高亮来源行。`y` 存在时恢复原滚动位置（来源行当时就在视口内，不强行
/// 改变滚动偏移）；没有 `y`（文件页面包屑）时保持原来的居中定位。
function flashRow(row: HTMLElement, y?: number): void {
  requestAnimationFrame(() => {
    const card = document.querySelector<HTMLElement>('.content-card');
    if (typeof y === 'number' && card) card.scrollTop = y;
    else row.scrollIntoView({ block: 'center', inline: 'nearest' });
    row.classList.add('is-return');
    window.setTimeout(() => row.classList.remove('is-return'), RETURN_FLASH_MS);
  });
}

function applyReturnTarget(target: ReturnTarget | null): void {
  if (!target || target.dir !== window.location.pathname || !isFreshTarget(target)) return;
  if (target.file) {
    const row = findRow(target.file);
    if (row) {
      flashRow(row, typeof target.y === 'number' ? target.y : undefined);
      return;
    }
  }
  if (typeof target.y === 'number') {
    const card = document.querySelector<HTMLElement>('.content-card');
    if (card) {
      requestAnimationFrame(() => {
        card.scrollTop = target.y ?? 0;
      });
    }
  }
}

/// 点击目录行里会导航的链接（文件、目录、压缩包或包内条目）时记录来源目录、
/// 行名和滚动位置；返回该目录时恢复滚动并高亮原行。记录以 pathname 为键，
/// 真实目录与压缩包虚拟目录互不覆盖；下载与媒体预览不离开当前目录，不记录。
function rememberRowPosition(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target as Element | null;
  const anchor = target?.closest<HTMLAnchorElement>('a[href]');
  const row = anchor?.closest<HTMLElement>('.dir-row');
  if (!anchor || !row || row.dataset.media) return;
  if (anchor.hasAttribute('data-zip')) return;
  const name = rowName(row);
  if (!name) return;
  let url: URL;
  try {
    url = new URL(anchor.getAttribute('href') ?? '', window.location.href);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) return;
  if (url.searchParams.has('download')) return;
  const card = document.querySelector<HTMLElement>('.content-card');
  saveReturnTarget({
    dir: window.location.pathname,
    file: name,
    y: Math.round(card?.scrollTop ?? 0),
  });
}

/// The filename is the only link in a directory row. Tapping the icon,
/// metadata or blank space should follow it as well, except for row actions
/// and media rows (which open the preview viewer from the whole row).
function mountRowNavigation(): void {
  let pressedRow: HTMLElement | null = null;
  let pressX = 0;
  let pressY = 0;
  let clearTimer = 0;
  const clearPressed = (): void => {
    window.clearTimeout(clearTimer);
    pressedRow?.classList.remove('is-pressed');
    pressedRow = null;
  };
  // 点击行会立即导航：提示保持到页面卸载或短暂延时后再撤掉，
  // 这样触屏按压不会出现“亮一下又灭”的闪烁。
  const releasePressed = (): void => {
    window.clearTimeout(clearTimer);
    clearTimer = window.setTimeout(clearPressed, 450);
  };
  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    const row = target?.closest<HTMLElement>('.dir-row');
    if (!row || target?.closest('.row-actions')) return;
    clearPressed();
    pressX = event.clientX;
    pressY = event.clientY;
    row.classList.add('is-pressed');
    pressedRow = row;
  }, { passive: true });
  document.addEventListener('pointermove', (event) => {
    if (!pressedRow) return;
    if (Math.abs(event.clientX - pressX) > 8 || Math.abs(event.clientY - pressY) > 8) clearPressed();
  }, { passive: true });
  document.addEventListener('pointerup', releasePressed, { passive: true });
  document.addEventListener('pointercancel', clearPressed, { passive: true });
  window.addEventListener('pagehide', clearPressed, { passive: true });
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element | null;
    const row = target?.closest<HTMLElement>('.dir-row');
    if (!row || row.dataset.media) return;
    if (target?.closest('a, button, summary, input, select, textarea, label, [role="button"], .row-actions, .more-panel')) return;
    const link = row.querySelector<HTMLAnchorElement>('a.nm[href]');
    if (!link) return;
    const selection = window.getSelection?.();
    if (selection && selection.toString().trim().length > 0) return;
    link.click();
  });
}

interface RowState {
  actions: HTMLElement;
  more: HTMLElement;
  panel: HTMLElement;
  button: HTMLElement;
}

function rowItems(state: RowState): HTMLElement[] {
  const inline = Array.from(
    state.actions.querySelectorAll<HTMLElement>(':scope > .dl:not(.more-btn)'),
  );
  const hidden = Array.from(
    state.panel.querySelectorAll<HTMLElement>(':scope > .dl'),
  );
  return inline.concat(hidden);
}

type SortKey = 'name' | 'size' | 'time';
type SortDir = 'asc' | 'desc';

function compareText(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

function mountDirSort(): void {
  const list = document.querySelector<HTMLElement>('.dir-list');
  const head = list?.querySelector<HTMLElement>('.dir-head');
  if (!list || !head) return;
  const listEl = list;
  const headEl = head;
  const rows = Array.from(listEl.querySelectorAll<HTMLElement>(':scope > .dir-row'));
  if (rows.length === 0) return;
  const buttons = Array.from(headEl.querySelectorAll<HTMLButtonElement>('.dir-sort'));
  let state: { key: SortKey | null; dir: SortDir } = { key: null, dir: 'asc' };

  function nameOf(row: HTMLElement): string {
    return row.querySelector('.nm')?.textContent ?? '';
  }

  function compareRows(a: HTMLElement, b: HTMLElement): number {
    const aDir = a.dataset.kind === 'dir';
    const bDir = b.dataset.kind === 'dir';
    if (aDir !== bDir) return aDir ? -1 : 1;
    let primary = 0;
    if (state.key === 'name' || state.key === null) {
      primary = compareText(nameOf(a), nameOf(b));
    } else if (state.key === 'time' || !aDir) {
      const attr = state.key === 'size' ? 'size' : 'mtime';
      const left = Number(a.dataset[attr] ?? '0');
      const right = Number(b.dataset[attr] ?? '0');
      primary = left === right ? 0 : left < right ? -1 : 1;
    }
    if (primary === 0) return compareText(nameOf(a), nameOf(b));
    return state.dir === 'desc' ? -primary : primary;
  }

  function updateHead(): void {
    for (const col of headEl.querySelectorAll<HTMLElement>('.head-col')) {
      const button = col.querySelector<HTMLButtonElement>('.dir-sort');
      const key = button?.dataset.sort;
      if (!key) continue;
      if (key === state.key) {
        col.setAttribute('aria-sort', state.dir === 'asc' ? 'ascending' : 'descending');
      } else {
        col.setAttribute('aria-sort', 'none');
      }
    }
  }

  function applySort(): void {
    const sorted = rows.slice().sort(compareRows);
    for (const row of sorted) listEl.appendChild(row);
    updateHead();
  }

  for (const button of buttons) {
    button.disabled = false;
    button.addEventListener('click', () => {
      const key = button.dataset.sort;
      if (key !== 'name' && key !== 'size' && key !== 'time') return;
      if (state.key === key) {
        state = { key, dir: state.dir === 'asc' ? 'desc' : 'asc' };
      } else if (state.key === null && key === 'name') {
        state = { key, dir: 'desc' };
      } else {
        state = { key, dir: 'asc' };
      }
      applySort();
    });
  }
  updateHead();
}

export function mountDirRows(): void {
  mountDirSort();
  mountRowNavigation();
  applyReturnTarget(takeReturnTarget(window.location.pathname));
  document.addEventListener('click', rememberRowPosition);
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    applyReturnTarget(takeReturnTarget(window.location.pathname));
  });
  const states: RowState[] = [];
  for (const row of document.querySelectorAll<HTMLElement>('.dir-row')) {
    const actions = row.querySelector<HTMLElement>('.row-actions');
    const more = actions?.querySelector<HTMLElement>('.row-more');
    const panel = more?.querySelector<HTMLElement>('.page-actions');
    const button = more?.querySelector<HTMLElement>('.more-btn');
    if (!actions || !more || !panel || !button) continue;
    if (!actions.querySelector('.dl')) continue;
    states.push({ actions, more, panel, button });
  }
  if (states.length === 0) return;

  function apply(): void {
    const slots = ROW_SLOTS;
    for (const state of states) {
      const items = rowItems(state);
      const total = items.length;
      const hidden = total > slots;
      const visible = hidden ? 1 : total;
      const wasOpen = !state.panel.hidden;
      state.panel.hidden = !hidden || !wasOpen;
      state.button.setAttribute('aria-expanded', String(!state.panel.hidden));
      state.more.hidden = !hidden;
      items.forEach((item, index) => {
        const host = index < visible ? state.actions : state.panel;
        if (item.parentElement !== host) host.appendChild(item);
      });
      // Keep the "more" trigger as the last item so the popup stays anchored
      // to the right edge of the action column.
      if (state.more.parentElement !== state.actions) {
        state.actions.appendChild(state.more);
      }
    }
  }

  apply();
  window.addEventListener('resize', apply);
}
