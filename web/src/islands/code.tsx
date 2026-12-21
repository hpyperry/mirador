import { render } from 'preact';
import { useRef } from 'preact/hooks';
import { copyWithFeedback } from '../copy-feedback';
import { Icon } from '../icons';
import { hasExplicitLanguage, languageOf, whenHljsReady } from '../utils';

const MAX_HIGHLIGHT_CHARS = 256 * 1024;

function CodeBar({ code, lang, skipped }: { code: HTMLElement; lang: string; skipped: boolean }) {
  const button = useRef<HTMLButtonElement>(null);

  return (
    <>
      <span class="lang">
        <Icon name="code" />
        {lang}
        {skipped ? ' · 高亮已关闭' : ''}
      </span>
      <button
        ref={button}
        class="copy-btn"
        type="button"
        aria-label="复制代码"
        onClick={() => {
          if (button.current) void copyWithFeedback(button.current, code.innerText);
        }}
      >
        <Icon name="copy" />
        <span class="copy-label">复制</span>
      </button>
    </>
  );
}

export function mountMarkdownCode(): void {
  const article = document.querySelector('.markdown-body');
  if (!article) return;
  const pending = new Set<{
    wrapper: HTMLElement;
    observer: IntersectionObserver | null;
    highlight: () => void;
  }>();

  function currentRoot(): HTMLElement | null {
    const card = document.querySelector<HTMLElement>('.content-card');
    return card && getComputedStyle(card).overflowY === 'auto' ? card : null;
  }

  function observe(record: { wrapper: HTMLElement; observer: IntersectionObserver | null; highlight: () => void }): void {
    record.observer?.disconnect();
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      pending.delete(record);
      whenHljsReady(record.highlight);
    }, { root: currentRoot(), rootMargin: '1200px 0px' });
    record.observer = observer;
    observer.observe(record.wrapper);
  }

  const breakpoint = window.matchMedia('(max-width: 900px)');
  breakpoint.addEventListener('change', () => {
    for (const record of pending) observe(record);
  });

  const blocks = Array.from(article.querySelectorAll<HTMLElement>('pre > code'));
  for (const code of blocks) {
    const pre = code.parentElement;
    if (!pre || pre.closest('.code-block')) continue;
    const wrapper = document.createElement('div');
    wrapper.className = 'code-block';
    const bar = document.createElement('div');
    bar.className = 'code-bar';
    pre.parentNode?.insertBefore(wrapper, pre);
    wrapper.appendChild(bar);
    wrapper.appendChild(pre);

    const lang = languageOf(code);
    const skipped = Boolean(code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS);
    if (skipped) code.dataset.highlightSkipped = '1';
    render(<CodeBar code={code} lang={lang} skipped={skipped} />, bar);

    if (skipped || !hasExplicitLanguage(code)) continue;
    const highlight = () => {
      if (!window.hljs) return;
      try {
        window.hljs.highlightElement(code);
      } catch {
        // keep plain text
      }
      code.dispatchEvent(new CustomEvent('mirador:highlighted', { bubbles: true }));
    };
    if ('IntersectionObserver' in window) {
      const record = { wrapper, observer: null as IntersectionObserver | null, highlight };
      pending.add(record);
      observe(record);
    } else {
      whenHljsReady(highlight);
    }
  }
}
