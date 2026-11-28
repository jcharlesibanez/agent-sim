import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, fmtGB, isTauri, ModelInfo, Settings } from "../lib/api";
import type { RunOptions, SpawnSpec } from "../lib/sim";

interface Props {
  running: boolean;
  hasAgents: boolean;
  onStart: (prompt: string, spawn: SpawnSpec[], opts: RunOptions) => void;
  onSay: (text: string) => void;
  onStop: () => void;
  onReset: () => void;
  onOptions: (o: RunOptions) => void;
}

export function PromptDock({ running, hasAgents, onStart, onSay, onStop, onReset, onOptions }: Props) {
  const [prompt, setPrompt] = useState("");
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [temperature, setTemperature] = useState(0.8);
  const [turnDelay, setTurnDelay] = useState(600);
  const ta = useRef<HTMLTextAreaElement>(null);
  const ctx = 4096;

  const refresh = async () => {
    const [s, m] = await Promise.all([api.getSettings(), api.listModels(ctx)]);
    setSettings(s);
    setModels(m);
    // Default: two agents of the first model, so Enter does something useful.
    setCounts((c) => (Object.keys(c).length || !m.length ? c : { [m[0].id]: 2 }));
  };
  useEffect(() => {
    refresh().catch(console.error);
  }, []);

  useEffect(() => onOptions({ temperature, turnDelay, ctx }), [temperature, turnDelay, onOptions]);

  // Auto-grow textarea up to ~6 lines.
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [prompt]);

  const spawn: SpawnSpec[] = models.filter((m) => counts[m.id] > 0).map((m) => ({ model: m, count: counts[m.id] }));
  const totalAgents = spawn.reduce((s, x) => s + x.count, 0);
  const vram = spawn.reduce((s, x) => s + x.model.est_vram_bytes, 0);
  const overBudget = settings ? vram > settings.vram_budget_bytes : false;

  const submit = () => {
    const text = prompt.trim();
    if (!text) return;
    if (running) onSay(text);
    else if (totalAgents > 0) onStart(text, spawn, { temperature, turnDelay, ctx });
    else return;
    setPrompt("");
  };

  const bump = (id: string, d: number) =>
    setCounts((c) => ({ ...c, [id]: Math.max(0, Math.min(16, (c[id] ?? 0) + d)) }));

  const pickDir = async () => {
    if (!isTauri) return;
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      await api.setModelsDir(dir);
      setCounts({});
      await refresh();
    }
  };

  const canSend = !!prompt.trim() && (running || totalAgents > 0);

  return (
    <div className="dock">
      <div className={`prompt glass ${running ? "live" : ""}`}>
        <textarea
          ref={ta}
          rows={1}
          value={prompt}
          placeholder={running ? "Speak into the world as the operator…" : "Describe the scenario…"}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="send" disabled={!canSend} onClick={submit} aria-label="Send">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      <div className="tray">
        {models.length === 0 && (
          <button className="chip glass" onClick={pickDir}>
            No models found · choose folder
          </button>
        )}
        {models.map((m) => {
          const n = counts[m.id] ?? 0;
          return (
            <div key={m.id} className={`chip glass model-chip ${n > 0 ? "on" : ""}`} title={`${m.id}\n${fmtGB(m.size_bytes)} file · ~${fmtGB(m.est_vram_bytes)} VRAM`}>
              <span className="chip-label">{m.id}</span>
              <button disabled={running} onClick={() => bump(m.id, -1)} aria-label="fewer">−</button>
              <span className="count">{n}</span>
              <button disabled={running} onClick={() => bump(m.id, 1)} aria-label="more">+</button>
            </div>
          );
        })}

        <label className="chip glass slider" title="Sampling temperature">
          temp
          <input type="range" min={0} max={1.5} step={0.05} value={temperature} onChange={(e) => setTemperature(+e.target.value)} />
          <span className="count">{temperature.toFixed(2)}</span>
        </label>
        <label className="chip glass slider" title="Pause between turns">
          pace
          <input type="range" min={0} max={3000} step={100} value={turnDelay} onChange={(e) => setTurnDelay(+e.target.value)} />
          <span className="count">{(turnDelay / 1000).toFixed(1)}s</span>
        </label>

        {settings && (
          <span className={`chip glass meta ${overBudget ? "warn" : ""}`} title="Estimated VRAM for selected models vs budget">
            {totalAgents} agent{totalAgents === 1 ? "" : "s"} · {fmtGB(vram)} / {fmtGB(settings.vram_budget_bytes)}
          </span>
        )}

        {isTauri && models.length > 0 && (
          <button className="chip glass icon" onClick={pickDir} title={settings?.models_dir}>
            folder
          </button>
        )}
        {running ? (
          <button className="chip glass danger" onClick={onStop}>
            stop
          </button>
        ) : (
          hasAgents && (
            <button className="chip glass" onClick={onReset}>
              clear
            </button>
          )
        )}
      </div>
    </div>
  );
}
