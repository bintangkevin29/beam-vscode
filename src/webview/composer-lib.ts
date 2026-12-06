import { isPasteUri, isQuoteUri, pasteUri, quoteUri, type Attachment, type QuoteSource, type Delivery, type InsertText, type RootInfo, type SlashCommand, type TextAttachment } from "../protocol";
import { findTokens, insertAt, sameReference } from "../refs";
import type { Item } from "./state";

/** The chat's earlier prompts for the Up-arrow list, oldest first, each text once at its newest place. */
export function pastPrompts(items: readonly Item[], limit = 20): string[] {
  const seen = new Set<string>();
  const prompts: string[] = [];
  for (let index = items.length - 1; index >= 0 && prompts.length < limit; index--) {
    const item = items[index]!;
    const text = item.kind === "user" ? item.text.trim() : "";
    if (!text || seen.has(text)) continue;
    seen.add(text);
    prompts.push(text);
  }
  return prompts.reverse();
}

/** Token text in the input box -> the reference it stands for. */
export type Tokens = Map<string, Attachment>;

export interface Edit {
  value: string;
  caret: number;
}

/** What a chat's input box keeps while another chat is active. */
export interface Draft {
  text: string;
  tokens: Tokens;
  chips: Attachment[];
  caret: [number, number] | null;
}

const drafts = new Map<string, Draft>();
let onDraftChange: (() => void) | undefined;

/** The listener runs after each change of a draft. */
export function watchDrafts(listener: (() => void) | undefined): void {
  onDraftChange = listener;
}

export function loadDraft(chatId: string): Draft | undefined {
  return drafts.get(chatId);
}

/** An empty draft is no draft. */
export function saveDraft(chatId: string, draft: Draft): void {
  if (draft.text === "" && draft.chips.length === 0) drafts.delete(chatId);
  else drafts.set(chatId, draft);
  onDraftChange?.();
}

/** A draft in the form that the webview's saved state keeps: a `Map` does not survive JSON. */
export interface SavedDraft {
  text: string;
  tokens: [string, Attachment][];
  chips: Attachment[];
  caret: [number, number] | null;
}

export function exportDrafts(): Record<string, SavedDraft> {
  const saved: Record<string, SavedDraft> = {};
  for (const [id, draft] of drafts) saved[id] = { text: draft.text, tokens: [...draft.tokens], chips: draft.chips, caret: draft.caret };
  return saved;
}

/** Replaces all drafts. A draft that has the wrong shape is skipped. */
export function importDrafts(saved: Record<string, unknown>): void {
  drafts.clear();
  for (const [id, value] of Object.entries(saved)) {
    const draft = value as Partial<SavedDraft> | null;
    if (typeof draft?.text !== "string" || !Array.isArray(draft.tokens) || !Array.isArray(draft.chips)) continue;
    const caret = Array.isArray(draft.caret) && draft.caret.length === 2 && draft.caret.every((n) => typeof n === "number") ? ([draft.caret[0], draft.caret[1]] as [number, number]) : null;
    drafts.set(id, { text: draft.text, tokens: new Map(draft.tokens), chips: draft.chips, caret });
  }
}

export function clearDrafts(): void {
  drafts.clear();
}

/** Forgets the drafts of chats that are not open any more. An empty list means the panel does not know its chats yet, so nothing goes. */
export function pruneDrafts(chatIds: readonly string[]): void {
  if (chatIds.length === 0) return;
  for (const id of [...drafts.keys()]) if (!chatIds.includes(id)) drafts.delete(id);
}

/** The known tokens that occur in the text. A token that the user deleted must not make a new file with the same name take the long form. */
export function liveTokens(text: string, tokens: ReadonlyMap<string, Attachment>): Tokens {
  const live: Tokens = new Map();
  for (const { token } of findTokens(text, tokens.keys())) {
    const attachment = tokens.get(token);
    if (attachment) live.set(token, attachment);
  }
  return live;
}

/** Inserts an `insert` message at [from, to). A token whose short text stands for another reference in the text takes the long text. Without an attachment, the text goes in as it is. Registers the token in `tokens`. */
export function insertReference(value: string, from: number, to: number, insert: InsertText, tokens: Tokens): Edit {
  let token = insert.text;
  if (insert.attachment) {
    const taken = liveTokens(value, tokens).get(token);
    if (taken && !sameReference(taken, insert.attachment) && insert.long) token = insert.long;
    tokens.set(token, insert.attachment);
  }
  return insertAt(value, from, to, token);
}

/** Replaces [from, to) (the typed `@query`) with a token, a space after it unless whitespace follows, and the caret after that space. */
export function replaceWithToken(value: string, from: number, to: number, token: string): Edit {
  const after = value.slice(to);
  const trail = after && /\s/.test(after.charAt(0)) ? "" : " ";
  const skip = after.charAt(0) === " " ? 1 : 0;
  return { value: value.slice(0, from) + token + trail + after, caret: from + token.length + trail.length + skip };
}

/** Removes [from, to), and one of two spaces that would meet. */
export function removeRange(value: string, from: number, to: number): Edit {
  const before = value.slice(0, from);
  const after = value.slice(to);
  const join = before.endsWith(" ") && after.startsWith(" ") ? 1 : 0;
  return { value: before + after.slice(join), caret: from };
}

export interface MentionMatch {
  /** Index of the `@`. */
  start: number;
  query: string;
}

/** The `@query` that ends at the caret, when the caret is collapsed and the `@` starts the text or follows whitespace. */
export function findMention(value: string, selectionStart: number, selectionEnd: number): MentionMatch | undefined {
  if (selectionStart !== selectionEnd) return undefined;
  const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, selectionStart));
  return match ? { start: selectionStart - match[1]!.length - 1, query: match[1]! } : undefined;
}

/** The `/query` when the whole text before a collapsed caret is one slash word. The CLI runs a slash command only at the start of the prompt, so a `/` later in the text opens nothing. */
export function findSlash(value: string, selectionStart: number, selectionEnd: number): string | undefined {
  if (selectionStart !== selectionEnd) return undefined;
  return /^\/([^\s/]*)$/.exec(value.slice(0, selectionStart))?.[1];
}

/** The commands for a query: names that start with it first, then names and descriptions that contain it. */
export function filterCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const needle = query.toLowerCase();
  const rank = ({ name, description }: SlashCommand) => (name.toLowerCase().startsWith(needle) ? 0 : name.toLowerCase().includes(needle) ? 1 : description.toLowerCase().includes(needle) ? 2 : 3);
  return commands.filter((command) => rank(command) < 3).sort((a, b) => rank(a) - rank(b));
}

/** The first case-insensitive occurrence of the query, for the `<mark>` in a list row. */
export function splitMatch(text: string, query: string): { before: string; match: string; after: string } | undefined {
  if (!query) return undefined;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  return at < 0 ? undefined : { before: text.slice(0, at), match: text.slice(at, at + query.length), after: text.slice(at + query.length) };
}

/** The left edge of an upward menu: under its button, but inside the container. */
export function menuLeft(anchorLeft: number, menuWidth: number, containerWidth: number): number {
  return Math.max(0, Math.min(anchorLeft, containerWidth - menuWidth));
}

export interface ModeInfo {
  icon: "sparkle" | "list" | "message";
  description: string;
  hint: string;
}

const MODES: Record<string, ModeInfo> = {
  agent: { icon: "sparkle", description: "Edits files and runs commands", hint: "Agent can edit files and run commands" },
  plan: { icon: "list", description: "Researches, then writes a plan", hint: "Plan reads code and proposes steps first" },
  ask: { icon: "message", description: "Answers without changing files", hint: "Ask is read-only" },
};

export type ModelBrand = "claude" | "cursor" | "deepseek" | "gemini" | "glm" | "grok" | "kimi" | "meta" | "openai";

// The mark of the model itself; OpenAI, Meta and Cursor have none for their models, so those show the company mark. Order matters: "cursor-grok" is a Grok model, so grok comes before cursor.
const BRANDS: Array<[ModelBrand, RegExp]> = [
  ["grok", /\bgrok/],
  ["claude", /\b(claude|opus|sonnet|haiku)/],
  ["openai", /\b(gpt|codex)/],
  ["gemini", /\bgemini/],
  ["deepseek", /\bdeepseek/],
  ["kimi", /\bkimi/],
  ["glm", /\bglm/],
  ["meta", /\bmuse/],
  ["cursor", /^auto\b|\bcomposer/],
];

/** The mark of a model, from its value and name (`composer-2.5[fast=true]`, "Opus 5.5"). A model that no rule knows has none. */
export function modelBrand(value: string, name = ""): ModelBrand | undefined {
  const text = `${value} ${name}`.toLowerCase();
  return BRANDS.find(([, pattern]) => pattern.test(text))?.[0];
}

/** The rows grouped by brand, each group at its first model's place, the CLI order kept inside a group. A model without a brand stays alone. */
export function byBrand<T extends { value: string; name: string }>(rows: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = modelBrand(row.value, row.name) ?? `\0${row.value}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].flat();
}

/** The icon, description and hint of a mode value. Other values have none. */
export function modeInfo(value: string): ModeInfo | undefined {
  return Object.hasOwn(MODES, value) ? MODES[value] : undefined;
}

/** The send menu's rows, in the order that the menu shows them. */
export const DELIVERY_INFO: Record<Delivery, { label: string; description: string }> = {
  steer: { label: "Steer", description: "Wait for the current step to finish, then add this to the task" },
  interrupt: { label: "Interrupt", description: "Stop now and send this as a new message" },
  queue: { label: "Queue", description: "Send this when the agent has finished" },
};

/** The value after `current`, wrapping around. `undefined` when there is nothing to switch to. */
export function nextValue(values: readonly string[], current: string): string | undefined {
  if (values.length < 2) return undefined;
  return values[(values.indexOf(current) + 1) % values.length];
}

export function isMacPlatform(platform: string): boolean {
  return /^(Mac|iPhone|iPad|iPod)/i.test(platform);
}

/** `Cmd/Ctrl+.` and `Cmd/Ctrl+/`: Cmd on macOS, Ctrl elsewhere. Shift does not matter, because `/` needs it on some layouts. */
export function shortcutOf(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, mac: boolean): "cycle-mode" | "toggle-model" | undefined {
  if (event.altKey || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return undefined;
  return event.key === "." ? "cycle-mode" : event.key === "/" ? "toggle-model" : undefined;
}

const PASTE_MIN_LINES = 10;
const PASTE_MIN_CHARS = 1500;
const PASTE_PREVIEW_LINES = 6;

/** A paste with this many lines, or this many characters (one minified line), becomes a chip instead of text in the input box. */
export function isLongPaste(text: string): boolean {
  return text.length >= PASTE_MIN_CHARS || lineCount(text) >= PASTE_MIN_LINES;
}

function lineCount(text: string): number {
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n").length;
}

/** The chip for a long paste. `n` must differ from the `n` of the pastes that are still in the input box. The tooltip shows the first lines. */
const URI_LINE = /^[a-z][a-z0-9+.-]+:\/\//i;
const PATH_LINE = /^(\/|[a-z]:[\\/])/i;

/**
 * The files of a drop from VS Code, as URIs or absolute paths. `read` returns the data of one transfer type, or an empty string. The Explorer, editor tabs and the Open Editors list each fill different types, so the lists are tried first, then the JSON list of resources, then plain text if every line of it is a URI or a path.
 */
export function droppedUris(read: (type: string) => string): string[] {
  const lines = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  for (const type of ["application/vnd.code.uri-list", "text/uri-list"]) {
    const found = lines(read(type));
    if (found.length) return found;
  }
  try {
    const resources: unknown = JSON.parse(read("resourceurls") || "null");
    if (Array.isArray(resources)) {
      const found = resources.filter((item): item is string => typeof item === "string" && item.length > 0);
      if (found.length) return found;
    }
  } catch {
    // Not JSON: fall through to plain text.
  }
  const plain = lines(read("text/plain"));
  return plain.length && plain.every((line) => URI_LINE.test(line) || PATH_LINE.test(line)) ? plain : [];
}

export function pasteAttachment(text: string, n: number): TextAttachment {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const lines = lineCount(text);
  const head = normalized.split("\n").slice(0, PASTE_PREVIEW_LINES).map((line) => (line.length > 100 ? `${line.slice(0, 100)}…` : line));
  return { kind: "text", uri: pasteUri(lines, n), text: normalized, detail: `${head.join("\n")}${lines > PASTE_PREVIEW_LINES ? "\n…" : ""}` };
}

/** The `n` for the next paste chip: one more than the largest `n` of the chips that exist. */
export function nextPasteNumber(chips: readonly Attachment[]): number {
  return nextNumber(chips, isPasteUri);
}

/** A part of the thread that the user selected, as a chip. The agent gets the text as an embedded resource. */
export function quoteAttachment(text: string, from: QuoteSource, n: number): TextAttachment {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
  const lines = lineCount(normalized);
  const head = normalized.split("\n").slice(0, PASTE_PREVIEW_LINES).map((line) => (line.length > 100 ? `${line.slice(0, 100)}…` : line));
  return { kind: "text", uri: quoteUri(from, lines, n), text: normalized, detail: `${head.join("\n")}${lines > PASTE_PREVIEW_LINES ? "\n…" : ""}` };
}

export function nextQuoteNumber(chips: readonly Attachment[]): number {
  return nextNumber(chips, isQuoteUri);
}

function nextNumber(chips: readonly Attachment[], matches: (uri: string) => boolean): number {
  let max = 0;
  for (const chip of chips) {
    if (chip.kind === "text" && matches(chip.uri)) max = Math.max(max, Number(new URL(chip.uri).searchParams.get("n")) || 0);
  }
  return max + 1;
}

/** The name of the agent root folder. */
export function rootName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/** The root chip's tooltip: the path and how beam found it. */
export function rootTip(root: RootInfo | null): string {
  if (!root) return "No folder open";
  const how = root.source === "setting" ? "set in the settings" : root.source === "detected" ? `detected from ${root.marker ?? "the folder layout"}` : "the first workspace folder";
  return `Agent root: ${root.path}\n${how[0]!.toUpperCase()}${how.slice(1)}`;
}
