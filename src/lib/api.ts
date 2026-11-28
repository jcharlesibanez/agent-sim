// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mockApi } from "./mock";

export interface ModelInfo {
  id: string;
  path: string;
  size_bytes: number;
  est_vram_bytes: number;
}

export interface LoadOptions {
  ctx: number;
  gpu_layers: number;
  parallel: number;
}

export interface LoadedModel {
  id: string;
  path: string;
  port: number;
  base_url: string;
  est_vram_bytes: number;
  opts: LoadOptions;
}

export interface Settings {
  models_dir: string;
  llama_dir: string;
  vram_budget_bytes: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  params: { temperature: number; top_p: number; max_tokens: number; seed: number | null };
  json_schema: unknown | null;
}

const tauriApi = {
  getSettings: () => invoke<Settings>("get_settings"),
  setModelsDir: (dir: string) => invoke<void>("set_models_dir", { dir }),
  listModels: (ctx?: number) => invoke<ModelInfo[]>("list_models", { ctx }),
  loadedModels: () => invoke<LoadedModel[]>("loaded_models"),
  loadModel: (id: string, path: string, opts?: LoadOptions) =>
    invoke<LoadedModel>("load_model", { id, path, opts }),
  unloadModel: (id: string) => invoke<void>("unload_model", { id }),

  /** Streams tokens to `onToken`; resolves with the full text. */
  async chatStream(modelId: string, request: ChatRequest, onToken: (t: string) => void) {
    const requestId = crypto.randomUUID();
    const unlisten = await listen<{ request_id: string; token: string }>("llm-token", (e) => {
      if (e.payload.request_id === requestId) onToken(e.payload.token);
    });
    try {
      return await invoke<string>("chat_stream", { modelId, requestId, request });
    } finally {
      unlisten();
    }
  },
};

/** True inside the Tauri shell; false in a plain browser (uses the mock backend). */
export const isTauri = "__TAURI_INTERNALS__" in window;

export const api: typeof tauriApi = isTauri ? tauriApi : mockApi;

export const fmtGB = (b: number) => `${(b / 1e9).toFixed(2)} GB`;
