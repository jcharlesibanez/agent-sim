//! ModelPool: runs one `llama-server` process per loaded GGUF and keeps the
//! set of loaded models within a VRAM budget, evicting least-recently-used.

use crate::catalog::estimate_vram;
use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PoolConfig {
    /// Directory containing `llama-server` and its shared libraries.
    pub llama_dir: PathBuf,
    /// Total VRAM the pool may use, in bytes.
    pub vram_budget_bytes: u64,
    /// How long to wait for a model to finish loading.
    pub load_timeout: Duration,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadOptions {
    pub ctx: u32,
    /// Layers to offload to GPU; 999 = all.
    pub gpu_layers: u32,
    /// Parallel decoding slots (agents sharing one model concurrently).
    pub parallel: u32,
}

impl Default for LoadOptions {
    fn default() -> Self {
        Self { ctx: 4096, gpu_layers: 999, parallel: 1 }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LoadedModel {
    pub id: String,
    pub path: PathBuf,
    pub port: u16,
    pub base_url: String,
    pub est_vram_bytes: u64,
    pub opts: LoadOptions,
}

struct Entry {
    info: LoadedModel,
    child: Child,
    log: Arc<Mutex<VecDeque<String>>>,
}

#[derive(Default)]
struct Inner {
    entries: HashMap<String, Entry>,
    /// Front = least recently used.
    lru: VecDeque<String>,
}

#[derive(Clone)]
pub struct ModelPool {
    cfg: Arc<PoolConfig>,
    inner: Arc<Mutex<Inner>>,
    http: reqwest::Client,
}

const LOG_LINES: usize = 200;

impl ModelPool {
    pub fn new(cfg: PoolConfig) -> Result<Self> {
        let bin = cfg.llama_dir.join("llama-server");
        if !bin.exists() {
            bail!("llama-server not found at {} (run scripts/fetch-llama.sh)", bin.display());
        }
        Ok(Self { cfg: Arc::new(cfg), inner: Default::default(), http: reqwest::Client::new() })
    }

    pub fn config(&self) -> &PoolConfig {
        &self.cfg
    }

    pub async fn loaded(&self) -> Vec<LoadedModel> {
        let inner = self.inner.lock().await;
        inner.lru.iter().filter_map(|id| inner.entries.get(id)).map(|e| e.info.clone()).collect()
    }

    /// Returns the loaded model, marking it most-recently-used, or None.
    pub async fn get(&self, id: &str) -> Option<LoadedModel> {
        let mut inner = self.inner.lock().await;
        let info = inner.entries.get(id)?.info.clone();
        touch(&mut inner.lru, id);
        Some(info)
    }

    /// Loads a model (or returns it if already loaded), evicting LRU models
    /// as needed to stay within the VRAM budget.
    pub async fn load(&self, id: &str, path: &Path, opts: LoadOptions) -> Result<LoadedModel> {
        if let Some(m) = self.get(id).await {
            return Ok(m);
        }
        let size = std::fs::metadata(path).with_context(|| format!("model file {}", path.display()))?.len();
        let need = estimate_vram(size, opts.ctx * opts.parallel.max(1));
        if need > self.cfg.vram_budget_bytes {
            bail!(
                "model {id} needs ~{:.1} GB VRAM, budget is {:.1} GB",
                gb(need),
                gb(self.cfg.vram_budget_bytes)
            );
        }

        // Evict until it fits.
        loop {
            let victim = {
                let inner = self.inner.lock().await;
                let used: u64 = inner.entries.values().map(|e| e.info.est_vram_bytes).sum();
                if used + need <= self.cfg.vram_budget_bytes {
                    break;
                }
                inner.lru.front().cloned()
            };
            match victim {
                Some(v) => {
                    tracing::info!("evicting {v} to make room for {id}");
                    self.unload(&v).await?;
                }
                None => break,
            }
        }

        let port = free_port()?;
        let mut child = Command::new(self.cfg.llama_dir.join("llama-server"))
            .env("LD_LIBRARY_PATH", &self.cfg.llama_dir)
            .arg("-m").arg(path)
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            .args(["-c", &(opts.ctx * opts.parallel.max(1)).to_string()])
            .args(["-ngl", &opts.gpu_layers.to_string()])
            .args(["-np", &opts.parallel.max(1).to_string()])
            .arg("--jinja")
            .arg("--no-webui")
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .context("spawning llama-server")?;

        let log = Arc::new(Mutex::new(VecDeque::with_capacity(LOG_LINES)));
        if let Some(stderr) = child.stderr.take() {
            let log = log.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let mut l = log.lock().await;
                    if l.len() == LOG_LINES {
                        l.pop_front();
                    }
                    l.push_back(line);
                }
            });
        }

        let base_url = format!("http://127.0.0.1:{port}");
        if let Err(e) = self.wait_healthy(&base_url, &mut child).await {
            let _ = child.kill().await;
            let tail: Vec<String> = log.lock().await.iter().rev().take(15).rev().cloned().collect();
            return Err(e.context(format!("llama-server output:\n{}", tail.join("\n"))));
        }

        let info = LoadedModel {
            id: id.to_string(),
            path: path.to_path_buf(),
            port,
            base_url,
            est_vram_bytes: need,
            opts,
        };
        let mut inner = self.inner.lock().await;
        inner.entries.insert(id.to_string(), Entry { info: info.clone(), child, log });
        touch(&mut inner.lru, id);
        Ok(info)
    }

    pub async fn unload(&self, id: &str) -> Result<()> {
        let entry = {
            let mut inner = self.inner.lock().await;
            inner.lru.retain(|x| x != id);
            inner.entries.remove(id)
        };
        if let Some(mut e) = entry {
            let _ = e.child.kill().await;
        }
        Ok(())
    }

    pub async fn unload_all(&self) {
        let ids: Vec<String> = self.inner.lock().await.lru.iter().cloned().collect();
        for id in ids {
            let _ = self.unload(&id).await;
        }
    }

    /// Last lines of a loaded model's server log, for diagnostics.
    pub async fn log_tail(&self, id: &str, n: usize) -> Vec<String> {
        let log = match self.inner.lock().await.entries.get(id) {
            Some(e) => e.log.clone(),
            None => return vec![],
        };
        let l = log.lock().await;
        l.iter().skip(l.len().saturating_sub(n)).cloned().collect()
    }

    async fn wait_healthy(&self, base_url: &str, child: &mut Child) -> Result<()> {
        let start = Instant::now();
        loop {
            if let Some(status) = child.try_wait()? {
                return Err(anyhow!("llama-server exited during load ({status})"));
            }
            if let Ok(r) = self.http.get(format!("{base_url}/health")).send().await {
                if r.status().is_success() {
                    return Ok(());
                }
            }
            if start.elapsed() > self.cfg.load_timeout {
                return Err(anyhow!("timed out waiting for model to load"));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
}

fn touch(lru: &mut VecDeque<String>, id: &str) {
    lru.retain(|x| x != id);
    lru.push_back(id.to_string());
}

fn free_port() -> Result<u16> {
    let l = std::net::TcpListener::bind("127.0.0.1:0")?;
    Ok(l.local_addr()?.port())
}

fn gb(b: u64) -> f64 {
    b as f64 / 1e9
}
