import { DEFAULT_DELIVERY, type Attachment, type ChatMessage, type ChatStatus, type ChatSummary, type ConfigSelect, type ContextUsage, type Delivery, type ErrorAction, type ExecutorCatalog, type FileChangeInfo, type ModelCatalog, type PermissionOption, type PlanOutcome, type PlanTodo, type QuestionAnswer, type QuestionInfo, type QuestionOutcome, type QueuedMessage, type ReviewState, type RootInfo, type Settings, type SlashCommand, type TodoItem, type ToolInfo, type ToWebview } from "../protocol";
import type { SavedChat } from "../open-chats";
import { closedItems } from "./persist-lib";
import { mergeTodos } from "./todos-lib";

export interface SubagentStep {
  id: string;
  tool: ToolInfo;
}

type ItemBody =
  /** `skills` are the commands and skills that beam put in front of the message. The thread shows them as chips, without the slash. */
  | { kind: "user"; text: string; attachments: Attachment[]; skills?: string[]; multitask?: true }
  | { kind: "assistant"; text: string }
  | { kind: "thought"; text: string }
  | { kind: "tool"; id: string; tool: ToolInfo; turn?: string }
  /** `id` is the turn ID. */
  | { kind: "changes"; id: string; files: FileChangeInfo[]; omitted: number; sharedWith: string[] }
  /** `startedAt` and `endedAt` are in ms. A replayed subagent has neither, so its row shows no time. */
  | {
      kind: "subagent";
      id: string;
      name: string;
      task: string;
      state: string;
      toolCallId?: string;
      model?: string;
      startedAt?: number;
      endedAt?: number;
      steps: SubagentStep[];
      result?: string;
      replayed: boolean;
    }
  | { kind: "permission"; id: string; title: string; detail?: string; options: PermissionOption[]; resolved: boolean }
  /** `outcome` is set once the question has its answer; `answers` only for `answered`. */
  | { kind: "question"; id: string; title?: string; questions: QuestionInfo[]; other?: boolean; outcome?: QuestionOutcome; answers?: QuestionAnswer[] }
  /** `outcome` is set once the user pressed Build or Reject, or the turn ended. */
  | { kind: "plan"; id: string; name?: string; overview?: string; plan: string; todos: PlanTodo[]; outcome?: PlanOutcome }
  /** The chat's Prism card. `id` is the review's ID. */
  | { kind: "prism"; id: string; state: ReviewState }
  | { kind: "note"; text: string }
  | { kind: "error"; message: string; actions: ErrorAction[] };

export type Item = ItemBody & { key: number };
export type UserItem = Extract<Item, { kind: "user" }>;
export type ToolItem = Extract<Item, { kind: "tool" }>;
export type SubagentItem = Extract<Item, { kind: "subagent" }>;
export type ActivityItem = Extract<Item, { kind: "thought" | "tool" | "subagent" }>;

export interface ChatState {
  status: ChatStatus;
  options: ConfigSelect[];
  items: Item[];
  nextKey: number;
  /** The context window use of the chat's session. Absent until the extension reads it after a turn or a load. */
  usage?: ContextUsage;
  /** The messages that wait for the end of the turn. */
  queue: QueuedMessage[];
  /** The agent's live to-do list. It stays after the turn, so the checks remain visible; a reload of the chat clears it. */
  todos?: TodoItem[];
  /** The number of leading items that came from a kept tail (`seed`). The `replay` replaces them; a chat that is not `seeded` ignores a replay. */
  seeded?: number;
  /** Counts the replays that replaced a tail, so the thread can keep the user's place when the content above it grows. */
  swapped?: number;
}

export interface AppState {
  /** The extension run that the chats belong to. Empty until the first `chats` message of a panel that restored nothing. */
  instance: string;
  /** What a message sent while a turn runs does, and what Enter does then. */
  delivery: Delivery;
  /** The commands and skills that the CLI offers. Empty until the CLI has sent its list. */
  commands: SlashCommand[];
  /** The names of the pinned commands and skills, which go in front of every message. */
  pinned: string[];
  /** Whether beam adds the Multitask note to every message. */
  multitask: boolean;
  /** The values of the settings screen. */
  settings: Settings;
  /** The parameters of each model, from `cursor/list_available_models`: the effort flyout reads the levels of a model that the chat has not selected. Empty until the CLI answered, and in variants mode. */
  catalog: ModelCatalog;
  /** The effort levels that have a legacy model ID, for the plan card's subagent picker. */
  executors: ExecutorCatalog;
  root: RootInfo | null;
  apiKey: boolean;
  /** The step of each Prism tab, by ID, in tab order. A tab shows while its ID is here; `local-review-close` removes it. Not saved. */
  reviews: Record<string, ReviewState>;
  /** The saved history ID of each finished Prism tab, by review ID. Standalone Prism tabs persist it for VS Code reload. */
  reviewSaved: Record<string, string>;
  /** The ID of the Prism tab in front, or "" while a chat is. */
  reviewFront: string;
  /** Model choices sent directly for standalone Prism tabs (which hold no chat). */
  models: ConfigSelect["values"];
  chats: ChatSummary[];
  active: string;
  byId: Record<string, ChatState>;
  /** An editor tab's chat entry (`record` of the `chats` message), saved so the extension can bring the tab back after a reload. */
  record?: SavedChat;
}

export type Action = ToWebview | { type: "local-switch"; chatId: string } | { type: "local-error"; message: string } | { type: "local-review-close"; reviewId: string } | { type: "local-review-hide" };

const emptyChat: ChatState = { status: "idle", options: [], items: [], nextKey: 1, queue: [] };

export const initialState: AppState = { instance: "", delivery: DEFAULT_DELIVERY, commands: [], pinned: [], multitask: false, settings: { coauthorCommits: false, model: "", agentPath: "", accentColor: "", doodle: true, whip: true }, catalog: {}, executors: {}, root: null, apiKey: false, reviews: {}, reviewSaved: {}, reviewFront: "", models: [], chats: [], active: "", byId: {} };

export function reduce(state: AppState, actions: Action[], now: number = Date.now()): AppState {
  return actions.reduce((current, action) => apply(current, action, now), state);
}

export function chatOf(state: AppState, chatId: string): ChatState {
  return state.byId[chatId] ?? emptyChat;
}

export function activeChat(state: AppState): ChatState {
  return chatOf(state, state.active);
}

export function attentionCount(chats: ChatSummary[], active: string): number {
  return chats.filter((chat) => chat.id !== active && (chat.waiting || chat.unread)).length;
}

export function isBusy(status: ChatStatus): boolean {
  return status !== "idle";
}

function apply(state: AppState, action: Action, now: number): AppState {
  switch (action.type) {
    case "chats": {
      // Chat IDs repeat across runs of the extension, so a transcript from another run (restored from the saved state) belongs to no chat here.
      const stale = state.instance !== "" && state.instance !== action.instance;
      const byId: Record<string, ChatState> = {};
      for (const chat of action.chats) {
        const known = (stale ? undefined : state.byId[chat.id]) ?? emptyChat;
        if (known.status === chat.status) byId[chat.id] = known;
        // A turn that ended while the panel was away sent no `turn-end` to the restored transcript.
        else byId[chat.id] = { ...(chat.status === "idle" ? cancelUnfinishedTools(cancelRunningSubagents(known, now)) : known), status: chat.status };
      }
      return { ...state, instance: action.instance, root: action.root, apiKey: action.apiKey, chats: action.chats, active: action.active, byId, record: action.record, ...(action.models ? { models: action.models } : {}) };
    }
    case "local-switch": {
      const unread = state.chats.some((chat) => chat.id === action.chatId && chat.unread);
      if (state.active === action.chatId && !unread) return state;
      return { ...state, active: action.chatId, chats: unread ? state.chats.map((chat) => (chat.id === action.chatId ? { ...chat, unread: false } : chat)) : state.chats };
    }
    case "delivery":
      return state.delivery === action.delivery ? state : { ...state, delivery: action.delivery };
    case "commands":
      return JSON.stringify(state.commands) === JSON.stringify(action.commands) ? state : { ...state, commands: action.commands };
    case "pinned":
      return state.pinned.join("\n") === action.names.join("\n") ? state : { ...state, pinned: action.names };
    case "multitask":
      return state.multitask === action.on ? state : { ...state, multitask: action.on };
    case "settings":
      return JSON.stringify(state.settings) === JSON.stringify(action.settings) ? state : { ...state, settings: action.settings };
    case "model-catalog":
      return state.catalog === action.catalog ? state : { ...state, catalog: action.catalog };
    case "executors":
      return state.executors === action.executors ? state : { ...state, executors: action.executors };
    case "review": {
      const reviewSaved = { ...state.reviewSaved };
      if (action.savedId) reviewSaved[action.reviewId] = action.savedId;
      else delete reviewSaved[action.reviewId];
      return { ...state, reviews: { ...state.reviews, [action.reviewId]: action.state }, reviewSaved, reviewFront: action.front ? action.reviewId : state.reviewFront };
    }
    case "local-review-close": {
      if (!(action.reviewId in state.reviews)) return state;
      const { [action.reviewId]: _closed, ...reviews } = state.reviews;
      const { [action.reviewId]: _saved, ...reviewSaved } = state.reviewSaved;
      return { ...state, reviews, reviewSaved, reviewFront: state.reviewFront === action.reviewId ? "" : state.reviewFront };
    }
    case "local-review-hide":
      return state.reviewFront ? { ...state, reviewFront: "" } : state;
    case "local-error":
      return updateChat(state, state.active, (chat) => push(chat, { kind: "error", message: action.message, actions: [] }));
    case "alert":
    case "attach":
    case "insert":
    case "file-results":
    case "history":
    case "show-history":
    case "account":
    case "theme":
    case "icon-theme":
      return state;
    default: {
      const { chatId, ...message } = action;
      return updateChat(state, chatId, (chat) => applyChat(chat, message, now));
    }
  }
}

function updateChat(state: AppState, chatId: string, update: (chat: ChatState) => ChatState): AppState {
  const known = state.byId[chatId];
  const chat = update(known ?? emptyChat);
  if (chat === known) return state;
  return { ...state, byId: { ...state.byId, [chatId]: chat } };
}

/** Messages that add thread items below a waiting question card. */
const BELOW_QUESTION = new Set<ChatMessage["type"]>(["chunk", "thought", "tool", "changes", "subagent", "note", "error", "turn-end"]);

/** An open question card stays the last item: the `ask_user` tool answers at once, so the agent writes its reply after the card, and the card belongs under that reply. */
function applyChat(chat: ChatState, message: ChatMessage, now: number): ChatState {
  const last = chat.items.at(-1);
  if (last?.kind !== "question" || last.outcome !== undefined || !BELOW_QUESTION.has(message.type)) return applyOne(chat, message, now);
  const next = applyOne({ ...chat, items: chat.items.slice(0, -1) }, message, now);
  return { ...next, items: [...next.items, last] };
}

function applyOne(chat: ChatState, message: ChatMessage, now: number): ChatState {
  switch (message.type) {
    case "state":
      return { ...chat, status: message.status, options: message.options };
    case "reset":
      return { ...chat, items: [], todos: undefined, seeded: undefined };
    case "todos":
      return { ...chat, todos: mergeTodos(chat.todos, message.todos, message.merge) };
    case "usage":
      return { ...chat, usage: message.usage ?? undefined };
    case "queue":
      return { ...chat, queue: message.items };
    case "user":
      return push(chat, { kind: "user", text: message.text, attachments: message.attachments ?? [], ...(message.skills?.length ? { skills: message.skills } : {}), ...(message.multitask ? { multitask: true as const } : {}) });
    case "user-attachment": {
      const last = chat.items.at(-1);
      if (last?.kind !== "user") return push(chat, { kind: "user", text: "", attachments: [message.attachment] });
      return { ...chat, items: [...chat.items.slice(0, -1), { ...last, attachments: [...last.attachments, message.attachment] }] };
    }
    case "chunk":
      return appendText(chat, "assistant", message.text);
    case "thought":
      return appendText(chat, "thought", message.text);
    case "tool": {
      const { type, id, turn, ...tool } = message;
      return upsert(chat, id, { kind: "tool", id, tool, turn });
    }
    case "changes":
      return upsert(chat, message.turn, { kind: "changes", id: message.turn, files: message.files, omitted: message.omitted ?? 0, sharedWith: message.sharedWith ?? [] });
    case "subagent":
      return applySubagent(chat, message, now);
    case "subagent-step": {
      const { id: stepId, ...tool } = message.tool;
      return updateSubagent(chat, message.id, (subagent) => {
        const index = subagent.steps.findIndex((step) => step.id === stepId);
        const steps = [...subagent.steps];
        if (index === -1) steps.push({ id: stepId, tool });
        else steps[index] = { id: stepId, tool };
        return { ...subagent, steps };
      });
    }
    case "subagent-result":
      return updateSubagent(chat, message.id, (subagent) => ({ ...subagent, result: message.text }));
    case "permission": {
      const { type, ...permission } = message;
      return pushCard(chat, { kind: "permission", ...permission, resolved: false });
    }
    case "question": {
      const { type, ...question } = message;
      return pushCard(chat, { kind: "question", ...question });
    }
    case "question-resolved":
      return {
        ...chat,
        items: chat.items.map((item) => (item.kind === "question" && item.id === message.id ? { ...item, outcome: message.outcome, answers: message.answers } : item)),
      };
    case "plan": {
      const { type, ...plan } = message;
      return pushCard(chat, { kind: "plan", ...plan });
    }
    case "plan-resolved":
      return {
        ...chat,
        items: chat.items.map((item) => (item.kind === "plan" && item.id === message.id ? { ...item, outcome: message.outcome } : item)),
      };
    case "prism":
      return pushCard(chat, { kind: "prism", id: message.reviewId, state: message.state });
    case "prism-closed":
      return { ...chat, items: chat.items.filter((item) => item.kind !== "prism" || item.id !== message.reviewId) };
    case "permission-resolved":
      return {
        ...chat,
        items: chat.items.map((item) => (item.kind === "permission" && item.id === message.id ? { ...item, resolved: true } : item)),
      };
    case "turn-end": {
      // A turn that ran proves the sign-in works, so an earlier sign-in error is stale.
      const cancelled = cancelUnfinishedTools(cancelRunningSubagents(dropSignInErrors(chat), now));
      return message.stopReason === "end_turn" || message.steered ? cancelled : push(cancelled, { kind: "note", text: `Stopped: ${message.stopReason}` });
    }
    case "signed-in":
      return dropSignInErrors(chat);
    case "note":
      return push(chat, { kind: "note", text: message.text });
    case "seed": {
      if (chat.items.length) return chat;
      const items = closedItems(message.items);
      // Keys count from 1 in a whole chat, so a first key above 1 means that older items were cut.
      const cut: Item[] = (items[0]?.key ?? 1) > 1 ? [{ kind: "note", text: "Loading conversation…", key: 0 }] : [];
      const nextKey = items.reduce((max, item) => Math.max(max, item.key), 0) + 1;
      return cancelUnfinishedTools(cancelRunningSubagents({ ...chat, items: [...cut, ...items], nextKey, seeded: cut.length + items.length }, now));
    }
    case "replay": {
      if (chat.seeded === undefined) return chat;
      // What came after the tail, such as a message sent during the load, goes below the replay.
      const rest = chat.items.slice(chat.seeded);
      let next = message.messages.reduce<ChatState>((current, each) => applyChat(current, each, now), { ...chat, items: [], nextKey: 1, todos: undefined, seeded: undefined });
      for (const { key: _key, ...item } of rest) next = push(next, item as ItemBody);
      return { ...next, swapped: (chat.swapped ?? 0) + 1 };
    }
    case "error":
      return push(chat, { kind: "error", message: message.message, actions: message.actions ?? [] });
  }
}

function dropSignInErrors(chat: ChatState): ChatState {
  const stale = (item: Item) => item.kind === "error" && item.actions.includes("sign-in");
  return chat.items.some(stale) ? { ...chat, items: chat.items.filter((item) => !stale(item)) } : chat;
}

function applySubagent(chat: ChatState, message: Extract<ChatMessage, { type: "subagent" }>, now: number): ChatState {
  const { type, replayed = false, ...info } = message;
  const index = chat.items.findIndex((item) => item.kind === "subagent" && item.id === info.id);
  const existing = chat.items[index];
  if (existing?.kind !== "subagent") {
    const times = replayed ? {} : info.state === "running" ? { startedAt: now } : { startedAt: now, endedAt: now };
    return push(chat, { kind: "subagent", ...info, ...times, steps: [], replayed });
  }
  const ended = existing.endedAt === undefined && !existing.replayed && info.state !== "running";
  return replaceAt(chat, index, { ...existing, state: info.state, ...(ended ? { endedAt: now } : {}) });
}

function updateSubagent(chat: ChatState, id: string, update: (subagent: SubagentItem) => SubagentItem): ChatState {
  const index = chat.items.findIndex((item) => item.kind === "subagent" && item.id === id);
  const subagent = chat.items[index];
  if (subagent?.kind !== "subagent") return chat;
  return replaceAt(chat, index, update(subagent));
}

/** A cancelled turn never sends the state update of its subagents. */
function cancelRunningSubagents(chat: ChatState, now: number): ChatState {
  if (!chat.items.some((item) => item.kind === "subagent" && item.state === "running")) return chat;
  return {
    ...chat,
    items: chat.items.map((item) => {
      if (item.kind !== "subagent" || item.state !== "running") return item;
      return { ...item, state: "cancelled", ...(item.replayed ? {} : { endedAt: now }) };
    }),
  };
}

const UNFINISHED = new Set(["pending", "in_progress"]);

/** A turn that stops early, or whose subagent was cancelled, leaves tool calls at `pending` or `in_progress` for good. After the turn ends nothing runs them, so they become `cancelled` and stop spinning. */
function cancelUnfinishedTools(chat: ChatState): ChatState {
  const open = (tool: ToolInfo) => UNFINISHED.has(tool.status);
  const hasOpen = (item: Item) => (item.kind === "tool" && open(item.tool)) || (item.kind === "subagent" && item.steps.some((step) => open(step.tool)));
  if (!chat.items.some(hasOpen)) return chat;
  const cancel = (tool: ToolInfo): ToolInfo => (open(tool) ? { ...tool, status: "cancelled" } : tool);
  return {
    ...chat,
    items: chat.items.map((item) => {
      if (item.kind === "tool") return open(item.tool) ? { ...item, tool: cancel(item.tool) } : item;
      if (item.kind === "subagent") return item.steps.some((step) => open(step.tool)) ? { ...item, steps: item.steps.map((step) => ({ ...step, tool: cancel(step.tool) })) } : item;
      return item;
    }),
  };
}

function replaceAt(chat: ChatState, index: number, item: Item): ChatState {
  const items = [...chat.items];
  items[index] = item;
  return { ...chat, items };
}

function push(chat: ChatState, item: ItemBody): ChatState {
  return { ...chat, items: [...chat.items, { ...item, key: chat.nextKey }], nextKey: chat.nextKey + 1 };
}

/** A card that the extension sends again after a reload replaces the closed copy that the saved transcript has, in the same place. */
function pushCard(chat: ChatState, item: Extract<ItemBody, { kind: "permission" | "question" | "plan" | "prism" }>): ChatState {
  const index = chat.items.findIndex((existing) => existing.kind === item.kind && existing.id === item.id);
  if (index === -1) return push(chat, item);
  return replaceAt(chat, index, { ...item, key: chat.items[index]!.key });
}

/** Text continues the last item when it has the same kind; any other item in between starts a new one. */
function appendText(chat: ChatState, kind: "assistant" | "thought", text: string): ChatState {
  const last = chat.items.at(-1);
  if (last?.kind !== kind) return push(chat, { kind, text });
  return { ...chat, items: [...chat.items.slice(0, -1), { ...last, text: last.text + text }] };
}

/** Tool calls and changes cards keep their place in the chat when an update arrives. */
function upsert(chat: ChatState, id: string, item: Extract<ItemBody, { kind: "tool" | "changes" }>): ChatState {
  const index = chat.items.findIndex((existing) => existing.kind === item.kind && "id" in existing && existing.id === id);
  if (index === -1) return push(chat, item);
  return replaceAt(chat, index, { ...item, key: chat.items[index]!.key });
}

export type ActivitySubRow =
  | { kind: "item"; item: Exclude<ActivityItem, SubagentItem> }
  /** Consecutive subagents of one activity group; one item is a group too. */
  | { kind: "subagents"; key: number; items: SubagentItem[] }
  /** Consecutive `read` and `search` tool calls inside one activity group. */
  | { kind: "explore"; key: number; items: ToolItem[] };

export type Row =
  | { kind: "item"; item: Item }
  /** Consecutive thoughts, tool calls and subagents of one turn, collapsed into one expandable row. */
  | { kind: "activity"; key: number; items: ActivityItem[] };

export interface Turn {
  key: number;
  user?: UserItem;
  rows: Row[];
}

const exploreKinds = new Set(["read", "search"]);

function isActivity(item: Item): item is ActivityItem {
  return item.kind === "thought" || item.kind === "tool" || item.kind === "subagent";
}

/** A turn starts at a user item. The parent's `Task` tool call of a subagent is dropped, because the subagent's row shows it, whichever of the two arrived first. */
export function toTurns(items: Item[]): Turn[] {
  const taskCalls = new Set<string>();
  for (const item of items) if (item.kind === "subagent" && item.toolCallId) taskCalls.add(item.toolCallId);
  const turns: Turn[] = [];
  let turn: Turn | undefined;
  for (const item of items) {
    if (item.kind === "tool" && taskCalls.has(item.id)) continue;
    if (item.kind === "user") {
      turn = { key: item.key, user: item, rows: [] };
      turns.push(turn);
      continue;
    }
    if (!turn) {
      turn = { key: item.key, rows: [] };
      turns.push(turn);
    }
    addRow(turn.rows, item);
  }
  return turns;
}

function addRow(rows: Row[], item: Item): void {
  const last = rows.at(-1);
  if (isActivity(item)) {
    if (last?.kind === "activity") last.items.push(item);
    else rows.push({ kind: "activity", key: item.key, items: [item] });
  } else {
    rows.push({ kind: "item", item });
  }
}

/** Groups consecutive subagents and consecutive read/search calls inside an expanded activity group. */
export function groupActivityItems(items: readonly ActivityItem[]): ActivitySubRow[] {
  const rows: ActivitySubRow[] = [];
  for (const item of items) {
    const last = rows.at(-1);
    if (item.kind === "subagent") {
      if (last?.kind === "subagents") last.items.push(item);
      else rows.push({ kind: "subagents", key: item.key, items: [item] });
    } else if (item.kind === "tool" && exploreKinds.has(item.tool.kind)) {
      if (last?.kind === "explore") last.items.push(item);
      else rows.push({ kind: "explore", key: item.key, items: [item] });
    } else {
      rows.push({ kind: "item", item });
    }
  }
  return rows;
}
