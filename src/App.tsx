import { isTauri } from "./lib/api";
import { demoScene } from "./lib/mock";
import { useSimulation } from "./lib/sim";
import { Canvas } from "./views/Canvas";
import { PromptDock } from "./views/PromptDock";
import "./App.css";

// Browser-only fixture: `npm run dev` then open /?demo to see a mid-run scene.
const DEMO = !isTauri && new URLSearchParams(location.search).has("demo") ? demoScene() : undefined;

export default function App() {
  const sim = useSimulation(DEMO);

  return (
    <div className="app">
      <Canvas agents={sim.agents} onMove={sim.moveAgent} />

      {sim.scenario && (
        <div className="scenario glass" title={sim.scenario}>
          <span className={`live-dot ${sim.running ? "on" : ""}`} />
          {sim.scenario}
        </div>
      )}

      {sim.error && (
        <div className="toast glass" onClick={() => sim.setError(null)}>
          {sim.error}
        </div>
      )}

      <PromptDock
        running={sim.running}
        hasAgents={sim.agents.length > 0}
        onStart={sim.start}
        onSay={sim.say}
        onStop={sim.stop}
        onReset={sim.reset}
        onOptions={sim.setOptions}
      />
    </div>
  );
}
