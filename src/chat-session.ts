import type * as acp from "@agentclientprotocol/sdk";
import type { AgentProcess, CursorAskQuestionResponse, CursorCreatePlanResponse } from "./acp/agent";
import { describeLast, NEW_CHAT_TITLE, RunText } from "./chats";
import type { Attachment, ChatMessage, ChatStatus, ChatSummary, ConfigSelect, ContextUsage, Delivery, EditChangeInfo, QuestionInfo, ReviewSource, ToolInfo } from "./protocol";
import type { RememberedModel } from "./model-memory";
import type { TurnReview } from "./review";
import type { AgentRoot } from "./root";

export interface Session {
  agent: AgentProcess;
  sessionId: string;
}

export interface SubagentState {
  name: string;
  task: string;
  toolCallId?: string;
  model?: string;
  /** The CLI's state: `running`, `completed`, `cancelled`, ... */
  state: string;
  /** The subagent's own message text; its newest run of chunks is its result. */
  text: RunText;
  /** The result that went to the webview, so an unchanged result is not sent twice. */
  sentText: string;
}

export interface PendingPermission {
  resolve: (response: acp.RequestPermissionResponse) => void;
  /** "Wants to delete a.ts", for the chat's summary. */
  wants: string;
  /** The card that the webview shows, posted again when the webview reloads and loses it. */
  card: Extract<ChatMessage, { type: "permission" }>;
  webSearch?: boolean;
}

/** A `cursor/ask_question` request that waits for the user. */
export interface PendingQuestion {
  resolve: (response: CursorAskQuestionResponse) => void;
  questions: QuestionInfo[];
  /** "Asks: Which color?", for the chat's summary. */
  wants: string;
  /** The card that the webview shows, posted again when the webview reloads and loses it. */
  card: Extract<ChatMessage, { type: "question" }>;
  /** The question came from the `ask_user` tool, which answered at once. Its card outlives the turn, and the answer goes in as a new message. */
  detached?: boolean;
}

/** A `cursor/create_plan` request that waits for Build or Reject. */
export interface PendingPlan {
  resolve: (response: CursorCreatePlanResponse) => void;
  /** "Plan: Rate limit the API", for the chat's summary. */
  wants: string;
  /** The card that the webview shows, posted again when the webview reloads and loses it. */
  card: Extract<ChatMessage, { type: "plan" }>;
}

/** One chat (tab). Each chat has its own agent process, session, mode, model, turn and edit review. */
export class ChatSession {
  title = NEW_CHAT_TITLE;
  /** The CLI or the first message named the chat. */
  titled = false;
  /** The skills that led the first message, which named the chat. A CLI title that starts with one of them is dropped. */
  leadSkills: string[] = [];
  /** The first message carried a note of beam (`PLAN_MODELS_NOTE`, `MULTITASK_NOTE`), and the CLI names a chat from the whole prompt, so a CLI title is dropped. */
  keepTitle = false;
  status: ChatStatus = "idle";
  options: ConfigSelect[] = [];
  /** The model and its parameters that this tab keeps. The CLI gives every new and every loaded session the model of its agent process, which comes from the global `cli-config.json`, so beam sets these again after that. */
  keptModel?: RememberedModel;
  /** This chat's agent process. It starts with the chat's first session and stops when the chat closes. */
  agent?: AgentProcess;
  agentStart?: Promise<AgentProcess>;
  /** Counts `set-option` requests, so the response of an older one cannot undo a newer choice. */
  optionRequest = 0;
  /** One pending `session/new` or `session/load` at a time, so a prompt sent during the warm-up uses the same session. */
  session?: Promise<Session>;
  sessionId?: string;
  /** The session of an agent process that exited by itself. The next session loads it, so the agent keeps the chat's context. */
  lostSessionId?: string;
  /** The tab came back from the saved tabs of the workspace. Its session loads without the options of the template, because the CLI restores the chat's own mode and model. */
  fromSave = false;
  /** A restored tab whose webview has no transcript: the CLI replays the session when the tab becomes active. */
  needsReplay = false;
  /** A session that the CLI replays while the panel already shows its chat. `onUpdate` drops its updates. */
  replaying?: string;
  /** A chat opened from the history shows its kept tail while the CLI loads the session. The replay's messages wait here and go to the panel as one `replay`, which replaces the tail. */
  swap?: ChatMessage[];
  /** A replay has seen an `Update TODOs` tool call: the first one replaces the list, the later ones merge into it. */
  todosReplayed = false;
  /** Keys are `<sessionId>:<toolCallId>`: the parent's and the subagents' tool calls. */
  readonly tools = new Map<string, ToolInfo>();
  /** When each live shell tool call arrived, by tool key, to find its background shell file when it completes. */
  readonly shellStarts = new Map<string, number>();
  /** The CLI's background shell files that a tool call of this chat took. */
  readonly shellFiles = new Set<string>();
  /** The background shell file of each tool call, by the tool call ID that the webview knows, for Stop. */
  readonly shellFileOf = new Map<string, string>();
  /** Keys are the subagent session IDs. */
  readonly subagents = new Map<string, SubagentState>();
  readonly pendingPermissions = new Map<string, PendingPermission>();
  readonly pendingQuestions = new Map<string, PendingQuestion>();
  /** Keys are the tool call IDs of the plans. */
  readonly pendingPlans = new Map<string, PendingPlan>();
  /** The user accepted a plan with Build: when the turn has ended without a stop or an error, the chat switches to Agent mode and implements it. */
  buildPlan = false;
  /** With `buildPlan`: the plan as an attachment, and the legacy model ID of the Task subagents that implement it (none: the model of the chat). */
  subagentBuild?: { card: PendingPlan["card"]; model?: string };
  /** `prism_review` named what to review: when the turn has ended without a stop or an error, Prism reviews it on the chat's model. */
  prismStart?: ReviewSource;
  /** The edit review of the running turn. */
  review?: TurnReview;
  /** The reviews of this chat's turns. */
  readonly reviewIds = new Set<string>();
  /** The newest turn with a changes card, whose line counts the summary shows. */
  changesTurn?: string;
  added = 0;
  removed = 0;
  /** Edit tool call key to turn ID. */
  readonly editTurns = new Map<string, string>();
  /** Edit tool call key to what that edit changed, once it completed and its file was read. */
  readonly editChanges = new Map<string, EditChangeInfo>();
  /** The edit tool calls whose change is being read or was read, so a second completed update starts no second read. */
  readonly editReads = new Set<string>();
  /** The key of the newest tool call of the parent agent. Only its updates change the step. */
  newestTool?: string;
  /** The newest uninterrupted run of the parent agent's message chunks: the final reply of a finished turn. */
  reply = new RunText();
  /** What the parent agent does now. */
  step?: string;
  /** How the last turn ended, or a restored chat. */
  outcome?: string;
  unread = false;
  /** The context usage that the webview shows. It stays when a later read fails, so the ring does not flicker. */
  usage?: ContextUsage;
  /** Counts the reads of `usage`, so a slow older read cannot replace a newer one. */
  usageRead = 0;
  /** A read of `usage` is running, so the poll starts no second one. */
  usageReading = false;
  /** Reads `usage` while a turn runs, because the CLI updates its store after each step. */
  usageTimer?: NodeJS.Timeout;
  closed = false;
  /** A git worktree that this chat works in, instead of the agent root of the window. */
  root?: AgentRoot;
  /** The user chose "Run here" while another agent worked on the same root, so beam stops asking in this chat. */
  allowShared = false;
  /** Messages that the user sent while the turn ran. The end of the turn sends the first one. */
  queued: Array<{ id: number; text: string; attachments: Attachment[]; delivery: Delivery; quiet?: boolean }> = [];
  /** The running job already sent the hidden whip steer once; later whips stay visual until the job finishes. */
  whipped = false;
  /** The running turn's message got `PLAN_MODELS_NOTE`, so its reply text (`listed`) holds the Task tool's allowed models until `learnAllowed` reads it. */
  listing = false;
  listed = "";
  /** The messages of the turns that the user stopped, oldest first, while no turn has ended in another way. The next message repeats them, because the CLI can drop the message of a turn that it stopped early. */
  stoppedTexts: string[] = [];
  /** The attachment blocks of those turns (pastes stay in `pasteDir`), sent again with the next message. */
  stoppedBlocks: acp.ContentBlock[] = [];
  /** The last turn failed with an error, so the next message's note says so. */
  turnFailed = false;
  /** Keys of the tool calls of the running turn (parent and subagents) that have not finished. A steering message waits until this is empty. */
  readonly openTools = new Set<string>();
  /** A tool call started in the running turn. A turn that failed after one is not sent again automatically, because the retry could repeat its edits. */
  toolRan = false;
  /** Ends the wait before an automatic retry (Stop, or the chat closing). Set only during that wait. */
  abortRetry?: () => void;
  /** A steering message ended this turn at a step boundary, so the thread shows no "Stopped" note for it. */
  steerCut = false;
  /** The user stopped the chat while its prompt was not sent yet (`starting`), so `prompt` must not send it. */
  stopRequested = false;

  constructor(readonly id: string) {}

  get running(): boolean {
    return this.status === "starting" || this.status === "running";
  }

  get mode(): string | undefined {
    return this.options.find((option) => option.id === "mode")?.currentValue;
  }

  get waiting(): boolean {
    return this.pendingPermissions.size > 0 || this.pendingQuestions.size > 0 || this.pendingPlans.size > 0;
  }

  get runningSubagents(): number {
    return [...this.subagents.values()].filter((subagent) => subagent.state === "running").length;
  }

  /** The CLI's session ID, also after the agent process exited, so the history still finds the chat's tab. */
  get knownSessionId(): string | undefined {
    return this.sessionId ?? this.lostSessionId;
  }

  summary(): ChatSummary {
    const waitingFor = this.pendingPermissions.values().next().value?.wants ?? this.pendingQuestions.values().next().value?.wants ?? this.pendingPlans.values().next().value?.wants;
    return {
      id: this.id,
      title: this.title,
      status: this.status,
      waiting: this.waiting,
      unread: this.unread,
      last: describeLast({ status: this.status, waitingFor, runningSubagents: this.runningSubagents, step: this.step, outcome: this.outcome }),
      added: this.added,
      removed: this.removed,
      sessionId: this.knownSessionId,
    };
  }
}
