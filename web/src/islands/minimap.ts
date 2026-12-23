const DEFAULT_WIDTH = 120;
const DEFAULT_GAP = 8;
const EDGE_GAP = 14;
const BOTTOM_GAP = 8;
const SCROLLBAR_WIDTH = 10;
const SCROLLBAR_INSET = 10;
const SCROLL_MIN = 24;
const LINE_HEIGHT = 4;
const BAR_HEIGHT = 2;
const MAX_COLUMNS = 80;
const TILE_LINES = 1024;
const MAX_TILES = 8;
const MIN_SLIDER = 24;
const SCROLL_FADE_MS = 900;
const COLOR_REFRESH_MS = 80;

function cssLength(name: string, fallback: number): number {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface Run {
  text: string;
  color: string;
}

type SourceLine = Run[];

interface SourceChunk {
  start: number;
  lines: SourceLine[];
}

interface SourceModel {
  total: number;
  chunks: SourceChunk[];
}

function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  );
}

function collectRuns(block: HTMLElement): SourceLine[] {
  const lines: SourceLine[] = [[]];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const color = getComputedStyle(node.parentElement ?? block).color;
    const pieces = (node.nodeValue ?? "").split("\n");
    for (let index = 0; index < pieces.length; index += 1) {
      if (index > 0) lines.push([]);
      const piece = pieces[index];
      if (piece) lines[lines.length - 1].push({ text: piece, color });
    }
  }
  if (
    textEndsWithNewline(block) &&
    lines.length > 1 &&
    lines[lines.length - 1].length === 0
  ) {
    lines.pop();
  }
  return lines;
}

function textEndsWithNewline(block: HTMLElement): boolean {
  return (block.textContent ?? "").endsWith("\n");
}

function collectChunk(chunk: HTMLElement): SourceLine[] {
  const code = chunk.querySelector<HTMLElement>(".code code");
  const rows = Number.parseInt(chunk.getAttribute("data-rows") ?? "", 10) || 0;
  const lines = code ? collectRuns(code) : [];
  if (rows > 0) {
    lines.length = Math.min(lines.length, rows);
    while (lines.length < rows) lines.push([]);
  }
  return lines;
}

function activeSourceWrap(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(".source-wrap:not([hidden])") ||
    document.querySelector<HTMLElement>(".source-wrap")
  );
}

function buildModel(wrap: HTMLElement): SourceModel {
  const chunks = Array.from(
    wrap.querySelectorAll<HTMLElement>(".source-chunk"),
  );
  if (chunks.length > 0) {
    const collected = chunks
      .map((chunk) => ({
        start: Math.max(
          0,
          (Number.parseInt(chunk.getAttribute("data-start") ?? "", 10) || 1) -
            1,
        ),
        lines: collectChunk(chunk),
      }))
      .sort((a, b) => a.start - b.start);
    const reported =
      Number.parseInt(wrap.getAttribute("data-source-lines") ?? "", 10) || 0;
    const total = Math.max(
      reported,
      ...collected.map((chunk) => chunk.start + chunk.lines.length),
    );
    return { total, chunks: collected };
  }
  const code = wrap.querySelector<HTMLElement>(".source .code code");
  const lines = code ? collectRuns(code) : [];
  return { total: lines.length, chunks: [{ start: 0, lines }] };
}

interface MinimapParts {
  host: HTMLDivElement;
  canvas: HTMLCanvasElement;
  view: HTMLDivElement;
  context: CanvasRenderingContext2D;
}

/** Minimap thumbnail plus the card scroll rail on source pages. */
class Minimap {
  private readonly card: HTMLElement;
  private readonly main: HTMLElement;
  private activeWrap: HTMLElement;
  private readonly host: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly view: HTMLDivElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly scrollbar: HTMLDivElement;
  private readonly scrollThumb: HTMLDivElement;
  private readonly findPanel: HTMLElement | null;
  private readonly totop: HTMLElement | null;
  private readonly root = document.documentElement;
  private width: number;
  private gap: number;
  private viewWidth = 0;
  private viewHeight = 0;
  private dpr = Math.max(1, window.devicePixelRatio || 1);
  private editorLineHeight = 21;
  private sliderHeight = 0;
  private railHeight = 0;
  private thumbHeight = 0;
  private dragging = false;
  private grab = 0;
  private railDragging = false;
  private railGrab = 0;
  private layoutFrame = 0;
  private scrollFrame = 0;
  private colorTimer = 0;
  private scrollTimer = 0;
  private model: SourceModel = { total: 0, chunks: [] };
  private allDirty = false;
  private readonly dirtyChunks = new Set<HTMLElement>();
  private readonly tiles = new Map<number, HTMLCanvasElement>();
  private resizeObserver: ResizeObserver | null = null;
  private colorObserver: MutationObserver | null = null;
  private themeObserver: MutationObserver | null = null;

  constructor(
    card: HTMLElement,
    main: HTMLElement,
    sourceWrap: HTMLElement,
    parts: MinimapParts,
  ) {
    this.card = card;
    this.main = main;
    this.activeWrap = sourceWrap;
    this.host = parts.host;
    this.canvas = parts.canvas;
    this.view = parts.view;
    this.context = parts.context;
    this.width = cssLength("--minimap-width", DEFAULT_WIDTH);
    this.gap = cssLength("--minimap-gap", DEFAULT_GAP);
    this.findPanel = document.querySelector<HTMLElement>(".find-panel");
    this.totop = document.querySelector<HTMLElement>(".totop");
    this.scrollbar = document.createElement("div");
    this.scrollbar.className = "card-scrollbar";
    this.scrollbar.setAttribute("aria-hidden", "true");
    this.scrollThumb = document.createElement("div");
    this.scrollThumb.className = "card-scrollbar-thumb";
    this.scrollbar.appendChild(this.scrollThumb);
    main.appendChild(this.scrollbar);
    document.body.classList.add("has-card-scrollbar");
  }

  private lineAt(index: number): SourceLine | undefined {
    let low = 0;
    let high = this.model.chunks.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const chunk = this.model.chunks[middle];
      if (index < chunk.start) {
        high = middle - 1;
      } else if (index >= chunk.start + chunk.lines.length) {
        low = middle + 1;
      } else {
        return chunk.lines[index - chunk.start];
      }
    }
    return undefined;
  }

  private lineMetrics(line: SourceLine): {
    indent: number;
    width: number;
    color: string;
  } {
    let column = 0;
    let indent = 0;
    let endColumn = 0;
    let color = "";
    let seenContent = false;
    for (const run of line) {
      for (const char of run.text) {
        const codePoint = char.codePointAt(0) ?? 0;
        const width =
          char === "\t" ? 4 - (column % 4) : isWide(codePoint) ? 2 : 1;
        if (!seenContent && (char === " " || char === "\t")) {
          indent += width;
        } else if (!seenContent) {
          seenContent = true;
          color = run.color;
        }
        column += width;
      }
      if (run.text.trim() !== "") endColumn = column;
    }
    if (!seenContent || endColumn <= 0)
      return { indent: 0, width: 0, color: "" };
    const fallback =
      getComputedStyle(document.documentElement)
        .getPropertyValue("--md-sys-color-outline")
        .trim() || "#79747e";
    return {
      indent,
      width: Math.max(2, endColumn - indent),
      color: color || fallback,
    };
  }

  private drawLine(
    target: CanvasRenderingContext2D,
    line: SourceLine,
    y: number,
  ): void {
    const metrics = this.lineMetrics(line);
    if (!metrics.width) return;
    const unit = Math.max(0.35, (this.viewWidth - 16) / MAX_COLUMNS);
    const startColumn = Math.min(metrics.indent, MAX_COLUMNS - 4);
    const span = Math.min(metrics.width, MAX_COLUMNS - startColumn);
    const x = 8 + startColumn * unit;
    const width = Math.max(4, Math.min(span * unit, this.viewWidth - 8 - x));
    target.fillStyle = metrics.color;
    target.globalAlpha = 0.62;
    target.fillRect(x, y + 1, width, BAR_HEIGHT);
    target.globalAlpha = 1;
  }

  private renderTile(index: number): HTMLCanvasElement | null {
    const start = index * TILE_LINES;
    const rows = Math.min(TILE_LINES, this.model.total - start);
    if (rows <= 0 || this.viewWidth <= 0) return null;
    const tile = document.createElement("canvas");
    tile.width = Math.max(1, Math.round(this.viewWidth * this.dpr));
    tile.height = Math.max(1, Math.round(rows * LINE_HEIGHT * this.dpr));
    const tileContext = tile.getContext("2d");
    if (!tileContext) return null;
    tileContext.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (let i = 0; i < rows; i += 1) {
      const line = this.lineAt(start + i);
      if (line) this.drawLine(tileContext, line, i * LINE_HEIGHT);
    }
    return tile;
  }

  private tileAt(index: number): HTMLCanvasElement | null {
    const cached = this.tiles.get(index);
    if (cached) {
      this.tiles.delete(index);
      this.tiles.set(index, cached);
      return cached;
    }
    const tile = this.renderTile(index);
    if (!tile) return null;
    this.tiles.set(index, tile);
    if (this.tiles.size > MAX_TILES) {
      const oldest = this.tiles.keys().next().value;
      if (oldest !== undefined) this.tiles.delete(oldest);
    }
    return tile;
  }

  private scrollRatio(): number {
    const max = this.card.scrollHeight - this.card.clientHeight;
    return max > 0 ? clamp(this.card.scrollTop / max, 0, 1) : 0;
  }

  private draw(ratio: number, canScroll: boolean): void {
    if (!this.viewWidth || !this.viewHeight) return;
    const contentHeight = this.model.total * LINE_HEIGHT;
    const travel = Math.max(0, contentHeight - this.viewHeight);
    const windowTop = canScroll
      ? Math.min(
          travel,
          Math.round((ratio * travel) / LINE_HEIGHT) * LINE_HEIGHT,
        )
      : 0;
    const first = Math.floor(windowTop / LINE_HEIGHT);
    const last = Math.min(
      this.model.total,
      Math.ceil((windowTop + this.viewHeight) / LINE_HEIGHT),
    );
    this.host.dataset.lines = String(this.model.total);
    this.host.dataset.windowStart = String(first);
    this.host.dataset.fit = "proportional";
    this.context.clearRect(0, 0, this.viewWidth, this.viewHeight);
    this.context.imageSmoothingEnabled = false;
    for (
      let index = Math.floor(first / TILE_LINES);
      index <= Math.floor((last - 1) / TILE_LINES);
      index += 1
    ) {
      const tile = this.tileAt(index);
      if (!tile) continue;
      const tileTop = index * TILE_LINES * LINE_HEIGHT;
      const sourceY = Math.max(0, windowTop - tileTop);
      const destinationY = Math.max(0, tileTop - windowTop);
      const height = Math.min(
        tile.height / this.dpr - sourceY,
        this.viewHeight - destinationY,
      );
      if (height <= 0) continue;
      this.context.drawImage(
        tile,
        0,
        Math.round(sourceY * this.dpr),
        Math.round(this.viewWidth * this.dpr),
        Math.round(height * this.dpr),
        0,
        destinationY,
        this.viewWidth,
        height,
      );
    }
  }

  private render(): void {
    const ratio = this.scrollRatio();
    const contentHeight = this.model.total * LINE_HEIGHT;
    const canScroll = this.viewHeight > 0 && contentHeight > this.viewHeight;
    const cardScrollable = this.card.scrollHeight > this.card.clientHeight;
    if (this.railHeight > 0) {
      this.thumbHeight = cardScrollable
        ? clamp(
            Math.round(
              (this.railHeight * this.card.clientHeight) /
                Math.max(this.card.scrollHeight, 1),
            ),
            SCROLL_MIN,
            this.railHeight,
          )
        : 0;
      this.scrollThumb.style.height = `${this.thumbHeight}px`;
      this.scrollThumb.style.top = `${Math.round(ratio * Math.max(0, this.railHeight - this.thumbHeight))}px`;
      this.scrollThumb.hidden = !cardScrollable;
      this.scrollbar.style.pointerEvents = cardScrollable ? "" : "none";
    }
    if (this.editorLineHeight > 0 && this.viewHeight > 0) {
      this.sliderHeight = canScroll
        ? clamp(
            Math.round((this.viewHeight / this.editorLineHeight) * LINE_HEIGHT),
            MIN_SLIDER,
            this.viewHeight,
          )
        : this.viewHeight;
    }
    this.view.hidden = !canScroll;
    if (canScroll) {
      this.view.style.height = `${this.sliderHeight}px`;
      this.view.style.top = `${Math.round(ratio * (this.viewHeight - this.sliderHeight))}px`;
    }
    this.draw(ratio, canScroll);
  }

  private layout(): void {
    if (window.matchMedia("(max-width: 900px)").matches) {
      this.host.style.display = "none";
      this.scrollbar.style.display = "none";
      // 窄屏由 scrollbar 岛的窗口滚动轨道统一管理 findPanel / totop 的偏移，
      // 这里不能清空，否则格式化等触发布局变化时回顶按钮会跳位。
      this.root.style.removeProperty("--minimap-reserve");
      return;
    }
    this.host.style.display = "";
    this.scrollbar.style.display = "";
    const mainRect = this.main.getBoundingClientRect();
    const cardRect = this.card.getBoundingClientRect();
    const cardLeft =
      this.card.offsetParent === this.main
        ? this.card.offsetLeft
        : cardRect.left - mainRect.left;
    const cardTop =
      this.card.offsetParent === this.main
        ? this.card.offsetTop
        : cardRect.top - mainRect.top;
    const head = this.card.querySelector<HTMLElement>(".island-head");
    const headHeight = head ? head.offsetHeight : 0;
    this.width = cssLength("--minimap-width", DEFAULT_WIDTH);
    this.gap = cssLength("--minimap-gap", DEFAULT_GAP);
    const contentRight =
      cardLeft + this.card.clientLeft + this.card.clientWidth;
    const railLeft = Math.round(
      contentRight - SCROLLBAR_WIDTH - SCROLLBAR_INSET,
    );
    const hostLeft = Math.round(railLeft - this.gap - this.width);
    const nextDpr = Math.max(1, window.devicePixelRatio || 1);
    const dprChanged = nextDpr !== this.dpr;
    this.dpr = nextDpr;
    const codeElement = this.activeWrap.querySelector<HTMLElement>(
      ".source .code code, .source-chunk .code code",
    );
    const lineHeight = codeElement
      ? Number.parseFloat(getComputedStyle(codeElement).lineHeight)
      : 21;
    this.editorLineHeight =
      Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 21;
    const bodyTop = Math.round(cardTop + this.card.clientTop + headHeight);
    const bodyHeight = Math.round(
      Math.max(0, this.card.clientHeight - headHeight - BOTTOM_GAP),
    );
    this.host.style.width = `${this.width}px`;
    this.host.style.top = `${bodyTop}px`;
    // Leave the rounded bottom edge of the island untouched.
    this.host.style.height = `${bodyHeight}px`;
    this.host.style.left = `${hostLeft}px`;
    this.host.style.right = "auto";
    this.railHeight = bodyHeight;
    this.scrollbar.style.left = `${railLeft}px`;
    this.scrollbar.style.top = `${bodyTop}px`;
    this.scrollbar.style.height = `${this.railHeight}px`;
    if (this.findPanel)
      this.findPanel.style.right = `${Math.round(SCROLLBAR_WIDTH + SCROLLBAR_INSET + this.gap + this.width + EDGE_GAP)}px`;
    if (this.totop)
      this.totop.style.right = `${Math.round(window.innerWidth - mainRect.left - hostLeft + EDGE_GAP)}px`;
    this.root.style.setProperty(
      "--minimap-reserve",
      `${Math.round(SCROLLBAR_WIDTH + SCROLLBAR_INSET + this.gap + this.width + 8)}px`,
    );
    const nextWidth = this.host.clientWidth;
    const nextHeight = this.host.clientHeight;
    if (
      dprChanged ||
      nextWidth !== this.viewWidth ||
      nextHeight !== this.viewHeight
    ) {
      this.tiles.clear();
      this.viewWidth = nextWidth;
      this.viewHeight = nextHeight;
      this.canvas.width = Math.max(1, Math.round(this.viewWidth * this.dpr));
      this.canvas.height = Math.max(1, Math.round(this.viewHeight * this.dpr));
      this.canvas.style.width = `${this.viewWidth}px`;
      this.canvas.style.height = `${this.viewHeight}px`;
      this.context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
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

  private refreshColors(): void {
    this.colorTimer = 0;
    if (this.allDirty) {
      this.allDirty = false;
      this.dirtyChunks.clear();
      this.model = buildModel(this.activeWrap);
      this.tiles.clear();
      this.render();
      return;
    }
    for (const chunk of this.dirtyChunks) {
      const start = Math.max(
        0,
        (Number.parseInt(chunk.getAttribute("data-start") ?? "", 10) || 1) - 1,
      );
      const entry = this.model.chunks.find(
        (candidate) => candidate.start === start,
      );
      if (entry) entry.lines = collectChunk(chunk);
    }
    this.dirtyChunks.clear();
    this.tiles.clear();
    this.render();
  }

  private scrollToPointer(clientY: number): void {
    if (this.sliderHeight <= 0 || this.viewHeight <= this.sliderHeight) return;
    const rect = this.host.getBoundingClientRect();
    const top = clamp(
      clientY - rect.top - this.grab,
      0,
      rect.height - this.sliderHeight,
    );
    const ratio = top / (rect.height - this.sliderHeight);
    const max = Math.max(0, this.card.scrollHeight - this.card.clientHeight);
    this.card.scrollTop = Math.round(ratio * max);
  }

  private scrollToRail(clientY: number): void {
    if (this.railHeight <= 0 || this.thumbHeight <= 0) return;
    const rect = this.scrollbar.getBoundingClientRect();
    const max = Math.max(0, this.card.scrollHeight - this.card.clientHeight);
    const top = clamp(
      clientY - rect.top - this.railGrab,
      0,
      rect.height - this.thumbHeight,
    );
    const ratio = top / Math.max(1, rect.height - this.thumbHeight);
    this.card.scrollTop = Math.round(ratio * max);
  }

  private bindScrollbar(): void {
    const scrollbar = this.scrollbar;
    scrollbar.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const thumbRect = this.scrollThumb.getBoundingClientRect();
      const inside =
        event.clientY >= thumbRect.top && event.clientY <= thumbRect.bottom;
      this.railGrab = inside
        ? event.clientY - thumbRect.top
        : this.thumbHeight / 2;
      this.railDragging = true;
      scrollbar.classList.add("is-dragging");
      try {
        scrollbar.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers cannot be captured; dragging still works inside the rail.
      }
      this.scrollToRail(event.clientY);
      event.preventDefault();
    });
    scrollbar.addEventListener("pointermove", (event) => {
      if (this.railDragging) this.scrollToRail(event.clientY);
    });
    const stopRailDragging = (): void => {
      this.railDragging = false;
      scrollbar.classList.remove("is-dragging");
    };
    scrollbar.addEventListener("pointerup", stopRailDragging);
    scrollbar.addEventListener("pointercancel", stopRailDragging);
    scrollbar.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.card.scrollTop += event.deltaY;
      },
      { passive: false },
    );
  }

  private bindHost(): void {
    const host = this.host;
    host.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const sliderRect = this.view.getBoundingClientRect();
      const inside =
        event.clientY >= sliderRect.top && event.clientY <= sliderRect.bottom;
      this.grab = inside
        ? event.clientY - sliderRect.top
        : this.sliderHeight / 2;
      this.dragging = true;
      host.classList.add("is-scrolling");
      host.style.cursor = "grabbing";
      try {
        host.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers cannot be captured; dragging still works inside the host.
      }
      this.scrollToPointer(event.clientY);
      event.preventDefault();
    });
    host.addEventListener("pointermove", (event) => {
      if (this.dragging) this.scrollToPointer(event.clientY);
    });
    const stopDragging = (): void => {
      this.dragging = false;
      host.style.cursor = "pointer";
    };
    host.addEventListener("pointerup", stopDragging);
    host.addEventListener("pointercancel", stopDragging);
    host.addEventListener(
      "wheel",
      (event) => {
        if (this.view.hidden) return;
        event.preventDefault();
        this.card.scrollTop += event.deltaY;
      },
      { passive: false },
    );
  }

  private bindCardScroll(): void {
    this.card.addEventListener(
      "scroll",
      () => {
        this.host.classList.add("is-scrolling");
        this.scrollbar.classList.add("is-scrolling");
        window.clearTimeout(this.scrollTimer);
        this.scrollTimer = window.setTimeout(() => {
          this.host.classList.remove("is-scrolling");
          this.scrollbar.classList.remove("is-scrolling");
        }, SCROLL_FADE_MS);
        if (this.scrollFrame) return;
        this.scrollFrame = requestAnimationFrame(() => {
          this.scrollFrame = 0;
          this.render();
        });
      },
      { passive: true },
    );
    window.addEventListener("resize", () => this.scheduleLayout());
  }

  private observe(): void {
    const schemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    schemeQuery?.addEventListener("change", () => {
      this.model = buildModel(this.activeWrap);
      this.tiles.clear();
      this.render();
    });
    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver(() => this.scheduleLayout());
      this.resizeObserver.observe(this.card);
      this.resizeObserver.observe(this.activeWrap);
    }
    if (typeof MutationObserver !== "function") return;
    this.themeObserver = new MutationObserver(() => {
      this.model = buildModel(this.activeWrap);
      this.tiles.clear();
      this.render();
    });
    this.themeObserver.observe(this.root, {
      attributes: true,
      attributeFilter: ["data-theme", "data-theme-mode"],
    });
    this.colorObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const target =
          mutation.target.nodeType === Node.ELEMENT_NODE
            ? (mutation.target as HTMLElement)
            : mutation.target.parentElement;
        if (!target?.closest(".code")) continue;
        const chunk = target.closest<HTMLElement>(".source-chunk");
        if (chunk) this.dirtyChunks.add(chunk);
        else this.allDirty = true;
      }
      if (this.dirtyChunks.size === 0 && !this.allDirty) return;
      window.clearTimeout(this.colorTimer);
      this.colorTimer = window.setTimeout(
        () => this.refreshColors(),
        COLOR_REFRESH_MS,
      );
    });
    this.colorObserver.observe(this.activeWrap, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }

  private onFormatChange(): void {
    const next = activeSourceWrap();
    if (!next) return;
    if (next !== this.activeWrap) {
      this.resizeObserver?.unobserve(this.activeWrap);
      this.resizeObserver?.observe(next);
      this.colorObserver?.disconnect();
      this.colorObserver?.observe(next, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      this.activeWrap = next;
    }
    this.allDirty = false;
    this.dirtyChunks.clear();
    this.model = buildModel(this.activeWrap);
    this.tiles.clear();
    this.scheduleLayout();
    this.render();
  }

  start(): void {
    this.bindScrollbar();
    this.bindHost();
    this.bindCardScroll();
    this.observe();
    document.addEventListener("mirador:source-format-change", () =>
      this.onFormatChange(),
    );

    // Paint the empty panel with the page, then build the full line model and
    // first tile on the next frame. Building synchronously delayed the whole
    // minimap by ~100ms after the source text was already visible.
    this.layout();
    // Wait for one painted frame so the empty panel appears together with the
    // source text, then build the line model and first tile.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        this.model = buildModel(this.activeWrap);
        this.layout();
      });
    });
  }
}

export function mountMinimap(): void {
  const card = document.querySelector<HTMLElement>(".content-card");
  const main = card?.parentElement;
  const sourceWrap = activeSourceWrap();
  const code = sourceWrap?.querySelector<HTMLElement>(
    ".source .code code, .source-chunk .code code",
  );
  if (
    !card ||
    !main ||
    !sourceWrap ||
    sourceWrap.hasAttribute("data-source-lite") ||
    !code
  ) {
    return;
  }
  const host = document.createElement("div");
  host.className = "minimap";
  host.setAttribute("aria-hidden", "true");
  host.title = "缩略图：点击或拖动定位";
  const canvas = document.createElement("canvas");
  canvas.className = "minimap-canvas";
  const view = document.createElement("div");
  view.className = "minimap-view";
  host.append(canvas, view);
  main.appendChild(host);
  const context = canvas.getContext("2d");
  if (!context) {
    host.remove();
    return;
  }
  new Minimap(card, main, sourceWrap, { host, canvas, view, context }).start();
}
