import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '../icons';

type MediaKind = 'image' | 'video' | 'audio';

interface MediaItem {
  src: string;
  name: string;
  kind: MediaKind;
  lastFocus: HTMLElement | null;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const STEP = 1.25;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function MediaViewer() {
  const [playlist, setPlaylist] = useState<MediaItem[] | null>(null);
  const [index, setIndex] = useState(0);
  const item = playlist && playlist.length > 0 ? playlist[index] ?? null : null;
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [fitScale, setFitScale] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [webFull, setWebFull] = useState(false);
  const closingRef = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const openGeneration = useRef(0);

  function canShowModal(): boolean {
    const dialog = dialogRef.current;
    return Boolean(dialog && typeof dialog.showModal === 'function');
  }

  function open(next: MediaItem, list?: MediaItem[], startIndex = 0): void {
    if (!canShowModal()) return;
    // 先把触发行/图片的焦点交还给 body，避免关闭时浏览器自动把焦点还原成
    // 一圈蓝色 focus ring；需要键盘恢复时由 close(true) 自己 focus。
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    openGeneration.current += 1;
    closingRef.current = false;
    drag.current = null;
    dialogRef.current?.classList.remove('is-closing');
    panelRef.current?.classList.remove('is-closing');
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    const entries = list && list.length > 0 ? list : [next];
    setPlaylist(entries);
    setIndex(Math.min(Math.max(0, startIndex), entries.length - 1));
  }

  function go(delta: number): void {
    if (!playlist || playlist.length < 2) return;
    const next = index + delta;
    if (next < 0 || next >= playlist.length) return;
    const media = dialogRef.current?.querySelectorAll<HTMLMediaElement>('.media-video, .media-audio');
    media?.forEach((element) => {
      element.pause();
      try { element.currentTime = 0; } catch { /* metadata not ready */ }
    });
    drag.current = null;
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setIndex(next);
  }

  function finishClose(restoreFocus: boolean, generation: number): void {
    if (generation !== openGeneration.current) return;
    const dialog = dialogRef.current;
    const focus = item?.lastFocus;
    closingRef.current = false;
    drag.current = null;
    dialogRef.current?.classList.remove('is-closing');
    panelRef.current?.classList.remove('is-closing');
    setPlaylist(null);
    setIndex(0);
    setWebFull(false);
    // 收尾前把焦点从工具栏按钮上移走，避免关闭后空格误触刚点过的按钮。
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (dialog && typeof dialog.close === 'function') dialog.close();
    if (restoreFocus) focus?.focus?.();
  }

  function close(restoreFocus = false): void {
    if (closingRef.current) return;
    closingRef.current = true;
    drag.current = null;
    const generation = openGeneration.current;
    const dialog = dialogRef.current;
    const panel = panelRef.current;
    // 关闭时直接改 DOM class，不走 Preact state，避免在动画第一帧重渲染整棵
    // 预览树造成掉帧；按钮点击的焦点也在开始动画前移走。
    if (document.activeElement instanceof HTMLElement && dialog?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    dialog?.classList.add('is-closing');
    panel?.classList.add('is-closing');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!dialog || !dialog.open || reduce || typeof dialog.animate !== 'function') {
      finishClose(restoreFocus, generation);
      return;
    }
    let done = false;
    let fallback = 0;
    const finish = (): void => {
      if (done) return;
      done = true;
      window.clearTimeout(fallback);
      finishClose(restoreFocus, generation);
    };
    // dialog 与 ::backdrop 同步淡出：只淡出内容层会留下半透明面板到最后一起
    // 消失，看起来像卡一下；backdrop-filter 的延迟合成只在入场淡入时出现，
    // 收场同步淡出不会闪。
    const animation = dialog.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'scale(.97)' },
      ],
      { duration: 140, easing: 'cubic-bezier(.4, 0, 1, 1)' },
    );
    // 动画被系统降频/暂停时也要收尾，避免 dialog 卡在 is-closing。
    fallback = window.setTimeout(finish, 200);
    animation.finished.then(finish).catch(finish);
  }

  function measureFit(): number {
    const stage = stageRef.current;
    const image = imageRef.current;
    if (!stage || !image || !image.naturalWidth || !image.naturalHeight) return 1;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return 1;
    return clamp(Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight, 1), MIN_SCALE, MAX_SCALE);
  }

  function reset(): void {
    const fit = measureFit();
    setFitScale(fit);
    setScale(fit);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  }

  function zoom(factor: number, anchor?: { x: number; y: number }): void {
    setScale((current) => {
      const next = clamp(current * factor, MIN_SCALE, MAX_SCALE);
      if (next === current) return current;
      const stage = stageRef.current;
      if (anchor && stage) {
        const rect = stage.getBoundingClientRect();
        const px = anchor.x - rect.left - rect.width / 2;
        const py = anchor.y - rect.top - rect.height / 2;
        const ratio = next / current;
        setOffset((currentOffset) => ({
          x: px - (px - currentOffset.x) * ratio,
          y: py - (py - currentOffset.y) * ratio,
        }));
      }
      return next;
    });
  }

  function rotate(): void {
    setRotation((current) => (current + 90) % 360);
    setOffset({ x: 0, y: 0 });
  }

  async function toggleFullscreen(): Promise<void> {
    const panel = panelRef.current;
    if (!panel) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await panel.requestFullscreen();
    } catch {
      // 全屏可能被浏览器或策略拒绝，保持当前状态即可。
    }
  }

  useEffect(() => {
    function onClick(event: MouseEvent): void {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      if (!target) return;

      const row = target.closest<HTMLElement>('.dir-row[data-media]');
      if (row) {
        if (target.closest('.dl, .row-more, .more-panel, .more-btn')) return;
        if (!canShowModal()) return;
        event.preventDefault();
        const kind = row.dataset.media as MediaKind | undefined;
        const src = row.dataset.mediaSrc;
        if (!kind || !src) return;
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.dir-row[data-media]'));
        const entries: MediaItem[] = [];
        let startIndex = 0;
        for (const candidate of rows) {
          const candidateKind = candidate.dataset.media as MediaKind | undefined;
          const candidateSrc = candidate.dataset.mediaSrc;
          if (!candidateKind || !candidateSrc) continue;
          if (candidate === row) startIndex = entries.length;
          entries.push({
            src: candidateSrc,
            name: candidate.dataset.mediaName || candidate.dataset.file || '',
            kind: candidateKind,
            lastFocus: candidate.querySelector<HTMLElement>('.nm') ?? candidate,
          });
        }
        if (entries.length === 0) return;
        open(entries[startIndex], entries, startIndex);
        return;
      }

      const anchor = target.closest<HTMLAnchorElement>('a.zoom');
      if (anchor) {
        if (!canShowModal()) return;
        event.preventDefault();
        const image = anchor.querySelector('img');
        open({
          src: anchor.getAttribute('href') || '',
          name: image?.alt || anchor.getAttribute('href') || '',
          kind: 'image',
          lastFocus: anchor,
        });
        return;
      }

      const image = target.closest<HTMLImageElement>('.markdown-body img');
      if (image && !image.closest('a')) {
        if (!canShowModal()) return;
        event.preventDefault();
        open({
          src: image.currentSrc || image.src,
          name: image.alt || '',
          kind: 'image',
          lastFocus: image,
        });
      }
    }
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (item) {
      if (!dialog.open) {
        if (typeof dialog.showModal !== 'function') {
          setPlaylist(null);
          return;
        }
        dialog.showModal();
        if (
          typeof dialog.animate === 'function' &&
          !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
          // 只对 dialog 做位移/缩放，透明淡入交给内容层：
          // 给带 backdrop-filter 的祖先做 opacity 动画会让 Chrome 推迟合成，
          // 现象就是动画结束后才“加载”模糊。
          dialog.animate(
            [
              { transform: 'translateY(10px) scale(.985)' },
              { transform: 'none' },
            ],
            { duration: 220, easing: 'cubic-bezier(.2, .8, .3, 1)' },
          );
          innerRef.current?.animate(
            [
              { opacity: 0 },
              { opacity: 1 },
            ],
            { duration: 180, easing: 'cubic-bezier(.2, .8, .3, 1)' },
          );
        }
      }
      dialog.focus();
      if (item.kind === 'image') {
        // 对话框 display:none 期间图片可能已经完成加载，此时 stage 尺寸为 0，
        // onLoad 的 fit 计算会退化成 1；showModal 之后下一帧重新测量。
        window.requestAnimationFrame(() => reset());
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [item]);

  useEffect(() => {
    if (item?.kind !== 'image') return;
    const frame = window.requestAnimationFrame(() => reset());
    return () => window.cancelAnimationFrame(frame);
  }, [webFull, fullscreen]);

  useEffect(() => {
    function onFullscreen(): void {
      setFullscreen(document.fullscreenElement === panelRef.current);
    }
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (!item || !dialogRef.current?.open) return;
      // Escape is owned by the native dialog `cancel` event so it always runs
      // the close animation and restores focus; keep only media keys here.
      if ((event.key === 'PageUp' || event.key === 'PageDown') && playlist && playlist.length > 1) {
        event.preventDefault();
        if (!event.repeat) go(event.key === 'PageUp' ? -1 : 1);
        return;
      }
      if (event.key === ' ' && item.kind !== 'image') {
        // 工具栏按钮和表单控件优先：空格应激活获得焦点的按钮（关闭/全屏等）。
        const target = event.target as Element | null;
        if (
          target?.closest(
            'button, a, input, select, textarea, [role="button"], [contenteditable="true"]',
          )
        ) {
          return;
        }
        // 空格作用于音视频本身：切换播放/暂停，不让页面或焦点按钮截走。
        const media = dialogRef.current?.querySelector<HTMLMediaElement>('.media-video, .media-audio');
        if (!media) return;
        // 媒体元素自身获得焦点时（用户点过画面/控件），原生控件已经处理空格，
        // 这里再切一次就会暂停又播放；直接交给原生。
        if (event.target === media || (event.target instanceof Node && media.contains(event.target))) return;
        event.preventDefault();
        if (event.repeat) return;
        if (media.paused) {
          if (media.ended) media.currentTime = 0;
          void media.play().catch(() => {});
        } else {
          media.pause();
        }
        return;
      }
      if (item.kind !== 'image') return;
      if (event.key === ' ' && event.target === dialogRef.current) {
        // 图片预览里空格不做任何动作，也不让页面在弹层背后滚动。
        event.preventDefault();
        return;
      }
      const step = event.shiftKey ? 60 : 20;
      switch (event.key) {
        case '+':
        case '=':
          event.preventDefault();
          zoom(STEP);
          break;
        case '-':
        case '_':
          event.preventDefault();
          zoom(1 / STEP);
          break;
        case '0':
          event.preventDefault();
          reset();
          break;
        case '1':
          event.preventDefault();
          setScale(1);
          setOffset({ x: 0, y: 0 });
          break;
        case 'r':
        case 'R':
          event.preventDefault();
          rotate();
          break;
        case 'f':
        case 'F':
          event.preventDefault();
          void toggleFullscreen();
          break;
        case 'w':
        case 'W':
          event.preventDefault();
          setWebFull((current) => !current);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          setOffset((current) => ({ ...current, x: current.x + step }));
          break;
        case 'ArrowRight':
          event.preventDefault();
          setOffset((current) => ({ ...current, x: current.x - step }));
          break;
        case 'ArrowUp':
          event.preventDefault();
          setOffset((current) => ({ ...current, y: current.y + step }));
          break;
        case 'ArrowDown':
          event.preventDefault();
          setOffset((current) => ({ ...current, y: current.y - step }));
          break;
        default:
          break;
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [item, playlist, index]);

  useEffect(() => {
    function onResize(): void {
      if (item?.kind === 'image') reset();
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [item]);

  function onWheel(event: WheelEvent): void {
    if (!item || item.kind !== 'image') return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0015);
    zoom(factor, { x: event.clientX, y: event.clientY });
  }

  function onPointerDown(event: PointerEvent): void {
    if (!item || item.kind !== 'image' || event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, tx: offset.x, ty: offset.y };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: PointerEvent): void {
    const state = drag.current;
    if (!state) return;
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
      drag.current = null;
      return;
    }
    setOffset({ x: state.tx + event.clientX - state.x, y: state.ty + event.clientY - state.y });
  }

  function onPointerUp(): void {
    drag.current = null;
  }

  function onBackdrop(event: MouseEvent): void {
    if (event.target === dialogRef.current) close(false);
  }

  function keepDialogFocus(event: MouseEvent): void {
    // 鼠标/触控点工具栏按钮不抢焦点：否则关闭后按空格会再次触发刚才点过的按钮。
    if (event.button === 0) event.preventDefault();
  }

  const percent = Math.round(scale * 100);

  return (
    <dialog
      ref={dialogRef}
      class={`media-viewer${webFull ? ' is-web-full' : ''}`}
      aria-label={item ? `预览 ${item.name}` : '媒体预览'}
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        close(true);
      }}
      onClick={onBackdrop}
    >
      {item ? (
        <div class="media-panel" ref={panelRef}>
          <div class="media-inner" ref={innerRef}>
          <div class={`media-toolbar${playlist && playlist.length > 1 ? ' has-nav' : ''}`}>
            <span class="media-name" title={item.name}>{item.name}</span>
            {playlist && playlist.length > 1 ? (
              <div class="media-nav">
                <button
                  type="button"
                  class="media-btn"
                  aria-label="上一个媒体"
                  data-media="prev"
                  disabled={index === 0}
                  onClick={() => go(-1)}
                >
                  <Icon name="chevron-left" />
                </button>
                <span class="media-count" aria-live="polite">{index + 1} / {playlist.length}</span>
                <button
                  type="button"
                  class="media-btn"
                  aria-label="下一个媒体"
                  data-media="next"
                  disabled={index === playlist.length - 1}
                  onClick={() => go(1)}
                >
                  <Icon name="chevron-right" />
                </button>
              </div>
            ) : null}
            <div class="media-actions" onMouseDown={keepDialogFocus}>
              {item.kind === 'image' ? (
                <>
                  <button type="button" class="media-btn" aria-label="缩小" data-media="out" onClick={() => zoom(1 / STEP)}>
                    <Icon name="minus" />
                  </button>
                  <span class="media-scale" aria-live="polite">{percent}%</span>
                  <button type="button" class="media-btn" aria-label="放大" data-media="in" onClick={() => zoom(STEP)}>
                    <Icon name="plus" />
                  </button>
                  <button type="button" class="media-btn" aria-label="适应窗口" data-media="fit" onClick={reset}>
                    <Icon name="fit" />
                  </button>
                  <button
                    type="button"
                    class="media-btn"
                    aria-label="原始大小"
                    data-media="actual"
                    onClick={() => {
                      setScale(1);
                      setOffset({ x: 0, y: 0 });
                    }}
                  >
                    1:1
                  </button>
                  <button type="button" class="media-btn" aria-label="旋转" data-media="rotate" onClick={rotate}>
                    <Icon name="rotate-cw" />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                class="media-btn"
                aria-label={webFull ? '退出网页全屏' : '网页全屏'}
                aria-pressed={webFull ? 'true' : 'false'}
                data-media="webfull"
                onClick={() => setWebFull((current) => !current)}
              >
                <Icon name="fit" />
              </button>
              <button
                type="button"
                class="media-btn"
                aria-label={fullscreen ? '退出全屏' : '全屏'}
                data-media="fullscreen"
                onClick={() => void toggleFullscreen()}
              >
                <Icon name="expand" />
              </button>
              <button type="button" class="media-btn" aria-label="关闭" data-media="close" onClick={() => close(false)}>
                <Icon name="x" />
              </button>
            </div>
          </div>
          <div
            class={`media-stage media-kind-${item.kind}`}
            ref={stageRef}
            onWheel={onWheel}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDblClick={() => {
              if (item.kind !== 'image') return;
              setScale((current) => (Math.abs(current - 1) < 0.01 ? fitScale : 1));
              setOffset({ x: 0, y: 0 });
            }}
          >
            {item.kind === 'image' ? (
              <img
                key={item.src}
                ref={imageRef}
                class="media-image"
                src={item.src}
                alt={item.name}
                draggable={false}
                onLoad={reset}
                style={{
                  transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotation}deg)`,
                }}
              />
            ) : item.kind === 'video' ? (
              <video class="media-video" src={item.src} controls playsinline preload="metadata" onLoadedMetadata={() => undefined} />
            ) : (
              <div class="media-audio-card">
                <Icon name="audio" />
                <div class="media-audio-name">{item.name}</div>
                <audio class="media-audio" src={item.src} controls preload="metadata" />
              </div>
            )}
          </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

export function mountMedia(): void {
  const host = document.createElement('div');
  host.className = 'media-viewer-host';
  document.body.appendChild(host);
  render(<MediaViewer />, host);
}
