import { useRef, useState } from "react";
import type { Agent } from "../lib/sim";

interface Props {
  agents: Agent[];
  onMove: (id: string, x: number, y: number) => void;
}

/** Black stage. Agents are glass orbs and their outputs are speech bubbles. */
export function Canvas({ agents, onMove }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <div className="stage" ref={ref} onClick={() => setExpanded(null)}>
      <div className="ambient" aria-hidden>
        <span className="blob b1" />
        <span className="blob b2" />
        <span className="blob b3" />
      </div>

      {agents.length === 0 && (
        <div className="empty">
          <div className="empty-title">Describe a world.</div>
          <div className="empty-sub">Choose models below, write a scenario, press Enter.</div>
        </div>
      )}

      {agents.map((a) => (
        <AgentNode
          key={a.id}
          agent={a}
          stage={ref}
          expanded={expanded === a.id}
          onToggle={() => setExpanded((e) => (e === a.id ? null : a.id))}
          onMove={onMove}
        />
      ))}
    </div>
  );
}

interface NodeProps {
  agent: Agent;
  stage: React.RefObject<HTMLDivElement | null>;
  expanded: boolean;
  onToggle: () => void;
  onMove: (id: string, x: number, y: number) => void;
}

function AgentNode({ agent, stage, expanded, onToggle, onMove }: NodeProps) {
  const drag = useRef<{ dx: number; dy: number; moved: boolean } | null>(null);
  const active = agent.status === "thinking" || agent.status === "speaking";
  const latest = agent.current || agent.outputs[agent.outputs.length - 1] || "";
  const showBubble = latest || agent.status === "thinking";
  // Bubble opens away from the centre so it doesn't cover other orbs.
  const side = agent.x < 0.5 ? "right" : "left";
  const above = agent.y > 0.45;

  const onPointerDown = (e: React.PointerEvent) => {
    const rect = stage.current!.getBoundingClientRect();
    drag.current = {
      dx: e.clientX - (rect.left + agent.x * rect.width),
      dy: e.clientY - (rect.top + agent.y * rect.height),
      moved: false,
    };
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const rect = stage.current!.getBoundingClientRect();
    const x = (e.clientX - drag.current.dx - rect.left) / rect.width;
    const y = (e.clientY - drag.current.dy - rect.top) / rect.height;
    drag.current.moved = true;
    onMove(agent.id, clamp(x, 0.05, 0.95), clamp(y, 0.06, 0.8));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const wasClick = drag.current && !drag.current.moved;
    drag.current = null;
    if (wasClick) {
      e.stopPropagation();
      onToggle();
    }
  };

  return (
    <div className="agent" style={{ left: `${agent.x * 100}%`, top: `${agent.y * 100}%` }}>
      <div
        className={`orb glass status-${agent.status} ${active ? "active" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={(e) => e.stopPropagation()}
        title={`${agent.name} · ${agent.modelId}`}
      >
        <span className="orb-core" />
        <span className="orb-initial">{agent.name[0]}</span>
      </div>
      <div className="agent-label">
        <span className="agent-name">{agent.name}</span>
        <span className="agent-model">{shortModel(agent.modelId)}</span>
      </div>

      {showBubble && (
        <div
          className={`bubble glass ${side} ${above ? "above" : "below"} ${expanded ? "expanded" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          {expanded ? (
            <div className="bubble-history">
              {agent.outputs.map((o, i) => (
                <p key={i}>{o}</p>
              ))}
              {agent.current && <p className="streaming">{agent.current}</p>}
              {agent.outputs.length === 0 && !agent.current && <p className="muted">Thinking…</p>}
            </div>
          ) : agent.status === "thinking" && !agent.current ? (
            <span className="typing">
              <i />
              <i />
              <i />
            </span>
          ) : (
            <p className={`bubble-text ${agent.current ? "streaming" : ""}`}>{latest}</p>
          )}
          {!expanded && agent.outputs.length > 1 && <span className="bubble-count">{agent.outputs.length}</span>}
        </div>
      )}
    </div>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** "qwen2.5-0.5b-instruct-q4_k_m" -> "qwen2.5-0.5b" */
function shortModel(id: string) {
  return id.replace(/[-_.](instruct|chat|it)\b.*$/i, "").replace(/[-_.]q\d.*$/i, "");
}
