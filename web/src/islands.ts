import type { IslandDefinition } from './types';
import { mountAppearance } from './islands/appearance';
import { mountNav } from './islands/nav';
import { mountSearch } from './islands/search';
import { mountMore } from './islands/more';
import { mountDirRows } from './islands/dirrows';
import { mountFileTools } from './islands/filetools';
import { mountDirZip } from './islands/dirzip';
import { mountIslandHead } from './islands/islandhead';
import { mountBackToTop } from './islands/totop';
import { mountToc } from './islands/toc';
import { mountLineTarget } from './islands/linetarget';
import { mountMarkdownCode } from './islands/code';
import { mountMedia } from './islands/media';
import { mountSource } from './islands/source';
import { mountMinimap } from './islands/minimap';
import { mountCardScrollbar } from './islands/cardscroll';
import { mountExport } from './islands/export';
import { mountSettings } from './islands/settings';
import { mountArchiveUnlock } from './islands/archive';

export const islands: Record<string, IslandDefinition> = {
  appearance: {
    name: 'appearance',
    when: 'immediate',
    root: () => document.getElementById('appearance-toggle'),
    mount: mountAppearance,
  },
  nav: {
    name: 'nav',
    when: 'immediate',
    root: () => document.getElementById('nav-toggle'),
    mount: mountNav,
  },
  search: {
    name: 'search',
    when: 'immediate',
    root: () => document.querySelector('.search-wrap'),
    mount: mountSearch,
  },
  islandhead: {
    name: 'islandhead',
    when: 'immediate',
    root: () => document.querySelector('.island-head'),
    mount: mountIslandHead,
  },
  filetools: {
    name: 'filetools',
    when: 'immediate',
    root: () => document.querySelector('.island-head'),
    mount: mountFileTools,
  },
  dirzip: {
    name: 'dirzip',
    when: 'immediate',
    root: () => document.querySelector('a[data-zip]'),
    mount: mountDirZip,
  },
  dirrows: {
    name: 'dirrows',
    when: 'immediate',
    root: () => document.querySelector('.dir-row'),
    mount: mountDirRows,
  },
  more: {
    name: 'more',
    when: 'immediate',
    root: () => document.querySelector('.more-menu'),
    mount: mountMore,
  },
  totop: {
    name: 'totop',
    when: 'immediate',
    root: () => (document.body.hasAttribute('data-totop') ? document.body : null),
    mount: mountBackToTop,
  },
  toc: {
    name: 'toc',
    when: 'immediate',
    root: () => document.getElementById('toc-rail'),
    mount: mountToc,
  },
  linetarget: {
    name: 'linetarget',
    when: 'idle',
    root: () => document.querySelector('.markdown-body'),
    mount: mountLineTarget,
  },
  code: {
    name: 'code',
    when: 'idle',
    root: () => document.querySelector('.markdown-body'),
    mount: mountMarkdownCode,
  },
  media: {
    name: 'media',
    when: 'idle',
    root: () => document.querySelector('.markdown-body') ?? document.querySelector('.dir-row[data-media]'),
    mount: mountMedia,
  },
  source: {
    name: 'source',
    when: 'visible',
    root: () => document.querySelector('.source-wrap'),
    mount: mountSource,
  },
  minimap: {
    name: 'minimap',
    when: 'immediate',
    root: () => document.querySelector('.source-wrap'),
    mount: mountMinimap,
  },
  scrollbar: {
    name: 'scrollbar',
    when: 'immediate',
    root: () => document.querySelector('.content-card'),
    mount: mountCardScrollbar,
  },
  archive: {
    name: 'archive',
    when: 'immediate',
    root: () => document.getElementById('archive-unlock-dialog'),
    mount: mountArchiveUnlock,
  },
  settings: {
    name: 'settings',
    when: 'immediate',
    root: () => document.getElementById('settings-page'),
    mount: mountSettings,
  },
  export: {
    name: 'export',
    when: 'idle',
    root: () => document.getElementById('export-png') ?? document.getElementById('export-html'),
    mount: mountExport,
  },
};
