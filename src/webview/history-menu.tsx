import { useState, type KeyboardEvent } from "react";
import type { ChatSummary, HistoryEntry, RootInfo } from "../protocol";
import { rootName } from "./header-status";
import { ageLabel, entryTitle, filterHistory, groupHistory, historyBlock, openChatOf, titleParts } from "./history-lib";
import { Icon, Spinner } from "./icons";
import { PrismLogo } from "./logo";
import { recentItems } from "./persist";
import { post } from "./vscode";

/** What the header knows about the list. `loaded` is false until the first answer for the current agent root. The old list stays on screen while a new one loads. */
export interface HistoryState {
  entries: HistoryEntry[];
  loaded: boolean;
  loading: boolean;
  error?: string;
}

export const initialHistory: HistoryState = { entries: [], loaded: false, loading: false };

/** A search field and the earlier chats of the agent root, grouped by day. */
export function HistoryMenu({ history, root, chats, active, close, onRetry }: { history: HistoryState; root: RootInfo | null; chats: ChatSummary[]; active: string; close: () => void; onRetry: () => void }) {
  const [query, setQuery] = useState("");
  const folder = rootName(root);
  const shown = filterHistory(history.entries, query);
  const groups = groupHistory(shown);
  const blocked = historyBlock({ sessionId: "" }, chats);

  const open = (entry: HistoryEntry) => {
    close();
    if (entry.review) return post({ type: "review-open", ...(entry.open ? { reviewId: entry.open } : { saved: entry.sessionId }) });
    post({ type: "open-history-chat", sessionId: entry.sessionId, title: entry.title?.trim() || undefined, cached: recentItems(entry.sessionId) });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const first = shown.find((entry) => !historyBlock(entry, chats));
    if (first) open(first);
  };

  return (
    <>
      <div className="hsearch" role="presentation">
        <Icon name="search" size={13} />
        <input type="text" value={query} placeholder="Search chats" aria-label="Search chats" spellCheck={false} autoComplete="off" onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} />
        {history.loading && history.loaded && <Spinner size={11} />}
      </div>
      <div className="history-list">
        {!history.loaded && history.loading && (
          <div className="menu-note history-status" role="status">
            <Spinner size={12} />
            Loading chats…
          </div>
        )}
        {history.error && (
          <div className="history-error" role="alert">
            <span>{history.error}</span>
            <button className="btn ghost" onClick={onRetry}>
              Try again
            </button>
          </div>
        )}
        {history.loaded && !history.error && !history.entries.length && <div className="menu-note history-status">{folder ? `No earlier chats in ${folder}.` : "No earlier chats."}</div>}
        {!!history.entries.length && !shown.length && <div className="menu-note history-status">No chats match “{query.trim()}”.</div>}
        {!!shown.length && blocked && (
          <div className="menu-note" role="note">
            {blocked}
          </div>
        )}
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label}>
            <div className="sec" role="presentation">
              {group.label}
            </div>
            {group.entries.map((entry) => {
              const tab = openChatOf(entry, chats);
              const block = historyBlock(entry, chats);
              const title = entryTitle(entry);
              return (
                <button
                  key={entry.sessionId}
                  className="mi hi"
                  role="menuitem"
                  disabled={!!block}
                  title={block ?? title}
                  aria-current={tab && tab.id === active ? "true" : undefined}
                  onClick={() => open(entry)}
                >
                  {entry.review ? <PrismLogo size={14} /> : <Icon name="message" size={14} />}
                  {entry.review && entry.open && <Spinner size={10} />}
                  <span className="grow">
                    <span className="t" data-untitled={!entry.title?.trim() || undefined}>
                      {titleParts(title, query).map((part, index) => (part.match ? <mark key={index}>{part.text}</mark> : part.text))}
                    </span>
                  </span>
                  {(tab || entry.open) && <span className="hi-open">{tab?.id === active ? "current" : "open"}</span>}
                  <span className="when">{ageLabel(entry.updatedAt)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
