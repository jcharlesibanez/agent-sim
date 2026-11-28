import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, fmtGB, LoadedModel, ModelInfo, Settings } from "../lib/api";

interface Props {
  loaded: LoadedModel[];
  refreshLoaded: () => void;
}

export function ModelManager({ loaded, refreshLoaded }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [ctx, setCtx] = useState(4096);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setSettings(await api.getSettings());
    setModels(await api.listModels(ctx));
    refreshLoaded();
  }, [ctx, refreshLoaded]);

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));
  }, [refresh]);

  const pickDir = async () => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      await api.setModelsDir(dir);
      await refresh();
    }
  };

  const toggle = async (m: ModelInfo) => {
    setBusy(m.id);
    setError(null);
    try {
      if (loaded.some((l) => l.id === m.id)) await api.unloadModel(m.id);
      else await api.loadModel(m.id, m.path, { ctx, gpu_layers: 999, parallel: 1 });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
      refreshLoaded();
    }
  };

  const used = loaded.reduce((s, m) => s + m.est_vram_bytes, 0);
  const budget = settings?.vram_budget_bytes ?? 1;

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Models</h2>
        <button onClick={pickDir}>Choose folder…</button>
        <button onClick={() => refresh()}>Rescan</button>
      </header>
      <p className="muted mono small">{settings?.models_dir}</p>

      <div className="vram">
        <div className="vram-bar">
          <div style={{ width: `${Math.min(100, (used / budget) * 100)}%` }} />
        </div>
        <span className="small">
          VRAM (est.) {fmtGB(used)} / {fmtGB(budget)}
        </span>
      </div>

      <label className="small">
        Context per agent{" "}
        <select value={ctx} onChange={(e) => setCtx(Number(e.target.value))}>
          {[2048, 4096, 8192, 16384].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>

      {error && <pre className="error">{error}</pre>}

      {models.length === 0 ? (
        <p className="muted">No .gguf files found. Choose a folder that contains GGUF models.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Model</th>
              <th className="num">File</th>
              <th className="num">Est. VRAM</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {models.map((m) => {
              const isLoaded = loaded.some((l) => l.id === m.id);
              return (
                <tr key={m.id}>
                  <td className="mono">
                    {isLoaded && <span className="dot" />} {m.id}
                  </td>
                  <td className="num">{fmtGB(m.size_bytes)}</td>
                  <td className="num">{fmtGB(m.est_vram_bytes)}</td>
                  <td>
                    <button disabled={busy !== null} onClick={() => toggle(m)}>
                      {busy === m.id ? "…" : isLoaded ? "Unload" : "Load"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
