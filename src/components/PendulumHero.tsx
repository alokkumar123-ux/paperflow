"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pause, Play } from "lucide-react";
import type { Pendulum, PendulumOptions } from "@/lib/pendulum/engine";
import "@/lib/pendulum/pendulum.css";

type Props = {
  options: PendulumOptions;
  children: ReactNode;
};

export default function PendulumHero({ options, children }: Props) {
  const ref = useRef<HTMLElement>(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element || paused || reducedMotion || unavailable) return;

    let active = true;
    let engine: Pendulum | undefined;
    void import("@/lib/pendulum/engine").then(({ createPendulum }) => {
      if (!active) return;
      engine = createPendulum(element, options);
      if (element.classList.contains("pd-still")) setUnavailable(true);
    }).catch(() => {
      if (active) setUnavailable(true);
    });
    return () => {
      active = false;
      engine?.destroy();
    };
  }, [options, paused, reducedMotion, unavailable]);

  const staticHero = paused || reducedMotion || unavailable;
  const { bg, bg2, ink, paper, tile } = options.colors;

  return (
    <section
      ref={ref}
      className={`pd pd-upper paperflow-pendulum${staticHero ? " pd-static" : ""}`}
      style={{
        "--pd-bg": bg, "--pd-bg2": bg2, "--pd-ink": ink, "--pd-paper": paper,
        "--pd-tile": tile, "--pd-font": "var(--font-bricolage), system-ui, sans-serif",
      } as React.CSSProperties}
    >
      <div className="pd-wipe" aria-hidden="true" />
      <div className="pd-glow" aria-hidden="true" />
      <h1 className="pd-sr" data-sr>PaperFlow. {options.answer}</h1>
      <div className="pd-lines" aria-hidden="true">
        <p className="pd-line pd-q"><span data-q>{options.questions[0].text}</span></p>
        <p className="pd-line pd-a"><span data-a>{options.answer}</span></p>
      </div>
      <a className="pd-hit" href={options.answerLink} aria-label="Open your shop" />
      <div className="pd-shadow" aria-hidden="true" />
      <svg className="pd-cord" aria-hidden="true"><line /><circle r="3.4" /></svg>
      <canvas className="pd-gl" aria-hidden="true" />
      <span className="pd-grab" aria-hidden="true" />
      <div className="pd-static-tile" aria-hidden="true"><span>{options.letters}</span></div>
      <div className="pd-foot">{children}</div>
      {!reducedMotion && !unavailable && (
        <button
          className="pd-motion-control"
          type="button"
          aria-label={paused ? "Play animation" : "Pause animation"}
          onClick={() => setPaused((value) => !value)}
        >
          {paused ? <Play size={17} /> : <Pause size={17} />}
        </button>
      )}
    </section>
  );
}
