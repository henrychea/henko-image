import { createStore } from "solid-js";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  Crop,
  Draft,
  ExportJob,
  Fit,
  Fmt,
  Item,
  Ops,
  PngLevel,
  Preset,
  Probe,
  Resize,
  Settings,
  Tool,
  Upscale,
} from "./types";

const SETTINGS_KEY = "henko.settings";
const PRESETS_KEY = "henko.presets";
export const MAX_UPSCALE_DIM = 16384;
export const imageExtensions = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "avif",
  "tiff",
  "tif",
  "bmp",
  "gif",
  "heic",
  "heif",
];
export const defaultUpscale: Upscale = { scale: 2, method: "clean", denoise: 35, sharpen: 25 };

const builtinPresets: Preset[] = [
  {
    id: "builtin-web-hero",
    name: "Web hero · 1600w WebP",
    resize: { w: 1600, h: 1600, fit: "fit" },
    upscale: null,
    quality: 82,
    target: "webp",
    lossless: false,
    pngLevel: 1,
    targetKb: null,
    strip: true,
    builtin: true,
  },
  {
    id: "builtin-clean-2x",
    name: "Clean 2x upscale · PNG",
    resize: null,
    upscale: { scale: 2, method: "clean", denoise: 35, sharpen: 25 },
    quality: 80,
    target: "png",
    lossless: false,
    pngLevel: 1,
    targetKb: null,
    strip: true,
    builtin: true,
  },
  {
    id: "builtin-compact-200",
    name: "Compact under 200 KB · WebP",
    resize: null,
    upscale: null,
    quality: 75,
    target: "webp",
    lossless: false,
    pngLevel: 1,
    targetKb: 200,
    strip: true,
    builtin: true,
  },
];

function loadPresets(): Preset[] {
  try {
    const stored = JSON.parse(localStorage.getItem(PRESETS_KEY) || "[]");
    const custom = Array.isArray(stored) ? (stored as Preset[]) : [];
    return [...builtinPresets, ...custom];
  } catch {
    return [...builtinPresets];
  }
}

function storePresets(presets: Preset[]) {
  localStorage.setItem(PRESETS_KEY, JSON.stringify(presets.filter((preset) => !preset.builtin)));
}

const defaults: Settings = {
  theme: "system",
  defaultFormat: "webp",
  defaultQuality: 80,
  defaultFit: "fit",
  rememberOutDir: true,
  stripByDefault: true,
  preserveWindow: true,
  outDir: "",
  pattern: "{name}_{w}x{h}",
};

function loadSettings(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch {
    return { ...defaults };
  }
}

export type AppState = {
  items: Item[];
  selected: string | null;
  tool: Tool;
  view: "workspace" | "settings";
  settings: Settings;
  draft: Draft | null;
  lockRatio: boolean;
  dragActive: boolean;
  sheetOpen: boolean;
  presets: Preset[];
  importing: { done: number; total: number } | null;
  export: { done: number; total: number; name: string } | null;
  toast: { msg: string; error: boolean; id: number } | null;
};

export const [app, setApp] = createStore<AppState>({
  items: [],
  selected: null,
  tool: "crop",
  view: "workspace",
  settings: loadSettings(),
  draft: null,
  lockRatio: true,
  dragActive: false,
  sheetOpen: false,
  presets: loadPresets(),
  importing: null,
  export: null,
  toast: null,
});

export function current(): Item | null {
  return app.items.find((i) => i.id === app.selected) ?? null;
}

export function patchItem(id: string, fn: (item: Item) => void) {
  setApp((s) => {
    const item = s.items.find((i) => i.id === id);
    if (item) fn(item);
  });
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  setApp((s) => {
    s.settings[key] = value;
  });
}

export function baseDims(item: Item) {
  let w = item.w;
  let h = item.h;
  const crop = item.ops.crop;
  if (crop) {
    w = Math.max(1, Math.round(crop.w * w));
    h = Math.max(1, Math.round(crop.h * h));
  }
  if (item.ops.rotate === 90 || item.ops.rotate === 270) {
    [w, h] = [h, w];
  }
  return { w, h };
}

export function resizeDims(base: { w: number; h: number }, resize: Resize) {
  let { w, h } = base;
  if (resize.fit === "none") return { w, h };
  const ar = w / h;
  if (resize.fit === "stretch") {
    w = resize.w;
    h = resize.h;
  } else if (resize.fit === "fit") {
    if (resize.w / resize.h > ar) {
      h = resize.h;
      w = Math.max(1, Math.round(h * ar));
    } else {
      w = resize.w;
      h = Math.max(1, Math.round(w / ar));
    }
  } else if (resize.w / resize.h < ar) {
    h = resize.h;
    w = Math.max(1, Math.round(h * ar));
  } else {
    w = resize.w;
    h = Math.max(1, Math.round(w / ar));
  }
  return { w: Math.max(1, w), h: Math.max(1, h) };
}

export function upscaleDims(base: { w: number; h: number }, scale: number) {
  const factor = Number.isFinite(scale) ? Math.min(4, Math.max(1, scale)) : 1;
  let w = Math.max(1, Math.round(base.w * factor));
  let h = Math.max(1, Math.round(base.h * factor));
  const longest = Math.max(w, h);
  if (longest > MAX_UPSCALE_DIM) {
    const ratio = MAX_UPSCALE_DIM / longest;
    w = Math.max(1, Math.round(w * ratio));
    h = Math.max(1, Math.round(h * ratio));
  }
  return { w, h };
}

export function outDims(item: Item) {
  const base = baseDims(item);
  const scaled = item.ops.upscale ? upscaleDims(base, item.ops.upscale.scale) : base;
  if (!item.ops.resize) return scaled;
  return resizeDims(scaled, item.ops.resize);
}

export function hasGeometryOps(ops: Ops) {
  return (
    ops.crop !== null ||
    ops.rotate !== 0 ||
    ops.flipH ||
    ops.flipV ||
    ops.upscale !== null ||
    ops.resize !== null
  );
}

export function previewKey(item: Item) {
  const ops = opsPayload(item.ops);
  return `${item.id}|${JSON.stringify(ops)}|${item.quality}|${item.target}|${item.lossless}|${item.pngLevel}|${item.targetKb}|${item.strip}`;
}

export function previewFor(item: Item) {
  return item.preview?.key === previewKey(item) ? item.preview : null;
}

export function upscalePreviewKey(item: Item) {
  const upscale = app.draft?.id === item.id ? app.draft.upscale : item.ops.upscale;
  if (!upscale) return null;
  const denoise = upscale.method === "pixel" ? 0 : upscale.denoise;
  const sharpen = upscale.method === "pixel" ? 0 : upscale.sharpen;
  return `${item.id}|${upscale.scale}|${upscale.method}|${denoise}|${sharpen}`;
}

export function upscalePreviewFor(item: Item) {
  const key = upscalePreviewKey(item);
  return key !== null && item.upscalePreview?.key === key ? item.upscalePreview : null;
}

export function extOf(format: Fmt) {
  return format === "jpeg" ? "jpg" : format;
}

export function mimeOf(format: Fmt) {
  return `image/${format === "jpeg" ? "jpeg" : format}`;
}

export function stemOf(name: string) {
  return name.replace(/\.[^.]+$/, "");
}

export function resolvePattern(pattern: string, item: Item, w: number, h: number, format: Fmt) {
  const date = new Date().toISOString().slice(0, 10);
  const base = (pattern || "{name}_{w}x{h}")
    .replace(/\{name\}/g, stemOf(item.name))
    .replace(/\{w\}/g, String(w))
    .replace(/\{h\}/g, String(h))
    .replace(/\{format\}/g, format)
    .replace(/\{date\}/g, date);
  return `${base}.${extOf(format)}`;
}

export function opsPayload(ops: Ops): Ops {
  return {
    crop: ops.crop ? { x: ops.crop.x, y: ops.crop.y, w: ops.crop.w, h: ops.crop.h } : null,
    rotate: ops.rotate,
    flipH: ops.flipH,
    flipV: ops.flipV,
    upscale: ops.upscale
      ? {
          scale: ops.upscale.scale,
          method: ops.upscale.method,
          denoise: ops.upscale.denoise,
          sharpen: ops.upscale.sharpen,
        }
      : null,
    resize: ops.resize ? { w: ops.resize.w, h: ops.resize.h, fit: ops.resize.fit } : null,
  };
}

export function exportJob(item: Item): ExportJob {
  return {
    path: item.path,
    ops: opsPayload(item.ops),
    quality: item.quality,
    format: item.target,
    lossless: item.lossless,
    pngLevel: item.pngLevel,
    targetKb: item.targetKb,
    strip: item.strip,
  };
}

function makeDraft(item: Item, fit: Fit): Draft {
  const base = baseDims(item);
  return {
    id: item.id,
    crop: item.ops.crop ? { ...item.ops.crop } : { x: 0, y: 0, w: 1, h: 1 },
    aspect: null,
    resize: item.ops.resize ? { ...item.ops.resize } : { w: base.w, h: base.h, fit },
    upscale: item.ops.upscale ? { ...item.ops.upscale } : { ...defaultUpscale },
  };
}

export function selectItem(id: string) {
  setApp((s) => {
    s.selected = id;
    const item = s.items.find((i) => i.id === id);
    s.draft = item ? makeDraft(item, s.settings.defaultFit) : null;
  });
}

export function removeItem(id: string) {
  if (app.export) return;
  setApp((s) => {
    const index = s.items.findIndex((i) => i.id === id);
    if (index < 0) return;
    s.items.splice(index, 1);
    if (s.selected !== id) return;
    const next = s.items[Math.min(index, s.items.length - 1)];
    if (!next) {
      s.selected = null;
      s.draft = null;
      s.sheetOpen = false;
      return;
    }
    s.selected = next.id;
    s.draft = makeDraft(next, s.settings.defaultFit);
  });
}

export function clearItems() {
  if (app.export) return;
  setApp((s) => {
    s.items = [];
    s.selected = null;
    s.draft = null;
    s.sheetOpen = false;
  });
}

export function openSheet() {
  setApp((s) => {
    s.sheetOpen = true;
  });
}

export function closeSheet() {
  setApp((s) => {
    s.sheetOpen = false;
  });
}

export function toggleLock() {
  setApp((s) => {
    s.lockRatio = !s.lockRatio;
  });
}

export function setTool(tool: Tool) {
  setApp((s) => {
    s.tool = tool;
  });
}

let toastTimer: number | undefined;

export function toast(msg: string, error = false) {
  window.clearTimeout(toastTimer);
  setApp((s) => {
    s.toast = { msg, error, id: Date.now() };
  });
  toastTimer = window.setTimeout(() => {
    setApp((s) => {
      s.toast = null;
    });
  }, 4000);
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

function dirName(path: string) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : "";
}

export async function addPaths(paths: string[]) {
  if (!paths.length) return;
  const wasOpen = app.items.length > 0;
  let expanded: string[];
  try {
    expanded = await invoke<string[]>("expand_paths", { paths });
  } catch (err) {
    toast(String(err), true);
    return;
  }
  const known = new Set(app.items.map((i) => i.path));
  const fresh = expanded.filter((path) => !known.has(path));
  if (!fresh.length) return;

  setApp((s) => {
    s.importing = { done: 0, total: fresh.length };
  });

  let added = 0;
  for (const path of fresh) {
    try {
      const probe = await invoke<Probe>("probe", { path });
      const item: Item = {
        id: crypto.randomUUID(),
        path,
        name: fileName(path),
        w: probe.w,
        h: probe.h,
        bytes: probe.bytes,
        srcFormat: probe.format,
        url: convertFileSrc(path),
        meta: probe.meta,
        ops: { crop: null, rotate: 0, flipH: false, flipV: false, upscale: null, resize: null },
        quality: app.settings.defaultQuality,
        target: app.settings.defaultFormat,
        lossless: false,
        pngLevel: 1,
        targetKb: null,
        strip: app.settings.stripByDefault,
        status: "ready",
        preview: null,
        upscalePreview: null,
        outBytes: probe.bytes,
      };
      setApp((s) => {
        s.items.push(item);
        if (!s.selected) {
          s.selected = item.id;
          s.draft = makeDraft(item, s.settings.defaultFit);
        }
        if (!s.settings.outDir) s.settings.outDir = dirName(path);
        if (s.importing) s.importing = { done: s.importing.done + 1, total: s.importing.total };
      });
      known.add(path);
      added += 1;
    } catch (err) {
      setApp((s) => {
        if (s.importing) s.importing = { done: s.importing.done + 1, total: s.importing.total };
      });
      toast(`${fileName(path)}: ${String(err)}`, true);
    }
  }

  setApp((s) => {
    s.importing = null;
  });
  if (wasOpen && added > 0) toast(`${added} ${added === 1 ? "image" : "images"} added`);
}

export function applyCrop() {
  const draft = app.draft;
  if (!draft) return;
  const crop: Crop = { ...draft.crop };
  const full = crop.x < 0.001 && crop.y < 0.001 && crop.w > 0.999 && crop.h > 0.999;
  setApp((s) => {
    const item = s.items.find((i) => i.id === s.selected);
    if (!item) return;
    item.ops.crop = full ? null : crop;
    item.status = "editing";
    s.draft = makeDraft(item, s.settings.defaultFit);
  });
  toast("Crop applied");
}

export function resetCrop() {
  setApp((s) => {
    const item = s.items.find((i) => i.id === s.selected);
    if (!item) return;
    item.ops.crop = null;
    item.ops.rotate = 0;
    item.ops.flipH = false;
    item.ops.flipV = false;
    item.status = "ready";
    s.draft = makeDraft(item, s.settings.defaultFit);
  });
}

export function rotateBy(delta: number) {
  setApp((s) => {
    const item = s.items.find((i) => i.id === s.selected);
    if (!item) return;
    item.ops.rotate = (item.ops.rotate + delta + 360) % 360;
    item.ops.crop = null;
    item.status = "editing";
    s.draft = makeDraft(item, s.settings.defaultFit);
  });
}

export function toggleFlip(axis: "h" | "v") {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    if (axis === "h") it.ops.flipH = !it.ops.flipH;
    else it.ops.flipV = !it.ops.flipV;
    it.status = "editing";
  });
}

export function setAspect(aspect: number | null) {
  const item = current();
  if (!item || !app.draft) return;
  setApp((s) => {
    if (!s.draft) return;
    s.draft.aspect = aspect;
    if (!aspect) return;
    const imageAspect = item.w / item.h;
    let w = 1;
    let h = 1;
    if (aspect > imageAspect) h = imageAspect / aspect;
    else w = aspect / imageAspect;
    s.draft.crop = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  });
}

export function setDraftCrop(crop: Crop) {
  setApp((s) => {
    if (s.draft) s.draft.crop = crop;
  });
}

export function setDraftResize(resize: Partial<{ w: number; h: number; fit: Fit }>) {
  setApp((s) => {
    if (!s.draft) return;
    if (resize.w !== undefined) s.draft.resize.w = resize.w;
    if (resize.h !== undefined) s.draft.resize.h = resize.h;
    if (resize.fit !== undefined) s.draft.resize.fit = resize.fit;
  });
}

export function setDraftUpscale(upscale: Partial<Upscale>) {
  setApp((s) => {
    if (!s.draft) return;
    if (upscale.scale !== undefined) s.draft.upscale.scale = upscale.scale;
    if (upscale.method !== undefined) s.draft.upscale.method = upscale.method;
    if (upscale.denoise !== undefined) s.draft.upscale.denoise = upscale.denoise;
    if (upscale.sharpen !== undefined) s.draft.upscale.sharpen = upscale.sharpen;
  });
}

export function applyUpscale() {
  const item = current();
  if (!item || !app.draft) return;
  patchItem(item.id, (it) => {
    const draft = app.draft!.upscale;
    const pure = draft.method === "pixel";
    it.ops.upscale = {
      scale: draft.scale,
      method: draft.method,
      denoise: pure ? 0 : draft.denoise,
      sharpen: pure ? 0 : draft.sharpen,
    };
    it.status = "editing";
  });
  toast("Upscale applied");
}

export function resetUpscale() {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.ops.upscale = null;
    const untouched =
      it.ops.crop === null &&
      it.ops.rotate === 0 &&
      !it.ops.flipH &&
      !it.ops.flipV &&
      it.ops.resize === null;
    it.status = untouched ? "ready" : "editing";
  });
  toast("Upscale reset");
}

export function applyResize() {
  const item = current();
  if (!item || !app.draft) return;
  patchItem(item.id, (it) => {
    it.ops.resize = { ...app.draft!.resize };
    it.status = "editing";
  });
  toast("Resize applied");
}

export function setQuality(value: number) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.quality = Math.min(100, Math.max(1, Math.round(value)));
  });
}

export function setTarget(format: Fmt) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.target = format;
  });
}

export function setLossless(value: boolean) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.lossless = value;
  });
}

export function setPngLevel(value: PngLevel) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.pngLevel = value;
  });
}

export function setTargetKb(value: number | null) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.targetKb = value === null ? null : Math.min(100000, Math.max(1, Math.round(value)));
  });
}

export function setStrip(value: boolean) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.strip = value;
  });
}

export function applyToAll(scope: "resize" | "upscale" | "compress" | "format") {
  const item = current();
  if (!item) return;
  const draft = app.draft?.id === item.id ? app.draft : null;
  const source = {
    resize: draft ? { ...draft.resize } : item.ops.resize ? { ...item.ops.resize } : null,
    upscale: draft ? { ...draft.upscale } : item.ops.upscale ? { ...item.ops.upscale } : null,
    quality: item.quality,
    target: item.target,
    lossless: item.lossless,
    pngLevel: item.pngLevel,
    targetKb: item.targetKb,
    strip: item.strip,
  };
  const count = app.items.length;
  setApp((s) => {
    for (const it of s.items) {
      if (scope === "resize") it.ops.resize = source.resize ? { ...source.resize } : null;
      if (scope === "upscale") it.ops.upscale = source.upscale ? { ...source.upscale } : null;
      if (scope === "compress") {
        it.quality = source.quality;
        it.lossless = source.lossless;
        it.pngLevel = source.pngLevel;
        it.targetKb = source.targetKb;
      }
      if (scope === "format") {
        it.target = source.target;
        it.strip = source.strip;
      }
      it.status = "editing";
    }
    const active = s.items.find((i) => i.id === s.selected);
    if (active) {
      s.draft = makeDraft(active, s.settings.defaultFit);
      if (scope === "resize" && s.draft) {
        const base = baseDims(active);
        s.draft.resize = active.ops.resize
          ? { ...active.ops.resize }
          : { w: base.w, h: base.h, fit: s.settings.defaultFit };
      }
      if (scope === "upscale" && s.draft) {
        s.draft.upscale = active.ops.upscale ? { ...active.ops.upscale } : { ...defaultUpscale };
      }
    }
  });
  toast(`Applied to ${count} ${count === 1 ? "image" : "images"}`);
}

export function savePreset(name: string) {
  const item = current();
  const trimmed = name.trim();
  if (!item || !trimmed) return;
  const preset: Preset = {
    id: crypto.randomUUID(),
    name: trimmed,
    resize: item.ops.resize ? { ...item.ops.resize } : null,
    upscale: item.ops.upscale ? { ...item.ops.upscale } : null,
    quality: item.quality,
    target: item.target,
    lossless: item.lossless,
    pngLevel: item.pngLevel,
    targetKb: item.targetKb,
    strip: item.strip,
  };
  setApp((s) => {
    s.presets.push(preset);
    storePresets(s.presets);
  });
  toast(`Preset saved · ${trimmed}`);
}

export function deletePreset(id: string) {
  setApp((s) => {
    const index = s.presets.findIndex((preset) => preset.id === id);
    if (index < 0 || s.presets[index].builtin) return;
    s.presets.splice(index, 1);
    storePresets(s.presets);
  });
}

export function applyPreset(id: string, toAll = false) {
  const preset = app.presets.find((entry) => entry.id === id);
  if (!preset) return;
  const count = toAll ? app.items.length : app.items.some((i) => i.id === app.selected) ? 1 : 0;
  if (!count) return;
  setApp((s) => {
    for (const it of s.items) {
      if (!toAll && it.id !== s.selected) continue;
      it.ops.resize = preset.resize ? { ...preset.resize } : null;
      it.ops.upscale = preset.upscale ? { ...preset.upscale } : null;
      it.quality = preset.quality;
      it.target = preset.target;
      it.lossless = preset.lossless;
      it.pngLevel = preset.pngLevel;
      it.targetKb = preset.targetKb;
      it.strip = preset.strip;
      it.status = "editing";
    }
    const active = s.items.find((i) => i.id === s.selected);
    if (active) s.draft = makeDraft(active, s.settings.defaultFit);
  });
  toast(`Preset applied · ${preset.name}`);
}

export function markApplied(message: string) {
  const item = current();
  if (!item) return;
  patchItem(item.id, (it) => {
    it.status = "editing";
  });
  toast(message);
}

export function statusAfterExport(results: { path: string; status: string; bytesOut: number }[]) {
  setApp((s) => {
    for (const res of results) {
      const item = s.items.find((i) => i.path === res.path);
      if (!item) continue;
      if (res.status === "written") {
        item.status = "done";
        item.outBytes = res.bytesOut;
      } else if (res.status === "failed") {
        item.status = "ready";
      }
    }
    s.export = null;
  });
}
