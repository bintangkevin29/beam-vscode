import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ChatStatus, ErrorAction, ExecutorCatalog, ImageAttachment, ModelCatalog } from "../protocol";
import { userMessageParts, type MessageSegment } from "../refs";
import { ChangesCard, ExploreCard, PlanCard, QuestionCard, SubagentsCard, ToolCard } from "./cards";
import { activityHasRunning, activityLiveLabel, activityLiveThought, activitySummary, diffOwners } from "./cards-logic";
import { Chevron, Collapse } from "./cards-parts";
import { AttachmentChip } from "./chips";
import { Icon, Spinner } from "./icons";
import { Logo } from "./logo";
import { FileLink } from "./file-link";
import { InlineCode, Markdown } from "./markdown";
import { PrismCard } from "./review";
import { StartScreen } from "./start";
import { groupActivityItems, isBusy, toTurns, type ActivityItem, type ChatState, type Item, type Row, type Turn, type UserItem } from "./state";
import { followAction, glideStep, indicator, turnText, type Indicator } from "./thread-logic";
import { attachmentKey, baseName, ChangesContext, changesByTurn, DiffOwnersContext, dataUrl, PlanModelContext, relativeTo, useChatId } from "./util";
import { post } from "./vscode";

const workingLabels: Record<ChatStatus, string> = {
  idle: "",
  starting: "Starting the agent…",
  running: "Working…",
  loading: "Loading the chat…",
};

const errorActionLabels: Record<ErrorAction, string> = {
  "sign-in": "Sign in with Cursor",
  "set-api-key": "Enter API key",
  "clear-api-key": "Remove API key",
};

/** The chat's turns, or the start screen when the chat has no items. Keeps the newest item in view unless the user has scrolled up. Render one for each chat with `key={chatId}`: item keys are numbers that every chat counts from 1, so components must not carry over from another chat. Every open chat keeps its thread mounted; `hidden` hides the threads of the other tabs, so a switch keeps scroll position and folds. */
export const Thread = memo(function Thread({ chat, rootPath, hidden, catalog, executors }: { chat: ChatState; rootPath: string | undefined; hidden: boolean; catalog: ModelCatalog; executors: ExecutorCatalog }) {
  const element = useRef<HTMLElement>(null);
  const atBottom = useRef(true);
  /** True while a click on the scroll-to-bottom button animates down, so intermediate scroll events do not flash it back on. */
  const jumping = useRef(false);
  /** The frame request of a running glide to the new bottom (`thread-logic.ts`), or null. */
  const glide = useRef<number | null>(null);
  /** The scroll height after the last update, to see whether a render grew the thread. */
  const known = useRef<number | null>(null);
  /** False while the first render of this thread runs. The turns that exist then, and the turns of a replay, appear without an entry animation. */
  const mounted = useRef(false);
  /** How far the thread was from its bottom at the last scroll, for a `replay` that grows the content above the user's place. */
  const fromBottom = useRef(0);
  const swapped = useRef(chat.swapped);
  const [scrolledUp, setScrolledUp] = useState(false);
  const { items, status } = chat;
  const last = items.at(-1);
  const lastUserKey = useRef<number | undefined>(last?.kind === "user" ? last.key : undefined);
  const busy = isBusy(status);
  const turns = toTurns(items);
  const end = indicator(status, turns, last);
  // The turns of a replay that replaces a kept tail appear without an entry animation, like those of a load.
  const animate = mounted.current && status !== "loading" && swapped.current === chat.swapped;
  const pinned = items.findLast((item) => item.kind === "changes");
  const owners = useMemo(() => diffOwners(items), [items]);
  const model = chat.options.find((option) => option.id === "model");
  // The plan card offers the model and the effort of the Task subagent of a build. Without a model option (a chat before its first session), the card keeps the plain Build button.
  const planModel = useMemo(() => (model ? { model, catalog, executors } : undefined), [model, catalog, executors]);

  /** The user takes over the scroll position. */
  const stopGlide = () => {
    jumping.current = false;
    if (glide.current === null) return;
    cancelAnimationFrame(glide.current);
    glide.current = null;
  };

  const scrollToTurn = useCallback((section: Element | null) => {
    const thread = element.current;
    if (!thread || !section) return;
    stopGlide();
    const top = thread.scrollTop + section.getBoundingClientRect().top - thread.getBoundingClientRect().top;
    if (Math.abs(top - thread.scrollTop) < 2) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    thread.scrollTo({ top, behavior: reduced ? "instant" : "smooth" });
  }, []);

  const scrollToBottom = () => {
    const thread = element.current;
    if (!thread) return;
    stopGlide();
    atBottom.current = true;
    fromBottom.current = 0;
    setScrolledUp(false);
    const target = thread.scrollHeight - thread.clientHeight;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || target - thread.scrollTop < 40) {
      thread.scrollTop = thread.scrollHeight;
      return;
    }
    jumping.current = true;
    thread.scrollTo({ top: target, behavior: "smooth" });
  };

  useEffect(() => {
    mounted.current = true;
    const thread = element.current;
    const sync = () => {
      if (!thread || glide.current !== null || jumping.current) return;
      const distance = thread.scrollHeight - thread.scrollTop - thread.clientHeight;
      atBottom.current = distance < 40;
      fromBottom.current = distance;
      setScrolledUp(distance >= 40);
    };
    const observer = thread ? new ResizeObserver(sync) : undefined;
    if (thread) observer?.observe(thread);
    return () => {
      observer?.disconnect();
      if (glide.current !== null) cancelAnimationFrame(glide.current);
    };
  }, []);

  useLayoutEffect(() => {
    const thread = element.current;
    if (!thread) return;
    // The start screen is taller than a short panel; it stays at its top.
    if (items.length === 0) {
      swapped.current = chat.swapped;
      known.current = null;
      lastUserKey.current = undefined;
      atBottom.current = true;
      fromBottom.current = 0;
      setScrolledUp(false);
      return;
    }
    const height = thread.scrollHeight;
    const previous = known.current;
    known.current = height;
    // A replay put the whole chat above the kept tail. The user stays where they are: at the bottom, or the same distance from it, with no glide through the history.
    if (swapped.current !== chat.swapped) {
      swapped.current = chat.swapped;
      lastUserKey.current = last?.kind === "user" ? last.key : undefined;
      stopGlide();
      thread.scrollTop = thread.scrollHeight - thread.clientHeight - (atBottom.current ? 0 : fromBottom.current);
      setScrolledUp(!atBottom.current && thread.scrollHeight - thread.scrollTop - thread.clientHeight >= 40);
      return;
    }
    const newUser = last?.kind === "user" && last.key !== lastUserKey.current;
    if (newUser) {
      lastUserKey.current = last.key;
      atBottom.current = true;
    }
    if (!atBottom.current) {
      setScrolledUp(thread.scrollHeight - thread.scrollTop - thread.clientHeight >= 40);
      return;
    }
    // A running glide follows the live bottom by itself.
    if (glide.current !== null) return;
    const action = followAction({ previous, height, loading: status === "loading", reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, newUser });
    if (action === "stay") return;
    if (action === "glide") {
      jumping.current = false;
      let before = performance.now();
      const step = (now: number) => {
        const target = thread.scrollHeight - thread.clientHeight;
        const position = glideStep(thread.scrollTop, target, now - before);
        before = now;
        thread.scrollTop = position;
        glide.current = position === target ? null : requestAnimationFrame(step);
      };
      glide.current = requestAnimationFrame(step);
    } else {
      jumping.current = false;
      thread.scrollTop = height;
    }
    setScrolledUp(false);
  });

  return (
    <>
      <main
        ref={element}
        className="messages"
        hidden={hidden}
        onWheel={stopGlide}
        onTouchStart={stopGlide}
        onPointerDown={stopGlide}
        onKeyDown={stopGlide}
        onScroll={(event) => {
          // The glide's own scroll events say nothing about where the user is.
          if (glide.current !== null) return;
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          const distance = scrollHeight - scrollTop - clientHeight;
          if (jumping.current) {
            if (distance < 40) jumping.current = false;
            return;
          }
          atBottom.current = distance < 40;
          fromBottom.current = distance;
          setScrolledUp(distance >= 40);
        }}
      >
        {items.length === 0 && status !== "loading" ? (
          <StartScreen rootName={rootPath ? baseName(rootPath) : undefined} />
        ) : (
          <ChangesContext.Provider value={changesByTurn(items)}>
            <DiffOwnersContext.Provider value={owners}>
              <PlanModelContext.Provider value={planModel}>
                {turns.map((turn, index) => {
                  const newest = index === turns.length - 1;
                  return <TurnView key={turn.key} turn={turn} rootPath={rootPath} status={status} last={last} pinned={pinned} animate={animate} finished={!(newest && busy)} end={newest ? end : null} onScrollToTurn={scrollToTurn} />;
                })}
                {turns.length === 0 && end && (
                  <section className="turn">
                    <TurnAgent animate={false}>
                      <Thinking status={status} />
                    </TurnAgent>
                  </section>
                )}
              </PlanModelContext.Provider>
            </DiffOwnersContext.Provider>
          </ChangesContext.Provider>
        )}
      </main>
      {!hidden && scrolledUp && items.length > 0 && (
        <button type="button" className="scroll-bottom" aria-label="Scroll to latest reply" title="Scroll to latest reply" onClick={scrollToBottom}>
          <Icon name="arrowDown" size={14} />
        </button>
      )}
    </>
  );
});

interface TurnProps {
  turn: Turn;
  rootPath: string | undefined;
  status: ChatStatus;
  last: Item | undefined;
  /** The newest `changes` item of the chat. The pinned bar above the composer shows it, so its card in the thread renders nothing. */
  pinned: Item | undefined;
  animate: boolean;
  finished: boolean;
  end: Indicator;
  onScrollToTurn: (section: Element | null) => void;
}

/** The user message sticks to the top of its turn while the agent's rows scroll under it. */
function TurnView({ turn, rootPath, status, last, pinned, animate, finished, end, onScrollToTurn }: TurnProps) {
  const text = finished ? turnText(turn) : "";
  return (
    <section className="turn">
      {turn.user && <UserMessage item={turn.user} rootPath={rootPath} onScrollTo={onScrollToTurn} />}
      {(turn.rows.length > 0 || end) && (
        <TurnAgent animate={animate}>
          {turn.rows.map((row, index) => (
            <RowView key={row.kind === "item" ? row.item.key : row.key} row={row} rootPath={rootPath} running={status === "running"} busy={isBusy(status)} turnRunning={!finished} trailing={status === "running" && !finished && index === turn.rows.length - 1} last={last} pinned={pinned} />
          ))}
          {end === "think" && <Thinking status={status} />}
          {end === "working" && (
            <div className="working">
              <span className="shimmer">{workingLabels[status]}</span>
            </div>
          )}
          {text && <TurnFooter text={text} />}
        </TurnAgent>
      )}
    </section>
  );
}

/** Decides at its first render whether it and its cards play the entry animation, so a re-render never plays it again. */
function TurnAgent({ animate, children }: { animate: boolean; children: ReactNode }) {
  const [enter] = useState(animate);
  return <div className={enter ? "agent enter" : "agent settled"}>{children}</div>;
}

/** `turnRunning`: the row's turn has not ended, so its edit cards have no changes yet. */
function RowView({ row, rootPath, running, busy, turnRunning, trailing, last, pinned }: { row: Row; rootPath: string | undefined; running: boolean; busy: boolean; turnRunning: boolean; trailing: boolean; last: Item | undefined; pinned: Item | undefined }) {
  if (row.kind === "activity") {
    return <ActivityGroup items={row.items} rootPath={rootPath} running={running} busy={busy} turnRunning={turnRunning} trailing={trailing} last={last} />;
  }
  return <ItemView item={row.item} rootPath={rootPath} active={running && row.item === last} busy={(row.item.kind === "changes" || row.item.kind === "tool") && busy} turnRunning={row.item.kind === "tool" && turnRunning} pinned={row.item === pinned} />;
}

/** Collapses consecutive thoughts, tool calls and subagents into one expandable row. Shows live status while active and a short summary once done. */
function ActivityGroup({
  items,
  rootPath,
  running,
  busy,
  turnRunning,
  trailing,
  last,
}: {
  items: ActivityItem[];
  rootPath: string | undefined;
  running: boolean;
  busy: boolean;
  turnRunning: boolean;
  trailing: boolean;
  last: Item | undefined;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const live = trailing || activityHasRunning(items);
  const singleThought = items.length === 1 && items[0]!.kind === "thought" ? items[0]! : undefined;
  const summary = live ? undefined : activitySummary(items);
  const label = live ? activityLiveLabel(items, rootPath) : summary!.label;
  const thought = live && !open ? activityLiveThought(items) : undefined;
  return (
    <div className={singleThought ? "activity thought" : "activity"} data-live={live || undefined}>
      <button type="button" className="activity-row" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {thought && (
          <span className="activity-thought">
            <Icon name="bulb" size={14} className="activity-ico" />
            <span className="activity-thought-text">{thought}</span>
          </span>
        )}
        <span className="activity-main">
          {live ? <Spinner size={12} /> : <Icon name={summary!.icon} size={14} className="activity-ico" />}
          <span className="lbl" title={label}>
            {live ? <span className="shimmer">{label}</span> : label}
          </span>
          <Chevron size={13} />
        </span>
      </button>
      <Collapse open={open} id={bodyId}>
        {singleThought ? (
          <div className="thought-body prose">
            <Markdown text={singleThought.text} />
          </div>
        ) : (
          <div className="activity-body">
            {groupActivityItems(items).map((sub) => {
              switch (sub.kind) {
                case "subagents":
                  return <SubagentsCard key={sub.key} items={sub.items} rootPath={rootPath} />;
                case "explore":
                  return <ExploreCard key={sub.key} items={sub.items} rootPath={rootPath} />;
                case "item":
                  return sub.item.kind === "thought" ? (
                    <Thought key={sub.item.key} text={sub.item.text} active={running && sub.item === last} />
                  ) : (
                    <ToolCard key={sub.item.key} id={sub.item.id} tool={sub.item.tool} turn={sub.item.turn} rootPath={rootPath} busy={busy} turnRunning={turnRunning} />
                  );
              }
            })}
          </div>
        )}
      </Collapse>
    </div>
  );
}

const UserMessage = memo(function UserMessage({ item, rootPath, onScrollTo }: { item: UserItem; rootPath: string | undefined; onScrollTo?: (section: Element | null) => void }) {
  const { segments, chips } = userMessageParts(item.text, item.attachments, rootPath);
  const [preview, setPreview] = useState<ImageAttachment>();
  // Keep sticky user prompts compact at two lines unless expanded.
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || open) return;
    const check = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [item.text, item.attachments, rootPath, open]);
  useEffect(() => {
    if (!preview) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && setPreview(undefined);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [preview]);
  return (
    <div className="user-msg">
      <div
        className="user-card"
        onClick={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;
          if ((event.target as Element).closest("a, button")) return;
          if (window.getSelection()?.toString()) return;
          onScrollTo?.(event.currentTarget.closest(".turn"));
        }}
      >
        {(chips.length > 0 || !!item.skills?.length || !!item.multitask) && (
          <div className="chips">
            {item.skills?.map((name) => (
              <span key={name} className="chip static" title={`Skill or command: /${name}`}>
                <Icon name="slash" size={13} className="chip-ic" />
                <span>{name}</span>
              </span>
            ))}
            {item.multitask && (
              <span className="chip static" title="Multitask: beam told the agent to split the work into parallel subagents">
                <Icon name="fork" size={13} className="chip-ic" />
                <span>Multitask</span>
              </span>
            )}
            {chips.map((chip, index) => (
              <AttachmentChip key={attachmentKey(chip, index)} attachment={chip} rootPath={rootPath} onOpen={chip.kind === "image" ? () => setPreview(chip) : undefined} />
            ))}
          </div>
        )}
        {preview &&
          createPortal(
            <div className="image-preview" role="dialog" aria-label={preview.name} onClick={() => setPreview(undefined)}>
              <img src={dataUrl(preview)} alt={preview.name} />
            </div>,
            document.body,
          )}
        {segments.length > 0 && (
          <div ref={textRef} className={open ? "user-text" : "user-text folded"}>
            {segments.map((part, index) => (part.token ? <Token key={index} part={part} rootPath={rootPath} /> : part.text))}
          </div>
        )}
        {(overflows || open) && (
          <button type="button" className="user-more" onClick={() => setOpen(!open)}>
            {open ? "Show less" : "Show more"}
          </button>
        )}
      </div>
    </div>
  );
});

/** A reference in the text of a user message. A file or a selection opens its file; a folder has nothing to open. */
function Token({ part, rootPath }: { part: MessageSegment; rootPath: string | undefined }) {
  const attachment = part.attachment;
  if (attachment?.kind === "file") {
    const title = relativeTo(attachment.path, rootPath);
    if (!attachment.folder) return <FileLink className="tok" path={attachment.path} title={title}>{part.text}</FileLink>;
    return <span className="tok" title={title}>{part.text}</span>;
  }
  if (attachment?.kind === "text" && attachment.uri.startsWith("file:")) {
    return <FileLink className="tok" path={attachment.uri} title={attachment.detail ?? part.text}>{part.text}</FileLink>;
  }
  return <span className="tok">{part.text}</span>;
}

const ItemView = memo(function ItemView({ item, rootPath, active, busy, turnRunning, pinned }: { item: Item; rootPath: string | undefined; active: boolean; busy: boolean; turnRunning: boolean; pinned: boolean }) {
  const chatId = useChatId();
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} rootPath={rootPath} />;
    case "assistant":
      return (
        <div className={active ? "prose streaming" : "prose"}>
          <Markdown text={item.text} />
        </div>
      );
    case "thought":
      return <Thought text={item.text} active={active} />;
    case "tool":
      return <ToolCard id={item.id} tool={item.tool} turn={item.turn} rootPath={rootPath} busy={busy} turnRunning={turnRunning} />;
    case "changes":
      return <ChangesCard changes={item} rootPath={rootPath} busy={busy} pinned={pinned} />;
    case "subagent":
      return <SubagentsCard items={[item]} rootPath={rootPath} />;
    case "permission":
      return (
        <div className={item.resolved ? "card perm resolved" : "card perm"}>
          <div className="perm-head">
            <Icon name="shield" size={15} />
            <div>
              <b>
                <InlineCode text={item.title} />
              </b>
              {item.detail && <pre className="perm-detail">{item.detail}</pre>}
            </div>
          </div>
          <div className="perm-options">
            {item.options.map((option) => (
              <button
                key={option.optionId}
                className={option.kind === "allow_once" ? "btn primary" : option.kind.startsWith("reject") ? "btn ghost" : "btn"}
                disabled={item.resolved}
                onClick={() => post({ type: "permission", chatId, id: item.id, optionId: option.optionId })}
              >
                {option.name}
              </button>
            ))}
          </div>
        </div>
      );
    case "question":
      return <QuestionCard question={item} />;
    case "plan":
      return <PlanCard plan={item} />;
    case "prism":
      return <PrismCard prism={item} />;
    case "note":
      return (
        <div className="note">
          <Icon name="x" size={12} />
          {item.text}
        </div>
      );
    case "error":
      return (
        <div className="error-card" role="alert">
          <span className="error-ico">
            <Icon name="x" size={10} />
          </span>
          <div className="error-body">
            <div className="error-msg">{item.message}</div>
            {item.actions.length > 0 && (
              <div className="error-actions">
                {item.actions.map((action, index) => (
                  <button key={action} className={index ? "btn" : "btn primary"} onClick={() => post({ type: action })}>
                    {errorActionLabels[action]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      );
  }
});

/** Closed until the user opens it, also while the agent is thinking. The body mounts at the first opening, so a replayed chat renders no thoughts. */
function Thought({ text, active }: { text: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return (
    <div className="thought">
      <button className="thought-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="bulb" size={14} />
        <span className="lbl">{active ? <span className="shimmer">Thinking…</span> : "Thought"}</span>
        <Icon name="chevRight" size={13} className="chev" />
      </button>
      <div className="thought-collapse" data-open={open} inert={!open}>
        <div>
          {opened && (
            <div className="thought-body prose">
              <Markdown text={text} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** The breathing logo with a shimmering label, until the first row of the turn arrives. */
function Thinking({ status }: { status: ChatStatus }) {
  return (
    <div className="thinking">
      <Logo size={16} className="think" />
      <span className="shimmer">{workingLabels[status] || workingLabels.running}</span>
    </div>
  );
}

/** Shown on hover or keyboard focus of a finished turn. */
function TurnFooter({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="msg-foot">
      <button
        className="icon-btn"
        title="Copy the reply"
        aria-label="Copy the reply"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => undefined,
          );
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={13} />
      </button>
      {copied && (
        <span className="meta" role="status">
          Copied
        </span>
      )}
    </div>
  );
}
