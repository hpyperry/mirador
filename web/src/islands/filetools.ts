import { copyText, showToast } from '../utils';
import { saveReturnTarget } from '../return-position';

/**
 * File tools in the island head: copy the whole file to the clipboard and
 * search inside the rendered document (count, previous/next, Esc to close).
 */

function contentRoot(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('.markdown-body')
    || document.querySelector<HTMLElement>('.source-wrap:not([hidden])')
    || document.querySelector<HTMLElement>('.source-wrap')
  );
}

function ignoredNode(node: Text): boolean {
  const el = node.parentElement;
  if (!el) return true;
  return !!el.closest(
    '.gutter, .code-bar, .copy-btn, .find-panel, .sr-only, script, style',
  );
}

function clearMarks(root: HTMLElement): void {
  for (const mark of Array.from(root.querySelectorAll('mark.find-hit'))) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  }
}

function allContentRoots(): HTMLElement[] {
  return Array.from(new Set(Array.from(document.querySelectorAll<HTMLElement>('.markdown-body, .source-wrap'))));
}

function headerCharset(response: Response): string {
  const contentType = response.headers.get('content-type') || '';
  const match = /charset\s*=\s*"?([^;"\s]+)/i.exec(contentType);
  return match ? match[1] : '';
}

function decodeCopiedBytes(buffer: ArrayBuffer, charset: string): string {
  const label = charset || 'utf-8';
  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

function mountCopy(button: HTMLElement | null): void {
  if (!button) return;
  let timer = 0;
  button.addEventListener('click', () => {
    if (button.classList.contains('is-busy')) return;
    button.classList.add('is-busy');
    button.dataset.tip = '读取中…';
    void (async () => {
      try {
        const res = await fetch(`${location.pathname}?download=1`, {
          credentials: 'same-origin',
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const charset = headerCharset(res) || button.dataset.charset || 'utf-8';
        const buffer = await res.arrayBuffer();
        await copyText(decodeCopiedBytes(buffer, charset));
        button.classList.add('is-done');
        button.dataset.tip = '已复制';
      } catch {
        button.dataset.tip = '复制失败';
        showToast('复制失败：请允许剪贴板权限，或使用下载');
      }
      button.classList.remove('is-busy');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        button.classList.remove('is-done');
        button.dataset.tip = '复制';
      }, 1500);
    })();
  });
}

function foldedNeedle(text: string): string {
  let out = '';
  for (const ch of text) out += ch.toLowerCase();
  return out;
}

interface FoldedText {
  folded: string;
  starts: number[];
  ends: number[];
}

function foldWithOffsets(text: string): FoldedText {
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index)!;
    const ch = String.fromCodePoint(code);
    const lower = ch.toLowerCase();
    for (let i = 0; i < lower.length; i += 1) {
      starts.push(index);
      ends.push(index + ch.length);
    }
    folded += lower;
    index += ch.length;
  }
  return { folded, starts, ends };
}

function mountFind(): void {
  const initialRoot = contentRoot();
  const activeRoot = (): HTMLElement | null => contentRoot() || initialRoot;
  const panel = document.getElementById('find-panel');
  const input = document.getElementById('find-input') as HTMLInputElement | null;
  const count = document.getElementById('find-count');
  const openButton = document.getElementById('find-open');
  if (!initialRoot || !panel || !input || !count) return;

  let marks: HTMLElement[] = [];
  let active = -1;
  let timer = 0;

  function paintCount(): void {
    count!.textContent = marks.length
      ? `${active + 1}/${marks.length}`
      : '0/0';
  }

  function activate(next: number): void {
    if (marks.length === 0) {
      active = -1;
      paintCount();
      return;
    }
    if (active >= 0 && marks[active]) marks[active].classList.remove('is-active');
    active = (next + marks.length) % marks.length;
    const mark = marks[active];
    mark.classList.add('is-active');
    paintCount();
    mark.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  function run(): void {
    for (const root of allContentRoots()) clearMarks(root);
    marks = [];
    active = -1;
    const query = input!.value.trim();
    if (!query) {
      paintCount();
      return;
    }
    const needle = foldedNeedle(query);
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(activeRoot()!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const value = node.nodeValue || '';
      if (!foldWithOffsets(value).folded.includes(needle) || ignoredNode(node)) continue;
      nodes.push(node);
    }
    const limit = 2000;
    let total = 0;
    for (const node of nodes) {
      if (total >= limit) break;
      const value = node.nodeValue || '';
      const { folded, starts, ends } = foldWithOffsets(value);
      const ranges: Array<[number, number]> = [];
      let from = 0;
      while (ranges.length < limit) {
        const index = folded.indexOf(needle, from);
        if (index < 0) break;
        const last = index + needle.length - 1;
        ranges.push([starts[index], ends[last]]);
        from = index + needle.length;
      }
      const allowed = Math.min(ranges.length, limit - total);
      for (let i = allowed - 1; i >= 0; i--) {
        const scheme = document.createRange();
        scheme.setStart(node, ranges[i][0]);
        scheme.setEnd(node, ranges[i][1]);
        const mark = document.createElement('mark');
        mark.className = 'find-hit';
        scheme.surroundContents(mark);
      }
      total += allowed;
    }
    marks = Array.from(activeRoot()!.querySelectorAll<HTMLElement>('mark.find-hit'));
    if (marks.length) activate(0);
    else paintCount();
  }

  function open(): void {
    panel!.hidden = false;
    input!.focus();
    input!.select();
    if (input!.value) run();
  }

  function close(): void {
    window.clearTimeout(timer);
    panel!.hidden = true;
    for (const root of allContentRoots()) clearMarks(root);
    marks = [];
    active = -1;
    paintCount();
  }

  openButton?.addEventListener('click', () => {
    // 同一个按钮切换：打开时保留输入框里的查询与次数，收起只是隐藏面板。
    if (panel!.hidden) {
      open();
    } else {
      close();
      openButton.focus();
    }
  });
  panel.querySelector('.find-close')?.addEventListener('click', close);
  panel.querySelector('.find-prev')?.addEventListener('click', () => activate(active - 1));
  panel.querySelector('.find-next')?.addEventListener('click', () => activate(active + 1));

  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(run, 120);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      activate(active + (event.shiftKey ? -1 : 1));
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  // highlight.js replaces the code contents wholesale; any marks from an open
  // find panel are detached. Re-run after the late highlight settles.
  document.addEventListener('mirador:highlighted', () => {
    if (panel!.hidden || !input!.value.trim()) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(run, 80);
  });
  document.addEventListener('mirador:source-format-change', () => {
    for (const root of allContentRoots()) clearMarks(root);
    marks = [];
    active = -1;
    if (panel!.hidden || !input!.value.trim()) {
      paintCount();
      return;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(run, 80);
  });

  paintCount();
}

/**
 * Remember the current file when leaving through the breadcrumb, so the
 * directory page can scroll back to its row without putting the file name in
 * the URL.
 */
function mountCrumbReturn(): void {
  const links = document.querySelectorAll<HTMLAnchorElement>('.gap-crumb .crumbs a[href]');
  const parent = links[links.length - 1];
  if (!parent) return;
  parent.addEventListener('click', () => {
    const segment = window.location.pathname.split('/').pop() || '';
    let file = '';
    try {
      file = decodeURIComponent(segment);
    } catch {
      return;
    }
    if (!file) return;
    let dir = '';
    try {
      dir = new URL(parent.href, window.location.href).pathname;
    } catch {
      return;
    }
    saveReturnTarget({ dir, file });
  });
}

export function mountFileTools(): void {
  mountCrumbReturn();
  mountCopy(document.getElementById('copy-file'));
  mountFind();
}
