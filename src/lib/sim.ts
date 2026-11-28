// Front-end simulation loop: agents take turns round-robin, each seeing the
// scenario and the shared transcript. This is a stand-in until the Rust
// scheduler + kernels (Milestone 3) take over; the UI contract stays the same.
import { useCallback, useRef, useState } from "react";
import { api, ChatMessage, ModelInfo } from "./api";

export type AgentStatus = "idle" | "loading" | "thinking" | "speaking" | "error";

export interface Agent {
  id: string;
  name: string;
  modelId: string;
  /** Position on the canvas, as fractions of width/height. */
  x: number;
  y: number;
  status: AgentStatus;
  /** Completed outputs, oldest first. */
  outputs: string[];
  /** Text currently streaming in. */
  current: string;
}

export interface TranscriptEntry {
  speaker: string; // agent name or "Operator"
  text: string;
}

export interface SpawnSpec {
  model: ModelInfo;
  count: number;
}

export interface RunOptions {
  temperature: number;
  /** Pause between turns, ms. */
  turnDelay: number;
  ctx: number;
}

const NAMES = [
  "Ada", "Bram", "Cyra", "Dax", "Echo", "Fenn", "Gale", "Hux",
  "Iris", "Juno", "Kai", "Lux", "Mira", "Nyx", "Orin", "Pax",
];
const TRANSCRIPT_WINDOW = 24;

/** Spread n agents around an ellipse, leaving the bottom clear for the dock. */
function layout(n: number): { x: number; y: number }[] {
  if (n === 1) return [{ x: 0.5, y: 0.4 }];
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    return { x: 0.5 + Math.cos(a) * 0.32, y: 0.4 + Math.sin(a) * 0.26 };
  });
}

function buildMessages(agent: Agent, agents: Agent[], scenario: string, transcript: TranscriptEntry[]): ChatMessage[] {
  const others = agents.filter((a) => a.id !== agent.id).map((a) => a.name);
  const system = [
    `You are ${agent.name}, one of ${agents.length} agents in a live simulation.`,
    ``,
    `Scenario (set by the operator):`,
    scenario,
    ``,
    others.length ? `Others present: ${others.join(", ")}.` : `You are alone.`,
    `Stay in character. Each turn, say or do one thing in 1-3 short sentences.`,
    `Never write lines for other agents. Do not prefix your reply with your name.`,
  ].join("\n");
  const recent = transcript.slice(-TRANSCRIPT_WINDOW);
  const user = recent.length
    ? `Transcript so far:\n${recent.map((t) => `[${t.speaker}]: ${t.text}`).join("\n")}\n\nIt is your turn, ${agent.name}.`
    : `Nothing has happened yet. You act first, ${agent.name}.`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/** Models often echo "Name:" or wrap replies in quotes; strip that. */
function clean(text: string, name: string): string {
  let t = text.trim();
  const prefix = new RegExp(`^\\[?${name}\\]?\\s*:\\s*`, "i");
  t = t.replace(prefix, "");
  if (t.length > 1 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
  return t.trim();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useSimulation(initial?: { agents: Agent[]; scenario: string }) {
  const [agents, setAgents] = useState<Agent[]>(initial?.agents ?? []);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [scenario, setScenario] = useState(initial?.scenario ?? "");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Loop reads live values through refs so state updates don't restart it.
  const agentsRef = useRef<Agent[]>(initial?.agents ?? []);
  const transcriptRef = useRef<TranscriptEntry[]>([]);
  const runIdRef = useRef(0);
  const optsRef = useRef<RunOptions>({ temperature: 0.8, turnDelay: 600, ctx: 4096 });

  const patchAgent = useCallback((id: string, patch: Partial<Agent> | ((a: Agent) => Partial<Agent>)) => {
    agentsRef.current = agentsRef.current.map((a) =>
      a.id === id ? { ...a, ...(typeof patch === "function" ? patch(a) : patch) } : a,
    );
    setAgents(agentsRef.current);
  }, []);

  const pushTranscript = useCallback((e: TranscriptEntry) => {
    transcriptRef.current = [...transcriptRef.current, e];
    setTranscript(transcriptRef.current);
  }, []);

  const stop = useCallback(() => {
    runIdRef.current++;
    setRunning(false);
    agentsRef.current = agentsRef.current.map((a) =>
      a.status === "thinking" || a.status === "speaking" ? { ...a, status: "idle", current: "" } : a,
    );
    setAgents(agentsRef.current);
  }, []);

  const reset = useCallback(() => {
    stop();
    agentsRef.current = [];
    transcriptRef.current = [];
    setAgents([]);
    setTranscript([]);
    setScenario("");
    setError(null);
  }, [stop]);

  const moveAgent = useCallback((id: string, x: number, y: number) => patchAgent(id, { x, y }), [patchAgent]);

  /** While a run is active, operator messages are injected into the transcript. */
  const say = useCallback((text: string) => pushTranscript({ speaker: "Operator", text }), [pushTranscript]);

  const setOptions = useCallback((o: RunOptions) => {
    optsRef.current = o;
  }, []);

  const loop = useCallback(
    async (runId: number, scenarioText: string) => {
      let turn = 0;
      while (runIdRef.current === runId) {
        const list = agentsRef.current;
        if (!list.length || list.every((a) => a.status === "error")) {
          if (runIdRef.current === runId) setRunning(false);
          break;
        }
        const agent = list[turn % list.length];
        turn++;
        if (agent.status === "error") continue;

        patchAgent(agent.id, { status: "thinking", current: "" });
        try {
          const messages = buildMessages(agent, list, scenarioText, transcriptRef.current);
          const raw = await api.chatStream(
            agent.modelId,
            {
              messages,
              params: { temperature: optsRef.current.temperature, top_p: 0.95, max_tokens: 160, seed: null },
              json_schema: null,
            },
            (tok) => {
              if (runIdRef.current !== runId) return;
              patchAgent(agent.id, (a) => ({ status: "speaking", current: a.current + tok }));
            },
          );
          if (runIdRef.current !== runId) break;
          const text = clean(raw, agent.name) || "…";
          patchAgent(agent.id, (a) => ({ status: "idle", current: "", outputs: [...a.outputs, text] }));
          pushTranscript({ speaker: agent.name, text });
        } catch (e) {
          if (runIdRef.current !== runId) break;
          patchAgent(agent.id, { status: "error", current: "" });
          setError(`${agent.name}: ${e}`);
        }
        await sleep(optsRef.current.turnDelay);
      }
    },
    [patchAgent, pushTranscript],
  );

  /** Spawns agents for the given models, loads the models, and starts the loop. */
  const start = useCallback(
    async (prompt: string, spawn: SpawnSpec[], opts: RunOptions) => {
      stop();
      const runId = runIdRef.current;
      optsRef.current = opts;
      setError(null);
      setScenario(prompt);
      transcriptRef.current = [];
      setTranscript([]);

      const flat = spawn.flatMap((s) => Array.from({ length: s.count }, () => s.model));
      const pos = layout(flat.length);
      agentsRef.current = flat.map((m, i) => ({
        id: `${i}-${m.id}`,
        name: NAMES[i % NAMES.length] + (i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ""),
        modelId: m.id,
        ...pos[i],
        status: "loading",
        outputs: [],
        current: "",
      }));
      setAgents(agentsRef.current);
      setRunning(true);

      for (const s of spawn.filter((s) => s.count > 0)) {
        try {
          await api.loadModel(s.model.id, s.model.path, { ctx: opts.ctx, gpu_layers: 999, parallel: 1 });
          agentsRef.current.filter((a) => a.modelId === s.model.id).forEach((a) => patchAgent(a.id, { status: "idle" }));
        } catch (e) {
          agentsRef.current.filter((a) => a.modelId === s.model.id).forEach((a) => patchAgent(a.id, { status: "error" }));
          setError(`Failed to load ${s.model.id}: ${e}`);
        }
        if (runIdRef.current !== runId) return;
      }
      if (agentsRef.current.every((a) => a.status === "error")) {
        setRunning(false);
        return;
      }
      loop(runId, prompt);
    },
    [stop, loop, patchAgent],
  );


  return { agents, transcript, scenario, running, error, setError, start, stop, reset, say, moveAgent, setOptions };
}
