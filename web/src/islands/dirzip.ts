/**
 * Folder download: ask the server to build the zip first, keep a full-screen
 * overlay up while it is compressing, then hand the one-time token to the
 * browser so it can save the file without leaving the page.
 */
import { pushLayer } from '../ui/layers';

export function mountDirZip(): void {
  const overlay = document.getElementById('zip-overlay');
  const message = document.getElementById('zip-message');
  const close = document.getElementById('zip-close');
  if (!overlay || !message || !close) return;

  let busy = false;
  let controller: AbortController | null = null;
  let timer = 0;
  let currentRun = 0;
  let offLayer: (() => void) | null = null;
  const ZIP_TIMEOUT = 120000;

  function show(text: string, closable: boolean): void {
    message!.textContent = text;
    close!.hidden = !closable;
    overlay!.hidden = false;
    if (closable && !offLayer) {
      offLayer = pushLayer({
        id: 'dirzip-overlay',
        contains: (target) => overlay!.contains(target),
        dismissOnOutside: false,
        onDismiss: () => cancel(),
      });
    } else if (!closable) {
      offLayer?.();
      offLayer = null;
    }
  }

  function hide(): void {
    overlay!.hidden = true;
    close!.hidden = true;
    offLayer?.();
    offLayer = null;
  }

  function cancel(): void {
    currentRun += 1;
    controller?.abort();
    controller = null;
    window.clearTimeout(timer);
    timer = 0;
    busy = false;
    hide();
  }

  close.addEventListener('click', cancel);

  document.addEventListener('click', (event) => {
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[data-zip]');
    if (!link) return;
    event.preventDefault();
    if (busy) return;
    busy = true;
    const run = ++currentRun;
    const active = new AbortController();
    controller = active;
    let timedOut = false;
    const runTimer = window.setTimeout(() => {
      timedOut = true;
      active.abort();
    }, ZIP_TIMEOUT);
    timer = runTimer;
    show('正在压缩文件夹…', true);

    const prepare = new URL(link.href, location.href);
    prepare.searchParams.set('prepare', '1');
    void fetch(prepare.toString(), { credentials: 'same-origin', signal: active.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok || typeof body.token !== 'string') {
          throw new Error(
            typeof body.error === 'string' ? body.error : '压缩失败，请稍后重试',
          );
        }
        const target = new URL(link.href, location.href);
        target.searchParams.set('token', body.token);
        hide();
        const anchor = document.createElement('a');
        anchor.href = target.toString();
        anchor.download = '';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      })
      .catch((error: unknown) => {
        if (run !== currentRun) {
          hide();
          return;
        }
        if (active.signal.aborted && !timedOut) {
          hide();
          return;
        }
        show(
          timedOut
            ? '压缩超时，请重试'
            : error instanceof Error
              ? error.message
              : '压缩失败，请稍后重试',
          true,
        );
      })
      .finally(() => {
        window.clearTimeout(runTimer);
        if (run !== currentRun) return;
        controller = null;
        timer = 0;
        busy = false;
      });
  });
}
