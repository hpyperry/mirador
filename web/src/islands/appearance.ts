import { pushLayer } from '../ui/layers';
import {
  applyPalette,
  applyThemeMode,
  isPalette,
  isThemeMode,
  paletteLabel,
  readPalette,
  readThemeMode,
  savePalette,
  saveThemeMode,
  type ThemeMode,
} from '../theme';

const modeLabels: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

function syncChoices(pop: HTMLElement, mode: ThemeMode, palette: string): void {
  applyThemeMode(mode);
  applyPalette(palette);
  for (const option of Array.from(pop.querySelectorAll<HTMLElement>('[data-theme-opt]'))) {
    option.setAttribute('aria-checked', String(option.dataset.themeOpt === mode));
  }
  for (const option of Array.from(pop.querySelectorAll<HTMLElement>('[data-palette-opt]'))) {
    option.setAttribute('aria-checked', String(option.dataset.paletteOpt === palette));
  }
}

export function mountAppearance(): void {
  const button = document.getElementById('appearance-toggle');
  const pop = document.getElementById('appearance-pop');
  if (!button || !pop) return;
  const instanceButton = document.getElementById('instance-toggle');
  const instancePop = document.getElementById('instance-pop');

  const status = document.getElementById('appearance-status');
  let statusTimer = 0;
  function announce(text: string): void {
    if (!status) return;
    status.textContent = text;
    status.classList.add('is-visible');
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => status.classList.remove('is-visible'), 1200);
  }

  let mode = readThemeMode();
  let palette = readPalette();

  function syncButton(): void {
    const paletteText = paletteLabel(palette);
    const label = `外观：Material 3，${paletteText}，${modeLabels[mode]}`;
    button!.setAttribute('aria-label', label);
    button!.dataset.tip = `${paletteText} · ${modeLabels[mode]}`;
  }

  syncChoices(pop, mode, palette);
  syncButton();

  let popOff: (() => void) | null = null;
  let instanceOff: (() => void) | null = null;

  function setInstanceOpen(open: boolean): void {
    if (!instanceButton || !instancePop) return;
    instancePop.hidden = !open;
    instanceButton.setAttribute('aria-expanded', String(open));
    if (open) {
      if (!instanceOff) {
        instanceOff = pushLayer({
          id: 'appearance-instance',
          contains: (target) => instanceButton.contains(target) || instancePop.contains(target),
          onDismiss: (reason) => {
            setInstanceOpen(false);
            if (reason === 'escape') instanceButton.focus();
          },
        });
      }
    } else {
      instanceOff?.();
      instanceOff = null;
    }
  }

  function setOpen(open: boolean): void {
    pop!.hidden = !open;
    button!.setAttribute('aria-expanded', String(open));
    if (open) {
      setInstanceOpen(false);
      if (!popOff) {
        popOff = pushLayer({
          id: 'appearance-pop',
          contains: (target) => button!.contains(target) || pop!.contains(target),
          onDismiss: (reason) => {
            setOpen(false);
            if (reason === 'escape') button!.focus();
          },
        });
      }
    } else {
      popOff?.();
      popOff = null;
    }
  }

  button.addEventListener('click', () => {
    setOpen(pop.hidden);
  });

  instanceButton?.addEventListener('click', () => {
    if (!instancePop) return;
    const next = instancePop.hidden;
    setOpen(false);
    setInstanceOpen(next);
  });

  pop.addEventListener('click', (event) => {
    const paletteOption = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-palette-opt]');
    if (paletteOption) {
      const next = paletteOption.dataset.paletteOpt ?? '';
      if (!isPalette(next)) return;
      palette = next;
      savePalette(palette);
      syncChoices(pop, mode, palette);
      announce(`色板：${paletteLabel(palette)}`);
      syncButton();
      return;
    }
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-theme-opt]');
    if (!target) return;
    const next = target.dataset.themeOpt ?? '';
    mode = isThemeMode(next) ? next : 'system';
    saveThemeMode(mode);
    syncChoices(pop, mode, palette);
    announce(`主题：${modeLabels[mode]}`);
    syncButton();
  });
}
