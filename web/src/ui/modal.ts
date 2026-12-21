/**
 * Shared lifecycle for the custom (non-native) modal: layer-registered
 * Escape/backdrop dismissal, a Tab trap over every focusable child, initial
 * focus and focus restoration. Native `<dialog>.showModal()` keeps browser
 * modality and `cancel` semantics; the settings/profile dialogs use that path.
 */
import { pushLayer, type DismissReason } from './layers';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

interface ActiveModal {
  dialog: HTMLElement;
}

const modals: ActiveModal[] = [];
let tabListening = false;

function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== 'hidden',
  );
}

function restoreFocus(target: HTMLElement | null): void {
  if (!target?.isConnected) return;
  target.focus();
  if (document.activeElement === target) return;
  // The trigger may still be disabled while an async close path finishes
  // re-enabling the page (e.g. export buttons); retry once in the next task.
  window.setTimeout(() => {
    if (target.isConnected && document.activeElement !== target) target.focus();
  }, 0);
}

function onTab(event: KeyboardEvent): void {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  const top = modals[modals.length - 1];
  if (!top) return;
  const items = focusableWithin(top.dialog);
  if (items.length === 0) {
    event.preventDefault();
    top.dialog.focus();
    return;
  }
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next = event.shiftKey
    ? current <= 0 ? items.length - 1 : current - 1
    : current < 0 || current === items.length - 1 ? 0 : current + 1;
  event.preventDefault();
  items[next].focus();
}

function attachTabTrap(): void {
  if (tabListening) return;
  tabListening = true;
  document.addEventListener('keydown', onTab, true);
}

function detachTabTrap(): void {
  if (!tabListening) return;
  tabListening = false;
  document.removeEventListener('keydown', onTab, true);
}

export interface ModalOptions {
  /** Layer id used by the shared dismiss stack. */
  id: string;
  /** Full-screen backdrop; clicks whose target is outside the dialog dismiss. */
  overlay: HTMLElement;
  /** The role=dialog element that owns focus. */
  dialog: HTMLElement;
  /** Element focused on open; defaults to the first focusable child. */
  initialFocus?: HTMLElement | null;
  /** Element focused after close; defaults to the previously focused element. */
  returnFocus?: HTMLElement | null;
  /** Called on Escape/outside click; the caller closes and cleans up. */
  onDismiss: (reason: DismissReason) => void;
}

export interface ModalHandle {
  readonly dialog: HTMLElement;
  close(): void;
}

export function openModal(options: ModalOptions): ModalHandle {
  const { dialog } = options;
  const previousFocus =
    options.returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  if (!dialog.hasAttribute('aria-modal')) dialog.setAttribute('aria-modal', 'true');
  const entry: ActiveModal = { dialog };
  modals.push(entry);
  attachTabTrap();
  let closed = false;
  const offLayer = pushLayer({
    id: options.id,
    modal: true,
    contains: (target) => dialog.contains(target),
    onDismiss: options.onDismiss,
  });
  const initial = options.initialFocus ?? focusableWithin(dialog)[0] ?? dialog;
  if (initial === dialog && !dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
  initial.focus();

  return {
    dialog,
    close: (): void => {
      if (closed) return;
      closed = true;
      offLayer();
      const index = modals.indexOf(entry);
      if (index >= 0) modals.splice(index, 1);
      if (modals.length === 0) detachTabTrap();
      restoreFocus(previousFocus);
    },
  };
}
