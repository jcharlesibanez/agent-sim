# Agent Sim: plan for v1

## Context
This is a new repo with nothing in it but CLAUDE.md. The goal is a local desktop app that works as a playground for LLM research. You load N local models, give each one an agent identity, put them in an environment you configure (a grid, a town, a chat room limited to a few symbols, and so on), set the rules, and watch what they do. A local "director" LLM can also set up a scenario from a plain-English description. Everything runs offline.

Decisions made: **Tauri 2 + React/TS** for the app, and **bundled llama.cpp** for inference. The environment is **user-configurable**, not a single fixed world.

Hardware: RTX 5060 Laptop with 8 GB VRAM, Node 22, Rust. Defaults should suit small models (1–8B, Q4 GGUF) and assume only a few can be loaded at once.

## Architecture

```
React UI (viewer, scenario editor, agent inspector, model manager)
        │ Tauri commands + event stream
Rust core
  ├─ ModelPool      – runs bundled llama-server sidecar processes, one per loaded GGUF,
  │                   with a VRAM budget and LRU load/unload
  ├─ Scenario       – a declarative spec (JSON) that is serde-typed and validated by a JSON Schema
  ├─ World kernels  – trait Environment { observe(agent), actions(agent), apply(action), tick() }
  │     ├─ GridWorld   (2D tiles, objects, inventory; a "town" is a grid with named zones)
  │     ├─ ChatRoom    (channels, optional restricted vocabulary/symbol set, DMs)
  │     └─ (later) Graph/TextWorld, Sandbox-FS
  ├─ Rules engine   – hard rules the kernel enforces (action validators, vocab filters, turn
  │                   limits, resource costs) + soft rules (text placed in agent prompts)
  ├─ Scheduler      – round-robin / simultaneous / random turn order; pause/step/speed
  ├─ Agent runtime  – builds the prompt (persona + rules + memory + observation), gets
  │                   constrained JSON action output, parses it, retries on failure
  ├─ Director       – NL → Scenario JSON, constrained by the scenario JSON schema
  └─ Recorder       – append-only JSONL event log for each run (prompts, raw outputs, actions,
                      world diffs, seed) → replay & export
```

### Key design choices
- **llama.cpp as a Tauri sidecar (`llama-server`)**, not FFI bindings. The binary built with CUDA ships in `src-tauri/binaries/`. You get the OpenAI-compatible API, `json_schema`/GBNF-constrained output and the KV cache for free, and a crash in one model can't take the app down with it. It still counts as "bundled": the user installs nothing extra.
- **Constrained output everywhere.** Each kernel publishes its action space as a JSON Schema (a `oneOf` with one entry per action). The agent's output is grammar-constrained to that schema, so small models can't produce invalid actions. A `thought` field is optional and controlled by a setting.
- **Kernels are generic and scenarios are data.** "Town", "Gridland" and "Symbol chat" are scenario presets (JSON files in `scenarios/`) built on the 2 kernels, not separate code paths. You or the Director can create new ones without recompiling.
- **Reproducibility comes first.** Every run records the seed, the model file hashes, sampler params and the full scenario. The Recorder log is the source of truth, and the UI can replay a run from it.

## Scenario spec (sketch)
```json
{ "name": "Symbol chat", "kernel": "chat_room",
  "kernel_config": { "vocabulary": ["●","▲","■","→","?"], "channels": ["main"] },
  "agents": [{ "id": "a1", "model": "qwen2.5-3b-q4", "persona": "...", "memory": {"window": 20} }],
  "rules": { "soft": ["Cooperate to agree on a meaning for each symbol"],
             "hard": [{"type":"max_tokens_per_message","value":3}] },
  "schedule": { "mode": "round_robin", "max_ticks": 200 }, "seed": 42 }
```

## Repo layout
```
src-tauri/src/{main.rs, models/, kernels/{mod.rs,grid.rs,chat.rs}, rules.rs, scheduler.rs,
               agent.rs, director.rs, recorder.rs, scenario.rs}
src-tauri/binaries/llama-server-<target-triple>
src/ (React) {views/{GridView,ChatView}.tsx, ScenarioEditor, AgentInspector, ModelManager, RunControls}
scenarios/*.json   schemas/scenario.schema.json
```

## Milestones
1. **Scaffold.** Tauri 2 + Vite + React + TS. Build llama.cpp with CUDA (a script in `scripts/build-llama.sh`) and register it as a sidecar. ModelPool can start and stop one model and stream a completion to the UI.
2. **Model manager.** Point at a local folder of GGUFs or download one from a Hugging Face URL. Show size and estimated VRAM. Load and unload within a VRAM budget, multiple at once if they fit, LRU swap otherwise.
3. **Core loop + ChatRoom kernel.** Agent runtime, constrained actions, scheduler (play/pause/step/speed), Recorder. The "Symbol chat" preset works end-to-end with 2–3 agents.
4. **GridWorld kernel + canvas view.** Movement, objects, inventory, local field of view, speech bubbles. "Town" and "Gridland" presets.
5. **Rules engine + scenario editor.** Edit the scenario JSON with schema validation, plus a form UI for agents and rules.
6. **Director.** A text box where you describe a setup. The Director model generates schema-constrained Scenario JSON, which you preview and edit, then run.
7. **Research tooling.** Agent inspector (exact prompt, raw output and parsed action for each step), run replay from the log, export to JSONL/CSV, simple metrics panel (actions per agent, vocabulary usage).

## Verification
- `cargo test`: unit tests for each kernel (apply/observe are deterministic given a seed), rule validators, and scenario schema round-trips.
- Integration test with a tiny GGUF (e.g. a Qwen2.5-0.5B Q4): run "Symbol chat" for 10 ticks headless, then check that the log has 10 well-formed actions and only allowed symbols.
- `npm run tauri dev`: manually load 2 models, run each preset, pause/step, inspect prompts, replay a saved run.
- Check that VRAM stays under budget with `nvidia-smi` during multi-model runs.
