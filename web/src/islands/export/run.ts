import { buildStandaloneHtml, exportIssuesMessage, confirmPartialExport, safeName, flashDone, download, Progress, renderPng, createExportMenu } from '../export';
import { readExportMaxBytes, readExportMaxPages, readExportMaxDepth } from './embed';
import { showToast } from '../../utils';
import { resolvedPalette, resolvedTheme } from '../../theme';
import { showLoading, type LoadingHandle } from '../../ui/loading';

interface ExportProgress {
  begin: (label: string) => boolean;
  finish: () => void;
  update: Progress;
  start: (label: string) => void;
  end: () => void;
}

function createExportProgress(
  buttons: HTMLButtonElement[],
  onBegin?: () => void,
): ExportProgress {
  let busy = false;
  let progressHandle: LoadingHandle | null = null;

  const update: Progress = (value, label, options) => {
    if (!progressHandle) return;
    if (options?.indeterminate) {
      progressHandle.setMessage('正在导出…');
      progressHandle.setDetail(label);
      progressHandle.setProgress({ indeterminate: true, label: '导出进度' });
      return;
    }
    const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
    progressHandle.setMessage(`正在导出… ${pct}%`);
    progressHandle.setDetail(label);
    progressHandle.setProgress({ value, label: '导出进度' });
  };

  const start = (label: string): void => {
    if (!progressHandle) {
      progressHandle = showLoading({
        scene: 'export',
        message: '正在导出…',
        detail: label,
        dock: 'bottom',
        progress: { value: 0, label: '导出进度' },
      });
    }
    update(0, label);
    for (const button of buttons) button.disabled = true;
  };

  const end = (): void => {
    progressHandle?.close();
    progressHandle = null;
    for (const button of buttons) {
      if (!button.classList.contains('is-done')) button.disabled = false;
    }
  };

  const begin = (label: string): boolean => {
    if (busy) return false;
    onBegin?.();
    busy = true;
    start(label);
    return true;
  };

  const finish = (): void => {
    busy = false;
    end();
  };

  return { begin, finish, update, start, end };
}

/** Single-file HTML export: build, warn about omissions, then download. */
async function runSingleHtmlExport(
  name: string,
  options: { maxBytes: number; maxPages: number; maxDepth: number; followLinks: boolean },
  htmlButton: HTMLButtonElement | null,
  progress: ExportProgress,
): Promise<void> {
  const article = document.querySelector<HTMLElement>('.markdown-body');
  if (!article || !progress.begin('打包文件')) return;
  try {
    const result = await buildStandaloneHtml(
      article,
      name,
      options.maxBytes,
      options.maxPages,
      options.maxDepth,
      options.followLinks,
      progress.update,
    );
    const warning = exportIssuesMessage(
      result.issues,
      options.maxBytes,
      options.maxPages,
      options.maxDepth,
    );
    if (warning) {
      progress.end();
      for (const button of [htmlButton]) {
        if (button) button.disabled = true;
      }
      const confirmed = await confirmPartialExport(warning, htmlButton);
      if (!confirmed) return;
      progress.start('写入文件');
    }
    progress.update(0.94, '写入文件');
    download(new Blob([result.html], { type: 'text/html;charset=utf-8' }), `${safeName(name)}.html`);
    if (htmlButton) flashDone(htmlButton);
  } catch (error) {
    console.error('[mirador] export html failed', error);
    showToast('导出失败，请重试');
  } finally {
    progress.finish();
  }
}

/** Offline package export: prepare on the server, then download the zip. */
async function runOfflineExport(
  htmlButton: HTMLButtonElement | null,
  progress: ExportProgress,
): Promise<void> {
  const article = document.querySelector<HTMLElement>('.markdown-body');
  if (!article || !progress.begin('生成离线包')) return;
  try {
    const baseUrl = htmlButton?.dataset.exportOfflineUrl;
    if (!baseUrl) throw new Error('导出离线包失败，请重试');
    const prepare = new URL(baseUrl, location.href);
    prepare.searchParams.set('__mirador', 'offline');
    prepare.searchParams.set('prepare', '1');
    prepare.searchParams.set('theme', resolvedTheme());
    prepare.searchParams.set('palette', resolvedPalette());
    const openToken = htmlButton?.dataset.exportOfflineOpen;
    if (openToken) prepare.searchParams.set('open', openToken);
    progress.update(0, '生成离线包', { indeterminate: true });
    const response = await fetch(prepare.toString(), { credentials: 'same-origin' });
    const data = await response.json().catch(() => ({})) as {
      token?: unknown;
      name?: unknown;
      size?: unknown;
      error?: unknown;
    };
    if (!response.ok || typeof data.token !== 'string') {
      throw new Error(typeof data.error === 'string' ? data.error : '导出离线包失败，请重试');
    }
    const size = typeof data.size === 'number' ? data.size : 0;
    if (size > 1024 * 1024 * 1024) {
      const gb = (size / (1024 * 1024 * 1024)).toFixed(1);
      if (!window.confirm(`离线包约 ${gb} GB，是否继续导出？`)) return;
    }
    progress.update(0.9, '下载离线包');
    const target = new URL(baseUrl, location.href);
    target.searchParams.set('__mirador', 'offline');
    target.searchParams.set('token', data.token);
    const link = document.createElement('a');
    link.href = target.toString();
    link.download = typeof data.name === 'string' ? data.name : '';
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (htmlButton) flashDone(htmlButton);
  } catch (error) {
    console.error('[mirador] export offline failed', error);
    showToast(error instanceof Error ? error.message : '导出离线包失败，请重试');
  } finally {
    progress.finish();
  }
}

/** PNG export through the canvas renderer. */
function bindPngExport(
  pngButton: HTMLButtonElement | null,
  name: string,
  progress: ExportProgress,
): void {
  pngButton?.addEventListener('click', async () => {
    const article = document.querySelector<HTMLElement>('.markdown-body');
    if (!article || !progress.begin('准备导出')) return;
    try {
      await renderPng(article, name, progress.update);
      flashDone(pngButton!);
    } catch (error) {
      console.error('[mirador] export png failed', error);
      showToast(error instanceof Error && error.message === '文档过长'
        ? '文档太长，请改用导出 PDF'
        : '导出失败，请重试');
    } finally {
      progress.finish();
    }
  });
}

export function mountExport(): void {
  const pngButton = document.getElementById('export-png') as HTMLButtonElement | null;
  const pdfButton = document.getElementById('export-pdf') as HTMLButtonElement | null;
  const htmlButton = document.getElementById('export-html') as HTMLButtonElement | null;
  if (!pngButton && !pdfButton && !htmlButton) return;

  const name = pngButton?.dataset.exportName || document.title.replace(/ · mirador$/, '');
  const exportMaxBytes = readExportMaxBytes(htmlButton);
  const exportMaxPages = readExportMaxPages(htmlButton);
  const exportMaxDepth = readExportMaxDepth(htmlButton);
  const followExportLinks = htmlButton?.dataset.exportFollowLinks === '1';
  const downloadLink = document.querySelector<HTMLAnchorElement>(
    '.island-actions a.action[href*="?download=1"], .more-panel a.action[href*="?download=1"]',
  );
  const buttons = [pngButton, pdfButton, htmlButton].filter(Boolean) as HTMLButtonElement[];
  const exportMenu = htmlButton ? createExportMenu(htmlButton) : null;
  const progress = createExportProgress(buttons, () => exportMenu?.close());

  downloadLink?.addEventListener('click', (event) => {
    if (downloadLink.classList.contains('is-done')) {
      event.preventDefault();
      return;
    }
    flashDone(downloadLink);
  });

  pdfButton?.addEventListener('click', () => {
    // 交给浏览器打印：打印样式已隐藏顶栏、岛页头、面包屑与 TOC，只留正文。
    window.print();
  });

  if (htmlButton && exportMenu) {
    htmlButton.addEventListener('click', () => {
      if (exportMenu.isOpen()) exportMenu.close();
      else exportMenu.open();
    });
    exportMenu.single.addEventListener('click', () => {
      exportMenu.close(true);
      void runSingleHtmlExport(
        name,
        {
          maxBytes: exportMaxBytes,
          maxPages: exportMaxPages,
          maxDepth: exportMaxDepth,
          followLinks: followExportLinks,
        },
        htmlButton,
        progress,
      );
    });
    exportMenu.offline.addEventListener('click', () => {
      exportMenu.close(true);
      void runOfflineExport(htmlButton, progress);
    });
    window.addEventListener('resize', () => exportMenu.close());
    document.addEventListener('scroll', () => exportMenu.close(), true);
  }

  bindPngExport(pngButton, name, progress);
}

