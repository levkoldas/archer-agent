"use client";

import { Landmark, ShieldCheck, Sparkles } from "lucide-react";

const layers = [
  {
    id: "conversation",
    step: "01",
    label: "Conversation layer",
    title: "Intent + context",
    body: "The agent gathers the request and only the account context needed to answer or prepare an action.",
    icon: Sparkles,
  },
  {
    id: "control",
    step: "02",
    label: "Control layer",
    title: "Policy + durable state",
    body: "Deterministic services validate limits, persist the preview, and bind approval to exact immutable terms.",
    icon: ShieldCheck,
  },
  {
    id: "execution",
    step: "03",
    label: "Execution layer",
    title: "Robinhood + reconciliation",
    body: "Application-owned adapters place once, record the outcome, and investigate ambiguous network results without resubmitting.",
    icon: Landmark,
  },
] as const;

export function ArchitectureStage() {
  return (
    <div className="architecture-stage" aria-label="Archer execution architecture">
      <div className="architecture-stage-scene">
        {layers.map((layer) => {
          const Icon = layer.icon;
          return (
            <article className={`architecture-layer is-${layer.id}`} key={layer.id}>
              <div className="architecture-layer-meta">
                <span>{layer.step}</span>
                <Icon aria-hidden />
              </div>
              <small>{layer.label}</small>
              <h3>{layer.title}</h3>
              <p>{layer.body}</p>
            </article>
          );
        })}
      </div>
      <div className="architecture-stage-boundary">
        <ShieldCheck aria-hidden />
        <span>
          <strong>Side-effect boundary</strong>
          <span>The model never receives raw place or cancel tools.</span>
        </span>
      </div>
    </div>
  );
}
