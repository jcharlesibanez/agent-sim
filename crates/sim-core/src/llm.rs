//! Minimal client for llama-server's OpenAI-compatible chat endpoint, with
//! streaming and JSON-Schema-constrained output.

use anyhow::{Context, Result, bail};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

impl ChatMessage {
    pub fn system(c: impl Into<String>) -> Self {
        Self { role: "system".into(), content: c.into() }
    }
    pub fn user(c: impl Into<String>) -> Self {
        Self { role: "user".into(), content: c.into() }
    }
    pub fn assistant(c: impl Into<String>) -> Self {
        Self { role: "assistant".into(), content: c.into() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SamplingParams {
    pub temperature: f32,
    pub top_p: f32,
    pub max_tokens: u32,
    pub seed: Option<u64>,
}

impl Default for SamplingParams {
    fn default() -> Self {
        Self { temperature: 0.7, top_p: 0.95, max_tokens: 512, seed: None }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ChatRequest {
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub params: SamplingParams,
    /// If set, output is grammar-constrained to this JSON Schema.
    #[serde(default)]
    pub json_schema: Option<Value>,
}

#[derive(Clone)]
pub struct LlmClient {
    http: reqwest::Client,
    base_url: String,
}

impl LlmClient {
    pub fn new(base_url: impl Into<String>) -> Self {
        Self { http: reqwest::Client::new(), base_url: base_url.into() }
    }

    fn body(req: &ChatRequest, stream: bool) -> Value {
        let mut b = json!({
            "messages": req.messages,
            "temperature": req.params.temperature,
            "top_p": req.params.top_p,
            "max_tokens": req.params.max_tokens,
            "stream": stream,
        });
        if let Some(seed) = req.params.seed {
            b["seed"] = json!(seed);
        }
        if let Some(schema) = &req.json_schema {
            b["response_format"] = json!({
                "type": "json_schema",
                "json_schema": { "name": "action", "schema": schema, "strict": true }
            });
        }
        b
    }

    /// Non-streaming completion; returns the full assistant text.
    pub async fn chat(&self, req: &ChatRequest) -> Result<String> {
        let resp = self
            .http
            .post(format!("{}/v1/chat/completions", self.base_url))
            .json(&Self::body(req, false))
            .send()
            .await
            .context("sending chat request")?;
        if !resp.status().is_success() {
            bail!("llama-server {}: {}", resp.status(), resp.text().await.unwrap_or_default());
        }
        let v: Value = resp.json().await?;
        Ok(v["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string())
    }

    /// Streaming completion. Calls `on_token` for each content delta and
    /// returns the concatenated text.
    pub async fn chat_stream(&self, req: &ChatRequest, mut on_token: impl FnMut(&str)) -> Result<String> {
        let resp = self
            .http
            .post(format!("{}/v1/chat/completions", self.base_url))
            .json(&Self::body(req, true))
            .send()
            .await
            .context("sending chat request")?;
        if !resp.status().is_success() {
            bail!("llama-server {}: {}", resp.status(), resp.text().await.unwrap_or_default());
        }
        let mut full = String::new();
        let mut buf = String::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            buf.push_str(&String::from_utf8_lossy(&chunk?));
            while let Some(nl) = buf.find('\n') {
                let line = buf[..nl].trim().to_string();
                buf.drain(..=nl);
                if let Some(tok) = parse_sse_line(&line)? {
                    on_token(&tok);
                    full.push_str(&tok);
                }
            }
        }
        Ok(full)
    }
}

/// Parses one SSE line; returns the content delta if any.
fn parse_sse_line(line: &str) -> Result<Option<String>> {
    let Some(data) = line.strip_prefix("data:") else { return Ok(None) };
    let data = data.trim();
    if data.is_empty() || data == "[DONE]" {
        return Ok(None);
    }
    let v: Value = serde_json::from_str(data).with_context(|| format!("bad SSE chunk: {data}"))?;
    Ok(v["choices"][0]["delta"]["content"].as_str().filter(|s| !s.is_empty()).map(str::to_string))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sse() {
        let l = r#"data: {"choices":[{"delta":{"content":"hi"}}]}"#;
        assert_eq!(parse_sse_line(l).unwrap().as_deref(), Some("hi"));
        assert_eq!(parse_sse_line("data: [DONE]").unwrap(), None);
        assert_eq!(parse_sse_line(": keepalive").unwrap(), None);
    }

    #[test]
    fn body_includes_schema() {
        let req = ChatRequest {
            messages: vec![ChatMessage::user("x")],
            json_schema: Some(json!({"type":"object"})),
            ..Default::default()
        };
        let b = LlmClient::body(&req, true);
        assert_eq!(b["response_format"]["type"], "json_schema");
        assert_eq!(b["stream"], true);
    }
}
