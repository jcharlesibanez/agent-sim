//! Live end-to-end test against a real GGUF. Ignored by default.
//!
//!   AGENT_SIM_TEST_MODEL=models/qwen2.5-0.5b-instruct-q4_k_m.gguf \
//!     cargo test -p sim-core --test live_model -- --ignored --nocapture

use serde_json::{Value, json};
use sim_core::*;
use std::path::PathBuf;
use std::time::Duration;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

#[tokio::test]
#[ignore]
async fn load_stream_and_constrain() {
    let model = std::env::var("AGENT_SIM_TEST_MODEL").expect("set AGENT_SIM_TEST_MODEL");
    let model = repo_root().join(model);
    let pool = ModelPool::new(PoolConfig {
        llama_dir: repo_root().join("vendor/llama"),
        vram_budget_bytes: 6_000_000_000,
        load_timeout: Duration::from_secs(120),
    })
    .unwrap();

    let m = pool.load("test", &model, LoadOptions { ctx: 2048, ..Default::default() }).await.unwrap();
    let llm = LlmClient::new(&m.base_url);

    // Streaming free text.
    let mut n = 0;
    let text = llm
        .chat_stream(
            &ChatRequest {
                messages: vec![ChatMessage::user("Say hello in five words.")],
                params: SamplingParams { max_tokens: 32, seed: Some(1), ..Default::default() },
                json_schema: None,
            },
            |_| n += 1,
        )
        .await
        .unwrap();
    println!("stream ({n} chunks): {text}");
    assert!(n > 0 && !text.is_empty());

    // Schema-constrained action.
    let schema = json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["say", "wait"] },
            "symbols": { "type": "array", "items": { "type": "string", "enum": ["●","▲","■"] }, "maxItems": 3 }
        },
        "required": ["action", "symbols"],
        "additionalProperties": false
    });
    let out = llm
        .chat(&ChatRequest {
            messages: vec![ChatMessage::user("Pick an action and up to three symbols.")],
            params: SamplingParams { max_tokens: 64, seed: Some(1), ..Default::default() },
            json_schema: Some(schema),
        })
        .await
        .unwrap();
    println!("constrained: {out}");
    let v: Value = serde_json::from_str(&out).expect("valid JSON");
    assert!(["say", "wait"].contains(&v["action"].as_str().unwrap()));
    for s in v["symbols"].as_array().unwrap() {
        assert!(["●", "▲", "■"].contains(&s.as_str().unwrap()));
    }

    pool.unload_all().await;
    assert!(pool.loaded().await.is_empty());
}
