import {
  hasExplicitLanguage,
  languageOf,
  whenHljsReady,
} from "../utils";
import { formatInWorker, formatOnServer, type FormatFailureInfo } from "../format";
import { conservativeFormat } from "../format/conservative";
import { preservesContent } from "../format/content";
import { highlightInWorker } from "../worker-highlight";
import { showLoading, type LoadingHandle } from "../ui/loading";
import { initSoftWrap } from "./source-softwrap";

const CHUNK_MARGIN = 1500;
const MAX_HIGHLIGHT_CHARS = 256 * 1024;

/** Center ordinary line anchors; a soft-wrapped line taller than the viewport
 *  must align to its start instead, or its first row would scroll offscreen. */
function scrollAnchorIntoView(anchor: HTMLElement): void {
  const card = document.querySelector<HTMLElement>(".content-card");
  const viewport =
    card && getComputedStyle(card).overflowY === "auto"
      ? card.clientHeight
      : window.innerHeight;
  const block = anchor.getBoundingClientRect().height > viewport ? "start" : "center";
  anchor.scrollIntoView({ block });
}

function markHighlighted(code: HTMLElement): void {
  code.dispatchEvent(new CustomEvent("mirador:highlighted", { bubbles: true }));
}

function highlightLarge(code: HTMLElement): void {
  if (!hasExplicitLanguage(code)) {
    code.dataset.highlightSkipped = "1";
    return;
  }
  const language = languageOf(code);
  void highlightInWorker(code.textContent || "", language).then((html) => {
    if (html == null) {
      code.dataset.highlightSkipped = "1";
      return;
    }
    code.innerHTML = html;
    code.classList.add("hljs");
    markHighlighted(code);
  });
}

/**
 * Markdown 的 `_` 会让 highlight.js 把强调配到很远的位置，单个 span 跨几十行，
 * 后面的 `**加粗**` 也会被吞掉。Markdown 源码按行着色，强调不会跨行。
 */
function highlightMarkdownLines(code: HTMLElement): boolean {
  if (!window.hljs) return false;
  const lines = (code.textContent || "").split("\n");
  code.innerHTML = lines
    .map(
      (line) =>
        window.hljs!.highlight(line, {
          language: "markdown",
          ignoreIllegals: true,
        }).value,
    )
    .join("\n");
  code.classList.add("hljs");
  markHighlighted(code);
  return true;
}

function mountSmallLineTarget(source: HTMLElement): void {
  let anchor: HTMLElement | null = null;
  let overlay: HTMLElement | null = null;

  function activeRoot(): HTMLElement {
    return (
      document.querySelector<HTMLElement>(".source-wrap:not([hidden])") ||
      source
    );
  }

  function clear(): void {
    anchor?.classList.remove("target");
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
    const lines = root.querySelector<HTMLElement>(".source");
    const gutter = root.querySelector<HTMLElement>(".gutter");
    if (!next || !lines || !gutter) return;
    const lineOverlay = document.createElement("div");
    lineOverlay.className = "source-target-line";
    const sourceBox = lines.getBoundingClientRect();
    const anchorBox = next.getBoundingClientRect();
    lineOverlay.style.top = `${anchorBox.top - sourceBox.top}px`;
    lineOverlay.style.height = `${anchorBox.height}px`;
    lineOverlay.style.left = `${gutter.offsetWidth}px`;
    lineOverlay.style.right = "0";
    lines.appendChild(lineOverlay);
    next.classList.add("target");
    anchor = next;
    overlay = lineOverlay;
    window.requestAnimationFrame(() => scrollAnchorIntoView(next));
  }

  apply();
  window.addEventListener("hashchange", apply);
  document.addEventListener("mirador:source-format-change", apply);
}
function highlightSmallSource(source: HTMLElement): void {
  const code = source.querySelector<HTMLElement>(".source .code code");
  if (!code || !hasExplicitLanguage(code)) return;
  if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
    highlightLarge(code);
    return;
  }
  if (!window.hljs) return;
  if (languageOf(code) === "markdown" && highlightMarkdownLines(code)) return;
  try {
    window.hljs.highlightElement(code);
  } catch {
    // keep plain text
  }
  markHighlighted(code);
}

function sourceText(source: HTMLElement): string {
  const chunks = source.querySelectorAll<HTMLElement>(
    ".source-chunk .code code",
  );
  const text = chunks.length
    ? Array.from(chunks)
        .map((code) => code.textContent || "")
        .join("")
    : source.querySelector<HTMLElement>(".source .code code")?.textContent ||
      "";
  // 服务端渲染每个 split('\n') 片段后都追加了 '\n'（含末尾空段），所以 DOM 里的
  // textContent 恒为「原文 + 一个换行」。格式化前去掉这个渲染换行，否则
  // properties 末尾空行、YAML 块标量后的空行会被当作原文内容参与格式化。
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function highlightFormatted(code: HTMLElement): void {
  if (!hasExplicitLanguage(code)) return;
  if (!window.hljs) return;
  try {
    if (languageOf(code) === "markdown") {
      const lines = (code.textContent || "").split("\n");
      code.innerHTML = lines
        .map(
          (line) =>
            window.hljs!.highlight(line, {
              language: "markdown",
              ignoreIllegals: true,
            }).value,
        )
        .join("\n");
      code.classList.add("hljs");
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

function lazyHighlightChunks(
  container: HTMLElement,
  chunks: HTMLElement[],
): () => void {
  const queue: HTMLElement[] = [];
  let scheduled = false;
  let disposed = false;
  const card = document.querySelector<HTMLElement>(".content-card");

  function nearViewport(chunk: HTMLElement): boolean {
    const current = document.querySelector<HTMLElement>(".content-card");
    const box =
      current && getComputedStyle(current).overflowY === "auto"
        ? current.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight || 800 };
    const rect = chunk.getBoundingClientRect();
    return !(
      rect.bottom < box.top - CHUNK_MARGIN ||
      rect.top > box.bottom + CHUNK_MARGIN
    );
  }

  function highlightChunk(chunk: HTMLElement): void {
    delete chunk.dataset.highlightQueued;
    if (disposed || chunk.dataset.highlightReady === "1") return;
    if (!nearViewport(chunk)) return;
    const code = chunk.querySelector<HTMLElement>(".code code");
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = "1";
      return;
    }
    chunk.dataset.highlightReady = "1";
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    if (languageOf(code) === "markdown" && highlightMarkdownLines(code)) return;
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
    const idle = (
      window as Window & {
        requestIdleCallback?: (
          callback: () => void,
          options?: { timeout: number },
        ) => number;
      }
    ).requestIdleCallback;
    if (idle) idle(run, { timeout: 250 });
    else window.setTimeout(run, 16);
  }

  function ensureHighlight(chunk: HTMLElement): void {
    if (
      disposed ||
      chunk.dataset.highlightReady === "1" ||
      chunk.dataset.highlightQueued === "1"
    )
      return;
    const code = chunk.querySelector<HTMLElement>(".code code");
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = "1";
      return;
    }
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      chunk.dataset.highlightReady = "1";
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    chunk.dataset.highlightQueued = "1";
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
      if (!window.hljs)
        whenHljsReady(() => {
          enhanceVisible();
          scheduleHighlight();
        });
    }, 80);
  }

  window.addEventListener("scroll", scheduleEnhance, { passive: true });
  card?.addEventListener("scroll", scheduleEnhance, { passive: true });
  window.addEventListener("resize", scheduleEnhance);
  container.addEventListener("scroll", scheduleEnhance, { passive: true });
  enhanceVisible();
  if (!window.hljs) {
    whenHljsReady(() => {
      enhanceVisible();
    });
  }
  return () => {
    disposed = true;
    queue.length = 0;
    window.removeEventListener("scroll", scheduleEnhance);
    card?.removeEventListener("scroll", scheduleEnhance);
    window.removeEventListener("resize", scheduleEnhance);
    container.removeEventListener("scroll", scheduleEnhance);
  };
}

function buildLargeFormattedView(
  source: HTMLElement,
  lines: string[],
  codeClass: string,
): { view: HTMLElement; cleanup: () => void } {
  const view = document.createElement("div");
  view.className = "source-wrap source-format-view source-chunked";
  view.dataset.sourceFormatView = "1";
  const digits = String(lines.length).length;
  view.style.setProperty("--gutter-width", `calc(26px + ${digits}ch)`);
  const chunks: HTMLElement[] = [];
  for (let start = 0; start < lines.length; start += FORMAT_CHUNK_LINES) {
    const chunk = lines.slice(start, start + FORMAT_CHUNK_LINES);
    const section = document.createElement("section");
    section.className = "source-chunk";
    section.dataset.start = String(start + 1);
    section.dataset.rows = String(chunk.length);
    section.style.setProperty("--rows", String(chunk.length));
    const gutter = document.createElement("pre");
    gutter.className = "gutter";
    const numbers: string[] = [];
    for (let i = 0; i < chunk.length; i += 1)
      numbers.push(String(start + i + 1));
    gutter.textContent = numbers.join("\n");
    const pre = document.createElement("pre");
    pre.className = "code";
    const code = document.createElement("code");
    if (codeClass) code.className = codeClass;
    code.textContent = chunk.join("\n");
    pre.appendChild(code);
    section.appendChild(gutter);
    section.appendChild(pre);
    view.appendChild(section);
    chunks.push(section);
  }
  source.insertAdjacentElement("afterend", view);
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
  const body = formatted.replace(/\r?\n$/, "");
  const lines = body.split("\n");
  if (
    formatted.length > FORMAT_LARGE_CHARS ||
    lines.length > FORMAT_LARGE_LINES
  ) {
    return buildLargeFormattedView(source, lines, codeClass);
  }
  const view = document.createElement("div");
  view.className = "source-wrap source-format-view";
  view.dataset.sourceFormatView = "1";
  const inner = document.createElement("div");
  inner.className = "source";
  const gutter = document.createElement("pre");
  gutter.className = "gutter";
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < lines.length; i += 1) {
    const line = i + 1;
    const anchor = document.createElement("a");
    anchor.id = `L${line}`;
    anchor.href = `#L${line}`;
    anchor.textContent = String(line);
    fragment.appendChild(anchor);
  }
  gutter.appendChild(fragment);
  const pre = document.createElement("pre");
  pre.className = "code";
  const code = document.createElement("code");
  if (codeClass) code.className = codeClass;
  code.textContent = lines.join("\n");
  pre.appendChild(code);
  inner.appendChild(gutter);
  inner.appendChild(pre);
  view.appendChild(inner);
  source.insertAdjacentElement("afterend", view);
  highlightFormatted(code);
  return { view, cleanup: null };
}

function formattingTimeout(chars: number, server: boolean): number {
  const base = server ? 8000 : 5000;
  const extra = Math.ceil(chars / (256 * 1024)) * 2000;
  return Math.min(30000, base + extra);
}

interface FormatCandidate {
  provider: string;
  engine: string;
  worker: string;
  language: string;
  filename: string;
}

function formatCandidates(
  source: HTMLElement,
  fallback: FormatCandidate,
): FormatCandidate[] {
  const raw = source.dataset.formatCandidates;
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list = parsed.filter((item): item is FormatCandidate => {
          if (!item || typeof item !== "object") return false;
          const candidate = item as Record<string, unknown>;
          return (
            typeof candidate.provider === "string" &&
            typeof candidate.engine === "string" &&
            typeof candidate.worker === "string" &&
            typeof candidate.language === "string" &&
            typeof candidate.filename === "string"
          );
        });
        if (list.length > 0) return list;
      }
    } catch {
      // Fall back to the single-provider data attributes below.
    }
  }
  return fallback.provider ? [fallback] : [];
}

/** Format toggle on a source page: swap between the original and a
 * formatted view, keeping the loading overlay and content-preservation gate. */
class FormatController {
  private readonly source: HTMLElement;
  private readonly button: HTMLElement;
  private readonly label: Element | null;
  private readonly candidates: FormatCandidate[];
  private view: HTMLElement | null = null;
  private formatted: string | null = null;
  private busy = false;
  private overlay: LoadingHandle | null = null;
  private cleanupHighlight: (() => void) | null = null;
  private originalAnchors: Array<{ element: HTMLElement; id: string }> = [];
  private failureDialog: HTMLDialogElement | null = null;

  constructor(
    source: HTMLElement,
    button: HTMLElement,
    label: Element | null,
    candidates: FormatCandidate[],
  ) {
    this.source = source;
    this.button = button;
    this.label = label;
    this.candidates = candidates;
  }

  private finishOverlay(): void {
    this.overlay?.close();
    this.overlay = null;
  }

  private hideOriginalLineIds(): void {
    if (this.originalAnchors.length > 0) return;
    this.originalAnchors = Array.from(
      this.source.querySelectorAll<HTMLElement>('[id^="L"]'),
    ).map((element) => {
      const id = element.id;
      element.removeAttribute("id");
      return { element, id };
    });
  }

  private restoreOriginalLineIds(): void {
    for (const { element, id } of this.originalAnchors) {
      if (!element.id) element.id = id;
    }
    this.originalAnchors = [];
  }

  private notifyFormatChange(): void {
    document.dispatchEvent(new CustomEvent("mirador:source-format-change"));
  }

  private paint(active: boolean): void {
    const { button, label } = this;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.dataset.tip = active ? "原文" : "格式化";
    button.setAttribute("aria-label", active ? "显示原文" : "临时格式化代码");
    if (label) label.textContent = active ? "原文" : "格式化";
  }

  private show(text: string): void {
    const source = this.source;
    const rawClass =
      source.querySelector<HTMLElement>(
        ".source .code code, .source-chunk .code code",
      )?.className || "";
    const codeClass = rawClass.replace(/\bhljs\b/g, "").trim();
    this.cleanupHighlight?.();
    source.hidden = true;
    this.hideOriginalLineIds();
    const built = buildFormattedView(source, text, codeClass);
    this.view = built.view;
    this.cleanupHighlight = built.cleanup;
    document.body.dataset.sourceFormatted = "1";
    this.paint(true);
    this.notifyFormatChange();
  }

  /** Run the candidates through the content-preservation gate. */
  private async requestFormat(): Promise<
    | { ok: true; text: string }
    | { ok: false; failure: FormatFailureInfo; attempted: number }
  > {
    const text = sourceText(this.source);
    let contentRejected: FormatCandidate | null = null;
    let firstFailure: FormatFailureInfo | null = null;
    let attempted = 0;
    for (const candidate of this.candidates) {
      attempted += 1;
      const result =
        candidate.engine === "system"
          ? await formatOnServer(
              text,
              candidate.provider,
              candidate.filename,
              formattingTimeout(text.length, true),
            )
          : await formatInWorker(
              text,
              candidate.language,
              candidate.worker,
              formattingTimeout(text.length, false),
            );
      if (!result.ok) {
        firstFailure ??= result.failure;
        continue;
      }
      // 所有候选（含系统工具）都过同一道内容保持门：只要改写了非空白内容就
      // 丢弃该候选，继续降级；绝不把改过注释/引号/分号的结果交给用户。
      if (preservesContent(text, result.text, candidate.language)) {
        return { ok: true, text: result.text };
      }
      contentRejected = candidate;
    }
    // 有候选产出但都改写了内容：用内容保持的保守排版兜底（其内部仍会校验，
    // 不通过时返回原文）。
    if (contentRejected != null) {
      return { ok: true, text: conservativeFormat(text, contentRejected.language) };
    }
    return {
      ok: false,
      attempted,
      failure:
        firstFailure ??
        {
          kind: "unknown",
          message: "格式化器没有成功完成。",
          hint: "可以保留原文，或改用保守排版；也可在设置页检查工具配置。",
        },
    };
  }

  private toggleOff(): void {
    this.cleanupHighlight?.();
    this.cleanupHighlight = null;
    this.view?.remove();
    this.view = null;
    this.source.hidden = false;
    this.restoreOriginalLineIds();
    delete document.body.dataset.sourceFormatted;
    this.finishOverlay();
    this.paint(false);
    this.notifyFormatChange();
  }

  private startFormat(): void {
    const { button, label } = this;
    this.busy = true;
    // Immediate active feedback stays synchronous; the shared loading card is
    // only shown if formatting is still running after a short delay, so tiny
    // files never flash an overlay.
    this.paint(true);
    button.setAttribute("aria-disabled", "true");
    button.dataset.tip = "格式化中…";
    if (label) label.textContent = "格式化中…";
    this.overlay = showLoading({
      scene: "format",
      message: "正在格式化…",
      delay: FORMAT_OVERLAY_DELAY,
    });
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        void this.requestFormat().then((result) => {
          this.busy = false;
          button.removeAttribute("aria-disabled");
          this.finishOverlay();
          if (!result.ok) {
            this.paint(false);
            this.showFailure(result.failure, result.attempted);
            return;
          }
          this.formatted = result.text;
          this.show(result.text);
        });
      }, 0);
    });
  }

  /** Formal M3 failure dialog: explains the outcome and offers safe actions. */
  private showFailure(failure: FormatFailureInfo, attempted: number): void {
    this.failureDialog?.remove();
    const text = sourceText(this.source);
    const language = this.candidates[0]?.language || "";
    const conservative = conservativeFormat(text, language);
    const canConservative = conservative !== text;
    const code =
      document.getElementById("instance-pop")?.getAttribute("data-instance-code") || "";
    const command = `mirador settings-link ${code || "<运行码>"}`;
    const dialog = document.createElement("dialog");
    dialog.className = "format-failure-dialog";
    dialog.id = "format-failure-dialog";
    dialog.setAttribute("aria-labelledby", "format-failure-title");
    dialog.innerHTML =
      '<div class="format-failure-form">' +
      '<div class="format-failure-head">' +
      '<span class="format-failure-icon" aria-hidden="true"><span class="icon material-symbols-rounded" data-icon="error"></span></span>' +
      '<div class="format-failure-heading">' +
      '<h2 class="format-failure-title" id="format-failure-title">格式化未完成</h2>' +
      '<p class="format-failure-desc" id="format-failure-desc"></p>' +
      "</div></div>" +
      '<p class="format-failure-hint" id="format-failure-hint"></p>' +
      '<p class="format-failure-attempts" id="format-failure-attempts"></p>' +
      '<div class="format-failure-settings" id="format-failure-settings" hidden>' +
      '<p class="format-failure-settings-desc">在服务器执行下面的命令打开设置页，再进入「插件与能力」→「格式化器」配置工具路径。</p>' +
      '<code class="format-failure-command"></code>' +
      "</div>" +
      '<div class="format-failure-actions">' +
      '<button type="button" class="action" data-format-failure="keep">保留原文</button>' +
      (canConservative
        ? '<button type="button" class="action primary" data-format-failure="conservative">使用保守排版</button>'
        : "") +
      '<button type="button" class="action" data-format-failure="settings">设置工具路径</button>' +
      "</div></div>";
    dialog.querySelector("#format-failure-desc")!.textContent = failure.message;
    dialog.querySelector("#format-failure-hint")!.textContent = failure.hint;
    dialog.querySelector("#format-failure-attempts")!.textContent =
      attempted > 1 ? `已尝试 ${attempted} 个格式化器，均未成功。` : "原文件内容没有被修改。";
    dialog.querySelector(".format-failure-command")!.textContent = command;
    dialog.addEventListener("close", () => {
      if (this.failureDialog === dialog) this.failureDialog = null;
      dialog.remove();
      // The browser's native dialog close restores focus after this event;
      // defer once so the trigger wins that handoff.
      window.setTimeout(() => {
        if (this.button.isConnected) this.button.focus();
      }, 0);
    });
    dialog.querySelector('[data-format-failure="keep"]')?.addEventListener("click", () => {
      dialog.close();
    });
    dialog.querySelector('[data-format-failure="conservative"]')?.addEventListener("click", () => {
      dialog.close();
      this.formatted = conservative;
      this.show(conservative);
    });
    dialog.querySelector('[data-format-failure="settings"]')?.addEventListener("click", () => {
      const panel = dialog.querySelector<HTMLElement>("#format-failure-settings");
      if (panel) panel.hidden = !panel.hidden;
    });
    document.body.appendChild(dialog);
    this.failureDialog = dialog;
    dialog.showModal();
    dialog
      .querySelector<HTMLElement>(
        canConservative
          ? '[data-format-failure="conservative"]'
          : '[data-format-failure="keep"]',
      )
      ?.focus();
  }

  bind(): void {
    this.button.addEventListener("click", () => {
      if (this.busy) return;
      if (this.view) {
        this.toggleOff();
        return;
      }
      if (this.formatted != null) {
        this.show(this.formatted);
        return;
      }
      this.startFormat();
    });
  }
}

function setupFormat(source: HTMLElement): void {
  const button = document.getElementById("format-toggle");
  const engine = source.dataset.formatEngine || "prettier";
  const provider = source.dataset.formatProvider || "";
  const worker = source.dataset.formatWorker || "core";
  const parser = source.dataset.formatLanguage || "";
  const filename = source.dataset.formatFilename || "source.txt";
  if (!button || (engine === "prettier" && !parser)) return;
  const candidates = formatCandidates(source, {
    provider,
    engine,
    worker,
    language: parser,
    filename,
  });
  const label = button.querySelector("span:not(.icon)");
  new FormatController(source, button, label, candidates).bind();
}

export function mountSource(): void {
  const source = document.querySelector<HTMLElement>(".source-wrap");
  if (!source || source.hasAttribute("data-source-lite")) return;
  setupFormat(source);
  if (source.dataset.softWrap === "1") initSoftWrap(source);
  const card = document.querySelector<HTMLElement>(".content-card");
  const wrap = source.classList.contains("source-chunked")
    ? source
    : source.querySelector<HTMLElement>(".source-chunked");
  if (!wrap) {
    mountSmallLineTarget(source);
    whenHljsReady(() => highlightSmallSource(source));
    return;
  }
  mountChunkedSource(wrap, card);
}

/** Progressive gutter + highlight handling for a chunked source page. */
function createChunkHighlighter(
  nearViewport: (chunk: HTMLElement) => boolean,
): (chunk: HTMLElement) => void {
  const highlightQueue: HTMLElement[] = [];
  let highlightScheduled = false;

  function highlightChunk(chunk: HTMLElement): void {
    delete chunk.dataset.highlightQueued;
    if (chunk.dataset.highlightReady === "1") return;
    if (!nearViewport(chunk)) return;
    const code = chunk.querySelector<HTMLElement>(".code code");
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = "1";
      return;
    }
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      chunk.dataset.highlightReady = "1";
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    chunk.dataset.highlightReady = "1";
    if (languageOf(code) === "markdown" && highlightMarkdownLines(code)) return;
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
    const idle = (
      window as Window & {
        requestIdleCallback?: (
          callback: () => void,
          options?: { timeout: number },
        ) => number;
      }
    ).requestIdleCallback;
    if (idle) idle(run, { timeout: 250 });
    else window.setTimeout(run, 16);
  }

  return (chunk: HTMLElement): void => {
    if (
      chunk.dataset.highlightReady === "1" ||
      chunk.dataset.highlightQueued === "1"
    )
      return;
    const code = chunk.querySelector<HTMLElement>(".code code");
    if (!code || !hasExplicitLanguage(code)) {
      chunk.dataset.highlightReady = "1";
      return;
    }
    if (code.textContent && code.textContent.length > MAX_HIGHLIGHT_CHARS) {
      chunk.dataset.highlightReady = "1";
      highlightLarge(code);
      return;
    }
    if (!window.hljs) return;
    chunk.dataset.highlightQueued = "1";
    highlightQueue.push(chunk);
    scheduleHighlight();
  };
}

/** Chunked source page: lazy gutters, highlights and #L target overlay. */
function mountChunkedSource(wrap: HTMLElement, card: HTMLElement | null): void {
  const chunks = Array.from(
    wrap.querySelectorAll<HTMLElement>(".source-chunk"),
  );
  if (!chunks.length) return;
  const chunkSize =
    Number.parseInt(wrap.getAttribute("data-chunk-lines") || "500", 10) || 500;
  const total =
    Number.parseInt(wrap.getAttribute("data-source-lines") || "0", 10) || 0;

  function startOf(chunk: HTMLElement): number {
    return Number.parseInt(chunk.getAttribute("data-start") || "1", 10) || 1;
  }

  function ensureGutter(chunk: HTMLElement): void {
    if (chunk.dataset.gutterReady === "1") return;
    const start = startOf(chunk);
    const rows =
      Number.parseInt(chunk.getAttribute("data-rows") || "0", 10) || 0;
    const gutter = chunk.querySelector<HTMLElement>(".gutter");
    if (!gutter || !rows) return;
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < rows; i += 1) {
      const line = start + i;
      const anchor = document.createElement("a");
      anchor.id = `L${line}`;
      anchor.href = `#L${line}`;
      anchor.textContent = String(line);
      fragment.appendChild(anchor);
    }
    if (typeof gutter.replaceChildren === "function") {
      gutter.replaceChildren(fragment);
    } else {
      gutter.textContent = "";
      gutter.appendChild(fragment);
    }
    chunk.dataset.gutterReady = "1";
  }

  function nearViewport(chunk: HTMLElement): boolean {
    // The card becomes the scroll container only on desktop; recompute on each
    // call so crossing the 900px breakpoint does not leave a stale root.
    const current = document.querySelector<HTMLElement>(".content-card");
    const box =
      current && getComputedStyle(current).overflowY === "auto"
        ? current.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight || 800 };
    const rect = chunk.getBoundingClientRect();
    return !(
      rect.bottom < box.top - CHUNK_MARGIN ||
      rect.top > box.bottom + CHUNK_MARGIN
    );
  }

  const ensureHighlight = createChunkHighlighter(nearViewport);

  let targetAnchor: HTMLElement | null = null;
  let targetOverlay: HTMLElement | null = null;

  function clearTarget(): void {
    targetAnchor?.classList.remove("target");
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
    const rows =
      Number.parseInt(chunk.getAttribute("data-rows") || "0", 10) || 0;
    const offset = line - startOf(chunk);
    if (offset >= 0 && offset < rows) {
      const overlay = document.createElement("div");
      overlay.className = "source-target-line";
      const chunkBox = chunk.getBoundingClientRect();
      const anchorBox = anchor.getBoundingClientRect();
      overlay.style.top = `${anchorBox.top - chunkBox.top}px`;
      overlay.style.height = `${anchorBox.height}px`;
      chunk.appendChild(overlay);
      targetOverlay = overlay;
    }
    anchor.classList.add("target");
    targetAnchor = anchor;
    window.requestAnimationFrame(() => scrollAnchorIntoView(anchor));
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

  window.addEventListener("scroll", scheduleEnhance, { passive: true });
  card?.addEventListener("scroll", scheduleEnhance, { passive: true });
  window.addEventListener("resize", scheduleEnhance);
  enhanceVisible();
  if (!window.hljs) {
    whenHljsReady(() => {
      enhanceVisible();
    });
  }
  window.addEventListener("hashchange", goHash);
  if (window.location.hash) goHash();
}
