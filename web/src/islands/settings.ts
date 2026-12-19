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
  page.querySelector<HTMLFormElement>('form.settings-form')?.addEventListener('submit', () => {
    keepUnlocked = true;
  });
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
