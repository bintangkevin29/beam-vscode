import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { MAX_CHATS, type ChatSummary, type ReviewState, type RootInfo, type ToWebview } from "../protocol";
import { atCap, agentStatus, CAP_TITLE, credentialsLabel, editorStatus, needsSwitch, NEW_AGENT_TITLE, prismStatus, prismTitle, rootName, STATUS_LABEL, tabAfterClose, tabLabel, tabTarget, toastText, TOAST_MS, type AgentStatus } from "./header-status";
import { HeaderMenu } from "./header-menu";
import { HistoryMenu, initialHistory, type HistoryState } from "./history-menu";
import { Icon, Spinner } from "./icons";
import { PrismLogo } from "./logo";
import { attentionCount } from "./state";
import { inEditor, inPrism, post } from "./vscode";

const closeChat = (chatId: string) => post({ type: "close-chat", chatId });
const PRISM_CAP_TITLE = `beam keeps at most ${MAX_CHATS} Prism tabs open. Close one first.`;

/** A spinner while the chat works, a pulsing amber dot while it waits for approval, an accent dot after an unseen finish. An idle chat has no mark unless `idle` asks for the faint dot. */
function StatusMark({ status, idle = false }: { status: AgentStatus; idle?: boolean }) {
  if (status === "working") return <Spinner size={10} />;
  if (status === "idle" && !idle) return null;
  return <span className="agent-dot" data-status={status} />;
}

/** `onSwitch` shows another tab at once; `App` also tells the extension. */
export function Header({ root, apiKey, chats, active, onSwitch, onOpenSettings, reviews, reviewFront, canReset, onOpenReview, onCloseReview }: { root: RootInfo | null; apiKey: boolean; chats: ChatSummary[]; active: string; onSwitch: (chatId: string) => void; onOpenSettings: () => void; reviews: Record<string, ReviewState>; reviewFront: string; canReset: boolean; onOpenReview: (reviewId?: string) => void; onCloseReview: (reviewId: string) => void }) {
  const attention = attentionCount(chats, active) + Object.entries(reviews).filter(([id, review]) => prismStatus(review, id === reviewFront) === "done").length;
  const full = atCap(chats.length);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<HistoryState>(initialHistory);
  const rootPath = root?.path;

  const refreshHistory = () => {
    setHistory((current) => ({ ...current, loading: true, error: undefined }));
    post({ type: "list-history" });
  };
  const openHistory = (open: boolean) => {
    setHistoryOpen(open);
    if (open) refreshHistory();
  };
  const openHistoryRef = useRef(openHistory);
  openHistoryRef.current = openHistory;

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebview>) => {
      const message = event.data;
      if (message?.type === "history") setHistory({ entries: message.chats, loaded: true, loading: false, error: message.error });
      else if (message?.type === "show-history") openHistoryRef.current(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Another agent root has other chats. The first root of a new webview is not a change: the list may already be on its way.
  const lastRoot = useRef(rootPath);
  useEffect(() => {
    if (lastRoot.current && lastRoot.current !== rootPath) setHistory(initialHistory);
    lastRoot.current = rootPath;
  }, [rootPath]);

  return (
    <header className="header">
      {inPrism ? <PrismTitle review={reviews[reviewFront]} /> : inEditor && !Object.keys(reviews).length ? <EditorTitle chat={chats.find((chat) => chat.id === active) ?? chats[0]} /> : <AgentTabs chats={chats} active={active} onSwitch={onSwitch} reviews={reviews} reviewFront={reviewFront} onOpenReview={onOpenReview} onCloseReview={onCloseReview} />}
      <button className="icon-btn" title={full ? CAP_TITLE : NEW_AGENT_TITLE} aria-label={NEW_AGENT_TITLE} disabled={full} onClick={() => post({ type: "open-chat" })}>
        <Icon name="plus" />
      </button>
      <div className="header-actions">
        {!(inEditor || inPrism) && (
          <HeaderMenu icon="grid" size={15} label="All agents" description={attention ? `All agents, ${attention} need${attention === 1 ? "s" : ""} attention` : undefined} badge={attention} className="agents">
            {(close) => <AgentsMenu root={root} chats={chats} active={active} onSwitch={onSwitch} reviews={reviews} reviewFront={reviewFront} onOpenReview={onOpenReview} close={close} />}
          </HeaderMenu>
        )}
        <HeaderMenu icon="history" label="Chat history" className="history" open={historyOpen} onOpenChange={openHistory} initialFocus=".hsearch input">
          {(close) => <HistoryMenu history={history} root={root} chats={chats} active={active} close={close} onRetry={refreshHistory} />}
        </HeaderMenu>
        <HeaderMenu icon="more" label="More" className="more">
          {(close) => <MoreMenu apiKey={apiKey} sessionId={chats.find((chat) => chat.id === active)?.sessionId} close={close} />}
        </HeaderMenu>
        <button className="icon-btn" title={atCap(Object.keys(reviews).length) ? PRISM_CAP_TITLE : "Prism: review changes in a new tab"} aria-label="Prism" disabled={atCap(Object.keys(reviews).length)} onClick={() => onOpenReview()}>
          <PrismLogo size={17} />
        </button>
        {canReset && (
          <button className="icon-btn" title="Reset chat" aria-label="Reset chat" onClick={() => post({ type: "reset-chat", chatId: active })}>
            <Icon name="trash" size={15} />
          </button>
        )}
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={onOpenSettings}>
          <Icon name="settings" size={15} />
        </button>
        {(inEditor || inPrism) && (
          <button className="icon-btn" title="Toggle maximize group" aria-label="Toggle maximize group" onClick={() => post({ type: "toggle-maximize" })}>
            <Icon name="maximize" size={15} />
          </button>
        )}
      </div>
    </header>
  );
}

function PrismTitle({ review }: { review: ReviewState | undefined }) {
  const title = review ? prismTitle(review) : "Prism";
  const status = review ? prismStatus(review, true) : "idle";
  const live = review?.phase === "running" ? review.activity || STATUS_LABEL.working : undefined;
  return (
    <div className="header-title" title={live ? `${title} · ${live}` : title}>
      <PrismLogo size={14} className="atab-logo" />
      <StatusMark status={status} />
      <span className="header-title-label">{title}</span>
      {live && <span className={`header-title-status lab-${status}`}>{live}</span>}
    </div>
  );
}

function EditorTitle({ chat }: { chat: ChatSummary | undefined }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  useEffect(() => setEditing(false), [chat?.id]);

  useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editing]);

  if (!chat) return <div className="agent-tabs" />;
  const status = agentStatus(chat);
  const live = editorStatus(chat);
  const tip = live ? `${chat.title} · ${live}` : chat.title;

  const start = () => {
    doneRef.current = false;
    setDraft(chat.title);
    setEditing(true);
  };

  const commit = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    setEditing(false);
    const title = draft.replace(/\s+/g, " ").trim();
    if (title && title !== chat.title) post({ type: "rename-chat", chatId: chat.id, title });
  };

  const cancel = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    setEditing(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <div className="header-title" title={editing ? undefined : tip}>
      <StatusMark status={status} />
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          className="header-title-input"
          value={draft}
          aria-label="Chat title"
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
      ) : (
        <button type="button" className="header-title-text" title={`${chat.title} — click to rename`} onClick={start}>
          {chat.title}
        </button>
      )}
      {!editing && live && <span className={`header-title-status lab-${status}`}>{live}</span>}
    </div>
  );
}

function AgentTabs({ chats, active, onSwitch, reviews, reviewFront, onOpenReview, onCloseReview }: { chats: ChatSummary[]; active: string; onSwitch: (chatId: string) => void; reviews: Record<string, ReviewState>; reviewFront: string; onOpenReview: (reviewId: string) => void; onCloseReview: (reviewId: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const tabs = useRef(new Map<string, HTMLElement>());
  const prisms = useRef(new Map<string, HTMLElement>());
  const measure = useRef<() => void>(() => {});
  const [fade, setFade] = useState({ start: false, end: false });
  const anchor = chats.some((chat) => chat.id === active) ? active : chats[0]?.id;

  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    measure.current = () => {
      const start = element.scrollLeft > 1;
      const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setFade((current) => (current.start === start && current.end === end ? current : { start, end }));
    };
    const run = () => measure.current();
    element.addEventListener("scroll", run, { passive: true });
    const observer = new ResizeObserver(run);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", run);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    tabs.current.get(active)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, chats.length]);

  useEffect(() => {
    prisms.current.get(reviewFront)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [reviewFront]);

  // After every render: a tab that comes or goes changes the width of the content, not the width of the strip.
  useEffect(() => measure.current());

  const activate = (chat: ChatSummary) => {
    if (reviewFront || needsSwitch(chat, active)) onSwitch(chat.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = chats.findIndex((chat) => tabs.current.get(chat.id) === document.activeElement);
    const focused = chats[index];
    if (!focused) return;
    const focusTab = (target: number | null) => target !== null && tabs.current.get(chats[target]?.id ?? "")?.focus();
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(focused);
    } else if (event.key === "Delete") {
      event.preventDefault();
      focusTab(tabAfterClose(chats.length, index));
      closeChat(focused.id);
    } else {
      const target = tabTarget(chats.length, index, event.key);
      if (target === null) return;
      event.preventDefault();
      focusTab(target);
    }
  };

  return (
    <div
      ref={strip}
      className="agent-tabs"
      role="tablist"
      aria-label="Agents"
      data-fade-start={fade.start || undefined}
      data-fade-end={fade.end || undefined}
      onKeyDown={onKeyDown}
      onWheel={(event) => {
        // A mouse wheel scrolls up and down, the strip scrolls sideways.
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
      }}
    >
      {chats.map((chat) => {
        const status = agentStatus(chat);
        const isActive = chat.id === active && !reviewFront;
        const label = tabLabel(chat);
        return (
          <div
            key={chat.id}
            className="atab"
            role="presentation"
            data-active={isActive || undefined}
            data-attention={(!isActive && (status === "done" || status === "waiting")) || undefined}
            onMouseDown={(event) => event.button === 1 && event.preventDefault()}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              closeChat(chat.id);
            }}
          >
            <div
              ref={(element) => void (element ? tabs.current.set(chat.id, element) : tabs.current.delete(chat.id))}
              className="atab-main"
              role="tab"
              aria-selected={isActive}
              aria-label={label}
              title={label}
              tabIndex={chat.id === anchor ? 0 : -1}
              onClick={() => activate(chat)}
            >
              <Icon name="message" size={12} className="atab-logo" />
              <StatusMark status={status} />
              <span className="atab-title">{chat.title}</span>
            </div>
            <button
              className="atab-close"
              tabIndex={-1}
              aria-label={`Close ${chat.title}`}
              title="Close"
              onClick={() => closeChat(chat.id)}
            >
              <Icon name="x" size={11} />
            </button>
          </div>
        );
      })}
      {Object.entries(reviews).map(([id, review]) => {
        const front = id === reviewFront;
        const title = prismTitle(review);
        return (
          <div key={id} className="atab" role="presentation" data-active={front || undefined} data-attention={prismStatus(review, front) === "done" || undefined}>
            <div
              ref={(element) => void (element ? prisms.current.set(id, element) : prisms.current.delete(id))}
              className="atab-main"
              role="tab"
              aria-selected={front}
              aria-label={`Prism: ${title}`}
              title={`Prism: ${title}`}
              tabIndex={0}
              onClick={() => onOpenReview(id)}
              onMouseDown={(event) => event.button === 1 && event.preventDefault()}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onCloseReview(id);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onOpenReview(id);
                } else if (event.key === "Delete") onCloseReview(id);
              }}
            >
              <PrismLogo size={12} className="atab-logo" />
              <StatusMark status={prismStatus(review, front)} />
              <span className="atab-title">{title}</span>
            </div>
            <button className="atab-close" tabIndex={-1} aria-label={`Close Prism: ${title}`} title="Close" onClick={() => onCloseReview(id)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** `actions`: the rows that change the agent root and open a new agent, which the home shows elsewhere. */
export function AgentsMenu({ root, chats, active, onSwitch, reviews, reviewFront, onOpenReview, close, actions = true }: { root: RootInfo | null; chats: ChatSummary[]; active: string; onSwitch: (chatId: string) => void; reviews: Record<string, ReviewState>; reviewFront: string; onOpenReview: (reviewId: string) => void; close: () => void; actions?: boolean }) {
  const folder = rootName(root);
  const full = atCap(chats.length);
  return (
    <>
      <div className="sec" role="presentation">
        Agents{folder && " in "}
        {folder && <span className="root-name">{folder}</span>} · {chats.length + Object.keys(reviews).length}
      </div>
      {chats.map((chat) => {
        const status = agentStatus(chat);
        return (
          <button
            key={chat.id}
            className="mi agent-row"
            role="menuitem"
            title={chat.last ? `${chat.title}\n${chat.last}` : chat.title}
            aria-current={chat.id === active && !reviewFront ? "true" : undefined}
            onClick={() => {
              close();
              if (needsSwitch(chat, active)) onSwitch(chat.id);
            }}
          >
            <span className="st-wrap">
              <Icon name="message" size={13} className="atab-logo" />
            </span>
            <span className="st-wrap">
              <StatusMark status={status} idle />
            </span>
            <span className="grow">
              <span className="t">{chat.title}</span>
              <span className="d">
                <span className={`lab-${status}`}>{STATUS_LABEL[status]}</span>
                {chat.last ? ` · ${chat.last}` : ""}
              </span>
            </span>
            {(chat.added > 0 || chat.removed > 0) && (
              <span className="stat">
                <span className="add">+{chat.added}</span>
                <span className="del">−{chat.removed}</span>
              </span>
            )}
          </button>
        );
      })}
      {Object.entries(reviews).map(([id, review]) => {
        const front = id === reviewFront;
        const status = prismStatus(review, front);
        const title = prismTitle(review);
        return (
          <button
            key={id}
            className="mi agent-row"
            role="menuitem"
            title={`Prism: ${title}`}
            aria-current={front ? "true" : undefined}
            onClick={() => {
              close();
              onOpenReview(id);
            }}
          >
            <span className="st-wrap">
              <PrismLogo size={13} className="atab-logo" />
            </span>
            <span className="st-wrap">
              <StatusMark status={status} idle />
            </span>
            <span className="grow">
              <span className="t">{title}</span>
              <span className="d">
                <span className={`lab-${status}`}>{STATUS_LABEL[status]}</span>
                {review.phase === "running" && review.activity ? ` · ${review.activity}` : ""}
              </span>
            </span>
          </button>
        );
      })}
      {actions && (
        <>
          <hr />
          <button
            className="mi"
            role="menuitem"
            title="Pick the folder the agents work from"
            onClick={() => {
              close();
              post({ type: "pick-root" });
            }}
          >
            <Icon name="folder" size={14} />
            <span className="grow">Change agent root…</span>
          </button>
          <button
            className="mi"
            role="menuitem"
            disabled={full}
            title={full ? CAP_TITLE : undefined}
            onClick={() => {
              close();
              post({ type: "open-chat" });
            }}
          >
            <Icon name="plus" size={14} />
            <span className="grow">{NEW_AGENT_TITLE}</span>
          </button>
        </>
      )}
    </>
  );
}

function MoreMenu({ apiKey, sessionId, close }: { apiKey: boolean; sessionId?: string; close: () => void }) {
  const item = (label: string, type: "set-api-key" | "clear-api-key" | "sign-in") => (
    <button
      className="mi"
      role="menuitem"
      onClick={() => {
        close();
        post({ type });
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      <div className="menu-note" role="presentation">
        {credentialsLabel(apiKey)}
      </div>
      <hr />
      {item("Set API key…", "set-api-key")}
      {apiKey && item("Remove API key", "clear-api-key")}
      {item("Sign in with Cursor", "sign-in")}
      <hr />
      <button
        className="mi"
        role="menuitem"
        disabled={!sessionId}
        title={sessionId ?? "The chat has no session yet"}
        onClick={() => {
          close();
          if (sessionId) void navigator.clipboard.writeText(sessionId);
        }}
      >
        Copy session ID
      </button>
    </>
  );
}

interface Alert {
  /** Makes a newer alert for the same chat a new toast, with its own timer and animation. */
  n: number;
  chatId: string;
  kind: "waiting" | "finished";
}

/** One toast at a time for the `alert` messages of background chats. The mouse or the keyboard focus on the toast stops its timer. */
export function Toasts({ chats, active, onSwitch }: { chats: ChatSummary[]; active: string; onSwitch: (chatId: string) => void }) {
  const [alert, setAlert] = useState<Alert | null>(null);
  const [held, setHeld] = useState(false);
  const chat = alert && chats.find((candidate) => candidate.id === alert.chatId);
  // The title is read from `chats` while the toast shows, so a title that the CLI sets a moment later appears. A chat that is closed, or that the user looks at now, has nothing to show.
  const visible = !!alert && !!chat && chat.id !== active;

  useEffect(() => {
    let count = 0;
    const onMessage = (event: MessageEvent<ToWebview>) => {
      const message = event.data;
      if (message?.type !== "alert") return;
      setHeld(false);
      setAlert({ n: ++count, chatId: message.chatId, kind: message.kind });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (alert && !visible) setAlert(null);
  }, [alert, visible]);

  useEffect(() => {
    if (!alert || held) return;
    const timer = setTimeout(() => setAlert(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [alert, held]);

  return (
    <div className="toasts" role="status" aria-live="polite">
      {alert && chat && visible && (
        <div key={alert.n} className="toast" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
          <span className="toast-text">{toastText(alert.kind, chat.title)}</span>
          <button
            className="toast-view"
            onClick={() => {
              setAlert(null);
              onSwitch(chat.id);
            }}
          >
            View
          </button>
          <button className="toast-close" title="Dismiss" aria-label="Dismiss" onClick={() => setAlert(null)}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
