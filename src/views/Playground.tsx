import { useEffect, useState } from "react";
import { api, LoadedModel } from "../lib/api";

/** Single-prompt playground for checking that a loaded model streams. */
export function Playground({ loaded }: { loaded: LoadedModel[] }) {
  const [modelId, setModelId] = useState("");
  const [system, setSystem] = useState("You are a concise assistant.");
  const [prompt, setPrompt] = useState("Describe a tiny village in two sentences.");
  const [schema, setSchema] = useState("");
  const [output, setOutput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded.some((m) => m.id === modelId)) setModelId(loaded[0]?.id ?? "");
  }, [loaded, modelId]);

  const run = async () => {
    setOutput("");
    setError(null);
    setRunning(true);
    try {
      const json_schema = schema.trim() ? JSON.parse(schema) : null;
      await api.chatStream(
        modelId,
        {
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
          params: { temperature: 0.7, top_p: 0.95, max_tokens: 512, seed: null },
          json_schema,
        },
        (t) => setOutput((o) => o + t),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Playground</h2>
        <select value={modelId} onChange={(e) => setModelId(e.target.value)} disabled={!loaded.length}>
          {loaded.length === 0 && <option value="">Load a model first</option>}
          {loaded.map((m) => (
            <option key={m.id}>{m.id}</option>
          ))}
        </select>
        <button className="primary" disabled={!modelId || running} onClick={run}>
          {running ? "Generating…" : "Run"}
        </button>
      </header>
      <label>
        System
        <textarea rows={2} value={system} onChange={(e) => setSystem(e.target.value)} />
      </label>
      <label>
        User
        <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <label>
        JSON Schema (optional; constrains output)
        <textarea
          rows={3}
          className="mono"
          placeholder='{"type":"object","properties":{"move":{"enum":["N","S","E","W"]}},"required":["move"]}'
          value={schema}
          onChange={(e) => setSchema(e.target.value)}
        />
      </label>
      {error && <pre className="error">{error}</pre>}
      <pre className="output">{output || <span className="muted">Output appears here.</span>}</pre>
    </section>
  );
}
