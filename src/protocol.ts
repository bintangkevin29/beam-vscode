import type { SavedChat } from "./open-chats";

/** `loading` means the CLI is replaying an earlier chat with `session/load`. */
export type ChatStatus = "idle" | "starting" | "running" | "loading";

/** The most chats (tabs) that the panel keeps open. Opening one more is refused with a message. */
export const MAX_CHATS = 8;

/** The value of `beam.accentColor`: `#rrggbb`. Empty means the default accent. */
export const ACCENT_RE = /^#[0-9a-f]{6}$/i;

/**
 * What a message that the user sends while the agent works does. ACP has no way to put text into a running turn, so beam builds all three:
 * `queue` sends it when the turn ends, `interrupt` stops the turn and sends it, `steer` stops the turn and sends it as a correction that tells the agent to carry on with its task.
 */
export type Delivery = "steer" | "interrupt" | "queue";
export const DELIVERIES: readonly Delivery[] = ["steer", "interrupt", "queue"];
/** The choice until the user picks another one. */
export const DEFAULT_DELIVERY: Delivery = "queue";

export function isDelivery(value: unknown): value is Delivery {
  return typeof value === "string" && (DELIVERIES as readonly string[]).includes(value);
}

/** A slash command or skill that the CLI lists in `available_commands_update`. `name` has no leading slash. */
export interface SlashCommand {
  name: string;
  description: string;
}

/** A message that waits for the end of the running turn. */
export interface QueuedMessage {
  id: number;
  text: string;
  /** `queue` waits behind the turn; the others go first, as soon as the turn has stopped. */
  delivery: Delivery;
}

/** What the tab strip, the "All agents" overview and the badges show about one chat. The extension owns it, so it is right while the panel is hidden. */
export interface ChatSummary {
  /** Names the tab for as long as it is open. It is not the CLI's session ID, because a new tab has no session until its first message. */
  id: string;
  /** "New chat" until the CLI names the chat or the user sends a first message. */
  title: string;
  status: ChatStatus;
  /** A permission prompt of this chat has no answer yet. */
  waiting: boolean;
  /** A turn ended while another tab was active, and nobody has looked at this tab since. Switching to the tab clears it. */
  unread: boolean;
  /** The parent agent's latest step in a few words, for example "Running pnpm test", "Wants to delete a.ts" or "2 subagents running". */
  last?: string;
  /** Changed lines of the newest turn that changed files. */
  added: number;
  removed: number;
  /** The CLI's session ID when the chat has one. History uses it to mark chats that are open and to switch to their tab. */
  sessionId?: string;
}

/** One row of the context breakdown. `id` is the CLI's own ID (`system_prompt`, `tools`, `rules`, `skills`, `mcp`, `subagents`, `summarized_conversation`, `conversation`); a newer CLI can add others. The tokens are the CLI's estimate. */
export interface ContextCategory {
  id: string;
  label: string;
  tokens: number;
}

/** How full a chat's context window is, from the CLI's session store. `max` is the window size of the chat's model. */
export interface ContextUsage {
  used: number;
  max: number;
  categories: ContextCategory[];
}

/** An earlier chat of the agent root, or a finished Prism review (`review`), as the history popover lists it. */
export interface HistoryEntry {
  /** For a review: the ID of the saved review. */
  sessionId: string;
  /** A finished Prism review. `title` is its subject, and a click opens it in a new Prism tab. */
  review?: boolean;
  /** The CLI names a chat during its first prompt. The naming can fail. */
  title?: string;
  /** ISO time of the chat's last change. */
  updatedAt?: string;
  /** The chat of the active tab. */
  current: boolean;
  /** The ID of the tab that has this chat, or of the Prism tab of a review that still runs. */
  open?: string;
}

/** The values of the settings screen. They live in the VS Code settings, so the Settings UI and the screen show the same ones. */
export interface Settings {
  /** `beam.coauthor.commits`. Off removes Cursor's `Co-authored-by` trailer from the agent's commits. */
  coauthorCommits: boolean;
  /** `beam.model`. Empty means the model that the CLI saved. */
  model: string;
  /** `beam.agentPath`. */
  agentPath: string;
  /** `beam.accentColor`. Empty means beam's default accent. */
  accentColor: string;
  /** `beam.doodle`. Shows the wandering doodle companion above the input box. */
  doodle: boolean;
  /** `beam.whip`. Shows the whip handle next to the input box on wide panels. */
  whip: boolean;
}

/** The user of the CLI's saved login, from `agent status`. A field the CLI doesn't send is missing. */
export interface Account {
  email?: string;
  name?: string;
  team?: string;
}

export interface RootInfo {
  path: string;
  source: "setting" | "detected" | "workspace-folder";
  marker?: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

/** What one edit tool call changed in its file, for the inline diff of its card. The counts and the patch are missing when beam cannot compare the contents (binary or very large files, no copy of the file from before the turn), and the patch is missing when the edit changed nothing. */
export interface EditChangeInfo {
  added?: number;
  removed?: number;
  /** Unified diff hunks without file headers, like `FileChangeInfo.patch`. */
  patch?: string;
}

export interface ToolInfo {
  title: string;
  kind: string;
  status: string;
  /** Set on a completed edit, delete or move of a live turn, a moment after the CLI reports that it completed. */
  edit?: EditChangeInfo;
  detail?: string;
  /** Shell command of an `execute` tool call. */
  command?: string;
  /** stdout and stderr of a shell command, cut to the last part when long. */
  output?: string;
  /** A shell command that the agent left running in the background: its status from the CLI's terminal file. The tool call itself is `completed` by then. */
  background?: "running" | "succeeded" | "failed" | "aborted";
  /** Absolute paths. */
  locations?: string[];
}

/** The parameters of each model, from `cursor/list_available_models`, by the model's value in the `model` option. Empty until the CLI answered, and in variants mode. */
export type ModelCatalog = Record<string, ConfigSelect[]>;

/**
 * The legacy model ID of each model that the Task tool accepts, by the model's value. A model without one is left out.
 * The Task tool takes only a `model` string, and the probe of 2026-10-27 showed it accepts one model at the parameters that the CLI saved for it and nothing else: a plain name, another effort level and another fast setting all fail with "Invalid model selection". So a subagent cannot get an effort other than the model's saved one.
 */
export type ExecutorCatalog = Record<string, string>;

/**
 * A `select` session config option from the CLI, such as the mode or the model.
 * With `clientCapabilities._meta.parameterizedModelPicker`, the CLI adds one option for each parameter of the selected model that has two or more values.
 * `category` is `mode`, `model`, `model_config` (for example `context`, `fast`, `optimize_for`) or `thought_level` (the effort level; its ID is `effort`, `reasoning` or `reasoning_effort`, depending on the model). It is missing in options of other kinds.
 */
export interface ConfigSelect {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  values: Array<{ value: string; name: string }>;
}

export interface PlanTodo {
  content: string;
  status: string;
}

/** An item of the agent's live to-do list (`cursor/update_todos`). `status` is `pending`, `in_progress` or `completed`; other values are kept as they come. */
export interface TodoItem extends PlanTodo {
  id: string;
}

/** One question of the agent's `cursor/ask_question` request. */
export interface QuestionInfo {
  id: string;
  prompt: string;
  options: Array<{ id: string; label: string }>;
  allowMultiple: boolean;
}

/** The chosen option IDs of one question, and the user's own typed answer (`ask_user` cards only). */
export interface QuestionAnswer {
  questionId: string;
  selectedOptionIds: string[];
  text?: string;
}

/** `answered` carries the answers; `skipped` is the user's Skip button; `cancelled` is a stopped turn or a closed chat. */
export type QuestionOutcome = "answered" | "skipped" | "cancelled";

/** `accepted` is the Build button, `rejected` the Reject button; `cancelled` is a stopped turn or a closed chat. */
export type PlanOutcome = "accepted" | "rejected" | "cancelled";

/** A file that changed during a turn. */
export interface FileChangeInfo {
  /** Absolute path. */
  path: string;
  /** `edit`: an edit tool call of the agent touched the file. `other`: no edit tool call did, so a shell command, the user or another program changed it. */
  source: "edit" | "other";
  status: "added" | "modified" | "deleted";
  /** Line counts. Missing for binary files, very large changes and files that beam has no copy of. */
  added?: number;
  removed?: number;
  /** False when beam has no copy of the file from before the turn, so it can show no diff and revert nothing. */
  revertible: boolean;
  reverted: boolean;
  /** The net change of the turn as unified diff hunks without file headers, for the inline diff of an edit card. Only for files that an edit tool call touched. Missing for binary files, files without a copy from before the turn and very large changes. */
  patch?: string;
}

/** A file, folder, image or text from VS Code that the user adds to a message. */
export type Attachment = FileAttachment | ImageAttachment | TextAttachment;

export interface FileAttachment {
  kind: "file";
  /** Absolute path. */
  path: string;
  folder: boolean;
}

/** A pasted or dropped image, or an image of a replayed message. */
export interface ImageAttachment {
  kind: "image";
  name: string;
  mimeType: string;
  /** Base64. */
  data: string;
}

/** Text from VS Code that goes to the CLI as an embedded resource: an editor selection, the problems, the output of a terminal command, the git diff or a long paste. */
export interface TextAttachment {
  kind: "text";
  /** The agent sees the URI above the text. A selection has its file's URI with a `#L<start>-L<end>` fragment, the others `PROBLEMS_URI`, `DIFF_URI` or a `terminalUri`. A newer attachment with the same URI replaces the older one. */
  uri: string;
  /** Empty in a replayed message. */
  text: string;
  /** The chip's tooltip. */
  detail?: string;
}

/** The text attachments that the `@` list offers. */
export type ContextSource = "problems" | "terminal" | "diff";

/** An `@` list entry for a text attachment. `uri` is the URI of the attachment that a pick adds. `id` names the command of a `terminal` entry. */
export interface ContextOption {
  source: ContextSource;
  uri: string;
  detail?: string;
  id?: number;
}

export const PROBLEMS_URI = "beam:problems";
export const DIFF_URI = "beam:diff";
export const REVIEW_URI = "beam:review";

export function terminalUri(command: string): string {
  return `beam:terminal?command=${encodeURIComponent(command)}`;
}

/** Long text that the user pasted into the input box. `n` keeps the URIs of several pastes apart, because a newer attachment with the same URI replaces the older one. */
export function pasteUri(lines: number, n: number): string {
  return `beam:paste?lines=${lines}&n=${n}`;
}

export function isPasteUri(uri: string): boolean {
  return uri.startsWith("beam:paste?");
}

/** The plan that a fresh session implements. */
export function planUri(name: string): string {
  return `beam:plan?name=${encodeURIComponent(name)}`;
}

export function isPlanUri(uri: string): boolean {
  return uri.startsWith("beam:plan?");
}

/** What a selected part of the thread came from. `chat` is a selection that spans several kinds. */
export type QuoteSource = "reply" | "code" | "tool" | "message" | "thought" | "chat";

const QUOTE_LABELS: Record<QuoteSource, string> = { reply: "Reply", code: "Code", tool: "Tool output", message: "Message", thought: "Thought", chat: "Chat" };

/** Text that the user selected in the thread and added to a message. `n` keeps several quotes apart. */
export function quoteUri(from: QuoteSource, lines: number, n: number): string {
  return `beam:quote?from=${from}&lines=${lines}&n=${n}`;
}

export function isQuoteUri(uri: string): boolean {
  return uri.startsWith("beam:quote?");
}

/** The chip label comes from the URI, so a replayed message shows the same chip. */
export function textLabel(uri: string): string {
  if (uri === PROBLEMS_URI) return "Problems";
  if (uri === DIFF_URI) return "Git diff";
  if (uri === REVIEW_URI) return "Code review";
  try {
    const url = new URL(uri);
    if (isQuoteUri(uri)) {
      const from = url.searchParams.get("from") as QuoteSource | null;
      const lines = Number(url.searchParams.get("lines"));
      const label = (from && QUOTE_LABELS[from]) || "Chat";
      return lines > 0 ? `${label} · ${lines} ${lines === 1 ? "line" : "lines"}` : label;
    }
    if (isPasteUri(uri)) {
      const lines = Number(url.searchParams.get("lines"));
      return lines > 0 ? `Pasted text · ${lines} ${lines === 1 ? "line" : "lines"}` : "Pasted text";
    }
    if (isPlanUri(uri)) return `Plan: ${url.searchParams.get("name") ?? ""}`;
    if (url.protocol === "beam:" && url.pathname === "terminal") return `Terminal: ${url.searchParams.get("command") ?? ""}`;
    const name = decodeURIComponent(url.pathname.split("/").pop() ?? "") || uri;
    const lines = /^#L(\d+)(?:-L(\d+))?$/.exec(url.hash);
    return lines ? `${name}:${lines[1]}${lines[2] ? `-${lines[2]}` : ""}` : name;
  } catch {
    return uri;
  }
}

export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_DROP_BYTES = 25 * 1024 * 1024;

/** A button on an error item. It posts the `ToExtension` message of the same type. */
export type ErrorAction = "sign-in" | "set-api-key" | "clear-api-key";

/** A VS Code color theme in the JSON format that Shiki loads, with `include` already resolved. */
export interface ThemeData {
  name: string;
  type: "light" | "dark";
  colors: Record<string, string>;
  tokenColors: unknown[];
}

/** One icon of the user's file icon theme: an image (`uri`) or a glyph (`char` of `font`, `scale` times the box). */
export interface IconDef {
  uri?: string;
  char?: string;
  font?: string;
  scale?: number;
  color?: string;
}

/** The user's file icon theme, flattened for the current color theme kind. Language IDs are already turned into extensions and names. */
export interface IconThemeData {
  fonts: { id: string; uri: string }[];
  icons: Record<string, IconDef>;
  /** The images are masks with the text color (the theme's `usesCurrentColor`). */
  currentColor: boolean;
  file?: string;
  folder?: string;
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
}

export type ReviewSeverity = "high" | "medium" | "low";
export type ReviewKind = "defect" | "test" | "documentation" | "maintainability";

export interface ReviewFinding {
  id: string;
  /** Relative to the folder that the reviewer worked in. */
  file: string;
  startLine: number;
  endLine: number;
  severity: ReviewSeverity;
  kind: ReviewKind;
  title: string;
  detail: string;
  /** 0 to 1, as the reviewer rated it. */
  confidence: number;
  /** Set by the verify step. A finding with no verdict was not checked. */
  verdict?: "confirmed" | "uncertain";
  reason?: string;
}

export interface ReviewResult {
  /** `block`: a confirmed high finding. `fix`: a high or medium one. `merge`: nothing above low. */
  advice: "merge" | "fix" | "block";
  findings: ReviewFinding[];
  /** Findings that the verify step rejected or marked as repeats. */
  dropped: Array<{ id: string; title: string; reason: string }>;
  /** What was reviewed, for the heading. */
  subject: string;
}

export interface MergeRequestInfo {
  iid: number;
  title: string;
  author: string;
  source: string;
  target: string;
  draft: boolean;
  /** ISO time. */
  updated: string;
}

/** `prepare` fetches a merge request and checks it out; local changes skip it. */
export type ReviewStep = "prepare" | "review" | "verify";

/** Each role has its own model. The verifier's session is new, so it can differ from the reviewer's. */
export type ReviewRole = "reviewer" | "verifier";

/** A model and its parameters (effort, fast, ...) by option ID. */
export interface ReviewModel {
  model: string;
  values: Record<string, string>;
}

/** `project`: the `group/project` of a merge request URL that the agent passed; it picks the remote of that project, and the review stops when no remote is. `remote`: the git remote to read the request from; without it, the only remote, else the user's saved pick, else the review stops and asks. `compare`: the changes of `head` since it left `base` (the merge base, like a merge request); a missing `head` is the current branch, with the working tree. */
export type ReviewSource = { kind: "uncommitted" } | { kind: "branch" } | { kind: "mr"; iid: number; project?: string; remote?: string } | { kind: "compare"; base: string; head?: string };

/** The review wizard: pick what to review, wait, read the findings. */
export type ReviewState =
  | {
      phase: "pick";
      /** The detail of each local scope, e.g. "3 files changed". A missing scope has no changes. */
      local: { uncommitted?: string; branch?: { upstream: string; detail: string } };
      /** `null`: the agent root has no remote that beam can read, or several and the user has not picked one (`remotes`). `requests` is missing while the list loads. */
      gitlab: { host: string; project: string; remote: string; token: boolean; requests?: MergeRequestInfo[]; error?: string } | null;
      /** The names of the readable remotes, when there are several, so the user picks one. */
      remotes?: string[];
      /** The branches of the agent root for the compare tab. `base` is the default branch to compare against. Missing without git or branches. */
      branches?: { current: string; list: string[]; base?: string };
      /** The pick of each role. A tab keeps it for the workspace, apart from the model that the chats remember; a chat's card starts at the chat's model and keeps nothing. A role with none uses the CLI's model. */
      models: Partial<Record<ReviewRole, ReviewModel>>;
      /** What to review is known (the changes bar, or the agent named it), so the step shows only the models. */
      source?: ReviewSource;
      /** Why the last run failed. */
      error?: string;
      /** The screen is up, git has not answered yet: `local` and `gitlab` are placeholders. */
      loading?: boolean;
    }
  /** `checkout`: the run starts with a worktree of a merge request, so the `prepare` step exists. `activity`: what the agent does now ("Reading src/a.ts"); a new step clears it. */
  /** `facts`: label and value rows under the subject ("Reviewing", "Against", "Changes"); missing until the source is known. */
  | { phase: "running"; subject: string; step: ReviewStep; started: number; checkout: boolean; activity?: string; facts?: Array<[string, string]> }
  | { phase: "done"; result: ReviewResult };

/** Messages from the webview. `chatId` names the chat (tab) that the message acts on. */
export type ToExtension =
  /** Brings a Prism tab to the front. It shows a running or finished review as it is, unless `fresh` asks for the pick step. Without `reviewId` it opens a new Prism tab. */
  | { type: "review-open"; reviewId?: string; fresh?: boolean; /** The ID of a saved review (a history entry): it opens in a Prism tab, an open one comes to the front. */ saved?: string }
  | { type: "review-start"; reviewId: string; source: ReviewSource }
  /** Picks the model of a role, with one parameter (the effort level) when the flyout was used. An empty `model` removes the pick. */
  | { type: "review-model"; reviewId: string; role: ReviewRole; model: string; level?: { id: string; value: string } }
  /** Picks the remote whose merge requests the GitLab tab lists. The workspace keeps it. */
  | { type: "review-remote"; reviewId: string; remote: string }
  /** Stops a running review. */
  | { type: "review-cancel"; reviewId: string }
  /** The Prism tab left the front. A review that runs goes on, and the extension tells the user when it ends. */
  | { type: "review-close"; reviewId: string }
  /** The Prism tab closed, or a chat's card was dismissed or cancelled: its review stops and is forgotten, and a card leaves the thread. */
  | { type: "review-dispose"; reviewId: string }
  /** Puts the findings into the active chat's input box as a text attachment. */
  | { type: "review-send"; reviewId: string }
  /** The changes bar's button: shows a Prism card in the chat's thread that reviews the diff, so it asks only for the models. The card's own messages are the `review-*` ones with its `reviewId`. */
  | { type: "prism-open"; chatId: string }
  | { type: "set-gitlab-token" }
  | { type: "clear-gitlab-token" }
  /** `instance` and `have` come from the webview's saved state: the extension run that it belongs to, and the chats for which it kept a transcript. */
  | { type: "ready"; instance?: string; have?: string[] }
  /** The webview got the focus: commands that add to the input box go to the panel that the user used last. */
  | { type: "focus" }
  /** `delivery` is set when the chat works and the user sends anyway. A chat that is idle sends at once and ignores it. */
  | { type: "prompt"; chatId: string; text: string; attachments: Attachment[]; delivery?: Delivery }
  /** First whip crack on a running turn silently steers the agent to work faster. */
  | { type: "whip"; chatId: string }
  /** Takes a message out of the chat's queue. */
  | { type: "unqueue"; chatId: string; id: number }
  | { type: "promote"; chatId: string; id: number; delivery: Delivery }
  /** Stops a shell that the agent left running in the background. `id` is the tool call ID of its shell card. */
  | { type: "stop-shell"; chatId: string; id: string }
  /** The user's choice in the send menu. It is the default for Enter and is kept for the workspace. */
  | { type: "set-delivery"; delivery: Delivery }
  /** Pins commands and skills (their names, without the slash); an empty list unpins all. beam puts `/<name> ` for each in front of every message that the user sends. The pins are kept for the workspace. */
  | { type: "set-pinned"; names: string[] }
  /** Multitask on or off. While on, beam adds a note to each message that tells the agent to split the work into parallel subagents. Kept for the workspace. */
  | { type: "set-multitask"; on: boolean }
  /** Writes `beam.coauthor.commits` (user settings). It reaches agent processes that start afterwards, so open chats keep their value until they restart. The answer is a `settings` message. */
  | { type: "set-coauthor"; commits: boolean }
  /** Asks who the saved Cursor login is. The answer is an `account` message. Not sent while beam uses an API key: `agent status` knows only the saved login. */
  | { type: "get-account" }
  /** Writes `beam.model` (new chats pick it up), `beam.agentPath` (restarts beam, which closes every chat), `beam.accentColor`, `beam.doodle` or `beam.whip` in the user settings. An empty string resets string settings. The answer is a `settings` message. */
  | { type: "set-setting"; key: "model" | "agentPath" | "accentColor"; value: string }
  | { type: "set-setting"; key: "doodle" | "whip"; value: boolean }
  /** The text after an `@` in the input box. The answer is a `file-results` message with the same `requestId`. */
  | { type: "search-files"; requestId: number; query: string }
  /** A pick of a `ContextOption` in the `@` list. The answer is an `attach` message for the active chat. */
  | { type: "add-context"; source: ContextSource; id?: number }
  | { type: "cancel"; chatId: string }
  /** Opens a new chat in a new tab and makes it the active one. Refused at `MAX_CHATS` open chats. */
  | { type: "open-chat" }
  /** Closes the tab. A chat that is working is cancelled first. The chat stays in the history. */
  | { type: "close-chat"; chatId: string }
  | { type: "reset-chat"; chatId: string }
  /** Renames the chat locally (ACP has no rename method). Kept in workspace state for history and reloads. */
  | { type: "rename-chat"; chatId: string; title: string }
  /** The tab that the user looks at now. It clears `unread` of that chat. */
  | { type: "switch-chat"; chatId: string }
  /** Asks for the chats of the agent root. The answer is a `history` message. */
  | { type: "list-history" }
  /** The user picked another folder for the agent root. The extension saves it in the workspace settings and restarts. */
  | { type: "pick-root" }
  /** A pick in the history. A chat that is already open switches to its tab, any other chat opens in a new tab. `cached` is the newest items that the panel kept of that chat (`recentItems`), as a fallback when the extension has none for that session: the tab shows them at once, and the session loads in the background. */
  | { type: "open-history-chat"; sessionId: string; title?: string; cached?: unknown[] }
  /** The newest items of a chat that has a session, kept in workspace state so any tab or the home can seed the chat when it opens from history. */
  | { type: "keep-recent"; sessionId: string; items: unknown[] }
  | { type: "permission"; chatId: string; id: string; optionId: string | null }
  /** The user's answer to a `question` card. `answers` is set only with `outcome: "answered"`. */
  | { type: "answer-question"; chatId: string; id: string; outcome: Exclude<QuestionOutcome, "cancelled">; answers?: QuestionAnswer[] }
  | { type: "sign-in" }
  | { type: "set-api-key" }
  | { type: "clear-api-key" }
  | { type: "insert-code"; code: string }
  /** Switches the chat to Agent mode and asks the agent to apply the code block to its file. `language` is the fence info, which can name the file. */
  | { type: "apply-code"; chatId: string; code: string; language: string }
  /** Files from VS Code that the user dropped on the panel. The answer is an `insert` message for each file. */
  | { type: "dropped"; uris: string[] }
  /** Files from outside VS Code that the user dropped on the panel. `data` is base64, at most `MAX_DROP_BYTES` decoded. The extension writes a copy and answers with an `insert` or `attach` for each file. */
  | { type: "drop-files"; files: Array<{ name: string; data: string }> }
  /** `themeId` is the `data-vscode-theme-id` that VS Code sets on the webview body. */
  | { type: "theme-changed"; themeId: string }
  /** `path` is a `file:` URI, or a path that is absolute or relative to the agent root, with an optional `:line` or `#L<line>` suffix. `#L<start>-L<end>` selects the lines. */
  | { type: "open-file"; path: string }
  /** Sets a config option and, when `after` is set, another one after it: the effort option of a model exists only after the model change returned, so the two go in one message. */
  | { type: "set-option"; chatId: string; id: string; value: string; after?: { id: string; value: string } }
  /** Accepts the plan that the agent waits on (`cursor/create_plan`). Once the turn has ended, the chat switches to Agent mode and one prompt tells the agent to implement the plan with one Task subagent for the whole plan, which keeps the to-do bar live; the plan goes in as an attachment. `subagent.model` is the legacy model ID of that subagent (`ExecutorLevel.slug`); without it, the subagent uses the model of the chat. */
  | { type: "build-plan"; chatId: string; id: string; subagent?: { model?: string } }
  /** Rejects the plan that the agent waits on. The agent goes on with the turn and sees the rejection. */
  | { type: "reject-plan"; chatId: string; id: string }
  /** Opens a diff editor: the file before the turn on the left, the file now on the right. */
  | { type: "open-diff"; chatId: string; turn: string; path: string }
  /** Writes the contents from before the turn back to the files. */
  | { type: "revert"; chatId: string; turn: string; paths: string[] }
  /** Writes the contents from the end of the turn back to reverted files. */
  | { type: "reapply"; chatId: string; turn: string; paths: string[] }
  /** Toggles maximize/restore on the editor group holding this panel. */
  | { type: "toggle-maximize" };

/** Messages about one chat. The extension sends them with the `chatId` of the chat, also for chats in background tabs. */
export type ChatMessage =
  /** `options` is empty until the chat's first session exists. */
  | { type: "state"; status: ChatStatus; options: ConfigSelect[] }
  | { type: "reset" }
  | { type: "user"; text: string; attachments?: Attachment[]; skills?: string[]; multitask?: boolean }
  /** An image of a replayed message. It belongs to the newest user message, or starts one when the newest item is not a user message. */
  | { type: "user-attachment"; attachment: Attachment }
  | { type: "chunk"; text: string }
  | { type: "thought"; text: string }
  /** `turn` is set on edit tool calls of a live turn; the edit card then has a Diff button. */
  | ({ type: "tool"; id: string; turn?: string } & ToolInfo)
  /**
   * A subagent starts (`state: "running"`) or changes state. `state` is the CLI's `subagent_state_update` state; `completed` is the only one seen so far, and any other value that is not `running` counts as ended.
   * `toolCallId` is the parent's `Task: ...` tool call; the webview hides that tool call while a subagent card shows the same subagent. `model` comes from `_meta.cursor.model`.
   * `replayed` is true for a subagent that `session/load` replays: it has no timer.
   */
  | { type: "subagent"; id: string; name: string; task: string; state: string; toolCallId?: string; model?: string; replayed?: boolean }
  /** A step of a subagent, merged like the parent's tool calls. The newest step is the "current step" line of the subagent's row, and all steps are its log. `id` is the subagent's `subagentSessionId`. */
  | { type: "subagent-step"; id: string; tool: ToolInfo & { id: string } }
  /** The text of the subagent's last reply, or else the output of the parent's completed `Task` call. It replaces the earlier result. */
  | { type: "subagent-result"; id: string; text: string }
  | { type: "permission"; id: string; title: string; detail?: string; options: PermissionOption[] }
  | { type: "permission-resolved"; id: string }
  /** The agent waits for answers (`cursor/ask_question`). The `id` is beam's, not the agent's. */
  | { type: "question"; id: string; title?: string; questions: QuestionInfo[]; other?: boolean }
  /** The question has its answer. `answers` is set when `outcome` is `answered`. */
  | { type: "question-resolved"; id: string; outcome: QuestionOutcome; answers?: QuestionAnswer[] }
  /** The agent waits for the user to accept or reject this plan. The `id` is the agent's tool call ID. */
  | { type: "plan"; id: string; name?: string; overview?: string; plan: string; todos: PlanTodo[] }
  | { type: "plan-resolved"; id: string; outcome: PlanOutcome }
  /** The step of the chat's Prism card. A card with the same `reviewId` is replaced. While it runs, the extension holds the chat's messages in the queue; a finished review goes to the agent as a hidden message. */
  | { type: "prism"; reviewId: string; state: ReviewState }
  /** The Prism card closed (dismissed, or cancelled while it ran): it leaves the thread. */
  | { type: "prism-closed"; reviewId: string }
  /** The agent's live to-do list changed. With `merge` the items update those of the same `id` and new ones are added; without it they replace the whole list. */
  | { type: "todos"; todos: TodoItem[]; merge: boolean }
  | { type: "turn-end"; stopReason: string; steered?: boolean }
  /** The messages that wait for the end of the running turn, in the order that they will be sent. It replaces the earlier list. */
  | { type: "queue"; items: QueuedMessage[] }
  /** The chat's context usage after a turn or a load; `null` when the CLI's store has none (a new chat, or a format beam cannot read). */
  | { type: "usage"; usage: ContextUsage | null }
  /** Sent when a turn that changed files ends, and again after a revert or reapply. `omitted` counts other changed files that beam keeps no copy of and does not list. `sharedWith` names the files that another chat also changed while this turn ran, so the card can warn before a revert. */
  | { type: "changes"; turn: string; files: FileChangeInfo[]; omitted?: number; sharedWith?: string[] }
  | { type: "note"; text: string }
  /** The kept newest items of a chat opened from the history, which the extension got back from the panel. A thread that has items keeps them. The thread shows them with a loading note until `replay` comes. */
  | { type: "seed"; items: unknown[] }
  /** The CLI's replay of a chat that shows a `seed`, held back until the load ended. It replaces the seeded items, and the items that came after them stay below it. */
  | { type: "replay"; messages: ChatMessage[] }
  /** The CLI accepted the sign-in, so the panel drops the earlier sign-in errors. */
  | { type: "signed-in" }
  | { type: "error"; message: string; actions?: ErrorAction[] };

/** Text that goes into the input box of the active chat at the cursor. */
export interface InsertText {
  /** The short token, for example `@auth.ts:10-12`. Plain text with no whitespace. */
  text: string;
  /** The token with the path relative to the agent root. The webview uses it when `text` already stands for another reference in the input box. */
  long?: string;
  /** The reference that the token stands for. The webview keeps it in a map from token to attachment and sends it with the prompt only if the token is still in the text. Without it, `text` is plain text, for example a file path. */
  attachment?: Attachment;
}

export type ToWebview =
  | (ChatMessage & { chatId: string })
  /** The open chats and the active one, sent whenever one of them changes. `root` and `apiKey` belong to the agent process, which all chats share. `active` is the tab to show; it also changes when the extension opens a chat, for example from the history. `instance` names this run of the controller: chat IDs repeat across runs, so a webview that restored a transcript from its saved state keeps it only when the instance is the same. */
  /** An editor tab gets only its own chat, and `record`: the entry that its webview saves, so the tab comes back after a reload. A standalone Prism tab gets no chat and `models` for its model pickers. */
  | { type: "chats"; chats: ChatSummary[]; active: string; root: RootInfo | null; apiKey: boolean; instance: string; record?: SavedChat; models?: ConfigSelect["values"] }
  /** The default delivery for messages that the user sends while a turn runs. Sent on `ready` and after each `set-delivery`. */
  | { type: "delivery"; delivery: Delivery }
  /** The commands and skills that the CLI offers in this workspace. Sent on `ready` and when the CLI sends a new list. */
  | { type: "commands"; commands: SlashCommand[] }
  /** The pinned commands and skills. Sent on `ready` and after each `set-pinned`. */
  | { type: "pinned"; names: string[] }
  /** Multitask on or off. Sent on `ready` and after each `set-multitask`. */
  | { type: "multitask"; on: boolean }
  /** The settings screen's values. Sent on `ready`, after each `set-coauthor` and `set-setting`, and when the user changes a `beam.coauthor.*` or `beam.model` setting in VS Code. */
  | { type: "settings"; settings: Settings }
  /** The saved login's user, or null when nobody is logged in. Sent after `get-account` and after a sign-in. */
  | { type: "account"; account: Account | null }
  /** The parameters of every model, for the effort flyout of the model menu. Sent on `ready` and when the CLI answers. Empty in variants mode. */
  | { type: "model-catalog"; catalog: ModelCatalog }
  /** The effort levels that have a legacy model ID, for the plan card's subagent picker. Sent on `ready` and when the first plan card needs it. */
  | { type: "executors"; executors: ExecutorCatalog }
  /** A chat in a background tab finished or needs approval. The webview shows a toast with a View button that posts `switch-chat`. While the panel is hidden, the extension shows a VS Code notification instead. */
  | { type: "alert"; chatId: string; kind: "waiting" | "finished" }
  /** The answer to `list-history`, newest first. `error` is set, with no chats, when the CLI could not list them. */
  | { type: "history"; chats: HistoryEntry[]; error?: string }
  /** `beam.showHistory` ran: the header opens the history popover. */
  | { type: "show-history" }
  /** Adds chips to the active chat's input box: the problems, terminal output and the git diff. */
  | { type: "attach"; attachments: Attachment[] }
  /** Inserts a token or plain text at the cursor of the active chat's input box. */
  | ({ type: "insert" } & InsertText)
  /** Files and folders under the agent root that match the query, best match first, and the text attachments that match it. */
  | { type: "file-results"; requestId: number; files: FileAttachment[]; contexts: ContextOption[] }
  /** `null` means the theme was not found; the webview then uses a bundled theme of the same kind. */
  | { type: "theme"; theme: ThemeData | null }
  /** `null` means no file icon theme: the webview draws its own badges. */
  | { type: "icon-theme"; theme: IconThemeData | null }
  /** The review wizard's step. The webview shows the wizard while it has one. */
  /** The step of one Prism tab, which the webview creates when it has none for `reviewId`. `front`: the user looks at this tab, so it comes to the front. `savedId`: the history ID of a finished review, saved by a standalone Prism tab for reload. */
  | { type: "review"; reviewId: string; state: ReviewState; front?: boolean; savedId?: string };
