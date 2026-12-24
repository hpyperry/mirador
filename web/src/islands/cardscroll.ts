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

/** Custom scrollbar for the content card, laid out inside the island edge. */
class CardScrollbar {
  private readonly card: HTMLElement;
  private readonly main: HTMLElement;
  private readonly sourceNormal: boolean;
  private readonly mobileQuery = window.matchMedia('(max-width: 900px)');
  private readonly findPanel: HTMLElement | null;
  private readonly totop: HTMLElement | null;
  private rail: HTMLDivElement | null = null;
  private thumb: HTMLDivElement | null = null;
  private active = false;
  private railHeight = 0;
  private thumbHeight = 0;
  private dragging = false;
  private grab = 0;
  private layoutFrame = 0;
  private scrollFrame = 0;
  private fadeTimer = 0;
  private readonly resizeObserver =
    typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.scheduleLayout()) : null;
  private readonly observed = new Set<Element>();

  constructor(card: HTMLElement, main: HTMLElement) {
    this.card = card;
    this.main = main;
    // 普通源码页在桌面端由 minimap 岛统一管理滚动条；窄屏下 minimap 隐藏，
    // 改由通用滚动条岛接管同一个主岛滚动容器。
    this.sourceNormal =
      document.body.dataset.page === 'source' && document.body.dataset.sourceLite !== '1';
    this.findPanel = document.querySelector<HTMLElement>('.find-panel');
    this.totop = document.querySelector<HTMLElement>('.totop');
  }

  private shouldOwnScroller(): boolean {
    return !(this.sourceNormal && !this.mobileQuery.matches);
  }

  private ensureRail(): void {
    if (this.rail) return;
    const rail = document.createElement('div');
    rail.className = 'card-scrollbar';
    rail.setAttribute('aria-hidden', 'true');
    const thumb = document.createElement('div');
    thumb.className = 'card-scrollbar-thumb';
    rail.appendChild(thumb);
    this.main.appendChild(rail);
    this.rail = rail;
    this.thumb = thumb;
    document.body.classList.add('has-card-scrollbar');
    this.bindRail(rail);
  }

  private bindRail(rail: HTMLDivElement): void {
    rail.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.thumb) return;
      const thumbRect = this.thumb.getBoundingClientRect();
      const inside = event.clientY >= thumbRect.top && event.clientY <= thumbRect.bottom;
      this.grab = inside ? event.clientY - thumbRect.top : this.thumbHeight / 2;
      this.dragging = true;
      rail.classList.add('is-dragging');
      try {
        rail.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers cannot be captured; dragging still works inside the rail.
      }
      this.scrollToPointer(event.clientY);
      event.preventDefault();
    });
    rail.addEventListener('pointermove', (event) => {
      if (this.dragging) this.scrollToPointer(event.clientY);
    });
    const stopDragging = (): void => {
      this.dragging = false;
      rail.classList.remove('is-dragging');
    };
    rail.addEventListener('pointerup', stopDragging);
    rail.addEventListener('pointercancel', stopDragging);
    rail.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        this.card.scrollTop += event.deltaY;
      },
      { passive: false },
    );
  }

  private scrollRatio(): number {
    const max = Math.max(0, this.card.scrollHeight - this.card.clientHeight);
    return max > 0 ? clamp(this.card.scrollTop / max, 0, 1) : 0;
  }

  private markScrolling(): void {
    if (!this.rail) return;
    this.rail.classList.add('is-scrolling');
    window.clearTimeout(this.fadeTimer);
    this.fadeTimer = window.setTimeout(
      () => this.rail?.classList.remove('is-scrolling'),
      SCROLL_FADE_MS,
    );
  }

  private render(): void {
    const { rail, thumb, card } = this;
    if (!rail || !thumb) return;
    const scrollable = card.scrollHeight > card.clientHeight;
    if (this.railHeight > 0) {
      this.thumbHeight = scrollable
        ? clamp(
            Math.round((this.railHeight * card.clientHeight) / Math.max(card.scrollHeight, 1)),
            SCROLL_MIN,
            this.railHeight,
          )
        : 0;
      thumb.style.height = `${this.thumbHeight}px`;
      thumb.style.top = `${Math.round(this.scrollRatio() * Math.max(0, this.railHeight - this.thumbHeight))}px`;
      thumb.hidden = !scrollable;
      rail.style.pointerEvents = scrollable ? '' : 'none';
    }
  }

  private layout(): void {
    const nextActive = this.shouldOwnScroller();
    if (nextActive !== this.active) {
      this.active = nextActive;
      if (!this.active) {
        if (this.rail) {
          this.rail.style.display = 'none';
          this.rail.classList.remove('is-scrolling', 'is-dragging');
        }
        if (this.findPanel) this.findPanel.style.right = '';
        if (this.totop) this.totop.style.right = '';
        this.railHeight = 0;
        return;
      }
    }
    if (!this.active) return;
    this.ensureRail();
    const rail = this.rail!;
    const card = this.card;
    rail.style.display = '';

    const mainRect = this.main.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const cardLeft = card.offsetParent === this.main ? card.offsetLeft : cardRect.left - mainRect.left;
    const cardTop = card.offsetParent === this.main ? card.offsetTop : cardRect.top - mainRect.top;
    const head = card.querySelector<HTMLElement>('.island-head');
    const headHeight = head ? head.offsetHeight : 0;
    const contentRight = cardLeft + card.clientLeft + card.clientWidth;
    // Keep the thumb inside the island's rounded corners and clearly off the edge.
    const railLeft = Math.round(contentRight - RAIL_WIDTH - RAIL_INSET);
    // Pages without a sticky header start just below the island's rounded top edge.
    const topGap = headHeight > 0 ? 0 : BOTTOM_GAP;
    const railTop = Math.round(cardTop + card.clientTop + headHeight + topGap);
    this.railHeight = Math.round(
      Math.max(0, card.clientHeight - headHeight - topGap - BOTTOM_GAP),
    );
    rail.style.left = `${railLeft}px`;
    rail.style.top = `${railTop}px`;
    rail.style.height = `${this.railHeight}px`;
    if (this.findPanel) this.findPanel.style.right = `${RAIL_WIDTH + RAIL_INSET + EDGE_GAP}px`;
    if (this.totop) {
      this.totop.style.right = `${Math.round(window.innerWidth - mainRect.left - railLeft + TOTOP_GAP)}px`;
    }
    this.render();
  }

  private scheduleLayout(): void {
    if (this.layoutFrame) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0;
      this.layout();
    });
  }

  private scrollToPointer(clientY: number): void {
    if (!this.rail || this.railHeight <= 0 || this.thumbHeight <= 0) return;
    const rect = this.rail.getBoundingClientRect();
    const max = Math.max(0, this.card.scrollHeight - this.card.clientHeight);
    const top = clamp(clientY - rect.top - this.grab, 0, rect.height - this.thumbHeight);
    const ratio = top / Math.max(1, rect.height - this.thumbHeight);
    this.card.scrollTop = Math.round(ratio * max);
  }

  private bindCard(): void {
    this.card.addEventListener(
      'scroll',
      () => {
        if (!this.active) return;
        this.markScrolling();
        if (this.scrollFrame) return;
        this.scrollFrame = requestAnimationFrame(() => {
          this.scrollFrame = 0;
          this.render();
        });
      },
      { passive: true },
    );
    window.addEventListener('resize', () => this.scheduleLayout());
    this.mobileQuery.addEventListener('change', () => this.scheduleLayout());
    document.addEventListener('load', () => this.scheduleLayout(), true);
  }

  private observeContents(): void {
    if (!this.resizeObserver) return;
    for (const element of Array.from(this.observed)) {
      if (!this.card.contains(element)) {
        this.resizeObserver.unobserve(element);
        this.observed.delete(element);
      }
    }
    const targets = [this.card, ...Array.from(this.card.children)];
    for (const element of targets) {
      if (this.observed.has(element)) continue;
      this.observed.add(element);
      this.resizeObserver.observe(element);
    }
  }

  private watchMutations(): void {
    this.observeContents();
    if (typeof MutationObserver !== 'function') return;
    const mutationObserver = new MutationObserver(() => {
      this.observeContents();
      this.scheduleLayout();
    });
    mutationObserver.observe(this.card, { childList: true, subtree: true });
  }

  mount(): void {
    this.bindCard();
    this.watchMutations();
    this.layout();
  }
}

export function mountCardScrollbar(): void {
  const card = document.querySelector<HTMLElement>('.content-card');
  const main = card?.parentElement;
  if (!card || !main) return;
  new CardScrollbar(card, main).mount();
}
