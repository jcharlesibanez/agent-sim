//! Discovering GGUF model files on disk and estimating their VRAM footprint.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct ModelInfo {
    /// Stable id: file stem, e.g. `qwen2.5-3b-instruct-q4_k_m`.
    pub id: String,
    pub path: PathBuf,
    pub size_bytes: u64,
    /// Rough estimate of VRAM needed with full GPU offload at `ctx` tokens.
    pub est_vram_bytes: u64,
}

/// Rough VRAM estimate: weights + ~15% for compute buffers + KV cache.
/// KV cache is approximated as proportional to model size (bigger models have
/// more layers / wider heads), ~1.5% of weights per 1k context tokens with the
/// default f16 cache. Deliberately conservative; used only for pool budgeting.
pub fn estimate_vram(size_bytes: u64, ctx: u32) -> u64 {
    let weights = size_bytes as f64;
    let kv = weights * 0.015 * (ctx as f64 / 1024.0);
    (weights * 1.15 + kv) as u64
}

/// Recursively finds `*.gguf` files under `dir`. Skips multimodal projector
/// files (`mmproj*`) and non-first shards of split models.
pub fn scan_models(dir: &Path, ctx: u32) -> std::io::Result<Vec<ModelInfo>> {
    let mut out = Vec::new();
    walk(dir, &mut out, ctx)?;
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

fn walk(dir: &Path, out: &mut Vec<ModelInfo>, ctx: u32) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let ft = entry.file_type()?;
        if ft.is_dir() {
            walk(&path, out, ctx)?;
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if !name.ends_with(".gguf") || name.starts_with("mmproj") {
            continue;
        }
        // Split models: keep only "...-00001-of-0000N.gguf".
        if let Some(idx) = name.find("-of-") {
            if !name[..idx].ends_with("00001") {
                continue;
            }
        }
        let size_bytes = entry.metadata()?.len();
        let id = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        out.push(ModelInfo { id, path, size_bytes, est_vram_bytes: estimate_vram(size_bytes, ctx) });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_gguf_and_skips_shards_and_mmproj() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("sub")).unwrap();
        for f in [
            "a.gguf",
            "sub/b-Q4_K_M.gguf",
            "mmproj-x.gguf",
            "big-00001-of-00002.gguf",
            "big-00002-of-00002.gguf",
            "notes.txt",
        ] {
            std::fs::write(d.path().join(f), b"1234").unwrap();
        }
        let ids: Vec<_> = scan_models(d.path(), 4096).unwrap().into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["a", "b-Q4_K_M", "big-00001-of-00002"]);
    }

    #[test]
    fn vram_estimate_grows_with_ctx() {
        assert!(estimate_vram(2_000_000_000, 8192) > estimate_vram(2_000_000_000, 2048));
    }
}
