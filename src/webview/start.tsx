import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { HistoryEntry, ToWebview } from "../protocol";
import { ageLabel, entryTitle } from "./history-lib";
import { Icon, type IconName } from "./icons";
import { Logo } from "./logo";
import { recentItems } from "./persist";
import { post } from "./vscode";

/** The key caps of the two commands that put code or a path into the chat. Keep them in step with `contributes.keybindings` in package.json. */
const BINDINGS = {
  addSelection: { mac: ["⌘", "⌥", "L"], other: ["Ctrl", "Alt", "L"] },
  insertFilePath: { mac: ["⌘", "⌥", "⇧", "P"], other: ["Ctrl", "Alt", "Shift", "P"] },
};

/** Shortcuts that work in the panel, as [label, mac keys, other keys]. */
const TIPS: Array<[string, string[], string[]]> = [
  ["Mention a file", ["@"], ["@"]],
  ["New line", ["⇧", "⏎"], ["Shift", "Enter"]],
  ["Paste an image", ["⌘", "V"], ["Ctrl", "V"]],
  ["Switch mode", ["⌘", "."], ["Ctrl", "."]],
  ["Pick a model", ["⌘", "/"], ["Ctrl", "/"]],
  ["Close menus", ["Esc"], ["Esc"]],
];

function isMac(): boolean {
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

function Keys({ keys }: { keys: string[] }): ReactElement {
  return (
    <span className="keys">
      {keys.map((key, index) => (
        <kbd key={index}>{key}</kbd>
      ))}
    </span>
  );
}

interface Guide {
  icon: IconName;
  title: string;
  body: ReactElement;
}

const Code = ({ children }: { children: string }) => <code className="inline-code">{children}</code>;

/** The tutorials of the start screen. Each one is an accordion row, so a short panel shows only the titles. Keep the shortcuts in step with `contributes.keybindings` in package.json and the keys in `composer-lib.ts`. */
function guides(mac: boolean): Guide[] {
  const keys = (pair: { mac: string[]; other: string[] }) => <Keys keys={mac ? pair.mac : pair.other} />;
  return [
    {
      icon: "at",
      title: "Add files and folders",
      body: (
        <ul>
          <li>
            Type <Code>@</Code> in the input box, then pick a file or folder. It becomes a token such as <Code>@auth.ts</Code>.
          </li>
          <li>Right-click a file or folder in the Explorer, or an editor tab, and choose <b>Add to Chat</b>.</li>
          <li>
            Insert only the path as text: {keys(BINDINGS.insertFilePath)} or <b>Insert File Path into Chat</b> in the tab menu.
          </li>
        </ul>
      ),
    },
    {
      icon: "files",
      title: "Drag and drop files",
      body: (
        <ul>
          <li>
            Drag a file or folder from the Explorer, an editor tab or Open Editors onto the panel and <b>hold Shift</b> before you drop. Without Shift, VS Code opens the file in the editor instead.
          </li>
          <li>From Finder or the desktop, drop anywhere on the panel. Images (PNG, JPEG, GIF and WebP) become image chips. Any other file (up to 25 MB, no folders) is copied to a temporary folder and attached with the path of the copy, so the agent reads the copy and edits do not reach the original.</li>
        </ul>
      ),
    },
    {
      icon: "sparkle",
      title: "Add selected code",
      body: (
        <ul>
          <li>
            Select code in an editor and press {keys(BINDINGS.addSelection)}, or right-click and choose <b>Add Selection to Chat</b>.
          </li>
          <li>
            The lines become a token such as <Code>@auth.ts:10-12</Code>. Click it in a message to open the file at those lines.
          </li>
        </ul>
      ),
    },
    {
      icon: "image",
      title: "Images, errors, terminal output and git diff",
      body: (
        <ul>
          <li>Paste a screenshot with {keys({ mac: ["⌘", "V"], other: ["Ctrl", "V"] })}, or use the image button below the input box.</li>
          <li>
            Run <b>Add Problems to Chat</b> from the Command Palette to send the errors and warnings that VS Code shows.
          </li>
          <li>Right-click in a terminal and choose <b>Add Terminal Output to Chat</b> for the output of its last command.</li>
          <li>
            Use <b>Add Git Diff to Chat</b> in the Source Control title bar to send your uncommitted changes.
          </li>
          <li>A long paste becomes a chip, so the input box stays short.</li>
        </ul>
      ),
    },
    {
      icon: "cursor",
      title: "Modes, models and effort",
      body: (
        <ul>
          <li>
            <b>Agent</b> edits files and runs commands, <b>Plan</b> writes a plan first, <b>Ask</b> only answers. Switch with {keys({ mac: ["⌘", "."], other: ["Ctrl", "."] })}.
          </li>
          <li>
            Pick a model with {keys({ mac: ["⌘", "/"], other: ["Ctrl", "/"] })}. Hover a model to pick its effort level on the right.
          </li>
          <li>Each chat has its own model. New chats start with the one you chose last in this workspace.</li>
        </ul>
      ),
    },
    {
      icon: "message",
      title: "Type while the agent works",
      body: (
        <ul>
          <li>Type a message during a turn. The Stop button turns into an arrow with a menu.</li>
          <li>
            <b>Steer</b> waits for the current thought or tool call to finish, then adds your note to the task. <b>Interrupt</b> stops the turn now and sends your message. <b>Queue</b> sends it when the turn ends.
          </li>
          <li>Your last pick is the default for Enter. Queued messages show above the input box.</li>
        </ul>
      ),
    },
    {
      icon: "grid",
      title: "Several chats at once",
      body: (
        <ul>
          <li>
            Open up to 8 chats as tabs with the <b>+</b> in the header. Each runs its own agent, at the same time.
          </li>
          <li>The overview button lists all agents. A badge and a notification tell you when a chat finishes or waits for approval.</li>
          <li>The history button opens earlier chats of this folder.</li>
        </ul>
      ),
    },
    {
      icon: "undo",
      title: "Review and undo changes",
      body: (
        <ul>
          <li>
            Each edit card has a <b>Diff</b> button that opens the change in VS Code's diff editor.
          </li>
          <li>
            After a turn that changed files, the changes card lists them with <b>Revert</b>. It also shows files that changed in other ways, such as by a shell command.
          </li>
          <li>
            <b>Apply</b> on a code block asks the agent to write that block into its file.
          </li>
        </ul>
      ),
    },
  ];
}

/** A modal over the panel. Escape, the backdrop and the close button close it, and focus goes back to the button that opened it. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      opener?.focus();
    };
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button ref={close} type="button" className="icon-btn" title="Close" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** The tutorials in a modal over the panel. */
function GuidesDialog({ mac, onClose }: { mac: boolean; onClose: () => void }) {
  return (
    <Modal title="How to use beam" onClose={onClose}>
      {guides(mac).map(({ icon, title, body }, index) => (
        <details key={title} className="guide" open={index === 0 ? true : undefined}>
          <summary>
            <Icon name={icon} size={14} />
            <span>{title}</span>
            <Icon name="chevRight" size={13} className="guide-chev" />
          </summary>
          <div className="guide-body">{body}</div>
        </details>
      ))}
    </Modal>
  );
}

/** The shortcuts of the panel. The home shows them; a chat's start screen links there. */
export function QuickTips() {
  const mac = isMac();
  const hero = (icon: IconName, label: string, keys: { mac: string[]; other: string[] }) => (
    <div className="tip hero">
      <span>
        <Icon name={icon} size={14} />
        {label}
      </span>
      <Keys keys={mac ? keys.mac : keys.other} />
    </div>
  );
  return (
    <>
      <div className="tips-heroes">
        {hero("sparkle", "Add selected code", BINDINGS.addSelection)}
        {hero("files", "Insert file path", BINDINGS.insertFilePath)}
      </div>
      <div className="tips-grid">
        {TIPS.map(([label, macKeys, otherKeys]) => (
          <div key={label} className="tip">
            <span>{label}</span>
            <Keys keys={mac ? macKeys : otherKeys} />
          </div>
        ))}
      </div>
    </>
  );
}

/** The "How to use beam" row and its dialog. */
export function GuidesButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="guides-open" onClick={() => setOpen(true)}>
        <Icon name="bulb" size={14} />
        <span>How to use beam</span>
        <Icon name="chevRight" size={13} />
      </button>
      {open && <GuidesDialog mac={isMac()} onClose={() => setOpen(false)} />}
    </>
  );
}

export function Brand() {
  return (
    <header className="brand">
      <div className="mark">
        <Logo size={30} />
      </div>
      <div className="brand-text">
        <h1>
          beam
          {document.body.dataset.beamVersion && <small>v{document.body.dataset.beamVersion}</small>}
        </h1>
        <span>A VS Code chat UI for the Cursor agent</span>
      </div>
    </header>
  );
}

const RECENT = 5;

/** What the thread shows while a chat has no items: the newest earlier chats, which open in this tab. The tips and tools live in the home (the activity bar button). `rootName` is the folder name of the agent root. */
export function StartScreen({ rootName }: { rootName?: string }) {
  const [recent, setRecent] = useState<HistoryEntry[]>();
  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebview>) => {
      if (event.data?.type === "history") setRecent(event.data.chats.filter((entry) => !entry.review).slice(0, RECENT));
    };
    window.addEventListener("message", onMessage);
    if (rootName) post({ type: "list-history" });
    return () => window.removeEventListener("message", onMessage);
  }, [rootName]);
  return (
    <div className="start">
      <div className="start-inner">
        <div className="mark start-mark">
          <Logo size={26} />
        </div>
        <h2>What should we build?</h2>
        <p>
          {rootName ? (
            <>
              The agent works in <b>{rootName}</b>. Mention files with <code className="inline-code">@</code>, or pick up an earlier chat.
            </>
          ) : (
            "Open a folder to start."
          )}
        </p>
        {!!recent?.length && (
          <section className="recent">
            <h3 className="sec">Recent chats</h3>
            {recent.map((entry) => (
              <button key={entry.sessionId} type="button" className="mi recent-row" title={entryTitle(entry)} onClick={() => post({ type: "open-history-chat", sessionId: entry.sessionId, title: entry.title?.trim() || undefined, cached: recentItems(entry.sessionId) })}>
                <Icon name="message" size={13} />
                <span className="grow" data-untitled={!entry.title?.trim() || undefined}>
                  {entryTitle(entry)}
                </span>
                <span className="when">{ageLabel(entry.updatedAt)}</span>
              </button>
            ))}
          </section>
        )}
        <p className="start-hint">Tips, tools and all your chats are in the beam view of the activity bar.</p>
      </div>
    </div>
  );
}
