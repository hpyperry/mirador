/**
 * Interactive help tooltips for the settings page's question-mark helpers.
 *
 * CSS `::after` tooltips cannot be selected or copied, so the content is
 * rendered as a real DOM bubble instead. Hover/focus opens it, and the pointer
 * may move into the bubble to select text because leaving the host is delayed
 * briefly; entering the bubble cancels that delay.
 */

let helpTipCounter = 0;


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

export function bindHelpTip(host: HTMLElement, text: string, options: HelpTipOptions = {}): HTMLElement {
  const existing = Array.from(host.children).find(
    (child) => child.classList.contains('help-tip'),
  ) as HTMLElement | undefined;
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
  const cancelHide = (): void => {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = 0;
  };
  const open = (): void => {
    cancelHide();
    host.classList.add('is-open');
    options.onOpen?.(host, tip);
  };
  const hideIfIdle = (): void => {
    if (pinned || host.matches(':hover') || host.contains(document.activeElement)) return;
    host.classList.remove('is-open');
  };
  const scheduleHide = (): void => {
    cancelHide();
    hideTimer = window.setTimeout(hideIfIdle, 160);
  };

  host.addEventListener('mouseenter', open);
  host.addEventListener('mouseleave', scheduleHide);
  tip.addEventListener('mouseenter', cancelHide);
  tip.addEventListener('mouseleave', scheduleHide);
  host.addEventListener('focusin', open);
  host.addEventListener('focusout', scheduleHide);
  host.addEventListener('click', (event) => {
    if (event.target instanceof Node && tip.contains(event.target)) return;
    pinned = !pinned;
    if (pinned) open();
    else if (!host.matches(':hover') && !host.contains(document.activeElement)) {
      host.classList.remove('is-open');
    }
  });
  // A click elsewhere releases a pinned tooltip.
  document.addEventListener('click', (event) => {
    if (!pinned) return;
    if (event.target instanceof Node && host.contains(event.target)) return;
    pinned = false;
    if (!host.matches(':hover')) host.classList.remove('is-open');
  });
  return tip;
}

/** Upgrade the server-rendered data-tip question marks (settings page). */
export function enableHelpTips(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('.settings-help[data-tip]').forEach((host) => {
    host.replaceChildren(createInfoGlyph());
  });
  root
    .querySelectorAll<HTMLElement>('.settings-help[data-tip], .fmt-card-info[data-tip]')
    .forEach((host) => {
      const text = host.dataset.tip || '';
      if (text) bindHelpTip(host, text);
    });
}
