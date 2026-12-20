const RAIL_WIDTH = 10;
const RAIL_INSET = 10;
const BOTTOM_GAP = 8;
const EDGE_GAP = 14;
const TOTOP_GAP = 12;
const SCROLL_MIN = 24;
const SCROLL_FADE_MS = 900;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function mountCardScrollbar(): void {
  const card = document.querySelector<HTMLElement>('.content-card');
  const main = card?.parentElement;
  if (!card || !main) return;

  // 普通源码页在桌面端由 minimap 岛统一管理滚动条；窄屏下 minimap 隐藏，
  // 改由通用滚动条岛接管同一个主岛滚动容器。
  const sourceNormal = document.body.dataset.page === 'source' && document.body.dataset.sourceLite !== '1';
  const mobileQuery = window.matchMedia('(max-width: 900px)');
  const findPanel = document.querySelector<HTMLElement>('.find-panel');
  const totop = document.querySelector<HTMLElement>('.totop');

  let rail: HTMLDivElement | null = null;
  let thumb: HTMLDivElement | null = null;
  let active = false;
  let railHeight = 0;
  let thumbHeight = 0;
  let dragging = false;
  let grab = 0;
  let layoutFrame = 0;
  let scrollFrame = 0;
  let fadeTimer = 0;

  function shouldOwnScroller(): boolean {
    return !(sourceNormal && !mobileQuery.matches);
  }

  function ensureRail(): void {
    if (rail) return;
    rail = document.createElement('div');
    rail.className = 'card-scrollbar';
    rail.setAttribute('aria-hidden', 'true');
    thumb = document.createElement('div');
    thumb.className = 'card-scrollbar-thumb';
    rail.appendChild(thumb);
    main!.appendChild(rail);
    document.body.classList.add('has-card-scrollbar');

    rail.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !rail || !thumb) return;
      const thumbRect = thumb.getBoundingClientRect();
      const inside = event.clientY >= thumbRect.top && event.clientY <= thumbRect.bottom;
      grab = inside ? event.clientY - thumbRect.top : thumbHeight / 2;
      dragging = true;
      rail.classList.add('is-dragging');
      try {
        rail.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers cannot be captured; dragging still works inside the rail.
      }
      scrollToPointer(event.clientY);
      event.preventDefault();
    });
    rail.addEventListener('pointermove', (event) => {
      if (dragging) scrollToPointer(event.clientY);
    });
    const stopDragging = (): void => {
      dragging = false;
      rail?.classList.remove('is-dragging');
    };
    rail.addEventListener('pointerup', stopDragging);
    rail.addEventListener('pointercancel', stopDragging);
    rail.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        card!.scrollTop += event.deltaY;
      },
      { passive: false },
    );
  }

  function scrollRatio(): number {
    const max = Math.max(0, card!.scrollHeight - card!.clientHeight);
    return max > 0 ? clamp(card!.scrollTop / max, 0, 1) : 0;
  }

  function markScrolling(): void {
    if (!rail) return;
    rail.classList.add('is-scrolling');
    window.clearTimeout(fadeTimer);
    fadeTimer = window.setTimeout(() => rail?.classList.remove('is-scrolling'), SCROLL_FADE_MS);
  }

  function render(): void {
    if (!rail || !thumb) return;
    const scrollable = card!.scrollHeight > card!.clientHeight;
    if (railHeight > 0) {
      thumbHeight = scrollable
        ? clamp(Math.round((railHeight * card!.clientHeight) / Math.max(card!.scrollHeight, 1)), SCROLL_MIN, railHeight)
        : 0;
      thumb.style.height = `${thumbHeight}px`;
      thumb.style.top = `${Math.round(scrollRatio() * Math.max(0, railHeight - thumbHeight))}px`;
      thumb.hidden = !scrollable;
      rail.style.pointerEvents = scrollable ? '' : 'none';
    }
  }

  function layout(): void {
    const nextActive = shouldOwnScroller();
    if (nextActive !== active) {
      active = nextActive;
      if (!active) {
        if (rail) {
          rail.style.display = 'none';
          rail.classList.remove('is-scrolling', 'is-dragging');
        }
        if (findPanel) findPanel.style.right = '';
        if (totop) totop.style.right = '';
        railHeight = 0;
        return;
      }
    }
    if (!active) return;
    ensureRail();
    rail!.style.display = '';

    const mainRect = main!.getBoundingClientRect();
    const cardRect = card!.getBoundingClientRect();
    const cardLeft = card!.offsetParent === main ? card!.offsetLeft : cardRect.left - mainRect.left;
    const cardTop = card!.offsetParent === main ? card!.offsetTop : cardRect.top - mainRect.top;
    const head = card!.querySelector<HTMLElement>('.island-head');
    const headHeight = head ? head.offsetHeight : 0;
    const contentRight = cardLeft + card!.clientLeft + card!.clientWidth;
    // Keep the thumb inside the island's rounded corners and clearly off the edge.
    const railLeft = Math.round(contentRight - RAIL_WIDTH - RAIL_INSET);
    // Pages without a sticky header start just below the island's rounded top edge.
    const topGap = headHeight > 0 ? 0 : BOTTOM_GAP;
    const railTop = Math.round(cardTop + card!.clientTop + headHeight + topGap);
    railHeight = Math.round(Math.max(0, card!.clientHeight - headHeight - topGap - BOTTOM_GAP));
    rail!.style.left = `${railLeft}px`;
    rail!.style.top = `${railTop}px`;
    rail!.style.height = `${railHeight}px`;
    if (findPanel) findPanel.style.right = `${RAIL_WIDTH + RAIL_INSET + EDGE_GAP}px`;
    if (totop) {
      totop.style.right = `${Math.round(window.innerWidth - mainRect.left - railLeft + TOTOP_GAP)}px`;
    }
    render();
  }

  function scheduleLayout(): void {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      layout();
    });
  }

  function scrollToPointer(clientY: number): void {
    if (!rail || railHeight <= 0 || thumbHeight <= 0) return;
    const rect = rail.getBoundingClientRect();
    const max = Math.max(0, card!.scrollHeight - card!.clientHeight);
    const top = clamp(clientY - rect.top - grab, 0, rect.height - thumbHeight);
    const ratio = top / Math.max(1, rect.height - thumbHeight);
    card!.scrollTop = Math.round(ratio * max);
  }

  card.addEventListener(
    'scroll',
    () => {
      if (!active) return;
      markScrolling();
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        render();
      });
    },
    { passive: true },
  );
  window.addEventListener('resize', scheduleLayout);
  mobileQuery.addEventListener('change', scheduleLayout);
  document.addEventListener('load', scheduleLayout, true);
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(scheduleLayout)
    : null;
  const observed = new Set<Element>();
  function observeContents(): void {
    if (!resizeObserver) return;
    for (const element of Array.from(observed)) {
      if (!card!.contains(element)) {
        resizeObserver.unobserve(element);
        observed.delete(element);
      }
    }
    const targets = [card!, ...Array.from(card!.children)];
    for (const element of targets) {
      if (observed.has(element)) continue;
      observed.add(element);
      resizeObserver.observe(element);
    }
  }
  observeContents();
  if (typeof MutationObserver === 'function') {
    const mutationObserver = new MutationObserver(() => {
      observeContents();
      scheduleLayout();
    });
    mutationObserver.observe(card, { childList: true, subtree: true });
  }

  layout();
}
