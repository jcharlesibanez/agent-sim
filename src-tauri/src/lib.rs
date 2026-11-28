use serde::Serialize;
use sim_core::{ChatRequest, LlmClient, LoadOptions, LoadedModel, ModelInfo, ModelPool, PoolConfig};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

struct AppState {
    pool: ModelPool,
    models_dir: Mutex<PathBuf>,
}

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    format!("{e:#}")
}

#[derive(Serialize)]
struct Settings {
    models_dir: PathBuf,
    llama_dir: PathBuf,
    vram_budget_bytes: u64,
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    let cfg = state.pool.config();
    Settings {
        models_dir: state.models_dir.lock().unwrap().clone(),
        llama_dir: cfg.llama_dir.clone(),
        vram_budget_bytes: cfg.vram_budget_bytes,
    }
}

#[tauri::command]
fn set_models_dir(state: State<AppState>, dir: PathBuf) {
    *state.models_dir.lock().unwrap() = dir;
}

#[tauri::command]
fn list_models(state: State<AppState>, ctx: Option<u32>) -> CmdResult<Vec<ModelInfo>> {
    let dir = state.models_dir.lock().unwrap().clone();
    if !dir.exists() {
        return Ok(vec![]);
    }
    sim_core::scan_models(&dir, ctx.unwrap_or(4096)).map_err(err)
}

#[tauri::command]
async fn loaded_models(state: State<'_, AppState>) -> CmdResult<Vec<LoadedModel>> {
    Ok(state.pool.loaded().await)
}

#[tauri::command]
async fn load_model(
    state: State<'_, AppState>,
    id: String,
    path: PathBuf,
    opts: Option<LoadOptions>,
) -> CmdResult<LoadedModel> {
    state.pool.load(&id, &path, opts.unwrap_or_default()).await.map_err(err)
}

#[tauri::command]
async fn unload_model(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.pool.unload(&id).await.map_err(err)
}

#[derive(Clone, Serialize)]
struct TokenEvent<'a> {
    request_id: &'a str,
    token: &'a str,
}

/// Streams a completion from a loaded model. Emits `llm-token` events tagged
/// with `request_id`; resolves with the full text.
#[tauri::command]
async fn chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: String,
    request_id: String,
    request: ChatRequest,
) -> CmdResult<String> {
    let m = state.pool.get(&model_id).await.ok_or_else(|| format!("model {model_id} is not loaded"))?;
    LlmClient::new(m.base_url)
        .chat_stream(&request, |token| {
            let _ = app.emit("llm-token", TokenEvent { request_id: &request_id, token });
        })
        .await
        .map_err(err)
}

fn llama_dir(app: &AppHandle) -> PathBuf {
    if let Ok(d) = std::env::var("AGENT_SIM_LLAMA_DIR") {
        return d.into();
    }
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../vendor/llama");
    }
    app.path().resource_dir().expect("resource dir").join("llama")
}

fn default_models_dir(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models");
    }
    app.path().app_data_dir().expect("app data dir").join("models")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle();
            let pool = ModelPool::new(PoolConfig {
                llama_dir: llama_dir(handle),
                // Leave headroom on an 8 GB card for the desktop/compositor.
                vram_budget_bytes: 6_500_000_000,
                load_timeout: Duration::from_secs(180),
            })?;
            app.manage(AppState { pool, models_dir: Mutex::new(default_models_dir(handle)) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_models_dir,
            list_models,
            loaded_models,
            load_model,
            unload_model,
            chat_stream,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let pool = app.state::<AppState>().pool.clone();
                tauri::async_runtime::block_on(pool.unload_all());
            }
        });
}
