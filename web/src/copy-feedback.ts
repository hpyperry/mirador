import { copyText } from './utils';

/** How long the success/failure state stays before reverting (Ant Design uses 3s). */
export const COPY_FEEDBACK_MS = 3000;

export type CopyFeedbackState = 'idle' | 'busy' | 'copied' | 'failed';

export interface CopyFeedbackOptions {
  /** Optional label shown while an async source (e.g. a fetch) is preparing text. */
  busyLabel?: string;
  onError?: (error: unknown) => void;
}

interface CopyFeedbackSnapshot {
  icon: string | null;
  label: string | null;
  ariaLabel: string | null;
  title: string | null;
  tip: string | null;
}

const snapshots = new WeakMap<HTMLElement, CopyFeedbackSnapshot>();
const timers = new WeakMap<HTMLElement, number>();
let liveRegion: HTMLElement | null = null;

/** Material copy glyph for buttons that are built without server-rendered icons. */
export function createCopyGlyph(): HTMLSpanElement {
  const glyph = document.createElement('span');
  glyph.className = 'icon material-symbols-rounded';
  glyph.dataset.icon = 'content_copy';
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

function findLabel(button: HTMLElement): HTMLElement | null {
  const explicit = button.querySelector<HTMLElement>('.copy-label');
  if (explicit) return explicit;
  return button.querySelector<HTMLElement>(':scope > span:not(.icon)');
}

function snapshot(button: HTMLElement): CopyFeedbackSnapshot {
  const existing = snapshots.get(button);
  if (existing) return existing;
  const icon = button.querySelector<HTMLElement>('.icon.material-symbols-rounded');
  const label = findLabel(button);
  const value: CopyFeedbackSnapshot = {
    icon: icon?.dataset.icon ?? null,
    label: label?.textContent ?? null,
    ariaLabel: button.getAttribute('aria-label'),
    title: button.getAttribute('title'),
    tip: button.dataset.tip ?? null,
  };
  snapshots.set(button, value);
  return value;
}

function announce(message: string): void {
  if (!liveRegion || !liveRegion.isConnected) {
    liveRegion = document.createElement('span');
    liveRegion.id = 'mirador-copy-status';
    liveRegion.className = 'sr-only';
    liveRegion.setAttribute('role', 'status');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    document.body.appendChild(liveRegion);
  }
  liveRegion.textContent = '';
  window.setTimeout(() => {
    if (liveRegion) liveRegion.textContent = message;
  }, 20);
}

function clearTimer(button: HTMLElement): void {
  const timer = timers.get(button);
  if (timer) window.clearTimeout(timer);
  timers.delete(button);
}

function setState(button: HTMLElement, state: CopyFeedbackState, busyLabel = ''): void {
  const original = snapshot(button);
  const doneLabel = button.dataset.copyDoneLabel || '已复制';
  const failLabel = button.dataset.copyFailLabel || '复制失败';
  const message = state === 'copied' ? doneLabel : state === 'failed' ? failLabel : '';

  button.dataset.copyState = state;
  const icon = button.querySelector<HTMLElement>('.icon.material-symbols-rounded');
  if (icon) {
    const next = state === 'copied' ? 'check' : state === 'failed' ? 'close' : original.icon;
    if (next) icon.dataset.icon = next;
  }

  const label = findLabel(button);
  if (label) {
    if (state === 'idle') label.textContent = original.label ?? '';
    else if (state === 'busy') label.textContent = busyLabel || original.label || '';
    else label.textContent = message;
  }

  const aria = state === 'idle' ? original.ariaLabel : state === 'busy' ? (busyLabel || original.ariaLabel) : message;
  if (aria === null || aria === '') button.removeAttribute('aria-label');
  else button.setAttribute('aria-label', aria);

  if (original.title !== null) {
    button.setAttribute('title', state === 'idle' ? original.title : message || busyLabel || original.title);
  }
  if (original.tip !== null) {
    button.dataset.tip = state === 'idle' ? original.tip : message || busyLabel || original.tip;
  }
  if (state === 'busy') button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');

  if (state === 'copied') {
    clearTimer(button);
    announce(doneLabel);
    timers.set(button, window.setTimeout(() => setState(button, 'idle'), COPY_FEEDBACK_MS));
  } else if (state === 'failed') {
    clearTimer(button);
    announce(failLabel);
    timers.set(button, window.setTimeout(() => setState(button, 'idle'), COPY_FEEDBACK_MS));
  } else if (state === 'idle') {
    clearTimer(button);
  }
}

/**
 * Run a copy action with the shared success/failure feedback.
 * The success state is applied only after the clipboard write resolves.
 */
export async function copyWithFeedback(
  button: HTMLElement,
  text: string | (() => string | Promise<string>),
  options: CopyFeedbackOptions = {},
): Promise<boolean> {
  if (button.dataset.copyState === 'busy') return false;
  clearTimer(button);
  snapshot(button);
  setState(button, 'busy', options.busyLabel);
  try {
    const value = typeof text === 'function' ? await text() : text;
    await copyText(value);
    setState(button, 'copied');
    return true;
  } catch (error) {
    setState(button, 'failed');
    options.onError?.(error);
    return false;
  }
}
