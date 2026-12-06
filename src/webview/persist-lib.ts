import type { SavedChat as SavedTab } from "../open-chats";
import type { ChatStatus, ContextUsage, TodoItem } from "../protocol";
import type { SavedDraft } from "./composer-lib";
import type { AppState, ChatState, Item } from "./state";

/** What the webview keeps in `setState`, so that a reload (or a restart of VS Code) brings back the transcripts and the drafts. */
export interface Saved {
  v: typeof VERSION;
  /** The `instance` of the `chats` message that the state belongs to. */
  instance: string;
  chats: Record<string, SavedChat>;
  drafts: Record<string, SavedDraft>;
  /** Absent in saves from before the history cache. */
  recent?: RecentMap;
  /** An editor tab's chat entry. The extension reads it in `deserializeWebviewPanel`, so the field name is part of that contract. */
  editor?: SavedTab;
}

/** The newest items of a chat, kept by session ID after its tab closes, so a chat opened from the history shows them while the CLI loads the session. */
export interface Recent {
  /** Last time the panel saw the chat, in ms. */
  at: number;
  items: Item[];
}
export type RecentMap = Record<string, Recent>;

export interface SavedChat {
  status: ChatStatus;
  items: Item[];
  nextKey: number;
  todos?: TodoItem[];
  usage?: ContextUsage;
}

/** Change it when the shape of `Item` changes in a way that an old save cannot be read. */
const VERSION = 2;
/** The most items that a chat keeps; the oldest go first. */
export const MAX_ITEMS = 400;
/** The saved state is copied on each save, so it stays small. Images go first, then the oldest items. */
export const MAX_BYTES = 3_000_000;

/** A dozen items, not the whole chat: the CLI replays the rest only when the user opens the chat without a cache. */
export const RECENT_ITEMS = 12;
export const RECENT_TTL = 48 * 3_600_000;
// shortcut: the 20 newest chats, raise it if the history of one window goes past that
const RECENT_CHATS = 20;

const STATUSES: readonly string[] = ["idle", "starting", "running", "loading"];

/** `null` when the panel does not know its extension run yet, or when even a short transcript is too big. */
export function snapshot(state: AppState, drafts: Record<string, SavedDraft>, recent: RecentMap = {}): Saved | null {
  if (!state.instance) return null;
  const build = (limit: number, images: boolean): Saved => {
    const chats: Record<string, SavedChat> = {};
    const savedDrafts: Record<string, SavedDraft> = {};
    for (const [id, chat] of Object.entries(state.byId)) {
      const items = chat.items.slice(-limit).map((item) => (images ? item : withoutImages(item)));
      chats[id] = { status: chat.status, items, nextKey: chat.nextKey, ...(chat.todos ? { todos: chat.todos } : {}), ...(chat.usage ? { usage: chat.usage } : {}) };
      const draft = drafts[id];
      if (draft) savedDrafts[id] = images ? draft : { ...draft, chips: draft.chips.filter((chip) => chip.kind !== "image") };
    }
    // The first try that is too big drops the cache, because the open chats matter more.
    return { v: VERSION, instance: state.instance, chats, drafts: savedDrafts, recent: images ? recent : {}, ...(state.record ? { editor: state.record } : {}) };
  };
  let saved = build(MAX_ITEMS, true);
  if (sizeOf(saved) <= MAX_BYTES) return saved;
  for (let limit = MAX_ITEMS; limit >= 10; limit = Math.floor(limit / 2)) {
    saved = build(limit, false);
    if (sizeOf(saved) <= MAX_BYTES) return saved;
  }
  return null;
}

/** The state that `snapshot` saved, or `null` for anything else (no save, another version, a broken shape). Permission, question and plan cards that were open come back closed: the extension sends the ones that still wait again, and the reducer replaces the closed card with the same ID. */
export function restore(raw: unknown, now: number = Date.now()): { instance: string; byId: Record<string, ChatState>; drafts: Record<string, unknown>; recent: RecentMap; record?: SavedTab } | null {
  const saved = raw as Partial<Saved> | null | undefined;
  if (!saved || saved.v !== VERSION || typeof saved.instance !== "string" || !saved.instance || typeof saved.chats !== "object" || !saved.chats) return null;
  const byId: Record<string, ChatState> = {};
  for (const [id, chat] of Object.entries(saved.chats)) {
    if (!chat || !Array.isArray(chat.items)) continue;
    const items = closedItems(chat.items);
    const top = items.reduce((max, item) => Math.max(max, item.key), 0);
    byId[id] = {
      status: STATUSES.includes(chat.status) ? chat.status : "idle",
      options: [],
      items,
      nextKey: Math.max(typeof chat.nextKey === "number" ? chat.nextKey : 1, top + 1),
      queue: [],
      ...(Array.isArray(chat.todos) ? { todos: chat.todos } : {}),
      ...(chat.usage && typeof chat.usage === "object" ? { usage: chat.usage } : {}),
    };
  }
  const recent: RecentMap = {};
  for (const [id, entry] of Object.entries(saved.recent ?? {})) {
    if (typeof entry?.at === "number" && now - entry.at < RECENT_TTL && Array.isArray(entry.items)) recent[id] = { at: entry.at, items: closedItems(entry.items) };
  }
  return { instance: saved.instance, byId, drafts: typeof saved.drafts === "object" && saved.drafts ? saved.drafts : {}, recent, ...(saved.editor ? { record: saved.editor } : {}) };
}

/** The tails of the chats that have a session, written over the old ones; entries older than `RECENT_TTL` go. A chat without items or still showing a seed leaves its old tail alone. */
export function remember(recent: RecentMap, state: AppState, now: number): RecentMap {
  const next: RecentMap = {};
  for (const [id, entry] of Object.entries(recent)) if (now - entry.at < RECENT_TTL) next[id] = entry;
  for (const { id, sessionId } of state.chats) {
    const chat = state.byId[id];
    if (sessionId && chat?.items.length && chat.seeded === undefined) next[sessionId] = { at: now, items: chat.items.slice(-RECENT_ITEMS).map(withoutImages) };
  }
  return Object.fromEntries(Object.entries(next).sort(([, a], [, b]) => b.at - a.at).slice(0, RECENT_CHATS));
}

/** Items of a saved or sent transcript: the broken ones go, an open card closes, and a Prism card that is not done goes (a flow that still lives sends its step again on `ready`). */
export function closedItems(raw: unknown[]): Item[] {
  return raw.filter(isItem).filter((item) => item.kind !== "prism" || item.state?.phase === "done").map(close);
}

function sizeOf(saved: Saved): number {
  return JSON.stringify(saved).length;
}

function isItem(value: unknown): value is Item {
  const item = value as { kind?: unknown; key?: unknown } | null;
  return typeof item?.kind === "string" && typeof item.key === "number";
}

function withoutImages(item: Item): Item {
  if (item.kind !== "user" || !item.attachments.some((attachment) => attachment.kind === "image")) return item;
  return { ...item, attachments: item.attachments.filter((attachment) => attachment.kind !== "image") };
}

function close(item: Item): Item {
  if (item.kind === "permission" && !item.resolved) return { ...item, resolved: true };
  if (item.kind === "question" && !item.outcome) return { ...item, outcome: "cancelled" };
  if (item.kind === "plan" && !item.outcome) return { ...item, outcome: "cancelled" };
  // A watch that still lives posts the shell again within seconds; after a window reload nothing watches it.
  if (item.kind === "tool" && item.tool.background === "running") return { ...item, tool: { ...item.tool, background: undefined } };
  return item;
}
