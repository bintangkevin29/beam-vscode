import path from "node:path";
import { parseRemembered, type RememberedModel } from "./model-memory";

/** The open tabs of a workspace, kept in the workspace state, so that a reload of the window brings them back. No `vscode` import. */
export interface SavedChat {
  id: string;
  /** The CLI's session ID. Missing for a tab that never had a prompt, because the CLI keeps nothing to load for it. */
  sessionId?: string;
  title: string;
  titled: boolean;
  /** The model and its parameters that the tab had. `session/load` gives a session the process model, so the tab needs its own to get them back. */
  model?: RememberedModel;
  /** The git worktree that the tab works in. Missing for a tab on the agent root of the window. */
  root?: string;
}

export interface OpenChats {
  v: 1;
  /** Names the run of tabs. The webview's saved transcripts and drafts belong to it, so a reset of this record makes the webview drop them. */
  instance: string;
  /** The number of the next chat ID. It never goes down, so an ID of a closed chat is never reused in a workspace. */
  next: number;
  active: string;
  chats: SavedChat[];
}

const ID = /^chat-(\d+)$/;

/** The record, cleaned: at most `max` tabs, no duplicates, `next` above every ID. `undefined` for anything that is not a record with at least one tab. */
export function parseOpenChats(raw: unknown, max: number): OpenChats | undefined {
  const record = raw as Partial<OpenChats> | null | undefined;
  if (record?.v !== 1 || typeof record.instance !== "string" || !record.instance || !Array.isArray(record.chats)) return undefined;
  const seen = new Set<string>();
  const chats: SavedChat[] = [];
  for (const raw of record.chats) {
    const entry = parseSavedChat(raw);
    if (!entry || seen.has(entry.id) || chats.length >= max) continue;
    seen.add(entry.id);
    chats.push(entry);
  }
  if (!chats.length) return undefined;
  const top = Math.max(...chats.map((chat) => Number(ID.exec(chat.id)![1])));
  return {
    v: 1,
    instance: record.instance,
    next: Math.max(typeof record.next === "number" && Number.isFinite(record.next) ? Math.floor(record.next) : 1, top + 1),
    active: typeof record.active === "string" && seen.has(record.active) ? record.active : chats[0]!.id,
    chats,
  };
}

/** One tab of the record, cleaned. An editor tab keeps its entry in its own webview state, because VS Code drops that state when the tab closes. `undefined` for anything without a valid ID. */
export function parseSavedChat(raw: unknown): SavedChat | undefined {
  const entry = raw as Partial<SavedChat> | null | undefined;
  if (typeof entry?.id !== "string" || !ID.test(entry.id)) return undefined;
  const model = parseRemembered(entry.model);
  return {
    id: entry.id,
    ...(typeof entry.sessionId === "string" && entry.sessionId ? { sessionId: entry.sessionId } : {}),
    title: typeof entry.title === "string" ? entry.title : "",
    titled: entry.titled === true,
    ...(model ? { model } : {}),
    ...(typeof entry.root === "string" && path.isAbsolute(entry.root) ? { root: entry.root } : {}),
  };
}
