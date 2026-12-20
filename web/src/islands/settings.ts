/**
 * Standalone settings page opened from a one-time CLI link. Navigating away
 * or closing the page invalidates the server-side session. Reloading the page
 * keeps the session, and session expiry/restart replaces the form with a
 * clear locked message instead of silently dropping edits into a 404.
 */
import { copyText, showToast } from '../utils';

type NavigationLike = {
  addEventListener?: (
    type: string,
    listener: (event: { navigationType?: string }) => void,
  ) => void;
};

function showSessionEnded(message: string): void {
  const main = document.querySelector('.settings-standalone-main');
  if (!main) return;
  const card = document.createElement('div');
  card.className = 'content-card settings-standalone-card';
  const head = document.createElement('header');
  head.className = 'settings-standalone-head';
  const title = document.createElement('h1');
  title.textContent = '设置';
  head.appendChild(title);
  const notice = document.createElement('p');
  notice.className = 'settings-ended-message';
  notice.setAttribute('role', 'alert');
  notice.textContent = message;
  card.append(head, notice);
  main.replaceChildren(card);
}

export function mountSettings(): void {
  const page = document.getElementById('settings-page');
  if (!page) return;
  const lockUrl = '/settings/lock?__mirador=settings';
  let keepUnlocked = false;
  let skipLockOnUnload = false;
  const lock = (): void => {
    if (keepUnlocked || skipLockOnUnload) return;
    keepUnlocked = true;
    try {
      if (!navigator.sendBeacon || !navigator.sendBeacon(lockUrl)) {
        void fetch(lockUrl, { method: 'POST', credentials: 'same-origin', keepalive: true });
      }
    } catch {
      void fetch(lockUrl, { method: 'POST', credentials: 'same-origin', keepalive: true });
    }
  };
  const navigation = (window as Window & { navigation?: NavigationLike }).navigation;
  navigation?.addEventListener?.('navigate', (event) => {
    if (event.navigationType === 'reload') skipLockOnUnload = true;
  });
  const form = page.querySelector<HTMLFormElement>('form.settings-form');
  const profileDialog = document.getElementById('settings-profile-dialog') as HTMLDialogElement | null;
  const profileDialogForm = document.getElementById('settings-profile-form');
  const profileInput = document.getElementById('settings-profile-input') as HTMLInputElement | null;
  const profileError = document.getElementById('settings-profile-error');
  const profileConfirm = document.getElementById('settings-profile-confirm') as HTMLButtonElement | null;
  const profileCancel = document.getElementById('settings-profile-cancel');
  let pendingSubmitter: HTMLButtonElement | null = null;
  let profileConfirmed = false;

  function profileNameError(raw: string): string {
    const name = raw.trim();
    if (!name) return '请填写 profile 名称';
    if (name.length > 64) return 'profile 名称不能超过 64 个字符';
    if (name === '.' || name === '..' || name.endsWith('.')) {
      return "profile 名称不能是 '.' 或 '..'，也不能以 '.' 结尾";
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      return "profile 名称只能包含字母、数字、'-'、'_'、'.'";
    }
    const upper = name.toUpperCase();
    if (['CON', 'PRN', 'AUX', 'NUL'].includes(upper) || /^(COM|LPT)[1-9]$/.test(upper)) {
      return `profile 名称不能使用系统保留名：${name}`;
    }
    return '';
  }

  function showProfileError(message: string): void {
    if (!profileError) return;
    profileError.textContent = message;
    profileError.hidden = !message;
  }

  function closeProfileDialog(): void {
    pendingSubmitter = null;
    showProfileError('');
    if (profileDialog?.open) profileDialog.close();
  }

  async function confirmProfileDialog(): Promise<void> {
    if (!profileInput || !form) return;
    const name = profileInput.value.trim();
    const error = profileNameError(name);
    if (error) {
      showProfileError(error);
      profileInput.focus();
      return;
    }
    profileInput.value = name;
    showProfileError('');
    if (profileConfirm) profileConfirm.disabled = true;
    try {
      try {
        const response = await fetch(
          `/settings?__mirador=settings&check_profile=${encodeURIComponent(name)}`,
          {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
          },
        );
        if (response.ok) {
          const result = (await response.json()) as { available?: boolean; error?: string };
          if (result.available === false) {
            showProfileError(result.error || 'profile 已存在，请换一个名称');
            profileInput.focus();
            profileInput.select();
            return;
          }
        }
      } catch {
        // Fall back to the POST validation response when the precheck fails.
      }
      let hidden = form.querySelector<HTMLInputElement>('input[name="profile_name"]');
      if (!hidden) {
        hidden = document.createElement('input');
        hidden.type = 'hidden';
        hidden.name = 'profile_name';
        form.appendChild(hidden);
      }
      hidden.value = name;
      profileConfirmed = true;
      const submitter = pendingSubmitter;
      pendingSubmitter = null;
      if (profileDialog?.open) profileDialog.close();
      if (submitter && form.contains(submitter)) form.requestSubmit(submitter);
      else form.requestSubmit();
    } finally {
      if (profileConfirm) profileConfirm.disabled = false;
    }
  }

  form?.addEventListener('submit', (event) => {
    keepUnlocked = true;
    if (!profileDialog || !profileInput || profileConfirmed) return;
    event.preventDefault();
    const submitter = (event as SubmitEvent).submitter;
    pendingSubmitter = submitter instanceof HTMLButtonElement ? submitter : null;
    const restarting = pendingSubmitter?.value === 'restart';
    if (profileConfirm) profileConfirm.textContent = restarting ? '创建并重启' : '创建并保存';
    showProfileError('');
    if (typeof profileDialog.showModal === 'function') {
      if (!profileDialog.open) profileDialog.showModal();
    } else {
      profileDialog.setAttribute('open', '');
    }
    window.setTimeout(() => {
      profileInput?.focus();
      profileInput?.select();
    }, 0);
  });
  profileDialogForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    confirmProfileDialog();
  });
  profileCancel?.addEventListener('click', closeProfileDialog);
  profileConfirm?.addEventListener('click', confirmProfileDialog);
  profileDialog?.addEventListener('cancel', () => {
    pendingSubmitter = null;
    showProfileError('');
  });
  profileInput?.addEventListener('input', () => showProfileError(''));
  if (profileDialog?.dataset.open === '1') {
    const action = profileDialog.dataset.pendingAction === 'restart' ? 'restart' : 'save';
    pendingSubmitter =
      form?.querySelector<HTMLButtonElement>(`button[type="submit"][value="${action}"]`) ?? null;
    if (profileConfirm) profileConfirm.textContent = action === 'restart' ? '创建并重启' : '创建并保存';
    if (typeof profileDialog.showModal === 'function') {
      if (!profileDialog.open) profileDialog.showModal();
    } else {
      profileDialog.setAttribute('open', '');
    }
    window.setTimeout(() => {
      profileInput?.focus();
      profileInput?.select();
    }, 0);
  }
  window.addEventListener('pagehide', lock);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
  });
  const sessionMs = Number(page.dataset.sessionMs || '0');
  if (Number.isFinite(sessionMs) && sessionMs > 0) {
    window.setTimeout(() => {
      keepUnlocked = true;
      showSessionEnded('设置会话已过期，请重新运行 mirador settings-link 生成新链接。');
    }, sessionMs);
  }
  document.querySelectorAll<HTMLButtonElement>('[data-copy-config]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = document.querySelector<HTMLElement>(button.dataset.copyConfig || '');
      const text = target?.textContent?.trim() || '';
      if (!text) return;
      void copyText(text)
        .then(() => showToast('已复制路径'))
        .catch(() => showToast('复制失败'));
    });
  });
  document.querySelectorAll<HTMLInputElement>('.path-picker-file').forEach((input) => {
    const button = input.closest<HTMLElement>('.path-picker-button');
    const label = button?.querySelector<HTMLElement>('.path-picker-label');
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      const name = file?.name || '';
      if (label) label.textContent = name || '选择文件';
      button?.classList.toggle('has-file', Boolean(name));
      if (button) {
        if (name) button.title = `将上传：${name}`;
        else button.title = input.name.includes('tls_') ? '选择文件上传' : '选择本机可执行文件上传';
      }
    });
  });
  document.querySelectorAll<HTMLElement>('.settings-help').forEach((help) => {
    help.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  });
  if (page.dataset.restarting !== '1') return;
  const status = document.getElementById('settings-restart-status');
  let attempts = 0;
  const poll = (): void => {
    fetch('/settings?__mirador=settings&ping=1', { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => {
        if (!response.ok) {
          showSessionEnded('服务已重启，设置会话已失效；请重新运行 mirador settings-link 生成新链接。');
          return;
        }
        window.location.replace('/settings?__mirador=settings');
      })
      .catch(() => {
        attempts += 1;
        if (attempts < 30) {
          window.setTimeout(poll, 300);
        } else if (status) {
          status.textContent = '服务尚未在旧地址恢复；如果修改了监听地址或端口，请使用新地址访问。';
        }
      });
  };
  window.setTimeout(poll, 250);
}
