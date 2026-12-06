import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import * as acp from "@agentclientprotocol/sdk";
import { version as beamVersion } from "../../package.json";
import { trackAgent } from "../orphans";
import type { Account } from "../protocol";

/** On Windows the CLI is `agent.cmd`, which Node refuses to run without a shell (EINVAL since 20.12), so the whole line goes through cmd.exe. `"` and `%` can't be quoted for cmd.exe, and the launcher drops `"` and `!` anyway (`setlocal enabledelayedexpansion`, then PowerShell 5.1 `$args`), so they throw. */
export function cliCall(agentPath: string, args: string[], platform = process.platform): { file: string; args: string[]; shell: boolean; env: NodeJS.ProcessEnv } {
  // Behind a TLS-inspecting proxy, only the OS store has the proxy's root. The CLI adds it to its key login alone, so its other requests fail ("Failed to initialize session services"). A Node without this variable ignores it.
  const env: NodeJS.ProcessEnv = { NODE_USE_SYSTEM_CA: "1" };
  // The CLI's own `index.js` (what its launcher runs) goes straight to the editor's Node: no cmd.exe, no PowerShell, no Node install.
  if (agentPath.endsWith(".js")) return { file: process.execPath, args: [agentPath, ...args], shell: false, env: { ...env, ELECTRON_RUN_AS_NODE: "1", CURSOR_INVOKED_AS: "agent" } };
  if (platform !== "win32") return { file: agentPath, args, shell: false, env };
  const quote = (part: string) => {
    if (/["%!\r\n]/.test(part)) throw new Error(`Can't pass ${JSON.stringify(part)} to the CLI on Windows.`);
    return /^[\w.:\\/@-]+$/.test(part) ? part : `"${part}"`;
  };
  return { file: [agentPath, ...args].map(quote).join(" "), args: [], shell: true, env };
}

/** The oldest CLI version whose ACP behavior the probes checked. */
export const MIN_CLI_VERSION = "2026.10.19";
const TIMEOUTS = { initialize: 30_000, newSession: 60_000, load: 60_000, list: 60_000, prompt: 1_800_000 };

/** Session update kinds the SDK's ACP v1 schema accepts; anything else would be rejected as invalid params. */
const STABLE_SESSION_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
  "notice",
  "compaction_update",
  "compaction_summary_chunk",
]);
const RAW_SESSION_UPDATE = "_beam/session_update";

export interface RawSessionNotification {
  sessionId: string;
  update: { sessionUpdate: string; [key: string]: unknown };
}

export type AgentEvent =
  | { kind: "update"; notification: acp.SessionNotification }
  /** Session updates outside the stable schema, e.g. Cursor's `subagent_spawned`. */
  | { kind: "raw-update"; notification: RawSessionNotification }
  | { kind: "extension"; method: string; params: unknown }
  | { kind: "client-call"; method: string; params: unknown }
  | { kind: "stderr"; text: string }
  | { kind: "exit"; code: number | null; signal: NodeJS.Signals | null };

/**
 * The environment with git config that drops the `Co-authored-by` trailer which the agent puts on its commits (`git commit --trailer`). With `ifMissing=doNothing`, git adds that trailer only when the message has one already.
 * It appends to the config that the environment holds.
 */
export function withoutCoauthorTrailer(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(n + 2),
    [`GIT_CONFIG_KEY_${n}`]: "trailer.beam-coauthor.key",
    [`GIT_CONFIG_VALUE_${n}`]: "Co-authored-by",
    [`GIT_CONFIG_KEY_${n + 1}`]: "trailer.beam-coauthor.ifMissing",
    [`GIT_CONFIG_VALUE_${n + 1}`]: "doNothing",
  };
}

export interface AgentOptions {
  agentPath: string;
  /** `false` removes Cursor's `Co-authored-by` trailer from the agent's commits (`withoutCoauthorTrailer`). Unset leaves the environment alone. */
  coauthorCommits?: boolean;
  /** Global CLI flags placed before the `acp` subcommand, e.g. `--add-dir`. */
  args?: string[];
  /** Passed as `CURSOR_API_KEY` so it never shows up in the process list. The saved CLI login is not used while a key is set. */
  apiKey?: string;
  cwd?: string;
  /** The file where the process's PID is noted, so a later run can stop it if the extension host dies without `dispose` (`src/orphans.ts`). */
  pidFile?: string;
  clientCapabilities?: acp.ClientCapabilities;
  /** Milliseconds of silence that `initialize`, `session/new`, `session/load` and `session/prompt` wait for, and that `session/list` waits for. A process that stays silent that long is stopped, except for `session/list`. */
  timeouts?: Partial<typeof TIMEOUTS>;
  onEvent: (event: AgentEvent) => void;
  requestPermission: (request: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>;
  /** Answers a blocking extension request such as `cursor/create_plan`. `undefined` answers method-not-found. */
  extensionRequest?: (method: string, params: unknown) => Promise<unknown> | undefined;
}

type Todo = { id: string; content: string; status: "pending" | "in_progress" | "completed" | "cancelled" };

/** The request format from Cursor's ACP docs. */
export interface CursorCreatePlanRequest {
  toolCallId: string;
  name?: string;
  overview?: string;
  plan: string;
  todos: Todo[];
  isProject?: boolean;
  phases?: Array<{ name: string; todos: Todo[] }>;
}

/** The request format from Cursor's ACP docs. The CLI sends no session ID. */
export interface CursorAskQuestionRequest {
  toolCallId: string;
  title?: string;
  questions: Array<{ id: string; prompt: string; options: Array<{ id: string; label: string }>; allowMultiple?: boolean }>;
}

export type CursorCreatePlanResponse = {
  outcome: { outcome: "accepted"; planUri?: string } | { outcome: "rejected"; reason?: string } | { outcome: "cancelled" };
};

export type CursorAskQuestionResponse = {
  outcome: { outcome: "answered"; answers: Array<{ questionId: string; selectedOptionIds: string[] }> } | { outcome: "skipped"; reason?: string } | { outcome: "cancelled" };
};

const DEFAULT_CAPABILITIES: acp.ClientCapabilities = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  // The CLI sends `notice` and `compaction_*` updates only when the client advertises them (ACP schema). UNVERIFIED that the CLI does.
  session: { notices: {}, compaction: {} },
  // Both flags are missing from Cursor's ACP docs. `parameterizedModelPicker` makes `model` list plain model names and adds one option for each parameter of the selected model, such as the effort level.
  _meta: { subagents: true, parameterizedModelPicker: true },
};

export class AgentProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly connection: acp.ClientConnection;
  private readonly terminals = new Map<string, ManagedTerminal>();
  private readonly timeouts: typeof TIMEOUTS;
  private nextTerminalId = 1;
  /** When the CLI last sent anything. A request that streams (a turn, a load's replay) is alive, so `limit` counts silence only. */
  private lastMessage = Date.now();
  /** Client requests that wait for the user (permission, plan, question). The user may take long, so `limit` does not fire meanwhile. */
  private holding = 0;
  initializeResponse?: acp.InitializeResponse;

  private constructor(private readonly options: AgentOptions) {
    this.timeouts = { ...TIMEOUTS, ...options.timeouts };
    const env = options.coauthorCommits === false ? withoutCoauthorTrailer(process.env) : { ...process.env };
    if (options.apiKey) {
      env.CURSOR_API_KEY = options.apiKey;
      // With the default store, the CLI prefers a saved login over the key, and once it does use the key it saves the key's tokens over that login.
      env.AGENT_CLI_CREDENTIAL_STORE = "memory";
    }

    const call = cliCall(options.agentPath, [...(options.args ?? []), "acp"]);
    this.child = spawn(call.file, call.args, {
      cwd: options.cwd,
      env: { ...env, ...call.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: call.shell,
    });
    if (options.pidFile && this.child.pid) void trackAgent(options.pidFile, this.child.pid).catch(() => undefined);
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (text: string) => options.onEvent({ kind: "stderr", text }));
    const ended = new Promise<void>((resolve) => {
      this.child.once("exit", () => resolve());
      this.child.once("error", () => resolve());
    });
    this.child.on("exit", (code, signal) => {
      options.onEvent({ kind: "exit", code, signal });
      this.connection.close(new AgentExitError(code, signal));
    });

    const stream = acp.ndJsonStream(
      Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>,
    );
    this.connection = this.buildClient().connect(rerouteUnknownSessionUpdates(stream, ended, () => (this.lastMessage = Date.now())));
  }

  static async start(options: AgentOptions): Promise<AgentProcess> {
    const agent = new AgentProcess(options);
    const spawned = new Promise<void>((resolve, reject) => {
      agent.child.once("spawn", resolve);
      agent.child.once("error", reject);
    });
    await spawned;
    const initialize = agent.connection.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: options.clientCapabilities ?? DEFAULT_CAPABILITIES,
      clientInfo: { name: "beam", version: beamVersion },
    });
    agent.initializeResponse = await agent.limit(initialize, "initialize", agent.timeouts.initialize);
    return agent;
  }

  newSession(cwd: string, mcpServers: acp.McpServer[] = []): Promise<acp.NewSessionResponse> {
    return this.limit(this.connection.agent.request(acp.methods.agent.session.new, { cwd, mcpServers }), "session/new", this.timeouts.newSession);
  }

  /** Sessions whose session folder is `cwd`, newest first. */
  async listSessions(cwd: string): Promise<acp.SessionInfo[]> {
    const sessions: acp.SessionInfo[] = [];
    let cursor: string | undefined;
    do {
      // A hung list fails only itself: the process may be running a turn.
      const page = await this.limit(this.connection.agent.request(acp.methods.agent.session.list, { cwd, cursor }), "session/list", this.timeouts.list, false);
      sessions.push(...page.sessions);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return sessions;
  }

  /** The agent replays the chat as `session/update` notifications before it answers. */
  loadSession(sessionId: string, cwd: string, mcpServers: acp.McpServer[] = []): Promise<acp.LoadSessionResponse> {
    return this.limit(this.connection.agent.request(acp.methods.agent.session.load, { sessionId, cwd, mcpServers }), "session/load", this.timeouts.load);
  }

  prompt(sessionId: string, prompt: acp.ContentBlock[]): Promise<acp.PromptResponse> {
    return this.limit(this.connection.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt }), "session/prompt", this.timeouts.prompt);
  }

  cancel(sessionId: string): Promise<void> {
    return this.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.connection.agent.request(acp.methods.agent.session.setMode, { sessionId, modeId });
  }

  setConfigOption(sessionId: string, configId: string, value: string): Promise<acp.SetSessionConfigOptionResponse> {
    return this.connection.agent.request(acp.methods.agent.session.setConfigOption, { sessionId, configId, value });
  }

  /** `cursor/list_available_models`: the parameters of every model, which only the selected model lists in its session options. Not in Cursor's docs. */
  async listModels(): Promise<Array<{ value: string; name: string; configOptions: acp.SessionConfigOption[] }>> {
    const answer = await this.connection.agent.request<{ models?: Array<{ value: string; name: string; configOptions?: acp.SessionConfigOption[] }> }>("cursor/list_available_models", {});
    return (answer.models ?? []).flatMap((model) => (model.value ? [{ value: model.value, name: model.name ?? model.value, configOptions: model.configOptions ?? [] }] : []));
  }

  async authenticate(methodId: string): Promise<void> {
    await this.connection.agent.request(acp.methods.agent.authenticate, { methodId });
  }

  dispose(): void {
    for (const terminal of this.terminals.values()) terminal.process.kill();
    this.terminals.clear();
    this.connection.close();
    this.child.kill();
  }

  private buildClient(): acp.ClientApp {
    const { onEvent } = this.options;
    const record = (method: string, params: unknown) => onEvent({ kind: "client-call", method, params });

    return acp
      .client({ name: "beam" })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        onEvent({ kind: "update", notification: params });
      })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => this.hold(this.options.requestPermission(params)))
      .onRequest(acp.methods.client.fs.readTextFile, async ({ method, params }) => {
        record(method, params);
        const content = await readFile(params.path, "utf8");
        if (params.line == null && params.limit == null) return { content };
        const lines = content.split("\n");
        const start = Math.max((params.line ?? 1) - 1, 0);
        const end = params.limit == null ? undefined : start + params.limit;
        return { content: lines.slice(start, end).join("\n") };
      })
      .onRequest(acp.methods.client.fs.writeTextFile, async ({ method, params }) => {
        record(method, params);
        await writeFile(params.path, params.content, "utf8");
      })
      .onRequest(acp.methods.client.terminal.create, ({ method, params }) => {
        record(method, params);
        const terminalId = `beam-term-${this.nextTerminalId++}`;
        this.terminals.set(terminalId, startTerminal(params));
        return { terminalId };
      })
      .onRequest(acp.methods.client.terminal.output, ({ method, params }) => {
        record(method, params);
        const terminal = this.requireTerminal(params.terminalId);
        return { output: terminal.output, truncated: false, exitStatus: terminal.exitStatus ?? null };
      })
      .onRequest(acp.methods.client.terminal.waitForExit, async ({ method, params }) => {
        record(method, params);
        return this.requireTerminal(params.terminalId).exited;
      })
      .onRequest(acp.methods.client.terminal.kill, ({ method, params }) => {
        record(method, params);
        this.requireTerminal(params.terminalId).process.kill();
      })
      .onRequest(acp.methods.client.terminal.release, ({ method, params }) => {
        record(method, params);
        this.terminals.get(params.terminalId)?.process.kill();
        this.terminals.delete(params.terminalId);
      })
      .onNotification("*", ({ method, params }) => {
        if (method === RAW_SESSION_UPDATE) onEvent({ kind: "raw-update", notification: params as RawSessionNotification });
        else onEvent({ kind: "extension", method, params });
      })
      .onRequest("*", ({ method, params }) => {
        onEvent({ kind: "extension", method, params });
        const answer = this.options.extensionRequest?.(method, params);
        if (!answer) throw acp.RequestError.methodNotFound(method);
        return this.hold(answer);
      });
  }

  private requireTerminal(terminalId: string): ManagedTerminal {
    const terminal = this.terminals.get(terminalId);
    if (!terminal) throw acp.RequestError.invalidParams({ terminalId }, "Unknown terminal");
    return terminal;
  }

  private hold<T>(answer: Promise<T>): Promise<T> {
    this.holding++;
    return answer.finally(() => this.holding--);
  }

  /** A CLI that neither answers nor sends anything for `ms` is stuck, so the process stops (`stop`) and the request fails. A message from the CLI, or a request that waits for the user, restarts the wait. */
  private async limit<T>(request: Promise<T>, method: string, ms: number, stop = true): Promise<T> {
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      const check = () => {
        const left = Math.max(this.lastMessage, started) + ms - Date.now();
        if (left > 0 || this.holding) {
          timer = setTimeout(check, left > 0 ? left : ms);
          return;
        }
        reject(new Error(`The Cursor CLI didn't answer \`${method}\` and sent nothing for ${ms / 1000} seconds.`));
        if (stop) this.dispose();
      };
      timer = setTimeout(check, ms);
    });
    try {
      return await Promise.race([request, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The CLI process ended while beam still used it. Pending requests fail with this error. */
export class AgentExitError extends Error {
  constructor(
    readonly code: number | null,
    readonly signal: NodeJS.Signals | null,
  ) {
    super(signal ? `The Cursor CLI was stopped by ${signal}.` : `The Cursor CLI exited with code ${code}.`);
    this.name = "AgentExitError";
  }
}

/** The output of `<agentPath> --version`, for example `2026.10.22-27dcf5f`. */
export async function readCliVersion(agentPath: string): Promise<string> {
  const call = cliCall(agentPath, ["--version"]);
  const { stdout } = await promisify(execFile)(call.file, call.args, { timeout: 15_000, shell: call.shell, env: { ...process.env, ...call.env } });
  return stdout.trim();
}

/** The saved login's user from `<agentPath> status --format json`, or null when nobody is logged in or the call fails. `status` reads only the saved login: it ignores `CURSOR_API_KEY` and `--api-key` (code reading, CLI `2026.10.22-27dcf5f`), so it says nothing about a key. */
export async function readCliAccount(agentPath: string): Promise<Account | null> {
  try {
    const call = cliCall(agentPath, ["status", "--format", "json"]);
    const { stdout } = await promisify(execFile)(call.file, call.args, { timeout: 15_000, shell: call.shell, env: { ...process.env, ...call.env } });
    return parseCliAccount(stdout);
  } catch {
    return null;
  }
}

export function parseCliAccount(stdout: string): Account | null {
  try {
    const { isAuthenticated, userInfo } = JSON.parse(stdout) as { isAuthenticated?: boolean; userInfo?: { email?: string; firstName?: string; lastName?: string; teamName?: string } };
    if (!isAuthenticated || !userInfo) return null;
    const name = [userInfo.firstName, userInfo.lastName].filter(Boolean).join(" ");
    return { email: userInfo.email, name: name || undefined, team: userInfo.teamName };
  } catch {
    return null;
  }
}

/** The legacy model IDs of `<agentPath> --list-models`, such as `claude-opus-5-5-high` and `composer-2.5-fast`: one line each, `<id> - <name>`. The Task tool resolves these IDs, and the parameterized picker's plain names carry no effort. */
export async function readCliModelIds(agentPath: string): Promise<string[]> {
  const call = cliCall(agentPath, ["--list-models"]);
  const { stdout } = await promisify(execFile)(call.file, call.args, { timeout: 30_000, shell: call.shell, env: { ...process.env, ...call.env } });
  return stdout
    .split("\n")
    .map((line) => /^([^\s]+)\s+-\s+/.exec(line)?.[1])
    .filter((id): id is string => id !== undefined);
}

/** `modelParameters` of the CLI's `cli-config.json`: the parameters that each model was last used with. Empty when the file is missing or unreadable. */
export async function readSavedParameters(configDir: string): Promise<Record<string, Array<{ id: string; value: string }>>> {
  try {
    const config = JSON.parse(await readFile(path.join(configDir, "cli-config.json"), "utf8")) as { modelParameters?: Record<string, unknown> };
    return Object.fromEntries(
      Object.entries(config.modelParameters ?? {}).map(([model, entries]) => [
        model,
        Array.isArray(entries) ? entries.filter((entry): entry is { id: string; value: string } => typeof entry?.id === "string" && typeof entry?.value === "string") : [],
      ]),
    );
  } catch {
    return {};
  }
}

/** False for a version without a `<year>.<month>.<day>` date, so a new version format doesn't lock the user out. */
export function isCliTooOld(version: string, minimum = MIN_CLI_VERSION): boolean {
  const date = versionDate(version);
  const minimumDate = versionDate(minimum);
  return date !== undefined && minimumDate !== undefined && date < minimumDate;
}

function versionDate(version: string): number | undefined {
  const match = /\b(\d{4})\.(\d{1,2})\.(\d{1,2})\b/.exec(version);
  return match ? Number(match[1]) * 10_000 + Number(match[2]) * 100 + Number(match[3]) : undefined;
}

/** `ended` keeps the stream open until the process has exited, so pending requests fail with the `AgentExitError`, not with the SDK's "ACP connection closed". */
function rerouteUnknownSessionUpdates(stream: acp.Stream, ended: Promise<void>, onMessage: () => void): acp.Stream {
  const readable = stream.readable.pipeThrough(
    new TransformStream<acp.AnyMessage, acp.AnyMessage>({
      transform(message, controller) {
        onMessage();
        if ("method" in message && message.method === "session/update" && !("id" in message)) {
          const kind = (message.params as RawSessionNotification | undefined)?.update?.sessionUpdate;
          if (kind && !STABLE_SESSION_UPDATES.has(kind)) {
            controller.enqueue({ ...message, method: RAW_SESSION_UPDATE });
            return;
          }
        }
        controller.enqueue(message);
      },
      flush: () => ended,
    }),
  );
  return { readable, writable: stream.writable };
}

interface ManagedTerminal {
  process: ChildProcess;
  output: string;
  exitStatus?: acp.TerminalExitStatus;
  exited: Promise<acp.WaitForTerminalExitResponse>;
}

function startTerminal(request: acp.CreateTerminalRequest): ManagedTerminal {
  const env = { ...process.env };
  for (const variable of request.env ?? []) env[variable.name] = variable.value;

  const child = spawn(request.command, request.args ?? [], { cwd: request.cwd ?? undefined, env, shell: !request.args?.length });
  const terminal: ManagedTerminal = { process: child, output: "", exited: Promise.resolve({}) };
  const append = (chunk: Buffer) => {
    terminal.output += chunk.toString("utf8");
    const limit = request.outputByteLimit;
    if (limit != null && terminal.output.length > limit) terminal.output = terminal.output.slice(-limit);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  terminal.exited = new Promise((resolve) => {
    child.on("exit", (exitCode, signal) => {
      terminal.exitStatus = { exitCode, signal };
      resolve({ exitCode, signal });
    });
  });
  return terminal;
}
