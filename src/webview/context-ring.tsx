import type { ContextUsage } from "../protocol";
import { fillOf, levelOf } from "./context-lib";

const RADIUS = 7;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** The prototype's ring: a track and an arc for the share of the window that is used. The color comes from the level (CSS, `data-level`). */
export function ContextRing({ usage }: { usage: ContextUsage }) {
  const fill = fillOf(usage.used, usage.max);
  // A nonzero use always draws a visible arc.
  const arc = usage.used > 0 ? Math.max(fill, 0.02) : 0;
  return (
    <svg className="ctx-ring" data-level={levelOf(usage.used, usage.max)} width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle className="track" cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2" />
      <circle className="arc" cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${CIRCUMFERENCE * arc} ${CIRCUMFERENCE}`} transform="rotate(-90 9 9)" />
    </svg>
  );
}
