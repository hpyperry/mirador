/**
 * Encrypted archive password prompt. The password only travels in the POST
 * body to `/_archive?__mirador=archive`; it is never put in the URL, browser
 * storage or the DOM after submission. Validation and server errors stay
 * inside the open dialog so the reader never loses the prompt context.
 */
type UnlockPayload = {
  status?: string;
  redirect?: string;
  layer?: string;
  title?: string;
  message?: string;
  advice?: string;
};

function isUnlockPayload(value: unknown): value is UnlockPayload {
  return typeof value === 'object' && value !== null;
}

export function mountArchiveUnlock(): void {
  const dialog = document.getElementById('archive-unlock-dialog') as HTMLDialogElement | null;
  if (!dialog) return;
  const form = dialog.querySelector<HTMLFormElement>('#archive-unlock-form');
  const input = dialog.querySelector<HTMLInputElement>('#archive-unlock-password');
  const error = dialog.querySelector<HTMLElement>('#archive-unlock-error');
  const layer = dialog.querySelector<HTMLElement>('#archive-unlock-layer');
  const submit = dialog.querySelector<HTMLButtonElement>('#archive-unlock-submit');
  const cancel = dialog.querySelector<HTMLAnchorElement>('#archive-unlock-cancel');
  if (!form || !input || !error || !submit) return;

  const endpoint = dialog.dataset.archiveEndpoint || '/_archive?__mirador=archive';
  const cancelHref = dialog.dataset.archiveCancel || '/';
  const idleLabel = submit.textContent || '解锁预览';
  let busy = false;

  // The server renders `<dialog open>` so the plain form works without
  // script; upgrade it to a real modal (backdrop + focus handling) with JS.
  if (dialog.open) dialog.close();
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');

  const focusInput = (): void => {
    input.focus();
    input.select();
  };
  const clearError = (): void => {
    error.hidden = true;
    error.textContent = '';
    input.removeAttribute('aria-invalid');
  };
  const showError = (message: string): void => {
    error.textContent = message;
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    focusInput();
  };
  const setBusy = (value: boolean): void => {
    busy = value;
    submit.disabled = value;
    submit.setAttribute('aria-busy', value ? 'true' : 'false');
    submit.textContent = value ? '正在验证…' : idleLabel;
    input.readOnly = value;
  };
  const leave = (): void => {
    input.value = '';
    window.location.assign(cancelHref);
  };

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!busy) leave();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && !busy) leave();
  });
  cancel?.addEventListener('click', () => {
    input.value = '';
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    clearError();
    if (input.value === '') {
      showError('请输入密码');
      return;
    }
    setBusy(true);
    const body = new URLSearchParams();
    body.set('path', dialog.dataset.archivePath || '');
    body.set('query', dialog.dataset.archiveQuery || '');
    body.set('password', input.value);
    void fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    })
      .then(async (response) => {
        let payload: unknown = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const result: UnlockPayload = isUnlockPayload(payload) ? payload : {};
        if (result.status === 'ready') {
          input.value = '';
          const next =
            typeof result.redirect === 'string' && result.redirect.startsWith('/')
              ? result.redirect
              : `${location.pathname}${location.search}`;
          window.location.assign(next);
          return;
        }
        setBusy(false);
        if (result.status === 'need') {
          if (layer && typeof result.layer === 'string' && result.layer) {
            layer.textContent = result.layer;
          }
          input.value = '';
          clearError();
          focusInput();
          return;
        }
        const message =
          typeof result.message === 'string' && result.message
            ? result.message
            : '无法验证密码，请稍后重试';
        const advice =
          typeof result.advice === 'string' && result.advice ? ` ${result.advice}` : '';
        showError(`${message}${advice}`);
      })
      .catch(() => {
        setBusy(false);
        showError('无法连接服务器，请重试');
      });
  });
  focusInput();
}
