//! Headless simulation core. No Tauri dependency, so everything here can be
//! driven from tests or a CLI as well as the desktop app.

pub mod catalog;
pub mod llm;
pub mod pool;

pub use catalog::{ModelInfo, scan_models};
pub use llm::{ChatMessage, ChatRequest, LlmClient, SamplingParams};
pub use pool::{LoadOptions, LoadedModel, ModelPool, PoolConfig};
