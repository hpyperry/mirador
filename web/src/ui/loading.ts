/**
 * Unified loading feedback for slow operations.
 *
 * One transient overlay per moment: a full-screen translucent scrim with a
 * compact centered status card (inline SVG scene + message + optional progress
 * bar and cancel action). Dedicated scenes cover archive extraction, source
 * formatting, search, preview navigation and export; everything else uses the
 * restrained generic fallback. The same component covers:
 * - marked full-page same-origin navigation (delayed so fast loads never flash);
 * - source formatting (delayed, non-cancellable);
 * - folder zip preparation (cancellable, timeout owned by dirzip);
 * - export progress (docked bottom card, determinate/indeterminate).
 *
 * The overlay is feedback only: it never calls preventDefault on navigation.
 * A pending delayed show can always be cancelled by close(); a fallback timeout
 * plus pagehide/pageshow cleanup keeps it from sticking across cancelled
 * loads and bfcache restores. Escape cancels cancellable operations through the
 * shared dismiss layer stack.
 */
import { pushLayer } from './layers';
import {
  LOADING_ERROR_ICON,
  isLoadingScene,
  loadingSceneSvg,
  type LoadingScene,
} from './loading-scenes';

const NAVIGATION_DELAY = 180;
const NAVIGATION_TIMEOUT = 15000;

export interface LoadingProgress {
  /** 0..1; omit for an indeterminate bar. */
  value?: number;
  indeterminate?: boolean;
  /** Accessible name of the progress bar. */
  label?: string;
}

export interface LoadingOptions {
  message: string;
  /** Visual scene; omitted for the restrained generic fallback. */
  scene?: LoadingScene;
  /** Optional second line, reserved for real progress stages (export). */
  detail?: string;
  /** Milliseconds to wait before showing; close() cancels the pending show. */
  delay?: number;
  progress?: LoadingProgress;
  /** Show a cancel/close button wired to this callback. */
  cancelLabel?: string;
  onCancel?: () => void;
  /** `bottom` renders a non-blocking docked card (export progress). */
  dock?: 'center' | 'bottom';
  tone?: 'busy' | 'error';
  /** Auto-close after this many milliseconds; 0 disables the fallback. */
  timeout?: number;
}

export interface LoadingHandle {
  isVisible(): boolean;
  setMessage(message: string, tone?: 'busy' | 'error'): void;
  setDetail(detail: string | null): void;
  setProgress(progress: LoadingProgress | null): void;
  setCancel(cancelLabel: string | null, onCancel?: () => void): void;
  close(): void;
}

interface LoadingElements {
  root: HTMLDivElement;
  card: HTMLDivElement;
  stage: HTMLDivElement;
  message: HTMLParagraphElement;
  detail: HTMLParagraphElement;
  progress: HTMLDivElement;
  progressFill: HTMLDivElement;
  cancel: HTMLButtonElement;
}

function buildElements(dock: 'center' | 'bottom'): LoadingElements {
  const root = document.createElement('div');
  root.className = 'loading-overlay';
  root.dataset.loadingOverlay = '1';
  if (dock === 'bottom') root.dataset.dock = 'bottom';

  const card = document.createElement('div');
  card.className = 'loading-card';
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');
  card.setAttribute('aria-atomic', 'true');

  const stage = document.createElement('div');
  stage.className = 'loading-stage';
  stage.setAttribute('aria-hidden', 'true');

  const body = document.createElement('div');
  body.className = 'loading-body';
  const message = document.createElement('p');
  message.className = 'loading-message';
  const detail = document.createElement('p');
  detail.className = 'loading-detail';
  detail.hidden = true;
  const progress = document.createElement('div');
  progress.className = 'loading-progress';
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', '进度');
  progress.setAttribute('aria-valuemin', '0');
  progress.setAttribute('aria-valuemax', '100');
  progress.hidden = true;
  const track = document.createElement('div');
  track.className = 'loading-progress-track';
  const progressFill = document.createElement('div');
  progressFill.className = 'loading-progress-fill';
  track.appendChild(progressFill);
  progress.appendChild(track);
  body.append(message, detail, progress);

  const cancel = document.createElement('button');
  cancel.className = 'action loading-cancel';
  cancel.type = 'button';
  cancel.hidden = true;

  card.append(stage, body, cancel);
  root.appendChild(card);
  return { root, card, stage, message, detail, progress, progressFill, cancel };
}

let active: LoadingController | null = null;

class LoadingController implements LoadingHandle {
  private readonly elements: LoadingElements;
  private readonly dock: 'center' | 'bottom';
  private readonly timeoutMs: number;
  private readonly scene: LoadingScene;
  private closed = false;
  private visible = false;
  private delayTimer = 0;
  private timeoutTimer = 0;
  private offLayer: (() => void) | null = null;
  private cancelHandler: (() => void) | null = null;
  private movedFocus = false;
  private returnFocus: HTMLElement | null = null;

  constructor(options: LoadingOptions) {
    this.dock = options.dock ?? 'center';
    this.timeoutMs = options.timeout ?? 0;
    this.scene = options.scene ?? 'generic';
    this.elements = buildElements(this.dock);
    this.elements.message.textContent = options.message;
    this.elements.root.dataset.tone = options.tone ?? 'busy';
    this.syncStage();
    if (options.detail) this.setDetail(options.detail);
    if (options.progress) this.setProgress(options.progress);
    this.setCancel(options.cancelLabel ?? null, options.onCancel);
  }

  isVisible(): boolean {
    return this.visible && !this.closed;
  }

  start(delay: number): void {
    if (this.closed) return;
    if (delay > 0) {
      this.delayTimer = window.setTimeout(() => {
        this.delayTimer = 0;
        this.reveal();
      }, delay);
    } else {
      this.reveal();
    }
  }

  setMessage(message: string, tone?: 'busy' | 'error'): void {
    if (this.closed) return;
    this.elements.message.textContent = message;
    if (tone) {
      this.elements.root.dataset.tone = tone;
      this.syncStage();
    }
  }

  setDetail(detail: string | null): void {
    if (this.closed) return;
    const text = detail?.trim() ?? '';
    this.elements.detail.textContent = text;
    this.elements.detail.hidden = !text;
  }

  setProgress(progress: LoadingProgress | null): void {
    if (this.closed) return;
    const { progress: bar, progressFill: fill } = this.elements;
    if (!progress) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.classList.toggle('is-indeterminate', Boolean(progress.indeterminate));
    if (progress.label) bar.setAttribute('aria-label', progress.label);
    if (progress.indeterminate) {
      bar.removeAttribute('aria-valuenow');
      bar.setAttribute(
        'aria-valuetext',
        this.elements.detail.textContent || this.elements.message.textContent || '进行中',
      );
      fill.style.width = '';
      return;
    }
    bar.removeAttribute('aria-valuetext');
    const value = Math.max(0, Math.min(1, progress.value ?? 0));
    const percent = Math.round(value * 100);
    bar.setAttribute('aria-valuenow', String(percent));
    fill.style.width = `${percent}%`;
  }

  private syncStage(): void {
    const error = this.elements.root.dataset.tone === 'error';
    this.elements.stage.dataset.scene = error ? 'error' : this.scene;
    this.elements.stage.innerHTML = error ? LOADING_ERROR_ICON : loadingSceneSvg(this.scene);
  }

  setCancel(cancelLabel: string | null, onCancel?: () => void): void {
    if (this.closed) return;
    const label = cancelLabel?.trim() ?? '';
    this.cancelHandler = label ? (onCancel ?? null) : null;
    const button = this.elements.cancel;
    button.hidden = !label;
    if (label) button.textContent = label;
    if (this.visible) this.syncLayer();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.delayTimer) {
      window.clearTimeout(this.delayTimer);
      this.delayTimer = 0;
    }
    if (this.timeoutTimer) {
      window.clearTimeout(this.timeoutTimer);
      this.timeoutTimer = 0;
    }
    this.offLayer?.();
    this.offLayer = null;
    this.cancelHandler = null;
    this.elements.root.remove();
    if (this.visible) {
      this.visible = false;
      if (active === this) active = null;
      if (this.movedFocus && this.returnFocus?.isConnected) {
        const current = document.activeElement;
        if (current === document.body || current === null || current === this.elements.cancel) {
          this.returnFocus.focus({ preventScroll: true });
        }
      }
    }
    this.returnFocus = null;
    this.movedFocus = false;
  }

  private cancel(): void {
    const handler = this.cancelHandler;
    this.close();
    handler?.();
  }

  private reveal(): void {
    if (this.closed || this.visible) return;
    this.visible = true;
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.appendChild(this.elements.root);
    this.elements.cancel.addEventListener('click', () => this.cancel());
    this.syncLayer();
    if (this.timeoutMs > 0) {
      this.timeoutTimer = window.setTimeout(() => {
        this.timeoutTimer = 0;
        this.close();
      }, this.timeoutMs);
    }
    // A cancellable operation should be reachable from the keyboard without
    // stealing focus for passive loading states (format/export/navigation).
    if (this.cancelHandler && !this.movedFocus) {
      this.movedFocus = true;
      this.elements.cancel.focus({ preventScroll: true });
    }
  }

  private syncLayer(): void {
    const wantsLayer = this.visible && !this.closed && this.cancelHandler != null;
    if (wantsLayer && !this.offLayer) {
      this.offLayer = pushLayer({
        id: 'loading-overlay',
        contains: (target) => this.elements.root.contains(target),
        dismissOnOutside: false,
        onDismiss: () => this.cancel(),
      });
      if (!this.movedFocus) {
        this.movedFocus = true;
        this.elements.cancel.focus({ preventScroll: true });
      }
    } else if (!wantsLayer && this.offLayer) {
      this.offLayer();
      this.offLayer = null;
    }
  }
}

/** Show the shared loading overlay, replacing any overlay still on screen. */
export function showLoading(options: LoadingOptions): LoadingHandle {
  active?.close();
  const controller = new LoadingController(options);
  active = controller;
  controller.start(options.delay ?? 0);
  return controller;
}

/** Default status copy for the scene the server chose for this navigation. */
function navigationMessage(scene: LoadingScene): string {
  switch (scene) {
    case 'extract':
      return '正在解压…';
    case 'search':
      return '正在搜索…';
    case 'format':
      return '正在格式化…';
    case 'export':
      return '正在导出…';
    default:
      return '正在加载…';
  }
}

let navigationDelay = 0;
let navigationHandle: LoadingHandle | null = null;
let navigationInstalled = false;

function clearNavigationLoading(): void {
  if (navigationDelay) {
    window.clearTimeout(navigationDelay);
    navigationDelay = 0;
  }
  navigationHandle?.close();
  navigationHandle = null;
}

function scheduleNavigation(event: Event, message: string, scene: LoadingScene): void {
  clearNavigationLoading();
  navigationDelay = window.setTimeout(() => {
    navigationDelay = 0;
    if (event.defaultPrevented) return;
    navigationHandle = showLoading({ message, scene, timeout: NAVIGATION_TIMEOUT });
  }, NAVIGATION_DELAY);
}

function samePageTarget(url: URL): boolean {
  return url.pathname === window.location.pathname && url.search === window.location.search;
}

function onClickCapture(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest<HTMLAnchorElement>('a[href]');
  if (!anchor) return;
  if (anchor.hasAttribute('download') || anchor.hasAttribute('data-no-loading')) return;
  // ZIP preparation owns its own cancellable overlay; incremental search stays
  // inline. Everything else is a normal navigation once its handlers agree.
  if (anchor.matches('a[data-zip], a.search-more')) return;
  const explicitRaw = anchor.getAttribute('data-loading');
  if (explicitRaw === 'off' || explicitRaw === 'none') return;
  // Whitelist: only links the server deliberately marked (or links with an
  // explicit status copy) take part. Unmarked previews and direct downloads
  // never get a loading overlay; never guess a scene from the URL.
  const requestedScene = anchor.getAttribute('data-loading-scene');
  const scene = isLoadingScene(requestedScene) ? requestedScene : null;
  const explicit = explicitRaw?.trim() ?? '';
  if (!scene && !explicit) return;
  const targetAttr = anchor.getAttribute('target');
  if (targetAttr && targetAttr !== '_self' && targetAttr !== '_top' && targetAttr !== '_parent') return;
  let url: URL;
  try {
    url = new URL(anchor.href, window.location.href);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) return;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (samePageTarget(url)) return;
  if (url.searchParams.has('download')) return;
  const resolvedScene: LoadingScene = scene ?? 'generic';
  scheduleNavigation(event, explicit || navigationMessage(resolvedScene), resolvedScene);
}

function onSubmitCapture(event: SubmitEvent): void {
  if (event.defaultPrevented) return;
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  const submitter = event.submitter instanceof HTMLElement ? event.submitter : null;
  if (form.hasAttribute('data-no-loading') || submitter?.hasAttribute('data-no-loading')) return;
  const explicitRaw =
    submitter?.getAttribute('data-loading') ?? form.getAttribute('data-loading');
  if (explicitRaw === 'off' || explicitRaw === 'none') return;
  const requestedScene =
    submitter?.getAttribute('data-loading-scene') ?? form.getAttribute('data-loading-scene');
  const scene = isLoadingScene(requestedScene) ? requestedScene : null;
  const explicit = explicitRaw?.trim() ?? '';
  if (!scene && !explicit) return;
  const targetAttr =
    submitter?.getAttribute('formtarget') || form.getAttribute('target') || '';
  if (targetAttr && targetAttr !== '_self' && targetAttr !== '_top' && targetAttr !== '_parent') return;
  const method = (
    submitter?.getAttribute('formmethod') ||
    form.getAttribute('method') ||
    'get'
  ).toLowerCase();
  if (method !== 'get' && method !== 'post') return;
  const action = submitter?.getAttribute('formaction') || form.getAttribute('action') || window.location.href;
  let url: URL;
  try {
    url = new URL(action, window.location.href);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) return;
  const resolvedScene: LoadingScene = scene ?? 'generic';
  scheduleNavigation(event, explicit || navigationMessage(resolvedScene), resolvedScene);
}

/**
 * Intercept same-origin full-page navigation (click + submit) that opted in
 * with `data-loading-scene` or `data-loading`, with a delayed loading overlay.
 * Unmarked links (including direct downloads), new tabs, modifier/middle
 * clicks, external links, hash-only jumps and JS-owned controls are untouched.
 */
export function installNavigationLoading(): void {
  if (navigationInstalled) return;
  navigationInstalled = true;
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('submit', onSubmitCapture, true);
  window.addEventListener('pagehide', clearNavigationLoading);
  window.addEventListener('pageshow', clearNavigationLoading);
  document.addEventListener('keydown', (event) => {
    // Escape lets the browser stop the load; never swallow it.
    if (event.key === 'Escape' && (navigationDelay || navigationHandle)) {
      clearNavigationLoading();
    }
  });
}
