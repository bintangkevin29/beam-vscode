import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { ChatStatus } from "../protocol";
import { companionLabel, companionMode, eyeOffset, injuryLevel, nextPanicStep, nextWanderStep, pickQuip, whipQuip } from "./doodle-lib";
import type { WhipThreat } from "./whip-lib";

const BUBBLE_MS = 2800;
const FIRST_PAUSE_MS = 1200;
const STUN_MS = 650;
const MARK_TTL_MS = 3600;
const MARK_INTERVAL_MS = 380;
const MAX_MARKS = 16;

interface WanderState {
  x: number;
  facing: -1 | 1;
  walkMs: number;
  pauseMs: number;
  walking: boolean;
  tick: number;
}

interface BloodMark {
  id: number;
  x: number;
  size: number;
}

export function DoodleCompanion({
  status,
  focused,
  text,
  cursor,
  whipState = "idle",
  whipCount = 0,
  whipTick = 0,
}: {
  status: ChatStatus;
  focused: boolean;
  text: string;
  cursor: number;
  whipState?: WhipThreat;
  whipCount?: number;
  whipTick?: number;
}) {
  const filterId = useId();
  const [quip, setQuip] = useState<string | null>(null);
  const [bounceTick, setBounceTick] = useState(0);
  const [flinchTick, setFlinchTick] = useState(0);
  const [splatTick, setSplatTick] = useState(0);
  const [stunned, setStunned] = useState(false);
  const [marks, setMarks] = useState<BloodMark[]>([]);
  const [wander, setWander] = useState<WanderState>({ x: 0.85, facing: -1, walkMs: 0, pauseMs: FIRST_PAUSE_MS, walking: false, tick: 0 });
  const trackRef = useRef<HTMLDivElement>(null);
  const walkerRef = useRef<HTMLDivElement>(null);
  const lastQuip = useRef("");
  const lastWhipTick = useRef(whipTick);
  const prevWhipState = useRef<WhipThreat>(whipState);
  const nextMarkId = useRef(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stunTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const mode = companionMode(status, focused, text.length);
  const injury = injuryLevel(whipCount);
  const worried = whipState === "hover";
  const panic = whipState === "armed";
  const scared = worried || panic || injury > 0;
  const rawEye = worried || stunned
    ? { x: 1.8 * wander.facing, y: 0.5 }
    : eyeOffset(mode, text, cursor, wander.walking);
  // Keep cursor eye tracking aligned with screen left/right when the body is flipped left.
  const eye = mode === "typing" && !worried && !panic ? { x: rawEye.x * wander.facing, y: rawEye.y } : rawEye;

  const liveX = (fallback: number): number => {
    const track = trackRef.current?.getBoundingClientRect();
    const walker = walkerRef.current?.getBoundingClientRect();
    const span = track && walker ? track.width - walker.width : 0;
    if (span <= 0 || !track || !walker) return fallback;
    return Number(Math.max(0, Math.min(1, (walker.left - track.left) / span)).toFixed(3));
  };

  const freezeInPlace = (nextPauseMs?: number) => {
    setWander((prev) => {
      if (!prev.walking && nextPauseMs === undefined) return prev;
      return { ...prev, x: liveX(prev.x), walkMs: 0, walking: false, ...(nextPauseMs !== undefined ? { pauseMs: nextPauseMs } : {}) };
    });
  };

  const dropBloodMark = (fallbackX: number) => {
    const id = nextMarkId.current++;
    const x = liveX(fallbackX);
    const size = Number((4 + Math.random() * 3.5).toFixed(1));
    setMarks((prev) => [...prev.slice(-(MAX_MARKS - 1)), { id, x, size }]);
    const cleanup = setTimeout(() => {
      markTimers.current.delete(cleanup);
      setMarks((prev) => prev.filter((mark) => mark.id !== id));
    }, MARK_TTL_MS);
    markTimers.current.add(cleanup);
  };

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      if (stunTimer.current !== null) clearTimeout(stunTimer.current);
      for (const id of markTimers.current) clearTimeout(id);
      markTimers.current.clear();
    },
    [],
  );

  // Hover freezes in place; unsheathing starts erratic running; sheathing returns to normal movement.
  useEffect(() => {
    const prev = prevWhipState.current;
    prevWhipState.current = whipState;
    if (whipState === "hover") {
      freezeInPlace();
    } else if (whipState === "armed") {
      if (prev !== "armed") freezeInPlace(0);
    } else if (prev === "armed") {
      if (stunTimer.current !== null) {
        clearTimeout(stunTimer.current);
        stunTimer.current = null;
      }
      setStunned(false);
      freezeInPlace(700);
    }
  }, [whipState]);

  // On whip hit, pause briefly to flinch (and splat blood at 3rd+), then continue running while armed.
  useEffect(() => {
    if (whipTick === lastWhipTick.current) return;
    lastWhipTick.current = whipTick;
    if (whipTick <= 0 || whipCount <= 0) return;
    freezeInPlace(0);
    setFlinchTick((count) => count + 1);
    if (whipCount >= 3) {
      setSplatTick((count) => count + 1);
      dropBloodMark(wander.x);
    }
    setStunned(true);
    if (stunTimer.current !== null) clearTimeout(stunTimer.current);
    stunTimer.current = setTimeout(() => {
      stunTimer.current = null;
      setStunned(false);
    }, STUN_MS);
    const line = whipQuip(whipCount);
    lastQuip.current = line;
    setQuip(line);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setQuip(null);
    }, BUBBLE_MS);
  }, [whipTick, whipCount]);

  // While bleeding (3rd+ whip), leave fading drip marks wherever the companion goes; clear on reset.
  useEffect(() => {
    if (injury < 3) {
      for (const id of markTimers.current) clearTimeout(id);
      markTimers.current.clear();
      setMarks([]);
      return;
    }
    const id = setInterval(() => dropBloodMark(wander.x), MARK_INTERVAL_MS);
    return () => clearInterval(id);
  }, [injury]);

  // Separate from the stroll scheduler so mode/quip/whip changes mid-walk cannot strand walking=true.
  useEffect(() => {
    if (!wander.walking) return;
    const id = setTimeout(() => {
      setWander((prev) => ({ ...prev, walking: false }));
    }, wander.walkMs);
    return () => clearTimeout(id);
  }, [wander.walking, wander.walkMs, wander.tick]);

  useEffect(() => {
    if (wander.walking || worried || stunned) return;
    if (!panic && (mode === "typing" || quip !== null)) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const delay = panic ? Math.min(wander.pauseMs, 90) : wander.pauseMs;
    const id = setTimeout(() => {
      setWander((prev) => {
        const step = panic ? nextPanicStep(prev.x) : nextWanderStep(prev.x, mode);
        return { x: step.target, facing: step.facing, walkMs: step.walkMs, pauseMs: step.pauseMs, walking: true, tick: prev.tick + 1 };
      });
    }, delay);
    return () => clearTimeout(id);
  }, [wander.walking, wander.pauseMs, mode, quip, worried, panic, stunned]);

  const onPoke = () => {
    const next = injury > 0 ? whipQuip(whipCount) : pickQuip(mode, lastQuip.current);
    lastQuip.current = next;
    setQuip(next);
    setBounceTick((count) => count + 1);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setQuip(null);
    }, BUBBLE_MS);
  };

  const mouth = worried || panic
    ? "M 26.8 33 Q 28.4 31.2 30 33 Q 31.6 34.8 33.2 33"
    : injury >= 2
      ? "M 26.6 33.6 Q 30 30.2 33.4 33.6"
      : injury === 1
        ? "M 27.2 33.2 Q 30 31.4 32.8 33.2"
        : quip !== null && mode !== "thinking"
          ? "M 26.8 31 Q 30 35 33.2 31"
          : mode === "thinking"
            ? "M 27.6 32.4 Q 30 31.3 32.4 32.4"
            : mode === "typing"
              ? "M 28.6 31.9 Q 30 33.2 31.4 31.9"
              : "M 27.4 31.5 Q 30 34 32.6 31.5";

  const walkerStyle = {
    "--doodle-x": String(wander.x),
    "--doodle-ms": `${wander.walkMs}ms`,
  } as CSSProperties;

  const rigKey = flinchTick > 0 ? `flinch-${flinchTick}` : `bounce-${bounceTick}`;
  const rigClass = flinchTick > 0 ? "doodle-rig flinch" : bounceTick > 0 ? "doodle-rig bounce" : "doodle-rig";

  return (
    <div ref={trackRef} className="doodle-track">
      {marks.map((mark) => (
        <span
          key={mark.id}
          className="doodle-blood-mark"
          aria-hidden="true"
          style={{ "--mark-x": String(mark.x), "--mark-w": `${mark.size}px` } as CSSProperties}
        />
      ))}
      <div
        ref={walkerRef}
        className="doodle-walker"
        data-mode={mode}
        data-walking={wander.walking ? "true" : undefined}
        data-worried={worried || stunned ? "true" : undefined}
        data-panic={panic && !stunned ? "true" : undefined}
        data-injury={injury > 0 ? String(injury) : undefined}
        data-side={wander.x < 0.5 ? "left" : "right"}
        style={walkerStyle}
      >
        {quip && (
          <div key={`${bounceTick}-${flinchTick}`} className="doodle-bubble" role="status" aria-live="polite">
            {quip}
          </div>
        )}
        <button
          type="button"
          className="doodle-btn"
          aria-label={companionLabel(mode)}
          title={companionLabel(mode)}
          // Keep focus in the message box on pointer clicks while preserving keyboard Tab focus.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onPoke}
        >
          <svg className="doodle-svg" viewBox="0 0 60 56" width="44" height="41" aria-hidden="true">
            <defs>
              <filter id={filterId} x="-18%" y="-18%" width="136%" height="136%">
                <feTurbulence type="fractalNoise" baseFrequency="0.048" numOctaves="2" seed="3" result="noise" />
                <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.05" xChannelSelector="R" yChannelSelector="G" />
              </filter>
            </defs>
            <ellipse className="doodle-shadow" cx="30" cy="53.2" rx="12" ry="1.8" />
            {splatTick > 0 && injury >= 3 && (
              <g key={`splat-${splatTick}`} className="doodle-splat">
                <circle cx="30" cy="28" r="2.2" style={{ "--dx": "-22px", "--dy": "-16px" } as CSSProperties} />
                <circle cx="30" cy="28" r="1.7" style={{ "--dx": "-26px", "--dy": "2px" } as CSSProperties} />
                <circle cx="30" cy="28" r="2.4" style={{ "--dx": "22px", "--dy": "-14px" } as CSSProperties} />
                <circle cx="30" cy="28" r="1.5" style={{ "--dx": "26px", "--dy": "4px" } as CSSProperties} />
                <circle cx="30" cy="28" r="1.9" style={{ "--dx": "-12px", "--dy": "-24px" } as CSSProperties} />
                <circle cx="30" cy="28" r="2" style={{ "--dx": "11px", "--dy": "-23px" } as CSSProperties} />
                <circle cx="30" cy="28" r="1.6" style={{ "--dx": "-16px", "--dy": "14px" } as CSSProperties} />
                <circle cx="30" cy="28" r="1.8" style={{ "--dx": "17px", "--dy": "13px" } as CSSProperties} />
              </g>
            )}
            <g key={rigKey} className={rigClass}>
              {mode === "thinking" && (
                <g className="doodle-dots" filter={`url(#${filterId})`}>
                  <circle className="doodle-dot doodle-dot-1" cx="21" cy="7.5" r="2" />
                  <circle className="doodle-dot doodle-dot-2" cx="30" cy="5.2" r="2" />
                  <circle className="doodle-dot doodle-dot-3" cx="39" cy="7.5" r="2" />
                </g>
              )}
              <g className="doodle-flip" transform={wander.facing < 0 ? "translate(60 0) scale(-1 1)" : undefined}>
                <g className="doodle-tail-wrap" filter={`url(#${filterId})`}>
                  <path className="doodle-tail" d="M 17 39.2 C 10.5 39.8, 7.8 34.8, 10.6 30.4" />
                </g>
                <g className="doodle-legs" filter={`url(#${filterId})`}>
                  <path
                    className="doodle-fill doodle-ink doodle-leg doodle-leg-l"
                    d="M 21.4 43.2 C 21 48, 21.5 52, 24.4 52 C 27 52, 27.3 48, 26.8 43.2 Z"
                  />
                  <path
                    className="doodle-fill doodle-ink doodle-leg doodle-leg-r"
                    d="M 33.2 43.2 C 32.7 48, 33 52, 35.6 52 C 38.5 52, 39 48, 38.6 43.2 Z"
                  />
                </g>
                <g className="doodle-body">
                  <g filter={`url(#${filterId})`}>
                    <path
                      className="doodle-fill doodle-ink doodle-arm doodle-arm-l"
                      d="M 17.4 33.4 C 13.8 34.4, 13.6 38.4, 16.8 39.2 C 18.2 39.5, 19.2 37.8, 18.8 35.4 Z"
                    />
                    <path
                      className="doodle-fill doodle-ink"
                      d="M 18 43.5 C 15.6 37.5, 15.8 25.5, 18.8 18.5 C 19.8 13.5, 22.4 13, 24.8 16.4 C 28 15.2, 32 15.2, 35.2 16.4 C 37.6 13, 40.2 13.5, 41.2 18.5 C 44.2 25.5, 44.4 37.5, 42 43.5 C 36.5 45.6, 23.5 45.6, 18 43.5 Z"
                    />
                    <path
                      className="doodle-fill doodle-ink doodle-arm doodle-arm-r"
                      d="M 42.6 33.4 C 46.2 34.4, 46.4 38.4, 43.2 39.2 C 41.8 39.5, 40.8 37.8, 41.2 35.4 Z"
                    />
                    <path className="doodle-ear" d="M 20.1 17.5 Q 21.3 15 23 17" />
                    <path className="doodle-ear" d="M 37 17 Q 38.7 15 39.9 17.5" />
                    <ellipse className="doodle-cheek" cx="19.8" cy="30.8" rx="2.6" ry="1.5" />
                    <ellipse className="doodle-cheek" cx="40.2" cy="30.8" rx="2.6" ry="1.5" />
                    {injury >= 1 && (
                      <>
                        <ellipse className="doodle-bruise" cx="20.4" cy="29.6" rx="4.2" ry="2.8" />
                        <g className="doodle-bandaid" transform="translate(34.5 19.6) rotate(20)">
                          <rect x="-4.2" y="-1.7" width="8.4" height="3.4" rx="1.2" />
                          <line x1="-1.2" y1="-1.5" x2="-1.2" y2="1.5" />
                          <line x1="1.2" y1="-1.5" x2="1.2" y2="1.5" />
                        </g>
                      </>
                    )}
                    {injury >= 2 && (
                      <>
                        <path className="doodle-bump doodle-ink" d="M 25.5 15.8 C 25.6 10.6, 33.4 10.6, 33.5 15.8" />
                        <ellipse className="doodle-bruise doodle-bruise-deep" cx="38.8" cy="32.8" rx="4.4" ry="3" />
                        <path className="doodle-scuff" d="M 20.5 36.2 L 24 38.8 M 23.8 35.8 L 20.8 39.1" />
                        <g className="doodle-bandaid" transform="translate(23.5 39.5) rotate(-18)">
                          <rect x="-3.8" y="-1.5" width="7.6" height="3" rx="1" />
                        </g>
                      </>
                    )}
                    {injury >= 3 && (
                      <g className="doodle-blood">
                        <path d="M 21.6 21.8 C 20.6 24.4, 21.4 27.6, 20.5 30.4" className="doodle-blood-line" />
                        <path d="M 38.2 28.4 C 39.2 31.8, 38.6 35.4, 39.4 39" className="doodle-blood-line" />
                        <circle cx="20.4" cy="32.2" r="1.4" />
                        <circle cx="39.6" cy="40.6" r="1.6" />
                        <path className="doodle-blood-drip" d="M 39.6 42 C 38.4 44.2, 38.6 46.2, 39.6 46.2 C 40.6 46.2, 40.8 44.2, 39.6 42 Z" />
                      </g>
                    )}
                    <path className="doodle-mouth" d={mouth} />
                    {scared && (
                      <g className="doodle-brows">
                        <path d="M 21.2 23.4 L 26.8 21.8" />
                        <path d="M 38.8 23.4 L 33.2 21.8" />
                      </g>
                    )}
                  </g>
                  <g className="doodle-eyes">
                    <g className="doodle-gaze" style={{ transform: `translate(${eye.x}px, ${eye.y}px)` }}>
                      {injury >= 2 ? (
                        <>
                          <path className="doodle-wince" d="M 22 25.4 L 26.2 27.2 L 22 29" />
                          <ellipse className="doodle-eye" cx="35.8" cy="27" rx="2.4" ry="2.8" />
                          <circle className="doodle-glint" cx="36.6" cy="26" r="0.9" />
                        </>
                      ) : worried || panic ? (
                        <>
                          <ellipse className="doodle-eye-wide" cx="24.2" cy="27" rx="3" ry="3.2" />
                          <ellipse className="doodle-eye-wide" cx="35.8" cy="27" rx="3" ry="3.2" />
                          <circle className="doodle-eye" cx="24.5" cy="27.2" r="1.35" />
                          <circle className="doodle-eye" cx="36.1" cy="27.2" r="1.35" />
                        </>
                      ) : (
                        <>
                          <ellipse className="doodle-eye" cx="24.2" cy="27" rx="2.2" ry="2.55" />
                          <ellipse className="doodle-eye" cx="35.8" cy="27" rx="2.2" ry="2.55" />
                          <circle className="doodle-glint" cx="25" cy="26.1" r="0.8" />
                          <circle className="doodle-glint" cx="36.6" cy="26.1" r="0.8" />
                        </>
                      )}
                    </g>
                  </g>
                  {scared && (
                    <g className="doodle-sweat">
                      <path d="M 45.4 20.6 C 43.8 23.6, 44 26, 45.4 26 C 46.8 26, 47 23.6, 45.4 20.6 Z" />
                      {injury >= 2 && <path className="doodle-sweat-2" d="M 14.2 21.8 C 12.8 24.4, 13 26.4, 14.2 26.4 C 15.4 26.4, 15.6 24.4, 14.2 21.8 Z" />}
                    </g>
                  )}
                  {mode === "thinking" && (
                    <g
                      className="doodle-glasses"
                      filter={`url(#${filterId})`}
                      transform={injury >= 2 ? "rotate(-9 30 27)" : undefined}
                    >
                      <path
                        className="doodle-lens"
                        d="M 19.8 27 C 19.8 23.8, 22 22.8, 24.2 22.8 C 26.6 22.8, 28.4 24.6, 28.4 27 C 28.4 29.4, 26.6 31.2, 24.2 31.2 C 21.8 31.2, 19.8 29.4, 19.8 27 Z"
                      />
                      <path
                        className="doodle-lens"
                        d="M 31.6 27 C 31.6 23.8, 33.4 22.8, 35.8 22.8 C 38.2 22.8, 40.2 24.6, 40.2 27 C 40.2 29.4, 38.2 31.2, 35.8 31.2 C 33.4 31.2, 31.6 29.4, 31.6 27 Z"
                      />
                      <path className="doodle-frame" d="M 28.4 26.7 Q 30 25.7 31.6 26.7" />
                      <path className="doodle-frame" d="M 19.8 26.4 L 16.2 25.6" />
                      <path className="doodle-frame" d="M 40.2 26.4 L 43.8 25.6" />
                    </g>
                  )}
                </g>
              </g>
            </g>
          </svg>
        </button>
      </div>
    </div>
  );
}
