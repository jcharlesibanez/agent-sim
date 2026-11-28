// Fake backend used when the UI runs in a plain browser (`npm run dev`),
// so the interface can be designed without the Tauri shell or a GPU.
import type { ChatRequest, LoadedModel, LoadOptions, ModelInfo, Settings } from "./api";
import type { Agent } from "./sim";

const MODELS: ModelInfo[] = [
  { id: "qwen2.5-0.5b-instruct-q4_k_m", path: "/mock/a.gguf", size_bytes: 491e6, est_vram_bytes: 595e6 },
  { id: "llama-3.2-3b-instruct-q4_k_m", path: "/mock/b.gguf", size_bytes: 2.0e9, est_vram_bytes: 2.4e9 },
];
const loaded = new Map<string, LoadedModel>();

const LINES = [
  "I think we should map the eastern ridge before nightfall; the river bends there.",
  "Agreed, but someone has to stay with the supplies. I'll volunteer if no one else will.",
  "Wait. Has anyone else noticed the signal fires on the hill went dark an hour ago?",
  "Let's split up: two of us scout, the rest secure the camp and count what we have left.",
  "I don't trust the merchant. His prices changed the moment we mentioned the bridge.",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockApi = {
  getSettings: async (): Promise<Settings> => ({
    models_dir: "/mock/models",
    llama_dir: "/mock/llama",
    vram_budget_bytes: 6.5e9,
  }),
  setModelsDir: async (_dir: string) => {},
  listModels: async (_ctx?: number) => MODELS,
  loadedModels: async () => [...loaded.values()],
  loadModel: async (id: string, path: string, opts?: LoadOptions) => {
    await sleep(400);
    const m: LoadedModel = {
      id,
      path,
      port: 0,
      base_url: "",
      est_vram_bytes: MODELS.find((x) => x.id === id)?.est_vram_bytes ?? 0,
      opts: opts ?? { ctx: 4096, gpu_layers: 999, parallel: 1 },
    };
    loaded.set(id, m);
    return m;
  },
  unloadModel: async (id: string) => {
    loaded.delete(id);
  },
  async chatStream(_modelId: string, _req: ChatRequest, onToken: (t: string) => void) {
    const text = LINES[Math.floor(Math.random() * LINES.length)];
    await sleep(300);
    let out = "";
    for (const w of text.split(/(?<= )/)) {
      await sleep(40 + Math.random() * 60);
      out += w;
      onToken(w);
    }
    return out;
  },
};

/** Static scene for `?demo` in browser mode: lets the UI be screenshotted mid-run. */
export function demoScene() {
  const mk = (i: number, name: string, x: number, y: number, outputs: string[], extra: Partial<Agent> = {}): Agent => ({
    id: `demo-${i}`, name, modelId: MODELS[i % 2].id, x, y, status: "idle", outputs, current: "", ...extra,
  });
  return {
    scenario: "Four survivors arrive at an abandoned lighthouse during a storm. Only one boat remains.",
    agents: [
      mk(0, "Ada", 0.5, 0.14, [LINES[0], LINES[3]]),
      mk(1, "Bram", 0.82, 0.4, [LINES[1]], { status: "speaking", current: "Hold on — I can hear the generator in the basement. If we" }),
      mk(2, "Cyra", 0.5, 0.66, [LINES[2]]),
      mk(3, "Dax", 0.18, 0.4, [], { status: "thinking" }),
    ],
  };
}
