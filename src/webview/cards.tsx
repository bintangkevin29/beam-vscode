import { memo, useContext, useEffect, useId, useRef, useState } from "react";
import type { ModelCatalog, ToolInfo } from "../protocol";
import { allAnswered, answersFrom, answersOnClick, chosenLabels, editNote, editNoteText, exploreCount, exploreTarget, exploreVerb, fileCount, kindIcon, shellCommand, shellState, splitPath, stripAnsi, toggleOption, toolPhase } from "./cards-logic";
import { Chevron, Collapse, ExploreLine, StatusMark, Stat } from "./cards-parts";
import { InlineDiff } from "./code-block";
import { FileIcon } from "./file-icon";
import { Icon, Spinner } from "./icons";
import { FileLink } from "./file-link";
import { InlineCode, Markdown } from "./markdown";
import { ModelMenu } from "./composer-menus";
import type { Item, ToolItem } from "./state";
import { ChangesContext, DiffOwnersContext, PlanModelContext, relativeTo, useChatId } from "./util";
import { post } from "./vscode";

export { ChangeGroup, ChangesBar, ChangesCard } from "./cards-changes";
export { SubagentsCard } from "./cards-subagents";

/** `busy` disables Revert while the chat works; the backend ignores a revert then anyway. `turnRunning`: the card's turn has not ended. */
export const ToolCard = memo(function ToolCard({ id, tool, turn, rootPath, busy = false, turnRunning = false }: { id: string; tool: ToolInfo; turn: string | undefined; rootPath: string | undefined; busy?: boolean; turnRunning?: boolean }) {
  const owners = useContext(DiffOwnersContext);
  switch (tool.kind) {
    case "edit":
    case "delete":
    case "move":
      return <EditCard tool={tool} turn={turn} rootPath={rootPath} busy={busy} owner={owners.has(id)} turnRunning={turnRunning} />;
    case "execute":
      return <ShellCard tool={tool} />;
    default:
      return <ToolRow tool={tool} rootPath={rootPath} />;
  }
});

/** The plan card's menu never opens an effort flyout: the Task tool takes only the model's saved level, so a level pick would show a choice that the CLI rejects. */
const EMPTY_CATALOG: ModelCatalog = {};

/** The `diff` of an edit tool call is not always the whole file, so the card does not use it. A completed edit of a live turn carries its own change (`tool.edit`, from `TurnReview.edited`), which gives its counts and inline diff. Without it, the card falls back to the turn's net change (`src/review.ts`), which arrives when the turn ends. */
function EditCard({ tool, turn, rootPath, busy, owner, turnRunning }: { tool: ToolInfo; turn: string | undefined; rootPath: string | undefined; busy: boolean; owner: boolean; turnRunning: boolean }) {
  const chatId = useChatId();
  const changes = useContext(ChangesContext);
  const diffId = useId();
  const [open, setOpen] = useState(false);
  const path = tool.locations?.[0];
  const entry = turn && path ? changes.get(turn)?.find((file) => file.path === path) : undefined;
  const reverted = Boolean(entry?.reverted);
  const own = tool.edit;
  const note = editNote({ kind: tool.kind, status: tool.status, path, turn, own, entry, owner, turnRunning });
  // The turn's net change belongs to the file's last edit card, which alone has the Revert button: it acts on the file as it was before the turn.
  const later = tool.kind === "edit" && Boolean(turn) && !owner;
  const counts = own ?? (later ? undefined : entry);
  // A reverted file shows no diff, as its edits are undone.
  const patch = reverted ? undefined : (own?.patch ?? (owner ? entry?.patch : undefined));
  const diffOpen = patch !== undefined && open;
  const phase = toolPhase(tool.status);
  const isNew = tool.detail === "new file" || entry?.status === "added";
  const isDeleted = tool.kind === "delete" || entry?.status === "deleted";
  // A deleted file, or a new file that was reverted, is not on disk, so the name cannot open it.
  const onDisk = !(isDeleted && !reverted) && !(entry?.status === "added" && reverted);
  // During the turn, the Diff button compares the file before the turn with the file now.
  const diff = turn && path && tool.status === "completed" ? { turn, path } : undefined;
  const revert = turn && path && entry?.revertible && !later ? { turn, path } : undefined;
  const counted = Boolean(counts?.added || counts?.removed);
  const { name, dir } = path ? splitPath(path, rootPath) : { name: "", dir: "" };
  return (
    <div className="card edit" data-phase={phase} data-reverted={reverted || undefined}>
      <div className="card-top">
        {patch !== undefined && (
          <button type="button" className="diff-toggle" aria-expanded={diffOpen} aria-controls={diffId} aria-label={`${diffOpen ? "Hide" : "Show"} the changes of ${name}`} onClick={() => setOpen(!open)}>
            <Chevron size={10} />
          </button>
        )}
        {path ? (
          <>
            <FileIcon name={name} size={12} />
            <span className="fname" title={path}>
              {onDisk ? <FileLink path={path}>{name}</FileLink> : name}
            </span>
            <span className="fdir">{dir}</span>
          </>
        ) : (
          <>
            <Icon name="files" size={11} className="head-ico" />
            <span className="lbl">
              <InlineCode text={relativeTo(tool.title, rootPath)} />
            </span>
          </>
        )}
        {isNew && <span className="tag new">new</span>}
        {isDeleted && <span className="tag del">deleted</span>}
        {note ? (
          <span className="tag muted" title={editNoteText[note].title}>
            {editNoteText[note].label}
          </span>
        ) : (
          <Stat added={counts?.added} removed={counts?.removed} />
        )}
        {phase !== "done" ? <StatusMark phase={phase} size={10} /> : !counted && <StatusMark phase="done" size={10} />}
        {(diff || revert) && (
          <span className="card-actions">
            {diff && (
              <button type="button" className="icon-btn" aria-label="Open diff" title="Compare the file before the turn with the file now" onClick={() => post({ type: "open-diff", chatId, ...diff })}>
                <Icon name="eye" size={11} />
              </button>
            )}
            {revert && (
              <button
                type="button"
                className="icon-btn"
                disabled={busy}
                aria-label={reverted ? "Reapply" : "Revert"}
                title={reverted ? "Write the file as it was at the end of the turn" : "Restore the file to its state before the turn"}
                onClick={() => post({ type: reverted ? "reapply" : "revert", chatId, turn: revert.turn, paths: [revert.path] })}
              >
                <span className={reverted ? "flip" : undefined}>
                  <Icon name="undo" size={11} />
                </span>
              </button>
            )}
          </span>
        )}
      </div>
      <Collapse open={diffOpen && path !== undefined} id={diffId}>
        {patch !== undefined && path && <InlineDiff patch={patch} path={path} />}
      </Collapse>
    </div>
  );
}

function ShellCard({ tool }: { tool: ToolInfo }) {
  const [open, setToggled] = useState(false);
  const state = shellState(tool);
  const output = tool.output ? stripAnsi(tool.output) : "";
  const { line, full } = shellCommand(tool);
  const head = (
    <>
      <Icon name="terminal" size={11} className="head-ico" />
      <span className="prompt">$</span>
      <span className="cmd" data-full={open || undefined} title={full}>
        {open ? full : line}
      </span>
      {state === "running" && (
        <span className="pill run" title="Running" aria-label="Running">
          <Spinner size={8} />
        </span>
      )}
      {state === "background" && (
        <span className="pill run" title="Still running in the background">
          <Spinner size={8} />
          Background
        </span>
      )}
      {state === "passed" && (
        <span className="pill pass" title="Passed" aria-label="Passed">
          <Icon name="check" size={9} />
        </span>
      )}
      {state === "failed" && (
        <span className="pill fail">
          <Icon name="x" size={9} />
          Failed{tool.detail ? ` · ${tool.detail}` : ""}
        </span>
      )}
      {state === "cancelled" && (
        <span className="pill cancelled">
          <Icon name="x" size={9} />
          Cancelled
        </span>
      )}
    </>
  );
  return (
    <div className="card shell" data-state={state}>
      <button type="button" className="card-head shell-head" aria-expanded={open} onClick={() => setToggled(!open)}>
        {head}
        <Chevron size={10} />
      </button>
      <Collapse open={open && output !== ""}>
        <pre className="shell-out">{output}</pre>
      </Collapse>
    </div>
  );
}

/** A read, a search, a fetch, a thought or any other tool call: one compact line that opens when it has files or output to show. */
function ToolRow({ tool, rootPath }: { tool: ToolInfo; rootPath: string | undefined }) {
  const [open, setOpen] = useState(false);
  const locations = tool.locations ?? [];
  const output = tool.output ? stripAnsi(tool.output) : "";
  const expandable = locations.length > 0 || output !== "";
  const phase = toolPhase(tool.status);
  return (
    <div className="tool-item" data-phase={phase} data-kind={tool.kind}>
      <button type="button" className="row" aria-expanded={expandable ? open : undefined} disabled={!expandable} onClick={() => setOpen(!open)}>
        <Icon name={kindIcon(tool.kind)} size={11} className="row-ico" />
        <span className="lbl">
          <InlineCode text={relativeTo(tool.title, rootPath)} />
        </span>
        {tool.detail && <span className="row-detail">{tool.detail}</span>}
        <StatusMark phase={phase} size={10} />
        {expandable && <Chevron size={10} />}
      </button>
      <Collapse open={open && expandable}>
        <div className="row-body">
          {locations.length > 0 && (
            <div className="explore-list">
              {locations.map((location) => (
                <ExploreLine key={location} text={relativeTo(location, rootPath)} path={location} />
              ))}
            </div>
          )}
          {output && <pre className="shell-out">{output}</pre>}
        </div>
      </Collapse>
    </div>
  );
}

/** Consecutive `read` and `search` tool calls of one turn (a `toTurns` row). */
export function ExploreCard({ items, rootPath }: { items: ToolItem[]; rootPath: string | undefined }) {
  const [open, setOpen] = useState(false);
  const running = items.some((item) => toolPhase(item.tool.status) === "running");
  const count = exploreCount(items.map((item) => item.tool));
  return (
    <div className="explore">
      <button type="button" className="row" aria-expanded={open} onClick={() => setOpen(!open)}>
        {running ? <Spinner size={10} /> : <Icon name="check" size={11} className="ok" />}
        <span className="lbl">
          {running ? (
            <span className="shimmer">Exploring…</span>
          ) : (
            <>
              Explored <b>{fileCount(count)}</b>
            </>
          )}
        </span>
        <Chevron size={10} />
      </button>
      <Collapse open={open}>
        <div className="explore-list">
          {items.map((item) => {
            const { text, path } = exploreTarget(item.tool, rootPath);
            return <ExploreLine key={item.key} verb={exploreVerb(item.tool)} text={text} path={path} phase={toolPhase(item.tool.status)} />;
          })}
        </div>
      </Collapse>
    </div>
  );
}

/** The agent's `cursor/create_plan`: it waits until the user builds or rejects the plan. Build keeps the chat's session and model; the second button builds the plan with one Task subagent per to-do, whose model the picker on its right sets. */
export function PlanCard({ plan }: { plan: Extract<Item, { kind: "plan" }> }) {
  const chatId = useChatId();
  const planModel = useContext(PlanModelContext);
  const [model, setModel] = useState<string>();
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const { outcome } = plan;
  const body = plan.plan.replace(/^#\s+(.*)\n+/, (heading, title: string) => (title.trim() === plan.name ? "" : heading));
  const build = () => post({ type: "build-plan", chatId, id: plan.id });
  // The Task tool takes only the model at the parameters the CLI saved for it, so the menu offers the models that have such an ID and no effort flyout.
  const rows = planModel ? planModel.model.values.filter((row) => planModel.executors[row.value] !== undefined) : [];
  const label = model ? (rows.find((row) => row.value === model)?.name ?? model) : "Same as chat";
  const buildWithSubagent = () => post({ type: "build-plan", chatId, id: plan.id, subagent: { model: model && planModel?.executors[model] } });
  // The card is outside the composer, so its menu closes itself: a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-menu-root]")) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className={outcome ? `card plan resolved ${outcome}` : "card plan"}>
      <div className="plan-head">
        <Icon name="list" size={14} className="head-ico" />
        <span className="plan-name">{plan.name || "Plan"}</span>
      </div>
      {plan.overview && (
        <div className="plan-overview">
          <InlineCode text={plan.overview} />
        </div>
      )}
      {body.trim() && (
        <div className="message prose plan-body">
          <Markdown text={body} />
        </div>
      )}
      {plan.todos.length > 0 && (
        <ol className="plan-steps">
          {plan.todos.map((todo, index) => (
            <li key={index} data-status={todo.status}>
              <span className="step-mark">{todo.status === "in_progress" ? <Spinner size={10} /> : todo.status === "completed" ? <Icon name="check" size={11} /> : index + 1}</span>
              <span className="step-text">
                <InlineCode text={todo.content} />
              </span>
            </li>
          ))}
        </ol>
      )}
      {outcome ? (
        <div className="plan-result">{outcome === "accepted" ? "Accepted" : outcome === "rejected" ? "Rejected" : "Cancelled"}</div>
      ) : (
        <div className="plan-actions">
          <button type="button" className="btn primary" title="Accept the plan, then switch to Agent mode and implement it in this chat" onClick={build}>
            Build
          </button>
          <span className="plan-pick" data-menu-root>
            <button type="button" className="btn" title="Accept the plan, then implement it with one Task subagent per to-do, which can use another model" onClick={buildWithSubagent}>
              Build with subagent
            </button>
            <button
              ref={more}
              type="button"
              className={open ? "btn pick-btn open" : "btn pick-btn"}
              title={`Subagent model: ${label}`}
              aria-label={`Subagent model: ${label}`}
              aria-haspopup="menu"
              aria-expanded={open}
              disabled={!planModel || rows.length === 0}
              onClick={() => setOpen(!open)}
            >
              <span className="lbl">{label}</span>
              <Icon name="chevDown" size={12} className="chev" />
            </button>
            {open && planModel && (
              <ModelMenu
                anchor={more}
                rows={[{ value: "", name: "Same as chat" }, ...rows]}
                title="Subagent model"
                current={model ?? ""}
                /* An empty catalog: no row opens an effort flyout, because the Task tool takes no level of its own. */
                catalog={EMPTY_CATALOG}
                focus={false}
                footer={<div className="menu-note">The Task tool runs a subagent only on a model with a saved level of its own, and on exactly that level: it rejects another effort or fast setting. Models without one are not listed. The CLI also refuses models that are off its own allowed list. beam learns that list from the agent's first Plan mode reply, so until then a listed model can still fail: pick Same as chat then.</div>}
                onPick={(value) => {
                  setOpen(false);
                  setModel(value || undefined);
                }}
              />
            )}
          </span>
          <button type="button" className="btn ghost" title="Reject the plan; the agent goes on and sees the rejection" onClick={() => post({ type: "reject-plan", chatId, id: plan.id })}>
            Reject
          </button>
        </div>
      )}
    </div>
  );
}

/** The agent's `cursor/ask_question`: one block of options for each question. The agent waits until the card has an answer. */
export function QuestionCard({ question }: { question: Extract<Item, { kind: "question" }> }) {
  const chatId = useChatId();
  const [selections, setSelections] = useState<Record<string, string[]>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const { questions, outcome } = question;
  const resolved = outcome !== undefined;
  const direct = answersOnClick(questions);
  const ready = allAnswered(questions, selections, texts);
  const answer = (answers: ReturnType<typeof answersFrom>) => post({ type: "answer-question", chatId, id: question.id, outcome: "answered", answers });
  const choose = (id: string, optionId: string, allowMultiple: boolean) => {
    if (direct) return answer([{ questionId: id, selectedOptionIds: [optionId] }]);
    setSelections((current) => ({ ...current, [id]: toggleOption(current[id] ?? [], optionId, allowMultiple) }));
    if (!allowMultiple) setTexts((current) => ({ ...current, [id]: "" }));
  };
  const type = (id: string, text: string, allowMultiple: boolean) => {
    setTexts((current) => ({ ...current, [id]: text }));
    if (!allowMultiple && text.trim()) setSelections((current) => ({ ...current, [id]: [] }));
  };
  return (
    <div className={resolved ? "card question resolved" : "card question"}>
      <div className="q-head">
        <Icon name="message" size={14} className="head-ico" />
        <span className="q-title">{question.title ?? "The agent has a question"}</span>
      </div>
      {questions.map((entry) => {
        const chosen = resolved ? new Set(question.answers?.find((answer) => answer.questionId === entry.id)?.selectedOptionIds) : new Set(selections[entry.id]);
        return (
          <div className="q-block" key={entry.id}>
            <div className="q-prompt">
              <InlineCode text={entry.prompt} />
              {entry.allowMultiple && <span className="q-hint"> Choose any that apply.</span>}
            </div>
            <div className="q-options" role={entry.allowMultiple ? "group" : "radiogroup"}>
              {entry.options.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role={entry.allowMultiple ? "checkbox" : "radio"}
                  aria-checked={chosen.has(option.id)}
                  className="q-option"
                  data-chosen={chosen.has(option.id)}
                  disabled={resolved}
                  onClick={() => choose(entry.id, option.id, entry.allowMultiple)}
                >
                  <span className={entry.allowMultiple ? "q-mark box" : "q-mark"}>{chosen.has(option.id) && <Icon name="check" size={10} />}</span>
                  <span className="q-label">{option.label}</span>
                </button>
              ))}
              {question.other && !resolved && (
                <input
                  className="q-other"
                  placeholder="Other…"
                  aria-label="Your own answer"
                  data-chosen={!!texts[entry.id]?.trim()}
                  value={texts[entry.id] ?? ""}
                  onChange={(event) => type(entry.id, event.target.value, entry.allowMultiple)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing && ready) answer(answersFrom(questions, selections, texts));
                  }}
                />
              )}
            </div>
          </div>
        );
      })}
      {resolved ? (
        <div className="q-result">{outcome === "answered" ? questions.map((entry) => chosenLabels(entry, question.answers).join(", ")).join(" · ") : outcome === "skipped" ? "Skipped" : "Cancelled"}</div>
      ) : (
        <div className="q-actions">
          {(!direct || ready) && (
            <button type="button" className="btn primary" disabled={!ready} onClick={() => answer(answersFrom(questions, selections, texts))}>
              Submit
            </button>
          )}
          <button type="button" className="btn ghost" title="Answer none of the questions; the agent goes on without" onClick={() => post({ type: "answer-question", chatId, id: question.id, outcome: "skipped" })}>
            Skip
          </button>
        </div>
      )}
    </div>
  );
}
