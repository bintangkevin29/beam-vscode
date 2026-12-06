import { useEffect, useState } from "react";
import type { ChatSummary, RootInfo, ToWebview } from "../protocol";
import { accentVars } from "./accent-lib";
import { AgentsMenu } from "./header";
import { atCap, CAP_TITLE, rootName } from "./header-status";
import { HistoryMenu, initialHistory, type HistoryState } from "./history-menu";
import { Icon } from "./icons";
import { PrismLogo } from "./logo";
import { Brand, GuidesButton, QuickTips } from "./start";
import { post } from "./vscode";

const noop = () => {};

/** The view of the activity bar button: the welcome, a new chat, the open chats and the history of the agent root. It holds no chat; every chat opens in an editor tab. */
export function Home() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [root, setRoot] = useState<RootInfo | null>(null);
  const [history, setHistory] = useState<HistoryState>(initialHistory);
  const [accent, setAccent] = useState("");
  const folder = rootName(root);
  const full = atCap(chats.length);
  // A new session or a new title changes the history.
  const sessions = chats.map((chat) => `${chat.sessionId}:${chat.title}`).join();

  const refresh = () => {
    setHistory((current) => ({ ...current, loading: true, error: undefined }));
    post({ type: "list-history" });
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebview>) => {
      const message = event.data;
      if (message?.type === "chats") {
        setChats(message.chats);
        setRoot(message.root);
      } else if (message?.type === "history") setHistory({ entries: message.chats, loaded: true, loading: false, error: message.error });
      else if (message?.type === "settings") setAccent(message.settings.accentColor);
    };
    const onVisible = () => document.visibilityState === "visible" && refresh();
    window.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", onVisible);
    post({ type: "ready" });
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (root) refresh();
  }, [root?.path, sessions]);

  useEffect(() => {
    const vars = Object.entries(accentVars(accent));
    for (const [name, value] of vars) document.body.style.setProperty(name, value);
    return () => vars.forEach(([name]) => document.body.style.removeProperty(name));
  }, [accent]);

  return (
    <div className="home">
      <div className="home-top">
        <Brand />
        <div className="home-actions">
          <button type="button" className="btn primary" disabled={full} title={full ? CAP_TITLE : "A new chat in an editor tab"} onClick={() => post({ type: "open-chat" })}>
            <Icon name="plus" size={14} />
            New chat
          </button>
          <button type="button" className="btn" title="Review local changes, a branch against another, or a merge request" onClick={() => post({ type: "review-open" })}>
            <PrismLogo size={14} />
            Prism
          </button>
        </div>
        <button type="button" className="home-root" title="Pick the folder the agents work from" onClick={() => post({ type: "pick-root" })}>
          <Icon name="folder" size={13} />
          <span className="grow">{folder ? <>Works in <b>{folder}</b></> : "Open a folder to start"}</span>
          <span className="home-change">Change…</span>
        </button>
      </div>
      {!!chats.length && (
        <section className="home-agents" role="menu" aria-label="Open chats">
          <AgentsMenu root={root} chats={chats} active="" onSwitch={(chatId) => post({ type: "switch-chat", chatId })} reviews={{}} reviewFront="" onOpenReview={noop} close={noop} actions={false} />
        </section>
      )}
      <section className="home-history" role="menu" aria-label="Chat history">
        <HistoryMenu history={history} root={root} chats={chats} active="" close={noop} onRetry={refresh} />
      </section>
      <footer className="home-foot">
        <details className="home-tips">
          <summary className="sec">
            Quick tips
            <Icon name="chevRight" size={12} className="home-chev" />
          </summary>
          <QuickTips />
        </details>
        <GuidesButton />
      </footer>
    </div>
  );
}
