import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../icons";
import {
  STEP,
  useFullscreen,
  useImageRefit,
  useMediaClose,
  useMediaDialog,
  useMediaGestures,
  useMediaKeys,
  useMediaOpeners,
  useMediaPlaylist,
  useMediaTransform,
} from "./media-hooks";
import type { MediaItem } from "./media-hooks";

function MediaImageControls({
  percent,
  onZoomOut,
  onZoomIn,
  onReset,
  onActual,
  onRotate,
}: {
  percent: number;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onReset: () => void;
  onActual: () => void;
  onRotate: () => void;
}) {
  return (
    <>
      <>
        <button
          type="button"
          class="media-btn"
          aria-label="缩小"
          data-media="out"
          onClick={onZoomOut}
        >
          <Icon name="minus" />
        </button>
        <span class="media-scale" aria-live="polite">
          {percent}%
        </span>
        <button
          type="button"
          class="media-btn"
          aria-label="放大"
          data-media="in"
          onClick={onZoomIn}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          class="media-btn"
          aria-label="适应窗口"
          data-media="fit"
          onClick={onReset}
        >
          <Icon name="fit" />
        </button>
        <button
          type="button"
          class="media-btn"
          aria-label="原始大小"
          data-media="actual"
          onClick={onActual}
        >
          1:1
        </button>
        <button
          type="button"
          class="media-btn"
          aria-label="旋转"
          data-media="rotate"
          onClick={onRotate}
        >
          <Icon name="rotate-cw" />
        </button>
      </>
    </>
  );
}

function MediaToolbar({
  item,
  playlist,
  index,
  percent,
  webFull,
  fullscreen,
  onPrev,
  onNext,
  onZoomOut,
  onZoomIn,
  onReset,
  onActual,
  onRotate,
  onWebFull,
  onFullscreen,
  onClose,
  onKeepFocus,
}: {
  item: MediaItem;
  playlist: MediaItem[] | null;
  index: number;
  percent: number;
  webFull: boolean;
  fullscreen: boolean;
  onPrev: () => void;
  onNext: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onReset: () => void;
  onActual: () => void;
  onRotate: () => void;
  onWebFull: () => void;
  onFullscreen: () => void;
  onClose: () => void;
  onKeepFocus: (event: MouseEvent) => void;
}) {
  const isImage = item.kind === "image";
  return (
    <div
      class={`media-toolbar${playlist && playlist.length > 1 ? " has-nav" : ""}`}
    >
      <span class="media-name" title={item.name}>
        {item.name}
      </span>
      {playlist && playlist.length > 1 ? (
        <div class="media-nav">
          <button
            type="button"
            class="media-btn"
            aria-label="上一个媒体"
            data-media="prev"
            disabled={index === 0}
            onClick={onPrev}
          >
            <Icon name="chevron-left" />
          </button>
          <span class="media-count" aria-live="polite">
            {index + 1} / {playlist.length}
          </span>
          <button
            type="button"
            class="media-btn"
            aria-label="下一个媒体"
            data-media="next"
            disabled={index === playlist.length - 1}
            onClick={onNext}
          >
            <Icon name="chevron-right" />
          </button>
        </div>
      ) : null}
      <div class="media-actions" onMouseDown={onKeepFocus}>
        {isImage ? (
          <MediaImageControls
            percent={percent}
            onZoomOut={onZoomOut}
            onZoomIn={onZoomIn}
            onReset={onReset}
            onActual={onActual}
            onRotate={onRotate}
          />
        ) : null}
        <button
          type="button"
          class="media-btn"
          aria-label={webFull ? "退出网页全屏" : "网页全屏"}
          aria-pressed={webFull ? "true" : "false"}
          data-media="webfull"
          onClick={onWebFull}
        >
          <Icon name="fit" />
        </button>
        <button
          type="button"
          class="media-btn"
          aria-label={fullscreen ? "退出全屏" : "全屏"}
          data-media="fullscreen"
          onClick={onFullscreen}
        >
          <Icon name="expand" />
        </button>
        <button
          type="button"
          class="media-btn"
          aria-label="关闭"
          data-media="close"
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </div>
    </div>
  );
}

function MediaStage({
  item,
  scale,
  rotation,
  offset,
  stageRef,
  imageRef,
  onWheel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
  onLoad,
}: {
  item: MediaItem;
  scale: number;
  rotation: number;
  offset: { x: number; y: number };
  stageRef: { current: HTMLDivElement | null };
  imageRef: { current: HTMLImageElement | null };
  onWheel: (event: WheelEvent) => void;
  onPointerDown: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
  onPointerUp: () => void;
  onDoubleClick: () => void;
  onLoad: () => void;
}) {
  return (
    <div
      class={`media-stage media-kind-${item.kind}`}
      ref={stageRef}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDblClick={onDoubleClick}
    >
      {item.kind === "image" ? (
        <img
          key={item.src}
          ref={imageRef}
          class="media-image"
          src={item.src}
          alt={item.name}
          draggable={false}
          onLoad={onLoad}
          style={{
            transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotation}deg)`,
          }}
        />
      ) : item.kind === "video" ? (
        <video
          class="media-video"
          src={item.src}
          controls
          playsinline
          preload="metadata"
          onLoadedMetadata={() => undefined}
        />
      ) : (
        <div class="media-audio-card">
          <Icon name="audio" />
          <div class="media-audio-name">{item.name}</div>
          <audio
            class="media-audio"
            src={item.src}
            controls
            preload="metadata"
          />
        </div>
      )}
    </div>
  );
}

/** Wheel zoom and pointer pan for the stage element. */
/** Native / web fullscreen state for the preview panel. */
function MediaViewer() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [webFull, setWebFull] = useState(false);

  function canShowModal(): boolean {
    const dialog = dialogRef.current;
    return Boolean(dialog && typeof dialog.showModal === "function");
  }

  const {
    scale,
    rotation,
    offset,
    fitScale,
    reset,
    zoom,
    rotate,
    setScale,
    setOffset,
  } = useMediaTransform(stageRef, imageRef);
  const {
    playlist,
    setPlaylist,
    index,
    setIndex,
    item,
    dragRef,
    closingRef,
    openGeneration,
    open,
    go,
  } = useMediaPlaylist(dialogRef, panelRef, canShowModal, reset);
  const close = useMediaClose({
    dialogRef,
    panelRef,
    item,
    closingRef,
    openGeneration,
    dragRef,
    setPlaylist,
    setIndex,
    setWebFull,
  });

  const { fullscreen, toggleFullscreen } = useFullscreen(panelRef);

  useMediaDialog(item, dialogRef, innerRef, reset, setPlaylist);
  useMediaOpeners(open, canShowModal);
  useMediaKeys(item, playlist, index, {
    dialogRef,
    go,
    zoom,
    reset,
    rotate,
    toggleFullscreen,
    setScale,
    setOffset,
    setWebFull,
  });

  useEffect(() => {
    if (item?.kind !== "image") return;
    const frame = window.requestAnimationFrame(() => reset());
    return () => window.cancelAnimationFrame(frame);
  }, [webFull, fullscreen]);

  useImageRefit(item, reset);

  const { onWheel, onPointerDown, onPointerMove, onPointerUp } =
    useMediaGestures(item, dragRef, offset, zoom, setOffset);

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
      class={`media-viewer${webFull ? " is-web-full" : ""}`}
      aria-label={item ? `预览 ${item.name}` : "媒体预览"}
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
            <MediaToolbar
              item={item}
              playlist={playlist}
              index={index}
              percent={percent}
              webFull={webFull}
              fullscreen={fullscreen}
              onPrev={() => go(-1)}
              onNext={() => go(1)}
              onZoomOut={() => zoom(1 / STEP)}
              onZoomIn={() => zoom(STEP)}
              onReset={reset}
              onActual={() => {
                setScale(1);
                setOffset({ x: 0, y: 0 });
              }}
              onRotate={rotate}
              onWebFull={() => setWebFull((current) => !current)}
              onFullscreen={() => void toggleFullscreen()}
              onClose={() => close(false)}
              onKeepFocus={keepDialogFocus}
            />
            <MediaStage
              item={item}
              scale={scale}
              rotation={rotation}
              offset={offset}
              stageRef={stageRef}
              imageRef={imageRef}
              onWheel={onWheel}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onDoubleClick={() => {
                if (item.kind !== "image") return;
                setScale(Math.abs(scale - 1) < 0.01 ? fitScale : 1);
                setOffset({ x: 0, y: 0 });
              }}
              onLoad={reset}
            />
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

export function mountMedia(): void {
  const host = document.createElement("div");
  host.className = "media-viewer-host";
  document.body.appendChild(host);
  render(<MediaViewer />, host);
}
