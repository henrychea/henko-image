use std::io::Cursor;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageFormat, ImageReader,
};
use img_parts::{Bytes, DynImage, ImageEXIF, ImageICC};
use serde::{Deserialize, Serialize};

use crate::upscale::{self, Upscale};

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Crop {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Fit {
    #[serde(rename = "fit")]
    Contain,
    #[serde(rename = "fill")]
    Cover,
    #[serde(rename = "stretch")]
    Stretch,
    #[serde(rename = "none")]
    None,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Resize {
    pub w: u32,
    pub h: u32,
    pub fit: Fit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Jpeg,
    Png,
    Webp,
    Avif,
}

impl Format {
    pub fn ext(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Webp => "webp",
            Self::Avif => "avif",
        }
    }

    pub fn token(self) -> &'static str {
        match self {
            Self::Jpeg => "jpeg",
            Self::Png => "png",
            Self::Webp => "webp",
            Self::Avif => "avif",
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ops {
    pub crop: Option<Crop>,
    pub rotate: u16,
    pub flip_h: bool,
    pub flip_v: bool,
    #[serde(default)]
    pub upscale: Option<Upscale>,
    pub resize: Option<Resize>,
}

pub fn default_png_level() -> u8 {
    1
}

pub fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodeOptions {
    #[serde(default)]
    pub lossless: bool,
    #[serde(default = "default_png_level")]
    pub png_level: u8,
    #[serde(default)]
    pub target_kb: Option<u32>,
    #[serde(default = "default_true")]
    pub strip: bool,
}

impl Default for EncodeOptions {
    fn default() -> Self {
        Self {
            lossless: false,
            png_level: default_png_level(),
            target_kb: None,
            strip: default_true(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct EncodedMeta {
    pub exif: Option<Vec<u8>>,
    pub icc: Option<Vec<u8>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub w: u32,
    pub h: u32,
    pub bytes: u64,
    pub format: String,
    pub meta: Vec<String>,
}

pub fn is_supported(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };
    let extension = extension.to_ascii_lowercase();
    let extension = extension.as_str();
    if matches!(
        extension,
        "jpg" | "jpeg" | "png" | "webp" | "avif" | "tiff" | "tif" | "bmp" | "gif"
    ) {
        return true;
    }
    #[cfg(target_os = "macos")]
    if matches!(extension, "heic" | "heif") {
        return true;
    }
    false
}

#[cfg(target_os = "macos")]
fn is_heic(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .as_deref(),
        Some("heic") | Some("heif")
    )
}

fn load_source(path: &Path) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    if is_heic(path) {
        return sips_png(path);
    }
    std::fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))
}

#[cfg(target_os = "macos")]
fn sips_png(path: &Path) -> Result<Vec<u8>, String> {
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let temp = std::env::temp_dir().join(format!(
        "henko-{stamp}-{}.png",
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let output = std::process::Command::new("/usr/bin/sips")
        .arg("-s")
        .arg("format")
        .arg("png")
        .arg(path)
        .arg("--out")
        .arg(&temp)
        .output()
        .map_err(|e| format!("Cannot convert {}: {e}", path.display()))?;
    let result = if output.status.success() {
        std::fs::read(&temp).map_err(|e| format!("Cannot read converted {}: {e}", path.display()))
    } else {
        Err(format!(
            "Cannot convert {}: {}",
            path.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    };
    let _ = std::fs::remove_file(&temp);
    result
}

fn source_name(path: &Path, format: ImageFormat) -> String {
    #[cfg(target_os = "macos")]
    if is_heic(path) {
        return "heic".to_string();
    }
    format_name(format)
}

pub fn probe(path: &Path) -> Result<Probe, String> {
    let bytes = std::fs::metadata(path)
        .map_err(|e| format!("Cannot read {}: {e}", path.display()))?
        .len();
    let data = load_source(path)?;
    let format = image::guess_format(&data)
        .map_err(|_| format!("Unknown image format: {}", path.display()))?;
    let mut decoder = ImageReader::with_format(Cursor::new(data), format)
        .into_decoder()
        .map_err(|e| format!("Unsupported image {}: {e}", path.display()))?;

    let (mut w, mut h) = decoder.dimensions();
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    if matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    ) {
        std::mem::swap(&mut w, &mut h);
    }

    let mut meta = Vec::new();
    if decoder
        .exif_metadata()
        .map_err(|e| format!("Cannot read metadata: {e}"))?
        .is_some()
    {
        meta.push("EXIF".to_string());
    }
    if decoder
        .xmp_metadata()
        .map_err(|e| format!("Cannot read metadata: {e}"))?
        .is_some()
    {
        meta.push("XMP".to_string());
    }
    if decoder
        .iptc_metadata()
        .map_err(|e| format!("Cannot read metadata: {e}"))?
        .is_some()
    {
        meta.push("IPTC".to_string());
    }
    if decoder
        .icc_profile()
        .map_err(|e| format!("Cannot read profile: {e}"))?
        .is_some()
    {
        meta.push("ICC profile".to_string());
    }

    Ok(Probe {
        w,
        h,
        bytes,
        format: source_name(path, format),
        meta,
    })
}

fn format_name(format: ImageFormat) -> String {
    match format {
        ImageFormat::Jpeg => "jpeg".to_string(),
        ImageFormat::Png => "png".to_string(),
        ImageFormat::WebP => "webp".to_string(),
        ImageFormat::Avif => "avif".to_string(),
        ImageFormat::Tiff => "tiff".to_string(),
        ImageFormat::Bmp => "bmp".to_string(),
        ImageFormat::Gif => "gif".to_string(),
        other => format!("{other:?}").to_lowercase(),
    }
}

pub fn decode_with_meta(path: &Path) -> Result<(DynamicImage, EncodedMeta), String> {
    let data = load_source(path)?;
    let bytes = Bytes::from(data);
    let format = image::guess_format(&bytes)
        .map_err(|_| format!("Unknown image format: {}", path.display()))?;
    let mut decoder = ImageReader::with_format(Cursor::new(bytes.clone()), format)
        .into_decoder()
        .map_err(|e| format!("Unsupported image {}: {e}", path.display()))?;

    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut meta = EncodedMeta::default();
    if let Ok(Some(container)) = DynImage::from_bytes(bytes.clone()) {
        meta.icc = container.icc_profile().map(|value| value.to_vec());
        meta.exif = container.exif().map(|value| value.to_vec());
    }
    if meta.icc.is_none() {
        meta.icc = decoder.icc_profile().ok().flatten();
    }
    if meta.exif.is_none() {
        meta.exif = decoder
            .exif_metadata()
            .ok()
            .flatten()
            .map(strip_exif_prefix);
    }

    let mut image = DynamicImage::from_decoder(decoder)
        .map_err(|e| format!("Cannot decode {}: {e}", path.display()))?;
    image.apply_orientation(orientation);

    if orientation != Orientation::NoTransforms {
        if let Some(exif) = meta.exif.as_mut() {
            if Orientation::remove_from_exif_chunk(exif).is_none() {
                meta.exif = None;
            }
        }
    }

    Ok((image, meta))
}

fn strip_exif_prefix(exif: Vec<u8>) -> Vec<u8> {
    const PREFIX: &[u8] = b"Exif\0\0";
    if exif.starts_with(PREFIX) {
        exif[PREFIX.len()..].to_vec()
    } else {
        exif
    }
}

pub fn transform(image: DynamicImage, ops: &Ops) -> DynamicImage {
    let mut image = image;

    if let Some(crop) = ops.crop {
        let (width, height) = (image.width(), image.height());
        let x = (crop.x.clamp(0.0, 1.0) * width as f32).round() as u32;
        let y = (crop.y.clamp(0.0, 1.0) * height as f32).round() as u32;
        let x = x.min(width.saturating_sub(1));
        let y = y.min(height.saturating_sub(1));
        let crop_w = ((crop.w.clamp(0.0, 1.0) * width as f32).round() as u32)
            .max(1)
            .min(width - x);
        let crop_h = ((crop.h.clamp(0.0, 1.0) * height as f32).round() as u32)
            .max(1)
            .min(height - y);
        image = image.crop_imm(x, y, crop_w, crop_h);
    }

    image = match ops.rotate % 360 {
        90 => image.rotate90(),
        180 => image.rotate180(),
        270 => image.rotate270(),
        _ => image,
    };

    if ops.flip_h {
        image = image.fliph();
    }
    if ops.flip_v {
        image = image.flipv();
    }

    if let Some(upscale) = ops.upscale {
        image = upscale::apply(&image, &upscale);
    }

    if let Some(resize) = ops.resize {
        let (width, height) = resize_target(image.width(), image.height(), &resize);
        if resize.fit != Fit::None {
            image = image.resize_exact(width, height, FilterType::Lanczos3);
        }
    }

    image
}

fn resize_target(width: u32, height: u32, resize: &Resize) -> (u32, u32) {
    if resize.fit == Fit::None {
        return (width, height);
    }
    let target_w = resize.w.max(1);
    let target_h = resize.h.max(1);
    let aspect = width as f64 / height as f64;
    let target_aspect = target_w as f64 / target_h as f64;
    match resize.fit {
        Fit::Stretch => (target_w, target_h),
        Fit::Contain => {
            if target_aspect > aspect {
                (round_dim(target_h as f64 * aspect), target_h)
            } else {
                (target_w, round_dim(target_w as f64 / aspect))
            }
        }
        Fit::Cover => {
            if target_aspect < aspect {
                (round_dim(target_h as f64 * aspect), target_h)
            } else {
                (target_w, round_dim(target_w as f64 / aspect))
            }
        }
        Fit::None => (width, height),
    }
}

fn round_dim(value: f64) -> u32 {
    (value.round() as u32).max(1)
}

pub fn encode_with_options(
    image: &DynamicImage,
    format: Format,
    quality: u8,
    opts: EncodeOptions,
    meta: &EncodedMeta,
) -> Result<(Vec<u8>, u8), String> {
    let quality = quality.clamp(1, 100);
    let size_search =
        matches!(format, Format::Jpeg | Format::Avif) || (format == Format::Webp && !opts.lossless);
    if let Some(target_kb) = opts.target_kb.filter(|value| *value >= 1) {
        if size_search {
            return search_quality(image, format, target_kb, &opts, meta);
        }
    }
    Ok((encode_bytes(image, format, quality, &opts, meta)?, quality))
}

fn search_quality(
    image: &DynamicImage,
    format: Format,
    target_kb: u32,
    opts: &EncodeOptions,
    meta: &EncodedMeta,
) -> Result<(Vec<u8>, u8), String> {
    let limit = target_kb as usize * 1024;
    let (mut low, mut high) = (1u8, 100u8);
    let mut best: Option<(Vec<u8>, u8)> = None;

    for _ in 0..7 {
        if low > high {
            break;
        }
        let quality = low + (high - low) / 2;
        let bytes = encode_bytes(image, format, quality, opts, meta)?;
        if bytes.len() <= limit {
            best = Some((bytes, quality));
            low = quality + 1;
        } else {
            high = quality - 1;
        }
    }

    match best {
        Some(found) => Ok(found),
        None => Ok((encode_bytes(image, format, 1, opts, meta)?, 1)),
    }
}

fn encode_bytes(
    image: &DynamicImage,
    format: Format,
    quality: u8,
    opts: &EncodeOptions,
    meta: &EncodedMeta,
) -> Result<Vec<u8>, String> {
    let quality = quality.clamp(1, 100);
    let (width, height) = (image.width(), image.height());
    let mut out = Vec::new();

    match format {
        Format::Jpeg => {
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)
                .write_image(
                    image.to_rgb8().as_raw(),
                    width,
                    height,
                    ExtendedColorType::Rgb8,
                )
                .map_err(|e| format!("JPEG encode failed: {e}"))?;
        }
        Format::Png => {
            let compression = match opts.png_level {
                0 => image::codecs::png::CompressionType::Fast,
                2 => image::codecs::png::CompressionType::Best,
                _ => image::codecs::png::CompressionType::Default,
            };
            image::codecs::png::PngEncoder::new_with_quality(
                &mut out,
                compression,
                image::codecs::png::FilterType::Adaptive,
            )
            .write_image(
                image.to_rgba8().as_raw(),
                width,
                height,
                ExtendedColorType::Rgba8,
            )
            .map_err(|e| format!("PNG encode failed: {e}"))?;
        }
        Format::Webp => {
            let rgba = image.to_rgba8();
            let encoder = webp::Encoder::from_rgba(rgba.as_raw(), width, height);
            if opts.lossless {
                out.extend_from_slice(&encoder.encode_lossless());
            } else {
                out.extend_from_slice(&encoder.encode(quality as f32));
            }
        }
        Format::Avif => {
            image::codecs::avif::AvifEncoder::new_with_speed_quality(&mut out, 6, quality)
                .write_image(
                    image.to_rgba8().as_raw(),
                    width,
                    height,
                    ExtendedColorType::Rgba8,
                )
                .map_err(|e| format!("AVIF encode failed: {e}"))?;
        }
    }

    if opts.strip {
        return Ok(out);
    }
    Ok(embed_metadata(out, meta))
}

fn embed_metadata(bytes: Vec<u8>, meta: &EncodedMeta) -> Vec<u8> {
    if meta.exif.is_none() && meta.icc.is_none() {
        return bytes;
    }
    let input = Bytes::from(bytes);
    let Ok(Some(mut container)) = DynImage::from_bytes(input.clone()) else {
        return input.to_vec();
    };
    if let Some(icc) = meta.icc.clone() {
        container.set_icc_profile(Some(Bytes::from(icc)));
    }
    if let Some(exif) = meta.exif.clone() {
        container.set_exif(Some(Bytes::from(exif)));
    }
    container.encoder().bytes().to_vec()
}

pub fn preview_reference(image: &DynamicImage) -> Vec<u8> {
    let rgba = image.to_rgba8();
    webp::Encoder::from_rgba(rgba.as_raw(), image.width(), image.height())
        .encode(92.0)
        .to_vec()
}

pub fn resolve_name(pattern: &str, source: &Path, w: u32, h: u32, format: Format) -> String {
    let stem = source
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("image");
    let date = today();
    let resolved = pattern
        .replace("{name}", stem)
        .replace("{w}", &w.to_string())
        .replace("{h}", &h.to_string())
        .replace("{format}", format.token())
        .replace("{date}", &date);
    let cleaned: String = resolved
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | '\0') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let base = cleaned.trim().trim_matches('.').to_string();
    let base = if base.is_empty() {
        format!("{stem}_{w}x{h}")
    } else {
        base
    };
    format!("{base}.{}", format.ext())
}

fn today() -> String {
    let days = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| (elapsed.as_secs() / 86_400) as i64)
        .unwrap_or(0);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    format!("{year:04}-{month:02}-{day:02}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use image::{GenericImageView, Rgb, RgbImage, Rgba, RgbaImage};

    fn temp_path(extension: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "henko-test-{stamp}-{}.{extension}",
            SEQ.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn sample() -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_pixel(40, 20, Rgb([120, 60, 30])))
    }

    fn sample_ops() -> Ops {
        Ops {
            crop: Some(Crop {
                x: 0.25,
                y: 0.25,
                w: 0.5,
                h: 0.5,
            }),
            rotate: 90,
            flip_h: true,
            flip_v: false,
            upscale: None,
            resize: Some(Resize {
                w: 5,
                h: 10,
                fit: Fit::Stretch,
            }),
        }
    }

    fn noise(width: u32, height: u32) -> DynamicImage {
        let mut pixels = RgbImage::new(width, height);
        let mut state: u32 = 12_345;
        for pixel in pixels.pixels_mut() {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *pixel = Rgb([(state >> 24) as u8, (state >> 16) as u8, (state >> 8) as u8]);
        }
        DynamicImage::ImageRgb8(pixels)
    }

    fn exif_with_orientation(orientation: u16) -> Vec<u8> {
        let mut exif = Vec::new();
        exif.extend_from_slice(b"II\x2A\x00");
        exif.extend_from_slice(&8u32.to_le_bytes());
        exif.extend_from_slice(&1u16.to_le_bytes());
        exif.extend_from_slice(&0x0112u16.to_le_bytes());
        exif.extend_from_slice(&3u16.to_le_bytes());
        exif.extend_from_slice(&1u32.to_le_bytes());
        exif.extend_from_slice(&orientation.to_le_bytes());
        exif.extend_from_slice(&0u16.to_le_bytes());
        exif.extend_from_slice(&0u32.to_le_bytes());
        exif
    }

    fn encode_plain(image: &DynamicImage, format: Format, quality: u8) -> Vec<u8> {
        encode_with_options(
            image,
            format,
            quality,
            EncodeOptions::default(),
            &EncodedMeta::default(),
        )
        .expect("encode")
        .0
    }

    fn with_metadata(bytes: &[u8], exif: &[u8], icc: &[u8]) -> Vec<u8> {
        let mut container = DynImage::from_bytes(Bytes::copy_from_slice(bytes))
            .expect("container parse")
            .expect("container format");
        container.set_icc_profile(Some(Bytes::copy_from_slice(icc)));
        container.set_exif(Some(Bytes::copy_from_slice(exif)));
        container.encoder().bytes().to_vec()
    }

    #[test]
    fn crop_rotate_resize_dimensions() {
        let output = transform(sample(), &sample_ops());
        assert_eq!(output.dimensions(), (5, 10));
    }

    #[test]
    fn upscale_runs_before_resize() {
        let mut ops = sample_ops();
        ops.resize = None;
        ops.upscale = Some(Upscale {
            scale: 2.0,
            method: crate::upscale::UpscaleMethod::Clean,
            denoise: 20,
            sharpen: 10,
        });
        let output = transform(sample(), &ops);
        assert_eq!(output.dimensions(), (20, 40));

        let mut ordered = ops;
        ordered.resize = Some(Resize {
            w: 5,
            h: 10,
            fit: Fit::Stretch,
        });
        let resized = transform(sample(), &ordered);
        assert_eq!(resized.dimensions(), (5, 10));
    }

    #[test]
    fn encodes_every_format() {
        let output = transform(sample(), &sample_ops());
        for (format, image_format) in [
            (Format::Jpeg, ImageFormat::Jpeg),
            (Format::Png, ImageFormat::Png),
            (Format::Webp, ImageFormat::WebP),
        ] {
            let bytes = encode_plain(&output, format, 80);
            assert!(!bytes.is_empty());
            let decoded = image::load_from_memory_with_format(&bytes, image_format)
                .expect("decode encoded image");
            assert_eq!(decoded.dimensions(), (5, 10));
        }
        let avif = encode_plain(&output, Format::Avif, 80);
        assert!(!avif.is_empty());
    }

    #[test]
    fn decodes_tiff_bmp_gif() {
        let image = sample();
        for (image_format, extension, name) in [
            (ImageFormat::Tiff, "tiff", "tiff"),
            (ImageFormat::Bmp, "bmp", "bmp"),
            (ImageFormat::Gif, "gif", "gif"),
        ] {
            let path = temp_path(extension);
            image
                .save_with_format(&path, image_format)
                .expect("write source image");
            let decoded = decode_with_meta(&path).expect("decode source image").0;
            assert_eq!(decoded.dimensions(), (40, 20));
            let probed = probe(&path).expect("probe source image");
            assert_eq!(probed.format, name);
            assert_eq!((probed.w, probed.h), (40, 20));
            let _ = std::fs::remove_file(&path);
        }
    }

    #[test]
    fn png_compression_levels_are_valid() {
        let image = noise(64, 64);
        let mut sizes = Vec::new();
        for level in [0u8, 1, 2] {
            let opts = EncodeOptions {
                png_level: level,
                ..EncodeOptions::default()
            };
            let (bytes, used) =
                encode_with_options(&image, Format::Png, 80, opts, &EncodedMeta::default())
                    .expect("encode png");
            assert_eq!(used, 80);
            let decoded =
                image::load_from_memory_with_format(&bytes, ImageFormat::Png).expect("decode png");
            assert_eq!(decoded.dimensions(), (64, 64));
            sizes.push(bytes.len());
        }
        assert!(sizes[2] <= sizes[0]);
    }

    #[test]
    fn webp_lossless_keeps_pixels() {
        let mut pixels = RgbaImage::new(32, 16);
        for (x, y, pixel) in pixels.enumerate_pixels_mut() {
            *pixel = Rgba([
                (x * 7) as u8,
                (y * 11) as u8,
                ((x + y) * 5) as u8,
                if x % 2 == 0 { 200 } else { 255 },
            ]);
        }
        let image = DynamicImage::ImageRgba8(pixels);
        let opts = EncodeOptions {
            lossless: true,
            ..EncodeOptions::default()
        };
        let (bytes, used) =
            encode_with_options(&image, Format::Webp, 70, opts, &EncodedMeta::default())
                .expect("encode webp lossless");
        assert_eq!(used, 70);
        let decoded =
            image::load_from_memory_with_format(&bytes, ImageFormat::WebP).expect("decode webp");
        assert_eq!(
            decoded.to_rgba8().into_raw(),
            image.to_rgba8().into_raw(),
            "lossless webp must round-trip pixels"
        );
    }

    #[test]
    fn target_size_lowers_quality() {
        let image = noise(256, 256);
        let opts = EncodeOptions {
            target_kb: Some(12),
            ..EncodeOptions::default()
        };
        let (bytes, used) =
            encode_with_options(&image, Format::Jpeg, 100, opts, &EncodedMeta::default())
                .expect("encode jpeg");
        assert!(bytes.len() <= 12 * 1024, "size {} over target", bytes.len());
        assert!(used < 100, "quality should drop, got {used}");

        let tight = EncodeOptions {
            target_kb: Some(1),
            ..EncodeOptions::default()
        };
        let (bytes, used) =
            encode_with_options(&image, Format::Jpeg, 100, tight, &EncodedMeta::default())
                .expect("encode jpeg");
        assert_eq!(used, 1);
        assert!(!bytes.is_empty());
    }

    #[test]
    fn metadata_is_kept_or_stripped() {
        let image = sample();
        let exif = exif_with_orientation(1);
        let icc = b"henko-test-icc-profile";

        for (format, extension) in [
            (Format::Jpeg, "jpg"),
            (Format::Png, "png"),
            (Format::Webp, "webp"),
        ] {
            let encoded = encode_plain(&image, format, 80);
            let source = with_metadata(&encoded, &exif, icc);
            let path = temp_path(extension);
            std::fs::write(&path, &source).expect("write source");

            let (decoded, meta) = decode_with_meta(&path).expect("decode source");
            assert_eq!(decoded.dimensions(), (40, 20));
            assert_eq!(meta.exif.as_deref(), Some(exif.as_slice()));
            assert_eq!(meta.icc.as_deref(), Some(icc.as_slice()));

            let keep = EncodeOptions {
                strip: false,
                ..EncodeOptions::default()
            };
            let (kept_bytes, _) =
                encode_with_options(&decoded, format, 80, keep, &meta).expect("encode kept");
            let kept = DynImage::from_bytes(Bytes::from(kept_bytes))
                .expect("parse kept")
                .expect("kept container");
            assert_eq!(kept.exif().as_deref(), Some(exif.as_slice()));
            assert_eq!(kept.icc_profile().as_deref(), Some(icc.as_slice()));

            let strip = EncodeOptions {
                strip: true,
                ..EncodeOptions::default()
            };
            let (stripped_bytes, _) =
                encode_with_options(&decoded, format, 80, strip, &meta).expect("encode stripped");
            let stripped = DynImage::from_bytes(Bytes::from(stripped_bytes))
                .expect("parse stripped")
                .expect("stripped container");
            assert!(stripped.exif().is_none());
            assert!(stripped.icc_profile().is_none());

            let _ = std::fs::remove_file(&path);
        }
    }

    #[test]
    fn rotation_clears_exif_orientation() {
        let image = sample();
        let exif = exif_with_orientation(6);
        let encoded = encode_plain(&image, Format::Jpeg, 90);
        let source = with_metadata(&encoded, &exif, b"henko-icc");
        let path = temp_path("jpg");
        std::fs::write(&path, &source).expect("write source");

        let (decoded, meta) = decode_with_meta(&path).expect("decode source");
        assert_eq!(decoded.dimensions(), (20, 40));
        let patched = meta.exif.expect("exif kept");
        assert_eq!(
            Orientation::from_exif_chunk(&patched),
            Some(Orientation::NoTransforms)
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn formats_are_supported_by_extension() {
        for name in [
            "a.jpg", "a.JPEG", "a.png", "a.webp", "a.avif", "a.tiff", "a.tif", "a.bmp", "a.gif",
        ] {
            assert!(is_supported(Path::new(name)), "{name} should be supported");
        }
        assert!(!is_supported(Path::new("a.txt")));
        assert!(!is_supported(Path::new("a")));
        #[cfg(target_os = "macos")]
        assert!(is_supported(Path::new("a.heic")));
    }
}
