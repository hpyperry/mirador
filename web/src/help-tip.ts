/**
 * Interactive help tooltips for the settings page's help helpers and the
 * export dialog.
 *
 * CSS `::after` tooltips cannot be selected or copied, so the content is
 * rendered as a real DOM bubble instead. Hover/focus opens it, and the pointer
 * may move into the bubble to select text because leaving the host is delayed
 * briefly; entering the bubble cancels that delay. While visible it sits on top
 * of the shared dismiss layer stack, so Escape and outside clicks close the
 * tooltip before whatever dialog or page layer is beneath it.
 */
import { pushLayer } from './ui/layers';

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
  let offLayer: (() => void) | null = null;
  const cancelHide = (): void => {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = 0;
  };
  const hasSelection = (): boolean => {
    const selection = window.getSelection();
    return Boolean(
      selection &&
        !selection.isCollapsed &&
        selection.toString().trim() &&
        host.contains(selection.anchorNode),
    );
  };
  const close = (): void => {
    pinned = false;
    cancelHide();
    offLayer?.();
    offLayer = null;
    host.classList.remove('is-open');
  };
  const open = (): void => {
    cancelHide();
    host.classList.add('is-open');
    if (!offLayer) {
      offLayer = pushLayer({
        id: `help-tip:${tip.id}`,
        // A drag-selection that ends outside the bubble still dispatches a click
        // on a common ancestor; treat that as inside so the selected text stays.
        contains: (target) => host.contains(target) || hasSelection(),
        onDismiss: () => close(),
      });
    }
    options.onOpen?.(host, tip);
  };
  const hideIfIdle = (): void => {
    // Keep the bubble around while its text is selected, otherwise a drag that
    // leaves the host would hide the very text the pointer is selecting.
    if (pinned || host.matches(':hover') || host.contains(document.activeElement) || hasSelection()) return;
    close();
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

  host.addEventListener('mouseenter', open);
  host.addEventListener('mouseleave', scheduleHide);
  tip.addEventListener('mouseenter', cancelHide);
  tip.addEventListener('mouseleave', scheduleHide);
  host.addEventListener('focusin', open);
  host.addEventListener('focusout', scheduleHide);
  host.addEventListener('click', onHostClick);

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
