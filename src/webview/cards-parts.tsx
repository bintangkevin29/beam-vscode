import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Icon, Spinner } from "./icons";
import type { SubagentPhase, ToolPhase } from "./cards-logic";
import { FileLink } from "./file-link";

/** A triangle with an exclamation mark. `icons.tsx` has no warning icon. */
export function AlertIcon({ size = 14 }: { size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

const markLabels: Record<ToolPhase | SubagentPhase, string> = { running: "Running", done: "Done", completed: "Completed", failed: "Failed", cancelled: "Cancelled" };

/** A spinner, a green check, a red x or a gray x. The label is for screen readers. */
export function StatusMark({ phase, size = 13 }: { phase: ToolPhase | SubagentPhase; size?: number }): ReactElement {
  return (
    <span className="st-mark" data-phase={phase} role="img" aria-label={markLabels[phase]}>
      {phase === "running" ? <Spinner size={Math.min(size, 12)} /> : <Icon name={phase === "done" || phase === "completed" ? "check" : "x"} size={size} />}
    </span>
  );
}

/** `+12 −3`. A count that is zero or missing is left out, and so is the whole thing when there is no count at all. */
export function Stat({ added, removed }: { added?: number; removed?: number }): ReactElement | null {
  if (!added && !removed) return null;
  return (
    <span className="stat">
      {Boolean(added) && <span className="add">+{added}</span>}
      {Boolean(removed) && <span className="del">−{removed}</span>}
    </span>
  );
}

export function Chevron({ size = 13 }: { size?: number }): ReactElement {
  return <Icon name="chevRight" size={size} className="chev" />;
}

/** One line of an explored-files list or of a subagent's step log: a verb, a path, a command or a query, and a small mark. `showDone` also marks the lines that went well. */
export function ExploreLine({ verb = "", text, path, phase = "done", showDone = false }: { verb?: string; text: string; path?: string; phase?: ToolPhase; showDone?: boolean }): ReactElement {
  return (
    <div className="explore-item" data-phase={phase}>
      {verb && <span className="verb">{verb}</span>}
      <span className="path" title={path ? undefined : text}>
        {path ? <FileLink path={path}>{text}</FileLink> : text}
      </span>
      {(phase !== "done" || showDone) && <StatusMark phase={phase} size={11} />}
    </div>
  );
}

/** The body of a card that folds. It mounts at the first opening and stays mounted, so the height can animate both ways (`.collapse` in `cards.css`) and a diff is not highlighted again at each opening. A body that is open at the first render does not animate. */
export function Collapse({ open, id, children }: { open: boolean; id?: string; children: ReactNode }): ReactElement | null {
  const element = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  if (open && !mounted) setMounted(true);
  useLayoutEffect(() => {
    // Reading the height commits the style of the closed state, so the change to the open state has something to animate from.
    void element.current?.offsetHeight;
    setShown(open);
  }, [open, mounted]);
  if (!mounted) return null;
  return (
    <div ref={element} className="collapse" id={id} data-open={shown} inert={!open}>
      <div>{children}</div>
    </div>
  );
}
