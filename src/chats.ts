import path from "node:path";
import { planUri, type ChatStatus, type ChatSummary, type ConfigSelect, type Delivery, type FileChangeInfo, type QuestionAnswer, type QuestionInfo, type ReviewSource, type SlashCommand, type TextAttachment, type TodoItem, type ToolInfo } from "./protocol";

export const NEW_CHAT_TITLE = "New chat";
const TITLE_LENGTH = 44;
const LAST_LENGTH = 60;
export function isRunning(status: ChatStatus): boolean {
  return status === "starting" || status === "running";
}

interface Competitor {
  id: string;
  status: ChatStatus;
  options: ConfigSelect[];
  /** `undefined` is the agent root of the window. */
  root?: { path: string };
}

/** The first other chat that edits the same root now, if this chat is about to edit it too. Plan and Ask mode only read; a chat without a mode option yet starts in Agent mode. */
export function blockingChat<T extends Competitor>(chat: T, others: Iterable<T>): T | undefined {
  const writes = (item: Competitor) => !["plan", "ask"].includes(item.options.find((option) => option.id === "mode")?.currentValue ?? "");
  if (!writes(chat)) return undefined;
  for (const other of others) {
    if (other.id !== chat.id && isRunning(other.status) && writes(other) && other.root?.path === chat.root?.path) return other;
  }
  return undefined;
}

/** The first 44 characters of the message, with "…" when it is longer. `undefined` for a message without text. */
export function titleFromMessage(text: string): string | undefined {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  if (!chars.length) return undefined;
  return chars.length > TITLE_LENGTH ? `${chars.slice(0, TITLE_LENGTH).join("")}…` : chars.join("");
}

/** The CLI names a chat after the skills that lead its first message: "Caveman Ponytail" for `/caveman /ponytail hi`. */
export function echoesSkill(title: string, skills: readonly string[]): boolean {
  const lower = title.trim().toLowerCase();
  return skills.some((name) => lower.startsWith(name.toLowerCase().replace(/-/g, " ")));
}

function cut(text: string, max = LAST_LENGTH): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text;
}

/** `prefix + value` in at most `LAST_LENGTH` characters. A path keeps its end, because the file name is the part that matters. */
function fit(prefix: string, value: string, keepEnd = false): string {
  const room = LAST_LENGTH - [...prefix].length;
  const chars = [...value];
  if (chars.length <= room) return prefix + value;
  return keepEnd ? `${prefix}…${chars.slice(chars.length - room + 1).join("")}` : `${prefix}${chars.slice(0, room - 1).join("").trimEnd()}…`;
}

/** The model and its parameters belong to the model, not to the mode. A parameter without a known category counts too, because a new one is more likely a model parameter than a second per-session option. */
export function isModelOption(option: Pick<ConfigSelect, "id" | "category">): boolean {
  return option.id !== "mode" && option.category !== "mode";
}

/** The options that a new chat shows until its own session answers: the model and settings of the newest answer, in Agent mode. */
export function templateOptions(options: ConfigSelect[]): ConfigSelect[] {
  return options.map((option) => (option.id === "mode" && option.values.some((value) => value.value === "agent") ? { ...option, currentValue: "agent" } : option));
}

export interface RestoredOptions {
  options: ConfigSelect[];
  failed: Array<{ id: string; value: string; error: unknown }>;
}

/**
 * Brings the options of a new session to the wanted values. The model goes first, because the CLI replaces the parameter options (effort, fast, ...) when the model changes.
 * The other options come after, each only when the latest response has it and lists the value, so a parameter of the previous model never survives.
 * `apply` sends one `session/set_config_option` and returns the options of the response. A call that fails is skipped.
 */
export async function restoreOptions(
  fresh: ConfigSelect[],
  wanted: ConfigSelect[],
  apply: (id: string, value: string) => Promise<ConfigSelect[]>,
): Promise<RestoredOptions> {
  const ordered = [...wanted.filter((option) => option.id === "model"), ...wanted.filter((option) => option.id !== "model")];
  const failed: RestoredOptions["failed"] = [];
  let options = fresh;
  for (const { id, currentValue } of ordered) {
    const current = options.find((option) => option.id === id);
    if (!current || current.currentValue === currentValue || !current.values.some((value) => value.value === currentValue)) continue;
    try {
      options = await apply(id, currentValue);
    } catch (error) {
      failed.push({ id, value: currentValue, error });
    }
  }
  return { options, failed };
}

function relative(file: string, root: string | undefined): string {
  if (!root) return file;
  const result = path.relative(root, file);
  return result && !result.startsWith("..") && !path.isAbsolute(result) ? result.split(path.sep).join("/") : file;
}

const unquote = (text: string) => text.replace(/`/g, "");

/** What the parent agent does now, from its newest tool call: "Reading src/a.ts", "Editing src/a.ts", "Running pnpm test". */
export function toolStep(tool: Pick<ToolInfo, "title" | "kind" | "command" | "locations">, root?: string): string {
  const file = tool.locations?.[0] ? relative(tool.locations[0], root) : undefined;
  const title = unquote(tool.title).trim();
  switch (tool.kind) {
    case "read":
      return file ? fit("Reading ", file, true) : "Reading a file";
    case "edit":
      return file ? fit("Editing ", file, true) : "Editing a file";
    case "delete":
      return file ? fit("Deleting ", file, true) : "Deleting a file";
    case "move":
      return file ? fit("Moving ", file, true) : "Moving a file";
    case "execute": {
      const command = (tool.command ?? title).split("\n")[0]?.trim();
      return command ? fit("Running ", command) : "Running a command";
    }
    case "search": {
      const pattern = title.includes(" ") ? title.slice(title.indexOf(" ") + 1) : "";
      return pattern ? fit("Searching ", pattern) : "Searching";
    }
    case "fetch":
      return title ? fit("Fetching ", title.replace(/^(fetch|web fetch)\s+/i, "")) : "Fetching a page";
    case "think":
      return "Thinking";
    default:
      return title ? cut(title) : "Working";
  }
}

const APPROVAL_VERBS = /^(delete|edit|read|write|create|fetch|search|run|move|remove|open|apply|update|install|access)\b/i;

/** "Wants to delete a.ts" from the title of a permission request. */
export function wantsTo(title: string | undefined, kind: string | undefined, root?: string): string {
  let text = unquote(title ?? "").trim();
  if (root) text = text.split(root + path.sep).join("");
  if (!text || /asking for permission/i.test(text)) return "Needs your approval";
  if (APPROVAL_VERBS.test(text)) return fit("Wants to ", text.charAt(0).toLowerCase() + text.slice(1));
  if (kind === "execute" && !/^[A-Z]/.test(text)) return fit("Wants to run ", text);
  return fit("Needs approval: ", text);
}

/** The questions of a `cursor/ask_question` request or `ask_user` call, or `undefined` when invalid. `requireIds` stays true for `cursor/ask_question`, whose response returns IDs to the CLI; `ask_user` accepts plain string options and optional IDs. */
export function parseAskQuestion(params: unknown, requireIds = true): { title?: string; questions: QuestionInfo[] } | undefined {
  const request = params as { title?: unknown; questions?: unknown } | null | undefined;
  if (!Array.isArray(request?.questions) || request.questions.length === 0) return undefined;
  const entries = request.questions as Array<Record<string, unknown> | null>;
  const usedIds = new Set(entries.map((entry) => (typeof entry?.id === "string" && entry.id ? entry.id : "")).filter(Boolean));
  let nextId = 0;
  const questions: QuestionInfo[] = [];
  for (const entry of entries) {
    let id = typeof entry?.id === "string" && entry.id ? entry.id : undefined;
    if (!id && !requireIds) {
      while (usedIds.has(`q${nextId}`)) nextId++;
      id = `q${nextId++}`;
      usedIds.add(id);
    }
    const options = Array.isArray(entry?.options)
      ? entry.options.flatMap((option, optionIndex) => {
          if (!requireIds && typeof option === "string" && option.trim()) return [{ id: `o${optionIndex}`, label: option.trim() }];
          const item = option as Record<string, unknown> | null;
          if (typeof item?.id === "string" && item.id) return [{ id: item.id, label: typeof item.label === "string" && item.label ? item.label : item.id }];
          if (!requireIds && typeof item?.label === "string" && item.label.trim()) return [{ id: `o${optionIndex}`, label: item.label.trim() }];
          return [];
        })
      : [];
    if (!id || typeof entry?.prompt !== "string" || !entry.prompt.trim() || options.length === 0) return undefined;
    questions.push({ id, prompt: entry.prompt, options, allowMultiple: entry.allowMultiple === true });
  }
  return { title: typeof request.title === "string" && request.title.trim() ? request.title.trim() : undefined, questions };
}

/** "Asks: Which color?" for the chat's summary while a question waits. */
export function asksAbout(title: string | undefined, questions: QuestionInfo[]): string {
  return fit("Asks: ", title ?? questions[0]?.prompt ?? "a question");
}

/** "Plan: Rate limit the API" for the chat's summary while a plan waits for approval. */
export function plansWhat(name: string | undefined): string {
  return fit("Plan: ", name?.trim() || "ready to build");
}

/** The answers that the CLI accepts: each question has at least one option of its own, and a single-choice question has exactly one. With `typed` (an `ask_user` card, whose answer is a message), a typed text counts as an option. `undefined` when they don't fit the questions. */
export function validAnswers(questions: QuestionInfo[], answers: QuestionAnswer[] | undefined, typed = false): QuestionAnswer[] | undefined {
  if (!answers || answers.length !== questions.length) return undefined;
  const result: QuestionAnswer[] = [];
  for (const question of questions) {
    const answer = answers.find((candidate) => candidate.questionId === question.id);
    const ids = [...new Set(answer?.selectedOptionIds ?? [])];
    const text = typed ? answer?.text?.trim() || undefined : undefined;
    const known = new Set(question.options.map((option) => option.id));
    const count = ids.length + (text ? 1 : 0);
    if (!count || ids.some((id) => !known.has(id)) || (!question.allowMultiple && count > 1)) return undefined;
    result.push({ questionId: question.id, selectedOptionIds: ids, ...(text ? { text } : {}) });
  }
  return result;
}

/** The message that carries the user's answers to an `ask_user` card. `undefined` answers mean the user skipped the questions. */
export function answerText(questions: QuestionInfo[], answers: QuestionAnswer[] | undefined): string {
  if (!answers) return "I skipped your questions. Use your best judgment and continue.";
  const lines = questions.map((question) => {
    const answer = answers.find((entry) => entry.questionId === question.id);
    const chosen = new Set(answer?.selectedOptionIds);
    const labels = question.options.filter((option) => chosen.has(option.id)).map((option) => option.label);
    return `- ${question.prompt} ${[...labels, ...(answer?.text ? [answer.text] : [])].join(", ")}`;
  });
  return `My answers to your questions:\n${lines.join("\n")}`;
}

/** The first line of a reply without its markdown markers, for the line below the tab title. */
export function replyLine(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((entry) => entry.trim())
    .find(Boolean);
  const plain = line
    ?.replace(/^(?:#{1,6}\s+|[-*>]\s+|\d+[.)]\s+)/, "")
    .replace(/(\*\*|__|`)/g, "")
    .trim();
  return plain ? cut(plain) : undefined;
}

/** The line of a chat whose turn ended. */
export function finishedStep(reply: string, stopReason: string | undefined, failed: boolean): string {
  if (failed) return "Stopped by an error";
  if (stopReason === "cancelled") return "Stopped";
  return replyLine(reply) ?? "Done";
}

export interface LastInput {
  status: ChatStatus;
  /** `wantsTo` of the oldest permission request that has no answer. */
  waitingFor?: string;
  runningSubagents: number;
  step?: string;
  outcome?: string;
}

export function describeLast({ status, waitingFor, runningSubagents, step, outcome }: LastInput): string | undefined {
  if (waitingFor) return waitingFor;
  if (isRunning(status)) return runningSubagents > 0 ? `${runningSubagents} ${runningSubagents === 1 ? "subagent" : "subagents"} running` : step;
  return outcome ?? step;
}

/** The changed lines of files that are not reverted. A file that another chat's edit caused (`other` change in `shared`) is not this chat's work, so it does not count. */
export function changedLines(files: FileChangeInfo[], shared: ReadonlySet<string> = new Set()): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const file of files) {
    if (file.reverted || (file.source === "other" && shared.has(file.path))) continue;
    added += file.added ?? 0;
    removed += file.removed ?? 0;
  }
  return { added, removed };
}

type Attention = Pick<ChatSummary, "id" | "waiting" | "unread">;

/** The chats that need a look: waiting for approval, or finished unseen. The active chat does not count while the panel shows it. With a hidden panel, every chat counts. */
function attentionChats<T extends Attention>(chats: T[], active: string, panelVisible: boolean): T[] {
  return chats.filter((chat) => (chat.waiting || chat.unread) && !(panelVisible && chat.id === active));
}

export function attentionCount(chats: Attention[], active: string, panelVisible: boolean): number {
  return attentionChats(chats, active, panelVisible).length;
}

export function attentionTooltip(chats: Attention[], active: string, panelVisible: boolean): string {
  const list = attentionChats(chats, active, panelVisible);
  const waiting = list.filter((chat) => chat.waiting).length;
  const finished = list.length - waiting;
  return [waiting && `${waiting} waiting for approval`, finished && `${finished} finished`].filter(Boolean).join(", ");
}

export type TabState = "idle" | "working" | "waiting" | "done";

/** The editor tab icon state: `waiting` beats `working`, and `done` is an unseen finished turn. */
export function tabState(chat: Pick<ChatSummary, "status" | "waiting" | "unread">): TabState {
  if (chat.waiting) return "waiting";
  if (chat.status !== "idle") return "working";
  return chat.unread ? "done" : "idle";
}

/** The status bar text of the agents that work and wait. `undefined` hides the item. */
export function statusBarText(chats: Array<Pick<ChatSummary, "status" | "waiting">>): string | undefined {
  const working = chats.filter((chat) => isRunning(chat.status) && !chat.waiting).length;
  const waiting = chats.filter((chat) => chat.waiting).length;
  if (!working && !waiting) return undefined;
  const parts = [working && `${working} ${working === 1 ? "agent" : "agents"} working`, waiting && `${waiting} waiting for approval`].filter(Boolean);
  return `${working ? "$(sync~spin)" : "$(bell)"} ${parts.join(" · ")}`;
}

/** The chat that becomes active when `closed` is closed: the one that takes its place, or else the one before. */
export function activeAfterClose(ids: string[], closed: string): string | undefined {
  const rest = ids.filter((id) => id !== closed);
  return rest[Math.min(ids.indexOf(closed), rest.length - 1)];
}

/** Puts a message into the queue. `queue` goes last. `steer` and `interrupt` go before every `queue` message and after the ones that came earlier with the same urgency, so two interrupts keep their order. */
export function enqueue<T extends { delivery: Delivery }>(queue: readonly T[], item: T): T[] {
  if (item.delivery === "queue") return [...queue, item];
  const urgent = queue.filter((other) => other.delivery !== "queue").length;
  return [...queue.slice(0, urgent), item, ...queue.slice(urgent)];
}

/**
 * The text of the newest uninterrupted run of message chunks. A tool call or a thought chunk ends a run, and the next message chunk starts a new one.
 * For a subagent this is its result, for the parent agent the final reply.
 */
export class RunText {
  text = "";
  private open = false;

  message(chunk: string): void {
    if (!this.open) this.text = "";
    this.open = true;
    this.text += chunk;
  }

  interrupt(): void {
    this.open = false;
  }
}

/** The time span of one turn's review. `start` and `end` come from one counter of beam's own, so two events never share a value. `end` is missing while the turn runs. */
export interface ReviewWindow {
  id: string;
  chatId: string;
  start: number;
  end?: number;
  /** Files that an edit tool call of the turn touched, and files that it changed. */
  paths: readonly string[];
}

export function overlaps(a: Pick<ReviewWindow, "start" | "end">, b: Pick<ReviewWindow, "start" | "end">): boolean {
  return a.start < (b.end ?? Infinity) && b.start < (a.end ?? Infinity);
}

/** The files in `changed` that a review of another chat touched while this turn ran. The agents may have overwritten each other's edits there. */
export function sharedWith(mine: ReviewWindow, others: readonly ReviewWindow[], changed: readonly string[]): string[] {
  const touched = new Set<string>();
  for (const other of others) {
    if (other.id === mine.id || other.chatId === mine.chatId || !overlaps(mine, other)) continue;
    for (const file of other.paths) touched.add(file);
  }
  return changed.filter((file) => touched.has(file));
}

/** The to-do list of a `cursor/update_todos` notification, or `undefined` when the params have no list. Items without an ID or a text are dropped. */
export function parseTodos(params: unknown): { todos: TodoItem[]; merge: boolean } | undefined {
  const { todos, merge } = (params ?? {}) as { todos?: unknown; merge?: unknown };
  if (!Array.isArray(todos)) return undefined;
  const items = todos.flatMap((todo): TodoItem[] => {
    const { id, content, status } = (todo ?? {}) as Record<string, unknown>;
    if (typeof content !== "string" || !content || (typeof id !== "string" && typeof id !== "number")) return [];
    return [{ id: String(id), content, status: typeof status === "string" ? status : "pending" }];
  });
  return { todos: items, merge: merge === true };
}

/** The to-do list of an ACP `plan` update. Entries have no ID, and each update holds the full list, so the webview replaces its list (`merge: false`). */
export function planTodos(entries: unknown): TodoItem[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry, index): TodoItem[] => {
    const { content, status } = (entry ?? {}) as Record<string, unknown>;
    return typeof content === "string" && content ? [{ id: `plan-${index}`, content, status: typeof status === "string" ? status : "pending" }] : [];
  });
}

/** The thread line of an ACP `notice` update. An `info` notice has no prefix. */
export function noticeText(severity: string, title: string): string {
  return severity === "warning" ? `Warning: ${title}` : severity === "error" ? `Error: ${title}` : title;
}

/** The thread line when a context compaction ends, or `undefined` while it runs. */
export function compactionNote(status: string, error?: string | null): string | undefined {
  if (status === "completed") return "Context compacted";
  if (status === "failed") return `Context compaction failed${error ? `: ${error}` : ""}`;
  if (status === "cancelled") return "Context compaction cancelled";
  return undefined;
}

/** The items of an `Update TODOs` tool call (`rawInput.todos`), which is all that `session/load` replays of the list. The statuses are `TODO_STATUS_*` there. The input has no `merge` flag. */
export function todosFromToolInput(rawInput: unknown): TodoItem[] | undefined {
  const { _toolName, todos } = (rawInput ?? {}) as { _toolName?: unknown; todos?: unknown };
  if (_toolName !== "updateTodos" || !Array.isArray(todos)) return undefined;
  const items = todos.map((todo) => {
    const status = (todo as { status?: unknown } | null)?.status;
    return typeof status === "string" ? { ...(todo as object), status: status.replace(/^TODO_STATUS_/, "").toLowerCase() } : todo;
  });
  return parseTodos({ todos: items })?.todos;
}

/** The CLI ends a turn with this error when Cursor's backend answers HTTP 429. Other `RetriableError` codes are not retried: nobody has seen them. */
export function isResourceExhausted(message: string): boolean {
  return /\[resource_exhausted\]/i.test(message);
}

/** The wait before each automatic retry after `resource_exhausted`; its length is the number of retries. */
export const RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 45_000];

/** The note that the thread shows during the wait. */
export function retryNote(delayMs: number, attempt: number, total: number): string {
  const seconds = Math.round(delayMs / 1000);
  return `Cursor is rate-limited (resource_exhausted). Retrying in ${seconds} s (${attempt} of ${total}). Stop cancels the retry.`;
}

/** The CLI answers `/copy-request-id` itself, without a turn, so it cannot be pinned. */
const UNPINNABLE = new Set(["copy-request-id"]);

/** The pinnable commands and skills of an `available_commands_update`, sorted by name. Anything else in the list is dropped. */
export function parseCommands(list: unknown): SlashCommand[] {
  if (!Array.isArray(list)) return [];
  const found = new Map<string, SlashCommand>();
  for (const entry of list) {
    const name = typeof entry?.name === "string" ? entry.name.trim().replace(/^\//, "") : "";
    if (!name || /\s/.test(name) || UNPINNABLE.has(name) || found.has(name)) continue;
    found.set(name, { name, description: typeof entry.description === "string" ? entry.description.trim() : "" });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The text that the CLI gets for a message while commands or skills are pinned: `/<a> /<b> <text>`. The CLI finds every skill name in the prompt (`findSkillReferences`), and runs a command only at the start of the whole prompt text.
 * The text stays as it is when nothing is pinned, when the user wrote a slash command themselves, and when the CLI's list is known and no longer has a pinned name (that name is left out).
 */
export function pinnedText(pinned: readonly string[], text: string, commands: readonly SlashCommand[]): string {
  const names = commands.length ? pinned.filter((name) => commands.some((command) => command.name === name)) : pinned;
  if (!names.length || text.trimStart().startsWith("/")) return text;
  const prefix = names.map((name) => `/${name}`).join(" ");
  return text.trim() ? `${prefix} ${text}` : prefix;
}

/** The names of a saved or received pin list: strings without the slash, no duplicates. An older save holds a single name as a string. */
export function cleanNames(value: unknown): string[] {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const names = list.filter((name): name is string => typeof name === "string").map((name) => name.trim().replace(/^\//, "")).filter(Boolean);
  return [...new Set(names)];
}

/** The leading `/<name>` words of a sent message that the CLI lists, and the text after them. The thread shows the names as chips and the text without them. */
export function splitSkills(text: string, commands: readonly SlashCommand[]): { skills: string[]; text: string } {
  const skills: string[] = [];
  let rest = text;
  for (;;) {
    const found = /^\s*\/(\S+)(?:\s+|$)/.exec(rest);
    if (!found || !commands.some((command) => command.name === found[1])) break;
    if (!skills.includes(found[1]!)) skills.push(found[1]!);
    rest = rest.slice(found[0].length);
  }
  return { skills, text: rest };
}

/** The prompt of the Agent mode turn that follows a click on Build. The to-do bar shows only what the agent sends with `TodoWrite`, and the plan file's own to-do list reaches no one, so the prompt asks for the updates. */
export const BUILD_PROMPT = "Implement the plan. Track its to-dos with TodoWrite: mark each item in_progress when you start it and completed right after it is done.";

// The older prompt said "per to-do, one after another", so a replay of an old chat still hides it.
const SUBAGENT_BUILD_START = "Implement the plan with one Task subagent";

/** A build prompt of beam. The thread hides it, live and in a replay: the user clicked Build and needs no echo. The subagent prompt varies with the model, so only its start is compared. */
export function isBuildPrompt(text: string): boolean {
  return text === BUILD_PROMPT || text.startsWith(SUBAGENT_BUILD_START);
}

/** The hidden message that hands a finished Prism review to the chat's agent. The review text is its attachment. */
export const PRISM_PROMPT = "Prism finished reviewing the changes. The findings are attached. Report them to the user by severity. Do not change files unless the user asks.";

/** The thread hides it, live and in a replay, like a build prompt. */
export function isPrismPrompt(text: string): boolean {
  return text === PRISM_PROMPT;
}

/** Hidden steer prompt sent on the first whip of a running turn. The thread hides it, live and in a replay. */
export const WHIP_PROMPT = "Work faster and more concisely. Prioritize finishing the task directly without unnecessary detours.";

export function isWhipPrompt(text: string): boolean {
  return text === WHIP_PROMPT;
}

const SYSTEM_BLOCK = /<(system_notification|task_notification|agent_notification|system_reminder|system-reminder)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
// Synthetic turns can also carry `<timestamp>` and an internal `<user_query>` follow-up instruction, never alone.
const SYSTEM_WRAPPER_BLOCK = /<(timestamp|user_query)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;

/** A CLI-injected system turn (such as a finished background shell) that `session/load` replays as a user message. */
export function isSystemPrompt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("<")) return false;
  const withoutSystem = trimmed.replace(SYSTEM_BLOCK, "");
  if (withoutSystem === trimmed) return false;
  return withoutSystem.replace(SYSTEM_WRAPPER_BLOCK, "").trim() === "";
}

/** The `target` of a `prism_review` call: `uncommitted`, `branch`, or a merge request as `!231`, `231` or its URL. Anything else is no target, so the user picks. A `base` branch (with an optional `head`, else the current branch) wins over `target`; git checks the names later (`resolveCompare`). */
export function parseReviewTarget(value: unknown, base?: unknown, head?: unknown, remote?: unknown): ReviewSource | undefined {
  const against = typeof base === "string" ? base.trim() : "";
  if (against) {
    const own = typeof head === "string" ? head.trim() : "";
    return { kind: "compare", base: against, ...(own ? { head: own } : {}) };
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  const scope = text.toLowerCase();
  if (scope === "uncommitted" || scope === "branch") return { kind: scope };
  const named = typeof remote === "string" && remote.trim() ? { remote: remote.trim() } : {};
  const iid = /^!?(\d+)$/.exec(text)?.[1];
  if (iid) return { kind: "mr", iid: Number(iid), ...named };
  const url = /^https?:\/\/[^/]+\/(.+?)\/-\/merge_requests\/(\d+)/.exec(text);
  return url ? { kind: "mr", iid: Number(url[2]), project: url[1], ...named } : undefined;
}

/**
 * The prompt of a "Build with subagent": one Task subagent implements the whole plan of the attachment, and the parent edits nothing.
 * `model` is a legacy model ID from `executorSlug`, which pins the model and its effort; without it the subagent uses the model of the chat.
 * The parent cannot call `TodoWrite` while its Task runs, so it writes the list first with IDs the subagent knows, and the subagent keeps it live (probe `subagent-todos`; whether it keeps doing so in a long plan is UNVERIFIED).
 */
export function buildSubagentPrompt(model?: string): string {
  return [
    `${SUBAGENT_BUILD_START} for the whole plan.`,
    "First call TodoWrite once, with merge false and the plan's to-dos, all pending, with the ids `1`, `2` and so on, in the order of the plan's To-dos list.",
    "Then call the Task tool once, with `subagent_type` generalPurpose" + (model ? ` and \`model\` \`${model}\`` : "") + ", and wait for it to end.",
    "Put the full plan in the Task prompt, and tell the subagent to track the to-dos with TodoWrite, merge true, with those ids and the same text: it marks each to-do in_progress when it starts it and completed right after it is done.",
    "While the subagent runs, do not call TodoWrite and do not edit files yourself.",
    "When the Task ends, mark each to-do that is done and still open as completed, then report.",
  ].join(" ");
}

/** The plan of a plan card as the attachment that a fresh session implements. The thread shows a chip, so a long plan does not fill a sticky message. */
export function planAttachment(card: { name?: string; overview?: string; plan: string; todos: Array<{ content: string }> }): TextAttachment {
  const name = card.name?.trim() || "Plan";
  const todos = card.todos.map(({ content }, index) => `${index + 1}. ${content}`).join("\n");
  const text = [card.overview, card.plan, todos && `To-dos:\n${todos}`].filter(Boolean).join("\n\n");
  return { kind: "text", uri: planUri(name), text, detail: card.overview || name };
}

/** The note that the Multitask toggle adds after a message. ACP has no Multitask mode and the CLI lists no `/multitask`, so this plain text is all there is. Whether the agent follows it is UNVERIFIED. */
export const MULTITASK_NOTE = "Multitask is on. Split this task into independent parts and run them in parallel with subagents. Do the parts that depend on each other yourself, in order. The subagents share one checkout, so give each its own files.";

/**
 * The message with the Multitask note after it. The text stays as it is when the toggle is off, when the text is blank, and when it starts with a slash: the CLI would read the note as arguments of the command.
 */
export function withMultitask(text: string, on: boolean): string {
  if (!on || !text.trim() || text.trimStart().startsWith("/")) return text;
  return `${text}\n\n${MULTITASK_NOTE}`;
}

/** The note after each message. The CLI hides MCP tools behind a dynamic tool catalog, so the model sees only the name `ask_user`, not its description or the server's instructions. */
export const ASK_NOTE = "To ask the user anything, a yes/no confirmation such as \"Should I apply it?\" included, call the `ask_user` tool of the `beam` MCP server instead of writing the question. The card shows only the questions, so before the call write in your reply what you found, what each option would change and why you ask, and make each question's prompt clear on its own; then end your turn.";

/** Notes that older chats carry, so their replay still drops them. */
const OLD_ASK_NOTES = ["To ask the user anything, a yes/no confirmation such as \"Should I apply it?\" included, call the `ask_user` tool of the `beam` MCP server instead of writing the question, then end your turn."];

/** The message with the ask note after it. Blank text and a text that starts with a slash stay as they are, like `withMultitask`. */
export function withAskNote(text: string): string {
  if (!text.trim() || text.trimStart().startsWith("/")) return text;
  return `${text}\n\n${ASK_NOTE}`;
}

/** The text without a trailing ask note. The thread does not show the note, and a replay of the chat reads the same. */
export function stripAskNote(text: string): string {
  const tail = [ASK_NOTE, ...OLD_ASK_NOTES].map((note) => `\n\n${note}`).find((tail) => text.endsWith(tail));
  return tail ? text.slice(0, -tail.length) : text;
}

/** The note that the first Plan mode message of a run gets after it. The agent has the models that its Task tool allows in its own instructions, and ACP has no way to read them, so the agent lists them (`listedSlugs`) and the plan picker keeps those. */
export const PLAN_MODELS_NOTE = "Before you write the plan, list the model slugs that the `model` parameter of your Task tool allows, from your instructions: one per line, in backticks. Then write the plan.";

/** The message with the plan models note after it. Blank text and a text that starts with a slash stay as they are, like `withMultitask`. */
export function withPlanModels(text: string, on: boolean): string {
  if (!on || !text.trim() || text.trimStart().startsWith("/")) return text;
  return `${text}\n\n${PLAN_MODELS_NOTE}`;
}

/** The text without a trailing plan models note. The thread does not show the note, and a replay of the chat reads the same. */
export function stripPlanModels(text: string): string {
  const tail = `\n\n${PLAN_MODELS_NOTE}`;
  return text.endsWith(tail) ? text.slice(0, -tail.length) : text;
}

/** The text without a trailing Multitask note. The thread shows the note as a chip, and a replay of the chat reads the same. */
export function splitMultitask(text: string): { multitask: boolean; text: string } {
  const tail = `\n\n${MULTITASK_NOTE}`;
  return text.endsWith(tail) ? { multitask: true, text: text.slice(0, -tail.length) } : { multitask: false, text };
}

export interface RecentTail {
  at: number;
  items: unknown[];
}
export type RecentStore = Record<string, RecentTail>;

const RECENT_ITEMS = 12;
export const RECENT_TTL = 48 * 3_600_000;
// shortcut: the 20 newest chats and 2 MB total, raise if a workspace's history cache outgrows it
const RECENT_CHATS = 20;
const RECENT_BYTES = 2_000_000;

/** Recent chat tails read from workspace state, with expired or malformed entries dropped. */
export function parseRecent(raw: unknown, now: number = Date.now()): RecentStore {
  if (!raw || typeof raw !== "object") return {};
  const next: RecentStore = {};
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    const tail = entry as Partial<RecentTail> | null | undefined;
    if (id && typeof tail?.at === "number" && now - tail.at < RECENT_TTL && Array.isArray(tail.items) && tail.items.length) {
      next[id] = { at: tail.at, items: tail.items.slice(-RECENT_ITEMS) };
    }
  }
  return next;
}

/** Updates one session's kept tail, drops expired entries, and trims oldest chats to stay under the chat and byte caps. */
export function putRecent(store: RecentStore, sessionId: string, items: readonly unknown[], now: number = Date.now()): RecentStore {
  if (!sessionId || !items.length) return store;
  const kept: Array<[string, RecentTail]> = [];
  for (const [id, entry] of Object.entries(store)) {
    if (id !== sessionId && now - entry.at < RECENT_TTL && entry.items.length) kept.push([id, entry]);
  }
  const fresh: [string, RecentTail] = [sessionId, { at: now, items: items.slice(-RECENT_ITEMS) }];
  const ordered = [fresh, ...kept.sort(([, a], [, b]) => b.at - a.at)].slice(0, RECENT_CHATS);
  while (ordered.length > 1 && JSON.stringify(Object.fromEntries(ordered)).length > RECENT_BYTES) ordered.pop();
  if (JSON.stringify(Object.fromEntries(ordered)).length > RECENT_BYTES) return Object.fromEntries(kept);
  return Object.fromEntries(ordered);
}

/** The kept tail of a session if it is still within `RECENT_TTL`. */
export function getRecent(store: RecentStore, sessionId: string, now: number = Date.now()): unknown[] | undefined {
  const entry = store[sessionId];
  return entry && entry.items.length && now - entry.at < RECENT_TTL ? entry.items : undefined;
}
