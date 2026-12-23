/**
 * Per-field `?` explanations on the standalone settings page (#224).
 *
 * The trigger, panel content and ARIA wiring are rendered on the server, so
 * the page still exposes every explanation without JavaScript. This module
 * only adds the interaction layer:
 *
 * - desktop: hover or keyboard focus opens a floating panel anchored below the
 *   current field control; moving into the panel keeps it open, leaving it or
 *   the field closes after a 170 ms grace delay;
 * - click pins the panel; clicking the trigger again, the close button, an
 *   outside click, Escape, scrolling or resizing dismisses it;
 * - narrow screens (<= 720px): a click expands the panel inline directly below
 *   the field instead of floating over the next one;
 * - Escape / the close button return focus to the trigger; only one panel is
 *   open at a time. Dismissal is coordinated with other layers via
 *   `pushLayer` so Escape closes the help panel before an underlying dialog.
 */
import { pushLayer } from '../ui/layers';

type HelpTrigger = HTMLButtonElement;
type HelpPanel = HTMLElement;

interface ActiveHelp {
  trigger: HelpTrigger;
  panel: HelpPanel;
  item: HTMLElement | null;
  pinned: boolean;
  inline: boolean;
  source: 'hover' | 'focus' | 'click';
}

const HIDE_DELAY_MS = 170;
const NARROW_QUERY = '(max-width: 720px)';
const FLOAT_PAD = 12;

function itemFor(trigger: HelpTrigger): HTMLElement | null {
  return trigger.closest<HTMLElement>('.settings-field, .settings-check, .plugin-card');
}

function controlFor(trigger: HelpTrigger): HTMLElement {
  const item = itemFor(trigger);
  if (item?.classList.contains('plugin-card')) {
    return (
      item.querySelector<HTMLElement>('.fmt-card-head') ??
      item.querySelector<HTMLElement>('.plugin-card-row') ??
      item
    );
  }
  const field = trigger.closest<HTMLElement>('.settings-field');
  if (field) {
    return (
      field.querySelector<HTMLElement>('.settings-size-field, .path-picker') ??
      field.querySelector<HTMLElement>(
        'input:not([type="hidden"]):not([type="file"]), select, textarea',
      ) ??
      field
    );
  }
  const check = trigger.closest<HTMLElement>('.settings-check');
  return check ?? item ?? trigger;
}

function hasSelectionInside(node: Node): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString().trim()) return false;
  return node.contains(selection.anchorNode) || node.contains(selection.focusNode);
}

export function mountSettingsHelp(root: ParentNode = document): void {
  const triggers = Array.from(root.querySelectorAll<HelpTrigger>('.field-help-trigger'));
  if (triggers.length === 0) return;

  const narrowQuery = window.matchMedia(NARROW_QUERY);
  const isNarrow = (): boolean => narrowQuery.matches;
  let active: ActiveHelp | null = null;
  let hideTimer = 0;
  let offLayer: (() => void) | null = null;
  // Restoring focus to the trigger must not fire the focus-open handler again.
  let suppressFocusOpen = false;
  // A focused trigger may scroll itself into view; that scroll must not close
  // the panel the focus just opened.
  let ignoreScrollUntil = 0;

  const cancelHide = (): void => {
    if (hideTimer) {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
    }
  };

  function closeHelp(options: { restoreFocus?: boolean } = {}): void {
    cancelHide();
    const previous = active;
    if (!previous) return;
    active = null;
    offLayer?.();
    offLayer = null;
    previous.panel.classList.remove(
      'is-open',
      'is-floating',
      'is-below',
      'is-above',
      'is-inline',
    );
    previous.panel.hidden = true;
    previous.panel.style.removeProperty('left');
    previous.panel.style.removeProperty('top');
    previous.panel.style.removeProperty('--arrow-x');
    previous.trigger.setAttribute('aria-expanded', 'false');
    if (options.restoreFocus && previous.trigger.isConnected) {
      suppressFocusOpen = true;
      previous.trigger.focus({ preventScroll: true });
      suppressFocusOpen = false;
    }
  }

  /**
   * Anchor the floating panel to the bottom edge of the current field control
   * (or above the trigger when there is not enough room below). The panel is
   * `position: fixed`, so it never changes the form layout on desktop.
   */
  function positionFloating(trigger: HelpTrigger, panel: HelpPanel): void {
    const triggerRect = trigger.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const controlRect = controlFor(trigger).getBoundingClientRect();
    const left = Math.max(
      FLOAT_PAD,
      Math.min(window.innerWidth - panelRect.width - FLOAT_PAD, triggerRect.left),
    );
    let top: number;
    let placement: 'below' | 'above';
    if (controlRect.bottom + 10 + panelRect.height <= window.innerHeight - FLOAT_PAD) {
      top = controlRect.bottom + 10;
      placement = 'below';
    } else if (triggerRect.top - 10 - panelRect.height >= FLOAT_PAD) {
      top = triggerRect.top - 10 - panelRect.height;
      placement = 'above';
    } else {
      top = Math.max(FLOAT_PAD, window.innerHeight - panelRect.height - FLOAT_PAD);
      placement = 'above';
    }
    panel.classList.toggle('is-below', placement === 'below');
    panel.classList.toggle('is-above', placement === 'above');
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    const arrowX = Math.max(
      20,
      Math.min(panelRect.width - 20, triggerRect.left + triggerRect.width / 2 - left),
    );
    panel.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
  }

  function hideIfIdle(): void {
    hideTimer = 0;
    if (!active || active.pinned) return;
    const { trigger, panel, item, source } = active;
    if (trigger.matches(':hover') || panel.matches(':hover')) return;
    if (panel.contains(document.activeElement) || document.activeElement === trigger) return;
    // Keyboard users may Tab from `?` into the field's own control; keep the
    // explanation available while focus stays anywhere in the same field.
    if (source === 'focus' && item?.contains(document.activeElement)) return;
    if (hasSelectionInside(panel) || hasSelectionInside(trigger)) return;
    closeHelp();
  }

  function scheduleHide(): void {
    cancelHide();
    hideTimer = window.setTimeout(hideIfIdle, HIDE_DELAY_MS);
  }

  function openHelp(trigger: HelpTrigger, source: ActiveHelp['source']): void {
    const panel = document.getElementById(trigger.getAttribute('aria-controls') || '');
    if (!(panel instanceof HTMLElement)) return;
    cancelHide();
    if (active && active.trigger === trigger) {
      if (source === 'click') active.pinned = true;
      return;
    }
    closeHelp();
    panel.hidden = false;
    panel.classList.add('is-open');
    const inline = isNarrow();
    if (inline) {
      panel.classList.add('is-inline');
    } else {
      panel.classList.add('is-floating');
      positionFloating(trigger, panel);
    }
    trigger.setAttribute('aria-expanded', 'true');
    // Only a keyboard focus can auto-scroll the trigger into view; hover and
    // click opens must not swallow the user's very next wheel/touch scroll.
    ignoreScrollUntil = source === 'focus' ? performance.now() + 200 : 0;
    active = {
      trigger,
      panel,
      item: itemFor(trigger),
      pinned: source === 'click',
      inline,
      source,
    };
    const layerTrigger = trigger;
    const layerPanel = panel;
    offLayer = pushLayer({
      id: `field-help:${panel.id}`,
      contains: (target) =>
        layerTrigger.contains(target) ||
        layerPanel.contains(target) ||
        hasSelectionInside(layerPanel),
      onDismiss: (reason) => {
        if (!active || active.trigger !== layerTrigger) return;
        const focusWasInside =
          layerTrigger.contains(document.activeElement) ||
          layerPanel.contains(document.activeElement);
        closeHelp({ restoreFocus: reason === 'escape' && focusWasInside });
      },
    });
  }

  for (const trigger of triggers) {
    const panelId = trigger.getAttribute('aria-controls') || '';
    const panel = panelId ? document.getElementById(panelId) : null;
    if (!panel) continue;

    trigger.addEventListener('mouseenter', () => {
      if (isNarrow()) return;
      if (active?.pinned && active.trigger !== trigger) return;
      if (!active || active.trigger !== trigger) openHelp(trigger, 'hover');
    });
    trigger.addEventListener('mouseleave', () => {
      if (active?.trigger === trigger && !active.pinned) scheduleHide();
    });
    trigger.addEventListener('focus', () => {
      if (suppressFocusOpen || isNarrow()) return;
      if (active?.pinned && active.trigger !== trigger) return;
      if (active?.trigger === trigger) return;
      closeHelp();
      openHelp(trigger, 'focus');
    });
    trigger.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (active?.trigger === trigger) {
        if (active.pinned) closeHelp({ restoreFocus: true });
        else {
          active.pinned = true;
          active.source = 'click';
          ignoreScrollUntil = 0;
        }
      } else {
        openHelp(trigger, 'click');
      }
    });

    panel.addEventListener('mouseenter', cancelHide);
    panel.addEventListener('mouseleave', () => {
      if (active?.panel === panel && !active.pinned) scheduleHide();
    });
    panel.addEventListener('focusin', cancelHide);
    panel.addEventListener('focusout', (event) => {
      if (!active || active.panel !== panel || active.pinned) return;
      const next = event.relatedTarget;
      if (
        next instanceof Node &&
        (panel.contains(next) || active.trigger.contains(next) || active.item?.contains(next))
      ) {
        return;
      }
      scheduleHide();
    });
    panel.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.field-help__close')) {
        event.preventDefault();
        closeHelp({ restoreFocus: true });
      }
    });
  }

  // Leaving the field's own control (for keyboard-opened panels) or the panel
  // itself schedules the same 170 ms grace delay.
  document.addEventListener(
    'focusout',
    (event) => {
      if (!active || active.pinned || active.source !== 'focus') return;
      const next = event.relatedTarget;
      if (
        next instanceof Node &&
        (active.trigger.contains(next) ||
          active.panel.contains(next) ||
          active.item?.contains(next))
      ) {
        return;
      }
      scheduleHide();
    },
    true,
  );

  const dismissFloating = (): void => {
    if (active && !active.inline) closeHelp();
  };
  window.addEventListener(
    'scroll',
    () => {
      if (performance.now() < ignoreScrollUntil) return;
      dismissFloating();
    },
    { passive: true },
  );
  window.addEventListener('resize', dismissFloating);
  narrowQuery.addEventListener?.('change', () => closeHelp());
  root.querySelectorAll('details').forEach((details) => {
    details.addEventListener('toggle', () => {
      if (active && !details.open && details.contains(active.trigger)) closeHelp();
    });
  });
}
