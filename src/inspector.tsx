import { createMemo, createSignal, For, Show } from "solid-js";
import type { Fit, Fmt, Upscale as UpscaleSettings, UpscaleMethod } from "./types";
import {
  app,
  applyCrop,
  applyPreset,
  applyResize,
  applyToAll,
  applyUpscale,
  baseDims,
  current,
  defaultUpscale,
  deletePreset,
  markApplied,
  outDims,
  previewFor,
  resizeDims,
  resetCrop,
  resetUpscale,
  rotateBy,
  savePreset,
  setAspect,
  setDraftResize,
  setDraftUpscale,
  setLossless,
  setPngLevel,
  setQuality,
  setStrip,
  setTarget,
  setTargetKb,
  setTool,
  toggleLock,
  toggleFlip,
  upscaleDims,
} from "./store";
import { formatBytes, Icon, Segmented, Slider, Switch } from "./ui";

const aspectOptions = [
  { value: "free", label: "Free" },
  { value: "1:1", label: "1:1" },
  { value: "4:3", label: "4:3" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
];

const aspectValue: Record<string, number | null> = {
  free: null,
  "1:1": 1,
  "4:3": 4 / 3,
  "16:9": 16 / 9,
  "9:16": 9 / 16,
};

const aspects: Record<string, string> = {
  "1": "1:1",
  "1.3333333333333333": "4:3",
  "1.7777777777777777": "16:9",
  "0.5625": "9:16",
};

const scaleOptions = [
  { value: "1.5", label: "1.5×" },
  { value: "2", label: "2×" },
  { value: "3", label: "3×" },
  { value: "4", label: "4×" },
];

const methodOptions: { value: UpscaleMethod; label: string }[] = [
  { value: "clean", label: "Clean" },
  { value: "sharp", label: "Sharp" },
  { value: "pixel", label: "Pixel" },
];

const methodHint: Record<UpscaleMethod, string> = {
  clean: "Catmull-Rom cubic: smooth tones, low ringing.",
  sharp: "Lanczos3 with anti-ring clamp: crisp edges, no halos.",
  pixel: "Nearest neighbour: hard pixels for pixel art and sprites.",
};

function CropPanel() {
  const item = createMemo(() => current());
  const cropW = () => (item() ? Math.max(1, Math.round((app.draft?.crop.w ?? 1) * item()!.w)) : 0);
  const cropH = () => (item() ? Math.max(1, Math.round((app.draft?.crop.h ?? 1) * item()!.h)) : 0);
  const aspectLabel = () => {
    const aspect = app.draft?.aspect;
    if (!aspect) return "free";
    return aspects[String(aspect)] ?? "free";
  };

  return (
    <Show when={item()}>
      {(it) => (
        <div class="card motion-down">
            <div class="t-caps mb-2 text-muted">Aspect ratio</div>
          <Segmented
            value={aspectLabel()}
            options={aspectOptions}
            label="Aspect ratio"
            onChange={(value) => setAspect(aspectValue[value])}
            class="w-full"
          />

          <div class="mt-4 flex items-center justify-between">
            <div class="t-caps text-muted">Rotate</div>
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                title="Rotate 90° left"
                aria-label="Rotate 90 degrees left"
                onClick={() => rotateBy(-90)}
              >
                <Icon name="rotateLeft" />
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                title="Rotate 90° right"
                aria-label="Rotate 90 degrees right"
                onClick={() => rotateBy(90)}
              >
                <Icon name="rotateRight" />
              </button>
              <span class="t-mono w-9 text-right text-muted">{it().ops.rotate}°</span>
            </div>
          </div>

          <div class="mt-3 flex items-center justify-between">
            <div class="t-caps text-muted">Flip</div>
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                title="Flip horizontal"
                aria-label="Flip horizontal"
                onClick={() => toggleFlip("h")}
              >
                <Icon name="flipH" />
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                title="Flip vertical"
                aria-label="Flip vertical"
                onClick={() => toggleFlip("v")}
              >
                <Icon name="flipV" />
              </button>
            </div>
          </div>

          <div class="mt-4 flex items-center justify-between border-t border-rule pt-3">
            <span class="t-sm text-muted">Crop size</span>
            <span class="t-mono">
              {cropW()} × {cropH()} px
            </span>
          </div>

          <div class="mt-4 flex items-center justify-between">
            <button type="button" class="btn btn-ghost" onClick={resetCrop}>
              Reset transform
            </button>
            <button type="button" class="btn btn-primary" onClick={applyCrop}>
              Apply crop
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

function ResizePanel() {
  const item = createMemo(() => current());
  const base = () => (item() ? baseDims(item()!) : { w: 1, h: 1 });
  const draft = () => app.draft?.resize ?? { w: base().w, h: base().h, fit: "fit" as Fit };
  const result = () => resizeDims(base(), draft());
  const areaChange = () => {
    const from = base().w * base().h;
    const to = result().w * result().h;
    const change = Math.round((1 - to / from) * 100);
    return `${change > 0 ? "−" : change < 0 ? "+" : ""}${Math.abs(change)}% area`;
  };
  const percent = () => Math.round((draft().w / base().w) * 100);

  const setPercent = (value: number) => {
    const pct = Math.min(200, Math.max(10, Math.round(value) || 10));
    setDraftResize({
      w: Math.max(1, Math.round((base().w * pct) / 100)),
      h: Math.max(1, Math.round((base().h * pct) / 100)),
    });
  };

  const setW = (value: number) => {
    const w = Math.min(20000, Math.max(1, Math.round(value) || 1));
    const h = app.lockRatio ? Math.max(1, Math.round(w / (base().w / base().h))) : draft().h;
    setDraftResize({ w, h });
  };

  const setH = (value: number) => {
    const h = Math.min(20000, Math.max(1, Math.round(value) || 1));
    const w = app.lockRatio ? Math.max(1, Math.round(h * (base().w / base().h))) : draft().w;
    setDraftResize({ w, h });
  };

  return (
    <Show when={item()}>
      <div class="card motion-down">
        <div class="flex items-end gap-2">
          <label class="min-w-0 flex-1">
            <span class="t-caps mb-1 block text-muted">Width (W)</span>
            <div class="relative">
              <input
                class="field pr-7"
                type="number"
                min="1"
                step="1"
                value={draft().w}
                onChange={(event) => setW(Number(event.currentTarget.value))}
              />
              <span class="t-mono pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted">
                px
              </span>
            </div>
          </label>
          <button
            type="button"
            class={["btn btn-ghost btn-icon shrink-0", app.lockRatio ? "text-shu" : "text-muted"]}
            title={app.lockRatio ? "Unlock aspect ratio" : "Lock aspect ratio"}
            aria-label="Lock aspect ratio"
            aria-pressed={app.lockRatio ? "true" : "false"}
            onClick={toggleLock}
          >
            <Icon name={app.lockRatio ? "lock" : "unlock"} />
          </button>
          <label class="min-w-0 flex-1">
            <span class="t-caps mb-1 block text-muted">Height (H)</span>
            <div class="relative">
              <input
                class="field pr-7"
                type="number"
                min="1"
                step="1"
                value={draft().h}
                onChange={(event) => setH(Number(event.currentTarget.value))}
              />
              <span class="t-mono pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted">
                px
              </span>
            </div>
          </label>
        </div>

        <div class="mt-4 flex items-center justify-between">
          <span class="t-caps text-muted">Scale</span>
          <div class="relative w-20">
            <input
              class="field pr-6 text-right"
              type="number"
              min="10"
              max="200"
              value={percent()}
              aria-label="Scale percentage"
              onChange={(event) => setPercent(Number(event.currentTarget.value))}
            />
            <span class="t-mono pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted">
              %
            </span>
          </div>
        </div>
        <Slider
          min={10}
          max={200}
          value={Math.min(200, Math.max(10, percent()))}
          label="Scale percentage"
          onInput={setPercent}
        />

        <div class="t-caps mt-4 mb-2 text-muted">Fit mode</div>
        <Segmented
          value={draft().fit}
          options={[
            { value: "fit", label: "Fit" },
            { value: "fill", label: "Fill" },
            { value: "stretch", label: "Stretch" },
            { value: "none", label: "None" },
          ]}
          label="Fit mode"
          onChange={(value) => setDraftResize({ fit: value })}
          class="w-full"
        />

        <div class="mt-4 flex items-center justify-between border-t border-rule pt-3">
          <span class="t-sm text-muted">Resulting bounds</span>
          <span class="t-mono">
            {result().w} × {result().h} px
          </span>
        </div>
        <div class="mt-1 flex items-center justify-between">
          <span class="t-sm text-muted">Output change</span>
          <span class="t-mono">{areaChange()}</span>
        </div>

        <div class="mt-4 flex items-center justify-between gap-2">
          <Show when={app.items.length > 1}>
            <button type="button" class="btn btn-ghost" onClick={() => applyToAll("resize")}>
              Apply to all
            </button>
          </Show>
          <button type="button" class="btn btn-primary ml-auto" onClick={applyResize}>
            Apply resize
          </button>
        </div>
      </div>
    </Show>
  );
}

function CompressPanel() {
  const item = createMemo(() => current());
  const preview = () => {
    const it = item();
    return it ? previewFor(it) : null;
  };
  const lossy = () => {
    const it = item();
    if (!it || it.target === "png") return false;
    return !(it.target === "webp" && it.lossless);
  };
  const targetOn = () => {
    const value = item()?.targetKb;
    return value !== null && value !== undefined;
  };
  const helper = () => {
    const it = item();
    if (!it) return "";
    if (it.target === "png") return "PNG is lossless. Compression level trades encode time for size.";
    if (it.target === "avif") return "AVIF compresses hardest and encodes slowest.";
    if (it.target === "jpeg") return "JPEG drops transparency and smooths fine detail.";
    if (it.lossless) return "Lossless WebP keeps every pixel; quality is ignored.";
    return "Lossy WebP keeps transparency at every quality.";
  };
  const saved = () => {
    const it = item();
    const p = preview();
    if (!it || !p) return "n/a";
    const change = Math.round((1 - p.bytes / it.bytes) * 100);
    return `${change > 0 ? "−" : change < 0 ? "+" : ""}${Math.abs(change)}%`;
  };
  const dims = () => {
    const it = item();
    if (!it) return "";
    const size = outDims(it);
    return `${size.w} × ${size.h} px`;
  };

  return (
    <Show when={item()}>
      {(it) => (
        <div class="card motion-down">
          <Show when={it().target === "png"}>
            <div class="t-caps mb-2 text-muted">PNG compression level</div>
            <Segmented
              value={String(it().pngLevel)}
              options={[
                { value: "0", label: "Fast" },
                { value: "1", label: "Balanced" },
                { value: "2", label: "Best" },
              ]}
              label="PNG compression level"
              onChange={(value) => setPngLevel(Number(value) as 0 | 1 | 2)}
              class="w-full"
            />
          </Show>

          <Show when={it().target === "webp"}>
            <Switch
              checked={it().lossless}
              onChange={setLossless}
              label="Lossless WebP"
              note="Quality and target size are ignored."
            />
          </Show>

          <Show when={lossy()}>
            <Switch
              checked={targetOn()}
              onChange={(on) => setTargetKb(on ? 200 : null)}
              label="Target size (KB)"
              note="The encoder searches for the highest quality that fits."
            />
            <Show when={targetOn()}>
              <div class="relative mt-1 w-28">
                <input
                  class="field pr-9 text-right"
                  type="number"
                  min="1"
                  value={it().targetKb ?? 200}
                  aria-label="Target size in kilobytes"
                  onChange={(event) => setTargetKb(Number(event.currentTarget.value))}
                />
                <span class="t-mono pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted">
                  KB
                </span>
              </div>
            </Show>
            <Show when={!targetOn()}>
              <div class="mt-3 flex items-center justify-between">
                <span class="t-caps text-muted">Quality</span>
                <input
                  class="field w-16 text-right"
                  type="number"
                  min="1"
                  max="100"
                  value={it().quality}
                  onChange={(event) => setQuality(Number(event.currentTarget.value))}
                  aria-label="Quality"
                />
              </div>
              <div class="mt-2">
                <Slider
                  min={1}
                  max={100}
                  value={it().quality}
                  label="Quality"
                  onInput={(value) => setQuality(value)}
                />
              </div>
            </Show>
          </Show>

          <div class="t-sm mt-1 mb-3 text-muted">{helper()}</div>
          <Show when={lossy() && !targetOn()}>
            <div class="t-sm mb-3 text-muted">
              Encoder effort is fixed. Quality is the only size lever.
            </div>
          </Show>

          <div class="border-t border-rule pt-3">
            <div class="flex items-center justify-between py-1">
              <span class="t-sm text-muted">Estimated size</span>
              <span class="t-mono">{preview() ? formatBytes(preview()!.bytes) : "n/a"}</span>
            </div>
            <div class="flex items-center justify-between py-1">
              <span class="t-sm text-muted">Percent saved</span>
              <span class="t-mono text-matcha-text">{saved()}</span>
            </div>
            <div class="flex items-center justify-between py-1">
              <span class="t-sm text-muted">Dimensions</span>
              <span class="t-mono">{dims()}</span>
            </div>
            <Show when={lossy() && targetOn()}>
              <div class="flex items-center justify-between py-1">
                <span class="t-sm text-muted">Quality</span>
                <span class="t-mono">
                  {preview() ? `Auto q${preview()!.usedQuality}` : "Auto"}
                </span>
              </div>
            </Show>
          </div>

          <div class="mt-4 flex items-center justify-between gap-2">
            <Show when={app.items.length > 1}>
              <button type="button" class="btn btn-ghost" onClick={() => applyToAll("compress")}>
                Apply to all
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-primary ml-auto"
              onClick={() => markApplied(`Compression applied · ${it().target.toUpperCase()}`)}
            >
              Apply compression
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

function FormatPanel() {
  const item = createMemo(() => current());
  const formats: { value: Fmt; label: string }[] = [
    { value: "jpeg", label: "JPEG" },
    { value: "png", label: "PNG" },
    { value: "webp", label: "WebP" },
    { value: "avif", label: "AVIF" },
  ];

  return (
    <Show when={item()}>
      {(it) => (
        <div class="card motion-down">
            <div class="t-caps mb-2 text-muted">Output encoding</div>
          <Segmented
            value={it().target}
            options={formats}
            label="Output format"
            onChange={(value) => setTarget(value)}
            class="w-full"
          />

          <Show when={it().target === "png" || (it().target === "webp" && it().lossless)}>
            <div class="t-mono mt-3 text-muted">lossless · quality ignored</div>
          </Show>
          <Show when={it().target !== "png" && !(it().target === "webp" && it().lossless)}>
            <div class="mt-3 flex items-center justify-between">
              <span class="t-caps text-muted">Compression quality</span>
              <input
                class="field w-16 text-right"
                type="number"
                min="1"
                max="100"
                value={it().quality}
                onChange={(event) => setQuality(Number(event.currentTarget.value))}
                aria-label="Compression quality"
              />
            </div>
            <Show when={it().target !== "jpeg"}>
              <div class="t-sm mt-1 text-muted">
                Encoder effort is fixed. Quality is the only size lever.
              </div>
            </Show>
          </Show>

          <div class="mt-4 border-t border-rule pt-2">
            <Switch
              checked={it().strip}
              onChange={setStrip}
              label="Strip metadata"
              note="Orientation is always applied. Turn off to preserve EXIF and ICC profiles on JPEG, PNG, and WebP."
            />
            <div class="t-mono mt-1 text-muted">
              Detected: {it().meta.length ? it().meta.join(" · ") : "none"}
            </div>
          </div>

          <div class="mt-3 flex items-center justify-between gap-2">
            <Show when={app.items.length > 1}>
              <button type="button" class="btn btn-ghost" onClick={() => applyToAll("format")}>
                Apply to all
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-primary ml-auto"
              onClick={() => markApplied(`Format applied · ${it().target.toUpperCase()}`)}
            >
              Apply format
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

function UpscalePanel() {
  const item = createMemo(() => current());
  const draft = (): UpscaleSettings => app.draft?.upscale ?? defaultUpscale;
  const result = () => {
    const it = item();
    if (!it) return { w: 0, h: 0 };
    return upscaleDims(baseDims(it), draft().scale);
  };
  const applied = () => item() !== null && item()!.ops.upscale !== null;

  const setDenoise = (value: number) =>
    setDraftUpscale({ denoise: Math.min(100, Math.max(0, Math.round(value) || 0)) });
  const setSharpen = (value: number) =>
    setDraftUpscale({ sharpen: Math.min(100, Math.max(0, Math.round(value) || 0)) });

  return (
    <Show when={item()}>
      {(it) => (
        <div class="card motion-down">
          <div class="t-caps mb-2 text-muted">Scale</div>
          <Segmented
            value={String(draft().scale)}
            options={scaleOptions}
            label="Upscale factor"
            onChange={(value) => setDraftUpscale({ scale: Number(value) })}
            class="w-full"
          />

          <div class="t-caps mt-4 mb-2 text-muted">Method</div>
          <Segmented
            value={draft().method}
            options={methodOptions}
            label="Upscale method"
            onChange={(value) => setDraftUpscale({ method: value })}
            class="w-full"
          />
          <div class="t-sm mt-1 mb-3 text-muted">{methodHint[draft().method]}</div>

          <Show when={draft().method !== "pixel"}>
            <div class="flex items-center justify-between">
              <span class="t-caps text-muted">Remove artifacts</span>
              <input
                class="field w-16 text-right"
                type="number"
                min="0"
                max="100"
                value={draft().denoise}
                aria-label="Remove artifacts"
                onChange={(event) => setDenoise(Number(event.currentTarget.value))}
              />
            </div>
            <div class="mt-2">
              <Slider
                min={0}
                max={100}
                value={draft().denoise}
                label="Remove artifacts"
                onInput={setDenoise}
              />
            </div>

            <div class="mt-3 flex items-center justify-between">
              <span class="t-caps text-muted">Sharpen</span>
              <input
                class="field w-16 text-right"
                type="number"
                min="0"
                max="100"
                value={draft().sharpen}
                aria-label="Sharpen"
                onChange={(event) => setSharpen(Number(event.currentTarget.value))}
              />
            </div>
            <div class="mt-2">
              <Slider
                min={0}
                max={100}
                value={draft().sharpen}
                label="Sharpen"
                onInput={setSharpen}
              />
            </div>
          </Show>

          <div class="mt-4 border-t border-rule pt-3">
            <div class="flex items-center justify-between py-1">
              <span class="t-sm text-muted">Output size</span>
              <span class="t-mono">
                {result().w} × {result().h} px
              </span>
            </div>
            <div class="flex items-center justify-between py-1">
              <span class="t-sm text-muted">Status</span>
              <span class={["t-mono", applied() ? "text-matcha-text" : "text-muted"]}>
                {applied() ? "Applied" : "Not applied"}
              </span>
            </div>
          </div>

          <div class="mt-4 flex items-center justify-between gap-2">
            <button
              type="button"
              class="btn btn-ghost"
              disabled={it().ops.upscale === null}
              onClick={resetUpscale}
            >
              Reset
            </button>
            <Show when={app.items.length > 1}>
              <button type="button" class="btn btn-ghost" onClick={() => applyToAll("upscale")}>
                Apply to all
              </button>
            </Show>
            <button type="button" class="btn btn-primary ml-auto" onClick={applyUpscale}>
              Apply upscale
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

function Presets() {
  const [picked, setPicked] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [name, setName] = createSignal("");
  const selected = () => app.presets.find((preset) => preset.id === picked()) ?? null;

  const save = () => {
    savePreset(name());
    setName("");
    setSaving(false);
    setPicked("");
  };

  return (
    <div class="border-b border-rule px-4 py-3">
      <div class="t-caps mb-2 text-muted">Presets</div>
      <div class="flex items-center gap-1.5">
        <select
          class="field min-w-0 flex-1"
          aria-label="Presets"
          value={picked()}
          onChange={(event) => {
            const id = event.currentTarget.value;
            setPicked(id);
            if (id) applyPreset(id);
          }}
        >
          <option value="">Apply preset…</option>
          <For each={app.presets}>
            {(preset) => <option value={preset.id}>{preset.name}</option>}
          </For>
        </select>
        <Show when={selected()}>
          {(preset) => (
            <Show when={!preset().builtin}>
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                aria-label={`Delete preset ${preset().name}`}
                title="Delete preset"
                onClick={() => {
                  deletePreset(preset().id);
                  setPicked("");
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </Show>
          )}
        </Show>
      </div>
      <div class="mt-1.5 flex items-center gap-1.5">
        <Show when={app.items.length > 1}>
          <button
            type="button"
            class="btn btn-ghost"
            disabled={!picked()}
            onClick={() => applyPreset(picked(), true)}
          >
            Apply to all
          </button>
        </Show>
        <button
          type="button"
          class="btn btn-ghost"
          disabled={!current()}
          onClick={() => setSaving(!saving())}
        >
          + Save
        </button>
      </div>
      <Show when={saving()}>
        <form
          class="mt-1.5 flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <input
            class="field min-w-0 flex-1"
            placeholder="Preset name"
            aria-label="Preset name"
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
          <button type="submit" class="btn btn-primary">
            Save
          </button>
        </form>
      </Show>
    </div>
  );
}

export function Inspector() {
  return (
    <aside class="flex w-[348px] shrink-0 flex-col overflow-y-auto border-l border-rule bg-surface">
      <Presets />
      <div class="p-4">
        <Segmented
          value={app.tool}
          options={[
            { value: "crop", label: "Crop" },
            { value: "resize", label: "Resize" },
            { value: "upscale", label: "Upscale" },
            { value: "compress", label: "Compress" },
            { value: "format", label: "Format" },
          ]}
          label="Tool"
          onChange={setTool}
          class="w-full seg-compact"
        />
      </div>
      <div class="px-4 pb-4">
        <Show when={app.tool === "crop"}>
          <CropPanel />
        </Show>
        <Show when={app.tool === "resize"}>
          <ResizePanel />
        </Show>
        <Show when={app.tool === "upscale"}>
          <UpscalePanel />
        </Show>
        <Show when={app.tool === "compress"}>
          <CompressPanel />
        </Show>
        <Show when={app.tool === "format"}>
          <FormatPanel />
        </Show>
      </div>
    </aside>
  );
}
