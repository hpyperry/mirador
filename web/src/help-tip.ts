/**
 * Interactive help tooltips for the settings page's help helpers and the
 * export dialog.
 *
 * CSS `::after` tooltips cannot be selected or copied, so the content is
 * rendered as a real DOM bubble instead. Hover/focus opens it, and the pointer
 * may move into the bubble to select text because leaving the host is delayed
 * briefly; entering the bubble cancels that delay.
 */

let helpTipCounter = 0;
const handles = new WeakMap<HTMLElement, HelpTipHandle>();

/** The same Material Symbols info glyph used by the homepage instance-info button. */
export function createInfoGlyph(): HTMLSpanElement {
  const glyph = document.createElement('span');
  glyph.className = 'icon material-symbols-rounded';
  glyph.dataset.icon = 'info';
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

export interface HelpTipOptions {
  /** Called after the tooltip becomes visible, e.g. to position a fixed bubble. */
  onOpen?: (host: HTMLElement, tip: HTMLElement) => void;
}

export interface HelpTipHandle {
  tip: HTMLElement;
  /** Hide and unpin the tooltip. */
  close: () => void;
  /** Hide the tooltip and remove its listeners (use when the host is discarded). */
  dispose: () => void;
}

export function bindHelpTip(
  host: HTMLElement,
  text: string,
  options: HelpTipOptions = {},
): HelpTipHandle {
  const existing = handles.get(host);
  if (existing) return existing;

  host.classList.add('has-help-tip');
  const tip = document.createElement('span');
  tip.className = 'help-tip';
  tip.id = `help-tip-${++helpTipCounter}`;
  tip.setAttribute('role', 'tooltip');
  tip.textContent = text;
  host.appendChild(tip);
  host.setAttribute('aria-describedby', tip.id);

  let hideTimer = 0;
  let pinned = false;
  let disposed = false;
  const cancelHide = (): void => {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = 0;
  };
  const open = (): void => {
    cancelHide();
    host.classList.add('is-open');
    options.onOpen?.(host, tip);
  };
  const close = (): void => {
    pinned = false;
    cancelHide();
    host.classList.remove('is-open');
  };
  const hideIfIdle = (): void => {
    if (pinned || host.matches(':hover') || host.contains(document.activeElement)) return;
    host.classList.remove('is-open');
  };
  const scheduleHide = (): void => {
    cancelHide();
    hideTimer = window.setTimeout(hideIfIdle, 160);
  };
  const onHostClick = (event: MouseEvent): void => {
    if (event.target instanceof Node && tip.contains(event.target)) return;
    if (pinned) close();
    else {
      pinned = true;
      open();
    }
  };
  // Capture phase so stopPropagation() in settings.ts cannot hide this from a
  // previously pinned tooltip.
  const onDocumentClick = (event: MouseEvent): void => {
    if (!pinned) return;
    if (event.target instanceof Node && host.contains(event.target)) return;
    close();
  };
  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !host.classList.contains('is-open')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  };

  host.addEventListener('mouseenter', open);
  host.addEventListener('mouseleave', scheduleHide);
  tip.addEventListener('mouseenter', cancelHide);
  tip.addEventListener('mouseleave', scheduleHide);
  host.addEventListener('focusin', open);
  host.addEventListener('focusout', scheduleHide);
  host.addEventListener('click', onHostClick);
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('keydown', onDocumentKeydown, true);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    close();
    host.removeEventListener('mouseenter', open);
    host.removeEventListener('mouseleave', scheduleHide);
    tip.removeEventListener('mouseenter', cancelHide);
    tip.removeEventListener('mouseleave', scheduleHide);
    host.removeEventListener('focusin', open);
    host.removeEventListener('focusout', scheduleHide);
    host.removeEventListener('click', onHostClick);
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('keydown', onDocumentKeydown, true);
    tip.remove();
    host.classList.remove('has-help-tip');
    host.removeAttribute('aria-describedby');
    handles.delete(host);
  };

  const handle: HelpTipHandle = { tip, close, dispose };
  handles.set(host, handle);
  return handle;
}

/** Upgrade the server-rendered data-tip question marks (settings page). */
export function enableHelpTips(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('.settings-help[data-tip]').forEach((host) => {
    if (!host.querySelector(':scope > .help-tip')) host.replaceChildren(createInfoGlyph());
  });
  root
    .querySelectorAll<HTMLElement>('.settings-help[data-tip], .fmt-card-info[data-tip]')
    .forEach((host) => {
      const text = host.dataset.tip || '';
      if (text) bindHelpTip(host, text);
    });
}
