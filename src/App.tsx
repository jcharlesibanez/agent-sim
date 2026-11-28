import { useCallback, useEffect, useState } from "react";
import { api, LoadedModel } from "./lib/api";
import { ModelManager } from "./views/ModelManager";
import { Playground } from "./views/Playground";
import "./App.css";

export default function App() {
  const [loaded, setLoaded] = useState<LoadedModel[]>([]);
  const refreshLoaded = useCallback(() => {
    api.loadedModels().then(setLoaded).catch(console.error);
  }, []);
  useEffect(refreshLoaded, [refreshLoaded]);

  return (
    <div className="app">
      <header className="topbar">
        <h1>Agent Sim</h1>
        <span className="muted small">{loaded.length} model(s) loaded</span>
      </header>
      <main className="grid">
        <ModelManager loaded={loaded} refreshLoaded={refreshLoaded} />
        <Playground loaded={loaded} />
      </main>
    </div>
  );
}
