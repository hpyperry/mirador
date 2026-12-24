/**
 * The island head keeps actions on the left and file metadata on the right.
 * On narrow screens, or when the row no longer fits, actions collapse into a
 * labeled "more" menu and metadata collapses into a matching "info" menu so
 * every field remains reachable without wrapping the sticky header.
 */
/**
 * The archive reminder uses a native `<details>` so it stays usable without
 * JS. With JS we also reveal it on hover/focus and support click-to-pin,
 * Escape and outside-click dismissal. No new island: this lives inside the
 * existing island-head mount (#233).
 */
function mountArchiveNotices(head: HTMLElement): void {
  const details = head.querySelector<HTMLDetailsElement>('.archive-notices');
  const summary = details?.querySelector<HTMLElement>('.archive-notices-trigger');
  if (!details || !summary) return;
  let pinned = false;
  const focusInside = (): boolean => details.contains(document.activeElement);

  details.addEventListener('pointerenter', () => {
    if (!pinned) details.open = true;
  });
  details.addEventListener('pointerleave', () => {
    if (!pinned && !focusInside()) details.open = false;
  });
  details.addEventListener('focusin', () => {
    if (!pinned) details.open = true;
  });
  details.addEventListener('focusout', () => {
    window.setTimeout(() => {
      if (!pinned && !focusInside() && !details.matches(':hover')) details.open = false;
    }, 0);
  });
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    if (pinned) {
      pinned = false;
      details.open = false;
      return;
    }
    pinned = true;
    details.open = true;
  });
  details.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    pinned = false;
    details.open = false;
    summary.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!pinned || details.contains(event.target as Node)) return;
    pinned = false;
    details.open = false;
  });
}

export function mountIslandHead(): void {
  const head = document.querySelector<HTMLElement>('.island-head');
  if (!head) return;
  mountArchiveNotices(head);
  const actions = head.querySelector<HTMLElement>('.island-actions');
  const more = head.querySelector<HTMLElement>('.island-more');
  const meta = head.querySelector<HTMLElement>('.island-meta');
  const panel = more?.querySelector<HTMLElement>('.page-actions');
  const button = more?.querySelector<HTMLElement>('.more-btn');
  if (!actions || !more || !meta || !panel) return;
  const metaMenu = head.querySelector<HTMLElement>('.island-meta-menu');
  const metaPanel = metaMenu?.querySelector<HTMLElement>('.meta-panel');
  const metaPanelBody = metaMenu?.querySelector<HTMLElement>('.meta-panel-body');
  const metaButton = metaMenu?.querySelector<HTMLElement>('.more-btn');
  if (!metaMenu || !metaPanel || !metaPanelBody || !metaButton) return;

  const narrow = window.matchMedia('(max-width: 900px)');
  const inlineNodes = Array.from(actions.children);
  const hasMeta = meta.childElementCount > 0;
  let collapsed = false;
  let metaCollapsed = false;

  function expand(): void {
    if (!collapsed) return;
    for (const node of inlineNodes) actions!.appendChild(node);
    panel!.hidden = true;
    button?.setAttribute('aria-expanded', 'false');
    head!.classList.remove('is-collapsed');
    collapsed = false;
  }

  function collapse(): void {
    if (collapsed) return;
    for (const node of Array.from(actions!.children)) panel!.appendChild(node);
    head!.classList.add('is-collapsed');
    collapsed = true;
  }

  function expandMeta(): void {
    if (!metaCollapsed) return;
    head!.insertBefore(meta!, metaMenu!);
    metaPanel!.hidden = true;
    metaButton!.setAttribute('aria-expanded', 'false');
    head!.classList.remove('is-meta-collapsed');
    metaCollapsed = false;
  }

  function collapseMeta(): void {
    if (metaCollapsed) return;
    metaPanelBody!.appendChild(meta!);
    metaPanel!.hidden = true;
    metaButton!.setAttribute('aria-expanded', 'false');
    head!.classList.add('is-meta-collapsed');
    metaCollapsed = true;
  }

  function metaNaturalWidth(): number {
    const items = Array.from(meta!.children) as HTMLElement[];
    if (items.length === 0) return 0;
    const gap = Number.parseFloat(getComputedStyle(meta!).columnGap) || 4;
    return items.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0)
      + gap * Math.max(0, items.length - 1);
  }

  let frame = 0;
  function sync(): void {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      expand();
      expandMeta();
      const style = getComputedStyle(head!);
      const padding = (Number.parseFloat(style.paddingLeft) || 0)
        + (Number.parseFloat(style.paddingRight) || 0);
      const available = head!.clientWidth - padding;
      const gap = Number.parseFloat(style.columnGap) || 16;
      const metaWidth = hasMeta ? metaNaturalWidth() : 0;
      if (narrow.matches || actions!.scrollWidth + gap + metaWidth > available) collapse();
      if (hasMeta) {
        const actionWidth = collapsed ? more!.offsetWidth : actions!.scrollWidth;
        if (narrow.matches || actionWidth + gap + metaWidth > available) collapseMeta();
      }
    });
  }

  sync();
  window.addEventListener('resize', sync);
}
