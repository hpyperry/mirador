import { pushLayer } from '../ui/layers';

function closeMenu(button: HTMLElement, panel: HTMLElement): void {
  panel.hidden = true;
  button.setAttribute('aria-expanded', 'false');
}

function mountMenu(wrap: HTMLElement, id: string): void {
  const button = wrap.querySelector<HTMLElement>('.more-btn');
  const panel = wrap.querySelector<HTMLElement>('.more-panel');
  if (!button || !panel) return;

  let closeTimer = 0;
  let offLayer: (() => void) | null = null;
  function close(): void {
    window.clearTimeout(closeTimer);
    offLayer?.();
    offLayer = null;
    closeMenu(button!, panel!);
  }
  function open(): void {
    panel!.hidden = false;
    button!.setAttribute('aria-expanded', 'true');
    offLayer = pushLayer({
      id,
      contains: (target) => wrap.contains(target),
      onDismiss: () => close(),
    });
  }

  button.addEventListener('click', () => {
    window.clearTimeout(closeTimer);
    if (panel!.hidden) open();
    else close();
  });

  panel.addEventListener('click', (event) => {
    const action = (event.target as Element | null)?.closest<HTMLElement>('.action, .dl');
    if (!action) return;
    if (action.id === 'export-png') return; // keep open for the completion check
    if ((action.getAttribute('href') || '').includes('?download=1')) {
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(close, 650);
      return;
    }
    close();
  });
}

/// Mount every "more" popup on the page: the island head and the per-row
/// action menus in directory listings.
export function mountMore(): void {
  document.querySelectorAll<HTMLElement>('.more-menu').forEach((wrap, index) => {
    mountMenu(wrap, `more-${index}`);
  });
}
