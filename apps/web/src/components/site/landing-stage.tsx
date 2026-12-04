"use client";

import { Check, LockKeyhole, Radio, ShieldCheck, Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";

const nodes = [
  { id: "intent", label: "Intent", detail: "Ask in market language", delay: "0s" },
  { id: "policy", label: "Policy", detail: "Limits, not the model", delay: "1.1s" },
  { id: "approve", label: "Approve", detail: "Exact bound terms", delay: "2.2s" },
  { id: "place", label: "Place once", detail: "Then reconcile", delay: "3.3s" },
] as const;

export function LandingStage() {
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const onMove = (event: PointerEvent) => {
      const box = stage.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width - 0.5;
      const y = (event.clientY - box.top) / box.height - 0.5;
      stage.style.setProperty("--tilt-x", `${(-y * 7).toFixed(2)}deg`);
      stage.style.setProperty("--tilt-y", `${(x * 9).toFixed(2)}deg`);
    };
    const onLeave = () => {
      stage.style.setProperty("--tilt-x", "0deg");
      stage.style.setProperty("--tilt-y", "0deg");
    };

    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerleave", onLeave);
    return () => {
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <div className="landing-stage" ref={stageRef} aria-label="Archer execution path in three dimensions">
      <div className="landing-stage-scene">
        <div className="landing-stage-floor" />
        <div className="landing-stage-orbit" />
        <div className="landing-stage-orbit is-inner" />
        <div className="landing-stage-beam" />
        <article className="landing-stage-panel">
          <header>
            <span className="landing-stage-dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <span>
              <Radio aria-hidden />
              Agent online
            </span>
          </header>
          <p className="landing-stage-prompt">Review ETH and prepare a $250 order.</p>
          <p className="landing-stage-reply">
            <Sparkles aria-hidden />
            Order prepared. Review before execution.
          </p>
          <div className="landing-stage-order">
            <div>
              <strong>ETH</strong>
              <small>Market · $250.00</small>
            </div>
            <span>LIVE</span>
          </div>
          <ul>
            {["Intent understood", "Policy checked", "Ready for approval"].map((item) => (
              <li key={item}>
                <Check aria-hidden />
                {item}
              </li>
            ))}
          </ul>
          <footer>
            <ShieldCheck aria-hidden />
            <span>Your approval required</span>
          </footer>
        </article>
        {nodes.map((node, index) => (
          <div
            className={`landing-stage-node is-${node.id}`}
            key={node.id}
            style={{ animationDelay: node.delay }}
          >
            <em>0{index + 1}</em>
            <strong>{node.label}</strong>
            <small>{node.detail}</small>
          </div>
        ))}
        <span className="landing-stage-chip is-chain">
          <Radio aria-hidden />
          Robinhood Chain
        </span>
        <span className="landing-stage-chip is-secure">
          <LockKeyhole aria-hidden />
          Policy bound
        </span>
      </div>
    </div>
  );
}
