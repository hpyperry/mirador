// 主题 / 色板 manifest 的客户端入口：与 src/theme.rs 读取同一个 theme.json。
// 色板清单、标签、默认值与 storage key 只在这里（以及同一 JSON）维护。
import manifest from '../../theme.json';
import { readPref, savePref } from './utils';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface PaletteChoice {
  id: string;
  label: string;
}

export const PALETTES: readonly PaletteChoice[] = manifest.palettes;
export const THEME_MODES: readonly ThemeMode[] = manifest.modes as ThemeMode[];
export const DEFAULT_PALETTE: string = manifest.defaultPalette;
export const DEFAULT_MODE: ThemeMode = manifest.defaultMode as ThemeMode;
const THEME_KEY: string = manifest.storage.theme;
const PALETTE_KEY: string = manifest.storage.palette;

export function isPalette(value: string | null | undefined): value is string {
  return typeof value === 'string' && PALETTES.some((palette) => palette.id === value);
}

export function paletteLabel(id: string): string {
  return PALETTES.find((palette) => palette.id === id)?.label ?? id;
}

export function isThemeMode(value: string | null | undefined): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value);
}

export function readThemeMode(): ThemeMode {
  const value = readPref(THEME_KEY, DEFAULT_MODE);
  return isThemeMode(value) ? value : DEFAULT_MODE;
}

export function readPalette(): string {
  const value = readPref(PALETTE_KEY, DEFAULT_PALETTE);
  return isPalette(value) ? value : DEFAULT_PALETTE;
}

export function saveThemeMode(mode: ThemeMode): void {
  savePref(THEME_KEY, mode);
}

export function savePalette(palette: string): void {
  savePref(PALETTE_KEY, isPalette(palette) ? palette : DEFAULT_PALETTE);
}

export function applyThemeMode(mode: ThemeMode): void {
  const root = document.documentElement;
  root.dataset.themeMode = mode;
  if (mode === 'system') delete root.dataset.theme;
  else root.dataset.theme = mode;
}

export function applyPalette(palette: string): string {
  const next = isPalette(palette) ? palette : DEFAULT_PALETTE;
  document.documentElement.dataset.palette = next;
  return next;
}

export function resolvedTheme(): 'light' | 'dark' {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolvedPalette(): string {
  const value = document.documentElement.dataset.palette;
  return isPalette(value) ? value : DEFAULT_PALETTE;
}
