import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import type { Crop, Item, Ops } from "./types";
import {
  app,
  current,
  hasGeometryOps,
  mimeOf,
  opsPayload,
  outDims,
  patchItem,
  previewFor,
  previewKey,
  setDraftCrop,
  toast,
  upscalePreviewFor,
  upscalePreviewKey,
} from "./store";
import { formatBytes, SafeImage, Segmented } from "./ui";

type DragMode = "move" | "nw" | "ne" | "sw" | "se";
type Size = { w: number; h: number };
type Zoom = "fit" | "100" | "200";
type PreviewResult = {
  bytesLen: number;
  data: string;
  width: number;
  height: number;
  usedQuality: number;
  referenceData: string | null;
};

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

function nextRect(start: Crop, mode: DragMode, dx: number, dy: number, aspect: number | null): Crop {
  const min = 0.02;
  if (mode === "move") {
    return {
      x: clamp(start.x + dx, 0, 1 - start.w),
      y: clamp(start.y + dy, 0, 1 - start.h),
      w: start.w,
      h: start.h,
    };
  }

  let x0 = start.x;
  let y0 = start.y;
  let x1 = start.x + start.w;
  let y1 = start.y + start.h;
  if (mode.includes("w")) x0 = clamp(x0 + dx, 0, x1 - min);
  if (mode.includes("e")) x1 = clamp(x1 + dx, x0 + min, 1);
  if (mode.includes("n")) y0 = clamp(y0 + dy, 0, y1 - min);
  if (mode.includes("s")) y1 = clamp(y1 + dy, y0 + min, 1);

  let w = x1 - x0;
  let h = y1 - y0;
  if (!aspect) return { x: x0, y: y0, w, h };

  const anchorX = mode.includes("w") ? x1 : x0;
  const anchorY = mode.includes("n") ? y1 : y0;
  const maxW = mode.includes("w") ? x1 : 1 - x0;
  const maxH = mode.includes("n") ? anchorY : 1 - anchorY;
  w = Math.min(w, maxW);
  h = w / aspect;
  if (h > maxH) {
    h = maxH;
    w = h * aspect;
  }
  w = Math.min(w, maxW);
  h = w / aspect;
  if (w < min || h < min) {
    w = Math.min(Math.max(min, w), maxW);
    h = w / aspect;
  }
  return {
    x: clamp(mode.includes("w") ? anchorX - w : anchorX, 0, 1 - w),
    y: clamp(mode.includes("n") ? anchorY - h : anchorY, 0, 1 - h),
    w,
    h,
  };
}

function rotatePoint(x: number, y: number, quarter: number) {
  if (quarter === 90) return { x: 1 - y, y: x };
  if (quarter === 180) return { x: 1 - x, y: 1 - y };
  if (quarter === 270) return { x: y, y: 1 - x };
  return { x, y };
}

function unrotatePoint(x: number, y: number, quarter: number) {
  if (quarter === 90) return { x: y, y: 1 - x };
  if (quarter === 180) return { x: 1 - x, y: 1 - y };
  if (quarter === 270) return { x: 1 - y, y: x };
  return { x, y };
}

function toViewPoint(x: number, y: number, ops: Ops) {
  const rotated = rotatePoint(x, y, ops.rotate);
  return {
    x: ops.flipH ? 1 - rotated.x : rotated.x,
    y: ops.flipV ? 1 - rotated.y : rotated.y,
  };
}

function fromViewPoint(x: number, y: number, ops: Ops) {
  return unrotatePoint(ops.flipH ? 1 - x : x, ops.flipV ? 1 - y : y, ops.rotate);
}

function mapRect(rect: Crop, map: (x: number, y: number) => { x: number; y: number }): Crop {
  const a = map(rect.x, rect.y);
  const b = map(rect.x + rect.w, rect.y + rect.h);
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

function CropOverlay(props: {
  item: Item;
  display: Size;
  dragging: boolean;
  setDragging: (value: boolean) => void;
}) {
  const ops = () => props.item.ops;
  const imageRect = () => app.draft?.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const view = () => mapRect(imageRect(), (x, y) => toViewPoint(x, y, ops()));
  const pxW = () => Math.max(1, Math.round(imageRect().w * props.item.w));
  const pxH = () => Math.max(1, Math.round(imageRect().h * props.item.h));
  const fromView = (x: number, y: number) => fromViewPoint(x, y, ops());
  const viewAspect = () => {
    const aspect = app.draft?.aspect ?? null;
    if (!aspect) return null;
    return ops().rotate === 90 || ops().rotate === 270 ? 1 / aspect : aspect;
  };

  const start = (event: PointerEvent, mode: DragMode) => {
    event.preventDefault();
    event.stopPropagation();
    const origin = { ...view() };
    const aspect = viewAspect();
    const startX = event.clientX;
    const startY = event.clientY;
    const width = props.display.w || 1;
    const height = props.display.h || 1;
    props.setDragging(true);

    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / width;
      const dy = (ev.clientY - startY) / height;
      setDraftCrop(mapRect(nextRect(origin, mode, dx, dy, aspect), fromView));
    };
    const up = () => {
      props.setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const nudge = (event: KeyboardEvent, mode: DragMode) => {
    const step = event.shiftKey ? 0.05 : 0.01;
    const dx =
      event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    setDraftCrop(mapRect(nextRect(view(), mode, dx, dy, viewAspect()), fromView));
  };

  const corners: { mode: DragMode; cursor: string; label: string }[] = [
    { mode: "nw", cursor: "nwse-resize", label: "top left" },
    { mode: "ne", cursor: "nesw-resize", label: "top right" },
    { mode: "sw", cursor: "nesw-resize", label: "bottom left" },
    { mode: "se", cursor: "nwse-resize", label: "bottom right" },
  ];

  return (
    <div class="absolute inset-0" style={{ "touch-action": "none" }}>
      <div class="absolute inset-0 overflow-hidden">
        <button
          type="button"
          aria-label="Move crop region"
          class="absolute border border-surface/70"
          style={{
            left: `${view().x * 100}%`,
            top: `${view().y * 100}%`,
            width: `${view().w * 100}%`,
            height: `${view().h * 100}%`,
            "box-shadow": "0 0 0 9999px rgba(30, 27, 22, 0.45)",
            cursor: "move",
          }}
          onPointerDown={(event) => start(event, "move")}
          onKeyDown={(event) => nudge(event, "move")}
        >
          <Show when={props.dragging}>
            <span class="pointer-events-none absolute inset-0">
              <span
                class="absolute inset-y-0 left-1/3 w-px"
                style={{ background: "var(--rule)", opacity: 0.3 }}
              />
              <span
                class="absolute inset-y-0 left-2/3 w-px"
                style={{ background: "var(--rule)", opacity: 0.3 }}
              />
              <span
                class="absolute inset-x-0 top-1/3 h-px"
                style={{ background: "var(--rule)", opacity: 0.3 }}
              />
              <span
                class="absolute inset-x-0 top-2/3 h-px"
                style={{ background: "var(--rule)", opacity: 0.3 }}
              />
            </span>
          </Show>
          <span class="t-mono pointer-events-none absolute right-1 bottom-1 rounded-sm bg-ink/75 px-1.5 py-0.5 text-surface">
            {pxW()} × {pxH()}
          </span>
        </button>
      </div>
      <For each={corners}>
        {(corner) => (
          <button
            type="button"
            aria-label={`Crop handle ${corner.label}`}
            class="absolute h-2.5 w-2.5 rounded-sm border border-surface bg-shu"
            style={{
              left: `${(corner.mode.includes("w") ? view().x : view().x + view().w) * 100}%`,
              top: `${(corner.mode.includes("n") ? view().y : view().y + view().h) * 100}%`,
              transform: "translate(-50%, -50%)",
              cursor: corner.cursor,
              "touch-action": "none",
            }}
            onPointerDown={(event) => start(event, corner.mode)}
            onKeyDown={(event) => nudge(event, corner.mode)}
          />
        )}
      </For>
    </div>
  );
}

function SplitView(props: {
  display: Size;
  real: Size;
  left: string;
  right: string;
  leftUrl: string;
  rightUrl: string;
}) {
  const [split, setSplit] = createSignal(50);
  const [zoom, setZoom] = createSignal<Zoom>("fit");
  let frame: HTMLElement | undefined;

  const frameSize = () => {
    if (zoom() === "fit") return props.display;
    const factor = zoom() === "200" ? 2 : 1;
    return {
      w: Math.max(1, Math.round(props.real.w * factor)),
      h: Math.max(1, Math.round(props.real.h * factor)),
    };
  };

  const startDrag = (event: PointerEvent) => {
    event.preventDefault();
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      setSplit(clamp(((ev.clientX - rect.left) / rect.width) * 100, 8, 92));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 2;
      setSplit((value) => clamp(value + (event.key === "ArrowLeft" ? -step : step), 8, 92));
    } else if (event.key === "Home") {
      event.preventDefault();
      setSplit(8);
    } else if (event.key === "End") {
      event.preventDefault();
      setSplit(92);
    } else if (event.key === "0" || event.key === "Enter") {
      event.preventDefault();
      setSplit(50);
    }
  };

  return (
    <div class="flex max-h-full max-w-full flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <span class="t-caps text-muted">Compare</span>
        <Segmented
          value={zoom()}
          options={[
            { value: "fit", label: "Fit" },
            { value: "100", label: "100%" },
            { value: "200", label: "200%" },
          ]}
          label="Preview zoom"
          onChange={setZoom}
          class="w-[156px]"
        />
      </div>
      <div class="min-h-0 flex-1 overflow-auto bg-washi p-4 ring-1 ring-rule">
        <div
          ref={(el) => {
            frame = el;
          }}
          class="relative select-none shadow-[0_1px_2px_rgba(30,27,22,0.08)]"
          style={{ width: `${frameSize().w}px`, height: `${frameSize().h}px` }}
        >
          <SafeImage src={props.rightUrl} class="absolute inset-0 h-full w-full object-cover" />
          <div class="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${split()}%` }}>
            <SafeImage
              src={props.leftUrl}
              class="absolute top-0 left-0 h-full max-w-none object-cover"
              style={{ width: `${frameSize().w}px` }}
            />
          </div>
          <div class="t-mono absolute top-1.5 left-1.5 max-w-[48%] truncate rounded-sm bg-surface/90 px-1.5 py-0.5 text-ink">
            {props.left}
          </div>
          <div class="t-mono absolute top-1.5 right-1.5 max-w-[48%] truncate rounded-sm bg-surface/90 px-1.5 py-0.5 text-ai-text">
            {props.right}
          </div>
          <div class="absolute inset-y-0" style={{ left: `${split()}%` }}>
            <div class="absolute inset-y-0 -left-px w-0.5 bg-shu" />
            <button
              type="button"
              aria-label="Drag or use arrow keys to compare"
              class="absolute top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-shu bg-surface"
              style={{ cursor: "ew-resize", "touch-action": "none" }}
              onPointerDown={startDrag}
              onKeyDown={onKeyDown}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function Canvas() {
  const item = createMemo(() => current());
  const [pane, setPane] = createSignal<Size>({ w: 900, h: 700 });
  const [dragging, setDragging] = createSignal(false);
  let paneEl: HTMLElement | undefined;

  onSettled(() => {
    if (!paneEl) return;
    const observer = new ResizeObserver(() => {
      if (paneEl) setPane({ w: paneEl.clientWidth, h: paneEl.clientHeight });
    });
    observer.observe(paneEl);
    return () => observer.disconnect();
  });

  const splitMode = () => app.tool === "compress" || app.tool === "upscale";

  const natural = createMemo<Size>(() => {
    const it = item();
    if (!it) return { w: 0, h: 0 };
    if (app.tool === "compress") {
      const dims = outDims(it);
      return { w: dims.w, h: dims.h };
    }
    if (app.tool === "upscale") {
      return { w: it.w, h: it.h };
    }
    const rotated = it.ops.rotate === 90 || it.ops.rotate === 270;
    return rotated ? { w: it.h, h: it.w } : { w: it.w, h: it.h };
  });

  const display = createMemo<Size>(() => {
    const size = natural();
    if (!size.w || !size.h) return { w: 0, h: 0 };
    const availableW = Math.max(80, pane().w - 96);
    const availableH = Math.max(80, pane().h - 96);
    const scale = Math.min(1, availableW / size.w, availableH / size.h);
    return { w: Math.round(size.w * scale), h: Math.round(size.h * scale) };
  });

  const real = createMemo<Size>(() => {
    const it = item();
    if (!it) return { w: 0, h: 0 };
    const preview =
      app.tool === "compress" ? previewFor(it) : app.tool === "upscale" ? upscalePreviewFor(it) : null;
    if (preview) return { w: preview.width, h: preview.height };
    return natural();
  });

  const imgStyle = (it: Item) => {
    const size = display();
    const rotated = it.ops.rotate === 90 || it.ops.rotate === 270;
    return {
      width: `${rotated ? size.h : size.w}px`,
      height: `${rotated ? size.w : size.h}px`,
      transform: `translate(-50%, -50%) scaleX(${it.ops.flipH ? -1 : 1}) scaleY(${
        it.ops.flipV ? -1 : 1
      }) rotate(${it.ops.rotate}deg)`,
    };
  };

  createEffect(
    () => {
      const it = item();
      if (!it || app.tool !== "compress") return null;
      const key = previewKey(it);
      if (it.preview?.key === key) return null;
      return {
        id: it.id,
        key,
        path: it.path,
        ops: opsPayload(it.ops),
        quality: it.quality,
        format: it.target,
        lossless: it.lossless,
        pngLevel: it.pngLevel,
        targetKb: it.targetKb,
        strip: it.strip,
        includeReference: hasGeometryOps(it.ops),
      };
    },
    (request) => {
      if (!request) return;
      const timer = window.setTimeout(() => {
        invoke<PreviewResult>("preview", {
          path: request.path,
          ops: request.ops,
          quality: request.quality,
          format: request.format,
          lossless: request.lossless,
          pngLevel: request.pngLevel,
          targetKb: request.targetKb,
          strip: request.strip,
          includeReference: request.includeReference,
        })
          .then((result) => {
            patchItem(request.id, (it) => {
              it.preview = {
                key: request.key,
                bytes: result.bytesLen,
                url: `data:${mimeOf(request.format)};base64,${result.data}`,
                width: result.width,
                height: result.height,
                usedQuality: result.usedQuality,
                referenceUrl: result.referenceData
                  ? `data:image/webp;base64,${result.referenceData}`
                  : null,
              };
            });
          })
          .catch((err) => toast(`Preview failed: ${String(err)}`, true));
      }, 350);
      return () => window.clearTimeout(timer);
    },
  );

  createEffect(
    () => {
      const it = item();
      const draft = app.draft;
      if (!it || app.tool !== "upscale" || !draft || draft.id !== it.id) return null;
      const key = upscalePreviewKey(it);
      if (!key || it.upscalePreview?.key === key) return null;
      const method = draft.upscale.method;
      return {
        id: it.id,
        key,
        path: it.path,
        ops: {
          crop: null,
          rotate: 0,
          flipH: false,
          flipV: false,
          upscale: {
            scale: draft.upscale.scale,
            method,
            denoise: method === "pixel" ? 0 : draft.upscale.denoise,
            sharpen: method === "pixel" ? 0 : draft.upscale.sharpen,
          },
          resize: null,
        } as Ops,
        quality: 92,
        format: "webp" as const,
      };
    },
    (request) => {
      if (!request) return;
      const timer = window.setTimeout(() => {
        invoke<PreviewResult>("preview", {
          path: request.path,
          ops: request.ops,
          quality: request.quality,
          format: request.format,
          lossless: false,
          pngLevel: 1,
          targetKb: null,
          strip: true,
          includeReference: false,
        })
          .then((result) => {
            patchItem(request.id, (it) => {
              it.upscalePreview = {
                key: request.key,
                bytes: result.bytesLen,
                url: `data:${mimeOf(request.format)};base64,${result.data}`,
                width: result.width,
                height: result.height,
                usedQuality: result.usedQuality,
                referenceUrl: null,
              };
            });
          })
          .catch((err) => toast(`Upscale preview failed: ${String(err)}`, true));
      }, 350);
      return () => window.clearTimeout(timer);
    },
  );

  const splitLeft = (it: Item) =>
    app.tool === "upscale"
      ? `Original · ${it.w} × ${it.h}`
      : `Original · ${formatBytes(it.bytes)}`;

  const splitRight = (it: Item) => {
    if (app.tool === "upscale") {
      const preview = upscalePreviewFor(it);
      return preview ? `Upscaled · ${preview.width} × ${preview.height}` : "Upscaled · Rendering…";
    }
    const preview = previewFor(it);
    return preview ? `Compressed · ${formatBytes(preview.bytes)}` : "Compressed · Rendering…";
  };

  const splitLeftUrl = (it: Item) =>
    app.tool === "compress" ? (previewFor(it)?.referenceUrl ?? it.url) : it.url;

  const splitRightUrl = (it: Item) =>
    app.tool === "upscale"
      ? (upscalePreviewFor(it)?.url ?? it.url)
      : (previewFor(it)?.url ?? it.url);

  return (
    <main
      ref={(el) => {
        paneEl = el;
      }}
      class={[
        "relative min-w-0 flex-1 overflow-hidden border-x border-rule bg-surface",
        app.dragActive ? "ring-2 ring-shu ring-inset" : "",
      ]}
    >
      <Show when={item()}>
        {(it) => (
          <div class="absolute inset-0 flex items-center justify-center p-6">
            <Show
              when={splitMode()}
              fallback={
                <div
                  class="relative bg-washi p-6 shadow-[0_1px_2px_rgba(30,27,22,0.06)] ring-1 ring-rule"
                  style={{
                    width: `${display().w + 48}px`,
                    height: `${display().h + 48}px`,
                  }}
                >
                  <div class="relative h-full w-full select-none overflow-hidden">
                    <SafeImage
                      src={it().url}
                      class="absolute top-1/2 left-1/2 max-w-none"
                      style={imgStyle(it())}
                    />
                    <Show when={app.tool === "crop"}>
                      <CropOverlay
                        item={it()}
                        display={display()}
                        dragging={dragging()}
                        setDragging={setDragging}
                      />
                    </Show>
                  </div>
                </div>
              }
            >
              <SplitView
                display={display()}
                real={real()}
                left={splitLeft(it())}
                right={splitRight(it())}
                leftUrl={splitLeftUrl(it())}
                rightUrl={splitRightUrl(it())}
              />
            </Show>
          </div>
        )}
      </Show>
      <Show when={!item()}>
        <div class="t-sm absolute inset-0 flex items-center justify-center px-8 text-center text-muted">
          Select an image from the queue, or drop files to add more.
        </div>
      </Show>
    </main>
  );
}
