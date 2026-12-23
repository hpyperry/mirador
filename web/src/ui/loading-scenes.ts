/**
 * Inline SVG scenes for the unified loading card.
 *
 * Only operations with a dedicated, recognisable scene get one: archive
 * extraction, source formatting, search, preview navigation and export.
 * Everything else (directory navigation, folder zip preparation, settings and
 * other same-origin submits) uses the restrained `generic` fallback. The
 * `error` stage swaps in a static icon instead of a scene.
 *
 * Every scene is a 48×48 inline SVG bundled with the JS entry: no network
 * request, canvas, bitmap or rAF loop. The base styling in app.css is already
 * a readable static frame; keyframes only animate `transform` / `opacity`, so
 * `prefers-reduced-motion: reduce` can drop the animation and keep the frame.
 */
export type LoadingScene = 'extract' | 'format' | 'search' | 'preview' | 'export' | 'generic';

export const LOADING_SCENES: readonly LoadingScene[] = [
  'extract',
  'format',
  'search',
  'preview',
  'export',
  'generic',
];

export const LOADING_ERROR_ICON =
  '<span class="icon material-symbols-rounded" data-icon="error" aria-hidden="true"></span>';

const SCENES: Record<LoadingScene, string> = {
  // Archive extraction: a document is pulled out of the archive box.
  extract: `
    <svg class="scene sc-extract" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <ellipse cx="24" cy="42" rx="14" ry="1.8" fill="var(--md-sys-color-primary)" opacity=".16"/>
      <rect x="10" y="22" width="28" height="19" rx="4.5" fill="var(--md-sys-color-primary)"/>
      <g class="ex-item">
        <rect x="16.5" y="13.5" width="15" height="16" rx="2.6" fill="var(--md-sys-color-surface-container-lowest)"/>
        <rect x="19.5" y="17.5" width="9" height="2" rx="1" fill="var(--md-sys-color-primary)"/>
        <rect x="19.5" y="21.5" width="6.5" height="2" rx="1" fill="var(--md-sys-color-primary)" opacity=".55"/>
        <rect x="19.5" y="25.5" width="8" height="2" rx="1" fill="var(--md-sys-color-primary)" opacity=".55"/>
      </g>
      <path d="M10 28.6 Q10 24.4 14.2 24.4 H33.8 Q38 24.4 38 28.6 V36.4 Q38 41 33.4 41 H14.6 Q10 41 10 36.4 Z" fill="var(--md-sys-color-primary)"/>
      <rect x="13.5" y="26.2" width="9" height="1.8" rx=".9" fill="var(--md-sys-color-on-primary)" opacity=".22"/>
      <g fill="var(--md-sys-color-on-primary)" opacity=".66">
        <rect class="ex-tooth ex-tooth-1" x="23.2" y="29.6" width="1.6" height="2.4" rx=".8"/>
        <rect class="ex-tooth ex-tooth-2" x="23.2" y="33.2" width="1.6" height="2.4" rx=".8"/>
        <rect class="ex-tooth ex-tooth-3" x="23.2" y="36.8" width="1.6" height="2.4" rx=".8"/>
      </g>
      <g class="ex-spark" fill="var(--md-sys-color-primary)">
        <circle cx="36.6" cy="11.4" r="1.5"/>
        <circle cx="31.4" cy="7.6" r="1"/>
      </g>
    </svg>`,

  // Formatting: misaligned code lines settle onto the indent guides.
  format: `
    <svg class="scene sc-format" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <g stroke="var(--md-sys-color-tertiary)" stroke-width="1.3" stroke-linecap="round" opacity=".28">
        <line x1="11.6" y1="11" x2="11.6" y2="38"/>
        <line x1="17.6" y1="17" x2="17.6" y2="38" stroke-dasharray="1.6 2.4"/>
      </g>
      <g class="fm-line fm-1"><rect x="11.6" y="12.4" width="21" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)"/></g>
      <g class="fm-line fm-2"><rect x="17.6" y="18.8" width="17" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)" opacity=".82"/></g>
      <g class="fm-line fm-3"><rect x="17.6" y="25.2" width="23" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)" opacity=".82"/></g>
      <g class="fm-line fm-4"><rect x="17.6" y="31.6" width="14" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)" opacity=".82"/></g>
      <g class="fm-check">
        <circle cx="38" cy="11.6" r="6.4" fill="var(--md-sys-color-primary)"/>
        <path d="M35.1 11.7 l2 2 l3.7 -4" fill="none" stroke="var(--md-sys-color-on-primary)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      <g class="fm-glint" stroke="var(--md-sys-color-tertiary)" stroke-width="1.4" stroke-linecap="round">
        <line x1="8.4" y1="18.8" x2="8.4" y2="22.4"/>
      </g>
    </svg>`,

  // Search: the lens sweeps across lines and reveals highlighted matches.
  search: `
    <svg class="scene sc-search" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <g fill="var(--md-sys-color-on-primary-container)" opacity=".34">
        <rect x="7.6" y="13" width="27" height="3.2" rx="1.6"/>
        <rect x="7.6" y="21" width="22" height="3.2" rx="1.6"/>
        <rect x="7.6" y="29" width="25" height="3.2" rx="1.6"/>
      </g>
      <g fill="var(--md-sys-color-primary)">
        <rect class="se-hit se-hit-1" x="9.4" y="11.8" width="10.6" height="5.6" rx="2.8" opacity=".82"/>
        <rect class="se-hit se-hit-2" x="19" y="19.8" width="8.4" height="5.6" rx="2.8" opacity=".62"/>
      </g>
      <g class="se-lens">
        <circle cx="24.6" cy="24.6" r="6.4" fill="var(--md-sys-color-surface-container-lowest)" fill-opacity=".42" stroke="var(--md-sys-color-primary)" stroke-width="2.2"/>
        <line x1="29.4" y1="29.4" x2="35" y2="35" stroke="var(--md-sys-color-primary)" stroke-width="2.8" stroke-linecap="round"/>
        <path d="M21 22.2 a4.4 4.4 0 0 1 2.4 -1.8" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="1.3" stroke-linecap="round" opacity=".5"/>
      </g>
      <g class="se-spark" fill="var(--md-sys-color-primary)">
        <circle cx="39.2" cy="12.2" r="1.9"/>
        <circle cx="42.6" cy="17.4" r="1"/>
      </g>
    </svg>`,

  // Preview navigation: the front sheet of a stack lifts up to reveal the page.
  preview: `
    <svg class="scene sc-preview" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <g class="pv-back">
        <rect x="16" y="10.5" width="20" height="27" rx="3.4" fill="var(--md-sys-color-primary)" opacity=".2"/>
      </g>
      <g class="pv-page">
        <rect x="12.5" y="7.5" width="22" height="30" rx="3.4" fill="var(--md-sys-color-surface-container-lowest)" stroke="var(--md-sys-color-primary)" stroke-width="1.5"/>
        <rect x="16.6" y="12.6" width="10.4" height="2.8" rx="1.4" fill="var(--md-sys-color-primary)"/>
        <g fill="var(--md-sys-color-primary)" opacity=".48">
          <rect x="16.6" y="19" width="13.6" height="2" rx="1"/>
          <rect x="16.6" y="23.2" width="11.4" height="2" rx="1"/>
          <rect x="16.6" y="27.4" width="12.4" height="2" rx="1"/>
          <rect x="16.6" y="31.6" width="8.2" height="2" rx="1"/>
        </g>
      </g>
      <g class="pv-corner"><path d="M29 7.5 L34.5 7.5 L34.5 13 Z" fill="var(--md-sys-color-primary)" opacity=".3"/></g>
      <g class="pv-spark" fill="var(--md-sys-color-primary)">
        <circle cx="38" cy="9.4" r="1.7"/>
        <circle cx="40.6" cy="15.2" r="1"/>
      </g>
    </svg>`,

  // Export: the document slides into the tray while the progress bar runs.
  export: `
    <svg class="scene sc-export" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <g class="ex-doc">
        <rect x="12.4" y="5.6" width="19" height="24.6" rx="3" fill="var(--md-sys-color-surface-container-lowest)" stroke="var(--md-sys-color-primary)" stroke-width="1.5"/>
        <rect x="16.4" y="10.4" width="9.6" height="2.6" rx="1.3" fill="var(--md-sys-color-primary)"/>
        <rect x="16.4" y="15.6" width="11" height="1.8" rx=".9" fill="var(--md-sys-color-primary)" opacity=".5"/>
        <rect x="16.4" y="19.4" width="8" height="1.8" rx=".9" fill="var(--md-sys-color-primary)" opacity=".5"/>
        <rect x="16.4" y="23.2" width="9.6" height="1.8" rx=".9" fill="var(--md-sys-color-primary)" opacity=".5"/>
      </g>
      <g class="ex-arrow" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M37.4 12 v13.6"/>
        <path d="M33.8 22 l3.6 3.8 l3.6 -3.8"/>
      </g>
      <g class="ex-tray">
        <path d="M10.6 31.6 h26.8 v5.8 a3.2 3.2 0 0 1 -3.2 3.2 H13.8 a3.2 3.2 0 0 1 -3.2 -3.2 z" fill="var(--md-sys-color-primary)"/>
        <rect x="12.2" y="31.6" width="23.6" height="2.2" rx="1.1" fill="var(--md-sys-color-on-primary)" opacity=".26"/>
        <path d="M20.2 36.2 l3.8 3.2 l3.8 -3.2" fill="none" stroke="var(--md-sys-color-on-primary)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      <g class="ex-spark" fill="var(--md-sys-color-primary)">
        <circle cx="40.4" cy="6.6" r="1.5"/>
      </g>
    </svg>`,

  // Fallback for directory navigation, folder zip and other plain waits.
  generic: `
    <svg class="scene sc-generic" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <g fill="var(--md-sys-color-primary)">
        <circle class="gn-dot gn-dot-1" cx="15" cy="24" r="3"/>
        <circle class="gn-dot gn-dot-2" cx="24" cy="24" r="3"/>
        <circle class="gn-dot gn-dot-3" cx="33" cy="24" r="3"/>
      </g>
    </svg>`,
};

export function loadingSceneSvg(scene: LoadingScene): string {
  return SCENES[scene] ?? SCENES.generic;
}

export function isLoadingScene(value: string | null | undefined): value is LoadingScene {
  return value != null && (LOADING_SCENES as readonly string[]).includes(value);
}
