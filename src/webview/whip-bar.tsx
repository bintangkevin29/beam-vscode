import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import whipSnapAsset from "./assets/whip-snap.mp3";
import { createWhipSim, stepWhip, WHIP_HANDLE_END, WHIP_NODES, WHIP_RETRACT_MS, whipSegmentPath, type WhipSim, type WhipThreat } from "./whip-lib";

type WhipPhase = "idle" | "armed" | "retracting";

const whipAudioUrl = () => new URL(whipSnapAsset, import.meta.url).href;

export function WhipBar({ onStateChange, onCrack }: { onStateChange: (state: WhipThreat) => void; onCrack: () => void }) {
  const [hovered, setHovered] = useState(false);
  const [phase, setPhase] = useState<WhipPhase>("idle");
  const [spark, setSpark] = useState<{ x: number; y: number; tick: number } | null>(null);

  const dockRef = useRef<HTMLButtonElement>(null);
  const phaseRef = useRef<WhipPhase>("idle");
  const cursorRef = useRef({ x: 0, y: 0 });
  const simRef = useRef<WhipSim | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef(0);
  const sparkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCrackRef = useRef(onCrack);
  onCrackRef.current = onCrack;

  // Direct SVG path refs keep the 60fps physics loop off React's render path.
  const handlePathRef = useRef<SVGPathElement>(null);
  const lashThickRef = useRef<SVGPathElement>(null);
  const lashMidRef = useRef<SVGPathElement>(null);
  const lashTipRef = useRef<SVGPathElement>(null);
  const crackerRef = useRef<SVGPathElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    onStateChange(phase === "armed" ? "armed" : hovered ? "hover" : "idle");
  }, [hovered, phase, onStateChange]);

  const stopLoop = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  };

  const paintWhip = (sim: WhipSim, opacity = 1) => {
    const { nodes } = sim;
    handlePathRef.current?.setAttribute("d", whipSegmentPath(nodes, 0, WHIP_HANDLE_END));
    lashThickRef.current?.setAttribute("d", whipSegmentPath(nodes, WHIP_HANDLE_END, 6));
    lashMidRef.current?.setAttribute("d", whipSegmentPath(nodes, 6, 11));
    lashTipRef.current?.setAttribute("d", whipSegmentPath(nodes, 11, WHIP_NODES - 2));
    crackerRef.current?.setAttribute("d", whipSegmentPath(nodes, WHIP_NODES - 2, WHIP_NODES - 1));
    if (svgRef.current) svgRef.current.style.opacity = String(opacity);
  };

  const playSnap = () => {
    try {
      if (!audioRef.current) audioRef.current = new Audio(whipAudioUrl());
      audioRef.current.currentTime = 0;
      void audioRef.current.play().catch(() => {});
    } catch {
      // Audio playback can be unavailable in headless environments.
    }
  };

  const startArmedLoop = (startMs: number) => {
    let lastMs = startMs;
    const tick = (now: number) => {
      if (phaseRef.current !== "armed" || !simRef.current) return;
      const result = stepWhip(simRef.current, cursorRef.current.x, cursorRef.current.y, now - lastMs, now, true);
      lastMs = now;
      paintWhip(simRef.current, 1);
      if (result.cracked) {
        playSnap();
        onCrackRef.current();
        setSpark((prev) => ({ x: result.tipX, y: result.tipY, tick: (prev?.tick ?? 0) + 1 }));
        if (sparkTimerRef.current !== null) clearTimeout(sparkTimerRef.current);
        sparkTimerRef.current = setTimeout(() => {
          sparkTimerRef.current = null;
          setSpark(null);
        }, 240);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const startRetractLoop = () => {
    stopLoop();
    const sim = simRef.current;
    const dock = dockRef.current?.getBoundingClientRect();
    if (!sim || !dock) {
      phaseRef.current = "idle";
      setPhase("idle");
      document.body.classList.remove("whip-wielding");
      return;
    }
    phaseRef.current = "retracting";
    setPhase("retracting");
    document.body.classList.remove("whip-wielding");

    const fromX = cursorRef.current.x;
    const fromY = cursorRef.current.y;
    const toX = dock.left + 4;
    const toY = dock.top + dock.height / 2;
    const startMs = performance.now();
    let lastMs = startMs;

    const tick = (now: number) => {
      if (phaseRef.current !== "retracting" || !simRef.current) return;
      const t = Math.min(1, (now - startMs) / WHIP_RETRACT_MS);
      const ease = t * t;
      stepWhip(simRef.current, fromX + (toX - fromX) * ease, fromY + (toY - fromY) * ease, now - lastMs, now, false);
      lastMs = now;
      paintWhip(simRef.current, Math.max(0, 1 - t));
      if (t >= 1) {
        simRef.current = null;
        phaseRef.current = "idle";
        setPhase("idle");
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      cursorRef.current = { x: event.clientX, y: event.clientY };
    };
    const onRelease = () => {
      if (phaseRef.current === "armed") startRetractLoop();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    window.addEventListener("blur", onRelease);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onRelease);
      window.removeEventListener("pointercancel", onRelease);
      window.removeEventListener("blur", onRelease);
      stopLoop();
      if (sparkTimerRef.current !== null) clearTimeout(sparkTimerRef.current);
      document.body.classList.remove("whip-wielding");
      onStateChange("idle");
    };
  }, [onStateChange]);

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    stopLoop();
    cursorRef.current = { x: event.clientX, y: event.clientY };
    try {
      if (!audioRef.current) audioRef.current = new Audio(whipAudioUrl());
      audioRef.current.load();
    } catch {
      // Ignore audio preload errors in unsupported environments.
    }

    const now = performance.now();
    simRef.current = createWhipSim(event.clientX, event.clientY, now);
    phaseRef.current = "armed";
    setPhase("armed");
    document.body.classList.add("whip-wielding");
    startArmedLoop(now);
  };

  return (
    <>
      <button
        ref={dockRef}
        type="button"
        className="whip-dock"
        data-phase={phase}
        aria-label="Pull out whip"
        title="Click and drag to whip"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={onPointerDown}
      >
        <span className="whip-dock-grip" aria-hidden="true">
          <svg viewBox="0 0 28 16" width="24" height="14">
            <path className="whip-dock-handle" d="M 3 8 L 11 8" />
            <path className="whip-dock-coil" d="M 11 8 C 16 8, 17 3.5, 21 4.5 C 24.5 5.4, 24.5 11.2, 20.5 11.5 C 17 11.8, 16.2 9.5, 19.2 8.2" />
          </svg>
        </span>
      </button>
      {(phase === "armed" || phase === "retracting") &&
        createPortal(
          <svg ref={svgRef} className="whip-overlay" aria-hidden="true">
            <path ref={lashThickRef} className="whip-lash whip-lash-thick" />
            <path ref={lashMidRef} className="whip-lash whip-lash-mid" />
            <path ref={lashTipRef} className="whip-lash whip-lash-tip" />
            <path ref={crackerRef} className="whip-cracker" />
            <path ref={handlePathRef} className="whip-handle" />
            {spark && (
              <g key={spark.tick} className="whip-spark" transform={`translate(${spark.x.toFixed(1)} ${spark.y.toFixed(1)})`}>
                <line x1="-14" y1="-4" x2="-6" y2="-2" />
                <line x1="14" y1="4" x2="6" y2="2" />
                <line x1="-6" y1="-13" x2="-2" y2="-5" />
                <line x1="6" y1="13" x2="2" y2="5" />
                <line x1="10" y1="-10" x2="4" y2="-4" />
                <line x1="-10" y1="10" x2="-4" y2="4" />
              </g>
            )}
          </svg>,
          document.body,
        )}
    </>
  );
}
