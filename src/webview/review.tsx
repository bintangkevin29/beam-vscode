import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { modelControls, optionByCategory, valueName } from "../models";
import type { MergeRequestInfo, ModelCatalog, ReviewFinding, ReviewModel, ReviewResult, ReviewRole, ReviewSource, ReviewState, ReviewStep } from "../protocol";
import { ModelMenu } from "./composer-menus";
import { FileLink } from "./file-link";
import { ageLabel } from "./history-lib";
import { Icon, Spinner } from "./icons";
import { PrismLogo } from "./logo";
import { Modal } from "./start";
import { isBusy, type ChatState, type Item } from "./state";
import { PlanModelContext, useChatId } from "./util";
import { post } from "./vscode";

/** The Prism tab that the screen belongs to, for the messages it posts. */
const ReviewIdContext = createContext("");

type Pick = Extract<ReviewState, { phase: "pick" }>;
type Models = Array<{ value: string; name: string }>;

const ADVICE: Record<ReviewResult["advice"], string> = { merge: "Nothing above low severity.", fix: "Fix before merging.", block: "Do not merge as it is." };
const STEPS: Record<ReviewStep, [string, string]> = {
  prepare: ["Check out the code", "Puts the change in a temporary worktree (a merge request is fetched first), so your branch and files stay as they are."],
  review: ["Review", "The agent reads the change and the code around it, and lists the problems it can support."],
  verify: ["Verify & rank", "A fresh session checks each finding against the code. Rejected findings and repeats drop out, the rest are ranked."],
};

/** The diagram of RevEngine, as the dialog draws it: [color, label, name, text]. */
const FLOW: Array<[string, string, string, string]> = [
  ["blue", "Step 1", "Review", "A strong model reads the change and the code around it with read-only tools, and lists the problems it can support."],
  ["green", "Step 2", "Verify", "A second pass, in a fresh session, rechecks each finding against the code and drops wrong or unsupported ones."],
  ["amber", "Step 3", "Rank", "Plain code, no model: removes duplicates and ranks the findings by severity and confidence."],
];

function HowDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How does Prism work?" onClose={onClose}>
      <p className="modal-text">
        Prism reviews a change in three steps. The method is RevEngine's (laude-institute/rev-engine); beam runs it on the Cursor agent.
      </p>
      <ol className="flow">
        <li className="flow-io">
          <b>Inputs</b>
          Local changes, a branch against another, or a GitLab merge request · the repository checkout · project rules and docs
        </li>
        {FLOW.map(([color, label, name, text]) => (
          <li key={name} className={`flow-step flow-${color}`}>
            <small>{label}</small>
            <b>{name}</b>
            <span>{text}</span>
          </li>
        ))}
        <li className="flow-io">
          <b>Output</b>
          The findings in this panel. Send them to the chat when you want the agent to fix them.
        </li>
      </ol>
      <ul className="flow-notes">
        <li>
          <b>Read-only.</b> Both prompts run in Ask mode. The agent reads and never edits, and your chats keep working.
        </li>
        <li>
          <b>Fresh eyes.</b> The verifier has none of the reviewer's context, so it has to find proof in the code. A review with no findings skips it.
        </li>
        <li>
          <b>Ranking.</b> Order: severity, then confirmed before uncertain, then confidence. At most 25 findings stay. A confirmed high finding means "Do not merge"; any other high or medium means "Fix before merging".
        </li>
        <li>
          <b>Models.</b> The Reviewer and Verifier picks on the first screen. Without a pick, the CLI's own model runs.
        </li>
        <li>
          <b>Unlike RevEngine,</b> Prism is no GitHub Action and posts nothing to the merge request. The result stays here.
        </li>
      </ul>
    </Modal>
  );
}
/** What the live line says while the agent reports no activity. It changes every 4 seconds. */
const QUIPS: Record<ReviewStep, string[]> = {
  prepare: ["Setting up a worktree", "Checking out the commits", "Keeping your branch out of it"],
  review: ["Squinting at the diff", "Following the call sites", "Hunting for off-by-ones", "Reading what the tests skip"],
  verify: ["Cross-examining each finding", "Asking for evidence", "Throwing out the false alarms"],
};

/** A choice in a list. The row is the whole button, like a row of the settings screen. */
function Choice({ checked, disabled, name, hint, badge, onSelect }: { checked: boolean; disabled?: boolean; name: string; hint?: ReactNode; badge?: ReactNode; onSelect: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={checked} disabled={disabled} className={checked ? "setting review-choice on" : "setting review-choice"} onClick={onSelect}>
      <span className="review-radio" aria-hidden="true" />
      <span className="setting-text">
        <span className="setting-name">
          {name}
          {badge}
        </span>
        {hint && <span className="setting-hint">{hint}</span>}
      </span>
    </button>
  );
}

function Group({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-group">
      <h3 className="sec">{title}</h3>
      {hint && <p className="review-hint">{hint}</p>}
      <div className="settings-list">{children}</div>
    </div>
  );
}

/** A menu of this screen closes on a click outside it. */
function useDismiss(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-menu-root]")) close();
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);
}

/** The model of one role. Like the model picker of the settings screen, with the effort flyout; an empty pick removes it. */
function RoleModel({ role, name, hint, value, models, catalog }: { role: ReviewRole; name: string; hint: string; value?: ReviewModel; models: Models; catalog: ModelCatalog }) {
  const reviewId = useContext(ReviewIdContext);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false));
  const levels = value ? optionByCategory(catalog[value.model] ?? [], "thought_level") : undefined;
  const level = levels ? value?.values[levels.id] : undefined;
  const label = value ? `${models.find((row) => row.value === value.model)?.name ?? value.model}${levels && level ? ` · ${valueName(levels, level)}` : ""}` : "CLI default";
  return (
    <div
      className="setting setting-pick"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <span className="setting-text">
        <span className="setting-name">{name}</span>
        <span className="setting-hint">{hint}</span>
      </span>
      <span className="setting-control">
        <button ref={button} type="button" data-menu-root className={open ? "btn pick-btn open" : "btn pick-btn"} title={`${name} model: ${label}`} aria-label={`${name} model: ${label}`} aria-haspopup="menu" aria-expanded={open} disabled={models.length === 0} onClick={() => setOpen(!open)}>
          <span className="lbl">{label}</span>
          <Icon name="chevDown" size={12} className="chev" />
        </button>
        {open && (
          <ModelMenu
            anchor={button}
            rows={[{ value: "", name: "CLI default" }, ...models]}
            title={`${name} model`}
            current={value?.model ?? ""}
            catalog={catalog}
            focus
            onPick={(model, picked) => {
              setOpen(false);
              post({ type: "review-model", reviewId, role, model, ...(picked ? { level: picked } : {}) });
            }}
          />
        )}
      </span>
    </div>
  );
}

function MergeRequests({ gitlab, choice, onSelect }: { gitlab: NonNullable<Pick["gitlab"]>; choice: ReviewSource | null; onSelect: (source: ReviewSource) => void }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase().replace(/^!/, "");
  const shown = (gitlab.requests ?? []).filter((request) => !needle || `${request.iid} ${request.title} ${request.author} ${request.source}`.toLowerCase().includes(needle));
  const removeToken = (
    <button type="button" className="btn small ghost" onClick={() => post({ type: "clear-gitlab-token" })}>
      Remove token
    </button>
  );
  if (!gitlab.token) {
    return (
      <div className="setting">
        <span className="setting-text">
          <span className="setting-name">GitLab token</span>
          <span className="setting-hint">
            To list the open merge requests of <code>{gitlab.project}</code> on {gitlab.host}, beam needs a personal access token with the <code>read_api</code> scope. It stays in VS Code's secret storage. beam only reads.
          </span>
        </span>
        <span className="setting-control">
          <button type="button" className="btn small primary" onClick={() => post({ type: "set-gitlab-token" })}>
            Add token…
          </button>
        </span>
      </div>
    );
  }
  if (gitlab.error) {
    return (
      <div className="setting">
        <span className="setting-text">
          <span className="setting-name">Couldn't load the merge requests</span>
          <span className="setting-hint">{gitlab.error}</span>
        </span>
        <span className="setting-actions">
          <button type="button" className="btn small" onClick={() => post({ type: "set-gitlab-token" })}>
            New token…
          </button>
          {removeToken}
        </span>
      </div>
    );
  }
  if (!gitlab.requests) {
    return (
      <div className="setting review-wait">
        <Spinner />
        <span className="setting-hint">Loading the open merge requests of {gitlab.project}…</span>
      </div>
    );
  }
  return (
    <>
      <div className="setting review-filter">
        <input className="setting-input" value={query} placeholder={`Filter ${gitlab.requests.length} open merge requests`} aria-label="Filter merge requests" spellCheck={false} autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="icon-btn" title="Remove the GitLab token" aria-label="Remove the GitLab token" onClick={() => post({ type: "clear-gitlab-token" })}>
          <Icon name="trash" size={14} />
        </button>
      </div>
      <div className="review-list" role="radiogroup" aria-label="Merge requests">
        {shown.map((request: MergeRequestInfo) => (
          <Choice
            key={request.iid}
            checked={choice?.kind === "mr" && choice.iid === request.iid}
            name={`!${request.iid} ${request.title}`}
            badge={request.draft ? <span className="pill">draft</span> : undefined}
            hint={`${request.author} · ${request.source} into ${request.target} · ${ageLabel(request.updated)}`}
            onSelect={() => onSelect({ kind: "mr", iid: request.iid, remote: gitlab.remote })}
          />
        ))}
        {!shown.length && <p className="review-empty">{gitlab.requests.length ? "No merge request matches." : "This project has no open merge requests."}</p>}
      </div>
    </>
  );
}

/** The two selects of the Branches tab. They report the pick (`null` while it is not valid) to `PickStep`. `head` is left out for the current branch, which Prism reviews in place, with its uncommitted changes. */
function Branches({ branches, onSelect }: { branches: Pick["branches"]; onSelect: (source: ReviewSource | null) => void }) {
  const [head, setHead] = useState(branches?.current ?? "");
  const [base, setBase] = useState(branches?.base ?? "");
  const same = head === base;
  useEffect(() => {
    onSelect(branches && base && !same ? { kind: "compare", base, ...(head === branches.current ? {} : { head }) } : null);
  }, [branches, head, base, same, onSelect]);
  if (!branches) {
    return (
      <div className="setting">
        <span className="setting-hint">beam found no branches in the agent root.</span>
      </div>
    );
  }
  const options = branches.list.map((name) => (
    <option key={name} value={name}>
      {name}
    </option>
  ));
  return (
    <div role="group" aria-label="Branches">
      <div className="setting setting-field">
        <span className="setting-text">
          <span className="setting-name">Compare</span>
          <span className="setting-hint">{head === branches.current ? "The current branch, with its uncommitted changes." : "Its commits only, checked out in a temporary worktree."}</span>
        </span>
        <span className="setting-control">
          <select className="setting-input" value={head} aria-label="Branch to review" onChange={(event) => setHead(event.target.value)}>
            {options}
          </select>
        </span>
      </div>
      <div className="setting setting-field">
        <span className="setting-text">
          <span className="setting-name">Against</span>
          <span className="setting-hint">{same ? "Pick a different branch." : "What the branch changed since it left this one, as a merge request shows it. A remote branch is as old as the last fetch."}</span>
        </span>
        <span className="setting-control">
          <select className="setting-input" value={base} aria-label="Branch to compare against" onChange={(event) => setBase(event.target.value)}>
            {!base && (
              <option value="" disabled>
                Choose a branch
              </option>
            )}
            {options}
          </select>
        </span>
      </div>
    </div>
  );
}

/** The scope that a card reviews without asking, for the hint of its models. */
function scopeName({ source, local, branches }: Pick): string {
  if (source?.kind === "mr") return `merge request !${source.iid}`;
  if (source?.kind === "compare") return `${source.head ?? branches?.current ?? "the current branch"} against ${source.base}`;
  if (source?.kind === "branch") return `everything since ${local.branch?.upstream ?? "the upstream"}${local.branch?.detail ? ` (${local.branch.detail})` : ""}`;
  return `the uncommitted changes${local.uncommitted ? ` (${local.uncommitted})` : ""}`;
}

function PickStep({ state, models, catalog, inline = false }: { state: Pick; models: Models; catalog: ModelCatalog; inline?: boolean }) {
  const reviewId = useContext(ReviewIdContext);
  const { local, gitlab, branches } = state;
  const firstLocal: ReviewSource | null = local.uncommitted ? { kind: "uncommitted" } : local.branch ? { kind: "branch" } : null;
  const [tab, setTab] = useState<"local" | "branches" | "mr">(firstLocal ? "local" : gitlab ? "mr" : branches ? "branches" : "local");
  const [choice, setChoice] = useState<ReviewSource | null>(firstLocal);
  const chosen = state.source ?? choice;
  const modelsHint = inline ? "Both roles start at this chat's model. A pick here is for this review only." : "Each role keeps its own pick for this workspace, apart from the model of your chats. Without a pick, the CLI's own model runs.";
  return (
    <>
      {state.error && (
        <p className="review-error" role="alert">
          {state.error}
        </p>
      )}
      {!state.source && <Group title="What to review">
        {state.loading ? (
          <div className="setting review-wait">
            <Spinner />
            <span className="setting-hint">Reading the changes…</span>
          </div>
        ) : (
          <>
            <div className="review-tabs" role="tablist">
              {(["local", "branches", "mr"] as const).map((name) => (
                <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? "on" : ""} onClick={() => {
                    setTab(name);
                    setChoice(name === "local" ? firstLocal : null);
                  }}
                >
                  {name === "local" ? "Local changes" : name === "branches" ? "Branches" : "GitLab"}
                </button>
              ))}
            </div>
            {tab === "branches" ? (
              <Branches branches={branches} onSelect={setChoice} />
            ) : tab === "local" ? (
              <div role="radiogroup" aria-label="Local changes">
                <Choice checked={choice?.kind === "uncommitted"} disabled={!local.uncommitted} name="Uncommitted changes" hint={local.uncommitted ? `Staged, unstaged and new files · ${local.uncommitted}` : "No uncommitted changes."} onSelect={() => setChoice({ kind: "uncommitted" })} />
                <Choice checked={choice?.kind === "branch"} disabled={!local.branch} name="Unpushed commits and uncommitted changes" hint={local.branch ? `Everything since ${local.branch.upstream}${local.branch.detail ? ` · ${local.branch.detail}` : ""}` : "This branch has no upstream, or nothing unpushed."} onSelect={() => setChoice({ kind: "branch" })} />
              </div>
            ) : (
              <>
                {state.remotes && (
                  <div className="setting setting-field">
                    <span className="setting-text">
                      <span className="setting-name">Remote</span>
                      <span className="setting-hint">This clone has several. beam lists the merge requests of the one you pick.</span>
                    </span>
                    <span className="setting-control">
                      <select className="setting-input" value={gitlab?.remote ?? ""} aria-label="Remote" onChange={(event) => {
                          setChoice(null);
                          post({ type: "review-remote", reviewId, remote: event.target.value });
                        }}
                      >
                        {!gitlab && (
                          <option value="" disabled>
                            Choose a remote
                          </option>
                        )}
                        {state.remotes.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </span>
                  </div>
                )}
                {gitlab ? (
                  <MergeRequests gitlab={gitlab} choice={choice} onSelect={setChoice} />
                ) : (
                  !state.remotes && (
                    <div className="setting">
                      <span className="setting-hint">The agent root has no git remote that beam can read.</span>
                    </div>
                  )
                )}
              </>
            )}
          </>
        )}
      </Group>}
      <Group title="Models" hint={state.source ? `Reviews ${state.loading ? "the changes" : scopeName(state)}. ${modelsHint}` : modelsHint}>
        <RoleModel role="reviewer" name="Reviewer" hint="Reads the change and lists the problems." value={state.models.reviewer} models={models} catalog={catalog} />
        <RoleModel role="verifier" name="Verifier" hint="Checks each problem in a fresh session." value={state.models.verifier} models={models} catalog={catalog} />
      </Group>
      <div className="review-foot">
        <button type="button" className="btn primary" disabled={!chosen || state.loading} onClick={() => chosen && post({ type: "review-start", reviewId, source: chosen })}>
          Start review
        </button>
        <span className="setting-hint">{inline ? "Messages you send wait until Prism ends." : "Two agent prompts, in Ask mode: the agent reads and never edits. Your chats keep working."}</span>
      </div>
    </>
  );
}

function RunningStep({ state, inline = false }: { state: Extract<ReviewState, { phase: "running" }>; inline?: boolean }) {
  const reviewId = useContext(ReviewIdContext);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const [feed, setFeed] = useState<Array<{ id: number; text: string }>>([]);
  if (state.activity && feed[feed.length - 1]?.text !== state.activity) setFeed([...feed.slice(-4), { id: (feed[feed.length - 1]?.id ?? 0) + 1, text: state.activity }]);
  const order: ReviewStep[] = ["review", "verify"];
  const at = Math.max(0, order.indexOf(state.step)); // prepare shows as Review
  const seconds = Math.max(0, Math.floor((now - state.started) / 1000));
  const quips = QUIPS[state.step];
  const past = state.activity ? feed.slice(0, -1) : feed;
  const live = state.activity ?? quips[Math.floor(seconds / 4) % quips.length] + "…";
  return (
    <>
      <div className="review-running">
        <div className="run-stage" aria-hidden="true">
          <PrismLogo size={40} />
          <i />
          <i />
          <i />
          <i />
        </div>
        <div className="run-time">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </div>
        <div className="run-subject">{state.subject}</div>
        {state.facts && (
          <dl className="run-facts">
            {state.facts.map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
        )}
        <ol className="run-track" aria-label="Steps">
          {order.map((step, index) => (
            <li key={step} className={index < at ? "done" : index === at ? "now" : ""} aria-current={index === at ? "step" : undefined}>
              <span className="review-mark">{index < at ? <Icon name="check" size={14} /> : index === at ? <Spinner /> : <span className="review-dot" />}</span>
              {STEPS[step][0]}
            </li>
          ))}
          <li>
            <span className="review-mark">
              <span className="review-dot" />
            </span>
            Done
          </li>
        </ol>
        <ul className="run-feed" role="log" aria-live="off">
          {past.map((line) => (
            <li key={line.id}>{line.text}</li>
          ))}
          <li key={live} className="live" role="status">
            {live}
          </li>
        </ul>
        <p className="run-hint">{STEPS[state.step][1]}</p>
      </div>
      <div className="review-foot">
        <button type="button" className="btn" onClick={() => post({ type: inline ? "review-dispose" : "review-cancel", reviewId })}>
          Cancel
        </button>
        <span className="setting-hint">{inline ? "Messages you send wait until Prism ends." : "A review takes a few minutes. You can switch tabs while it runs: beam tells you when it ends."}</span>
      </div>
    </>
  );
}

/** The agent writes code in backticks. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, index) => (index % 2 ? <code key={index} className="inline-code">{part}</code> : part))}
    </>
  );
}

function Finding({ finding }: { finding: ReviewFinding }) {
  const place = `${finding.file}:${finding.startLine}${finding.endLine > finding.startLine ? `-${finding.endLine}` : ""}`;
  return (
    <article className="finding">
      <header>
        <span className={`pill sev-${finding.severity}`}>{finding.severity}</span>
        <span className="pill">{finding.kind}</span>
        <span className={finding.verdict === "confirmed" ? "pill pass" : "pill"}>{finding.verdict ?? "unchecked"}</span>
        <FileLink path={`${finding.file}#L${finding.startLine}-L${finding.endLine}`} title={`Open ${place}`} className="finding-place">
          {place}
        </FileLink>
      </header>
      <h4><Inline text={finding.title} /></h4>
      <p><Inline text={finding.detail} /></p>
      {finding.reason && <p className="finding-reason">Verifier: <Inline text={finding.reason} /></p>}
    </article>
  );
}

function DoneStep({ result }: { result: ReviewResult }) {
  return (
    <>
      <div className={`review-advice ${result.advice}`}>
        <b>{ADVICE[result.advice]}</b>
        <span>
          {result.subject} · {result.findings.length} {result.findings.length === 1 ? "finding" : "findings"}
          {result.dropped.length ? ` · ${result.dropped.length} dropped` : ""}
        </span>
        {result.subject.startsWith("Merge request") && <span>Links open the file in your workspace. If you are not on the request's branch, its lines can differ.</span>}
      </div>
      {result.findings.map((finding) => (
        <Finding key={finding.id} finding={finding} />
      ))}
      {!result.findings.length && <p className="review-empty">No findings.</p>}
      {result.dropped.length > 0 && (
        <details className="review-dropped">
          <summary>
            {result.dropped.length} dropped by the verifier
            <Icon name="chevRight" size={12} className="guide-chev" />
          </summary>
          <ul>
            {result.dropped.map((item) => (
              <li key={item.id}>
                <b><Inline text={item.title} /></b> <Inline text={item.reason} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** The review wizard of one Prism tab: pick what to review and the models, wait, read the findings. It fills the thread's area; the header and its tabs stay. */
export function ReviewScreen({ reviewId, ...props }: { reviewId: string; state: ReviewState; models: Models; chat?: ChatState; catalog: ModelCatalog; onClose?: () => void }) {
  return (
    <ReviewIdContext.Provider value={reviewId}>
      <Wizard {...props} />
    </ReviewIdContext.Provider>
  );
}

/** Prism in the thread: the wizard's pick and running steps, and one line when it is done, because the agent reports the findings. The pick step's dismiss button and the running step's Cancel close the card (`prism-closed`). While the review runs, the extension holds the chat's messages in its queue. */
export function PrismCard({ prism }: { prism: Extract<Item, { kind: "prism" }> }) {
  const planModel = useContext(PlanModelContext);
  const { id, state } = prism;
  return (
    <ReviewIdContext.Provider value={id}>
      <section className="card prism" aria-label="Prism">
        <div className="prism-head">
          <PrismLogo size={14} />
          <b>Prism</b>
          {state.phase === "done" && (
            <span className="prism-done">
              {ADVICE[state.result.advice]} · {state.result.findings.length} {state.result.findings.length === 1 ? "finding" : "findings"} · sent to the agent
            </span>
          )}
          {state.phase === "pick" && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Dismiss"
              title="Close Prism"
              onClick={() => post({ type: "review-dispose", reviewId: id })}
            >
              <Icon name="x" size={13} />
            </button>
          )}
        </div>
        {state.phase === "pick" && <PickStep key={state.loading ? "loading" : "ready"} state={state} models={planModel?.model.values ?? []} catalog={planModel?.catalog ?? {}} inline />}
        {state.phase === "running" && <RunningStep state={state} inline />}
      </section>
    </ReviewIdContext.Provider>
  );
}

/** "Send to chat" and the model of the chat that gets the findings. The picker is the composer's model option, so a pick changes that chat's model at once, as it does in the input box; the effort flyout works too. */
function SendToChat({ chat, catalog, onSend }: { chat: ChatState; catalog: ModelCatalog; onSend: () => void }) {
  const chatId = useChatId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false));
  const option = chat.options.find((entry) => entry.id === "model") ?? optionByCategory(chat.options, "model");
  const busy = isBusy(chat.status);
  const label = option ? valueName(option, option.currentValue) || option.name : "Model";
  return (
    <span
      className="plan-pick"
      data-menu-root
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button type="button" className="btn primary" onClick={onSend}>
        Send to chat
      </button>
      <button ref={button} type="button" className={open ? "btn pick-btn open" : "btn pick-btn"} title={busy ? "Wait until this chat finishes to change the model." : `Model of the chat: ${label}`} aria-label={`Model of the chat: ${label}`} aria-haspopup="menu" aria-expanded={open} disabled={!option || busy} onClick={() => setOpen(!open)}>
        <span className="lbl">{label}</span>
        <Icon name="chevDown" size={12} className="chev" />
      </button>
      {open && option && (
        <ModelMenu
          anchor={button}
          rows={option.values}
          title={option.name}
          current={option.currentValue}
          effort={modelControls(chat.options).effort}
          catalog={catalog}
          focus
          onPick={(model, level) => {
            setOpen(false);
            post({ type: "set-option", chatId, id: option.id, value: model, ...(level ? { after: level } : {}) });
          }}
        />
      )}
    </span>
  );
}

function Wizard({ state, models, chat, catalog, onClose }: { state: ReviewState; models: Models; chat?: ChatState; catalog: ModelCatalog; onClose?: () => void }) {
  const reviewId = useContext(ReviewIdContext);
  const position = state.phase === "pick" ? 1 : state.phase === "running" ? 2 : 3;
  const [how, setHow] = useState(false);
  return (
    <section
      className="settings review"
      aria-label="Prism"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !onClose) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="settings-head">
        <h2>
          <PrismLogo size={16} />
          Prism
        </h2>
        <button type="button" className="btn ghost small" onClick={() => setHow(true)}>
          <Icon name="bulb" size={13} />
          How does Prism work?
        </button>
        <ol className="review-steps" aria-label="Steps">
          {["Pick", "Review", "Findings"].map((name, index) => (
            <li key={name} className={index + 1 === position ? "now" : index + 1 < position ? "done" : ""} aria-current={index + 1 === position ? "step" : undefined}>
              {name}
            </li>
          ))}
        </ol>
      </div>
      <div className="settings-body">
        {state.phase === "pick" && <PickStep key={state.loading ? "loading" : "ready"} state={state} models={models} catalog={catalog} />}
        {state.phase === "running" && <RunningStep state={state} />}
        {state.phase === "done" && <DoneStep result={state.result} />}
      </div>
      {how && <HowDialog onClose={() => setHow(false)} />}
      {state.phase === "done" && (
        <div className="review-foot docked">
          {chat ? (
            <SendToChat
              chat={chat}
              catalog={catalog}
              onSend={() => {
                post({ type: "review-send", reviewId });
                onClose?.();
              }}
            />
          ) : (
            <button type="button" className="btn primary" onClick={() => post({ type: "review-send", reviewId })}>
              Send to chat
            </button>
          )}
          <button type="button" className="btn" onClick={() => post({ type: "review-open", reviewId, fresh: true })}>
            New review
          </button>
        </div>
      )}
    </section>
  );
}
