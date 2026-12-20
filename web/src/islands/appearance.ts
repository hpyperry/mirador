import { readPref, savePref } from '../utils';

type ThemeMode = 'system' | 'light' | 'dark';
type Palette = 'fog' | 'moss' | 'tide' | 'clay' | 'dusk' | 'rose';

const palettes: Palette[] = ['fog', 'moss', 'tide', 'clay', 'dusk', 'rose'];
const paletteLabels: Record<Palette, string> = {
  fog: '雾蓝灰',
  moss: '苔绿',
  tide: '潮蓝',
  clay: '暖陶',
  dusk: '暮紫',
  rose: '玫灰',
};

const modes: ThemeMode[] = ['system', 'light', 'dark'];
const modeLabels: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

function readMode(): ThemeMode {
  const value = readPref('mirador-theme', 'system');
  return value === 'light' || value === 'dark' ? value : 'system';
}

function readPalette(): Palette {
  const value = readPref('mirador-palette', 'tide') as Palette;
  return palettes.includes(value) ? value : 'tide';
}

function applyPalette(palette: Palette, pop: HTMLElement): void {
  const root = document.documentElement;
  root.dataset.palette = palette;
  for (const option of Array.from(pop.querySelectorAll<HTMLElement>('[data-palette-opt]'))) {
    option.setAttribute('aria-checked', String(option.dataset.paletteOpt === palette));
  }
}

function applyMode(mode: ThemeMode, pop: HTMLElement): void {
  const root = document.documentElement;
  root.dataset.themeMode = mode;
  if (mode === 'system') delete root.dataset.theme;
  else root.dataset.theme = mode;
  for (const option of Array.from(pop.querySelectorAll<HTMLElement>('[data-theme-opt]'))) {
    option.setAttribute('aria-checked', String(option.dataset.themeOpt === mode));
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

  let mode = readMode();
  let palette = readPalette();

  function syncButton(): void {
    const label = `外观：Material 3，${paletteLabels[palette]}，${modeLabels[mode]}`;
    button!.setAttribute('aria-label', label);
    button!.dataset.tip = `${paletteLabels[palette]} · ${modeLabels[mode]}`;
  }

  applyMode(mode, pop);
  applyPalette(palette, pop);
  syncButton();

  function setInstanceOpen(open: boolean): void {
    if (!instanceButton || !instancePop) return;
    instancePop.hidden = !open;
    instanceButton.setAttribute('aria-expanded', String(open));
  }

  function setOpen(open: boolean): void {
    pop!.hidden = !open;
    button!.setAttribute('aria-expanded', String(open));
    if (open) setInstanceOpen(false);
  }

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    setOpen(pop.hidden);
  });

  instanceButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!instancePop) return;
    const next = instancePop.hidden;
    setOpen(false);
    setInstanceOpen(next);
  });

  pop.addEventListener('click', (event) => {
    const paletteOption = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-palette-opt]');
    if (paletteOption) {
      event.stopPropagation();
      const next = paletteOption.dataset.paletteOpt as Palette;
      if (!palettes.includes(next)) return;
      palette = next;
      savePref('mirador-palette', palette);
      applyPalette(palette, pop);
      announce(`色板：${paletteLabels[palette]}`);
      syncButton();
      return;
    }
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-theme-opt]');
    if (!target) return;
    event.stopPropagation();
    mode =
      target.dataset.themeOpt === 'light' || target.dataset.themeOpt === 'dark'
        ? target.dataset.themeOpt
        : 'system';
    savePref('mirador-theme', mode);
    applyMode(mode, pop);
    announce(`主题：${modeLabels[mode]}`);
    syncButton();
  });

  document.addEventListener('click', (event) => {
    const target = event.target as Node;
    if (!pop.hidden && !pop.contains(target) && !button.contains(target)) {
      setOpen(false);
    }
    if (
      instancePop &&
      instanceButton &&
      !instancePop.hidden &&
      !instancePop.contains(target) &&
      !instanceButton.contains(target)
    ) {
      setInstanceOpen(false);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!pop.hidden) {
      setOpen(false);
      button.focus();
    } else if (instancePop && instanceButton && !instancePop.hidden) {
      setInstanceOpen(false);
      instanceButton.focus();
    }
  });
}
