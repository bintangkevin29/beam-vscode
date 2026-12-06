import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as vscode from "vscode";
import type * as acp from "@agentclientprotocol/sdk";
import { AgentExitError, AgentProcess, cliCall, isCliTooOld, MIN_CLI_VERSION, readCliAccount, readCliModelIds, readCliVersion, readSavedParameters, type AgentEvent, type CursorAskQuestionResponse, type CursorCreatePlanRequest, type CursorCreatePlanResponse } from "./acp/agent";
import { startAskServer, type AskResult, type AskServer } from "./ask-server";
import { ChatSession, type PendingQuestion, type Session, type SubagentState } from "./chat-session";
import { installCli, newestCli } from "./cli-install";
import {
  activeAfterClose,
  answerText,
  asksAbout,
  attentionCount,
  attentionTooltip,
  blockingChat,
  changedLines,
  cleanNames,
  compactionNote,
  enqueue,
  finishedStep,
  getRecent,
  isModelOption,
  echoesSkill,
  isResourceExhausted,
  isRunning,
  noticeText,
  overlaps,
  parseAskQuestion,
  parseCommands,
  parseRecent,
  parseReviewTarget,
  parseTodos,
  pinnedText,
  planTodos,
  putRecent,
  BUILD_PROMPT,
  buildSubagentPrompt,
  isBuildPrompt,
  isPrismPrompt,
  isSystemPrompt,
  isWhipPrompt,
  PRISM_PROMPT,
  WHIP_PROMPT,
  planAttachment,
  splitMultitask,
  splitSkills,
  stripAskNote,
  stripPlanModels,
  withAskNote,
  withPlanModels,
  todosFromToolInput,
  withMultitask,
  plansWhat,
  restoreOptions,
  RETRY_DELAYS_MS,
  retryNote,
  RunText,
  sharedWith,
  statusBarText,
  tabState,
  templateOptions,
  titleFromMessage,
  toolStep,
  validAnswers,
  wantsTo,
  type RecentStore,
  type ReviewWindow,
  type TabState,
} from "./chats";
import { applyCodePrompt, findBySuffix, formatProblems, formatTerminalOutput, gitDiff, listFiles, matchesQuery, pasteDir, promptBlocks, searchFiles, splitFileRef, splitReplayedPrompt, steerPrompt, terminalDetail, type FileEntry, type StopKind, type Problem } from "./context";
import {
  ACCENT_RE,
  DEFAULT_DELIVERY,
  DIFF_URI,
  isDelivery,
  MAX_CHATS,
  PROBLEMS_URI,
  REVIEW_URI,
  terminalUri,
  type Attachment,
  type ChatMessage,
  type ChatSummary,
  type ConfigSelect,
  type ContextOption,
  type ContextUsage,
  type ContextSource,
  type Delivery,
  type ExecutorCatalog,
  type FileAttachment,
  type HistoryEntry,
  type InsertText,
  type ModelCatalog,
  type QuestionInfo,
  type ReviewResult,
  type ReviewSource,
  type ReviewState,
  type SlashCommand,
  type TextAttachment,
  type ToExtension,
  type ToolInfo,
  type ToWebview,
} from "./protocol";import { approveMcpServer, checkMcpApprovals, listLoginNeeded, projectDir, type McpApprovalCheck } from "./mcp-approval";
import { findShell, readShellFile } from "./background-shells";
import { reviewText } from "./code-review";
import { ReviewFlow, type ReviewHost } from "./review-flow";
import { parseOpenChats, parseSavedChat, type OpenChats, type SavedChat } from "./open-chats";
import { CATALOG_KEY, FALLBACK_OPTIONS, MODEL_MEMORY_KEY, OPTIONS_KEY, parseCatalog, parseOptions, parseRemembered, rememberedFrom, templateWithRemembered, wantedFromRemembered, type RememberedModel } from "./model-memory";
import { executorChoices, listedSlugs, withSavedParameters } from "./models";
import { tokenNames } from "./refs";
import { changeFromDiff, readContent, sameContent, Snapshot, TurnReview, type Content, type FileChange } from "./review";
import { foldersOutsideRoot, resolveAgentRoot, rootCandidates, type AgentRoot, type RootCandidate } from "./root";
import type { RecordedCommand, TerminalRecorder } from "./terminals";
import { iconThemeRoots, loadIconTheme } from "./icon-theme";
import { loadColorTheme } from "./theme";
import { createdFiles, mergeToolCall } from "./tools";
import { configDir, readUsage } from "./usage";
import { canWorktree, createWorktree, worktreeName, worktreeRoot } from "./worktree";

const EDIT_KINDS = new Set(["edit", "delete", "move"]);
/** The `@` search lists the files again when its list is older than this. */
const FILE_LIST_MS = 10_000;
const MAX_TERMINAL_OPTIONS = 5;
const SEVERITIES: Record<vscode.DiagnosticSeverity, Problem["severity"] | undefined> = {
  [vscode.DiagnosticSeverity.Error]: "error",
  [vscode.DiagnosticSeverity.Warning]: "warning",
  [vscode.DiagnosticSeverity.Information]: "info",
  // The Problems panel does not show hints.
  [vscode.DiagnosticSeverity.Hint]: undefined,
};

/** The turn of an edit review, seen from outside: when it ran and which review holds its files. */
interface TurnWindow {
  id: string;
  chatId: string;
  start: number;
  end?: number;
  review?: TurnReview;
}

/** A webview that shows chats or a standalone Prism tab. */
interface Surface {
  webview?: vscode.Webview;
  ready: boolean;
  /** Messages that wait for `ready`. */
  queue: ToWebview[];
  lastChats: string;
  lastIcon?: TabState;
  /** A standalone Prism tab: its latest review phase and whether a finished review is unseen. */
  prismPhase?: ReviewState["phase"];
  prismUnread?: boolean;
  view?: vscode.WebviewView;
  panel?: vscode.WebviewPanel;
}

export class ChatController implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.TextDocumentContentProvider, vscode.Disposable {
  static readonly viewId = "beam.chat";
  /** The editor tabs that show one chat each. */
  static readonly editorViewType = "beam.chatEditor";
  static readonly apiKeySecret = "beam.apiKey";
  /** Read-only documents with a file's contents from before a turn, for the left side of the diff editor. */
  static readonly beforeScheme = "beam-before";
  /** While a turn runs, the context usage is read this often (milliseconds). Tests shorten it. */
  static usagePollMs = 2000;
  static retryDelays: readonly number[] = RETRY_DELAYS_MS;
  /** The workspace state key of the user's choice in the send menu. */
  static readonly deliveryKey = "beam.delivery";
  /** The workspace state key of the pinned command or skill. */
  static readonly pinnedKey = "beam.pinnedCommand";
  /** The workspace state key of the Multitask toggle. */
  static readonly multitaskKey = "beam.multitask";
  /** The workspace state key of the open tabs. */
  static readonly openChatsKey = "beam.openChats";
  /** The workspace state key of the CLI's last command list: `session/load` replays a chat before the CLI sends the list, and the replay needs it to split off the skills. */
  static readonly commandsKey = "beam.commands";
  /** The workspace state key of the titles that replace the CLI's name for a chat (session ID to title). One short entry for each such chat, never pruned. */
  static readonly titlesKey = "beam.titles";
  /** The workspace state key of the kept tails of recent sessions, so a chat opened from history shows its last replies while the CLI loads it. */
  static readonly recentKey = "beam.recentChats";
  /** The state key of the session IDs that the history leaves out: the chat that handed its message to a worktree tab, and the Review and Verify sessions of Prism. The CLI has no ACP method to delete a session, and beam never writes its store, so the session stays on disk. `hideSession` writes them to the global state, because the CLI lists them for the agent root and every window of that root must leave them out; `listChats` also reads the workspace state, where older versions wrote them. shortcut: the newest `maxHidden` only (an older one shows again if the CLI still has it) and no way to show them on purpose, add one if it is ever missed. */
  static readonly hiddenKey = "beam.hiddenChats";
  static readonly webSearchKey = "beam.allowWebSearch";
  private static readonly maxHidden = 200;

  /** The sidebar view with its tabs. Its chats are the ones that no editor tab shows. */
  private readonly sidebar: Surface = { ready: false, queue: [], lastChats: "" };
  /** The view of the activity bar button: beam's home, with the open chats and the history. It holds no chat. */
  private readonly home: Surface = { ready: false, queue: [], lastChats: "" };
  /** An agent process that lists the history while no chat has one. */
  private lister?: Promise<AgentProcess>;
  /** The editor tabs, by the ID of the chat that each shows. */
  private readonly editors = new Map<string, Surface>();
  /** The panel that the user used last, which gets what the commands add to the input box. */
  private focused?: Surface;
  /** The commands and skills that the CLI listed last. The list belongs to the project, so every session sends the same one. */
  private commands: SlashCommand[] = [];
  /** The agent root of the running agent processes. Each chat has its own process, in this folder. */
  private agentRoot?: AgentRoot;
  /** The Prism tabs by ID. Each review runs its own agent process, so it also works while a chat works and next to other reviews. */
  private readonly prisms = new Map<string, ReviewFlow>();
  /** The standalone editor tab of each Prism flow. */
  private readonly prismHome = new Map<string, Surface>();
  private nextPrism = 1;
  private readonly reviewHost: ReviewHost;
  /** Changes in `disposeAgents`, so a process that finishes starting after a restart knows that it was replaced. */
  private agentGeneration = 0;
  /** The unapproved MCP servers that beam already told the user about in this run, so a new chat doesn't repeat it. */
  private readonly mcpWarned = new Set<string>();
  private cliInstall?: Promise<string>;
  private askServer?: Promise<AskServer>;
  private usesApiKey = false;
  private readonly chats = new Map<string, ChatSession>();
  private activeId = "";
  private nextChat: number;
  /** Names the run of tabs; it stays the same while the workspace's saved tabs come back, so the webview keeps its transcripts and drafts. */
  private readonly instance: string;
  /** The tabs of the last run, until the first chat exists. */
  private saved?: OpenChats;
  private lastSaved = "";
  private recent: RecentStore;
  private nextTurn = 1;
  private nextPermissionId = 1;
  private nextQueued = 1;
  /** Orders the starts and ends of turns across chats. */
  private clock = 0;
  /** The options that the newest response had (saved in the workspace state), which a new chat shows until its own session answers. */
  private lastOptions: ConfigSelect[];
  /** Sessions from `session/new` without a prompt. The CLI lists them only in the agent process that created them, and they have nothing to load. */
  private readonly emptySessions = new Set<string>();
  /** The slugs that the agent listed for the Task tool, and whether a message of this run has already asked for them (`PLAN_MODELS_NOTE`; one try per run). */
  private allowed?: Set<string>;
  private modelsAsked = false;
  /** The reviews of the turns in the panel, so their changes cards and Diff buttons keep working. Turn IDs are unique across chats. */
  private readonly reviews = new Map<string, TurnReview>();
  private readonly windows = new Map<string, TurnWindow>();
  /** Per turn: the files that another chat also touched while it ran. They only accumulate, so a card keeps its warning after a revert. */
  private readonly sharedFiles = new Map<string, Set<string>>();
  private fileList?: { root: string; at: number; entries: Promise<FileEntry[]> };
  /** The parameters of every model (`cursor/list_available_models`). One fetch per run, because the list depends on the account and the CLI ignores the flag in variants mode. Starts as the saved catalog of the last run (`CATALOG_KEY`). */
  private modelCatalog?: ModelCatalog;
  private catalogStart?: Promise<void>;
  private catalogFetched = false;
  /** The effort levels that have a legacy model ID, for the plan card's subagent picker. Read at the first plan card, because `agent --list-models` takes a moment. */
  private executors?: ExecutorCatalog;
  private executorsStart?: Promise<void>;
  private lastAttention = "";
  private readonly statusItem: vscode.StatusBarItem;
  private readonly tabIcons: Record<TabState, vscode.Uri>;
  private readonly prismIcons: Record<"idle" | "working" | "done", vscode.Uri>;
  private readonly windowState: vscode.Disposable;
  private readonly posted = new vscode.EventEmitter<ToWebview>();
  readonly onDidPost = this.posted.event;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly output: vscode.OutputChannel,
    private readonly secrets: vscode.SecretStorage,
    private readonly terminals: TerminalRecorder,
    /** The workspace state, which keeps the model that the user chose last. */
    private readonly memory: vscode.Memento,
    /** The global state, which every window shares. */
    private readonly shared: vscode.Memento,
    /** Reads a chat's context usage from the CLI's store. Tests replace it. */
    private readonly usageReader: typeof readUsage = readUsage,
    /** Where agent PIDs are noted for `reapOrphans`. Tests leave it out. */
    private readonly agentsFile?: string,
  ) {
    this.reviewHost = {
      root: () => this.agentRoot ?? this.resolveRoot(),
      secrets,
      memory,
      output,
      startAgent: (cwd, onEvent) => this.startReviewAgent(cwd, onEvent),
      hideSession: (sessionId) => this.hideSession(sessionId),
      post: (message) => this.post(message),
      attach: (attachments) => this.attach(attachments),
      reveal: async (id) => this.prismHome.get(id)?.panel?.reveal(),
      watching: (id) => {
        const home = this.prismHome.get(id);
        return home ? this.watching(home) : undefined;
      },
    };
    this.commands = parseCommands(memory.get(ChatController.commandsKey));
    const savedOptions = parseOptions(memory.get(OPTIONS_KEY));
    this.lastOptions = savedOptions.length ? savedOptions : FALLBACK_OPTIONS;
    this.modelCatalog = parseCatalog(memory.get(CATALOG_KEY));
    this.saved = parseOpenChats(memory.get(ChatController.openChatsKey), MAX_CHATS);
    this.recent = parseRecent(memory.get(ChatController.recentKey));
    this.instance = this.saved?.instance ?? randomUUID();
    this.nextChat = this.saved?.next ?? 1;
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
    this.statusItem.name = "beam agents";
    this.statusItem.tooltip = "beam: agents that work or wait for approval. Click to show the chats.";
    this.statusItem.command = "beam.openChat";
    this.tabIcons = {
      idle: vscode.Uri.joinPath(extensionUri, "media", "beam-icon.png"),
      working: vscode.Uri.joinPath(extensionUri, "media", "beam-tab-working.svg"),
      waiting: vscode.Uri.joinPath(extensionUri, "media", "beam-tab-waiting.svg"),
      done: vscode.Uri.joinPath(extensionUri, "media", "beam-tab-done.svg"),
    };
    this.prismIcons = {
      idle: vscode.Uri.joinPath(extensionUri, "media", "prism-tab-idle.svg"),
      working: vscode.Uri.joinPath(extensionUri, "media", "prism-tab-working.svg"),
      done: vscode.Uri.joinPath(extensionUri, "media", "prism-tab-done.svg"),
    };
    this.windowState = vscode.window.onDidChangeWindowState(() => this.onVisibilityChange());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.sidebar.view = view;
    this.connect(this.sidebar, view.webview);
    view.onDidChangeVisibility(() => this.onVisibilityChange());
    view.onDidDispose(() => {
      if (this.sidebar.view !== view) return;
      this.sidebar.view = undefined;
      this.sidebar.webview = undefined;
      this.sidebar.ready = false;
      this.lastAttention = "";
      this.postChats();
    });
    this.lastAttention = "";
    this.postChats();
  }

  /** The view of the activity bar button: beam's home. Its chats open in editor tabs. */
  resolveHome(view: vscode.WebviewView): void {
    this.home.view = view;
    this.connect(this.home, view.webview);
    view.onDidDispose(() => {
      if (this.home.view !== view) return;
      this.home.view = undefined;
      this.home.webview = undefined;
      this.home.ready = false;
    });
    this.lastAttention = "";
  }

  private beamGroup(column?: vscode.ViewColumn): vscode.ViewColumn | undefined {
    return column ?? vscode.window.tabGroups.all.find((other) => other.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(ChatController.editorViewType)))?.viewColumn;
  }

  /** Opens a new chat in an editor tab, in `column`. Without one it goes to the group of the other beam tabs, else to a new group beside, which is locked so files open elsewhere. Refused at `MAX_CHATS` open chats, which counts the sidebar's tabs too. */
  openEditor(column?: vscode.ViewColumn): ChatSession | undefined {
    this.ensureChat();
    if (this.chats.size >= MAX_CHATS) {
      void vscode.window.showInformationMessage(`beam: ${MAX_CHATS} chats are open. Close one to open another.`);
      return undefined;
    }
    const chat = this.createChat();
    const group = this.beamGroup(column);
    this.showInEditor(vscode.window.createWebviewPanel(ChatController.editorViewType, chat.title, group ?? vscode.ViewColumn.Beside, { retainContextWhenHidden: true }), chat);
    if (group === undefined) void vscode.commands.executeCommand("workbench.action.lockEditorGroup");
    return chat;
  }

  /** An editor tab after a reload. A chat tab restores from `editor`, a Prism tab from `prism`. */
  async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    this.ensureChat();
    const prism = (state as { prism?: unknown } | null | undefined)?.prism;
    if (prism) {
      if ([...this.prisms.values()].filter((other) => !other.chatId).length >= MAX_CHATS) {
        void vscode.window.showInformationMessage(`beam: ${MAX_CHATS} Prism tabs are open, so a Prism tab closed.`);
        return panel.dispose();
      }
      const flow = new ReviewFlow(this.reviewHost, `prism-${this.nextPrism++}`);
      const saved = typeof (prism as { saved?: unknown })?.saved === "string" ? (prism as { saved: string }).saved : undefined;
      if (saved) flow.load(saved);
      this.showPrismInEditor(panel, flow);
      await flow.open();
      return;
    }
    if (this.chats.size >= MAX_CHATS) {
      void vscode.window.showInformationMessage(`beam: ${MAX_CHATS} chats are open, so an editor tab of beam closed.`);
      return panel.dispose();
    }
    const saved = parseSavedChat((state as { editor?: unknown } | null | undefined)?.editor);
    const chat = (saved && this.restoreChat(this.chats.has(saved.id) ? { ...saved, id: `chat-${this.nextChat++}` } : saved)) ?? this.createChat();
    this.showInEditor(panel, chat);
  }

  private showInEditor(panel: vscode.WebviewPanel, chat: ChatSession): void {
    const surface: Surface = { panel, ready: false, queue: [], lastChats: "" };
    this.editors.set(chat.id, surface);
    this.focused = surface;
    this.connect(surface, panel.webview);
    panel.onDidChangeViewState(() => {
      if (panel.active) this.focused = surface;
      this.onVisibilityChange();
    });
    // The chat closes with its tab and stays in the CLI's history. On a window reload the webview has saved it already.
    panel.onDidDispose(() => {
      if (this.focused === surface) this.focused = undefined;
      const id = this.editorChat(surface);
      if (!id) return;
      this.editors.delete(id);
      const chat = this.chats.get(id);
      if (!chat) return;
      this.stopTurn(chat);
      this.removeChat(chat);
      this.postChats();
    });
    this.postChats();
  }

  private showPrismInEditor(panel: vscode.WebviewPanel, flow: ReviewFlow): Surface {
    const surface: Surface = { panel, ready: false, queue: [], lastChats: "" };
    this.prisms.set(flow.id, flow);
    this.prismHome.set(flow.id, surface);
    this.updatePrismPanel(surface);
    this.connect(surface, panel.webview);
    panel.onDidChangeViewState(() => this.onVisibilityChange());
    panel.onDidDispose(() => {
      if (this.prismHome.get(flow.id) !== surface) return;
      this.prisms.delete(flow.id);
      this.prismHome.delete(flow.id);
      flow.dispose();
    });
    return surface;
  }

  private updatePrismPanel(surface: Surface, state?: ReviewState): void {
    const panel = surface.panel;
    if (!panel) return;
    if (state) {
      if (state.phase === "done" && surface.prismPhase === "running" && !this.watching(surface)) surface.prismUnread = true;
      else if (state.phase !== "done") surface.prismUnread = false;
      surface.prismPhase = state.phase;
      panel.title = state.phase === "running" ? state.subject || "Prism" : state.phase === "done" ? state.result.subject : "Prism";
    }
    const icon: "idle" | "working" | "done" = surface.prismPhase === "running" ? "working" : surface.prismUnread ? "done" : "idle";
    if (icon !== surface.lastIcon) {
      surface.lastIcon = icon;
      panel.iconPath = this.prismIcons[icon];
    }
  }

  private connect(surface: Surface, webview: vscode.Webview): void {
    surface.webview = webview;
    surface.ready = false;
    surface.lastChats = "";
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist"), ...iconThemeRoots()] };
    webview.html = this.html(webview, surface === this.home ? "home" : surface === this.sidebar ? undefined : this.prismOf(surface) ? "prism" : "editor");
    webview.onDidReceiveMessage((message: ToExtension) => void this.handle(message, surface));
  }

  /** The ID of the chat that an editor tab shows. */
  private editorChat(surface: Surface): string | undefined {
    for (const [id, other] of this.editors) if (other === surface) return id;
    return undefined;
  }

  /** The ID of the Prism flow that a standalone editor tab shows. */
  private prismOf(surface: Surface): string | undefined {
    for (const [id, other] of this.prismHome) if (other === surface) return id;
    return undefined;
  }

  private allSurfaces(): Surface[] {
    return [this.sidebar, this.home, ...this.editors.values(), ...this.prismHome.values()];
  }

  private surfaceOf(chatId: string): Surface {
    return this.editors.get(chatId) ?? this.sidebar;
  }

  /** The chats of the sidebar's tabs. */
  private sideChats(): ChatSession[] {
    return [...this.chats.values()].filter((chat) => !this.editors.has(chat.id));
  }

  private chatsOf(surface: Surface): ChatSession[] {
    if (surface === this.sidebar) return this.sideChats();
    const chat = this.chats.get(this.editorChat(surface) ?? "");
    return chat ? [chat] : [];
  }

  private activeOf(surface: Surface): ChatSession | undefined {
    return surface === this.sidebar ? this.chats.get(this.activeId) : this.chatsOf(surface)[0];
  }

  /** Shows the panel that the user used last, else the last editor tab, else a new one; for "Open Chat" and for a command that adds to its input box. */
  async revealTarget(): Promise<Surface> {
    const surface = this.focused ?? [...this.editors.values()].at(-1);
    if (surface?.panel) surface.panel.reveal(undefined, false);
    else if (!surface) {
      const chat = this.openEditor();
      return (chat && this.editors.get(chat.id)) ?? this.sidebar;
    }
    return surface;
  }

  /** A new chat in place of the editor tab's chat, which closes and stays in the CLI's history. A chat that works keeps its tab, and the new chat gets a new editor tab in the same group. */
  private replaceInEditor(surface: Surface): ChatSession | undefined {
    const old = this.activeOf(surface);
    if (old && old.status !== "idle") return this.openEditor(surface.panel?.viewColumn);
    if (old) {
      this.stopTurn(old);
      this.removeChat(old);
      this.editors.delete(old.id);
    }
    const chat = this.createChat();
    this.editors.set(chat.id, surface);
    this.postChats();
    this.postState(chat);
    return chat;
  }

  resolveRoot(): AgentRoot | undefined {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const workspaceFile = vscode.workspace.workspaceFile;
    const settingBase = workspaceFile?.scheme === "file" ? path.dirname(workspaceFile.fsPath) : folders[0];
    const setting = vscode.workspace.getConfiguration("beam").get<string>("agentRoot");
    return resolveAgentRoot({ setting, settingBase, workspaceFolders: folders });
  }

  /** Cancels every turn, stops the agent process, closes all chats and leaves one new empty chat. The old chats stay in the CLI's history. */
  restart(): void {
    this.saved = undefined;
    for (const chat of this.chats.values()) this.stopTurn(chat);
    this.disposeAgents();
    for (const chat of [...this.chats.values()]) this.removeChat(chat);
    // Each editor tab stays open with a new chat.
    const editors = [...this.editors.values()];
    this.editors.clear();
    const side = this.sidebar.webview ? [this.createChat()] : [];
    if (side[0]) this.activeId = side[0].id;
    const fresh = [...side, ...editors.map((surface) => {
      const other = this.createChat();
      this.editors.set(other.id, surface);
      return other;
    })];
    this.postChats();
    void this.refreshPrisms();
    for (const other of fresh) {
      this.postState(other);
      this.warmUp(other);
    }
  }

  /** The chat that the user looks at: the editor tab's chat, or the active tab of the sidebar. */
  activeChat(): ChatSession | undefined {
    return this.activeOf(this.focused ?? this.sidebar);
  }

  /** The summaries that the webview gets in `chats` messages. */
  summaries(): ChatSummary[] {
    return [...this.chats.values()].map((chat) => chat.summary());
  }

  /** Opens a new chat in a new tab and makes it the active one. Refused at `MAX_CHATS` open chats. */
  openChat(warmUp = true): ChatSession | undefined {
    if (this.chats.size >= MAX_CHATS) {
      void vscode.window.showInformationMessage(`beam: ${MAX_CHATS} chats are open. Close one to open another.`);
      return undefined;
    }
    const chat = this.createChat();
    this.activeId = chat.id;
    this.postChats();
    this.postState(chat);
    if (warmUp) this.warmUp(chat);
    return chat;
  }

  /** Cancels a running turn, closes the tab and leaves at least one chat. The chat stays in the CLI's history. */
  closeChat(id: string): void {
    const chat = this.chats.get(id);
    if (!chat) return;
    // The tab's `onDidDispose` closes its chat.
    const editor = this.editors.get(id);
    if (editor) return void editor.panel?.dispose();
    const ids = this.sideChats().map((other) => other.id);
    this.stopTurn(chat);
    this.removeChat(chat);
    let fresh: ChatSession | undefined;
    const rest = this.sideChats();
    if (!rest.length) {
      fresh = this.createChat();
      this.activeId = fresh.id;
    } else if (this.activeId === id) {
      this.activeId = activeAfterClose(ids, id) ?? rest[0]!.id;
      const next = this.chats.get(this.activeId);
      if (next) next.unread = false;
    }
    this.postChats();
    if (!fresh) this.replayRestored(this.activeOf(this.sidebar));
    if (fresh) {
      this.postState(fresh);
      this.warmUp(fresh);
    }
  }

  /** Cancels a running turn (after confirming) and replaces the chat with a new empty one that gets a new session. The old chat stays in the CLI's history. The new tab goes last. */
  async resetChat(id: string): Promise<void> {
    const chat = this.chats.get(id);
    if (!chat) return;
    if (chat.status === "starting" || chat.status === "running" || this.chatPrism(chat)?.running) {
      const answer = await vscode.window.showWarningMessage("The agent is still working in this chat. Reset it anyway? The running turn will be stopped.", { modal: true }, "Reset");
      if (answer !== "Reset" || this.chats.get(id) !== chat) return;
    }
    this.stopTurn(chat);
    this.removeChat(chat);
    const fresh = this.createChat();
    const editor = this.editors.get(id);
    if (editor) {
      this.editors.delete(id);
      this.editors.set(fresh.id, editor);
    } else this.activeId = fresh.id;
    this.postChats();
    this.postState(fresh);
    this.warmUp(fresh);
  }

  /** The tab that the user looks at now. An editor tab comes to the front. */
  switchChat(id: string): void {
    const chat = this.chats.get(id);
    if (!chat) return;
    const editor = this.editors.get(id);
    if (editor) return editor.panel?.reveal();
    this.activeId = id;
    // With a hidden panel the user sees nothing yet, so the chat stays unread until the panel shows it (`onVisibilityChange`).
    if (this.watching()) chat.unread = false;
    this.postChats();
    this.replayRestored(chat);
  }

  /** The tab `step` places after the active one, wrapping around. */
  cycleChat(step: number): void {
    const ids = this.sideChats().map((chat) => chat.id);
    const at = ids.indexOf(this.activeId);
    if (at < 0 || ids.length < 2) return;
    this.switchChat(ids[(at + step + ids.length) % ids.length]!);
  }

  /** Inserts a token for each selection of the active editor at the cursor of the input box. */
  async addSelection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const { document } = editor;
    const attachments = editor.selections
      .filter((selection) => !selection.isEmpty)
      .map((selection): TextAttachment => {
        const first = selection.start.line + 1;
        // A selection of whole lines ends at the start of the next line.
        const last = selection.end.character === 0 && selection.end.line > selection.start.line ? selection.end.line : selection.end.line + 1;
        const fragment = first === last ? `L${first}` : `L${first}-L${last}`;
        const detail = `${this.displayPath(document.uri)}, ${first === last ? `line ${first}` : `lines ${first} to ${last}`}`;
        return { kind: "text", uri: document.uri.with({ fragment }).toString(), text: document.getText(selection), detail };
      });
    await this.insertReferences(attachments);
  }

  /** Inserts a token for each file and folder at the cursor of the input box. */
  async attachFiles(uris: vscode.Uri[]): Promise<void> {
    await this.insertReferences(await this.fileAttachments(uris));
  }

  /** Copies dropped files into a temp folder and attaches those copies. The name comes from the webview, so only its basename is written. */
  private async saveDropped(files: Array<{ name: string; data: string }>): Promise<void> {
    try {
      const dir = await mkdtemp(path.join(os.tmpdir(), "beam-drop-"));
      const paths: string[] = [];
      for (const { name, data } of files) {
        const base = path.basename(name);
        const file = path.join(dir, base && base !== "." && base !== ".." ? base : "dropped-file");
        await writeFile(file, Buffer.from(data, "base64"));
        paths.push(file);
      }
      await this.attachFiles(paths.map((file) => vscode.Uri.file(file)));
    } catch (error: unknown) {
      this.output.appendLine(`[drop] ${describeError(error)}`);
    }
  }

  /** Inserts the path of a file, relative to the agent root, as plain text. The editor tab menu passes the clicked file; without one, the active editor's file. */
  async insertFilePath(file?: vscode.Uri): Promise<void> {
    const uri = file ?? vscode.window.activeTextEditor?.document.uri;
    if (!uri || uri.scheme !== "file") return void vscode.window.showInformationMessage("beam: open a file to insert its path.");
    this.post({ type: "insert", text: this.displayPath(uri) }, await this.revealTarget());
  }

  private async fileAttachments(uris: vscode.Uri[]): Promise<FileAttachment[]> {
    return Promise.all(
      uris
        .filter((uri) => uri.scheme === "file")
        .map(async (uri): Promise<FileAttachment> => {
          const folder = await vscode.workspace.fs.stat(uri).then(
            (stat) => (stat.type & vscode.FileType.Directory) !== 0,
            () => false,
          );
          return { kind: "file", path: uri.fsPath, folder };
        }),
    );
  }

  /** A reference with a token goes into the input box at the cursor. One without a token, such as a path with a space, becomes a chip. */
  private async insertReferences(attachments: Array<FileAttachment | TextAttachment>): Promise<void> {
    if (!attachments.length) return;
    const root = (this.agentRoot ?? this.resolveRoot())?.path;
    const inserts: Array<InsertText> = [];
    const chips: Attachment[] = [];
    for (const attachment of attachments) {
      const names = tokenNames(attachment, root);
      if (names) inserts.push({ text: names.short, long: names.long, attachment });
      else chips.push(attachment);
    }
    const target = await this.revealTarget();
    for (const insert of inserts) this.post({ type: "insert", ...insert }, target);
    if (chips.length) this.post({ type: "attach", attachments: chips }, target);
  }

  /** Adds what the Problems panel shows as a chip. */
  async addProblems(): Promise<void> {
    const root = this.agentRoot ?? this.resolveRoot();
    const problems = formatProblems(this.problems(), root?.path);
    if (!problems) return void vscode.window.showInformationMessage("beam: the Problems panel has no errors, warnings or infos.");
    await this.attach([{ kind: "text", uri: PROBLEMS_URI, ...problems }]);
  }

  /** Adds the output of the active terminal's last command, or else of the newest command in any terminal. */
  async addTerminalOutput(id?: number): Promise<void> {
    const active = vscode.window.activeTerminal;
    const command = id !== undefined ? this.terminals.get(id) : ((active && this.terminals.latest(active)) ?? this.terminals.commands()[0]);
    if (!command) {
      return void vscode.window.showInformationMessage("beam has no terminal output to add. It records the last command of each terminal with shell integration, from the moment beam starts.");
    }
    await this.attach([terminalAttachment(command)]);
  }

  /** Adds the uncommitted changes under the agent root as a chip. */
  async addGitDiff(): Promise<void> {
    const root = this.agentRoot ?? this.resolveRoot();
    if (!root) return void vscode.window.showInformationMessage("beam: open a folder or workspace first.");
    let diff: Awaited<ReturnType<typeof gitDiff>>;
    try {
      diff = await gitDiff(root.path);
    } catch (error) {
      this.output.appendLine(`[context] git diff in ${root.path}: ${describeError(error)}`);
      return void vscode.window.showWarningMessage(`beam couldn't read the git diff of ${root.path}: ${describeError(error)}`);
    }
    if (!diff) return void vscode.window.showInformationMessage(`beam: ${root.path} has no uncommitted changes.`);
    await this.attach([{ kind: "text", uri: DIFF_URI, ...diff }]);
  }

  private async attach(attachments: Attachment[]): Promise<void> {
    if (!attachments.length) return;
    this.post({ type: "attach", attachments }, await this.revealTarget());
  }

  private addContext(source: ContextSource, id: number | undefined): Promise<void> {
    if (source === "problems") return this.addProblems();
    if (source === "terminal") return this.addTerminalOutput(id);
    return this.addGitDiff();
  }

  private problems(): Problem[] {
    return vscode.languages.getDiagnostics().flatMap(([uri, diagnostics]) =>
      uri.scheme !== "file"
        ? []
        : diagnostics.flatMap((diagnostic): Problem[] => {
            const severity = SEVERITIES[diagnostic.severity];
            if (!severity) return [];
            const code = typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code;
            const { line, character } = diagnostic.range.start;
            return [{ path: uri.fsPath, line: line + 1, column: character + 1, severity, message: diagnostic.message, source: diagnostic.source, code: code === undefined ? undefined : String(code) }];
          }),
    );
  }

  /** The `@` list entries for text attachments. The problems and the terminal commands appear only when they exist. The git diff is read only at a pick, so it always appears. */
  private contextOptions(query: string): ContextOption[] {
    const options: ContextOption[] = [];
    if (matchesQuery("problems errors warnings diagnostics lint", query)) {
      const problems = formatProblems(this.problems(), undefined);
      if (problems) options.push({ source: "problems", uri: PROBLEMS_URI, detail: problems.detail });
    }
    for (const command of this.terminals.commands().slice(0, MAX_TERMINAL_OPTIONS)) {
      if (matchesQuery(`terminal output ${command.command}`, query)) options.push({ source: "terminal", uri: terminalUri(command.command), detail: terminalDetail(command), id: command.id });
    }
    if (matchesQuery("git diff changes", query)) options.push({ source: "diff", uri: DIFF_URI, detail: "uncommitted changes" });
    return options;
  }

  /** Asks for the key in a password input box when `key` is not given. The restart happens in the `SecretStorage` change listener. */
  async setApiKey(key?: string): Promise<void> {
    key ??= await vscode.window.showInputBox({
      title: "beam: Cursor API key",
      prompt: "beam keeps the key in VS Code's secret storage and starts the Cursor CLI with it instead of the saved login.",
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : "Enter a key, or press Escape to cancel."),
    });
    if (!key?.trim()) return;
    await this.secrets.store(ChatController.apiKeySecret, key.trim());
    void vscode.window.showInformationMessage("beam: API key saved. The agent restarts with it.");
  }

  async clearApiKey(): Promise<void> {
    await this.secrets.delete(ChatController.apiKeySecret);
    void vscode.window.showInformationMessage("beam: API key removed. The agent uses the saved Cursor login.");
  }

  /** The chats of the agent root, newest first. `open` names the tab of a chat that is open. The active chat's agent process lists them. */
  async listChats(from = this.focused ?? this.sidebar): Promise<HistoryEntry[]> {
    this.ensureChat();
    const chat = this.activeChat() ?? [...this.chats.values()][0];
    const agent = chat ? await this.ensureAgent(chat) : await (this.lister ??= this.startReviewAgent(this.requireRoot(), () => undefined));
    const sessions = await agent.listSessions(this.requireRoot()).catch((error: unknown) => {
      if (!chat) this.disposeLister();
      throw error;
    });
    const active = this.activeOf(from);
    const own = this.memory.get<Record<string, string>>(ChatController.titlesKey) ?? {};
    const hidden = [...(this.memory.get<string[]>(ChatController.hiddenKey) ?? []), ...(this.shared.get<string[]>(ChatController.hiddenKey) ?? [])];
    return sessions
      .filter(({ sessionId }) => !this.emptySessions.has(sessionId) && !hidden.includes(sessionId))
      .map(({ sessionId, title, updatedAt }) => {
        const open = this.findBySession(sessionId);
        return { sessionId, title: own[sessionId] ?? (title?.trim() || undefined), updatedAt: updatedAt ?? undefined, current: open !== undefined && open === active, open: open?.id };
      });
  }

  /** Opens a new Prism tab. */
  async openReview(): Promise<void> {
    await this.openPrism();
  }

  /** Brings a Prism tab to the front, opening a standalone editor tab without `id`. */
  private async openPrism(id?: string, fresh?: boolean, saved?: string, column?: vscode.ViewColumn): Promise<void> {
    let flow = id ? this.prisms.get(id) : saved ? [...this.prisms.values()].find((other) => !other.chatId && other.savedId === saved) : undefined;
    if (flow) this.prismHome.get(flow.id)?.panel?.reveal();
    else {
      if (id) return;
      if ([...this.prisms.values()].filter((other) => !other.chatId).length >= MAX_CHATS) return void vscode.window.showInformationMessage(`beam: ${MAX_CHATS} Prism tabs are open. Close one to open another.`);
      flow = new ReviewFlow(this.reviewHost, `prism-${this.nextPrism++}`);
      if (saved && !flow.load(saved)) return;
      const group = this.beamGroup(column);
      const panel = vscode.window.createWebviewPanel(ChatController.editorViewType, "Prism", group ?? vscode.ViewColumn.Beside, { retainContextWhenHidden: true });
      this.showPrismInEditor(panel, flow);
      if (group === undefined) void vscode.commands.executeCommand("workbench.action.lockEditorGroup");
    }
    const home = this.prismHome.get(flow.id);
    for (const other of this.prisms.values()) if (other !== flow && !other.chatId && this.prismHome.get(other.id) === home) other.close();
    await flow.open(fresh);
  }

  private chatPrism(chat: ChatSession): ReviewFlow | undefined {
    return [...this.prisms.values()].find((flow) => flow.chatId === chat.id);
  }

  /** Shows a Prism card in the chat's thread, with only the models when `preset` says what to review. A card that is up or running stays; after a finished review, a new card (a new flow) comes below the old one. */
  private async openChatPrism(chat: ChatSession, preset?: ReviewSource): Promise<void> {
    await this.cardFlow(chat).open(false, preset);
  }

  /** Starts the chat's Prism review without a pick step. False when none started (one runs already, or no root). */
  private startChatPrism(chat: ChatSession, source: ReviewSource): boolean {
    const flow = this.cardFlow(chat);
    if (flow.running) return false;
    void flow.start(source);
    return flow.running;
  }

  private cardFlow(chat: ChatSession): ReviewFlow {
    let flow = this.chatPrism(chat);
    // `savedId` is set only by a finished review.
    if (flow?.savedId) {
      flow.dispose();
      this.prisms.delete(flow.id);
      flow = undefined;
    }
    if (!flow) {
      flow = new ReviewFlow(
        {
          ...this.reviewHost,
          chatId: chat.id,
          chatModel: chat.keptModel ?? rememberedFrom(chat.options),
          root: () => chat.root ?? this.reviewHost.root(),
          post: (message) => message.type === "review" && this.postChat(chat, { type: "prism", reviewId: message.reviewId, state: message.state }),
          ended: (result) => this.prismEnded(chat, result),
        },
        `prism-${this.nextPrism++}`,
      );
      this.prisms.set(flow.id, flow);
    }
    return flow;
  }

  /** The Prism run of a chat ended. A finished review goes to the agent as a hidden message, and the held messages follow its report (`prompt` ends with `sendQueued`). Without a result (cancel or failure) they go out at once. */
  private prismEnded(chat: ChatSession, result?: ReviewResult): void {
    if (!result) return this.sendQueued(chat);
    void this.prompt(PRISM_PROMPT, [{ kind: "text", uri: REVIEW_URI, text: reviewText(result), detail: result.subject }], chat.id, false, true);
  }

  /** The token is shared by all Prism tabs: the ones that wait at the pick step read it again. */
  async setGitlabToken(): Promise<void> {
    if (await ReviewFlow.setToken(this.secrets)) await this.refreshPrisms();
  }

  async clearGitlabToken(): Promise<void> {
    await ReviewFlow.clearToken(this.secrets);
    await this.refreshPrisms();
  }

  private async refreshPrisms(): Promise<void> {
    await Promise.all([...this.prisms.values()].map((flow) => flow.refresh()));
  }

  private async hideSession(sessionId: string): Promise<void> {
    await this.shared.update(ChatController.hiddenKey, [...(this.shared.get<string[]>(ChatController.hiddenKey) ?? []), sessionId].slice(-ChatController.maxHidden));
  }

  /** An agent process for a review. It is not a chat's: the review runs next to chats that work. Nobody can answer a permission request there, so it is cancelled; the review sessions are in Ask mode, which asks for none. */
  private async startReviewAgent(cwd: string, onEvent: (event: AgentEvent) => void): Promise<AgentProcess> {
    const agentPath = await this.readyCli();
    const apiKey = await this.secrets.get(ChatController.apiKeySecret).then(undefined, () => undefined);
    return AgentProcess.start({ agentPath, cwd, apiKey, pidFile: this.agentsFile, coauthorCommits: this.coauthorCommits(), onEvent, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  }

  /** Shows the panel and opens the history popover in its header, which then asks for the list with `list-history`. */
  async showHistory(): Promise<void> {
    this.post({ type: "show-history" }, await this.revealTarget());
  }

  /** The root picker of the header: the detected root, a repo root or a workspace folder, or another folder. A pick goes into the workspace settings, which restarts beam. */
  async pickRoot(): Promise<void> {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const root = this.agentRoot ?? this.resolveRoot();
    const current = vscode.workspace.getConfiguration("beam").get<string>("agentRoot") ?? "";
    const other: RootCandidate = { label: "Choose a folder…", description: "any folder on this machine", value: "" };
    const items = [
      ...rootCandidates(folders).map((candidate) => ({ ...candidate, description: candidate.value && candidate.value === root?.path ? `${candidate.description} · current` : candidate.description })),
      other,
    ];
    const picked = await vscode.window.showQuickPick(items, { title: "beam: agent root", placeHolder: root ? `Now ${root.path}` : "No folder open" });
    if (!picked) return;
    let value = picked.value;
    if (picked === other) {
      const chosen = await vscode.window.showOpenDialog({ title: "beam: agent root", canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
      const folder = chosen?.[0]?.fsPath;
      if (!folder) return;
      value = folder;
    }
    if (value === current) return;
    await vscode.workspace.getConfiguration("beam").update("agentRoot", value, vscode.ConfigurationTarget.Workspace);
  }

  /** The answer to `list-history`. A failure goes to the popover, which shows it with a retry button. */
  private async sendHistory(from: Surface): Promise<void> {
    if (!this.resolveRoot()) return this.post({ type: "history", chats: [], error: "Open a folder or workspace first." }, from);
    try {
      const reviews = [...[...this.prisms.values()].flatMap((flow) => flow.live() ?? []), ...ReviewFlow.history(this.memory)];
      // Chats and reviews share one list, newest first. An entry with no date goes last.
      const time = (entry: HistoryEntry) => Date.parse(entry.updatedAt ?? "") || 0;
      this.post({ type: "history", chats: [...(await this.listChats(from)), ...reviews].sort((a, b) => time(b) - time(a)) }, from);
    } catch (error) {
      this.output.appendLine(`[history] ${describeError(error)}`);
      this.post({ type: "history", chats: [], error: `Couldn't list the chats: ${describeError(error)}` }, from);
    }
  }

  /** Switches to the tab of a chat that is open. Otherwise opens the chat in a new tab, where the CLI replays it. From an editor tab, the chat takes that tab's place, unless the tab's chat works: then it gets a new editor tab. */
  async loadSession(sessionId: string, title?: string, cached?: unknown[], from: Surface = this.sidebar): Promise<ChatSession | undefined> {
    const open = this.findBySession(sessionId);
    if (open) {
      this.switchChat(open.id);
      return open;
    }
    const chat = from === this.sidebar ? this.openChat(false) : from === this.home || this.prismOf(from) ? this.openEditor(from.panel?.viewColumn) : this.replaceInEditor(from);
    if (!chat) return undefined;
    const remembered = this.memory.get<Record<string, string>>(ChatController.titlesKey)?.[sessionId];
    const kept = remembered ?? title;
    if (kept) {
      chat.title = kept;
      chat.titled = true;
      if (remembered) chat.keepTitle = true;
    }
    const items = getRecent(this.recent, sessionId) ?? (cached?.length ? cached : undefined);
    if (items?.length) {
      // The panel shows its kept items at once. The session loads in the background and its replay waits in `swap`, then replaces the items. A message sent meanwhile waits for the session. `lostSessionId` lets a second pick find this tab while the agent starts.
      chat.lostSessionId = sessionId;
      chat.swap = [];
      chat.outcome = "Restored from history";
      this.postChats();
      this.postChat(chat, { type: "seed", items });
      void this.ensureSession(chat, () => this.resumeSession(chat, sessionId))
        .then(
          () => {
            const held = chat.swap;
            chat.swap = undefined;
            if (held?.length) this.postChat(chat, { type: "replay", messages: held });
          },
          () => {
            chat.swap = undefined;
          },
        )
        .finally(() => {
          chat.lostSessionId = undefined;
        });
      return chat;
    }
    this.setStatus(chat, "loading");
    try {
      await this.ensureSession(chat, () => this.resumeSession(chat, sessionId));
      chat.outcome = "Restored from history";
    } catch (error) {
      this.output.appendLine(`[load] ${describeError(error)}`);
      this.postChat(chat, this.errorFor(chat, error));
    } finally {
      this.setStatus(chat, "idle");
    }
    return chat;
  }

  dispose(): void {
    for (const flow of this.prisms.values()) flow.dispose();
    this.disposeAgents();
    for (const chat of this.chats.values()) {
      chat.closed = true;
      clearInterval(chat.usageTimer);
    }
    this.clearReviews();
    void this.askServer?.then((server) => server.close(), () => undefined);
    this.statusItem.dispose();
    this.windowState.dispose();
    this.posted.dispose();
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const turn = new URLSearchParams(uri.query).get("turn");
    const before = turn ? await this.reviews.get(turn)?.before(uri.fsPath) : undefined;
    return before ? before.toString("utf8") : "";
  }

  /** `from` is the webview that sent the message. */
  async handle(message: ToExtension, from: Surface = this.sidebar): Promise<void> {
    // The home and standalone Prism tabs have no input box, so the commands that add to one skip them. Background cache syncs must not steal focus either.
    if (message.type !== "ready" && message.type !== "theme-changed" && message.type !== "keep-recent" && from !== this.home && !this.prismOf(from)) this.focused = from;
    switch (message.type) {
      case "ready": {
        from.ready = true;
        this.ensureChat();
        const chats = this.chatsOf(from);
        // A restored tab whose transcript the webview kept needs no replay. A webview from another run drops its transcripts, so it keeps nothing.
        if (message.instance === this.instance) for (const id of message.have ?? []) {
          const kept = chats.find((chat) => chat.id === id);
          if (kept) kept.needsReplay = false;
        }
        this.postChats(from);
        this.post({ type: "delivery", delivery: this.delivery() }, from);
        this.post({ type: "commands", commands: this.commands }, from);
        this.post({ type: "pinned", names: this.pinned() }, from);
        this.post({ type: "multitask", on: this.multitask() }, from);
        this.postSettings(from);
        for (const flow of this.prisms.values()) if ((flow.chatId ? this.surfaceOf(flow.chatId) : (this.prismHome.get(flow.id) ?? this.sidebar)) === from) flow.resend();
        if (this.modelCatalog) this.post({ type: "model-catalog", catalog: this.modelCatalog }, from);
        if (this.executors) this.post({ type: "executors", executors: this.executors }, from);
        for (const chat of chats) {
          this.postState(chat);
          if (chat.usage) this.postChat(chat, { type: "usage", usage: chat.usage });
          if (chat.queued.length) this.postQueue(chat);
        }
        for (const queued of from.queue.splice(0)) {
          // A queued card that is still pending comes back below, once.
          if (queued.type === "permission" || queued.type === "question" || queued.type === "plan") continue;
          if (!("chatId" in queued) || this.chats.has(queued.chatId)) void from.webview?.postMessage(queued);
        }
        // The agent still waits for these cards. The webview keeps the transcript in its saved state, and the reducer replaces a card with the same ID.
        for (const chat of chats) {
          for (const { card } of chat.pendingPermissions.values()) this.postChat(chat, card);
          for (const { card } of chat.pendingQuestions.values()) this.postChat(chat, card);
          for (const { card } of chat.pendingPlans.values()) this.postChat(chat, card);
        }
        const active = this.activeOf(from);
        if (active?.needsReplay) this.replayRestored(active);
        else if (active) this.warmUp(active);
        return;
      }
      case "focus":
        return;
      case "prompt": {
        const chat = this.chats.get(message.chatId);
        // Exactly `/prism` opens the card and sends nothing to the agent.
        if (chat && message.text.trim() === "/prism") return this.openChatPrism(chat);
        if (chat?.running && message.delivery) return this.interject(chat, message.text, message.attachments, message.delivery);
        if (chat && (await this.askWorktree(chat, message.text, message.attachments))) return;
        return this.prompt(message.text, message.attachments, message.chatId);
      }
      case "whip": {
        if (vscode.workspace.getConfiguration("beam").get<boolean>("whip") === false) return;
        const chat = this.chats.get(message.chatId);
        if (!chat?.running || chat.whipped) return;
        chat.whipped = true;
        await this.interject(chat, WHIP_PROMPT, [], "steer", true);
        this.steerWhenReady(chat);
        return;
      }
      case "unqueue": {
        const chat = this.chats.get(message.chatId);
        if (!chat) return;
        chat.queued = chat.queued.filter((queued) => queued.id !== message.id);
        this.postQueue(chat);
        return;
      }
      case "promote": {
        const chat = this.chats.get(message.chatId);
        const queued = chat?.queued.find((other) => other.id === message.id);
        if (!chat || !queued || queued.delivery === message.delivery) return;
        chat.queued = chat.queued.filter((other) => other !== queued);
        return this.interject(chat, queued.text, queued.attachments, message.delivery);
      }
      case "stop-shell": {
        const file = this.chats.get(message.chatId)?.shellFileOf.get(message.id);
        const shell = file ? await readShellFile(file) : undefined;
        if (shell?.status !== "running" || !shell.pid) return;
        // shortcut: the shell's process group, else the shell alone; a child that left the group keeps running.
        try {
          process.kill(-shell.pid, "SIGTERM");
        } catch {
          try {
            process.kill(shell.pid, "SIGTERM");
          } catch (error) {
            this.output.appendLine(`[shell] couldn't stop ${shell.command}: ${describeError(error)}`);
          }
        }
        return;
      }
      case "set-delivery":
        if (!isDelivery(message.delivery)) return;
        await this.memory.update(ChatController.deliveryKey, message.delivery);
        this.post({ type: "delivery", delivery: message.delivery });
        return;
      case "set-pinned": {
        const names = cleanNames(message.names);
        await this.memory.update(ChatController.pinnedKey, names);
        this.post({ type: "pinned", names });
        return;
      }
      case "set-multitask": {
        const on = message.on === true;
        await this.memory.update(ChatController.multitaskKey, on);
        this.post({ type: "multitask", on });
        return;
      }
      case "set-coauthor":
        await vscode.workspace.getConfiguration("beam").update("coauthor.commits", message.commits === true, vscode.ConfigurationTarget.Global);
        this.postSettings();
        return;
      case "set-setting": {
        if (message.key === "doodle" || message.key === "whip") {
          await vscode.workspace.getConfiguration("beam").update(message.key, message.value === true, vscode.ConfigurationTarget.Global);
          this.postSettings();
          return;
        }
        if (message.key !== "model" && message.key !== "agentPath" && message.key !== "accentColor") return;
        const value = String(message.value ?? "").trim();
        if (message.key === "accentColor" && value && !ACCENT_RE.test(value)) return;
        // An empty value resets the setting. agentPath restarts beam through the change listener in `extension.ts`.
        await vscode.workspace.getConfiguration("beam").update(message.key, value || undefined, vscode.ConfigurationTarget.Global);
        this.postSettings();
        return;
      }
      case "search-files":
        return this.searchFiles(message.requestId, message.query, from);
      case "add-context":
        return this.addContext(message.source, message.id);
      case "cancel": {
        const chat = this.chats.get(message.chatId);
        if (!chat) return;
        chat.whipped = false;
        // Stop means stop: the messages that waited for this turn are dropped, not sent after it.
        if (chat.queued.length) {
          chat.queued = [];
          this.postQueue(chat);
        }
        await this.cancel(chat);
        return;
      }
      case "open-chat":
        if (from === this.sidebar) this.openChat();
        else this.openEditor(from.panel?.viewColumn);
        return;
      case "close-chat":
        return this.closeChat(message.chatId);
      case "reset-chat":
        return this.resetChat(message.chatId);
      case "rename-chat":
        return this.renameChat(message.chatId, message.title);
      case "switch-chat":
        return this.switchChat(message.chatId);
      case "list-history":
        return this.sendHistory(from);
      case "pick-root":
        return this.pickRoot();
      case "open-history-chat":
        await this.loadSession(message.sessionId, message.title, message.cached, from);
        return;
      case "keep-recent":
        if (typeof message.sessionId === "string" && message.sessionId && Array.isArray(message.items) && message.items.length) {
          this.recent = putRecent(this.recent, message.sessionId, message.items);
          void this.memory.update(ChatController.recentKey, this.recent);
        }
        return;
      case "set-option": {
        const chat = this.chats.get(message.chatId);
        if (!chat) return;
        await this.setOption(chat, message.id, message.value);
        // The effort option of a model exists only after the model change returned, so the two change in order.
        if (message.after) await this.setOption(chat, message.after.id, message.after.value);
        return;
      }
      case "build-plan":
        return this.decidePlan(message.chatId, message.id, "accepted", message.subagent);
      case "reject-plan":
        return this.decidePlan(message.chatId, message.id, "rejected");
      case "permission": {
        const chat = this.chats.get(message.chatId);
        if (!chat) return;
        const pending = chat.pendingPermissions.get(message.id);
        chat.pendingPermissions.delete(message.id);
        if (pending?.webSearch && message.optionId === "allow-always") void this.shared.update(ChatController.webSearchKey, true);
        pending?.resolve(message.optionId ? { outcome: { outcome: "selected", optionId: message.optionId } } : { outcome: { outcome: "cancelled" } });
        this.postChat(chat, { type: "permission-resolved", id: message.id });
        this.postChats();
        return;
      }
      case "answer-question":
        return this.answerQuestion(message);
      case "get-account":
        return this.postAccount(from);
      case "sign-in":
        return this.signIn();
      case "review-open":
        return this.openPrism(message.reviewId, message.fresh, message.saved, from.panel?.viewColumn);
      case "review-start": {
        const flow = this.prisms.get(message.reviewId);
        // A card's review waits for an idle chat, so the hidden prompt at its end finds one (the card can be up while a turn still runs).
        if (flow?.chatId && this.chats.get(flow.chatId)?.status !== "idle") return;
        return flow?.start(message.source);
      }
      case "prism-open": {
        const chat = this.chats.get(message.chatId);
        return chat ? this.openChatPrism(chat, { kind: "uncommitted" }) : undefined;
      }
      case "review-model":
        return this.prisms.get(message.reviewId)?.setModel(message.role, message.model, message.level);
      case "review-remote":
        return typeof message.remote === "string" ? this.prisms.get(message.reviewId)?.setRemote(message.remote) : undefined;
      case "review-cancel":
        return this.prisms.get(message.reviewId)?.cancel();
      case "review-close":
        return this.prisms.get(message.reviewId)?.close();
      case "review-dispose": {
        const flow = this.prisms.get(message.reviewId);
        const home = this.prismHome.get(message.reviewId);
        flow?.dispose();
        this.prisms.delete(message.reviewId);
        this.prismHome.delete(message.reviewId);
        if (home?.panel && !this.editorChat(home)) home.panel.dispose();
        const chat = flow?.chatId ? this.chats.get(flow.chatId) : undefined;
        if (!chat) return;
        // A closed card ends Prism in the chat: no pick step comes back, and the held messages go out.
        this.postChat(chat, { type: "prism-closed", reviewId: message.reviewId });
        this.sendQueued(chat);
        return;
      }
      case "review-send":
        return this.prisms.get(message.reviewId)?.send();
      case "set-gitlab-token":
        return this.setGitlabToken();
      case "clear-gitlab-token":
        return this.clearGitlabToken();
      case "set-api-key":
        return this.setApiKey();
      case "clear-api-key":
        return this.clearApiKey();
      case "insert-code":
        return this.insertCode(message.code);
      case "apply-code": {
        const chat = this.chats.get(message.chatId);
        if (!chat) return;
        if (chat.status !== "idle") return void vscode.window.showInformationMessage("beam: wait for the current turn to end, or stop it.");
        await this.setOption(chat, "mode", "agent");
        return this.prompt(applyCodePrompt(message.code, message.language), [], chat.id);
      }
      case "dropped":
        return this.attachFiles(message.uris.map((uri) => (/^[a-z][a-z0-9+.-]+:\/\//i.test(uri) ? vscode.Uri.parse(uri) : vscode.Uri.file(uri))));
      case "drop-files":
        return this.saveDropped(message.files);
      case "theme-changed": {
        const theme = await loadColorTheme(message.themeId).catch((error: unknown) => {
          this.output.appendLine(`[theme] ${message.themeId}: ${describeError(error)}`);
          return null;
        });
        this.post({ type: "theme", theme }, from);
        // The icon theme can have a light variant, so it follows the color theme.
        return this.postIconTheme(from);
      }
      case "open-file":
        return this.openFile(message.path);
      case "open-diff":
        return this.openDiff(message.turn, message.path);
      case "revert":
        return this.writeBack(message.chatId, message.turn, message.paths, "revert");
      case "reapply":
        return this.writeBack(message.chatId, message.turn, message.paths, "reapply");
      case "toggle-maximize":
        if (!from.panel) return;
        from.panel.reveal(undefined, false);
        void vscode.commands.executeCommand("workbench.action.toggleMaximizeEditorGroup");
        return;
    }
  }

  /** The user's choice for a message that they send while a turn runs. */
  private delivery(): Delivery {
    const saved = this.memory.get(ChatController.deliveryKey);
    return isDelivery(saved) ? saved : DEFAULT_DELIVERY;
  }

  /** The commands and skills that beam puts in front of every message. An older save holds one name as a string. */
  private pinned(): string[] {
    return cleanNames(this.memory.get(ChatController.pinnedKey));
  }

  private multitask(): boolean {
    return this.memory.get(ChatController.multitaskKey) === true;
  }

  /** The `beam.coauthor.commits` setting. Anything but `true` (also an unset value) removes Cursor's `Co-authored-by` trailer from the agent's commits. */
  private coauthorCommits(): boolean {
    return vscode.workspace.getConfiguration("beam").get<boolean>("coauthor.commits") === true;
  }

  private async postAccount(to?: Surface): Promise<void> {
    this.post({ type: "account", account: await readCliAccount(resolveAgentPath(vscode.workspace.getConfiguration("beam").get<string>("agentPath"))) }, to);
  }

  postSettings(to?: Surface): void {
    const config = vscode.workspace.getConfiguration("beam");
    this.post({
      type: "settings",
      settings: {
        coauthorCommits: this.coauthorCommits(),
        model: config.get<string>("model") ?? "",
        agentPath: config.get<string>("agentPath") ?? "",
        accentColor: config.get<string>("accentColor") ?? "",
        doodle: config.get<boolean>("doodle") !== false,
        whip: config.get<boolean>("whip") !== false,
      },
    }, to);
  }

  private postQueue(chat: ChatSession): void {
    this.postChat(chat, { type: "queue", items: chat.queued.filter((queued) => !queued.quiet).map(({ id, text, delivery }) => ({ id, text, delivery })) });
  }

  /**
   * A message that would edit the agent root while another chat edits it asks for a git worktree first. Returns true when this took the message: it went to a new chat in a worktree, or back into the input box.
   * Not asked: Build, Apply, the to-do nudge, and a message in a chat that has its own worktree. A root that is not a git top level has no offer.
   */
  private async askWorktree(chat: ChatSession, text: string, attachments: Attachment[]): Promise<boolean> {
    const root = this.agentRoot;
    if (chat.status !== "idle" || this.chatPrism(chat)?.running || chat.allowShared || chat.root || !root || !blockingChat(chat, this.chats.values()) || !(await canWorktree(root.path))) return false;
    // The offer is a permission card in the thread. Cancel, and any other end of the card, give the text back.
    const id = String(this.nextPermissionId++);
    const card = {
      type: "permission" as const,
      id,
      title: "Another agent is working in this folder. Run this task in a new worktree?",
      options: [
        { optionId: "worktree", name: "New worktree", kind: "allow_once" },
        { optionId: "here", name: "Run here", kind: "allow_always" },
        { optionId: "cancel", name: "Cancel", kind: "reject_once" },
      ],
    };
    this.postChat(chat, card);
    const response = await new Promise<acp.RequestPermissionResponse>((resolve) => {
      chat.pendingPermissions.set(id, { resolve, wants: "Choose a worktree or this folder", card });
      this.postChats();
    });
    const choice = response.outcome.outcome === "selected" ? response.outcome.optionId : undefined;
    if (!this.chats.has(chat.id)) return true;
    if (choice === "here") {
      chat.allowShared = true;
      return false;
    }
    if (choice === "worktree" && (await this.openWorktreeChat(root.path, text, attachments, this.editors.get(chat.id)?.panel?.viewColumn))) {
      // The message lives in the worktree tab now, so this tab goes, and its chat leaves the history.
      const sessionId = chat.knownSessionId;
      this.closeChat(chat.id);
      if (sessionId && !this.emptySessions.has(sessionId)) await this.hideSession(sessionId);
      return true;
    }
    // shortcut: a token comes back as plain text and its attachment as a second token or a chip, because the input box keeps no draft to restore; add a draft message when this annoys.
    if (text) this.post({ type: "insert", text }, this.surfaceOf(chat.id));
    if (attachments.length) this.post({ type: "attach", attachments }, this.surfaceOf(chat.id));
    return true;
  }

  /** A new tab with its own worktree and agent process, which gets the message. With `column` (the asking chat is in an editor tab), a new editor tab in that group. */
  private async openWorktreeChat(root: string, text: string, attachments: Attachment[], column?: vscode.ViewColumn): Promise<boolean> {
    const tab = column === undefined ? this.openChat(false) : this.openEditor(column);
    if (!tab) return false;
    const name = worktreeName(splitSkills(text, this.commands).text || text);
    try {
      const dir = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "beam: creating a worktree" }, () => createWorktree(root, name));
      tab.root = worktreeRoot(dir);
    } catch (error) {
      this.output.appendLine(`[worktree] ${describeError(error)}`);
      void vscode.window.showErrorMessage(`beam couldn't create a worktree: ${describeError(error)}`);
      this.closeChat(tab.id);
      return false;
    }
    this.postChat(tab, { type: "note", text: `Worktree .beamworktree/${name} on branch beam/${name}, from HEAD. Uncommitted changes of the main checkout are not in it.` });
    void this.prompt(text, attachments, tab.id);
    return true;
  }

  /**
   * A message that the user sends while the chat works. `queue` waits for the end of the turn. `interrupt` stops the turn at once and goes first.
   * `steer` goes first too, but waits until no thought or tool call is in flight: the first tool call that finishes with nothing else open (`steerWhenReady`) ends the turn, and the end of the turn sends the message. Nothing in flight is cut off.
   */
  private async interject(chat: ChatSession, text: string, attachments: Attachment[], delivery: Delivery, quiet = false): Promise<void> {
    chat.queued = enqueue(chat.queued, { id: this.nextQueued++, text, attachments, delivery, ...(quiet ? { quiet: true } : {}) });
    this.postQueue(chat);
    if (delivery === "interrupt") await this.cancel(chat);
  }

  /** Ends the turn for a waiting steering message once every tool call and subagent has finished. Called after each tool call update. */
  private steerWhenReady(chat: ChatSession): void {
    if (chat.status !== "running" || chat.steerCut || chat.openTools.size || chat.runningSubagents) return;
    if (chat.queued[0]?.delivery !== "steer") return;
    chat.steerCut = true;
    void this.cancel(chat);
  }

  /** Keeps `ChatSession.openTools` current. */
  private trackOpen(chat: ChatSession, key: string, status: string): void {
    chat.toolRan = true;
    if (status === "pending" || status === "in_progress") chat.openTools.add(key);
    else chat.openTools.delete(key);
  }

  /** Sends the first queued message once the turn has ended. The steer and interrupt messages at the front (`enqueue` keeps them there) go together as one prompt. */
  private sendQueued(chat: ChatSession): void {
    const head = chat.queued[0];
    if (chat.closed || chat.status !== "idle" || !head) return;
    const count = head.delivery === "queue" ? 1 : chat.queued.filter((queued) => queued.delivery !== "queue").length;
    const batch = chat.queued.splice(0, count);
    this.postQueue(chat);
    const text = batch.map((queued) => queued.text).join("\n\n");
    const steer = batch.some((queued) => queued.delivery === "steer") ? "steer" : head.delivery === "interrupt" ? "interrupt" : false;
    const quiet = batch.every((queued) => queued.quiet);
    void this.prompt(text, batch.flatMap((queued) => queued.attachments), chat.id, steer, quiet);
  }

  /** Sends a message in a chat. `chatId` defaults to the active chat. A chat that is not idle ignores it. `steer`: the agent gets the text with a note that the user stopped it to steer or to interrupt, with the messages of the stopped turns. `quiet`: the thread does not show the message (the build prompt of a plan). */
  async prompt(text: string, attachments: Attachment[] = [], chatId?: string, steer: false | StopKind = false, quiet = false): Promise<void> {
    this.ensureChat();
    const chat = this.chats.get(chatId ?? this.activeId);
    if (!chat || chat.status !== "idle") return;
    // Prism reads the changes while the chat waits: the message joins the queue and goes when the review ends (`prismEnded`). Only the Cancel of the card stops the review.
    if (this.chatPrism(chat)?.running) {
      chat.queued = enqueue(chat.queued, { id: this.nextQueued++, text, attachments, delivery: "queue" });
      return this.postQueue(chat);
    }
    // A message of the user's own replaces the answer to an open `ask_user` card.
    if (!quiet) this.closeDetachedQuestions(chat);
    chat.stopRequested = false;
    chat.steerCut = false;
    chat.openTools.clear();
    chat.toolRan = false;
    // Any message of the user's after a stopped or failed turn repeats the turns before it, with their attachments; a turn that ended starts the list again.
    const kind = steer || (chat.stoppedTexts.length > 0 && !quiet ? (chat.turnFailed ? "failed" : "interrupt") : undefined);
    const stopped = kind ? chat.stoppedTexts : [];
    let blocks = kind ? chat.stoppedBlocks : [];
    chat.stoppedTexts = [];
    chat.stoppedBlocks = [];
    chat.turnFailed = false;
    // The thread shows what the CLI gets, so the pinned command is visible, and a replay of the chat reads the same.
    // A steering note goes first and the CLI runs a slash command only at the start of the prompt, so a steer keeps the plain text: the stopped turn started with the command already.
    const steering = !!kind && stopped.length > 0;
    const asking = !steering && !this.modelsAsked && chat.options.find((option) => option.id === "mode")?.currentValue === "plan";
    const sent = steering ? text : pinnedText(this.pinned(), withPlanModels(withMultitask(quiet ? text : withAskNote(text), this.multitask()), asking), this.commands);
    chat.listing = stripPlanModels(sent) !== sent;
    chat.listed = "";
    if (chat.listing) this.modelsAsked = true;
    const skills = splitSkills(sent, this.commands);
    const title = chat.titled ? undefined : titleFromMessage(splitSkills(text, this.commands).text || text);
    if (title) {
      chat.title = title;
      chat.titled = true;
      chat.leadSkills = skills.skills;
      chat.keepTitle = chat.listing || withMultitask(text, this.multitask()) !== text;
    }
    const split = splitMultitask(stripPlanModels(skills.text));
    const shown = { ...split, text: stripAskNote(split.text) };
    if (!quiet) this.postChat(chat, { type: "user", text: shown.text, skills: skills.skills, ...(shown.multitask ? { multitask: true } : {}), attachments });
    chat.step = "Thinking";
    chat.outcome = undefined;
    chat.reply = new RunText();
    this.setStatus(chat, "starting");
    let stopReason: string | undefined;
    let failed = false;
    try {
      const { agent, sessionId } = await this.ensureSession(chat);
      const root = this.rootPath(chat);
      blocks = [...(await promptBlocks(steering ? steerPrompt(text, stopped, kind) : sent, attachments, root, pasteDir(sessionId))), ...blocks];
      if (chat.closed) return;
      // The CLI edits files without asking, so the snapshot must exist before the prompt is sent.
      chat.review = await this.startReview(chat, root);
      // The chat closed while the session or the snapshot was being made.
      if (chat.closed) return;
      // The user stopped the chat before the prompt was sent. The CLI has no turn to cancel yet, so the prompt must not start one.
      if (chat.stopRequested) {
        stopReason = "cancelled";
        this.postChat(chat, { type: "turn-end", stopReason });
        return;
      }
      // Only a prompt that is sent makes the CLI store the session, so a chat that closes first leaves its session listed as empty.
      this.emptySessions.delete(sessionId);
      this.setStatus(chat, "running");
      chat.usageTimer = setInterval(() => void this.refreshUsage(chat, true), ChatController.usagePollMs);
      stopReason = await this.sendPrompt(chat, agent, sessionId, blocks);
      this.postChat(chat, { type: "turn-end", stopReason, ...(chat.steerCut && stopReason === "cancelled" ? { steered: true } : {}) });
    } catch (error) {
      failed = true;
      this.output.appendLine(`[prompt] ${describeError(error)}`);
      this.postChat(chat, this.errorFor(chat, error));
    } finally {
      clearInterval(chat.usageTimer);
      this.resolveAllPending(chat, true);
      this.finishSubagents(chat);
      await this.finishReview(chat);
      this.learnAllowed(chat);
      const unseen = this.endTurn(chat, stopReason, failed);
      if (stopReason === "cancelled" || failed) {
        chat.stoppedTexts = [...stopped, text].slice(-3);
        chat.stoppedBlocks = blocks.filter((block) => block.type !== "text");
      }
      chat.turnFailed = failed;
      this.setStatus(chat, "idle");
      void this.refreshUsage(chat);
      // A chat with a queued message is not finished.
      if (unseen && !chat.queued.length) this.notify(chat, "finished");
      const build = chat.buildPlan;
      const subagent = chat.subagentBuild;
      const prism = chat.prismStart;
      chat.buildPlan = false;
      chat.subagentBuild = undefined;
      chat.prismStart = undefined;
      const ended = stopReason === "end_turn" && !failed && !chat.closed;
      // Drop any quiet whip steer if the turn already finished cleanly so it never starts a new turn after the job is done.
      if (ended && chat.queued.some((queued) => queued.quiet)) {
        chat.queued = chat.queued.filter((queued) => !queued.quiet);
        this.postQueue(chat);
      }
      // The plan's own turn goes first; a message that the user queued meanwhile follows the build turn. A Prism review holds the queue until its report.
      if (build && ended) void this.implementPlan(chat, subagent);
      else if (!(prism && ended && this.startChatPrism(chat, prism))) {
        if (!chat.queued.length) chat.whipped = false;
        this.sendQueued(chat);
      }
    }
  }

  private async implementPlan(chat: ChatSession, build?: ChatSession["subagentBuild"]): Promise<void> {
    await this.setOption(chat, "mode", "agent");
    if (!build) return this.prompt(BUILD_PROMPT, [], chat.id, false, true);
    return this.prompt(buildSubagentPrompt(build.model), [planAttachment(build.card)], chat.id, false, true);
  }

  /** Reads the chat's context usage from the CLI's store and sends it when it changed. A failed read keeps the last value. A poll skips its read while an earlier read is still running; the read at the end of a turn never does, because it must see the final write. */
  private async refreshUsage(chat: ChatSession, poll = false): Promise<void> {
    const sessionId = chat.knownSessionId;
    if (!sessionId || chat.closed || (poll && chat.usageReading)) return;
    const read = ++chat.usageRead;
    chat.usageReading = true;
    let usage: ContextUsage | null;
    try {
      usage = await this.usageReader({ configDir: configDir(), sessionId, wasmPath: path.join(this.extensionUri.fsPath, "dist", "sql-wasm.wasm") });
    } finally {
      if (read === chat.usageRead) chat.usageReading = false;
    }
    if (!usage || read !== chat.usageRead || chat.closed || chat.knownSessionId !== sessionId) return;
    if (JSON.stringify(usage) === JSON.stringify(chat.usage)) return;
    chat.usage = usage;
    this.postChat(chat, { type: "usage", usage });
  }

  /** Sets how the turn ended, and whether the user has not seen it. A turn that the user stopped is not news. */
  private endTurn(chat: ChatSession, stopReason: string | undefined, failed: boolean): boolean {
    if (chat.closed) return false;
    chat.outcome = finishedStep(chat.reply.text, stopReason, failed);
    chat.step = undefined;
    if (stopReason === "cancelled" || !this.isBackground(chat)) return false;
    chat.unread = true;
    return true;
  }

  /** The chat is not the tab that the user looks at: another tab is active, the panel is hidden, or the window has no focus. */
  private isBackground(chat: ChatSession): boolean {
    const surface = this.surfaceOf(chat.id);
    return this.activeOf(surface) !== chat || !this.watching(surface);
  }

  private watching(surface = this.sidebar): boolean {
    return (surface.panel ? surface.panel.visible : surface.view?.visible === true) && vscode.window.state.focused;
  }

  /** A toast in the panel of the chat, or a VS Code notification while that panel is hidden or the window has no focus. */
  private notify(chat: ChatSession, kind: "waiting" | "finished"): void {
    if (chat.closed) return;
    if (this.watching(this.surfaceOf(chat.id))) return this.post({ type: "alert", chatId: chat.id, kind });
    const text = kind === "finished" ? `${chat.title} finished` : `${chat.title} needs your approval`;
    void vscode.window.showInformationMessage(text, "View").then((choice) => {
      if (choice === "View") void this.reveal(chat.id);
    });
  }

  private async reveal(chatId: string): Promise<void> {
    this.switchChat(chatId);
  }

  private async cancel(chat: ChatSession): Promise<void> {
    chat.abortRetry?.();
    if (chat.status === "starting") chat.stopRequested = true;
    if (chat.agent && chat.sessionId) {
      await chat.agent.cancel(chat.sessionId).catch((error: unknown) => this.output.appendLine(`[cancel] ${describeError(error)}`));
    }
    this.resolveAllPending(chat);
    this.postChats();
  }

  /**
   * Sends the prompt. After `resource_exhausted` it waits and sends the same prompt again, at most `retryDelays.length` times.
   * It retries only a turn without tool calls, because a retry could repeat edits; the CLI's own history of the failed turn is UNVERIFIED.
   */
  private async sendPrompt(chat: ChatSession, agent: AgentProcess, sessionId: string, blocks: acp.ContentBlock[]): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await agent.prompt(sessionId, blocks)).stopReason;
      } catch (error) {
        const delay = ChatController.retryDelays[attempt];
        if (delay === undefined || chat.toolRan || chat.closed || !isResourceExhausted(describeError(error))) throw error;
        this.output.appendLine(`[prompt] ${describeError(error)}; retry ${attempt + 1} of ${ChatController.retryDelays.length} in ${delay} ms`);
        this.postChat(chat, { type: "note", text: retryNote(delay, attempt + 1, ChatController.retryDelays.length) });
        chat.step = "Waiting to retry";
        this.postChats();
        if (!(await this.waitToRetry(chat, delay))) return "cancelled";
      }
    }
  }

  /** Resolves `true` after `ms`, or `false` when `abortRetry` ends the wait first. */
  private waitToRetry(chat: ChatSession, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (retry: boolean) => {
        clearTimeout(timer);
        chat.abortRetry = undefined;
        resolve(retry);
      };
      const timer = setTimeout(() => finish(true), ms);
      chat.abortRetry = () => finish(false);
    });
  }

  /** The turn of a chat that closes or restarts. */
  private stopTurn(chat: ChatSession): void {
    chat.abortRetry?.();
    if (chat.agent && chat.sessionId && isRunning(chat.status)) void chat.agent.cancel(chat.sessionId).catch(() => undefined);
    this.resolveAllPending(chat);
  }

  private async startReview(chat: ChatSession, root: string): Promise<TurnReview> {
    const id = `turn-${this.nextTurn++}`;
    // The window opens before the snapshot, so a chat that finishes while the snapshot is taken sees this turn.
    const window: TurnWindow = { id, chatId: chat.id, start: ++this.clock };
    this.windows.set(id, window);
    chat.reviewIds.add(id);
    const snapshot = await Snapshot.take(root).catch((error: unknown) => {
      this.output.appendLine(`[review] no git snapshot of ${root}; the review uses the copy read when each edit's path arrives and misses files that shell commands change: ${describeError(error)}`);
      return undefined;
    });
    const review = new TurnReview(id, snapshot);
    window.review = review;
    if (chat.closed) this.windows.delete(id);
    else this.reviews.set(id, review);
    return review;
  }

  private async finishReview(chat: ChatSession): Promise<void> {
    const review = chat.review;
    chat.review = undefined;
    if (!review) return;
    const changes = await review.finish().catch((error: unknown) => {
      this.output.appendLine(`[review] ${describeError(error)}`);
      return [];
    });
    if (review.scanError) this.output.appendLine(`[review] couldn't look for files that changed without an edit tool call: ${describeError(review.scanError)}`);
    const window = this.windows.get(review.id);
    if (window) window.end = ++this.clock;
    // A closed chat or a restart during the turn cleared the review.
    if (changes.length && this.reviews.has(review.id)) this.postChanges(chat, review, true);
    if (window) {
      // Cards of chats that finished earlier but ran at the same time get the warning for files that this turn touched.
      for (const other of [...this.windows.values()]) {
        if (other === window || other.end === undefined || !other.review?.changes.length || !overlaps(window, other)) continue;
        const owner = this.chats.get(other.chatId);
        if (owner) this.postChanges(owner, other.review, false, true);
      }
    }
    this.pruneWindows();
  }

  /** A finished window matters only to turns that were already running when it ended. */
  private pruneWindows(): void {
    const running = [...this.windows.values()].filter((window) => window.end === undefined);
    for (const [id, window] of this.windows) {
      if (window.end !== undefined && !running.some((other) => other.start < window.end!)) this.windows.delete(id);
    }
  }

  /** `latest`: this card belongs to the chat's newest turn that changed files, whose line counts the summary shows. `onlyIfNew`: post only when the card gets a new shared file. */
  private postChanges(chat: ChatSession, review: TurnReview, latest = false, onlyIfNew = false): void {
    const known = this.sharedFiles.get(review.id) ?? new Set<string>();
    const before = known.size;
    const window = this.windows.get(review.id);
    if (window) {
      const others = [...this.windows.values()].map(toReviewWindow);
      for (const file of sharedWith(toReviewWindow(window), others, review.changes.map((change) => change.path))) known.add(file);
    }
    this.sharedFiles.set(review.id, known);
    if (onlyIfNew && known.size === before) return;
    if (latest) chat.changesTurn = review.id;
    const files = review.info();
    if (chat.changesTurn === review.id) ({ added: chat.added, removed: chat.removed } = changedLines(files, known));
    this.postChat(chat, { type: "changes", turn: review.id, files, omitted: review.omitted || undefined, sharedWith: known.size ? [...known] : undefined });
    this.postChats();
  }

  /** Adds the files of an edit tool call to the running turn's review. Returns the turn of the edit. */
  private trackEdit(chat: ChatSession, key: string, tool: ToolInfo, update: acp.ToolCall | acp.ToolCallUpdate): string | undefined {
    if (chat.review && EDIT_KINDS.has(tool.kind)) {
      for (const file of tool.locations ?? []) chat.review.track(file);
      for (const file of createdFiles(update, this.toolRoot(chat))) chat.review.track(file, true);
      chat.editTurns.set(key, chat.review.id);
    }
    return chat.editTurns.get(key);
  }

  private postTool(chat: ChatSession, key: string, id: string, tool: ToolInfo, turn: string | undefined): void {
    const edit = chat.editChanges.get(key);
    this.postChat(chat, { type: "tool", id, ...tool, ...(edit ? { edit } : {}), turn });
  }

  /** A replayed edit has no live review and no copies of files, so its change comes from the `diff` entry of the CLI's completed update (`changeFromDiff`). */
  private replayedEdit(chat: ChatSession, key: string, tool: ToolInfo, update: acp.ToolCall | acp.ToolCallUpdate): void {
    if (chat.review || tool.status !== "completed" || !EDIT_KINDS.has(tool.kind) || chat.editChanges.has(key)) return;
    for (const block of update.content ?? []) {
      if (block.type !== "diff") continue;
      chat.editChanges.set(key, changeFromDiff(block));
      return;
    }
  }

  /** Reads what a completed edit changed, so its card shows its own diff while the turn still runs. Edits of subagents and of a replay have no card diff. */
  private readEdit(chat: ChatSession, key: string, id: string, tool: ToolInfo): void {
    const review = chat.review;
    const file = tool.locations?.[0];
    if (!review || !file || tool.status !== "completed" || !EDIT_KINDS.has(tool.kind) || chat.editReads.has(key)) return;
    chat.editReads.add(key);
    review.edited(file).then(
      (edit) => {
        chat.editChanges.set(key, edit);
        const current = chat.tools.get(key);
        if (current && !chat.closed) this.postTool(chat, key, id, current, chat.editTurns.get(key));
      },
      (error: unknown) => this.output.appendLine(`[review] couldn't read the change of ${file}: ${describeError(error)}`),
    );
  }

  /**
   * The CLI reports a shell command that it left running in the background as a completed tool call without output, the same as a quick foreground one.
   * Only the CLI's terminal file of the shell (`<project dir>/terminals/<shell ID>.txt`, background shells only) tells them apart, so beam reads it until the shell ends.
   */
  private watchShell(chat: ChatSession, key: string, id: string, tool: ToolInfo): void {
    if (tool.kind !== "execute" || chat.status === "loading") return;
    if (!chat.shellStarts.has(key)) chat.shellStarts.set(key, Date.now());
    if (tool.status !== "completed" || !tool.command) return;
    const since = (chat.shellStarts.get(key) ?? Date.now()) - 1000;
    chat.shellStarts.delete(key);
    const command = tool.command;
    void (async () => {
      const dir = path.join(projectDir(this.rootPath(chat)), "terminals");
      let shell = (await findShell(dir, command, since, chat.shellFiles)) ?? (await sleep(2000).then(() => findShell(dir, command, since, chat.shellFiles)));
      if (shell) {
        chat.shellFiles.add(shell.file);
        chat.shellFileOf.set(id, shell.file);
      }
      while (shell && !chat.closed) {
        const current = chat.tools.get(key);
        if (!current) return;
        const next: ToolInfo = { ...current, background: shell.status, output: shell.output || current.output, detail: shell.exitCode ? `exit code ${shell.exitCode}` : current.detail };
        chat.tools.set(key, next);
        this.postTool(chat, key, id, next, chat.editTurns.get(key));
        if (shell.status !== "running") return;
        await sleep(ChatController.usagePollMs);
        shell = await readShellFile(shell.file);
      }
    })().catch((error: unknown) => this.output.appendLine(`[shell] couldn't read the background shell of ${command}: ${describeError(error)}`));
  }

  private async openDiff(turn: string, file: string): Promise<void> {
    const uri = vscode.Uri.file(file);
    const before = await this.reviews.get(turn)?.before(file);
    if (before === undefined) {
      void vscode.window.showInformationMessage(`beam has no copy of ${this.displayPath(uri)} from before the turn, so it can't show a diff.`);
      return;
    }
    const left = uri.with({ scheme: ChatController.beforeScheme, query: new URLSearchParams({ turn }).toString() });
    const exists = await vscode.workspace.fs.stat(uri).then(
      () => true,
      () => false,
    );
    const right = exists ? uri : uri.with({ scheme: ChatController.beforeScheme, query: "" });
    await vscode.commands.executeCommand("vscode.diff", left, right, `${path.basename(file)} (before the turn ↔ now)`);
  }

  /** Revert writes the contents from before the turn, reapply the contents from the end of the turn. */
  private async writeBack(chatId: string, turn: string, paths: string[], action: "revert" | "reapply"): Promise<void> {
    const chat = this.chats.get(chatId);
    if (!chat) return;
    if (chat.status !== "idle") return void vscode.window.showInformationMessage("beam: wait for the current turn to end, or stop it.");
    const review = this.reviews.get(turn);
    if (!review) return;
    const reapply = action === "reapply";
    const changes = review.changes.filter((change) => paths.includes(change.path) && change.before !== undefined && change.reverted === reapply);
    if (!changes.length) return;
    const names = (list: FileChange[]) => list.map((change) => this.displayPath(vscode.Uri.file(change.path))).join(", ");

    // VS Code would keep the unsaved text in the editor over the written file.
    const dirty = changes.filter((change) => vscode.workspace.textDocuments.some((document) => document.isDirty && document.uri.fsPath === change.path));
    if (dirty.length) return void vscode.window.showWarningMessage(`beam: save or discard your unsaved changes in ${names(dirty)} first.`);

    const verb = reapply ? "Reapply" : "Revert";
    const current = new Map(await Promise.all(changes.map(async (change) => [change, await readContent(change.path)] as const)));
    const changedSince = changes.filter((change) => !sameContent(current.get(change), reapply ? change.before : change.after));
    if (changedSince.length) {
      const answer = await vscode.window.showWarningMessage(`${names(changedSince)} changed after the turn. ${verb} anyway? The later changes are lost.`, { modal: true }, verb);
      if (answer !== verb) return;
    } else if (changes.length > 1) {
      const answer = await vscode.window.showWarningMessage(`${verb} ${changes.length} files to their state ${reapply ? "at the end of" : "before"} the turn?`, { modal: true }, verb);
      if (answer !== verb) return;
    }

    for (const change of changes) {
      const target = reapply ? change.after : change.before;
      try {
        if (target !== undefined && !sameContent(current.get(change), target)) await writeContent(change.path, target);
        change.reverted = !reapply;
      } catch (error) {
        this.output.appendLine(`[review] ${action} ${change.path}: ${describeError(error)}`);
        void vscode.window.showErrorMessage(`beam: couldn't ${action} ${names([change])}: ${describeError(error)}`);
      }
    }
    this.postChanges(chat, review);
  }

  /** The agent process of a chat. It starts at the chat's first need, and concurrent callers share the start. */
  private ensureAgent(chat: ChatSession): Promise<AgentProcess> {
    const root = this.resolveRoot();
    if (!root) return Promise.reject(new Error("Open a folder or workspace first."));
    // No await before this line: `disposeAgents` clears the sessions of the chats, and `ensureSession` stores a session only after `startSession` reaches its first await.
    if (this.agentRoot && this.agentRoot.path !== root.path) this.disposeAgents();
    if (chat.agent) return Promise.resolve(chat.agent);
    if (chat.agentStart) return chat.agentStart;

    const generation = this.agentGeneration;
    const start = this.startAgent(chat, chat.root ?? root, generation);
    chat.agentStart = start;
    const done = () => {
      if (chat.agentStart === start) chat.agentStart = undefined;
    };
    start.then(done, done);
    return start;
  }

  private async startAgent(chat: ChatSession, root: AgentRoot, generation: number): Promise<AgentProcess> {
    const agentPath = await this.readyCli();
    // Before the start: the CLI reads `mcp-approvals.json` once, when its process starts.
    const mcp = await checkMcpApprovals(root.path).catch(() => undefined);
    if (mcp) void this.warnUnapprovedMcp(mcp, root, agentPath);
    void this.warnMcpLogin(root, agentPath);
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    // A worktree chat must not see the main checkout, which is one of those folders.
    const addDirs = chat.root ? [] : foldersOutsideRoot(root.path, folders).flatMap((folder) => ["--add-dir", folder]);
    const apiKey = await this.secrets.get(ChatController.apiKeySecret).then(undefined, (error: unknown) => {
      this.output.appendLine(`[api-key] couldn't read the key from the secret storage: ${describeError(error)}`);
      return undefined;
    });
    this.output.appendLine(`[agent] starting for ${chat.id} in ${root.path} (${root.source}${root.marker ? `: ${root.marker}` : ""})${apiKey ? " with the API key from beam" : ""}`);
    let agent: AgentProcess | undefined;
    // Rules, AGENTS.md and approved shell commands follow the process cwd, not the ACP session cwd.
    agent = await AgentProcess.start({
      agentPath,
      cwd: root.path,
      args: addDirs,
      apiKey,
      pidFile: this.agentsFile,
      coauthorCommits: this.coauthorCommits(),
      onEvent: (event) => this.onAgentEvent(event, agent, chat),
      requestPermission: (request) => this.requestPermission(request),
      extensionRequest: (method, params) => this.extensionRequest(method, params, chat),
    });
    if (generation !== this.agentGeneration || chat.closed) {
      agent.dispose();
      throw new Error(chat.closed ? "The chat was closed while its agent was starting." : "beam restarted the agent while it was starting.");
    }
    chat.agent = agent;
    // A worktree chat leaves the window's agent root alone, which the other chats and the history use.
    this.agentRoot = chat.root ? (this.agentRoot ?? this.resolveRoot()) : root;
    this.usesApiKey = Boolean(apiKey);
    this.postChats();
    return agent;
  }

  /** `agent` asks the user to approve a project's MCP servers, `agent acp` has no such question and skips them without a word, so beam says it. */
  private async warnUnapprovedMcp(check: McpApprovalCheck, root: AgentRoot, agentPath: string): Promise<void> {
    const key = `${check.projectRoot}\n${check.unapproved.join("\n")}`;
    if (this.mcpWarned.has(key)) return;
    this.mcpWarned.add(key);
    const names = check.unapproved.map((name) => `"${name}"`).join(", ");
    this.output.appendLine(`[mcp] not approved in ${check.projectRoot}, so the CLI skips them over ACP: ${check.unapproved.join(", ")}`);
    const plural = check.unapproved.length > 1;
    const choice = await vscode.window.showWarningMessage(`The MCP server${plural ? "s" : ""} ${names} in .cursor/mcp.json ${plural ? "are" : "is"} not approved, so the agent can't use ${plural ? "them" : "it"}. MCP servers can run code on your machine.`, "Approve");
    if (choice !== "Approve") return;
    try {
      for (const name of check.unapproved) await approveMcpServer(agentPath, root.path, name);
    } catch (error) {
      this.output.appendLine(`[mcp] couldn't approve: ${describeError(error)}`);
      void vscode.window.showErrorMessage(`beam couldn't approve the MCP server: ${describeError(error)}. Run \`agent\` in ${check.projectRoot} and approve it there.`);
      return;
    }
    const restart = await vscode.window.showInformationMessage(`Approved ${names}. New chats use ${plural ? "them" : "it"}; open chats need a restart of the agent, which closes them.`, "Restart agent");
    if (restart === "Restart agent") this.restart();
  }

  /** The CLI keeps MCP logins per folder and `agent acp` cannot log in, so a server that works in the IDE can stay at "needs auth" in beam. Once per agent root and beam run. */
  private async warnMcpLogin(root: AgentRoot, agentPath: string): Promise<void> {
    const key = `login\n${root.path}`;
    if (this.mcpWarned.has(key)) return;
    this.mcpWarned.add(key);
    const names = await listLoginNeeded(agentPath, root.path);
    if (!names.length) return;
    this.output.appendLine(`[mcp] no login in ${root.path}, so the agent can't use: ${names.join(", ")}`);
    const plural = names.length > 1;
    const choice = await vscode.window.showWarningMessage(`The MCP server${plural ? "s" : ""} ${names.map((name) => `"${name}"`).join(", ")} ${plural ? "need" : "needs"} a login for ${root.path}. The Cursor CLI keeps its own login for each folder, apart from the IDE's.`, "Log in");
    if (choice !== "Log in") return;
    for (const name of names) {
      const call = cliCall(agentPath, ["mcp", "login", name]);
      const terminal = call.shell
        ? vscode.window.createTerminal({ name: `beam: log in to ${name}`, cwd: root.path })
        : vscode.window.createTerminal({ name: `beam: log in to ${name}`, cwd: root.path, shellPath: call.file, shellArgs: call.args, env: call.env });
      if (call.shell) terminal.sendText(call.file);
      terminal.show();
      const closed = vscode.window.onDidCloseTerminal(async (done) => {
        if (done !== terminal) return;
        closed.dispose();
        if (call.shell || done.exitStatus?.code !== 0) return;
        const restart = await vscode.window.showInformationMessage(`Logged in to "${name}". New chats use it; open chats need a restart of the agent, which closes them.`, "Restart agent");
        if (restart === "Restart agent") this.restart();
      });
    }
  }

  private requireRoot(): string {
    if (!this.agentRoot) throw new Error("beam restarted the agent.");
    return this.agentRoot.path;
  }

  /** The base of a relative tool call path. An update handler must not throw, so no root gives the path as it is. */
  private toolRoot(chat: ChatSession): string {
    return chat.root?.path ?? this.agentRoot?.path ?? "";
  }

  /** The folder that this chat's agent works in: its worktree, else the agent root of the window. */
  private rootPath(chat: ChatSession): string {
    return chat.root?.path ?? this.requireRoot();
  }

  /** The CLI to start, after its version check. On Windows without `beam.agentPath`, beam installs it itself when it is missing or too old. */
  private async readyCli(): Promise<string> {
    const setting = vscode.workspace.getConfiguration("beam").get<string>("agentPath");
    const agentPath = resolveAgentPath(setting);
    const managed = process.platform === "win32" && (!setting || setting === "agent");
    if (managed && agentPath === "agent") return this.installCli("beam couldn't find the Cursor CLI.");
    let version: string;
    try {
      version = await readCliVersion(agentPath);
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") throw error;
      this.output.appendLine(`[agent] couldn't read the CLI version, so beam doesn't check it: ${describeError(error)}`);
      return agentPath;
    }
    this.output.appendLine(`[agent] Cursor CLI ${version}`);
    if (isCliTooOld(version)) {
      if (managed) return this.installCli(`This Cursor CLI is ${version}, and beam needs ${MIN_CLI_VERSION} or newer.`);
      throw new Error(`beam needs Cursor CLI ${MIN_CLI_VERSION} or newer, and this CLI is ${version}. Run \`agent update\` in a terminal, then send the message again.`);
    }
    return agentPath;
  }

  /** One install at a time: several chats can start at once. */
  private installCli(reason: string): Promise<string> {
    this.cliInstall ??= (async () => {
      const choice = await vscode.window.showInformationMessage(`${reason} beam can download it from Cursor (about 80 MB) and run it without PowerShell.`, "Install");
      if (choice !== "Install") throw new Error("beam needs the Cursor CLI. Send a message again to install it, or set `beam.agentPath`.");
      const installed = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Installing the Cursor CLI…" }, () => installCli(windowsCliDir()));
      this.output.appendLine(`[agent] installed the Cursor CLI at ${installed}`);
      return installed;
    })().finally(() => (this.cliInstall = undefined));
    return this.cliInstall;
  }

  /** One pending `session/new` or `session/load` per chat at a time, so a prompt sent during the warm-up uses the same session. */
  private ensureSession(chat: ChatSession, start = () => this.startSession(chat)): Promise<Session> {
    if (chat.session) return chat.session;
    const session = start().then(
      (started) => {
        if (chat.session === session) {
          chat.sessionId = started.sessionId;
          if (chat.keepTitle) this.rememberTitle(chat);
          this.postState(chat);
          // The CLI started a session, so an earlier "Authentication required" no longer holds.
          this.postChat(chat, { type: "signed-in" });
          this.postChats();
          // Here, not in `startSession`: a loaded session (restored tab, history, crash recovery) needs the catalog too, or `ensureExecutors` caches an empty list.
          this.ensureCatalog(chat);
        }
        return started;
      },
      (error: unknown) => {
        if (chat.session !== session) throw error;
        chat.session = undefined;
        this.postState(chat);
        // A waiting prompt reports the error itself. Without one, this was the warm-up, and the panel would otherwise show nothing.
        if (chat.status === "idle") this.postChat(chat, this.errorFor(chat, error));
        throw error;
      },
    );
    chat.session = session;
    this.postState(chat);
    return session;
  }

  private async startSession(chat: ChatSession): Promise<Session> {
    const lost = chat.lostSessionId;
    const fromSave = chat.fromSave;
    chat.fromSave = false;
    const agent = await this.ensureAgent(chat);
    if (lost && lost === chat.lostSessionId) {
      chat.lostSessionId = undefined;
      try {
        // The CLI gives a loaded session the model of its agent process (`initializeSessionState`), not the model the chat had. `resumeSession` sets the chat's own model again, and the mode of its options.
        return await this.resumeSession(chat, lost, true, fromSave ? undefined : chat.options);
      } catch (error) {
        if (error instanceof AgentExitError) throw error;
        this.output.appendLine(`[agent] couldn't load chat ${lost} after the ${fromSave ? "reload" : "restart"}: ${describeError(error)}`);
        this.postChat(chat, { type: "error", message: `beam couldn't continue this chat after ${fromSave ? "the window reloaded" : "the Cursor CLI restarted"} (${describeError(error)}). The agent starts a new chat and doesn't know the earlier messages.` });
      }
    }
    const session = await agent.newSession(this.rootPath(chat), await this.mcpServers(chat));
    this.emptySessions.add(session.sessionId);
    chat.tools.clear();
    chat.subagents.clear();
    if (chat.usage) {
      chat.usage = undefined;
      this.postChat(chat, { type: "usage", usage: null });
    }

    // The CLI gave this session the model of its agent process, which comes from the global `cli-config.json`. beam sets the chat's own model back.
    let fresh = selectOptions(session.configOptions ?? []);
    let modelWanted = this.wantedModel(chat, fresh);
    if (modelWanted === undefined) {
      modelWanted = this.rememberedModel(chat, fresh) ?? [];
      if (!modelWanted.length) fresh = await this.settingModel(chat, agent, session.sessionId, fresh);
    }
    const wanted = [...modelWanted, ...chat.options.filter((option) => !isModelOption(option))];
    const apply = async (id: string, value: string) => selectOptions((await agent.setConfigOption(session.sessionId, id, value)).configOptions);
    const restored = await restoreOptions(fresh, wanted, apply);
    for (const { id, value, error } of restored.failed) this.output.appendLine(`[agent] couldn't restore ${id}=${value}: ${describeError(error)}`);
    this.setOptions(chat, restored.options);
    return { agent, sessionId: session.sessionId };
  }

  /**
   * The model and parameters that a session of this chat should have: the ones the tab kept for itself. `undefined` when the tab never chose one, so a new session takes the model of the workspace.
   * beam sets them after the CLI gave the session the model of its agent process, which comes from the global `cli-config.json` and so from whichever chat or window wrote it last.
   */
  private wantedModel(chat: ChatSession, fresh: ConfigSelect[]): ConfigSelect[] | undefined {
    if (!chat.keptModel) return undefined;
    const wanted = wantedFromRemembered(chat.keptModel, fresh);
    if (!wanted) this.output.appendLine(`[model] the model ${chat.keptModel.model} of ${chat.id} is not in the CLI's list, so the chat keeps the one of its agent process.`);
    return wanted;
  }

  /** The model that the user chose last in this workspace, with its parameters. `undefined` when none is remembered or the CLI does not list it. */
  private rememberedModel(chat: ChatSession, fresh: ConfigSelect[]): ConfigSelect[] | undefined {
    const remembered = parseRemembered(this.memory.get(MODEL_MEMORY_KEY));
    if (!remembered) return undefined;
    const wanted = wantedFromRemembered(remembered, fresh);
    if (!wanted) this.output.appendLine(`[model] the remembered model ${remembered.model} is not in the CLI's list, so ${chat.id} keeps the model that its session started with.`);
    return wanted;
  }

  /** The `beam.model` setting, for a chat without a remembered model. Returns the options after the change. */
  private async settingModel(chat: ChatSession, agent: AgentProcess, sessionId: string, fresh: ConfigSelect[]): Promise<ConfigSelect[]> {
    const wanted = vscode.workspace.getConfiguration("beam").get<string>("model")?.trim();
    const model = fresh.find((option) => option.id === "model");
    if (!wanted || model?.currentValue === wanted) return fresh;
    try {
      return selectOptions((await agent.setConfigOption(sessionId, "model", wanted)).configOptions);
    } catch (error) {
      this.postChat(chat, { type: "error", message: `Couldn't select the model "${wanted}" from the beam.model setting: ${describeError(error).replace(/\.$/, "")}. The agent keeps ${model?.currentValue}.` });
      return fresh;
    }
  }

  /**
   * The load replays the conversation. The CLI gives the loaded session the model of its agent process (`initializeSessionState`), not the model the chat had, so beam sets the chat's own model again afterwards. `quiet` drops the replay.
   * `keep` holds the options to restore besides the model, which a chat that had its own session takes from its options.
   */
  private async resumeSession(chat: ChatSession, sessionId: string, quiet = false, keep?: ConfigSelect[]): Promise<Session> {
    const agent = await this.ensureAgent(chat);
    chat.tools.clear();
    chat.subagents.clear();
    chat.todosReplayed = false;
    // The replay arrives before the response, and `onUpdate` drops updates of other sessions.
    chat.sessionId = sessionId;
    if (quiet) chat.replaying = sessionId;
    try {
      const { configOptions } = await agent.loadSession(sessionId, this.rootPath(chat), await this.mcpServers(chat));
      let options = selectOptions(configOptions ?? []);
      const wanted = [...(this.wantedModel(chat, options) ?? []), ...(keep ?? []).filter((option) => !isModelOption(option))];
      if (wanted.length) {
        const restored = await restoreOptions(
          options,
          wanted,
          async (id, value) => selectOptions((await agent.setConfigOption(sessionId, id, value)).configOptions),
        );
        for (const { id, value, error } of restored.failed) this.output.appendLine(`[agent] couldn't restore ${id}=${value}: ${describeError(error)}`);
        options = restored.options;
      }
      this.setOptions(chat, options);
    } catch (error) {
      if (chat.sessionId === sessionId) chat.sessionId = undefined;
      throw error;
    } finally {
      if (chat.replaying === sessionId) chat.replaying = undefined;
    }
    void this.refreshUsage(chat);
    return { agent, sessionId };
  }

  /** Creates the session before the first prompt, because the mode and model lists come from `session/new`. */
  private warmUp(chat: ChatSession): void {
    if (!this.surfaceOf(chat.id).ready || chat.session || chat.closed || !this.resolveRoot()) return;
    this.ensureSession(chat).catch((error: unknown) => this.output.appendLine(`[warm-up] ${describeError(error)}`));
  }

  /**
   * The parameters of every model, for the effort flyout of the model menu: in parameterized mode a session lists the parameters of its own model only.
   * One fetch per run; variants mode has no such list and keeps the flat menu. A failure leaves the menu flat.
   */
  private ensureCatalog(chat: ChatSession): void {
    if (this.catalogFetched || this.catalogStart) return;
    const agent = chat.agent;
    // The flag only matters in parameterized mode; in variants mode the effort is part of the model string.
    if (!agent || !chat.options.some((option) => option.id === "model" && option.category === "model")) return;
    this.catalogFetched = true;
    this.catalogStart = agent
      .listModels()
      .then((models) => {
        this.modelCatalog = Object.fromEntries(models.map((model) => [model.value, selectOptions(model.configOptions)]));
        void this.memory.update(CATALOG_KEY, this.modelCatalog);
        this.post({ type: "model-catalog", catalog: this.modelCatalog });
      })
      .catch((error: unknown) => {
        this.output.appendLine(`[models] couldn't list the models' parameters: ${describeError(error)}`);
        this.modelCatalog ??= {};
      })
      .finally(() => {
        this.catalogStart = undefined;
      });
  }

  /** The effort levels of each model that have a legacy model ID, which the Task tool of a subagent build needs. Read once, at the first plan card, because the call takes a moment. */
  private ensureExecutors(): void {
    if (this.executors || this.executorsStart) return;
    const agentPath = resolveAgentPath(vscode.workspace.getConfiguration("beam").get<string>("agentPath"));
    this.executorsStart = (async () => {
      const catalog = await this.catalogOnce();
      this.executors = this.allowedOnly(executorChoices(withSavedParameters(catalog, await readSavedParameters(configDir())), await readCliModelIds(agentPath)));
      this.post({ type: "executors", executors: this.executors });
    })()
      .catch((error: unknown) => {
        this.output.appendLine(`[models] couldn't read the CLI's model IDs, so a subagent build uses the chat's model: ${describeError(error)}`);
        this.executors = {};
      })
      .finally(() => {
        this.executorsStart = undefined;
      });
  }

  /** The agent answered `PLAN_MODELS_NOTE` (at the plan card, or at the end of the turn if none came): the plan picker keeps the models that the reply listed. */
  private learnAllowed(chat: ChatSession): void {
    if (!chat.listing) return;
    chat.listing = false;
    this.allowed = listedSlugs(chat.listed);
    chat.listed = "";
    if (!this.executors) return;
    this.executors = this.allowedOnly(this.executors);
    this.post({ type: "executors", executors: this.executors });
  }

  /** The executors that the agent listed, or all of them while it has listed none of them (a reply that fails to list must not empty the picker). */
  private allowedOnly(executors: ExecutorCatalog): ExecutorCatalog {
    const kept = Object.entries(executors).filter(([, slug]) => this.allowed?.has(slug));
    return kept.length ? Object.fromEntries(kept) : executors;
  }

  /** The catalog, waiting for an earlier fetch. Without a chat there is no process to ask, so the answer is empty. */
  private async catalogOnce(): Promise<ModelCatalog> {
    while (this.catalogStart) await this.catalogStart;
    return this.modelCatalog ?? {};
  }

  /** With an API key, the CLI reports a rejected key only as "Failed to initialize session services". */
  private errorFor(chat: ChatSession, error: unknown): ChatMessage {
    const message = describeError(error);
    if (error instanceof AgentExitError) {
      const next = chat.lostSessionId ? "starts it again with the next message and continues this chat" : "starts it again with the next message";
      return { type: "error", message: `${message} beam ${next}. The "beam" output channel has the CLI's log.` };
    }
    if (this.usesApiKey && /authenticat|initialize session services/i.test(message)) {
      return {
        type: "error",
        message: `The Cursor CLI couldn't start a session with the API key from beam (${message}). Check the key, or remove it to use the saved Cursor login.`,
        actions: ["set-api-key", "clear-api-key"],
      };
    }
    if (/authenticat/i.test(message)) return { type: "error", message, actions: ["sign-in", "set-api-key"] };
    return { type: "error", message };
  }

  /** Makes `options` the options of a chat, which are the ones its session has. */
  private setOptions(chat: ChatSession, options: ConfigSelect[]): void {
    chat.options = options;
    chat.keptModel = rememberedFrom(options);
    this.lastOptions = options;
    void this.memory.update(OPTIONS_KEY, options);
    this.postState(chat);
    this.postPrisms();
  }

  /** The user chose a model or a model parameter, so a new chat in this workspace starts with it. */
  private rememberModel(chat: ChatSession): void {
    const remembered = rememberedFrom(chat.options);
    if (remembered) void this.memory.update(MODEL_MEMORY_KEY, remembered);
  }

  private async setOption(chat: ChatSession, id: string, value: string): Promise<void> {
    const option = chat.options.find((candidate) => candidate.id === id);
    const modelChoice = option ? isModelOption(option) : id === "model";
    const previous = chat.options;
    chat.options = previous.map((candidate) => (candidate.id === id ? { ...candidate, currentValue: value } : candidate));
    const request = ++chat.optionRequest;
    this.postState(chat);
    const session = await chat.session?.catch(() => undefined);
    if (!session) {
      // No session yet: the next `startSession` applies the value.
      if (modelChoice) {
        // The CLI replaces the parameters (effort, fast, ...) when the model changes, so the old ones are wrong for the new model. The next session brings the new model's own.
        if (id === "model") chat.options = chat.options.filter((candidate) => candidate.id === "model" || !isModelOption(candidate));
        chat.keptModel = rememberedFrom(chat.options);
        this.rememberModel(chat);
        this.postState(chat);
      }
      return;
    }
    try {
      const response = await session.agent.setConfigOption(session.sessionId, id, value);
      // The CLI answers in order, so the newest response already contains this change.
      if (request === chat.optionRequest) {
        this.setOptions(chat, selectOptions(response.configOptions));
        if (modelChoice) this.rememberModel(chat);
      }
    } catch (error) {
      if (request !== chat.optionRequest) return;
      chat.options = previous;
      this.postChat(chat, { type: "error", message: `Couldn't change the ${id}: ${describeError(error)}` });
      this.postState(chat);
    }
  }

  /** `cursor/create_plan` has no session ID, but each chat has its own process, so the request belongs to the chat of that process. */
  private extensionRequest(method: string, params: unknown, chat: ChatSession): Promise<unknown> | undefined {
    if (method === "cursor/ask_question") return this.askQuestion(params, chat);
    if (method !== "cursor/create_plan") return undefined;
    return this.askPlan(params as CursorCreatePlanRequest, chat);
  }

  /** Blocks the agent until the user accepts (Build) or rejects the plan, or the turn ends. Plan mode cannot edit, so Build only accepts the plan; the new Agent mode turn starts when this turn has ended (`buildPlan`). Without `planUri`, the CLI saves the plan file itself. */
  private askPlan(request: CursorCreatePlanRequest, chat: ChatSession): Promise<CursorCreatePlanResponse> {
    const { toolCallId: id, name, overview, plan, todos } = request;
    const card = { type: "plan" as const, id, name, overview, plan, todos: (todos ?? []).map(({ content, status }) => ({ content, status })) };
    this.postChat(chat, card);
    this.learnAllowed(chat);
    this.ensureExecutors();
    return new Promise((resolve) => {
      const first = !chat.waiting;
      chat.pendingPlans.set(id, { resolve, wants: plansWhat(name), card });
      this.postChats();
      if (first && this.isBackground(chat)) this.notify(chat, "waiting");
    });
  }

  private decidePlan(chatId: string, id: string, outcome: "accepted" | "rejected", subagent?: { model?: string }): void {
    const chat = this.chats.get(chatId);
    const pending = chat?.pendingPlans.get(id);
    if (!chat || !pending) return;
    chat.pendingPlans.delete(id);
    if (outcome === "accepted") {
      chat.buildPlan = true;
      // Only "Build with subagent" sends `subagent`; plain Build keeps the prompt that implements the plan itself.
      chat.subagentBuild = subagent && { card: pending.card, model: subagent.model };
    }
    pending.resolve({ outcome: { outcome } });
    this.postChat(chat, { type: "plan-resolved", id, outcome });
    this.postChats();
  }

  /** Blocks the agent until the user answers, skips or the turn ends. A request that the card cannot show gets method-not-found, so the CLI falls back to permission prompts. */
  private askQuestion(params: unknown, chat: ChatSession): Promise<CursorAskQuestionResponse> | undefined {
    const parsed = parseAskQuestion(params);
    if (!parsed) return undefined;
    return new Promise((resolve) => this.postQuestion(chat, parsed, resolve));
  }

  /** The `mcpServers` of a new or loaded session: beam's own `ask_user` server. A failed start leaves the chat without the tool. */
  private async mcpServers(chat: ChatSession): Promise<acp.McpServer[]> {
    try {
      this.askServer ??= startAskServer((chatId, args) => this.askUser(chatId, args), (chatId, args) => this.prismReview(chatId, args));
      return [(await this.askServer).entry(chat.id)];
    } catch (error) {
      this.askServer = undefined;
      this.output.appendLine(`[ask] couldn't start the ask_user server: ${describeError(error)}`);
      return [];
    }
  }

  /** `ask_user` returns at once, because the CLI cuts an MCP tool call off after 60 seconds. The card outlives the turn, and `sendAnswer` sends the answer as a message. */
  private askUser(chatId: string, args: unknown): AskResult {
    const chat = this.chats.get(chatId);
    if (!chat || chat.closed) return { text: "This chat is closed.", isError: true };
    const parsed = parseAskQuestion(args, false);
    if (!parsed) return { text: "Invalid arguments: every question needs a prompt and options as non-empty strings. Call ask_user again with valid arguments.", isError: true };
    this.postQuestion(chat, parsed, (response) => this.sendAnswer(chat, parsed.questions, response), true);
    return { text: "Question shown to the user. End your turn now. The answer arrives as the next message." };
  }

  /** `prism_review` returns at once, like `ask_user`. A named target with no model pick starts at the end of the turn (`prismStart`), because the hidden report prompt needs an idle chat; otherwise the card asks the user. */
  private prismReview(chatId: string, args: unknown): AskResult {
    const chat = this.chats.get(chatId);
    if (!chat || chat.closed) return { text: "This chat is closed.", isError: true };
    const { target, base, head, remote, pickModel } = (args ?? {}) as { target?: unknown; base?: unknown; head?: unknown; remote?: unknown; pickModel?: unknown };
    const source = parseReviewTarget(target, base, head, remote);
    if (source && pickModel !== true) {
      chat.prismStart = source;
      return { text: "Prism starts the review on this chat's model when your turn ends. End your turn now. The findings arrive as the next message." };
    }
    void this.openChatPrism(chat, source);
    return { text: `Prism is shown to the user. End your turn now. The user picks ${source ? "the models" : "what to review and the models"} and starts it, and the findings arrive as the next message.` };
  }

  /** Sends the user's answer to an `ask_user` card as a message: a new turn, or the queue while a turn still runs. A cancelled card sends nothing. */
  private sendAnswer(chat: ChatSession, questions: QuestionInfo[], response: CursorAskQuestionResponse): void {
    const { outcome } = response;
    if (outcome.outcome === "cancelled" || chat.closed) return;
    const text = answerText(questions, outcome.outcome === "answered" ? outcome.answers : undefined);
    if (chat.running) void this.interject(chat, text, [], "queue");
    else void this.prompt(text, [], chat.id);
  }

  private postQuestion(chat: ChatSession, parsed: NonNullable<ReturnType<typeof parseAskQuestion>>, resolve: PendingQuestion["resolve"], detached = false): void {
    const id = String(this.nextPermissionId++);
    const card = { type: "question" as const, id, title: parsed.title, questions: parsed.questions, ...(detached ? { other: true } : {}) };
    this.postChat(chat, card);
    const first = !chat.waiting;
    chat.pendingQuestions.set(id, { resolve, questions: parsed.questions, wants: asksAbout(parsed.title, parsed.questions), card, detached });
    this.postChats();
    if (first && this.isBackground(chat)) this.notify(chat, "waiting");
  }

  private closeDetachedQuestions(chat: ChatSession): void {
    for (const [id, pending] of chat.pendingQuestions) {
      if (!pending.detached) continue;
      chat.pendingQuestions.delete(id);
      this.postChat(chat, { type: "question-resolved", id, outcome: "cancelled" });
      pending.resolve({ outcome: { outcome: "cancelled" } });
    }
  }

  private answerQuestion(message: Extract<ToExtension, { type: "answer-question" }>): void {
    const chat = this.chats.get(message.chatId);
    const pending = chat?.pendingQuestions.get(message.id);
    if (!chat || !pending) return;
    const answers = message.outcome === "answered" ? validAnswers(pending.questions, message.answers, pending.detached) : undefined;
    // An answer that doesn't fit the questions leaves the card open, so the agent keeps waiting for a good one.
    if (message.outcome === "answered" && !answers) return;
    chat.pendingQuestions.delete(message.id);
    this.postChat(chat, { type: "question-resolved", id: message.id, outcome: answers ? "answered" : "skipped", answers });
    this.postChats();
    // After the card closes, so the follow-up user message of an `ask_user` card comes below it.
    pending.resolve(answers ? { outcome: { outcome: "answered", answers } } : { outcome: { outcome: "skipped", reason: "User skipped the questions" } });
  }

  private async signIn(): Promise<void> {
    try {
      this.ensureChat();
      const agent = await this.ensureAgent(this.activeChat() ?? [...this.chats.values()][0]!);
      await agent.authenticate("cursor_login");
      void vscode.window.showInformationMessage("beam: signed in to Cursor.");
      for (const chat of this.chats.values()) this.postChat(chat, { type: "signed-in" });
      void this.postAccount();
      const active = this.activeChat();
      if (active) this.warmUp(active);
    } catch (error) {
      const active = this.activeChat();
      const message: ChatMessage = { type: "error", message: `Sign-in failed: ${describeError(error)}` };
      if (active) this.postChat(active, message);
    }
  }

  private onAgentEvent(event: AgentEvent, agent: AgentProcess | undefined, chat: ChatSession): void {
    switch (event.kind) {
      case "stderr":
        this.output.append(event.text);
        return;
      case "exit":
        this.output.appendLine(`[agent] exited (code ${event.code}, signal ${event.signal})`);
        // A process stopped by `restart` or by a closed chat can exit after its replacement started, and a process that failed to start was never `chat.agent`.
        if (!agent || chat.agent !== agent) return;
        chat.agent = undefined;
        chat.session = undefined;
        // The CLI stores a session at its first prompt, so only a session with a prompt can be loaded again.
        if (chat.sessionId && !this.emptySessions.has(chat.sessionId)) chat.lostSessionId = chat.sessionId;
        chat.sessionId = undefined;
        return;
      case "extension": {
        this.output.appendLine(`[agent] ${event.method}`);
        const list = event.method === "cursor/update_todos" ? parseTodos(event.params) : undefined;
        if (list) this.postChat(chat, { type: "todos", ...list });
        return;
      }
      case "client-call":
        return;
      case "raw-update":
        return this.holding(chat, () => this.onRawUpdate(event.notification.sessionId, event.notification.update));
      case "update":
        return this.holding(chat, () => this.onUpdate(event.notification));
    }
  }

  /** The chat whose `swap` collects the messages of the update being handled. */
  private swapping?: ChatSession;

  /** Runs the handler of an update; while the chat shows a kept tail, what the handler posts waits in `chat.swap` instead. */
  private holding(chat: ChatSession, run: () => void): void {
    if (!chat.swap) return run();
    this.swapping = chat;
    try {
      run();
    } finally {
      this.swapping = undefined;
    }
  }

  /** The chat of a session. A subagent's session belongs to the chat of its parent. */
  private chatBySession(sessionId: string): ChatSession | undefined {
    for (const chat of this.chats.values()) {
      if (chat.sessionId === sessionId || chat.subagents.has(sessionId)) return chat;
    }
    return undefined;
  }

  /** The chat that has the session, also while the agent process is gone. */
  private findBySession(sessionId: string): ChatSession | undefined {
    return [...this.chats.values()].find((chat) => chat.knownSessionId === sessionId);
  }

  private setCommands(commands: SlashCommand[]): void {
    if (JSON.stringify(commands) === JSON.stringify(this.commands)) return;
    this.commands = commands;
    void this.memory.update(ChatController.commandsKey, commands);
    this.post({ type: "commands", commands });
  }

  /** ACP cannot rename a chat, so the history list takes beam's title for it from here. */
  private rememberTitle(chat: ChatSession): void {
    const sessionId = chat.knownSessionId;
    if (!sessionId) return;
    const titles = this.memory.get<Record<string, string>>(ChatController.titlesKey) ?? {};
    void this.memory.update(ChatController.titlesKey, { ...titles, [sessionId]: chat.title });
  }

  private renameChat(chatId: string, raw: string): void {
    const chat = this.chats.get(chatId);
    if (!chat) return;
    const title = raw.replace(/\s+/g, " ").trim();
    if (!title || title === chat.title) return;
    chat.title = title;
    chat.titled = true;
    chat.keepTitle = true;
    this.rememberTitle(chat);
    this.postChats();
  }

  private onUpdate({ sessionId, update }: acp.SessionNotification): void {
    // The list can arrive before `session/new` answers, when no chat knows the session yet.
    if (update.sessionUpdate === "available_commands_update") return this.setCommands(parseCommands(update.availableCommands));
    const chat = this.chatBySession(sessionId);
    if (!chat || chat.replaying) return;
    if (sessionId !== chat.sessionId) return this.onSubagentUpdate(chat, sessionId, update);
    switch (update.sessionUpdate) {
      // Only `session/load` sends these. The CLI sends the text of each user message as one chunk, then one chunk for each image.
      case "user_message_chunk": {
        const { content } = update;
        if (content.type === "text") {
          const replayed = splitReplayedPrompt(content.text);
          const { files, resources } = replayed;
          const { text: afterSkills, skills } = splitSkills(replayed.text, this.commands);
          const split = splitMultitask(stripPlanModels(afterSkills));
          const { multitask } = split;
          const text = stripAskNote(split.text);
          if (isBuildPrompt(text) || isPrismPrompt(text) || isWhipPrompt(text) || isSystemPrompt(text)) return;
          const attachments = [
            ...files.map((file): Attachment => ({ kind: "file", path: file, folder: isFolder(file) })),
            ...resources.map((uri): Attachment => ({ kind: "text", uri, text: "" })),
          ];
          this.postChat(chat, { type: "user", text, skills, ...(multitask ? { multitask } : {}), attachments });
          const title = titleFromMessage(text);
          const echoed = chat.titled && !chat.keepTitle && echoesSkill(chat.title, skills);
          if (title && (!chat.titled || echoed)) {
            chat.title = title;
            chat.titled = true;
            if (echoed) this.rememberTitle(chat);
            this.postChats();
          }
        } else if (content.type === "image") {
          this.postChat(chat, { type: "user-attachment", attachment: { kind: "image", name: "image", mimeType: content.mimeType, data: content.data } });
        }
        return;
      }
      case "agent_message_chunk":
        if (update.content.type === "text") {
          chat.reply.message(update.content.text);
          if (chat.listing) chat.listed += update.content.text;
          this.postChat(chat, { type: "chunk", text: update.content.text });
          this.setStep(chat, "Writing the reply");
        }
        return;
      case "agent_thought_chunk":
        if (update.content.type === "text") {
          chat.reply.interrupt();
          this.postChat(chat, { type: "thought", text: update.content.text });
          this.setStep(chat, "Thinking");
        }
        return;
      case "tool_call":
      case "tool_call_update": {
        chat.reply.interrupt();
        const key = `${sessionId}:${update.toolCallId}`;
        const tool = mergeToolCall(chat.tools.get(key), update, this.toolRoot(chat));
        chat.tools.set(key, tool);
        this.trackOpen(chat, key, tool.status);
        if (update.sessionUpdate === "tool_call") chat.newestTool = key;
        // An older tool call that completes late does not replace the step of a newer one.
        if (chat.newestTool === key) this.setStep(chat, toolStep(tool, this.agentRoot?.path));
        const turn = this.trackEdit(chat, key, tool, update);
        this.replayedEdit(chat, key, tool, update);
        this.replayedTodos(chat, update);
        this.postTool(chat, key, update.toolCallId, tool, turn);
        this.readEdit(chat, key, update.toolCallId, tool);
        this.watchShell(chat, key, update.toolCallId, tool);
        this.steerWhenReady(chat);
        return;
      }
      case "session_info_update": {
        const title = update.title?.trim();
        if (title && (chat.keepTitle || echoesSkill(title, chat.leadSkills))) this.rememberTitle(chat);
        else if (title) {
          chat.title = title;
          chat.titled = true;
          this.postChats();
        }
        return;
      }
      case "config_option_update":
        this.setOptions(chat, selectOptions(update.configOptions));
        return;
      case "plan":
        this.postChat(chat, { type: "todos", todos: planTodos(update.entries), merge: false });
        return;
      // The CLI sends no category split, so the ring keeps the categories of the last store read. The next store read replaces these numbers.
      case "usage_update":
        chat.usage = { used: update.used, max: update.size, categories: chat.usage?.categories ?? [] };
        this.postChat(chat, { type: "usage", usage: chat.usage });
        return;
      case "notice":
        this.postChat(chat, { type: "note", text: noticeText(update.severity, update.title) });
        return;
      case "compaction_update": {
        const note = compactionNote(update.status, update.error);
        if (note) this.postChat(chat, { type: "note", text: note });
        else this.setStep(chat, "Compacting the context");
        return;
      }
      // beam shows no summary text, only the start and the end of a compaction.
      case "compaction_summary_chunk":
        return;
      case "current_mode_update":
        chat.options = chat.options.map((option) => (option.id === "mode" ? { ...option, currentValue: update.currentModeId } : option));
        this.postState(chat);
        return;
    }
  }

  /** `session/load` replays no `cursor/update_todos`, only the `Update TODOs` tool calls. The first call of a replay is the full list, and the CLI's later ones carry only the changed items. */
  private replayedTodos(chat: ChatSession, update: acp.ToolCall | acp.ToolCallUpdate): void {
    if (chat.status !== "loading") return;
    const todos = todosFromToolInput(update.rawInput);
    if (!todos?.length) return;
    this.postChat(chat, { type: "todos", todos, merge: chat.todosReplayed });
    chat.todosReplayed = true;
  }

  private setStep(chat: ChatSession, step: string): void {
    if (chat.step === step) return;
    chat.step = step;
    // A replay has hundreds of steps. The end of the load sends the summary.
    if (chat.status !== "loading") this.postChats();
  }

  /** A subagent's tool calls go to the review and to the webview, and its message text becomes its result. */
  private onSubagentUpdate(chat: ChatSession, sessionId: string, update: acp.SessionUpdate): void {
    const subagent = chat.subagents.get(sessionId);
    if (!subagent) return;
    switch (update.sessionUpdate) {
      case "tool_call":
      case "tool_call_update": {
        subagent.text.interrupt();
        const key = `${sessionId}:${update.toolCallId}`;
        const tool = mergeToolCall(chat.tools.get(key), update, this.toolRoot(chat));
        chat.tools.set(key, tool);
        this.trackOpen(chat, key, tool.status);
        this.trackEdit(chat, key, tool, update);
        this.postChat(chat, { type: "subagent-step", id: sessionId, tool: { id: update.toolCallId, ...tool } });
        this.steerWhenReady(chat);
        return;
      }
      case "agent_message_chunk":
        if (update.content.type === "text") subagent.text.message(update.content.text);
        return;
      case "agent_thought_chunk":
        subagent.text.interrupt();
        return;
    }
  }

  private onRawUpdate(sessionId: string, update: { sessionUpdate: string; [key: string]: unknown }): void {
    const chat = this.chatBySession(sessionId);
    const id = String(update.subagentSessionId ?? "");
    if (!chat || chat.replaying || !id) return;
    const meta = (update._meta as { cursor?: { toolCallId?: unknown; model?: unknown } } | null | undefined)?.cursor;
    const cursor = { toolCallId: typeof meta?.toolCallId === "string" ? meta.toolCallId : undefined, model: typeof meta?.model === "string" ? meta.model : undefined };
    if (update.sessionUpdate === "subagent_spawned") {
      const subagent: SubagentState = { name: String(update.name ?? "subagent"), task: String(update.task ?? ""), ...cursor, state: "running", text: new RunText(), sentText: "" };
      chat.subagents.set(id, subagent);
      this.postSubagent(chat, id, subagent);
    } else if (update.sessionUpdate === "subagent_state_update") {
      const subagent = chat.subagents.get(id) ?? { name: "subagent", task: "", ...cursor, state: "running", text: new RunText(), sentText: "" };
      subagent.toolCallId ??= cursor.toolCallId;
      subagent.model ??= cursor.model;
      subagent.state = String(update.state ?? "unknown");
      chat.subagents.set(id, subagent);
      this.postSubagent(chat, id, subagent);
      this.sendResult(chat, id, subagent);
    }
    this.postChats();
    this.steerWhenReady(chat);
  }

  private postSubagent(chat: ChatSession, id: string, { name, task, state, toolCallId, model }: SubagentState): void {
    this.postChat(chat, { type: "subagent", id, name, task, state, toolCallId, model, replayed: chat.status === "loading" || undefined });
  }

  /** The result is the subagent's newest run of message text. It goes out when its state arrives, and again at the end of the turn if it changed. */
  private sendResult(chat: ChatSession, id: string, subagent: SubagentState): void {
    const { text } = subagent.text;
    if (!text || text === subagent.sentText) return;
    subagent.sentText = text;
    this.postChat(chat, { type: "subagent-result", id, text });
  }

  /** At the end of a turn, results of subagents that sent no state, and the count of running subagents. */
  private finishSubagents(chat: ChatSession): void {
    for (const [id, subagent] of chat.subagents) {
      this.sendResult(chat, id, subagent);
      // The webview shows the row as running until it hears otherwise, and an errored or stopped turn sends no state.
      if (subagent.state === "running") {
        subagent.state = "ended";
        this.postSubagent(chat, id, subagent);
      }
    }
  }

  private requestPermission(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    // A subagent's request carries the parent's session ID.
    const chat = this.chatBySession(request.sessionId);
    if (!chat) return Promise.resolve({ outcome: { outcome: "cancelled" } });
    // The CLI's "Allow always" for a web search allowlists only that exact query.
    const webSearch = request.toolCall.kind === "search" && request.toolCall.toolCallId.startsWith("web_");
    if (webSearch && this.shared.get<boolean>(ChatController.webSearchKey)) return Promise.resolve({ outcome: { outcome: "selected", optionId: "allow-once" } });
    const id = String(this.nextPermissionId++);
    const detail = (request.toolCall.content ?? [])
      .map((block) => {
        if (block.type === "diff") return `Edit ${block.path}`;
        if (block.type === "content" && block.content.type === "text") return block.content.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
    const card = {
      type: "permission" as const,
      id,
      title: request.toolCall.title ?? "The agent is asking for permission",
      detail: detail || undefined,
      options: request.options.map(({ optionId, name, kind }) => ({ optionId, name, kind })),
    };
    this.postChat(chat, card);
    return new Promise((resolve) => {
      const first = !chat.waiting;
      chat.pendingPermissions.set(id, { resolve, wants: wantsTo(request.toolCall.title ?? undefined, request.toolCall.kind ?? undefined, this.agentRoot?.path), card, webSearch });
      this.postChats();
      if (first && this.isBackground(chat)) this.notify(chat, "waiting");
    });
  }

  /** Cancels the permission requests and the questions that wait for the user. */
  private resolveAllPending(chat: ChatSession, turnEnd = false): void {
    for (const [id, pending] of chat.pendingPermissions) {
      pending.resolve({ outcome: { outcome: "cancelled" } });
      this.postChat(chat, { type: "permission-resolved", id });
    }
    chat.pendingPermissions.clear();
    for (const [id, pending] of chat.pendingQuestions) {
      // An `ask_user` card outlives the turn that asked it.
      if (turnEnd && pending.detached) continue;
      chat.pendingQuestions.delete(id);
      pending.resolve({ outcome: { outcome: "cancelled" } });
      this.postChat(chat, { type: "question-resolved", id, outcome: "cancelled" });
    }
    for (const [id, pending] of chat.pendingPlans) {
      pending.resolve({ outcome: { outcome: "cancelled" } });
      this.postChat(chat, { type: "plan-resolved", id, outcome: "cancelled" });
    }
    chat.pendingPlans.clear();
  }

  private async insertCode(code: string): Promise<void> {
    const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
    if (!editor) {
      void vscode.window.showWarningMessage("beam: open an editor to insert code into.");
      return;
    }
    await editor.edit((builder) => {
      for (const selection of editor.selections) builder.replace(selection, code);
    });
  }

  private async searchFiles(requestId: number, query: string, from: Surface): Promise<void> {
    const contexts = this.contextOptions(query);
    const root = this.agentRoot ?? this.resolveRoot();
    if (!root) return this.post({ type: "file-results", requestId, files: [], contexts }, from);
    const entries = await this.listRootFiles(root.path).catch((error: unknown) => {
      this.output.appendLine(`[files] couldn't list the files of ${root.path}: ${describeError(error)}`);
      return [];
    });
    const files = searchFiles(entries, query, this.openFiles(root.path)).map(({ path: file, folder }): FileAttachment => ({ kind: "file", path: path.join(root.path, file), folder }));
    this.post({ type: "file-results", requestId, files, contexts }, from);
  }

  private listRootFiles(root: string): Promise<FileEntry[]> {
    const cached = this.fileList;
    if (cached?.root === root && Date.now() - cached.at < FILE_LIST_MS) return cached.entries;
    const entries = listFiles(root);
    this.fileList = { root, at: Date.now(), entries };
    entries.catch(() => {
      if (this.fileList?.entries === entries) this.fileList = undefined;
    });
    return entries;
  }

  /** The files of the editor tabs under the agent root, relative to it, the active tab of each group first. */
  private openFiles(root: string): string[] {
    const tabs = vscode.window.tabGroups.all.flatMap((group) => [group.activeTab, ...group.tabs]);
    const files = tabs.flatMap((tab) => {
      if (!(tab?.input instanceof vscode.TabInputText) || tab.input.uri.scheme !== "file") return [];
      const relative = path.relative(root, tab.input.uri.fsPath);
      return relative.startsWith("..") || path.isAbsolute(relative) ? [] : [relative.split(path.sep).join("/")];
    });
    return [...new Set(files)];
  }

  private async openFile(reference: string): Promise<void> {
    // A selection chip sends its `file:` URI.
    const uri = reference.startsWith("file:") ? vscode.Uri.parse(reference) : undefined;
    const target = uri ? `${uri.fsPath}${uri.fragment ? `#${uri.fragment}` : ""}` : reference;
    const { file, line, last } = splitFileRef(target);
    const root = this.agentRoot ?? this.resolveRoot();
    let absolute = path.isAbsolute(file) || !root ? file : path.join(root.path, file);
    if (root && !existsSync(absolute)) {
      const found = findBySuffix(await this.listRootFiles(root.path).catch(() => []), file);
      if (found) absolute = path.join(root.path, found);
    }
    // A line range selects whole lines: up to the start of the line after the range.
    const selection = line > 0 ? new vscode.Range(line - 1, 0, last > line ? last : line - 1, 0) : undefined;
    try {
      // `vscode.open` picks the editor that fits the file, so images open in the image preview.
      await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(absolute), { preview: true, selection });
    } catch (error) {
      void vscode.window.showWarningMessage(`beam: couldn't open ${file}: ${describeError(error)}`);
    }
  }

  private displayPath(uri: vscode.Uri): string {
    const root = this.agentRoot ?? this.resolveRoot();
    if (!root || uri.scheme !== "file") return vscode.workspace.asRelativePath(uri);
    const relative = path.relative(root.path, uri.fsPath);
    return relative.startsWith("..") ? uri.fsPath : relative;
  }

  private setStatus(chat: ChatSession, status: ChatSession["status"]): void {
    chat.status = status;
    this.postState(chat);
    this.postChats();
  }

  private postState(chat: ChatSession): void {
    this.postChat(chat, { type: "state", status: chat.status, options: chat.options });
  }

  /** The sidebar's first chat exists once its webview is ready, or earlier when code sends a prompt. A sidebar that beam never showed gets none, so it holds no slot of `MAX_CHATS`. */
  private ensureChat(): void {
    if (this.sideChats().length || !this.sidebar.webview) return;
    const saved = this.saved;
    this.saved = undefined;
    if (saved) this.restoreChats(saved);
    else this.activeId = this.createChat().id;
    this.postChats();
  }

  /** The tabs of the last run: the same IDs, titles and sessions. A session loads at the tab's first message, or is replayed when the tab is shown and the webview has no transcript for it. */
  private restoreChats(saved: OpenChats): void {
    for (const entry of saved.chats) this.restoreChat(entry);
    this.activeId = this.chats.has(saved.active) ? saved.active : (this.chats.keys().next().value ?? this.createChat().id);
  }

  /** A tab of the last run. A removed worktree leaves nothing to continue in, so its tab gives `undefined`. */
  private restoreChat(entry: SavedChat): ChatSession | undefined {
    if (entry.root && !existsSync(entry.root)) return undefined;
    const chat = this.createChat(entry);
    if (entry.root) chat.root = worktreeRoot(entry.root);
    if (entry.title) {
      chat.title = entry.title;
      chat.titled = entry.titled;
    }
    if (entry.sessionId) {
      chat.lostSessionId = entry.sessionId;
      chat.fromSave = true;
      chat.needsReplay = true;
      const remembered = this.memory.get<Record<string, string>>(ChatController.titlesKey)?.[entry.sessionId];
      if (remembered) {
        chat.title = remembered;
        chat.titled = true;
        chat.keepTitle = true;
      }
    }
    return chat;
  }

  /** Shows a restored tab's conversation: the CLI replays its session. A tab without a session, or one that was replayed already, does nothing. */
  private replayRestored(chat: ChatSession | undefined): void {
    if (!chat?.needsReplay || chat.closed || !this.surfaceOf(chat.id).ready) return;
    chat.needsReplay = false;
    const sessionId = chat.lostSessionId;
    if (!sessionId) return;
    chat.fromSave = false;
    this.setStatus(chat, "loading");
    // `lostSessionId` stays until the load ends, so the saved tabs keep the session meanwhile.
    this.ensureSession(chat, () => this.resumeSession(chat, sessionId)).then(
      () => {
        chat.lostSessionId = undefined;
        chat.outcome = "Restored after the reload";
      },
      (error: unknown) => {
        chat.lostSessionId = undefined;
        this.output.appendLine(`[restore] ${describeError(error)}`);
        this.postChat(chat, this.errorFor(chat, error));
      },
    ).finally(() => this.setStatus(chat, "idle"));
  }

  private createChat(restored?: SavedChat): ChatSession {
    const chat = new ChatSession(restored?.id ?? `chat-${this.nextChat++}`);
    // An editor tab's entry comes from its own webview state, so its ID can be above the sidebar record's `next`.
    this.nextChat = Math.max(this.nextChat, Number(/^chat-(\d+)$/.exec(chat.id)?.[1] ?? 0) + 1);
    const remembered = restored?.model ?? parseRemembered(this.memory.get(MODEL_MEMORY_KEY));
    chat.keptModel = restored?.model;
    chat.options = templateWithRemembered(templateOptions(this.lastOptions), remembered);
    this.chats.set(chat.id, chat);
    return chat;
  }

  private removeChat(chat: ChatSession): void {
    this.resolveAllPending(chat);
    const sessionId = chat.knownSessionId;
    if (sessionId) void rm(pasteDir(sessionId), { recursive: true, force: true }).catch(() => undefined);
    clearInterval(chat.usageTimer);
    chat.closed = true;
    chat.agentStart = undefined;
    chat.session = undefined;
    const agent = chat.agent;
    chat.agent = undefined;
    agent?.dispose();
    const prism = this.chatPrism(chat);
    if (prism) {
      prism.dispose();
      this.prisms.delete(prism.id);
    }
    for (const id of chat.reviewIds) {
      void this.reviews.get(id)?.dispose();
      this.reviews.delete(id);
      this.sharedFiles.delete(id);
      // The window stays while a turn that overlaps it runs: that turn's agent may have overwritten the closed chat's edits, and its card must still warn.
      const window = this.windows.get(id);
      if (window && window.end === undefined) window.end = ++this.clock;
    }
    chat.reviewIds.clear();
    this.chats.delete(chat.id);
    this.pruneWindows();
  }

  private clearReviews(): void {
    for (const review of this.reviews.values()) void review.dispose();
    this.reviews.clear();
    this.windows.clear();
    this.sharedFiles.clear();
  }

  /** Each panel gets its own chats. `force` sends the message to that panel although nothing changed, for a webview that has just loaded. */
  private postChats(force?: Surface): void {
    this.postHome(force === this.home);
    this.postPrisms(force);
    if (!this.chats.size) return;
    const root = this.agentRoot ?? this.resolveRoot() ?? null;
    for (const surface of [this.sidebar, ...this.editors.values()]) {
      const own = this.chatsOf(surface);
      const first = own[0];
      if (!first) continue;
      const editor = surface !== this.sidebar;
      const message: ToWebview = { type: "chats", chats: own.map((chat) => chat.summary()), active: editor ? first.id : this.activeId, root, apiKey: this.usesApiKey, instance: this.instance, ...(editor ? { record: this.savedChat(first) } : {}) };
      const key = JSON.stringify(message);
      if (surface !== force && key === surface.lastChats) continue;
      surface.lastChats = key;
      if (surface.panel) {
        surface.panel.title = first.title;
        // Reassign only on state change so VS Code does not restart the SVG animation on every step update.
        const icon = tabState(first);
        if (icon !== surface.lastIcon) {
          surface.lastIcon = icon;
          surface.panel.iconPath = this.tabIcons[icon];
        }
      }
      this.post(message, surface);
    }
    this.updateAttention(this.summaries());
    this.saveOpenChats();
  }

  /** The home lists every chat. Its `active` is empty, so a click on any row shows that chat's tab. */
  private postHome(force: boolean): void {
    if (!this.home.webview) return;
    const message: ToWebview = { type: "chats", chats: this.summaries(), active: "", root: this.agentRoot ?? this.resolveRoot() ?? null, apiKey: this.usesApiKey, instance: this.instance };
    const key = JSON.stringify(message);
    if (!force && key === this.home.lastChats) return;
    this.home.lastChats = key;
    this.post(message, this.home);
  }

  /** Standalone Prism tabs have no chat, so they get `root`, `apiKey`, `instance` and the workspace's model list here. */
  private postPrisms(force?: Surface): void {
    if (!this.prismHome.size) return;
    const root = this.agentRoot ?? this.resolveRoot() ?? null;
    const models = this.lastOptions.find((option) => option.id === "model")?.values ?? [];
    const message: ToWebview = { type: "chats", chats: [], active: "", root, apiKey: this.usesApiKey, instance: this.instance, models };
    const key = JSON.stringify(message);
    for (const surface of this.prismHome.values()) {
      if (!surface.webview || (surface !== force && key === surface.lastChats)) continue;
      surface.lastChats = key;
      this.post(message, surface);
    }
  }

  /** Keeps the sidebar's tabs in the workspace state. Each editor tab's webview saves its own chat. */
  private saveOpenChats(): void {
    const record: OpenChats = { v: 1, instance: this.instance, next: this.nextChat, active: this.activeId, chats: this.sideChats().map((chat) => this.savedChat(chat)) };
    const key = JSON.stringify(record);
    if (key === this.lastSaved) return;
    this.lastSaved = key;
    void this.memory.update(ChatController.openChatsKey, record);
  }

  /** A session that has no prompt is left out: the CLI has nothing to load for it. */
  private savedChat(chat: ChatSession): SavedChat {
    const sessionId = chat.knownSessionId;
    const model = chat.keptModel ?? rememberedFrom(chat.options);
    return { id: chat.id, ...(sessionId && !this.emptySessions.has(sessionId) ? { sessionId } : {}), title: chat.title, titled: chat.titled, ...(model ? { model } : {}), ...(chat.root ? { root: chat.root.path } : {}) };
  }

  /** The badge of the view counts the sidebar's tabs; the status bar item counts every chat. */
  private updateAttention(chats: ChatSummary[]): void {
    const visible = this.watching();
    const side = chats.filter((chat) => !this.editors.has(chat.id));
    const count = attentionCount(side, this.activeId, visible);
    const tooltip = attentionTooltip(side, this.activeId, visible);
    const status = statusBarText(chats);
    const key = JSON.stringify([count, tooltip, status, attentionCount(chats, "", false)]);
    if (key === this.lastAttention) return;
    this.lastAttention = key;
    if (this.sidebar.view) this.sidebar.view.badge = count ? { value: count, tooltip } : undefined;
    // The home counts every chat that waits or finished unseen; a chat's tab clears its mark when the user looks at it.
    const all = attentionCount(chats, "", false);
    if (this.home.view) this.home.view.badge = all ? { value: all, tooltip: attentionTooltip(chats, "", false) } : undefined;
    if (status) {
      this.statusItem.text = status;
      this.statusItem.show();
    } else {
      this.statusItem.hide();
    }
  }

  private onVisibilityChange(): void {
    for (const surface of [this.sidebar, ...this.editors.values()]) {
      const active = this.activeOf(surface);
      if (this.watching(surface) && active) active.unread = false;
    }
    for (const surface of this.prismHome.values()) {
      if (this.watching(surface) && surface.prismUnread) {
        surface.prismUnread = false;
        this.updatePrismPanel(surface);
      }
    }
    this.lastAttention = "";
    this.postChats();
  }

  private postChat(chat: ChatSession, message: ChatMessage): void {
    if (chat.closed) return;
    if (this.swapping === chat && chat.swap) return void chat.swap.push(message);
    this.post({ ...message, chatId: chat.id });
  }

  /** The icon URIs belong to one webview, so each panel gets its own. */
  async postIconTheme(only?: Surface): Promise<void> {
    await Promise.all(
      (only ? [only] : this.allSurfaces()).map(async (surface) => {
        if (!surface.webview) return;
        const theme = await loadIconTheme(surface.webview).catch((error: unknown) => {
          this.output.appendLine(`[icon theme] ${describeError(error)}`);
          return null;
        });
        this.post({ type: "icon-theme", theme }, surface);
      }),
    );
  }

  /** `to` names the panel; without it, a message about a chat goes to that chat's panel, a Prism tab's to its editor tab, and the rest to every panel. */
  private post(message: ToWebview, to?: Surface): void {
    this.posted.fire(message);
    if (to) return this.send(to, message);
    if ("chatId" in message) return this.send(this.surfaceOf(message.chatId), message);
    if (message.type === "review") {
      const target = this.prismHome.get(message.reviewId) ?? this.sidebar;
      if (target !== this.sidebar) this.updatePrismPanel(target, message.state);
      return this.send(target, message);
    }
    for (const surface of this.allSurfaces()) this.send(surface, message);
  }

  private send(surface: Surface, message: ToWebview): void {
    if (surface.webview && surface.ready) void surface.webview.postMessage(message);
    // The webview gets `chats`, every `state` and every `review` again on `ready`.
    else if (message.type !== "state" && message.type !== "chats" && message.type !== "review") surface.queue.push(message);
  }

  /** Stops every agent process and forgets the sessions. The chats stay; `restart` closes them. A chat keeps its own model (`keptModel`), because its next session would otherwise take the one of the new process. */
  private disposeAgents(): void {
    this.agentGeneration++;
    for (const chat of this.chats.values()) {
      this.resolveAllPending(chat);
      chat.session = undefined;
      chat.sessionId = undefined;
      chat.options = templateWithRemembered(templateOptions(this.lastOptions), chat.keptModel);
      chat.agentStart = undefined;
      const agent = chat.agent;
      chat.agent = undefined;
      agent?.dispose();
    }
    this.agentRoot = undefined;
    this.usesApiKey = false;
    this.emptySessions.clear();
    this.disposeLister();
  }

  private disposeLister(): void {
    void this.lister?.then((agent) => agent.dispose(), () => undefined);
    this.lister = undefined;
  }

  private html(webview: vscode.Webview, surface?: "home" | "editor" | "prism"): string {
    const nonce = randomBytes(16).toString("base64");
    const asset = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", file));
    const { version } = JSON.parse(readFileSync(path.join(this.extensionUri.fsPath, "package.json"), "utf8")) as { version: string };
    // `script-src` needs the resource origin too: the Shiki languages and themes are separate chunks that load with `import()`.
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; media-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset("chat.css")}">
  <title>beam</title>
</head>
<body data-beam-version="${version}"${surface ? ` data-beam-surface="${surface}"` : ""}>
  <div id="app"></div>
  <script type="module" nonce="${nonce}" src="${asset("chat.js")}"></script>
</body>
</html>`;
  }
}

function toReviewWindow(window: TurnWindow): ReviewWindow {
  return { id: window.id, chatId: window.chatId, start: window.start, end: window.end, paths: window.review?.touchedPaths() ?? [] };
}

function selectOptions(options: acp.SessionConfigOption[]): ConfigSelect[] {
  return options.flatMap((option) => {
    if (option.type !== "select") return [];
    const values = option.options.flatMap((entry) => ("options" in entry ? entry.options : [entry]));
    return [
      {
        id: option.id,
        name: option.name,
        ...(option.category ? { category: option.category } : {}),
        currentValue: option.currentValue,
        values: values.map(({ value, name }) => ({ value, name: name.trim() })),
      },
    ];
  });
}

function terminalAttachment(command: RecordedCommand): TextAttachment {
  return { kind: "text", uri: terminalUri(command.command), ...formatTerminalOutput(command) };
}

async function writeContent(file: string, content: Content): Promise<void> {
  const uri = vscode.Uri.file(file);
  if (content === null) return vscode.workspace.fs.delete(uri, { useTrash: false });
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(file)));
  await vscode.workspace.fs.writeFile(uri, content);
}

/** Synchronous, so that a replayed user message keeps its place before the updates that follow it. */
function isFolder(file: string): boolean {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
}

/** GUI-launched editors may not have the CLI's install folder on PATH, so beam looks in `~/.local/bin`. On Windows it takes the newest `index.js` of the installer's folder, because `agent.cmd` runs PowerShell, which company machines may block. */
function resolveAgentPath(setting: string | undefined): string {
  if (setting && setting !== "agent") return setting;
  if (process.platform === "win32") return newestCli(windowsCliDir()) ?? "agent";
  const installed = path.join(os.homedir(), ".local", "bin", "agent");
  return existsSync(installed) ? installed : "agent";
}

/** `%LOCALAPPDATA%\cursor-agent\versions`, where the official installer and `installCli` put each version. */
function windowsCliDir(): string {
  return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "cursor-agent", "versions");
}

function describeError(error: unknown): string {
  if (error && typeof error === "object") {
    const { message, data, code } = error as { message?: string; data?: { message?: string }; code?: unknown };
    if (code === "ENOENT") return "Couldn't find the Cursor CLI. Install it from cursor.com/cli or set `beam.agentPath`.";
    if (data?.message) return data.message;
    if (message) return message;
  }
  return String(error);
}
