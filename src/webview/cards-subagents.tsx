import { useContext, useEffect, useId, useState } from "react";
import type { SubagentItem } from "./state";
import { currentStep, elapsedMs, formatElapsed, ranInParallel, stateLabel, stepTarget, stepVerb, subagentBadge, subagentModelLabel, subagentPhase, subagentsSummary, subagentsTitle, toolPhase } from "./cards-logic";
import { Chevron, Collapse, ExploreLine, StatusMark } from "./cards-parts";
import { Icon, Spinner } from "./icons";
import { InlineCode } from "./markdown";
import { PlanModelContext } from "./util";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** The time, renewed every second while `active`. All cards share one interval, and it runs only while a card has a running subagent. */
function useClock(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return subscribe(() => setNow(Date.now()));
  }, [active]);
  return now;
}

/** A click that ends a text selection inside the row must not fold the row. */
function selectingIn(element: HTMLElement): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode));
}

/** Consecutive subagents of one turn (a `toTurns` row). One subagent is a group too. `rootPath` shortens the paths of the steps. */
export function SubagentsCard({ items, rootPath }: { items: SubagentItem[]; rootPath?: string }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const summary = subagentsSummary(items.map((item) => item.state));
  const now = useClock(summary.running > 0);
  const parallel = items.length > 1 && ranInParallel(items);
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <div className="card subs">
      <div className="subs-head">
        <Icon name="fork" size={14} className="subs-ico" />
        <b>{subagentsTitle(items.length)}</b>
        <span className="d">{parallel ? (summary.running ? "working in parallel" : "ran in parallel") : ""}</span>
        <span className={summary.tone === "neutral" ? "pill" : `pill ${summary.tone}`}>
          {summary.tone === "run" && <Spinner size={10} />}
          {summary.tone === "pass" && <Icon name="check" size={11} />}
          {summary.label}
        </span>
      </div>
      {items.map((item) => (
        <SubagentRow key={item.key} item={item} now={now} open={expanded.has(item.id)} onToggle={() => toggle(item.id)} rootPath={rootPath} />
      ))}
    </div>
  );
}

function SubagentRow({ item, now, open, onToggle, rootPath }: { item: SubagentItem; now: number; open: boolean; onToggle: () => void; rootPath: string | undefined }) {
  const bodyId = useId();
  const planModel = useContext(PlanModelContext);
  const phase = subagentPhase(item.state);
  const badge = subagentBadge(item.name, item.model);
  const elapsed = elapsedMs(item, now);
  const step = currentStep(item.steps.at(-1)?.tool, rootPath);
  return (
    <div className="sub" data-phase={phase} data-open={open || undefined}>
      <div className="sub-head" onClick={(event) => !selectingIn(event.currentTarget) && onToggle()}>
        <button type="button" className="sub-row" aria-expanded={open} aria-controls={bodyId}>
          <StatusMark phase={phase} size={14} />
          <span className="sub-type" data-tone={badge.tone} title={badge.title}>
            {badge.label}
          </span>
          {item.model && (
            <span className="sub-model" title={`Model: ${item.model}`}>
              {subagentModelLabel(item.model, planModel)}
            </span>
          )}
          <span className="sub-task" title={item.task}>
            {item.task}
          </span>
          {elapsed !== undefined && <span className="sub-meta">{formatElapsed(elapsed)}</span>}
          <Chevron />
        </button>
        {phase === "running" ? (
          <div className="sub-step live" title={step}>
            <span className="shimmer">{step}</span>
          </div>
        ) : item.result?.trim() ? (
          <div className="sub-step result" data-clamp={!open || undefined}>
            <InlineCode text={item.result.trim()} />
          </div>
        ) : (
          <div className="sub-step state">{stateLabel(item.state)}</div>
        )}
      </div>
      <Collapse open={open} id={bodyId}>
        <div className="sub-body">
          {item.steps.length > 0 ? (
            <div className="explore-list">
              {item.steps.map((step) => (
                <ExploreLine key={step.id} verb={stepVerb(step.tool)} text={stepTarget(step.tool, rootPath)} path={step.tool.kind !== "execute" && step.tool.kind !== "search" ? step.tool.locations?.[0] : undefined} phase={toolPhase(step.tool.status)} showDone />
              ))}
            </div>
          ) : (
            <div className="sub-empty">{phase === "running" && !item.replayed ? "No steps yet" : "No steps recorded"}</div>
          )}
        </div>
      </Collapse>
    </div>
  );
}
