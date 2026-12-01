mod pipeline;
mod upscale;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use pipeline::{EncodeOptions, Format, Ops};
use serde::{Deserialize, Serialize};
use tauri::Emitter;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    bytes_len: usize,
    data: String,
    width: u32,
    height: u32,
    used_quality: u8,
    reference_data: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportJob {
    path: String,
    ops: Ops,
    quality: u8,
    format: Format,
    #[serde(default)]
    lossless: bool,
    #[serde(default = "pipeline::default_png_level")]
    png_level: u8,
    #[serde(default)]
    target_kb: Option<u32>,
    #[serde(default = "pipeline::default_true")]
    strip: bool,
}

impl ExportJob {
    fn encode_options(&self) -> EncodeOptions {
        EncodeOptions {
            lossless: self.lossless,
            png_level: self.png_level,
            target_kb: self.target_kb,
            strip: self.strip,
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExportResult {
    path: String,
    out: String,
    status: String,
    bytes_in: u64,
    bytes_out: u64,
    error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExportProgress {
    index: usize,
    total: usize,
    name: String,
    status: String,
    bytes_out: u64,
}

#[tauri::command]
async fn probe(path: String) -> Result<pipeline::Probe, String> {
    tauri::async_runtime::spawn_blocking(move || pipeline::probe(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn preview(
    path: String,
    ops: Ops,
    quality: u8,
    format: Format,
    lossless: Option<bool>,
    png_level: Option<u8>,
    target_kb: Option<u32>,
    strip: Option<bool>,
    include_reference: Option<bool>,
) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let opts = EncodeOptions {
            lossless: lossless.unwrap_or(false),
            png_level: png_level.unwrap_or_else(pipeline::default_png_level),
            target_kb,
            strip: strip.unwrap_or(true),
        };
        let (image, meta) = pipeline::decode_with_meta(Path::new(&path))?;
        let image = pipeline::transform(image, &ops);
        let (bytes, used_quality) =
            pipeline::encode_with_options(&image, format, quality, opts, &meta)?;
        let reference_data = if include_reference.unwrap_or(false) {
            Some(base64(&pipeline::preview_reference(&image)))
        } else {
            None
        };
        Ok(Preview {
            bytes_len: bytes.len(),
            data: base64(&bytes),
            width: image.width(),
            height: image.height(),
            used_quality,
            reference_data,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn expand_paths(paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || expand_paths_sync(paths))
        .await
        .map_err(|e| e.to_string())
}

fn expand_paths_sync(paths: Vec<String>) -> Vec<String> {
    let mut found = Vec::new();
    for raw in paths {
        let path = PathBuf::from(raw);
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_file() {
            found.push(path.to_string_lossy().into_owned());
        } else if meta.is_dir() {
            walk(&path, &mut found);
        }
    }
    found.sort();
    found.dedup();
    found
}

fn walk(dir: &Path, found: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            walk(&path, found);
        } else if meta.is_file() && pipeline::is_supported(&path) {
            found.push(path.to_string_lossy().into_owned());
        }
    }
}

#[tauri::command]
async fn export(
    app: tauri::AppHandle,
    jobs: Vec<ExportJob>,
    out_dir: String,
    pattern: String,
    overwrite: bool,
) -> Result<Vec<ExportResult>, String> {
    let dir = PathBuf::from(&out_dir);
    if !dir.is_dir() {
        return Err(format!("Output folder does not exist: {out_dir}"));
    }
    tauri::async_runtime::spawn_blocking(move || run_export(app, jobs, dir, pattern, overwrite))
        .await
        .map_err(|e| e.to_string())
}

fn run_export(
    app: tauri::AppHandle,
    jobs: Vec<ExportJob>,
    out_dir: PathBuf,
    pattern: String,
    overwrite: bool,
) -> Vec<ExportResult> {
    let total = jobs.len();
    if total == 0 {
        return Vec::new();
    }
    let next = AtomicUsize::new(0);
    let results = Mutex::new(Vec::with_capacity(total));
    let workers = total.min(4);

    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, Ordering::SeqCst);
                if index >= total {
                    break;
                }
                let job = &jobs[index];
                let source_name = Path::new(&job.path)
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or_default()
                    .to_string();
                let result = export_one(job, &out_dir, &pattern, overwrite);
                let name = if result.out.is_empty() {
                    source_name
                } else {
                    Path::new(&result.out)
                        .file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or_default()
                        .to_string()
                };
                let _ = app.emit(
                    "export-progress",
                    ExportProgress {
                        index: index + 1,
                        total,
                        name,
                        status: result.status.clone(),
                        bytes_out: result.bytes_out,
                    },
                );
                results.lock().expect("result lock").push((index, result));
            });
        }
    });

    let mut collected = results.into_inner().expect("result lock");
    collected.sort_by_key(|(index, _)| *index);
    collected.into_iter().map(|(_, result)| result).collect()
}

fn export_one(job: &ExportJob, out_dir: &Path, pattern: &str, overwrite: bool) -> ExportResult {
    let source = Path::new(&job.path);
    let bytes_in = std::fs::metadata(source)
        .map(|meta| meta.len())
        .unwrap_or(0);
    let fail = |error: String| ExportResult {
        path: job.path.clone(),
        out: String::new(),
        status: "failed".to_string(),
        bytes_in,
        bytes_out: 0,
        error: Some(error),
    };

    let (image, meta) = match pipeline::decode_with_meta(source) {
        Ok(decoded) => decoded,
        Err(error) => return fail(error),
    };
    let image = pipeline::transform(image, &job.ops);
    let encoded = match pipeline::encode_with_options(
        &image,
        job.format,
        job.quality,
        job.encode_options(),
        &meta,
    ) {
        Ok((bytes, _)) => bytes,
        Err(error) => return fail(error),
    };
    let name = pipeline::resolve_name(pattern, source, image.width(), image.height(), job.format);
    let out = out_dir.join(name);
    let out_string = out.to_string_lossy().into_owned();

    if out.exists() && !overwrite {
        return ExportResult {
            path: job.path.clone(),
            out: out_string,
            status: "skipped".to_string(),
            bytes_in,
            bytes_out: 0,
            error: None,
        };
    }

    match std::fs::write(&out, &encoded) {
        Ok(()) => ExportResult {
            path: job.path.clone(),
            out: out_string,
            status: "written".to_string(),
            bytes_in,
            bytes_out: encoded.len() as u64,
            error: None,
        },
        Err(error) => fail(format!("Cannot write {out_string}: {error}")),
    }
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let value = (first << 16) | (second << 8) | third;
        out.push(TABLE[(value >> 18) as usize & 63] as char);
        out.push(TABLE[(value >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(value >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[value as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            probe,
            preview,
            expand_paths,
            export
        ])
        .run(tauri::generate_context!("tauri.conf.json"))
        .expect("failed to start Henko");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    fn temp_dir() -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "henko-expand-{stamp}-{}",
            SEQ.fetch_add(1, Ordering::Relaxed)
        ))
    }

    #[test]
    fn expand_paths_walks_nested_dirs() {
        let root = temp_dir();
        let nested = root.join("nested");
        let deep = nested.join("deep");
        let hidden_dir = root.join(".hidden");
        std::fs::create_dir_all(&deep).expect("make deep dir");
        std::fs::create_dir_all(&hidden_dir).expect("make hidden dir");

        let files = [
            root.join("a.png"),
            nested.join("b.JPG"),
            deep.join("c.webp"),
            root.join("skip.txt"),
            root.join(".hidden.png"),
            hidden_dir.join("d.gif"),
        ];
        for file in &files {
            std::fs::write(file, b"x").expect("write file");
        }

        let found = expand_paths_sync(vec![root.to_string_lossy().into_owned()]);
        let expected: Vec<String> = vec![
            root.join("a.png").to_string_lossy().into_owned(),
            nested.join("b.JPG").to_string_lossy().into_owned(),
            deep.join("c.webp").to_string_lossy().into_owned(),
        ];
        let mut expected = expected;
        expected.sort();
        assert_eq!(found, expected);

        let twice = expand_paths_sync(vec![
            root.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
            root.join("a.png").to_string_lossy().into_owned(),
        ]);
        assert_eq!(twice, expected);

        let _ = std::fs::remove_dir_all(&root);
    }
}
