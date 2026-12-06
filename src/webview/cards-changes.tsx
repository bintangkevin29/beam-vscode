import { useId, useState } from "react";
import type { FileChangeInfo } from "../protocol";
import { changeTotals, changesHeadline, SHARED_WARNING, sharedCount, sharedNote, splitPath } from "./cards-logic";
import { AlertIcon, Chevron, Stat } from "./cards-parts";
import { FileIcon } from "./file-icon";
import { Icon } from "./icons";
import { FileLink } from "./file-link";
import { PrismLogo } from "./logo";
import { isBusy, type ChatState, type Item } from "./state";
import { useChatId } from "./util";
import { post } from "./vscode";

type ChangesItem = Extract<Item, { kind: "changes" }>;

/** Older turns' changes in the thread. The newest turn's changes are in the bar, and `pinned` hides this card then. */
export function ChangesCard({ changes, rootPath, busy, pinned = false }: { changes: ChangesItem; rootPath: string | undefined; busy: boolean; pinned?: boolean }) {
  if (pinned) return null;
  return <ChangesPanel changes={changes} rootPath={rootPath} busy={busy} variant="card" />;
}

/** The newest turn's changes, above the composer. The × hides the bar until the next turn that changes files. */
export function ChangesBar({ chat, rootPath }: { chat: ChatState; rootPath: string | undefined }) {
  const chatId = useChatId();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const changes = chat.items.findLast((item): item is ChangesItem => item.kind === "changes");
  if (!changes || (changes.files.length === 0 && changes.omitted === 0)) return null;
  const key = `${chatId}:${changes.id}`;
  if (dismissed.has(key)) return null;
  return <ChangesPanel key={key} changes={changes} rootPath={rootPath} busy={isBusy(chat.status)} variant="bar" onDismiss={() => setDismissed(new Set(dismissed).add(key))} />;
}

function ChangesPanel({ changes, rootPath, busy, variant, onDismiss }: { changes: ChangesItem; rootPath: string | undefined; busy: boolean; variant: "bar" | "card"; onDismiss?: () => void }) {
  const chatId = useChatId();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const { id: turn, files, omitted, sharedWith } = changes;
  const edited = files.filter((file) => file.source === "edit");
  const other = files.filter((file) => file.source === "other");
  const otherCount = other.length + omitted;
  const shared = new Set(sharedWith);
  const sharedTotal = sharedCount(files, sharedWith);
  const totals = changeTotals(edited.length > 0 ? edited : other);
  const headline = changesHeadline(edited.length, otherCount);
  const revertible = edited.filter((file) => file.revertible && !file.reverted).map((file) => file.path);
  const revertsShared = revertible.some((path) => shared.has(path));
  return (
    <section className={variant === "bar" ? "changes changes-bar" : "card changes changes-card"} data-open={open || undefined} aria-label="Changed files">
      <div className="changes-head">
        <button type="button" className="changes-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          <Chevron />
          <span className="lbl">
            <b>{headline.main}</b>
            {headline.extra && <span className="extra"> · {headline.extra}</span>}
          </span>
          <Stat added={totals.added} removed={totals.removed} />
        </button>
        {variant === "bar" && edited.length > 0 && (
          <button type="button" className="btn ghost small" disabled={busy} title="Ask the agent to commit" onClick={() => {
              post({ type: "prompt", chatId, text: "Commit", attachments: [] });
              onDismiss?.();
            }}>
            Commit
          </button>
        )}
        {variant === "bar" && (
          <button type="button" className="btn ghost small" disabled={busy} title="Review the changes with Prism" onClick={() => post({ type: "prism-open", chatId })}>
            <PrismLogo size={12} />
            <span className="btn-lbl">Review with Prism</span>
          </button>
        )}
        {edited.length > 0 && (
          <button
            type="button"
            className="btn ghost small revert-all"
            disabled={busy || revertible.length === 0}
            aria-label="Revert all"
            title={`Restore every file that the agent edited to its state before the turn${revertsShared ? `\n${SHARED_WARNING}` : ""}`}
            onClick={() => post({ type: "revert", chatId, turn, paths: revertible })}
          >
            <Icon name="undo" size={12} />
            <span className="btn-lbl">Revert all</span>
          </button>
        )}
        {onDismiss && (
          <button type="button" className="icon-btn" aria-label="Dismiss" title="Hide this list until the next turn that changes files" onClick={onDismiss}>
            <Icon name="x" size={13} />
          </button>
        )}
      </div>
      {sharedTotal > 0 && (
        <div className="changes-warn" role="note">
          <AlertIcon size={13} />
          <span>{sharedNote(sharedTotal)}</span>
        </div>
      )}
      <div className="changes-list">
        <div className="changes-clip" id={listId} inert={!open}>
          <div className="changes-scroll">
            {edited.length > 0 && <ChangeGroup turn={turn} files={edited} rootPath={rootPath} busy={busy} shared={shared} title="Edited by the agent" showHeader={otherCount > 0} revertAll={false} />}
            {otherCount > 0 && (
              <ChangeGroup
                turn={turn}
                files={other}
                rootPath={rootPath}
                busy={busy}
                shared={shared}
                title="Changed by commands or by you"
                hint="No edit tool call touched these files. A shell command of the agent, you or another program changed them during the turn."
              />
            )}
            {omitted > 0 && <div className="change-note">{omitted === 1 ? "1 more file is" : `${omitted} more files are`} not listed. beam kept no copy of them, so it can't show or revert them.</div>}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The agent's edits and the other changed files are separate groups, because the user can change files during the turn too. `showHeader` and `revertAll` are off for the agent's group when the head of the panel already says it. */
export function ChangeGroup({
  turn,
  files,
  rootPath,
  busy,
  title,
  hint,
  shared,
  showHeader = true,
  revertAll = true,
}: {
  turn: string;
  files: FileChangeInfo[];
  rootPath: string | undefined;
  busy: boolean;
  title: string;
  hint?: string;
  shared?: ReadonlySet<string>;
  showHeader?: boolean;
  revertAll?: boolean;
}) {
  const chatId = useChatId();
  const revertible = files.filter((file) => file.revertible && !file.reverted).map((file) => file.path);
  const revertsShared = revertible.some((path) => shared?.has(path));
  return (
    <div className="changes-group">
      {showHeader && (
        <div className="group-head">
          <span className="group-title">{title}</span>
          {revertAll && files.length > 0 && (
            <button
              type="button"
              className="btn ghost small"
              disabled={busy || revertible.length === 0}
              title={`Restore every file of this list to its state before the turn${revertsShared ? `\n${SHARED_WARNING}` : ""}`}
              onClick={() => post({ type: "revert", chatId, turn, paths: revertible })}
            >
              <Icon name="undo" size={12} />
              Revert all
            </button>
          )}
        </div>
      )}
      {showHeader && hint && <div className="group-hint">{hint}</div>}
      {files.map((file) => (
        <ChangeRow key={file.path} turn={turn} file={file} rootPath={rootPath} busy={busy} shared={shared?.has(file.path) ?? false} />
      ))}
    </div>
  );
}

function ChangeRow({ turn, file, rootPath, busy, shared }: { turn: string; file: FileChangeInfo; rootPath: string | undefined; busy: boolean; shared: boolean }) {
  const chatId = useChatId();
  const { name, dir } = splitPath(file.path, rootPath);
  return (
    <div className="change-row" data-reverted={file.reverted || undefined}>
      <FileIcon name={name} size={14} />
      <span className="fname" title={file.path}>
        {file.status === "deleted" ? name : <FileLink path={file.path}>{name}</FileLink>}
      </span>
      <span className="fdir">{dir}</span>
      {shared && (
        <span className="warn" role="img" aria-label={SHARED_WARNING} title={SHARED_WARNING}>
          <AlertIcon size={13} />
        </span>
      )}
      {file.status !== "modified" && <span className={file.status === "added" ? "tag new" : "tag del"}>{file.status === "added" ? "new" : "deleted"}</span>}
      {!file.revertible && (
        <span className="tag muted" title="beam has no copy of this file from before the turn, so it can't show a diff or revert it.">
          no copy
        </span>
      )}
      <Stat added={file.added} removed={file.removed} />
      <span className="row-actions">
        <button type="button" className="icon-btn" disabled={!file.revertible} aria-label={`Diff ${name}`} title="Compare the file before the turn with the file now" onClick={() => post({ type: "open-diff", chatId, turn, path: file.path })}>
          <Icon name="eye" size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          disabled={busy || !file.revertible}
          aria-label={`${file.reverted ? "Reapply" : "Revert"} ${name}`}
          title={file.reverted ? "Write the file as it was at the end of the turn" : `Restore the file to its state before the turn${shared ? `\n${SHARED_WARNING}` : ""}`}
          onClick={() => post({ type: file.reverted ? "reapply" : "revert", chatId, turn, paths: [file.path] })}
        >
          <span className={file.reverted ? "flip" : undefined}>
            <Icon name="undo" size={14} />
          </span>
        </button>
      </span>
    </div>
  );
}
