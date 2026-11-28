# Agent Sim

A local desktop playground for LLM research. You load N local GGUF models, give each one an agent identity, put them in a configurable environment (a grid, a town, a chat room limited to a few symbols, …), set rules, and watch what they do. Everything runs offline on bundled llama.cpp.

**Status:** Milestone 1 (scaffold + model pool + streaming playground). See `docs/PLAN.md` for the roadmap.

## Layout

```
crates/sim-core/   headless Rust core (no Tauri): model catalog, llama-server pool, LLM client
src-tauri/         Tauri 2 shell exposing sim-core as commands/events
src/               React + TS UI
scripts/           fetch-llama.sh: downloads a pinned prebuilt llama.cpp into vendor/llama
vendor/llama/      (gitignored) llama-server + shared libs, bundled into the app
models/            (gitignored) default GGUF folder in dev builds
```

## Setup (Ubuntu)

```bash
# Tauri system deps
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libxdo-dev libssl-dev libdbus-1-dev build-essential curl wget file

npm install
scripts/fetch-llama.sh cuda        # or: vulkan | cpu  (CUDA bundle includes cudart; no toolkit needed)

# optional: a tiny test model
mkdir -p models && curl -L -o models/qwen2.5-0.5b-instruct-q4_k_m.gguf \
  https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf

npm run tauri dev
```

## Tests

```bash
cargo test -p sim-core                                   # unit tests
AGENT_SIM_TEST_MODEL=models/qwen2.5-0.5b-instruct-q4_k_m.gguf \
  cargo test -p sim-core --test live_model -- --ignored --nocapture   # live GPU test
```

## How inference works

Each loaded model runs in its own `llama-server` child process on a free localhost port. `ModelPool` tracks estimated VRAM and evicts the least-recently-used model when a new one won't fit the budget. Agents talk to it through the OpenAI-compatible API, and their actions are grammar-constrained to a JSON Schema, so small models can't emit invalid moves.
