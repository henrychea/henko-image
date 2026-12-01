export type Tool = "crop" | "resize" | "upscale" | "compress" | "format";
export type Fmt = "jpeg" | "png" | "webp" | "avif";
export type Fit = "fit" | "fill" | "stretch" | "none";
export type UpscaleMethod = "clean" | "sharp" | "pixel";
export type Theme = "light" | "dark" | "system";
export type Status = "ready" | "editing" | "done";
export type PngLevel = 0 | 1 | 2;

export type Crop = { x: number; y: number; w: number; h: number };
export type Resize = { w: number; h: number; fit: Fit };
export type Upscale = { scale: number; method: UpscaleMethod; denoise: number; sharpen: number };

export type Ops = {
  crop: Crop | null;
  rotate: number;
  flipH: boolean;
  flipV: boolean;
  upscale: Upscale | null;
  resize: Resize | null;
};

export type Probe = {
  w: number;
  h: number;
  bytes: number;
  format: string;
  meta: string[];
};

export type Preview = {
  key: string;
  bytes: number;
  url: string;
  width: number;
  height: number;
  usedQuality: number;
  referenceUrl: string | null;
};

export type Item = {
  id: string;
  path: string;
  name: string;
  w: number;
  h: number;
  bytes: number;
  srcFormat: string;
  url: string;
  meta: string[];
  ops: Ops;
  quality: number;
  target: Fmt;
  lossless: boolean;
  pngLevel: PngLevel;
  targetKb: number | null;
  strip: boolean;
  status: Status;
  preview: Preview | null;
  upscalePreview: Preview | null;
  outBytes: number;
};

export type Settings = {
  theme: Theme;
  defaultFormat: Fmt;
  defaultQuality: number;
  defaultFit: Fit;
  rememberOutDir: boolean;
  stripByDefault: boolean;
  preserveWindow: boolean;
  outDir: string;
  pattern: string;
};

export type Preset = {
  id: string;
  name: string;
  resize: Resize | null;
  upscale: Upscale | null;
  quality: number;
  target: Fmt;
  lossless: boolean;
  pngLevel: PngLevel;
  targetKb: number | null;
  strip: boolean;
  builtin?: boolean;
};

export type ExportJob = {
  path: string;
  ops: Ops;
  quality: number;
  format: Fmt;
  lossless: boolean;
  pngLevel: PngLevel;
  targetKb: number | null;
  strip: boolean;
};

export type ExportResult = {
  path: string;
  out: string;
  status: "written" | "skipped" | "failed";
  bytesIn: number;
  bytesOut: number;
  error: string | null;
};

export type Progress = {
  index: number;
  total: number;
  name: string;
  status: string;
  bytesOut: number;
};

export type Draft = {
  id: string;
  crop: Crop;
  aspect: number | null;
  resize: Resize;
  upscale: Upscale;
};
