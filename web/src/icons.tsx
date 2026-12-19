import type { JSX } from 'preact';

type IconName =
  | 'list'
  | 'toc'
  | 'chevrons-right'
  | 'chevron-right'
  | 'chevron-left'
  | 'copy'
  | 'check'
  | 'x'
  | 'code'
  | 'folder'
  | 'file'
  | 'file-text'
  | 'image'
  | 'rotate-cw'
  | 'plus'
  | 'minus'
  | 'fit'
  | 'expand'
  | 'audio';

const symbols: Record<IconName, string> = {
  list: 'list',
  toc: 'toc',
  'chevrons-right': 'keyboard_double_arrow_right',
  'chevron-right': 'chevron_right',
  'chevron-left': 'chevron_left',
  copy: 'content_copy',
  check: 'check',
  x: 'close',
  code: 'code',
  folder: 'folder',
  file: 'draft',
  'file-text': 'description',
  image: 'image',
  'rotate-cw': 'refresh',
  plus: 'add',
  minus: 'remove',
  fit: 'fit_screen',
  expand: 'fullscreen',
  audio: 'music_note',
};

export function Icon({ name, class: className }: { name: IconName; class?: string }): JSX.Element {
  const classes = className ? `icon material-symbols-rounded ${className}` : 'icon material-symbols-rounded';
  return <span class={classes} data-icon={symbols[name]} aria-hidden="true" />;
}
