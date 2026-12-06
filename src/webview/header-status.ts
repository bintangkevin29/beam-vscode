import { MAX_CHATS, type ChatSummary, type ReviewState, type RootInfo } from "../protocol";
import { isBusy } from "./state";

/** What the tab, the overview row and the toast say about a chat. `waiting` beats `working`, and `done` is a finished turn that nobody has looked at. */
export type AgentStatus = "waiting" | "working" | "done" | "idle";

export const STATUS_LABEL: Record<AgentStatus, string> = { waiting: "Needs approval", working: "Working", done: "Finished", idle: "Idle" };

export const NEW_AGENT_TITLE = "New agent";
export const CAP_TITLE = `beam keeps at most ${MAX_CHATS} chats open. Close one first.`;

export const TOAST_MS = 5000;
export const TITLE_LIMIT = 34;

export function agentStatus(chat: Pick<ChatSummary, "status" | "waiting" | "unread">): AgentStatus {
  if (chat.waiting) return "waiting";
  if (isBusy(chat.status)) return "working";
  return chat.unread ? "done" : "idle";
}

/** The tooltip and the accessible name of a tab. */
export function tabLabel(chat: Pick<ChatSummary, "title" | "status" | "waiting" | "unread">): string {
  return `${chat.title} · ${STATUS_LABEL[agentStatus(chat)]}`;
}

/** The live status line next to an editor tab's title. Absent while the chat is idle and seen. */
export function editorStatus(chat: Pick<ChatSummary, "status" | "waiting" | "unread" | "last">): string | undefined {
  if (chat.waiting) return chat.last || STATUS_LABEL.waiting;
  if (chat.status === "starting") return "Starting…";
  if (chat.status === "loading") return "Loading…";
  if (chat.status === "running") return chat.last || STATUS_LABEL.working;
  return chat.unread ? STATUS_LABEL.done : undefined;
}

/** The title of a Prism tab: what it reviews once it has started, else "Prism". */
export function prismTitle(state: ReviewState): string {
  return state.phase === "running" ? state.subject : state.phase === "done" ? state.result.subject : "Prism";
}

/** A running review works; a finished one that the user has not opened since is `done`. */
export function prismStatus(state: ReviewState, front: boolean): AgentStatus {
  return state.phase === "running" ? "working" : state.phase === "done" && !front ? "done" : "idle";
}

/** Cuts at code points, so an emoji at the cut does not break. */
export function shortTitle(title: string, limit: number = TITLE_LIMIT): string {
  const letters = Array.from(title);
  return letters.length > limit ? `${letters.slice(0, limit).join("")}…` : title;
}

export function toastText(kind: "waiting" | "finished", title: string): string {
  return `“${shortTitle(title)}” ${kind === "waiting" ? "needs your approval" : "finished"}`;
}

/** The folder name that the overview shows. Empty without a root. */
export function rootName(root: RootInfo | null): string {
  return root ? (root.path.split(/[\\/]/).filter(Boolean).pop() ?? root.path) : "";
}

export function credentialsLabel(apiKey: boolean, hasSavedLogin = false): string {
  if (apiKey && hasSavedLogin) return "Saved Cursor login overrides beam's API key — sign out of the CLI to use CURSOR_API_KEY";
  return apiKey ? "Using CURSOR_API_KEY from beam" : "Using the saved Cursor login";
}

export function atCap(chatCount: number): boolean {
  return chatCount >= MAX_CHATS;
}

/** Whether a click on the chat's tab or row has to tell anyone. The active chat has nothing to switch to, unless it still counts as unread. */
export function needsSwitch(chat: Pick<ChatSummary, "id" | "unread">, active: string): boolean {
  return chat.id !== active || chat.unread;
}

/** The tab that an arrow key or Home/End moves to, from the tab at `index`. Left and Right wrap around. `null` for any other key or no tabs. */
export function tabTarget(count: number, index: number, key: string): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** The tab that gets the focus when the tab at `index` closes: the next one, else the previous one. `null` when it is the only tab. */
export function tabAfterClose(count: number, index: number): number | null {
  if (count < 2) return null;
  return index + 1 < count ? index + 1 : index - 1;
}
