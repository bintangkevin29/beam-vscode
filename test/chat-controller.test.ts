// Runs `ChatController` against `test/fake-agent.mjs`, with a small stand-in for the `vscode` module. No VS Code window, no CLI, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test, type TestContext } from "node:test";
import type { ChatController as Controller } from "../src/chat";
import { ASK_NOTE, BUILD_PROMPT, buildSubagentPrompt, MULTITASK_NOTE, PLAN_MODELS_NOTE, WHIP_PROMPT } from "../src/chats";
import { steerPrompt } from "../src/context";
import { approvalKey, projectDir } from "../src/mcp-approval";
import { OPTIONS_KEY, parseOptions } from "../src/model-memory";
import { MAX_CHATS, pasteUri, textLabel, type ChatSummary, type ContextUsage, type ToWebview } from "../src/protocol";
import type { UsageSource } from "../src/usage";
import { diffOwners, editNote } from "../src/webview/cards-logic";
import { initialState, reduce } from "../src/webview/state";

const fakeAgent = path.join(import.meta.dirname, "fake-agent.mjs");
const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

class Uri {
  constructor(
    readonly scheme: string,
    readonly path: string,
    readonly fragment = "",
    readonly query = "",
  ) {}
  static file(file: string) {
    return new Uri("file", file);
  }
  static parse(value: string) {
    const url = new URL(value);
    return new Uri(url.protocol.slice(0, -1), decodeURIComponent(url.pathname), url.hash.slice(1), url.search.slice(1));
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return new Uri(base.scheme, path.join(base.path, ...parts));
  }
  get fsPath() {
    return this.path;
  }
  with(change: { fragment?: string; scheme?: string; query?: string }) {
    return new Uri(change.scheme ?? this.scheme, this.path, change.fragment ?? this.fragment, change.query ?? this.query);
  }
  toString() {
    return `${this.scheme}://${this.path}${this.fragment ? `#${this.fragment}` : ""}`;
  }
}

class EventEmitter<T> {
  private readonly listeners = new Set<(event: T) => void>();
  readonly event = (listener: (event: T) => void) => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  fire(event: T) {
    for (const listener of [...this.listeners]) listener(event);
  }
  dispose() {
    this.listeners.clear();
  }
}

interface Notice {
  level: string;
  text: string;
  items: string[];
}

/** A stand-in for an editor tab's `WebviewPanel`. `send` delivers a message from its webview. */
function newPanel() {
  const disposed: Array<() => void> = [];
  let receive: (message: unknown) => Promise<void> = async () => {};
  const webview = { posted: [] as ToWebview[], options: {}, html: "", cspSource: "csp", asWebviewUri: (uri: Uri) => uri, postMessage: async (message: ToWebview) => webview.posted.push(message) > 0, onDidReceiveMessage: (listener: typeof receive) => ((receive = listener), { dispose() {} }) };
  return {
    webview,
    title: "",
    iconPath: undefined as unknown,
    visible: true,
    active: true,
    viewColumn: 1,
    reveal() {},
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: (listener: () => void) => (disposed.push(listener), { dispose() {} }),
    dispose: () => disposed.forEach((listener) => listener()),
    send: (message: unknown) => receive(message),
  };
}

const stub = {
  settings: {} as Record<string, unknown>,
  folders: [] as string[],
  notices: [] as Notice[],
  focused: true,
  focusListeners: [] as Array<() => void>,
  /** The answers to the next notifications that offer buttons. */
  answers: [] as Array<string | undefined>,
  commands: [] as string[],
  editor: undefined as unknown,
  statusItems: [] as Array<{ text: string; visible: boolean; command: string }>,
  panels: [] as Array<ReturnType<typeof newPanel>>,
};

function notice(level: string, text: string, items: string[]): Promise<string | undefined> {
  stub.notices.push({ level, text, items });
  return Promise.resolve(items.length ? stub.answers.shift() : undefined);
}

const vscodeStub = {
  Uri,
  EventEmitter,
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  FileType: { File: 1, Directory: 2 },
  TabInputText: class {},
  Range: class {},
  ProgressLocation: { Notification: 15 },
  ViewColumn: { Active: -1, Beside: -2 },
  window: {
    createWebviewPanel() {
      const panel = newPanel();
      stub.panels.push(panel);
      return panel;
    },
    get state() {
      return { focused: stub.focused };
    },
    onDidChangeWindowState(listener: () => void) {
      stub.focusListeners.push(listener);
      return { dispose() {} };
    },
    withProgress: (_options: unknown, task: () => Promise<unknown>) => task(),
    createStatusBarItem() {
      const item = {
        text: "",
        tooltip: "",
        name: "",
        command: "",
        visible: false,
        show() {
          this.visible = true;
        },
        hide() {
          this.visible = false;
        },
        dispose() {},
      };
      stub.statusItems.push(item);
      return item;
    },
    showInformationMessage: (text: string, ...items: string[]) => notice("info", text, items),
    showWarningMessage: (text: string, ...items: string[]) => notice("warning", text, items),
    showErrorMessage: (text: string, ...items: string[]) => notice("error", text, items),
    get activeTextEditor() {
      return stub.editor;
    },
    visibleTextEditors: [],
    tabGroups: { all: [] },
    activeTerminal: undefined,
  },
  workspace: {
    get workspaceFolders() {
      return stub.folders.map((folder) => ({ uri: Uri.file(folder) }));
    },
    workspaceFile: undefined,
    getConfiguration: () => ({
      get: (key: string) => stub.settings[key],
      update: async (key: string, value: unknown) => {
        if (value === undefined) delete stub.settings[key];
        else stub.settings[key] = value;
      },
    }),
    textDocuments: [],
    asRelativePath: (uri: Uri) => uri.fsPath,
    fs: { stat: async () => ({ type: 1 }) },
  },
  commands: {
    executeCommand: async (command: string) => {
      stub.commands.push(command);
    },
  },
  languages: { getDiagnostics: () => [] },
  extensions: { all: [] },
};

let ChatController: typeof Controller;
before(async () => {
  const load = (Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown })._load;
  (Module as unknown as { _load: unknown })._load = function (this: unknown, request: string, ...rest: unknown[]) {
    return request === "vscode" ? vscodeStub : load.call(this, request, ...rest);
  };
  ({ ChatController } = await import("../src/chat"));
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=test@beam", "-c", "user.name=test", ...args], { cwd }).toString();

function repo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "beam-controller-test-"));
  folders.push(root);
  git(root, "init", "-q");
  writeFileSync(path.join(root, "shared.txt"), "base\n");
  writeFileSync(path.join(root, "own-a.txt"), "base\n");
  writeFileSync(path.join(root, "own-b.txt"), "base\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  return root;
}

async function waitFor<T>(find: () => T | undefined | false, what: string, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** The fake names a session `fake-<pid>-<n>`, so the session tells which agent process holds it. */
const pidOf = (sessionId: string | undefined) => Number(sessionId?.split("-")[1]);

const optionsText = (options: Array<{ id: string; category?: string; currentValue: string }>) => options.map((option) => `${option.id}${option.category ? `(${option.category})` : ""}=${option.currentValue}`).join(" ");

async function setup(t: TestContext, settings: Record<string, unknown> = {}, env: Record<string, number> = {}, remembered?: unknown, usageReader?: (source: UsageSource) => Promise<ContextUsage | null>, seed: Record<string, unknown> = {}) {
  const root = repo();
  const log = path.join(os.tmpdir(), `beam-controller-log-${process.pid}-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(log, "");
  const store = `${log}.store`;
  process.env.FAKE_AGENT_LOG = log;
  process.env.FAKE_AGENT_STORE = store;
  process.env.FAKE_AGENT_SLOW_MS = "500";
  process.env.FAKE_AGENT_WRITE_MS = String(env.FAKE_AGENT_WRITE_MS ?? 50);
  Object.assign(stub, { settings: { agentPath: fakeAgent, ...settings }, folders: [root], notices: [], focused: true, focusListeners: [], answers: [], commands: [], editor: undefined, statusItems: [], panels: [] });
  const secretValues = new Map<string, string>();
  const secrets = { get: async (key: string) => secretValues.get(key), store: async (key: string, value: string) => void secretValues.set(key, value), delete: async (key: string) => void secretValues.delete(key) };
  const terminals = { commands: () => [], get: () => undefined, latest: () => undefined };
  const output = { lines: [] as string[], appendLine(line: string) { this.lines.push(line); }, append(text: string) { this.lines.push(text); } };
  const memory = { values: new Map<string, unknown>([...(remembered === undefined ? [] : [["beam.lastModel", remembered] as const]), ...Object.entries(seed)]), get: (key: string) => memory.values.get(key), update: async (key: string, value: unknown) => void memory.values.set(key, value) };
  const shared = { values: new Map<string, unknown>(), get: (key: string) => shared.values.get(key), update: async (key: string, value: unknown) => void shared.values.set(key, value) };
  const controller = new ChatController(Uri.file(path.join(import.meta.dirname, "..")) as never, output as never, secrets as never, terminals as never, memory as never, shared as never, usageReader);

  const posted: ToWebview[] = [];
  controller.onDidPost((message) => posted.push(message));
  const webview = { posted: [] as unknown[], options: {}, html: "", cspSource: "csp", asWebviewUri: (uri: Uri) => uri, postMessage: async (message: unknown) => webview.posted.push(message) > 0, onDidReceiveMessage: () => ({ dispose() {} }) };
  const view = { visible: true, badge: undefined as undefined | { value: number; tooltip: string }, webview, visibility: [] as Array<() => void>, onDidChangeVisibility(listener: () => void) { this.visibility.push(listener); return { dispose() {} }; }, onDidDispose: () => ({ dispose() {} }) };
  controller.resolveWebviewView(view as never);

  t.after(() => {
    controller.dispose();
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_STORE;
    delete process.env.FAKE_AGENT_SLOW_MS;
    delete process.env.FAKE_AGENT_WRITE_MS;
    rmSync(log, { force: true });
    rmSync(store, { force: true });
  });

  const calls = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { pid: number; method?: string; params?: Record<string, unknown> });
  const of = <T extends ToWebview["type"]>(type: T, chatId?: string) => posted.filter((message): message is Extract<ToWebview, { type: T }> => message.type === type && (chatId === undefined || ("chatId" in message && message.chatId === chatId)));
  const summary = (id: string): ChatSummary => {
    const found = controller.summaries().find((chat) => chat.id === id);
    assert.ok(found, `chat ${id} is open`);
    return found;
  };
  const options = (id: string) => optionsText(of("state", id).at(-1)?.options ?? []);
  // A new chat shows template options at once, so the session ID tells that its own session exists.
  const warm = (id: string) => waitFor(() => controller.summaries().find((chat) => chat.id === id)?.sessionId, `the session of ${id}`);
  const idle = (id: string) => waitFor(() => summary(id).status === "idle", `${id} to be idle`);
  /** The agent processes that the fake saw, in the order of their first message. */
  const pids = () => [...new Set(calls().map((call) => call.pid))];
  return { root, controller, secrets: secretValues, posted, view, webview, stub, calls, pids, memory, shared, output, of, summary, options, warm, idle, ready: () => controller.handle({ type: "ready" }) };
}

test("the first chat exists at ready, and `chats` comes before any message of a chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  // The pickers exist before the warm-up session answers: the first state has a mode and a model option, and the session's list is saved for the next window.
  assert.deepEqual(h.of("state", "chat-1")[0]?.options.map((option) => option.id), ["mode", "model"]);
  assert.ok(parseOptions(h.memory.get(OPTIONS_KEY)).some((option) => option.id === "effort"));

  assert.equal(h.posted[0]?.type, "chats");
  const firstChatMessage = h.posted.findIndex((message) => "chatId" in message);
  assert.ok(firstChatMessage > 0);
  const first = h.of("chats")[0];
  assert.deepEqual(first?.chats.map((chat) => chat.id), ["chat-1"]);
  assert.equal(first?.active, "chat-1");
  assert.equal(first?.apiKey, false);
  assert.equal(first?.root?.path, h.root);
  // The CLI's categories reach the webview, and a parameterized model lists its parameters.
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.equal(h.of("chats").at(-1)?.root?.path, h.root);
  assert.equal(h.summary("chat-1").title, "New chat");
});

test("two chats run their turns at the same time, each in its own agent process, and each message carries its chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  assert.equal(h.of("chats").at(-1)?.active, "chat-2");

  const one = h.controller.prompt("slow first question", [], "chat-1");
  const two = h.controller.prompt("slow second question", [], "chat-2");
  // Both chats running at the same moment is the proof that the turns overlap; a time limit would only make the test depend on the machine's load.
  await waitFor(() => h.summary("chat-1").status === "running" && h.summary("chat-2").status === "running", "both chats to run");
  assert.equal(h.summary("chat-1").title, "slow first question");
  assert.equal(h.summary("chat-2").title, "slow second question");
  await Promise.all([one, two]);

  const text = (id: string) => h.of("chunk", id).map((message) => message.text).join("");
  assert.equal(text("chat-1"), "fake reply: slow first question");
  assert.equal(text("chat-2"), "fake reply: slow second question");
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["end_turn"]);
  assert.equal(h.pids().length, 2, "one agent process for each chat");
  assert.notEqual(pidOf(h.summary("chat-1").sessionId), pidOf(h.summary("chat-2").sessionId));
  assert.equal(h.calls().filter((call) => call.method === "session/new").length, 2);

  // The parent agent's step: "Thinking" came from the thought chunk, then the reply line replaced it.
  assert.equal(h.summary("chat-1").last, "fake reply: slow first question");
  // chat-1 ended while chat-2 was the active tab.
  assert.equal(h.summary("chat-1").unread, true);
  assert.equal(h.summary("chat-2").unread, false);
  assert.deepEqual(h.of("alert").map((alert) => `${alert.chatId}:${alert.kind}`), ["chat-1:finished"]);
  assert.deepEqual(h.stub.notices, []);
  assert.deepEqual(h.view.badge, { value: 1, tooltip: "1 finished" });

  h.controller.switchChat("chat-1");
  assert.equal(h.summary("chat-1").unread, false);
  assert.equal(h.of("chats").at(-1)?.active, "chat-1");
  assert.equal(h.view.badge, undefined);
});

test("the working chat shows its step, and the status bar counts the agents", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");

  const turns = [h.controller.prompt("slow one", [], "chat-1"), h.controller.prompt("slow two", [], "chat-2")];
  await waitFor(() => h.summary("chat-1").last === "Thinking" && h.summary("chat-2").last === "Thinking", "both chats to think");
  assert.equal(h.stub.statusItems[0]?.text, "$(sync~spin) 2 agents working");
  assert.equal(h.stub.statusItems[0]?.visible, true);
  assert.equal(h.stub.statusItems[0]?.command, "beam.openChat");
  await Promise.all(turns);
  assert.equal(h.stub.statusItems[0]?.visible, false);
});

test("the model, its parameters and the mode belong to one chat, and a change does not wait for other chats", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const plain = "model(model)=fake-model effort(thought_level)=medium fast(model_config)=false";

  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "mode", value: "plan" });
  assert.equal(h.options("chat-1"), `mode(mode)=plan ${plain}`);
  assert.equal(h.options("chat-2"), `mode(mode)=agent ${plain}`);

  // A parameter changes in one chat only.
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "effort", value: "high" });
  assert.equal(h.options("chat-1"), "mode(mode)=plan model(model)=fake-model effort(thought_level)=high fast(model_config)=false");
  assert.equal(h.options("chat-2"), `mode(mode)=agent ${plain}`);

  // A new model replaces the parameters of that chat only.
  await h.controller.handle({ type: "set-option", chatId: "chat-2", id: "model", value: "composer-2.5" });
  assert.equal(h.options("chat-1"), "mode(mode)=plan model(model)=fake-model effort(thought_level)=high fast(model_config)=false");
  assert.equal(h.options("chat-2"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  assert.deepEqual(h.memory.get("beam.lastModel"), { model: "composer-2.5", values: { fast: "false" } });

  // The change went to the process of chat-2, and the process of chat-1 never heard of it.
  const changes = h.calls().filter((call) => call.method === "session/set_config_option" && call.params?.configId === "model");
  assert.deepEqual(changes.map((call) => pidOf(String(call.params?.sessionId))), [pidOf(h.summary("chat-2").sessionId)]);

  // A new chat starts with the model that the user chose last.
  const third = h.controller.openChat();
  await h.warm(third!.id);
  assert.equal(h.options("chat-3"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");

  // While chat-1 works, another chat may change its model and parameters.
  const turn = h.controller.prompt("slow work", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const errors = h.of("error", "chat-2").length;
  await h.controller.handle({ type: "set-option", chatId: "chat-2", id: "fast", value: "true" });
  assert.equal(h.of("error", "chat-2").length, errors);
  assert.equal(h.options("chat-2"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=true");
  assert.equal(h.options("chat-1"), "mode(mode)=plan model(model)=fake-model effort(thought_level)=high fast(model_config)=false");
  assert.deepEqual(h.memory.get("beam.lastModel"), { model: "composer-2.5", values: { fast: "true" } });
  await h.controller.handle({ type: "set-option", chatId: "chat-2", id: "mode", value: "ask" });
  assert.equal(h.options("chat-2"), "mode(mode)=ask model(model)=composer-2.5 fast(model_config)=true");
  await turn;
  assert.equal(h.options("chat-1"), "mode(mode)=plan model(model)=fake-model effort(thought_level)=high fast(model_config)=false");
});

test("a model pick and its effort in one message: the effort goes after the model change, once the CLI lists the new model's options", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "model", value: "fake-model", after: { id: "effort", value: "high" } });
  // A model without an effort option: the second change fails with an error, and the model change stays.
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "model", value: "composer-2.5", after: { id: "effort", value: "high" } });
  const changes = h.calls().filter((call) => call.method === "session/set_config_option").map((call) => `${call.params?.configId}=${call.params?.value}`);
  assert.deepEqual(changes, ["model=fake-model", "effort=high", "model=composer-2.5", "effort=high"]);
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  // The model change went through, so the chat keeps it; the error names the option that the new model lacks.
  assert.match(h.of("error", "chat-1").at(-1)?.message ?? "", /effort/);
  assert.deepEqual(h.memory.get("beam.lastModel"), { model: "composer-2.5", values: { fast: "false" } });
});

test("the model catalog comes with the first session, and the executor levels with the first plan card", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const catalog = await waitFor(() => h.of("model-catalog")[0], "the model catalog");
  assert.deepEqual(Object.keys(catalog.catalog), ["fake-model", "composer-2.5"]);
  assert.deepEqual(catalog.catalog["fake-model"]?.map((option) => `${option.id}(${option.category})`), ["effort(thought_level)", "fast(model_config)"]);
  assert.deepEqual(catalog.catalog["composer-2.5"]?.map((option) => option.id), ["fast"]);
  assert.equal(h.of("executors").length, 0, "no plan card yet");

  const turn = h.controller.prompt("create plan", [], "chat-1");
  await waitFor(() => h.of("plan", "chat-1")[0], "the plan card");
  const executors = await waitFor(() => h.of("executors")[0], "the executor ID");
  // The fake lists each model's parameters at their defaults, so the saved level of fake-model is low.
  assert.deepEqual(executors.executors, { "fake-model": "fake-model-low" });
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await turn;

  // A reload of the panel gets both again.
  const before = { catalog: h.of("model-catalog").length, executors: h.of("executors").length };
  await h.ready();
  assert.equal(h.of("model-catalog").length, before.catalog + 1);
  assert.equal(h.of("executors").length, before.executors + 1);
});

test("the first Plan mode message asks the agent for the Task tool's allowed models, the thread hides the note, and the picker keeps the models that the reply lists", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "mode", value: "plan" });
  const turn = h.controller.prompt("create plan", [], "chat-1");
  await waitFor(() => h.of("executors")[0], "the executor ID");
  // The fake lists `fake-model-low` and one model that the picker lacks.
  assert.deepEqual(h.of("executors").at(-1)?.executors, { "fake-model": "fake-model-low" });
  assert.equal(promptTexts(h.calls()).at(-1), `create plan\n\n${PLAN_MODELS_NOTE}`);
  assert.equal(h.of("user", "chat-1").at(-1)?.text, "create plan", "the thread shows no note");
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await turn;
  // One try per run: the next Plan mode message goes out as it is.
  await h.controller.prompt("and then", [], "chat-1");
  assert.equal(promptTexts(h.calls()).at(-1), "and then");
});

test("a chat that has no model of its own starts from the model that the workspace remembered, with its parameters", async (t) => {
  const h = await setup(t, {}, {}, { model: "composer-2.5", values: { fast: "true" } });
  await h.ready();
  await h.warm("chat-1");
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=true");
  assert.equal(h.of("error").length, 0);
  // The fake process started on fake-model, so beam changed it before any prompt.
  const methods = h.calls().filter((call) => call.method === "session/set_config_option").map((call) => `${call.params?.configId}=${call.params?.value}`);
  assert.deepEqual(methods, ["model=composer-2.5", "fast=true"]);

  // A new tab shows the remembered model at once, before its own session answers.
  const second = h.controller.openChat(false);
  assert.equal(h.options(second!.id), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=true");
});

test("a remembered model wins over `beam.model`, and a model that the CLI does not list is skipped with a log line", async (t) => {
  const remembered = await setup(t, { model: "composer-2.5" }, {}, { model: "fake-model", values: { effort: "high" } });
  await remembered.ready();
  await remembered.warm("chat-1");
  assert.equal(remembered.options("chat-1"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=high fast(model_config)=false");
  remembered.controller.dispose();

  const gone = await setup(t, { model: "composer-2.5" }, {}, { model: "gone-model", values: { effort: "high" } });
  await gone.ready();
  await gone.warm("chat-1");
  // The parameters of the missing model are not applied to another model, and `beam.model` takes over.
  assert.equal(gone.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  assert.equal(gone.of("error").length, 0);
  assert.ok(gone.output.lines.some((line) => line.includes("the remembered model gone-model is not in the CLI's list")));
  // Nothing the user chose changed, so the memory stays as it was.
  assert.deepEqual(gone.memory.get("beam.lastModel"), { model: "gone-model", values: { effort: "high" } });
});

test("a chat that restarts its agent keeps its own model, not the one that the workspace remembers", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "model", value: "composer-2.5" });
  await h.controller.handle({ type: "set-option", chatId: "chat-2", id: "effort", value: "low" });
  assert.deepEqual(h.memory.get("beam.lastModel"), { model: "fake-model", values: { effort: "low", fast: "false" } });

  await h.controller.prompt("first", [], "chat-1");
  await h.controller.prompt("please crash", [], "chat-1");
  await h.controller.prompt("again", [], "chat-1");
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  assert.equal(h.options("chat-2"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=low fast(model_config)=false");
});

test("`beam.model` is a model name for a new agent process; a rejected name posts the error and keeps the CLI's model", async (t) => {
  const accepted = await setup(t, { model: "composer-2.5" });
  await accepted.ready();
  await accepted.warm("chat-1");
  assert.equal(accepted.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  assert.equal(accepted.of("error").length, 0);
  accepted.controller.dispose();

  const rejected = await setup(t, { model: "composer-2.5[fast=true]" });
  await rejected.ready();
  await rejected.warm("chat-1");
  assert.equal(rejected.options("chat-1"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.match(rejected.of("error", "chat-1")[0]?.message ?? "", /^Couldn't select the model "composer-2\.5\[fast=true\]" from the beam\.model setting: Invalid model value: composer-2\.5\[fast=true\]\. The agent keeps fake-model\.$/);
});

test("an approval request marks its chat as waiting, names the request, and alerts when the chat is in the background", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  h.controller.switchChat("chat-1");

  const turn = h.controller.prompt("please ask for permission", [], "chat-2");
  const request = await waitFor(() => h.of("permission", "chat-2")[0], "the permission request");
  assert.equal(request.title, "Delete `/fake/doomed.txt`");
  await waitFor(() => h.summary("chat-2").waiting, "chat-2 to wait");
  assert.equal(h.summary("chat-2").last, "Wants to delete /fake/doomed.txt");
  assert.deepEqual(h.of("alert").map((alert) => `${alert.chatId}:${alert.kind}`), ["chat-2:waiting"]);
  assert.deepEqual(h.view.badge, { value: 1, tooltip: "1 waiting for approval" });
  assert.equal(h.stub.statusItems[0]?.text, "$(bell) 1 waiting for approval");

  await h.controller.handle({ type: "permission", chatId: "chat-2", id: request.id, optionId: "allow-once" });
  await turn;
  assert.equal(h.summary("chat-2").waiting, false);
  assert.equal(h.of("chunk", "chat-2").map((message) => message.text).join(""), "permission: allow-once");
  assert.equal(h.of("permission-resolved", "chat-2").length, 1);
  // The chat finished in the background, so the badge now counts it as finished.
  assert.deepEqual(h.view.badge, { value: 1, tooltip: "1 finished" });
});

test("a to-do list from the agent reaches the webview of its chat, with the merge flag", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("todos", [], "chat-1");
  const lists = h.of("todos", "chat-1");
  assert.deepEqual(lists.map((list) => [list.merge, list.todos.map((todo) => `${todo.id}:${todo.status}`)]), [
    [false, ["1:in_progress", "2:pending", "3:pending"]],
    [true, ["1:completed", "2:in_progress"]],
    [true, ["2:completed", "3:in_progress"]],
    [true, ["3:completed"]],
  ]);
});

test("plan, usage, notice and compaction updates reach the webview of their chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("updates", [], "chat-1");
  assert.deepEqual(h.of("todos", "chat-1").map((list) => [list.merge, list.todos.map((todo) => `${todo.id}:${todo.content}:${todo.status}`)]), [[false, ["plan-0:Read:completed", "plan-1:Write:in_progress"]]]);
  assert.deepEqual(h.of("usage", "chat-1").map((message) => message.usage && [message.usage.used, message.usage.max]), [[1200, 200000]]);
  assert.deepEqual(h.of("note", "chat-1").map((message) => message.text), ["Warning: Model switched", "Context compacted"]);
});

test("a chat loaded from the history gets its to-do list from the replayed Update TODOs tool calls", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const loaded = await h.controller.loadSession("fake-todos-elsewhere-1", "An older chat");
  assert.ok(loaded);
  // The first call replaces the list; the later ones carry only the changed items, so they merge.
  assert.deepEqual(h.of("todos", loaded.id).map((list) => [list.merge, list.todos.map((todo) => `${todo.id}:${todo.status}`)]), [
    [false, ["1:in_progress", "2:pending"]],
    [true, ["1:completed", "2:in_progress"]],
    [true, ["2:completed"]],
  ]);
});

test("a question from the agent shows a card, marks its chat as waiting, and sends the user's answers back", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  h.controller.switchChat("chat-1");

  const turn = h.controller.prompt("ask question multi", [], "chat-2");
  const card = await waitFor(() => h.of("question", "chat-2")[0], "the question card");
  assert.equal(card.title, "Need input");
  assert.deepEqual(card.questions.map((question) => [question.id, question.allowMultiple, question.options.map((option) => option.id)]), [["q1", false, ["red", "blue"]], ["q2", true, ["apple", "pear", "plum"]]]);
  await waitFor(() => h.summary("chat-2").waiting, "chat-2 to wait");
  assert.equal(h.summary("chat-2").last, "Asks: Need input");
  assert.deepEqual(h.of("alert").map((alert) => `${alert.chatId}:${alert.kind}`), ["chat-2:waiting"]);

  // Answers that don't fit leave the card open: a missing question, an unknown option, and two options for a single-choice question.
  await h.controller.handle({ type: "answer-question", chatId: "chat-2", id: card.id, outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["red"] }] });
  await h.controller.handle({ type: "answer-question", chatId: "chat-2", id: card.id, outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["green"] }, { questionId: "q2", selectedOptionIds: ["pear"] }] });
  await h.controller.handle({ type: "answer-question", chatId: "chat-2", id: card.id, outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["red", "blue"] }, { questionId: "q2", selectedOptionIds: ["pear"] }] });
  assert.equal(h.of("question-resolved", "chat-2").length, 0);
  assert.equal(h.summary("chat-2").waiting, true);

  const answers = [{ questionId: "q1", selectedOptionIds: ["blue"] }, { questionId: "q2", selectedOptionIds: ["apple", "plum"] }];
  await h.controller.handle({ type: "answer-question", chatId: "chat-2", id: card.id, outcome: "answered", answers });
  await turn;
  assert.equal(h.summary("chat-2").waiting, false);
  assert.equal(h.of("chunk", "chat-2").map((message) => message.text).join(""), "question: answered q1=blue,q2=apple+plum");
  assert.deepEqual(h.of("question-resolved", "chat-2").map(({ id, outcome, answers }) => ({ id, outcome, answers })), [{ id: card.id, outcome: "answered", answers }]);
  // A second answer to the same card changes nothing.
  await h.controller.handle({ type: "answer-question", chatId: "chat-2", id: card.id, outcome: "skipped" });
  assert.equal(h.of("question-resolved", "chat-2").length, 1);

  // The reducer turns the two messages into one card with its answers.
  const item = reduce(initialState, [...h.of("question", "chat-2"), ...h.of("question-resolved", "chat-2")]).byId["chat-2"]?.items[0];
  assert.deepEqual(item?.kind === "question" ? [item.outcome, item.answers] : undefined, ["answered", answers]);
});

test("the user can skip a question, and a stopped turn cancels it", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  const skipped = h.controller.prompt("ask question", [], "chat-1");
  const first = await waitFor(() => h.of("question", "chat-1")[0], "the question card");
  await h.controller.handle({ type: "answer-question", chatId: "chat-1", id: first.id, outcome: "skipped" });
  await skipped;
  assert.equal(h.of("chunk", "chat-1").map((message) => message.text).join(""), "question: skipped");
  assert.deepEqual(h.of("question-resolved", "chat-1").map((message) => message.outcome), ["skipped"]);

  const stopped = h.controller.prompt("ask question", [], "chat-1");
  await waitFor(() => h.of("question", "chat-1").length === 2, "the second question card");
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await stopped;
  assert.deepEqual(h.of("question-resolved", "chat-1").map((message) => message.outcome), ["skipped", "cancelled"]);
  assert.equal(h.summary("chat-1").waiting, false);
});

test("a question that the card cannot show gets method-not-found, so the CLI falls back", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  await h.controller.prompt("ask question malformed", [], "chat-1");
  assert.equal(h.of("question", "chat-1").length, 0);
  assert.equal(h.of("chunk", "chat-1").map((message) => message.text).join(""), "question: error -32601");
});

test("a webview that reloads gets the card of a question that still waits", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  const turn = h.controller.prompt("ask question", [], "chat-1");
  const card = await waitFor(() => h.of("question", "chat-1")[0], "the question card");
  await h.ready();
  await waitFor(() => h.of("question", "chat-1").length === 2, "the card again after the reload");
  assert.equal(h.of("question", "chat-1")[1]?.id, card.id);
  await h.controller.handle({ type: "answer-question", chatId: "chat-1", id: card.id, outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["red"] }] });
  await turn;
  assert.equal(h.of("chunk", "chat-1").map((message) => message.text).join(""), "question: answered q1=red");
});

test("a chat that closes while it waits for approval cancels the request", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");

  const turn = h.controller.prompt("ask for permission", [], "chat-2");
  await waitFor(() => h.summary("chat-2").waiting, "chat-2 to wait");
  h.controller.closeChat("chat-2");
  await turn;
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1"]);
  assert.equal(h.of("chats").at(-1)?.active, "chat-1");
  // The agent got `cancelled`, so its turn went on to the end; nothing more reaches the closed chat.
  const sent = h.of("chunk", "chat-2").length;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(h.of("chunk", "chat-2").length, sent);
  assert.equal(h.view.badge, undefined);
});

test("a subagent's steps and result go to the webview, and its events keep the parent's chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");

  await h.controller.prompt("use a subagent", [], "chat-1");
  const events = h.posted.filter((message) => "chatId" in message && message.chatId === "chat-1" && ["subagent", "subagent-step", "subagent-result"].includes(message.type));
  assert.deepEqual(
    events.map((message) => (message.type === "subagent" ? `subagent ${message.state}` : message.type === "subagent-step" ? `step ${message.tool.id} ${message.tool.status}` : `result ${(message as { text: string }).text}`)),
    ["subagent running", "step sub-read pending", "step sub-read completed", "subagent completed", "result The answer is 4"],
  );
  const spawned = h.of("subagent", "chat-1")[0];
  assert.equal(spawned?.name, "generalPurpose");
  assert.equal(spawned?.task, "count the files");
  assert.equal(spawned?.model, "fake-model");
  assert.match(spawned?.toolCallId ?? "", /^fake-task-/);
  assert.equal(spawned?.replayed, undefined);
  const step = h.of("subagent-step", "chat-1").at(-1);
  assert.equal(step?.id, spawned?.id);
  assert.equal(step?.tool.kind, "read");
  assert.deepEqual(step?.tool.locations, ["/fake/notes.txt"]);
  // The Task tool call of the parent has the ID that the subagent names.
  assert.ok(h.of("tool", "chat-1").some((tool) => tool.id === spawned?.toolCallId && tool.status === "completed"));
  assert.equal(h.of("subagent", "chat-2").length, 0);
  assert.equal(h.summary("chat-1").last, "fake reply: use a subagent");
  const lasts = h.of("chats").map((message) => message.chats.find((chat) => chat.id === "chat-1")?.last);
  assert.ok(lasts.includes("1 subagent running"), "the summary counts the running subagent");
  assert.ok(lasts.indexOf("1 subagent running") < lasts.lastIndexOf("fake reply: use a subagent"));
});

test("the first message names a chat, and the CLI's name replaces it", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("name me, a message that is longer than forty-four characters", [], "chat-1");
  const titles = h.of("chats").map((message) => message.chats.find((chat) => chat.id === "chat-1")?.title);
  assert.ok(titles.includes("name me, a message that is longer than forty…"), "the first message named the chat at once");
  assert.equal(h.summary("chat-1").title, "Fake chat title");
});

test("the CLI's title names a chat that no message named, and a later message does not rename it", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const sessionId = h.controller.activeChat()!.sessionId;
  (h.controller as unknown as { onUpdate(update: unknown): void }).onUpdate({ sessionId, update: { sessionUpdate: "session_info_update", title: "From the CLI" } });
  assert.equal(h.summary("chat-1").title, "From the CLI");
  await h.controller.prompt("a later message", [], "chat-1");
  assert.equal(h.summary("chat-1").title, "From the CLI");
});

test("closing a chat cancels its turn, picks a neighbor, keeps one chat, and drops the chat's later messages", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  h.controller.openChat();
  await h.warm("chat-3");
  assert.equal(h.controller.summaries().length, 3);
  h.controller.switchChat("chat-2");

  const turn = h.controller.prompt("slow work that gets stopped", [], "chat-2");
  await waitFor(() => h.summary("chat-2").status === "running", "chat-2 to run");
  const started = Date.now();
  await h.controller.handle({ type: "close-chat", chatId: "chat-2" });
  await turn;
  assert.ok(Date.now() - started < 450, "the cancel ended the slow turn");
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1", "chat-3"]);
  assert.equal(h.of("chats").at(-1)?.active, "chat-3");
  assert.equal(h.of("chunk", "chat-2").some((message) => message.text === "stopped early"), false, "a closed chat gets no more messages");
  assert.equal(h.summary("chat-3").unread, false);

  // Closing the active chat that is not the last one; the one before takes its place.
  await h.controller.handle({ type: "close-chat", chatId: "chat-3" });
  assert.equal(h.of("chats").at(-1)?.active, "chat-1");
  // Closing the last chat leaves a fresh one.
  await h.controller.handle({ type: "close-chat", chatId: "chat-1" });
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-4"]);
  assert.equal(h.of("chats").at(-1)?.active, "chat-4");
  await h.warm("chat-4");
  await h.controller.handle({ type: "close-chat", chatId: "unknown" });
  assert.equal(h.controller.summaries().length, 1);
});

test("resetting a working chat asks first, cancels on confirm, and resets an idle chat without asking", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow work that gets reset", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  // Cancelling the warning keeps the running chat alive.
  h.stub.answers.push(undefined);
  await h.controller.handle({ type: "reset-chat", chatId: "chat-1" });
  assert.equal(h.stub.notices.at(-1)?.level, "warning");
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1"]);
  assert.equal(h.summary("chat-1").status, "running");
  // Confirming cancels the turn and replaces the chat.
  h.stub.answers.push("Reset");
  await h.controller.handle({ type: "reset-chat", chatId: "chat-1" });
  await turn;
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-2"]);
  assert.equal(h.of("chats").at(-1)?.active, "chat-2");
  await h.warm("chat-2");
  const noticesBeforeIdle = h.stub.notices.length;
  for (let count = 1; count < MAX_CHATS; count++) await h.controller.handle({ type: "open-chat" });
  await h.controller.handle({ type: "reset-chat", chatId: "chat-2" });
  assert.equal(h.stub.notices.length, noticesBeforeIdle);
  assert.equal(h.controller.summaries().length, MAX_CHATS);
  await h.controller.handle({ type: "reset-chat", chatId: "unknown" });
  assert.equal(h.controller.summaries().length, MAX_CHATS);
});

test("the tab cap refuses another chat with a message", async (t) => {
  const h = await setup(t);
  await h.ready();
  for (let count = 1; count < MAX_CHATS; count++) await h.controller.handle({ type: "open-chat" });
  assert.equal(h.controller.summaries().length, MAX_CHATS);
  await h.controller.handle({ type: "open-chat" });
  assert.equal(h.controller.summaries().length, MAX_CHATS);
  assert.deepEqual(h.stub.notices, [{ level: "info", text: `beam: ${MAX_CHATS} chats are open. Close one to open another.`, items: [] }]);
  assert.equal(h.of("chats").at(-1)?.active, `chat-${MAX_CHATS}`);
  // Chats that are not open can still be closed.
  await h.controller.handle({ type: "close-chat", chatId: "chat-1" });
  await h.controller.handle({ type: "open-chat" });
  assert.equal(h.controller.summaries().length, MAX_CHATS);
});

test("messages for an unknown chat are ignored", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const before = h.posted.length;
  await h.controller.handle({ type: "prompt", chatId: "nope", text: "hello", attachments: [] });
  await h.controller.handle({ type: "cancel", chatId: "nope" });
  await h.controller.handle({ type: "set-option", chatId: "nope", id: "mode", value: "plan" });
  await h.controller.handle({ type: "permission", chatId: "nope", id: "1", optionId: null });
  await h.controller.handle({ type: "build-plan", chatId: "nope", id: "p" });
  await h.controller.handle({ type: "reject-plan", chatId: "nope", id: "p" });
  await h.controller.handle({ type: "switch-chat", chatId: "nope" });
  assert.equal(h.posted.length, before);
});

test("a restart cancels every turn, closes all chats and leaves one fresh chat on a new process", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const turn = h.controller.prompt("slow work", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const firstPid = h.calls()[0]?.pid;

  h.controller.restart();
  await turn;
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-3"]);
  assert.equal(h.of("chats").at(-1)?.active, "chat-3");
  await h.warm("chat-3");
  const pids = h.pids();
  assert.equal(pids.length, 3, "two processes for the two old chats, one for the new chat");
  assert.equal(pidOf(h.summary("chat-3").sessionId), pids[2]);
  assert.notEqual(pids[2], firstPid);
  assert.equal(h.summary("chat-3").status, "idle");
  assert.equal(h.view.badge, undefined);
});

test("after a crash, only the chat of that process loads its session at its next prompt", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.prompt("first", [], "chat-1");
  await h.controller.prompt("second", [], "chat-2");
  h.controller.openChat();
  await h.warm("chat-3");
  const sessions = (id: string) => h.controller.summaries().find((chat) => chat.id === id)?.sessionId;
  const [one, two, three] = [sessions("chat-1"), sessions("chat-2"), sessions("chat-3")];
  assert.ok(one && two && three);
  assert.equal(new Set([one, two, three].map(pidOf)).size, 3, "three processes");

  await h.controller.prompt("please crash", [], "chat-1");
  const error = h.of("error", "chat-1").at(-1)?.message ?? "";
  assert.match(error, /^The Cursor CLI exited with code 3\. beam starts it again with the next message and continues this chat\./);
  assert.equal(h.summary("chat-1").status, "idle");
  assert.equal(h.summary("chat-1").last, "Stopped by an error");
  // The other chats never noticed: same sessions, no error, and their processes still answer.
  assert.equal(sessions("chat-2"), two);
  assert.equal(sessions("chat-3"), three);
  assert.equal(h.of("error", "chat-2").length + h.of("error", "chat-3").length, 0);
  // The history still finds the crashed chat's tab by session ID.
  assert.equal(h.summary("chat-1").sessionId, one);

  await h.controller.prompt("second again", [], "chat-2");
  await h.controller.prompt("third, in a chat that had no prompt", [], "chat-3");
  assert.equal(h.calls().some((call) => call.method === "session/load"), false, "no other chat loads a session");
  assert.equal(h.pids().length, 3);

  await h.controller.prompt("first again", [], "chat-1");
  assert.equal(h.pids().length, 4, "the crashed chat starts a new process");
  const fresh = h.pids().at(-1);
  const methods = h.calls().filter((call) => call.pid === fresh && call.method).map((call) => `${call.method}${call.method === "session/load" ? `:${call.params?.sessionId}` : ""}`);
  assert.deepEqual(methods, ["initialize", `session/load:${one}`, "session/prompt"]);
  assert.equal(h.of("chunk", "chat-2").map((message) => message.text).join(""), "fake reply: secondfake reply: second again");
  assert.equal(h.summary("chat-2").status, "idle");
  assert.equal(h.of("error", "chat-2").length, 0);
  assert.equal(h.options("chat-2"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
});

test("the history marks open chats, switches to the tab of an open chat, and opens any other chat in a new tab", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("name me", [], "chat-1");
  const sessionId = h.summary("chat-1").sessionId!;

  let listed = await h.controller.listChats();
  assert.deepEqual(listed.map(({ sessionId: id, title, open, current }) => ({ id, title, open, current })), [{ id: sessionId, title: "Fake chat title", open: "chat-1", current: true }]);

  h.controller.openChat();
  await h.warm("chat-2");
  listed = await h.controller.listChats();
  assert.equal(listed[0]?.current, false);
  assert.equal(listed[0]?.open, "chat-1");
  assert.equal((await h.controller.loadSession(sessionId))?.id, "chat-1", "an open chat switches to its tab");
  assert.equal(h.controller.activeChat()?.id, "chat-1");
  assert.equal(h.controller.summaries().length, 2);

  // A chat that is not open gets a new tab, where the CLI replays it. The loading chat's subagent events are replays.
  const loaded = await h.controller.loadSession("fake-elsewhere-1", "An older chat");
  assert.equal(loaded?.id, "chat-3");
  assert.equal(h.summary("chat-3").title, "An older chat");
  assert.equal(h.summary("chat-3").status, "idle");
  assert.equal(h.summary("chat-3").last, "Restored from history");
  assert.equal(h.summary("chat-3").sessionId, "fake-elsewhere-1");
  assert.equal(h.of("chats").at(-1)?.active, "chat-3");
  assert.deepEqual(h.of("user", "chat-3").map((message) => message.text), ["replayed message"]);
  assert.equal(h.of("chunk", "chat-3").map((message) => message.text).join(""), "replayed reply");
  assert.ok(h.of("state", "chat-3").some((state) => state.status === "loading"));
  assert.equal(h.options("chat-3"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.equal((await h.controller.loadSession("fake-elsewhere-1"))?.id, "chat-3");
  assert.equal(h.controller.summaries().length, 3);
});

test("the history popover gets its list from list-history and its chat from open-history-chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("name me", [], "chat-1");
  const sessionId = h.summary("chat-1").sessionId!;

  // The command shows the panel and tells the header to open the popover, which then asks for the list. No Quick Pick opens.
  await h.controller.handle({ type: "set-multitask", on: false });
  await h.controller.showHistory();
  assert.equal(h.of("show-history").length, 1);
  assert.equal(h.of("history").length, 0);

  await h.controller.handle({ type: "list-history" });
  const answer = h.of("history").at(-1);
  assert.equal(answer?.error, undefined);
  assert.deepEqual(answer?.chats.map(({ sessionId: id, title, open, current }) => ({ id, title, open, current })), [{ id: sessionId, title: "Fake chat title", open: "chat-1", current: true }]);

  await h.controller.handle({ type: "open-history-chat", sessionId: "fake-elsewhere-1", title: "An older chat" });
  assert.equal(h.controller.activeChat()?.id, "chat-2");
  assert.equal(h.summary("chat-2").title, "An older chat");
  assert.equal(h.summary("chat-2").sessionId, "fake-elsewhere-1");

  // A chat that is open only switches tabs.
  await h.controller.handle({ type: "open-history-chat", sessionId, title: "Fake chat title" });
  assert.equal(h.controller.activeChat()?.id, "chat-1");
  assert.equal(h.controller.summaries().length, 2);
});

test("a history chat with kept items opens at once: the items come back as a seed, and the replay arrives later as one message", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("name me", [], "chat-1");
  const sessionId = h.summary("chat-1").sessionId!;
  await h.controller.closeChat("chat-1");

  const kept = [{ kind: "assistant", text: "kept reply", key: 1 }];
  await h.controller.handle({ type: "open-history-chat", sessionId, title: "Fake chat title", cached: kept });
  const chatId = h.controller.activeChat()!.id;
  assert.deepEqual(h.of("seed", chatId).at(-1)?.items, kept);
  assert.equal(h.summary(chatId).sessionId, sessionId);
  assert.equal(h.summary(chatId).status, "idle");

  // The replay's messages are held back and sent once, so the panel can swap them for the tail.
  const replay = await waitFor(() => h.of("replay", chatId).at(-1), "the replay");
  assert.equal(replay.messages[0]?.type, "user");
  assert.equal(h.of("user", chatId).length, 0);
  assert.equal(h.of("replay", chatId).length, 1);

  // After the load, a message goes out live.
  await h.controller.prompt("hello", [], chatId);
  await h.idle(chatId);
  assert.equal(h.of("user", chatId).length, 1);
  assert.equal(h.of("error", chatId).length, 0);
});

test("a chat tail kept via keep-recent seeds a past chat opened from home in a new editor tab, without cached in the message", async (t) => {
  const h = await setup(t);
  await h.ready();
  const home = newPanel();
  const view = { visible: true, badge: undefined, webview: home.webview, onDidChangeVisibility: () => ({ dispose() {} }), onDidDispose: () => ({ dispose() {} }) };
  h.controller.resolveHome(view as never);
  await home.send({ type: "ready" });

  // Chat runs in an editor tab, reports its tail, then its tab closes.
  const first = h.controller.openEditor()!;
  const tab1 = h.stub.panels[0]!;
  await tab1.send({ type: "ready" });
  await h.warm(first.id);
  await h.controller.prompt("name me", [], first.id);
  const sessionId = h.summary(first.id).sessionId!;
  const kept = [{ kind: "assistant", text: "stored reply", key: 2 }];
  await tab1.send({ type: "keep-recent", sessionId, items: kept });
  tab1.dispose();

  // Opening the chat later from Home (which has no local recentItems) seeds the new editor tab on ready.
  await home.send({ type: "open-history-chat", sessionId, title: "Fake chat title" });
  const tab2 = h.stub.panels[1]!;
  await tab2.send({ type: "ready" });
  const seeds = (tab2.webview.posted as ToWebview[]).filter((m): m is Extract<ToWebview, { type: "seed" }> => m.type === "seed");
  assert.deepEqual(seeds.at(-1)?.items, kept);
  await waitFor(() => (tab2.webview.posted as ToWebview[]).some((m) => m.type === "replay"), "the replay in the new editor tab");

  // Saved in workspaceState so a fresh controller after reload still seeds it.
  const h2 = await setup(t, {}, {}, undefined, undefined, { [ChatController.recentKey]: h.memory.get(ChatController.recentKey) });
  await h2.ready();
  await h2.controller.handle({ type: "open-history-chat", sessionId, title: "Fake chat title" });
  const restoredId = h2.controller.activeChat()!.id;
  assert.deepEqual(h2.of("seed", restoredId).at(-1)?.items, kept);
});

test("a history list that fails comes back as an error message with no chats, not as a notification", async (t) => {
  const h = await setup(t, { agentPath: path.join(os.tmpdir(), "beam-no-such-agent") });
  await h.controller.handle({ type: "ready" });
  await h.controller.handle({ type: "list-history" });
  const answer = h.of("history").at(-1);
  assert.deepEqual(answer?.chats, []);
  assert.match(answer?.error ?? "", /^Couldn't list the chats: /);
  assert.deepEqual(h.stub.notices, []);
});

test("a hidden panel marks even the active chat unread and notifies with a View button", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");

  h.view.visible = false;
  h.view.visibility.forEach((listener) => listener());
  await h.controller.prompt("hello while hidden", [], "chat-2");
  // The active chat is unread while the panel is hidden, and with a hidden panel every unread chat counts for the badge.
  assert.equal(h.summary("chat-2").unread, true);
  assert.deepEqual(h.view.badge, { value: 1, tooltip: "1 finished" });
  assert.deepEqual(h.of("alert"), []);
  assert.deepEqual(h.stub.notices, [{ level: "info", text: "hello while hidden finished", items: ["View"] }]);

  // View reveals the panel and switches to the chat.
  h.stub.answers.push("View");
  await h.controller.prompt("another one", [], "chat-1");
  await waitFor(() => h.of("chats").at(-1)?.active === "chat-1", "View to switch to chat-1");
  // The panel is still hidden, so the user has seen nothing: switching to a tab does not clear its mark.
  assert.equal(h.summary("chat-1").unread, true);
  assert.equal(h.summary("chat-2").unread, true);

  // Showing the panel clears the unread mark of the active chat only.
  h.view.visible = true;
  h.view.visibility.forEach((listener) => listener());
  assert.equal(h.summary("chat-1").unread, false);
  assert.equal(h.summary("chat-2").unread, true);
  assert.deepEqual(h.view.badge, { value: 1, tooltip: "1 finished" });
  h.controller.switchChat("chat-2");
  assert.equal(h.summary("chat-2").unread, false);
  assert.equal(h.view.badge, undefined);
  await h.controller.prompt("visible and active", [], "chat-2");
  assert.equal(h.summary("chat-2").unread, false);
  assert.equal(h.stub.notices.length, 2);
});

test("a window without focus gets a VS Code notification, and focus clears the unread mark of the active chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const focus = (focused: boolean) => {
    h.stub.focused = focused;
    h.stub.focusListeners.forEach((listener) => listener());
  };

  focus(false);
  await h.controller.prompt("away", [], "chat-1");
  assert.equal(h.summary("chat-1").unread, true);
  assert.deepEqual(h.of("alert"), []);
  assert.deepEqual(h.stub.notices, [{ level: "info", text: "away finished", items: ["View"] }]);

  focus(true);
  assert.equal(h.summary("chat-1").unread, false);
  await h.controller.prompt("back", [], "chat-1");
  assert.equal(h.stub.notices.length, 1);
});

test("a stopped turn is not news", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const turn = h.controller.prompt("slow work", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await turn;
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["cancelled"]);
  assert.equal(h.summary("chat-1").unread, false);
  assert.equal(h.summary("chat-1").last, "Stopped");
  assert.deepEqual(h.of("alert"), []);
});

test("two chats that edit files at the same time flag the files that the other chat touched, on both changes cards", async (t) => {
  // The writes come after both snapshots, as they do when a model thinks first.
  const h = await setup(t, {}, { FAKE_AGENT_WRITE_MS: 300 });
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const shared = path.join(h.root, "shared.txt");
  const ownA = path.join(h.root, "own-a.txt");
  const ownB = path.join(h.root, "own-b.txt");

  const a = h.controller.prompt(`slow write ${shared} from-a and write ${ownA} only-a`, [], "chat-1");
  const b = h.controller.prompt(`slow write ${shared} from-b and write ${ownB} only-b`, [], "chat-2");
  await Promise.all([a, b]);

  const last = (id: string) => h.of("changes", id).at(-1);
  const names = (id: string) => last(id)?.files.map((file) => `${path.basename(file.path)} ${file.source}`);
  // Each chat's snapshot diff also finds the other chat's edit of its own file, as a change that no edit tool call of this chat made.
  assert.deepEqual(names("chat-1"), ["shared.txt edit", "own-a.txt edit", "own-b.txt other"]);
  assert.deepEqual(names("chat-2"), ["shared.txt edit", "own-b.txt edit", "own-a.txt other"]);
  assert.deepEqual(last("chat-1")?.sharedWith, [shared, ownB]);
  assert.deepEqual(last("chat-2")?.sharedWith, [shared, ownA]);
  // The turn IDs are unique across chats.
  assert.notEqual(last("chat-1")?.turn, last("chat-2")?.turn);
  // The summary counts the changed lines of the newest changes card. The other chat's file, which this chat's turn only found, is not this chat's work.
  for (const id of ["chat-1", "chat-2"]) {
    assert.equal(h.summary(id).added, 2);
    assert.equal(h.summary(id).removed, 2);
  }
});

test("a chat that finished first gets the warning when the other chat's turn ends later", async (t) => {
  const h = await setup(t, {}, { FAKE_AGENT_WRITE_MS: 300 });
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const shared = path.join(h.root, "shared.txt");

  // Chat 1 ends first. Chat 2 has touched nothing yet then, so chat 1's card has no warning.
  const a = h.controller.prompt(`write ${shared} from-a`, [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const b = h.controller.prompt(`delay 700 write ${shared} from-b`, [], "chat-2");
  await a;
  assert.equal(h.of("changes", "chat-1").at(-1)?.sharedWith, undefined);
  await b;
  assert.deepEqual(h.of("changes", "chat-2").at(-1)?.sharedWith, [shared]);
  assert.deepEqual(h.of("changes", "chat-1").at(-1)?.sharedWith, [shared], "chat 1's card is posted again with the warning");
});

test("a turn that ran alone has no shared files, and a later turn of another chat does not flag it", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const shared = path.join(h.root, "shared.txt");
  await h.controller.prompt(`write ${shared} first`, [], "chat-1");
  await h.controller.prompt(`write ${shared} second`, [], "chat-2");
  assert.equal(h.of("changes", "chat-1").at(-1)?.sharedWith, undefined);
  assert.equal(h.of("changes", "chat-2").at(-1)?.sharedWith, undefined);
  assert.equal(h.of("tool", "chat-1").find((tool) => tool.kind === "edit" && tool.status === "completed")?.turn, h.of("changes", "chat-1")[0]?.turn);
});

/** The edit cards of a chat as the webview's reducer holds them, with what each says (`editNote`). */
function editCards(posted: ToWebview[], chatId: string, turnRunning: boolean) {
  const items = reduce(initialState, posted).byId[chatId]?.items ?? [];
  const owners = diffOwners(items);
  const changes = new Map(items.flatMap((item) => (item.kind === "changes" ? [[item.id, item.files] as const] : [])));
  return items.flatMap((item) => {
    if (item.kind !== "tool" || item.tool.kind !== "edit") return [];
    const path = item.tool.locations?.[0];
    const entry = item.turn ? changes.get(item.turn)?.find((file) => file.path === path) : undefined;
    const own = item.tool.edit;
    return [{ own, note: editNote({ kind: item.tool.kind, status: item.tool.status, path, turn: item.turn, own, entry, owner: owners.has(item.id), turnRunning }) }];
  });
}

const counts = (cards: ReturnType<typeof editCards>) => cards.map(({ own }) => (own ? [own.added, own.removed] : undefined));

test("each of several parallel edits of one file gets its own change while the turn runs, and the file's net change comes when the turn ends", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const file = path.join(h.root, "shared.txt");
  const turn = h.controller.prompt(`parallel write ${file} one write ${file} two write ${file} three slow`, [], "chat-1");
  const edits = () => h.of("tool", "chat-1").filter((tool) => tool.kind === "edit");
  await waitFor(() => new Set(edits().filter((tool) => tool.edit).map((tool) => tool.id)).size === 3, "the change of each edit");
  // While the turn runs, each card has its own change against the file after the edit before it, and the turn has no changes yet.
  assert.equal(h.summary("chat-1").status, "running");
  assert.equal(h.of("changes", "chat-1").length, 0);
  const running = editCards(h.posted, "chat-1", true);
  assert.deepEqual(counts(running), [[1, 1], [1, 1], [1, 1]]);
  assert.deepEqual(running.map(({ own }) => own?.patch), ["@@ -1,1 +1,1 @@\n-base\n+one\n", "@@ -1,1 +1,1 @@\n-one\n+two\n", "@@ -1,1 +1,1 @@\n-two\n+three\n"]);
  assert.deepEqual(running.map(({ note }) => note), [undefined, undefined, undefined]);

  await turn;
  const changes = h.of("changes", "chat-1");
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0]?.files.map(({ path: changed, source, added, removed }) => ({ changed, source, added, removed })), [{ changed: file, source: "edit", added: 1, removed: 1 }]);
  assert.match(changes[0]?.files[0]?.patch ?? "", /^-base\n\+three$/m);
  assert.deepEqual([...new Set(edits().map((tool) => tool.turn))], [changes[0]?.turn]);
  assert.deepEqual(counts(editCards(h.posted, "chat-1", false)), [[1, 1], [1, 1], [1, 1]]);
});

test("edits that restore a file keep their own changes, and an edit that writes the same text says that it changed nothing", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const file = path.join(h.root, "shared.txt");
  await h.controller.prompt(`write ${file} other write ${file} base write ${file} base`, [], "chat-1");
  const edits = () => h.of("tool", "chat-1").filter((tool) => tool.kind === "edit" && tool.edit);
  await waitFor(() => new Set(edits().map((tool) => tool.id)).size === 3, "the change of each edit");
  // The turn has no net change, so it has no changes card, but each edit's card has its own diff.
  assert.equal(h.of("changes", "chat-1").length, 0);
  const cards = editCards(h.posted, "chat-1", false);
  assert.deepEqual(counts(cards), [[1, 1], [1, 1], [0, 0]]);
  assert.deepEqual(cards.map(({ note }) => note), [undefined, undefined, "noop"]);
});

test("an edit of a binary file has an empty change, so its card shows no counts and no note", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const file = path.join(h.root, "shared.txt");
  writeFileSync(file, Buffer.from([0, 1, 2]));
  git(h.root, "add", ".");
  git(h.root, "commit", "-qm", "binary");
  await h.controller.prompt(`write ${file} one`, [], "chat-1");
  await waitFor(() => h.of("tool", "chat-1").some((tool) => tool.kind === "edit" && tool.edit), "the read");
  assert.deepEqual(editCards(h.posted, "chat-1", false).map(({ own, note }) => [own, note]), [[{}, undefined]]);
  assert.equal(h.of("changes", "chat-1").length, 1);
});

test("the edit cards of a chat loaded from the history have no turn, and get their own change from the CLI's diff entry", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const loaded = await h.controller.loadSession("fake-elsewhere-1", "An older chat");
  assert.ok(loaded);
  const replayed = h.of("tool", loaded.id).filter((tool) => tool.status === "completed");
  assert.deepEqual(replayed.map((tool) => [tool.id, tool.kind, tool.turn]), [["replay-1-1", "edit", undefined], ["replay-1-2", "edit", undefined], ["replay-1-3", "delete", undefined]]);
  // A modify has the counts and the patch, a created file is compared with no file, and a delete has nothing to compare, so its card keeps only the "deleted" tag.
  assert.deepEqual(replayed.map((tool) => tool.edit), [{ added: 1, removed: 1, patch: "@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n" }, { added: 1, removed: 0, patch: "@@ -0,0 +1,1 @@\n+fresh\n" }, {}]);
  // The pending update came before the diff entry, so it has no change; the card replaces it.
  assert.deepEqual(h.of("tool", loaded.id).filter((tool) => tool.status === "pending").map((tool) => tool.edit), [undefined, undefined, undefined]);
  assert.deepEqual(editCards(h.posted, loaded.id, false).map(({ own, note }) => [own?.added, note]), [[1, undefined], [1, undefined]]);
});

test("a selection becomes a token at the cursor of the input box, and a path becomes plain text", async (t) => {
  const h = await setup(t);
  await h.ready();
  const file = path.join(h.root, "src", "auth.ts");
  const document = { uri: Uri.file(file), getText: () => "selected text" };
  h.stub.editor = { document, selections: [{ isEmpty: false, start: { line: 9, character: 0 }, end: { line: 11, character: 5 } }, { isEmpty: true, start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }] };
  await h.controller.addSelection();
  const insert = h.of("insert").at(-1);
  assert.equal(insert?.text, "@auth.ts:10-12");
  assert.equal(insert?.long, "@src/auth.ts:10-12");
  assert.equal(insert?.attachment?.kind, "text");
  assert.equal(h.of("insert").length, 1);
  assert.ok(h.stub.commands.includes("workbench.action.lockEditorGroup"), "without a beam tab to show, a new one opens in a locked group");

  await h.controller.attachFiles([Uri.file(path.join(h.root, "my file.txt")) as never]);
  assert.equal(h.of("attach").at(-1)?.attachments[0]?.kind, "file", "a path with a space has no token and becomes a chip");

  await h.controller.insertFilePath();
  assert.equal(h.of("insert").length, 2);
  assert.equal(h.of("insert").at(-1)?.text, path.join("src", "auth.ts"));
});

test("a dropped file is copied under beam-drop with its basename and attached", async (t) => {
  const h = await setup(t);
  const text = "dropped text";
  const tmp = os.tmpdir();
  const escaped = path.join(tmp, "a.txt");
  const besideParent = path.join(path.dirname(tmp), "a.txt");
  const escapedBefore = existsSync(escaped);
  const besideBefore = existsSync(besideParent);
  const before = new Set(readdirSync(tmp).filter((name) => name.startsWith("beam-drop-")));
  await h.controller.handle({ type: "drop-files", files: [{ name: "../a.txt", data: Buffer.from(text).toString("base64") }] });
  const created = readdirSync(tmp).filter((name) => name.startsWith("beam-drop-") && !before.has(name));
  for (const name of created) t.after(() => rmSync(path.join(tmp, name), { recursive: true, force: true }));
  assert.equal(created.length, 1);
  const dropDir = path.join(tmp, created[0]!);
  const file = path.join(dropDir, "a.txt");
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(existsSync(escaped), escapedBefore);
  assert.equal(existsSync(besideParent), besideBefore);
  const posted = [...h.of("insert").map((message) => message.attachment), ...h.of("attach").flatMap((message) => message.attachments)].find((item) => item?.kind === "file" && item.path === file);
  assert.ok(posted);
});

test("a plan goes to the chat whose agent process asked for it, and waits for Build or Reject", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  h.controller.switchChat("chat-1");
  const chats = (h.controller as unknown as { chats: Map<string, unknown> }).chats;
  const request = (h.controller as unknown as { extensionRequest(method: string, params: unknown, chat: unknown): Promise<unknown> }).extensionRequest;
  const plan = { toolCallId: "plan-1", name: "Plan", plan: "# Plan\n- step", todos: [{ id: "1", content: "step", status: "pending" }] };
  // The active tab is chat-1, but the request came from the process of chat-2.
  const answer = request.call(h.controller, "cursor/create_plan", plan, chats.get("chat-2"));
  assert.deepEqual(h.of("plan", "chat-2").map((message) => message.id), ["plan-1"]);
  assert.equal(h.of("plan", "chat-1").length, 0);
  assert.equal(h.summary("chat-2").waiting, true);
  assert.equal(h.summary("chat-2").last, "Plan: Plan");
  assert.deepEqual(h.of("alert").map((alert) => `${alert.chatId}:${alert.kind}`), ["chat-2:waiting"]);
  // Only the chat that owns the plan can decide it.
  await h.controller.handle({ type: "reject-plan", chatId: "chat-1", id: "plan-1" });
  await h.controller.handle({ type: "reject-plan", chatId: "chat-2", id: "other" });
  assert.equal(h.of("plan-resolved").length, 0);
  await h.controller.handle({ type: "reject-plan", chatId: "chat-2", id: "plan-1", });
  assert.deepEqual(await answer, { outcome: { outcome: "rejected" } });
  assert.deepEqual(h.of("plan-resolved", "chat-2").map(({ id, outcome }) => ({ id, outcome })), [{ id: "plan-1", outcome: "rejected" }]);
  assert.equal(h.summary("chat-2").waiting, false);
  // A second decision changes nothing.
  await h.controller.handle({ type: "build-plan", chatId: "chat-2", id: "plan-1" });
  assert.equal(h.of("plan-resolved").length, 1);
  assert.equal(await request.call(h.controller, "cursor/ask_question", {}, chats.get("chat-2")), undefined);

  // The reducer turns the two messages into one card with its outcome.
  const item = reduce(initialState, [...h.of("plan", "chat-2"), ...h.of("plan-resolved", "chat-2")]).byId["chat-2"]?.items[0];
  assert.deepEqual(item?.kind === "plan" ? item.outcome : undefined, "rejected");
});

test("Build accepts the plan, and the build turn starts in Agent mode when the turn has ended", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "mode", value: "plan" });

  const turn = h.controller.prompt("create plan", [], "chat-1");
  const card = await waitFor(() => h.of("plan", "chat-1")[0], "the plan card");
  assert.equal(h.summary("chat-1").status, "running");
  await h.controller.handle({ type: "build-plan", chatId: "chat-1", id: card.id });
  await turn;
  const prompts = () => h.calls().filter((call) => call.method === "session/prompt");
  await waitFor(() => prompts().length === 2, "the build turn");
  await waitFor(() => h.summary("chat-1").status === "idle", "the build turn to end");
  // The agent gets the build prompt; the thread does not show it.
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["create plan"]);
  assert.equal((prompts().at(-1)?.params?.prompt as Array<{ type: string; text?: string }>).find((block) => block.type === "text")?.text, BUILD_PROMPT);
  assert.equal(h.options("chat-1").split(" ")[0], "mode(mode)=agent");
  // The first Plan mode reply starts with the model list that the plan models note asks for.
  assert.ok(h.of("chunk", "chat-1").map((message) => message.text).join("").includes("plan: accepted"));
  assert.deepEqual(h.of("plan-resolved", "chat-1").map((message) => message.outcome), ["accepted"]);
});

test("Build with subagent: the same session switches to Agent mode and one prompt asks for one Task subagent with the plan as an attachment", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "mode", value: "plan" });
  const planSession = h.summary("chat-1").sessionId;

  const turn = h.controller.prompt("create plan", [], "chat-1");
  const card = await waitFor(() => h.of("plan", "chat-1")[0], "the plan card");
  await h.controller.handle({ type: "build-plan", chatId: "chat-1", id: card.id, subagent: { model: "fake-model-high" } });
  await turn;
  await waitFor(() => h.calls().filter((call) => call.method === "session/prompt").length === 2, "the build turn");
  await waitFor(() => h.summary("chat-1").status === "idle", "the build turn to end");

  // The agent gets the build prompt and the plan; the thread shows neither.
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["create plan"]);
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  // One agent process, one session: the build runs in the session that made the plan, so it keeps the context.
  assert.equal(h.pids().length, 1);
  assert.equal(h.calls().filter((call) => call.method === "session/new").length, 1);
  assert.equal(h.summary("chat-1").sessionId, planSession);
  const prompts = h.calls().filter((call) => call.method === "session/prompt");
  assert.equal(prompts.at(-1)?.params?.sessionId, planSession);
  const blocks = prompts.at(-1)?.params?.prompt as Array<{ type: string; text?: string; resource?: { uri: string; text: string } }>;
  assert.equal(blocks.find((block) => block.type === "text")?.text, buildSubagentPrompt("fake-model-high"));
  const resource = blocks.find((block) => block.type === "resource")?.resource;
  assert.ok(resource?.uri.startsWith("beam:plan?"));
  assert.equal(textLabel(resource?.uri ?? ""), "Plan: Fake plan");
  assert.equal(resource?.text, "Do the thing\n\n# Fake plan\n\n- step one\n\nTo-dos:\n1. step one");
});

test("Reject lets the agent go on without a build turn, and a stopped turn cancels the plan", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  const rejected = h.controller.prompt("create plan", [], "chat-1");
  const first = await waitFor(() => h.of("plan", "chat-1")[0], "the plan card");
  await h.controller.handle({ type: "reject-plan", chatId: "chat-1", id: first.id });
  await rejected;
  assert.equal(h.of("chunk", "chat-1").map((message) => message.text).join(""), "plan: rejected");
  assert.equal(h.of("user", "chat-1").length, 1);

  const stopped = h.controller.prompt("create plan", [], "chat-1");
  await waitFor(() => h.of("plan", "chat-1").length === 2, "the second plan card");
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await stopped;
  assert.deepEqual(h.of("plan-resolved", "chat-1").map((message) => message.outcome), ["rejected", "cancelled"]);
  assert.equal(h.summary("chat-1").waiting, false);
  assert.equal(h.of("user", "chat-1").length, 2);
});

const emptySessions = (h: { controller: unknown }) => (h.controller as unknown as { emptySessions: Set<string> }).emptySessions;

/** Points the temp folder at a new one, so the test sees the snapshot folders that it leaves behind. */
function ownTmp(t: TestContext): { leftovers: () => string[] } {
  const previous = process.env.TMPDIR;
  const folder = mkdtempSync(path.join(os.tmpdir(), "beam-controller-tmp-"));
  folders.push(folder);
  process.env.TMPDIR = folder;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  });
  return { leftovers: () => readdirSync(folder).filter((name) => name.startsWith("beam-snapshot-")) };
}

test("a chat that closes while its prompt waits for the session sends nothing, leaves no snapshot and hides its empty session", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const tmp = ownTmp(t);
  const second = h.controller.openChat();
  const turn = h.controller.prompt("hello", [], second!.id);
  assert.equal(h.summary(second!.id).status, "starting");
  h.controller.closeChat(second!.id);
  await turn;
  // The chat's agent process starts anyway, and beam stops it before it makes a session.
  await waitFor(() => h.calls().filter((call) => call.method === "initialize").length === 2, "the agent process of the closed chat");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(h.calls().filter((call) => call.method === "session/new").length, 1);
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1"]);
  assert.equal(h.calls().filter((call) => call.method === "session/prompt").length, 0);
  assert.equal(h.of("user", second!.id).length, 1, "only the message that the user sent");
  assert.equal(h.of("turn-end", second!.id).length, 0);
  assert.deepEqual(tmp.leftovers(), []);
  // The CLI stores a session at its first prompt, so the warm-up session of chat-1 is empty and the history must hide it.
  assert.equal(emptySessions(h).size, 1);
  assert.equal(h.summary("chat-1").status, "idle");
});

test("a chat that closes while its agent starts for a history load settles, keeps the session out of the empty ones and gets no replay", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const loading = h.controller.loadSession("fake-elsewhere-2", "An older chat");
  assert.equal(h.summary("chat-2").status, "loading");
  h.controller.closeChat("chat-2");
  assert.equal((await loading)?.id, "chat-2");
  await waitFor(() => h.calls().filter((call) => call.method === "initialize").length === 2, "the agent process of the closed chat");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(h.calls().some((call) => call.method === "session/load"), false, "the closed chat's process is stopped before it loads anything");
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1"]);
  assert.equal(h.posted.filter((message) => "chatId" in message && message.chatId === "chat-2" && ["user", "chunk"].includes(message.type)).length, 0);
  assert.equal(emptySessions(h).has("fake-elsewhere-2"), false);
  assert.equal(h.of("chats").at(-1)?.chats.some((chat) => chat.sessionId === "fake-elsewhere-2"), false);
  assert.equal(h.stub.notices.length, 0);
});

test("a crash of one chat's process leaves a running chat alone, and the crashed chat resumes with its own mode", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.prompt("first", [], "chat-1");
  await h.controller.prompt("second", [], "chat-2");
  await h.controller.handle({ type: "set-option", chatId: "chat-2", id: "mode", value: "plan" });
  const [one, two] = [h.summary("chat-1").sessionId!, h.summary("chat-2").sessionId!];

  const a = h.controller.prompt("slow work", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const b = h.controller.prompt("please crash", [], "chat-2");
  await Promise.all([a, b]);
  const errors = h.of("error", "chat-2").map((message) => message.message);
  assert.equal(errors.length, 1, `chat-2 got one error: ${errors.join(" | ")}`);
  assert.match(errors[0]!, /^The Cursor CLI exited with code 3\. beam starts it again with the next message and continues this chat\./);
  assert.equal(h.summary("chat-2").last, "Stopped by an error");
  assert.equal(h.of("error", "chat-1").length, 0);
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["end_turn", "end_turn"]);
  assert.equal(h.summary("chat-1").sessionId, one);
  assert.equal(h.summary("chat-2").sessionId, two);

  await h.controller.prompt("again two", [], "chat-2");
  assert.equal(promptTexts(h.calls()).at(-1), steerPrompt("again two", ["please crash"], "failed"), "the message after a failed turn repeats the failed one");
  const pid = h.pids().at(-1);
  assert.equal(h.pids().length, 3);
  const methods = h.calls().filter((call) => call.pid === pid && call.method).map((call) => `${call.method}${call.method === "session/load" ? `:${call.params?.sessionId}` : ""}${call.method === "session/set_config_option" ? `:${call.params?.configId}=${call.params?.value}` : ""}`);
  // The CLI loads a session in Agent mode, and the chat that was in Plan mode gets its mode back.
  assert.deepEqual(methods, ["initialize", `session/load:${two}`, "session/set_config_option:mode=plan", "session/prompt"]);
  assert.equal(h.options("chat-2"), "mode(mode)=plan model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.equal(h.of("error", "chat-2").length, 1);
});

test("a chat with a lost session resumes and a history chat opens while another chat runs, and neither touches that chat's model", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.prompt("first", [], "chat-1");
  await h.controller.prompt("second", [], "chat-2");
  h.controller.openChat();
  await h.warm("chat-3");
  await h.controller.handle({ type: "set-option", chatId: "chat-3", id: "model", value: "composer-2.5" });
  const one = h.summary("chat-1").sessionId!;
  await h.controller.prompt("please crash", [], "chat-1");

  const slow = h.controller.prompt("slow work", [], "chat-3");
  await waitFor(() => h.summary("chat-3").status === "running", "chat-3 to run");
  await h.controller.prompt("first again", [], "chat-1");
  assert.equal(h.of("error", "chat-1").length, 1, "only the error of the crash");
  assert.equal(h.calls().filter((call) => call.method === "session/load").map((call) => call.params?.sessionId).join(), one);

  const loaded = await h.controller.loadSession("fake-elsewhere-1");
  assert.equal(loaded?.id, "chat-4");
  assert.equal(h.stub.notices.length, 0);
  assert.equal(h.options("chat-3"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  assert.equal(h.summary("chat-3").status, "running");
  await slow;
  assert.equal(h.options("chat-3"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  assert.equal(h.options("chat-4"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
});

test("a model change in a chat without a session drops the parameters of the old model", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.prompt("please crash", [], "chat-1");
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");

  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "model", value: "composer-2.5" });
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5");
  assert.equal(h.options("chat-2"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.deepEqual(h.memory.get("beam.lastModel"), { model: "composer-2.5", values: {} });

  // The next session applies the model, and the CLI brings the parameters of that model.
  await h.controller.prompt("hello", [], "chat-1");
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  const pid = h.pids().at(-1);
  const applied = h.calls().filter((call) => call.pid === pid && call.method === "session/set_config_option").map((call) => `${call.params?.configId}=${call.params?.value}`);
  assert.deepEqual(applied, ["model=composer-2.5"]);
});

test("a subagent that never reported its end stops running when the turn errors", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const sessionId = h.summary("chat-1").sessionId!;
  (h.controller as unknown as { onRawUpdate(sessionId: string, update: unknown): void }).onRawUpdate(sessionId, { sessionUpdate: "subagent_spawned", subagentSessionId: "sub-1", name: "generalPurpose", task: "look around" });
  assert.equal(h.of("subagent", "chat-1").at(-1)?.state, "running");

  await h.controller.prompt("please crash", [], "chat-1");
  assert.equal(h.of("error", "chat-1").length, 1);
  assert.equal(h.of("subagent", "chat-1").at(-1)?.state, "ended");
  assert.equal(h.of("subagent", "chat-1").length, 2);
});

test("a closed chat's edits still flag the files of a turn that was running at the same time", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  const shared = path.join(h.root, "shared.txt");

  const a = h.controller.prompt(`write ${shared} from-a`, [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const b = h.controller.prompt(`delay 700 write ${shared} from-b`, [], "chat-2");
  await a;
  h.controller.closeChat("chat-1");
  await b;
  assert.deepEqual(h.of("changes", "chat-2").at(-1)?.sharedWith, [shared]);
  // Once no running turn overlaps the closed chat's turn, nothing keeps it.
  assert.equal((h.controller as unknown as { windows: Map<string, unknown> }).windows.size, 0);
});

test("a webview that loads again gets the pending approval cards of every chat once, in the order of the tabs", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");

  const one = h.controller.prompt("ask for permission", [], "chat-1");
  const first = await waitFor(() => h.of("permission", "chat-1")[0], "the request of chat-1");
  const two = h.controller.prompt("ask for permission", [], "chat-2");
  const second = await waitFor(() => h.of("permission", "chat-2")[0], "the request of chat-2");

  const mark = h.posted.length;
  await h.ready();
  const again = h.posted.slice(mark);
  assert.deepEqual(again.filter((message) => message.type === "permission").map((message) => `${(message as { chatId: string }).chatId}:${(message as { id: string }).id}`), [`chat-1:${first.id}`, `chat-2:${second.id}`]);
  // The cards come after the new state of the webview, so its reducer has the chats.
  assert.equal(again[0]?.type, "chats");
  assert.ok(again.findIndex((message) => message.type === "permission") > again.findIndex((message) => message.type === "state"));
  assert.equal(h.summary("chat-1").waiting, true);

  await h.controller.handle({ type: "permission", chatId: "chat-1", id: first.id, optionId: "allow-once" });
  await h.controller.handle({ type: "permission", chatId: "chat-2", id: second.id, optionId: "reject-once" });
  await Promise.all([one, two]);
  // Answered cards do not come back.
  const done = h.posted.length;
  await h.ready();
  assert.equal(h.posted.slice(done).filter((message) => message.type === "permission").length, 0);
});

test("a chat's context usage is read after each turn and after a webview reload, and only a changed value is sent", async (t) => {
  const reads: UsageSource[] = [];
  let next: ContextUsage | null = { used: 1000, max: 200_000, categories: [{ id: "conversation", label: "Conversation", tokens: 1000 }] };
  const h = await setup(t, {}, {}, undefined, async (source) => {
    reads.push(source);
    return next;
  });
  await h.ready();
  await h.warm("chat-1");
  // A new chat has no store yet, so nothing is read before its first turn ends.
  assert.equal(h.of("usage", "chat-1").length, 0);

  await h.controller.prompt("hello", [], "chat-1");
  const first = await waitFor(() => h.of("usage", "chat-1")[0], "the usage after the first turn");
  assert.deepEqual(first.usage, next);
  assert.equal(reads[0]?.sessionId, h.summary("chat-1").sessionId);
  assert.match(reads[0]?.wasmPath ?? "", /dist[\\/]sql-wasm\.wasm$/);

  // The same value is not sent again; a failed read keeps the value that the panel shows.
  await h.controller.prompt("again", [], "chat-1");
  await waitFor(() => reads.length >= 2, "the second read");
  next = null;
  await h.controller.prompt("third", [], "chat-1");
  await waitFor(() => reads.length >= 3, "the third read");
  assert.equal(h.of("usage", "chat-1").length, 1);

  next = { used: 2000, max: 200_000, categories: [] };
  await h.controller.prompt("fourth", [], "chat-1");
  await waitFor(() => h.of("usage", "chat-1").length === 2, "the changed usage");
  assert.equal(h.of("usage", "chat-1")[1]?.usage?.used, 2000);

  // A webview that loads again has lost it, so the controller sends the last value after the chat's state.
  const mark = h.posted.length;
  await h.ready();
  const again = h.posted.slice(mark);
  assert.equal(again.filter((message) => message.type === "usage").length, 1);
  assert.ok(again.findIndex((message) => message.type === "usage") > again.findIndex((message) => message.type === "state"));
});

test("usage is per chat, and a chat that closed gets none", async (t) => {
  const h = await setup(t, {}, {}, undefined, async (source) => ({ used: source.sessionId.length, max: 1000, categories: [] }));
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  await Promise.all([h.controller.prompt("one", [], "chat-1"), h.controller.prompt("two", [], "chat-2")]);
  await waitFor(() => h.of("usage", "chat-1").length === 1 && h.of("usage", "chat-2").length === 1, "the usage of both chats");
  const closing = h.controller.prompt("slow", [], "chat-2");
  h.controller.closeChat("chat-2");
  await closing;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(h.of("usage", "chat-2").length, 1);
});

test("the context usage is read while a turn runs, one read at a time, and the polling stops with the turn", async (t) => {
  const Controller = ChatController as unknown as { usagePollMs: number };
  const before = Controller.usagePollMs;
  Controller.usagePollMs = 30;
  t.after(() => void (Controller.usagePollMs = before));
  let reads = 0;
  let running = 0;
  let overlapped = false;
  const h = await setup(t, {}, {}, undefined, async () => {
    running += 1;
    // The read at the end of a turn may overlap a poll that is still running; only polls must not.
    if (running > 1 && h.summary("chat-1").status === "running") overlapped = true;
    reads += 1;
    // Slower than the poll, so a poll that did not wait would overlap.
    await new Promise((resolve) => setTimeout(resolve, 80));
    running -= 1;
    return { used: reads, max: 1000, categories: [] };
  });
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow", [], "chat-1");
  // Usage reaches the webview before the turn ends.
  await waitFor(() => h.of("usage", "chat-1").length >= 2, "two usage messages during the turn");
  assert.equal(h.summary("chat-1").status, "running");
  await turn;
  await waitFor(() => running === 0, "the last read");
  assert.equal(overlapped, false);
  const settled = reads;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(reads, settled, "no read after the turn has ended");
});

/** The text blocks of each `session/prompt` that the fake saw. */
const promptTexts = (calls: Array<{ method?: string; params?: Record<string, unknown> }>) =>
  calls.filter((call) => call.method === "session/prompt").map((call) => (call.params?.prompt as Array<{ type: string; text?: string }>).filter((block) => block.type === "text").map((block) => block.text).join("\n").replace(`\n\n${ASK_NOTE}`, ""));

test("a message sent with Queue while the turn runs waits, then goes out when the turn ends", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow first", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "second", attachments: [], delivery: "queue" });
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "third", attachments: [], delivery: "queue" });
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items.map(({ text, delivery }) => [text, delivery]), [["second", "queue"], ["third", "queue"]]);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["slow first"], "a queued message is not in the thread yet");

  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 3 && h.summary("chat-1").status === "idle", "all three turns");
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["slow first", "second", "third"]);
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["end_turn", "end_turn", "end_turn"]);
  assert.deepEqual(promptTexts(h.calls()), ["slow first", "second", "third"]);
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items, []);
  assert.equal(h.stub.notices.length, 0);
});

test("Interrupt stops the turn and sends the message with the stopped one, before the queued ones", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow first", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "later", attachments: [], delivery: "queue" });
  const started = Date.now();
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "now", attachments: [], delivery: "interrupt" });
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items.map((item) => item.text), ["now", "later"]);

  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 3 && h.summary("chat-1").status === "idle", "all three turns");
  assert.ok(Date.now() - started < 450 + 500, "the slow turn did not run to its end");
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["cancelled", "end_turn", "end_turn"]);
  assert.deepEqual(promptTexts(h.calls()), ["slow first", steerPrompt("now", ["slow first"], "interrupt"), "later"]);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["slow first", "now", "later"]);
  assert.equal(h.stub.notices.length, 0);
});

test("Steer waits for the tool call in flight, then ends the turn and sends the message with a note", async (t) => {
  const h = await setup(t, {}, { FAKE_AGENT_WRITE_MS: 300 });
  await h.ready();
  await h.warm("chat-1");
  const file = path.join(h.root, "steer.txt");
  const turn = h.controller.prompt(`write ${file} done slow`, [], "chat-1");
  await waitFor(() => h.of("tool", "chat-1").some((tool) => tool.kind === "edit" && tool.status === "pending"), "the edit to start");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "use tabs", attachments: [], delivery: "steer" });
  const cancels = () => h.calls().filter((call) => call.method === "session/cancel").length;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(cancels(), 0, "nothing is cancelled while the tool call runs");
  assert.equal(h.of("turn-end", "chat-1").length, 0);
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items.map(({ text, delivery }) => [text, delivery]), [["use tabs", "steer"]]);

  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 2 && h.summary("chat-1").status === "idle", "both turns");
  assert.ok(h.of("tool", "chat-1").some((tool) => tool.kind === "edit" && tool.status === "completed"), "the edit finished");
  assert.equal(cancels(), 1);
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["cancelled", "end_turn"]);
  assert.equal(h.of("turn-end", "chat-1")[0]?.steered, true, "the thread shows no Stopped note");
  assert.deepEqual(promptTexts(h.calls()), [`write ${file} done slow`, steerPrompt("use tabs", [`write ${file} done slow`])], "the note repeats the message of the stopped turn");
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), [`write ${file} done slow`, "use tabs"]);
});

test("Steer during a turn without tool calls waits for the end of the turn", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow first", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "use tabs", attachments: [], delivery: "steer" });
  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 2 && h.summary("chat-1").status === "idle", "both turns");
  assert.equal(h.calls().filter((call) => call.method === "session/cancel").length, 0);
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["end_turn", "end_turn"]);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["slow first", "use tabs"]);
});

test("steers queued together go out as one prompt", async (t) => {
  const h = await setup(t, {}, { FAKE_AGENT_WRITE_MS: 300 });
  await h.ready();
  await h.warm("chat-1");
  const first = `write ${path.join(h.root, "stack.txt")} done slow`;
  const turn = h.controller.prompt(first, [], "chat-1");
  await waitFor(() => h.of("tool", "chat-1").some((tool) => tool.kind === "edit" && tool.status === "pending"), "the edit to start");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "one", attachments: [], delivery: "steer" });
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "two", attachments: [], delivery: "steer" });
  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 2 && h.summary("chat-1").status === "idle", "both turns");
  assert.deepEqual(promptTexts(h.calls()), [first, steerPrompt("one\n\ntwo", [first])]);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), [first, "one\n\ntwo"]);
});

test("a second steer repeats both stopped messages", async (t) => {
  const h = await setup(t, {}, { FAKE_AGENT_WRITE_MS: 200 });
  await h.ready();
  await h.warm("chat-1");
  const file = path.join(h.root, "twice.txt");
  const first = `write ${file} a slow`;
  const editsStarted = () => new Set(h.of("tool", "chat-1").filter((tool) => tool.kind === "edit").map((tool) => tool.id)).size;
  const turn = h.controller.prompt(first, [], "chat-1");
  await waitFor(() => editsStarted() === 1, "the first edit");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "one", attachments: [], delivery: "steer" });
  await waitFor(() => h.of("user", "chat-1").length === 2 && h.summary("chat-1").status === "running", "the first steer to run");
  await waitFor(() => editsStarted() === 2, "the edit of the first steer");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "two", attachments: [], delivery: "steer" });
  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 3 && h.summary("chat-1").status === "idle", "all three turns");
  assert.deepEqual(promptTexts(h.calls()), [first, steerPrompt("one", [first]), steerPrompt("two", [first, "one"])]);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), [first, "one", "two"]);
});

test("an interrupt while the chat is still starting keeps the first prompt from being sent", async (t) => {
  const h = await setup(t);
  await h.ready();
  const first = h.controller.prompt("slow first", [], "chat-1");
  assert.equal(h.summary("chat-1").status, "starting");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "now", attachments: [], delivery: "interrupt" });
  await first;
  await waitFor(() => h.of("turn-end", "chat-1").length === 2 && h.summary("chat-1").status === "idle", "both turns");
  assert.deepEqual(h.of("turn-end", "chat-1").map((message) => message.stopReason), ["cancelled", "end_turn"]);
  assert.deepEqual(promptTexts(h.calls()), [steerPrompt("now", ["slow first"], "interrupt")], "the CLI never got the first prompt as a turn, only in the note");
});

test("Stop drops the queued messages, and a message can leave the queue before it is sent", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow first", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "one", attachments: [], delivery: "queue" });
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "two", attachments: [], delivery: "queue" });
  const [one] = h.of("queue", "chat-1").at(-1)!.items;
  await h.controller.handle({ type: "unqueue", chatId: "chat-1", id: one!.id });
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items.map((item) => item.text), ["two"]);

  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items, []);
  await turn;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(promptTexts(h.calls()), ["slow first"]);
  assert.equal(h.summary("chat-1").status, "idle");
});

test("the message after Stop repeats the stopped message and its paste, and the next one does not", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("slow first", [{ kind: "text", uri: pasteUri(20, 1), text: "the pasted log" }], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await turn;
  await h.controller.prompt("continue", [], "chat-1");
  await h.controller.prompt("thanks", [], "chat-1");
  assert.deepEqual(promptTexts(h.calls()), ["slow first", steerPrompt("continue", ["slow first"], "interrupt"), "thanks"]);
  const links = h.calls().filter((call) => call.method === "session/prompt").map((call) => (call.params?.prompt as Array<{ type: string; uri?: string }>).filter((block) => block.type === "resource_link").map((block) => block.uri));
  assert.equal(links[0]?.length, 1);
  assert.deepEqual(links[1], links[0], "the paste goes again with the next message");
  assert.deepEqual(links[2], []);
  assert.equal(readFileSync(new URL(links[1]![0]!), "utf8"), "the pasted log");
});

test("a delivery on a message to an idle chat changes nothing, and the queue comes back when the webview reloads", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "plain", attachments: [], delivery: "interrupt" });
  assert.deepEqual(promptTexts(h.calls()), ["plain"]);
  assert.deepEqual(h.of("queue"), []);

  const turn = h.controller.prompt("slow work", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "after", attachments: [], delivery: "queue" });
  const before = h.of("queue", "chat-1").length;
  await h.ready();
  assert.equal(h.of("queue", "chat-1").length, before + 1);
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items.map((item) => item.text), ["after"]);
  await turn;
  await waitFor(() => h.summary("chat-1").status === "idle" && promptTexts(h.calls()).length === 3, "the queued message to run");
});

test("the delivery choice defaults to Queue, is kept for the workspace and goes to the webview", async (t) => {
  const h = await setup(t);
  await h.ready();
  assert.equal(h.of("delivery").at(-1)?.delivery, "queue");
  await h.controller.handle({ type: "set-delivery", delivery: "steer" });
  assert.equal(h.memory.get("beam.delivery"), "steer");
  assert.equal(h.of("delivery").at(-1)?.delivery, "steer");
  await h.controller.handle({ type: "set-delivery", delivery: "nonsense" as never });
  assert.equal(h.memory.get("beam.delivery"), "steer");
  await h.ready();
  assert.equal(h.of("delivery").at(-1)?.delivery, "steer");
});

test("the CLI's commands go to the webview, and pinned commands go in front of each message", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await waitFor(() => h.of("commands").at(-1)?.commands.length, "the command list");
  assert.deepEqual(h.of("commands").at(-1)?.commands.map((command) => command.name), ["goal", "split-to-prs"], "copy-request-id is not offered");
  assert.deepEqual(h.of("pinned").at(-1)?.names, []);

  await h.controller.handle({ type: "set-pinned", names: ["/split-to-prs", "goal", "goal", " "] });
  assert.deepEqual(h.memory.get("beam.pinnedCommand"), ["split-to-prs", "goal"]);
  assert.deepEqual(h.of("pinned").at(-1)?.names, ["split-to-prs", "goal"]);

  await h.controller.prompt("the auth work", [], "chat-1");
  await h.controller.prompt("/goal ship it", [], "chat-1");
  assert.deepEqual(promptTexts(h.calls()), ["/split-to-prs /goal the auth work", "/goal ship it"], "a message that starts with a slash is not prefixed");
  const users = h.of("user", "chat-1");
  assert.deepEqual(users.map((message) => message.text), ["the auth work", "ship it"], "the thread shows no slash");
  assert.deepEqual(users.map((message) => message.skills), [["split-to-prs", "goal"], ["goal"]]);

  await h.ready();
  assert.deepEqual(h.of("pinned").at(-1)?.names, ["split-to-prs", "goal"], "the pins come back when the webview reloads");
  assert.equal(h.of("commands").at(-1)?.commands.length, 2);

  await h.controller.handle({ type: "set-pinned", names: [] });
  assert.deepEqual(h.memory.get("beam.pinnedCommand"), []);
  await h.controller.prompt("plain again", [], "chat-1");
  assert.equal(promptTexts(h.calls()).at(-1), "plain again");

  await h.memory.update("beam.pinnedCommand", "goal");
  await h.ready();
  assert.deepEqual(h.of("pinned").at(-1)?.names, ["goal"], "an older save holds one name as a string");
});

test("the Multitask toggle adds its note after each message, and the thread shows a flag instead", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await waitFor(() => h.of("commands").at(-1)?.commands.length, "the command list");
  assert.equal(h.of("multitask").at(-1)?.on, false);

  await h.controller.handle({ type: "set-multitask", on: true });
  assert.equal(h.memory.get("beam.multitask"), true);
  assert.equal(h.of("multitask").at(-1)?.on, true);

  await h.controller.prompt("the auth work", [], "chat-1");
  await h.controller.prompt("/goal ship it", [], "chat-1");
  assert.deepEqual(promptTexts(h.calls()), [`the auth work\n\n${MULTITASK_NOTE}`, "/goal ship it"], "a slash command gets no note");
  const users = h.of("user", "chat-1");
  assert.deepEqual(users.map((message) => message.text), ["the auth work", "ship it"], "the thread shows no note");
  assert.deepEqual(users.map((message) => message.multitask), [true, undefined]);

  await h.ready();
  assert.equal(h.of("multitask").at(-1)?.on, true, "the toggle comes back when the webview reloads");

  await h.controller.handle({ type: "set-multitask", on: false });
  assert.equal(h.memory.get("beam.multitask"), false);
  await h.controller.prompt("plain again", [], "chat-1");
  assert.equal(promptTexts(h.calls()).at(-1), "plain again");
});

test("set-setting writes beam.model, beam.agentPath, beam.doodle and beam.whip, resets on an empty value and ignores other keys", async (t) => {
  const h = await setup(t, { model: "", agentPath: "agent" });
  await h.ready();
  assert.equal(h.of("settings").at(-1)?.settings.doodle, true);
  assert.equal(h.of("settings").at(-1)?.settings.whip, true);
  await h.controller.handle({ type: "set-setting", key: "model", value: "  composer-2.5 " });
  assert.equal(stub.settings.model, "composer-2.5");
  assert.equal(h.of("settings").at(-1)?.settings.model, "composer-2.5");
  await h.controller.handle({ type: "set-setting", key: "model", value: "" });
  assert.equal(stub.settings.model, undefined, "an empty value resets the setting");
  await h.controller.handle({ type: "set-setting", key: "doodle", value: false });
  assert.equal(stub.settings.doodle, false);
  assert.equal(h.of("settings").at(-1)?.settings.doodle, false);
  await h.controller.handle({ type: "set-setting", key: "whip", value: false });
  assert.equal(stub.settings.whip, false);
  assert.equal(h.of("settings").at(-1)?.settings.whip, false);
  await h.controller.handle({ type: "set-setting", key: "coauthor.commits" as "model", value: "x" });
  assert.equal(stub.settings["coauthor.commits"], undefined);
});

test("a CLI title made of the leading skills does not replace the title of the message, in the tab and in the history", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await waitFor(() => h.of("commands").at(-1)?.commands.length, "the command list");
  await h.controller.handle({ type: "set-pinned", names: ["goal"] });
  await h.controller.prompt("name me", [], "chat-1");
  assert.equal(h.summary("chat-1").title, "name me", "a pinned skill");
  const sessionId = h.summary("chat-1").sessionId!;
  assert.equal((await h.controller.listChats()).find((entry) => entry.sessionId === sessionId)?.title, "name me", "the history shows it too");

  await h.controller.handle({ type: "set-pinned", names: [] });
  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.prompt("/goal name me", [], "chat-2");
  assert.equal(h.summary("chat-2").title, "name me", "a skill that the user typed");

  h.controller.openChat();
  await h.warm("chat-3");
  await h.controller.prompt("name me", [], "chat-3");
  assert.equal(h.summary("chat-3").title, "Fake chat title", "any other CLI title still wins");
});

test("a CLI title does not replace the title of a first message that carries a note of beam", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.handle({ type: "set-option", chatId: "chat-1", id: "mode", value: "plan" });
  await h.controller.prompt("name me", [], "chat-1");
  assert.ok(promptTexts(h.calls()).at(-1)?.endsWith(PLAN_MODELS_NOTE), "the note went out");
  assert.equal(h.summary("chat-1").title, "name me", "plan models note");
  const sessionId = h.summary("chat-1").sessionId!;
  assert.equal((await h.controller.listChats()).find((entry) => entry.sessionId === sessionId)?.title, "name me", "the history shows it too");
});

test("a replayed chat splits off its skills with the command list of the last run, and drops a CLI title made of them", async (t) => {
  // `session/load` replays the chat before the CLI sends its command list.
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.commands": [{ name: "goal", description: "" }] });
  const loaded = await h.controller.loadSession("fake-skills-1", "Goal Fake");
  assert.equal(loaded?.title, "replayed message");
  const user = h.of("user", loaded!.id).at(-1);
  assert.equal(user?.text, "replayed message");
  assert.deepEqual(user?.skills, ["goal"]);
  assert.deepEqual(h.memory.get("beam.titles"), { "fake-skills-1": "replayed message" });
});

test("rename-chat sets the editor tab title, persists in history and survives CLI naming", async (t) => {
  const h = await setup(t);
  await h.ready();
  assert.equal(h.controller.openEditor()?.id, "chat-2");
  const panel = h.stub.panels[0]!;
  await panel.send({ type: "ready" });

  // Rename before the first session starts; blank input is ignored.
  await panel.send({ type: "rename-chat", chatId: "chat-2", title: "   " });
  assert.equal(panel.title, "New chat");
  await panel.send({ type: "rename-chat", chatId: "chat-2", title: "  Auth   refactor  " });
  assert.equal(panel.title, "Auth refactor");

  // First prompt triggers CLI auto-naming (`name me`), which must not overwrite the manual title.
  await h.controller.prompt("name me", [], "chat-2");
  assert.equal(panel.title, "Auth refactor");
  const sessionId = (panel.webview.posted as ToWebview[]).filter((m): m is Extract<ToWebview, { type: "chats" }> => m.type === "chats").at(-1)?.chats[0]?.sessionId;
  assert.ok(sessionId);
  assert.equal((await h.controller.listChats()).find((entry) => entry.sessionId === sessionId)?.title, "Auth refactor");

  // Renaming again updates panel title and history; reopening from history keeps it.
  await panel.send({ type: "rename-chat", chatId: "chat-2", title: "Auth v2" });
  assert.equal(panel.title, "Auth v2");
  assert.equal((await h.controller.listChats()).find((entry) => entry.sessionId === sessionId)?.title, "Auth v2");
  h.controller.closeChat("chat-2");
  const reopened = await h.controller.loadSession(sessionId);
  assert.equal(reopened?.title, "Auth v2");
});

const savedTabs = (patch: Record<string, unknown> = {}) => ({
  v: 1,
  instance: "run-1",
  next: 6,
  active: "chat-2",
  chats: [
    { id: "chat-1", sessionId: "fake-elsewhere-1", title: "First saved chat", titled: true },
    { id: "chat-2", sessionId: "fake-elsewhere-2", title: "Second saved chat", titled: true },
    { id: "chat-4", title: "New chat", titled: false },
  ],
  ...patch,
});

test("the tabs of the last run come back with their IDs and titles, and a new chat never reuses an ID", async (t) => {
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": savedTabs() });
  await h.ready();
  const chats = h.of("chats").at(-1);
  assert.deepEqual(chats?.chats.map((chat) => [chat.id, chat.title, chat.sessionId]), [
    ["chat-1", "First saved chat", "fake-elsewhere-1"],
    ["chat-2", "Second saved chat", "fake-elsewhere-2"],
    ["chat-4", "New chat", undefined],
  ]);
  assert.equal(chats?.active, "chat-2");
  assert.equal(chats?.instance, "run-1", "the webview keeps its saved transcripts and drafts");
  assert.equal(h.controller.openChat()?.id, "chat-6");
});

test("a restored tab that the webview has no transcript for is replayed when it is active, and the others when they are shown", async (t) => {
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": savedTabs() });
  await h.controller.handle({ type: "ready", instance: "run-1", have: [] });
  await h.idle("chat-2");
  assert.equal(h.summary("chat-2").last, "Restored after the reload");
  assert.deepEqual(h.of("user", "chat-2").map((message) => message.text), ["replayed message"]);
  assert.equal(h.of("chunk", "chat-2").map((message) => message.text).join(""), "replayed reply");
  assert.ok(h.of("state", "chat-2").some((state) => state.status === "loading"));
  // The other tabs wait: their agent processes have not started.
  assert.deepEqual(h.calls().filter((call) => call.method === "session/load").map((call) => call.params?.sessionId), ["fake-elsewhere-2"]);
  assert.equal(h.of("user", "chat-1").length, 0);

  h.controller.switchChat("chat-1");
  await waitFor(() => h.of("user", "chat-1").length === 1, "the replay of chat-1");
  await h.idle("chat-1");
  assert.deepEqual(h.calls().filter((call) => call.method === "session/load").map((call) => call.params?.sessionId), ["fake-elsewhere-2", "fake-elsewhere-1"]);
  // Switching back replays nothing again.
  h.controller.switchChat("chat-2");
  h.controller.switchChat("chat-1");
  assert.equal(h.calls().filter((call) => call.method === "session/load").length, 2);
  assert.equal(h.of("user", "chat-1").length, 1);
});

test("a restored tab that the webview kept a transcript for loads its session quietly at its first message", async (t) => {
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": savedTabs() });
  await h.controller.handle({ type: "ready", instance: "run-1", have: ["chat-1", "chat-2"] });
  await h.idle("chat-2");
  await waitFor(() => h.summary("chat-2").sessionId === "fake-elsewhere-2" && h.calls().some((call) => call.method === "session/load"), "the quiet load of the active tab");
  assert.equal(h.of("user", "chat-2").length, 0, "the replay is dropped; the webview already has the transcript");
  assert.equal(h.of("chunk", "chat-2").length, 0);
  h.controller.switchChat("chat-1");
  assert.equal(h.calls().filter((call) => call.method === "session/load").length, 1, "an inactive tab loads nothing until it is used");
  await h.controller.prompt("go on", [], "chat-1");
  assert.deepEqual(h.calls().filter((call) => call.method === "session/load").map((call) => call.params?.sessionId), ["fake-elsewhere-2", "fake-elsewhere-1"]);
  assert.equal(h.of("chunk", "chat-1").map((message) => message.text).join(""), "fake reply: go on");
});

test("the home view lists every chat, holds none, and opens a new chat in a locked editor group", async (t) => {
  const h = await setup(t);
  await h.ready();
  const home = newPanel();
  const view = { visible: true, badge: undefined, webview: home.webview, onDidChangeVisibility: () => ({ dispose() {} }), onDidDispose: () => ({ dispose() {} }) };
  h.controller.resolveHome(view as never);
  assert.match(home.webview.html, /data-beam-surface="home"/);
  await home.send({ type: "ready" });
  const chats = home.webview.posted.filter((message): message is Extract<ToWebview, { type: "chats" }> => message.type === "chats").at(-1);
  assert.deepEqual(chats?.chats.map((chat) => chat.id), ["chat-1"]);
  assert.equal(chats?.active, "");
  await home.send({ type: "open-chat" });
  assert.equal(h.stub.panels.length, 1);
  assert.ok(h.stub.commands.includes("workbench.action.lockEditorGroup"));
  assert.equal(h.controller.summaries().length, 2, "the home holds no chat of its own");
});

test("an editor tab holds one chat of its own: its messages, its saved entry and its close", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  assert.equal(h.controller.openEditor()?.id, "chat-2");
  const panel = h.stub.panels[0]!;
  await panel.send({ type: "ready" });
  await h.warm("chat-2");
  const last = (posted: unknown[]) => (posted as ToWebview[]).filter((message): message is Extract<ToWebview, { type: "chats" }> => message.type === "chats").at(-1);
  assert.deepEqual(last(h.webview.posted)?.chats.map((chat) => chat.id), ["chat-1"], "the sidebar has no tab for it");
  const own = last(panel.webview.posted);
  assert.deepEqual(own?.chats.map((chat) => chat.id), ["chat-2"]);
  assert.equal(own?.active, "chat-2");
  assert.equal(own?.record?.id, "chat-2", "its webview saves the entry that brings the tab back");
  assert.match(panel.webview.html, /data-beam-surface="editor"/);

  await h.controller.prompt("hello", [], "chat-2");
  await h.idle("chat-2");
  const about = (posted: unknown[], id: string) => (posted as ToWebview[]).filter((message) => "chatId" in message && message.chatId === id);
  assert.ok(about(panel.webview.posted, "chat-2").some((message) => message.type === "user"));
  assert.equal(about(h.webview.posted, "chat-2").length, 0, "the sidebar gets nothing of it");
  assert.equal(about(panel.webview.posted, "chat-1").length, 0);
  assert.deepEqual((h.memory.get("beam.openChats") as { chats: Array<{ id: string }> }).chats.map((chat) => chat.id), ["chat-1"]);

  // The history and the file search answer the webview that asked.
  void panel.send({ type: "search-files", requestId: 7, query: "" });
  await waitFor(() => panel.webview.posted.some((message) => message.type === "file-results"), "the file results");
  assert.ok(!h.webview.posted.some((message) => (message as ToWebview).type === "file-results"));

  // Maximize runs only from an editor panel, never the sidebar.
  await h.controller.handle({ type: "toggle-maximize" });
  assert.ok(!h.stub.commands.includes("workbench.action.toggleMaximizeEditorGroup"));
  await panel.send({ type: "toggle-maximize" });
  assert.ok(h.stub.commands.includes("workbench.action.toggleMaximizeEditorGroup"));

  panel.dispose();
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1"], "closing the tab closes its chat");
});

test("an editor tab swaps its icon across idle, working, waiting, and unread done", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openEditor();
  const panel = h.stub.panels[0]!;
  await panel.send({ type: "ready" });
  await h.warm("chat-2");
  const iconName = () => path.basename((panel.iconPath as Uri).path);
  assert.equal(iconName(), "beam-icon.png");

  // Unfocus the window so the finished turn becomes unread.
  h.stub.focused = false;
  h.stub.focusListeners.forEach((listener) => listener());

  const turn = h.controller.prompt("please ask for permission", [], "chat-2");
  await waitFor(() => iconName() === "beam-tab-working.svg" || iconName() === "beam-tab-waiting.svg", "working or waiting icon");
  const request = await waitFor(() => (panel.webview.posted as ToWebview[]).find((message): message is Extract<ToWebview, { type: "permission" }> => message.type === "permission"), "the permission request");
  assert.equal(iconName(), "beam-tab-waiting.svg");

  await panel.send({ type: "permission", chatId: "chat-2", id: request.id, optionId: "allow-once" });
  await turn;
  assert.equal(iconName(), "beam-tab-done.svg");

  h.stub.focused = true;
  h.stub.focusListeners.forEach((listener) => listener());
  assert.equal(iconName(), "beam-icon.png");
});

test("an editor tab comes back after a reload from its webview state, and its chat replays there", async (t) => {
  const h = await setup(t);
  await h.ready();
  const panel = newPanel();
  await h.controller.deserializeWebviewPanel(panel as never, { editor: { id: "chat-5", sessionId: "fake-elsewhere-5", title: "Old work", titled: true } });
  assert.equal(h.summary("chat-5").title, "Old work");
  await panel.send({ type: "ready", instance: "other-run", have: [] });
  await h.idle("chat-5");
  assert.ok((panel.webview.posted as ToWebview[]).some((message) => message.type === "user" && message.chatId === "chat-5"), "the replay goes to the editor tab");
  assert.equal(h.controller.openChat()?.id, "chat-6", "IDs continue above the restored one");

  // An entry whose ID is taken gets a new one; a state without one gets a new chat.
  const taken = newPanel();
  await h.controller.deserializeWebviewPanel(taken as never, { editor: { id: "chat-1", title: "Clash", titled: true } });
  assert.equal(h.summary("chat-7").title, "Clash");
  await h.controller.deserializeWebviewPanel(newPanel() as never, undefined);
  assert.deepEqual(h.controller.summaries().map((chat) => chat.id), ["chat-1", "chat-5", "chat-6", "chat-7", "chat-8"]);
});

test("a restored tab gets the model catalog and then the executors, with no new session", async (t) => {
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": savedTabs() });
  await h.controller.handle({ type: "ready", instance: "run-1", have: ["chat-1", "chat-2"] });
  await waitFor(() => h.of("model-catalog")[0], "the model catalog after a session/load");
  assert.equal(h.calls().filter((call) => call.method === "session/new").length, 0);
  const turn = h.controller.prompt("create plan", [], "chat-2");
  await waitFor(() => h.of("plan", "chat-2")[0], "the plan card");
  const executors = await waitFor(() => h.of("executors")[0], "the executor ID");
  assert.deepEqual(executors.executors, { "fake-model": "fake-model-low" });
  await h.controller.handle({ type: "cancel", chatId: "chat-2" });
  await turn;
});

test("a transcript from another run is not trusted: its tabs are replayed", async (t) => {
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": savedTabs() });
  await h.controller.handle({ type: "ready", instance: "run-0", have: ["chat-2"] });
  await h.idle("chat-2");
  assert.deepEqual(h.of("user", "chat-2").map((message) => message.text), ["replayed message"]);
});

test("the open tabs are saved, without sessions that have no prompt, and a record that is broken starts one fresh chat", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("name me", [], "chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  h.controller.switchChat("chat-1");
  const record = h.memory.values.get("beam.openChats") as { instance: string; next: number; active: string; chats: Array<{ id: string; sessionId?: string; title: string }> };
  assert.equal(record.next, 3);
  assert.equal(record.active, "chat-1");
  assert.deepEqual(record.chats.map((chat) => [chat.id, chat.sessionId === h.summary("chat-1").sessionId ? "session" : chat.sessionId, chat.title]), [
    ["chat-1", "session", "Fake chat title"],
    ["chat-2", undefined, "New chat"],
  ]);
  assert.equal(h.of("chats").at(-1)?.instance, record.instance);

  const broken = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": { v: 1, instance: "x", chats: "nope" } });
  await broken.ready();
  assert.deepEqual(broken.of("chats").at(-1)?.chats.map((chat) => chat.id), ["chat-1"]);
  assert.notEqual(broken.of("chats").at(-1)?.instance, "x");
});

test("a restored tab that the CLI cannot load shows the error once and leaves a plain tab", async (t) => {
  const h = await setup(t, {}, {}, undefined, undefined, { "beam.openChats": savedTabs() });
  await h.controller.handle({ type: "ready", instance: "run-1", have: ["chat-2"] });
  await h.idle("chat-2");
  assert.equal(h.of("error", "chat-2").length, 0);
});

test("each restored tab gets its own model back, whichever model the CLI's process starts with", async (t) => {
  // The CLI gives a loaded session the model of its agent process, which comes from the global `cli-config.json` and so from the last window that wrote it. Here every process starts on composer-2.5.
  process.env.FAKE_AGENT_MODEL = "composer-2.5";
  t.after(() => delete process.env.FAKE_AGENT_MODEL);
  const tabs = savedTabs({
    chats: [
      { id: "chat-1", sessionId: "fake-elsewhere-1", title: "Plan chat", titled: true, model: { model: "composer-2.5", values: { fast: "true" } } },
      { id: "chat-2", sessionId: "fake-elsewhere-2", title: "Fake chat", titled: true, model: { model: "fake-model", values: { effort: "high", fast: "false" } } },
    ],
  });
  const h = await setup(t, { model: "composer-2.5" }, {}, { model: "composer-2.5", values: { fast: "true" } }, undefined, { "beam.openChats": tabs });
  await h.controller.handle({ type: "ready", instance: "run-1", have: ["chat-2"] });
  await h.idle("chat-2");
  await h.controller.prompt("go on", [], "chat-2");
  await h.idle("chat-2");
  h.controller.switchChat("chat-1");
  await waitFor(() => h.options("chat-1").startsWith("mode(mode)=agent model(model)=composer-2.5"), "the options of chat-1");
  await h.idle("chat-1");

  // chat-2 got its own model back, although its agent process started on composer-2.5.
  assert.equal(h.options("chat-2"), "mode(mode)=agent model(model)=fake-model effort(thought_level)=high fast(model_config)=false");
  assert.equal(h.options("chat-1"), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=true");
  // Each tab set its own model after the load, in its own agent process.
  const loaded = h.calls().filter((call) => call.method === "session/load").map((call) => call.params?.sessionId);
  assert.deepEqual(loaded.sort(), ["fake-elsewhere-1", "fake-elsewhere-2"]);
  const loadPids = h.calls().filter((call) => call.method === "session/load").map((call) => call.pid);
  assert.equal(new Set(loadPids).size, 2, "each tab loads its session in its own agent process");
  assert.ok(h.calls().some((call) => call.method === "session/set_config_option" && call.params?.sessionId === "fake-elsewhere-2" && call.params?.configId === "model" && call.params?.value === "fake-model"));
});

function retryDelays(t: TestContext, delays: number[]) {
  const Controller = ChatController as unknown as { retryDelays: readonly number[] };
  const before = Controller.retryDelays;
  Controller.retryDelays = delays;
  t.after(() => void (Controller.retryDelays = before));
}

test("a turn that fails with resource_exhausted is sent again after a wait, with a note in the thread and no error", async (t) => {
  retryDelays(t, [20, 20, 20]);
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("exhausted 2 hello", [], "chat-1");
  assert.equal(h.of("note", "chat-1").length, 2);
  assert.match(h.of("note", "chat-1")[0]?.text ?? "", /Retrying in 0 s \(1 of 3\)/);
  assert.equal(h.of("error", "chat-1").length, 0);
  assert.equal(h.of("user", "chat-1").length, 1, "the user's message is shown once");
  assert.equal(h.of("chunk", "chat-1").at(-1)?.text, "fake reply: exhausted 2 hello");
  assert.equal(h.summary("chat-1").status, "idle");
  assert.equal(h.calls().filter((call) => call.method === "session/prompt").length, 3);
});

test("after the last retry the error shows, and a turn with a tool call is not retried", async (t) => {
  retryDelays(t, [10, 10]);
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("exhausted 9", [], "chat-1");
  assert.equal(h.of("note", "chat-1").length, 2);
  assert.equal(h.of("error", "chat-1").length, 1);
  assert.match(h.of("error", "chat-1")[0]?.message ?? "", /resource_exhausted/);
  assert.equal(h.summary("chat-1").status, "idle");

  h.controller.openChat();
  await h.warm("chat-2");
  await h.controller.prompt("exhausted-tool 1", [], "chat-2");
  assert.equal(h.of("note", "chat-2").length, 0, "a tool ran, so a retry could repeat its edits");
  assert.equal(h.of("error", "chat-2").length, 1);
});

test("Stop ends the wait before a retry, and no second prompt is sent", async (t) => {
  retryDelays(t, [60_000]);
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const turn = h.controller.prompt("exhausted 1 stop me", [], "chat-1");
  await waitFor(() => h.of("note", "chat-1")[0], "the retry note");
  assert.equal(h.summary("chat-1").status, "running");
  await h.controller.handle({ type: "cancel", chatId: "chat-1" });
  await turn;
  assert.equal(h.summary("chat-1").status, "idle");
  assert.equal(h.of("error", "chat-1").length, 0);
  assert.equal(h.of("turn-end", "chat-1").at(-1)?.stopReason, "cancelled");
  assert.equal(h.calls().filter((call) => call.method === "session/prompt").length, 1);
});

/** A project whose `.cursor/mcp.json` has one server, and a data folder of its own for the CLI's approvals. */
async function mcpSetup(t: TestContext, approved = false) {
  const data = mkdtempSync(path.join(os.tmpdir(), "beam-mcp-data-"));
  folders.push(data);
  const log = path.join(data, "enable.jsonl");
  process.env.CURSOR_DATA_DIR = data;
  process.env.FAKE_MCP_LOG = log;
  t.after(() => {
    delete process.env.CURSOR_DATA_DIR;
    delete process.env.FAKE_MCP_LOG;
    delete process.env.FAKE_MCP_FAIL;
  });
  const h = await setup(t);
  const server = { command: "graft", args: ["mcp"] };
  mkdirSync(path.join(h.root, ".cursor"));
  writeFileSync(path.join(h.root, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { graft: server } }));
  if (approved) {
    const folder = projectDir(realpathSync(h.root));
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "mcp-approvals.json"), JSON.stringify([approvalKey("graft", server, realpathSync(h.root))]));
  }
  const enabled = () => (readFileSync(log, "utf8").trim() ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { name: string; cwd: string }) : []);
  return { ...h, enabled, log };
}

test("an MCP server that nobody approved is reported once, because the CLI skips it over ACP without a word", async (t) => {
  const h = await mcpSetup(t);
  writeFileSync(h.log, "");
  await h.ready();
  await h.warm("chat-1");
  await waitFor(() => h.stub.notices.length > 0 && h.stub.notices, "the notice");
  assert.equal(h.stub.notices.length, 1);
  assert.equal(h.stub.notices[0]?.level, "warning");
  assert.match(h.stub.notices[0]?.text ?? "", /"graft" in \.cursor\/mcp\.json is not approved/);
  assert.deepEqual(h.stub.notices[0]?.items, ["Approve"]);
  assert.ok(h.output.lines.some((line) => line.startsWith("[mcp] not approved")));

  h.controller.openChat();
  await h.warm("chat-2");
  assert.equal(h.stub.notices.length, 1, "a second chat does not repeat it");
  assert.deepEqual(h.enabled(), [], "nothing is approved without a click");
});

test("Approve runs `agent mcp enable` in the agent root and offers a restart", async (t) => {
  const h = await mcpSetup(t);
  writeFileSync(h.log, "");
  h.stub.answers.push("Approve", undefined);
  await h.ready();
  await waitFor(() => h.stub.notices.length >= 2 && h.stub.notices, "the notice and the confirmation");
  assert.deepEqual(h.enabled().map((call) => call.name), ["graft"]);
  assert.equal(realpathSync(h.enabled()[0]?.cwd ?? ""), realpathSync(h.root));
  assert.equal(h.stub.notices[1]?.level, "info");
  assert.deepEqual(h.stub.notices[1]?.items, ["Restart agent"]);
});

test("a failed approval says so and names the terminal fallback", async (t) => {
  const h = await mcpSetup(t);
  writeFileSync(h.log, "");
  process.env.FAKE_MCP_FAIL = "1";
  h.stub.answers.push("Approve");
  await h.ready();
  await waitFor(() => h.stub.notices.length >= 2 && h.stub.notices, "the error");
  assert.equal(h.stub.notices[1]?.level, "error");
  assert.match(h.stub.notices[1]?.text ?? "", /Run `agent` in/);
});

test("an approved MCP server gives no notice", async (t) => {
  const h = await mcpSetup(t, true);
  await h.ready();
  await h.warm("chat-1");
  assert.deepEqual(h.stub.notices, []);
});

/** Calls a tool of beam's MCP server as the CLI does: the URL and the token come from the first `session/new` of the fake. `chatId` replaces the chat in the URL. */
async function callTool(h: Awaited<ReturnType<typeof setup>>, name: string, args: unknown, chatId = "chat-1") {
  const [server] = h.calls().find((call) => call.method === "session/new")?.params?.mcpServers as Array<{ url: string; headers: Array<{ value: string }> }>;
  assert.ok(server);
  const response = await fetch(server.url.replace("/chat/chat-1", `/chat/${chatId}`), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: server.headers[0]!.value },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return ((await response.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
}

function askUser(h: Awaited<ReturnType<typeof setup>>, args: unknown = { title: "Need input", questions: [{ id: "q1", prompt: "Which color?", options: [{ id: "red", label: "Red" }, { id: "blue", label: "Blue" }] }] }, chatId = "chat-1") {
  return callTool(h, "ask_user", args, chatId);
}

test("ask_user shows a card that outlives the turn, and the answer is sent as the next message", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  const [entry] = h.calls().find((call) => call.method === "session/new")?.params?.mcpServers as Array<{ type: string; name: string; url: string }>;
  assert.equal(entry?.name, "beam");
  assert.equal(entry?.type, "http");
  assert.match(entry?.url ?? "", /^http:\/\/127\.0\.0\.1:\d+\/chat\/chat-1$/);

  const turn = h.controller.prompt("slow", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const result = await askUser(h);
  assert.equal(result.isError, undefined);
  await turn;
  assert.equal(h.of("question", "chat-1").length, 1);
  assert.equal(h.of("question-resolved", "chat-1").length, 0);
  assert.equal(h.summary("chat-1").waiting, true);

  const card = h.of("question", "chat-1")[0]!;
  await h.controller.handle({ type: "answer-question", chatId: "chat-1", id: card.id, outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["blue"] }] });
  const answer = await waitFor(() => h.of("user", "chat-1")[1], "the answer as a user message");
  assert.match(answer.text, /- Which color\? Blue/);
  await h.idle("chat-1");
  assert.equal(h.summary("chat-1").waiting, false);

  assert.equal((await askUser(h, {})).isError, true);
  assert.equal((await askUser(h, { questions: [{ prompt: "Corrupted?", options: [false, false] }] })).isError, true);
  assert.equal((await askUser(h, undefined, "nope")).isError, true);
  assert.equal(h.of("question", "chat-1").length, 1);

  const plain = await askUser(h, { title: "Next step", questions: [{ prompt: "Checkout master?", options: ["Checkout master", "Leave as-is"] }] });
  assert.equal(plain.isError, undefined);
  const plainCard = h.of("question", "chat-1")[1]!;
  await h.controller.handle({ type: "answer-question", chatId: "chat-1", id: plainCard.id, outcome: "answered", answers: [{ questionId: plainCard.questions[0]!.id, selectedOptionIds: [plainCard.questions[0]!.options[0]!.id] }] });
  const plainAnswer = await waitFor(() => h.of("user", "chat-1")[2], "the answer to the string-options card");
  assert.match(plainAnswer.text, /- Checkout master\? Checkout master/);
  await h.idle("chat-1");
});

test("an ask_user answer sent while the turn still runs waits in the queue", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  const turn = h.controller.prompt("slow", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await askUser(h);
  const card = await waitFor(() => h.of("question", "chat-1")[0], "the question card");
  await h.controller.handle({ type: "answer-question", chatId: "chat-1", id: card.id, outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["red"] }] });
  assert.equal(h.of("user", "chat-1").length, 1);
  await turn;
  const answer = await waitFor(() => h.of("user", "chat-1")[1], "the queued answer");
  assert.match(answer.text, /- Which color\? Red/);
  await h.idle("chat-1");
});

test("a message that the user types closes an open ask_user card", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  const turn = h.controller.prompt("slow", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await askUser(h);
  await turn;
  const card = h.of("question", "chat-1")[0]!;
  await h.controller.prompt("never mind, do something else", [], "chat-1");
  assert.deepEqual(h.of("question-resolved", "chat-1").map((message) => [message.id, message.outcome]), [[card.id, "cancelled"]]);
  assert.equal(h.of("user", "chat-1").length, 2);
  assert.equal(h.summary("chat-1").waiting, false);
});

test("a message that would edit while another chat edits offers a worktree: a new tab runs it there and replaces the old tab, Run here keeps it in place, a dismissed offer gives the text back", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openChat();
  await h.warm("chat-2");
  h.controller.openChat();
  await h.warm("chat-3");
  // chat-3 has an earlier turn, so its session is in the history.
  await h.controller.prompt("earlier question", [], "chat-3");
  const earlier = h.summary("chat-3").sessionId;
  assert.ok(earlier);
  const inHistory = async () => (await h.controller.listChats()).some((entry) => entry.sessionId === earlier);
  assert.equal(await inHistory(), true);
  const busy = h.controller.prompt("slow first question", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  const offers = (chatId: string) => h.of("permission", chatId).filter((card) => /new worktree/i.test(card.title));
  // The offer is a card in the thread, not a VS Code notification: the prompt waits for a click.
  const offer = async (chatId: string, text: string, optionId: string | null) => {
    const seen = offers(chatId).length;
    const sent = h.controller.handle({ type: "prompt", chatId, text, attachments: [] });
    const card = await waitFor(() => offers(chatId)[seen], "the worktree offer");
    assert.deepEqual(card.options.map((option) => option.name), ["New worktree", "Run here", "Cancel"]);
    await h.controller.handle({ type: "permission", chatId, id: card.id, optionId });
    await sent;
  };

  await offer("chat-2", "dismissed message", "cancel");
  assert.equal(offers("chat-2").length, 1);
  assert.equal(h.stub.notices.filter((notice) => /new worktree/i.test(notice.text)).length, 0);
  assert.deepEqual(h.of("insert").map((message) => message.text), ["dismissed message"]);
  assert.equal(h.of("user", "chat-2").length, 0);

  await offer("chat-3", "worktree message", "worktree");
  const tab = await waitFor(() => h.controller.summaries().find((chat) => chat.id === "chat-4"), "the worktree tab");
  await h.idle("chat-4");
  assert.equal(tab.title, "worktree message");
  assert.equal(h.of("user", "chat-4")[0]?.text, "worktree message");
  assert.match(h.of("note", "chat-4")[0]?.text ?? "", /Worktree \.beamworktree\/[\w-]+ on branch beam\/\w+/);
  const cwds = h.calls().filter((call) => call.method === "session/new").map((call) => String(call.params?.cwd));
  assert.equal(cwds.filter((cwd) => cwd.startsWith(path.join(h.root, ".beamworktree") + path.sep)).length, 1);
  assert.equal(h.of("user", "chat-3").length, 1, "only the earlier question");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: h.root }).toString(), "");
  // The tab that handed over its message is gone, and so is its chat in the history.
  assert.equal(h.controller.summaries().some((chat) => chat.id === "chat-3"), false);
  assert.equal(await inHistory(), false);

  await offer("chat-2", "in place", "here");
  assert.equal(offers("chat-2").length, 2);
  assert.equal(h.of("user", "chat-2")[0]?.text, "in place");
  await Promise.all([busy, h.idle("chat-2")]);
  // Once the user said Run here, the chat stops asking.
  const again = h.controller.prompt("slow again", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run again");
  await h.controller.handle({ type: "prompt", chatId: "chat-2", text: "no second offer", attachments: [] });
  assert.equal(offers("chat-2").length, 2);
  await Promise.all([again, h.idle("chat-2")]);
  // An edit tool call in the worktree is this chat's edit, not an "other change".
  const inside = path.join(h.root, ".beamworktree", /\.beamworktree\/([\w-]+)/.exec(h.of("note", "chat-4")[0]?.text ?? "")![1]!, "wt.txt");
  await h.controller.prompt(`write ${inside} wt`, [], "chat-4");
  assert.deepEqual(h.of("changes", "chat-4").at(-1)?.files.map((file) => `${path.basename(file.path)} ${file.source}`), ["wt.txt edit"]);
});

test("a review runs Review and Verify in two new Ask mode sessions of a process of its own, each role with its own model, and ranks the findings", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  writeFileSync(path.join(h.root, "own-a.txt"), "changed\n");
  const states = () => h.of("review").map((message) => message.state);

  await h.controller.handle({ type: "review-open" });
  assert.equal(h.stub.panels.length, 1, "a Prism tab opens in its own editor tab");
  const panel = h.stub.panels[0]!;
  assert.match(panel.webview.html, /data-beam-surface="prism"/);
  assert.equal(panel.title, "Prism");
  assert.equal(path.basename((panel.iconPath as Uri).path), "prism-tab-idle.svg");
  await panel.send({ type: "ready" });
  const pick = await waitFor(() => states().find((state) => state.phase === "pick" && !state.loading), "the pick step");
  const reviewId = h.of("review")[0]!.reviewId;
  assert.equal(h.of("review")[0]!.front, true, "a tab that the user opens comes to the front");
  assert.deepEqual(states()[0] as unknown, { phase: "pick", models: {}, local: {}, gitlab: null, loading: true }, "the screen comes before git answers");
  assert.ok(pick.phase === "pick");
  assert.equal(pick.local.uncommitted, "1 file changed, 1 insertion(+), 1 deletion(-)");
  // The repository has no origin, so there is no GitLab list.
  assert.equal(pick.gitlab, null);

  // Opening the tab again brings it to the front before git answers.
  const seen = h.of("review").length;
  const again = h.controller.handle({ type: "review-open", reviewId });
  assert.equal(h.of("review").length, seen + 1);
  assert.equal(h.of("review").at(-1)?.front, true);
  await again;

  await h.controller.handle({ type: "review-model", reviewId, role: "verifier", model: "composer-2.5" });
  assert.deepEqual(h.memory.get("beam.reviewModels"), { verifier: { model: "composer-2.5", values: {} } });
  assert.equal(h.memory.get("beam.lastModel"), undefined, "the chats' remembered model is not the review's");
  // The history is asked for in the same tick as the first running step, because the fake CLI ends a review within a few ms.
  const post = panel.webview.postMessage;
  let during: Promise<void> | undefined;
  panel.webview.postMessage = async (message: ToWebview) => {
    const sent = message;
    if (!during && sent.type === "review" && sent.state.phase === "running") during = h.controller.handle({ type: "list-history" });
    return post(message);
  };
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "uncommitted" } });
  const done = await waitFor(() => states().find((state) => state.phase === "done"), "the findings");
  // A review that still runs is in the history, and its entry points at its tab.
  await during;
  assert.deepEqual(h.of("history")[0]?.chats.filter((item) => item.review).map((item) => item.open), [reviewId]);
  assert.ok(done.phase === "done");
  assert.deepEqual([...new Set(states().flatMap((state) => (state.phase === "running" ? [state.step] : [])))], ["review", "verify"]);
  assert.equal(done.result.advice, "block");
  assert.equal(done.result.subject, "Uncommitted changes");
  const reviewing = states().find((state) => state.phase === "running" && state.step === "review");
  assert.deepEqual(reviewing?.phase === "running" && reviewing.facts?.slice(0, 2), [["Reviewing", "Staged, unstaged and new files"], ["Against", "HEAD, the last commit"]]);
  assert.deepEqual(done.result.findings.map((finding) => [finding.id, finding.file, finding.verdict]), [["F1", "a.ts", "confirmed"]]);

  const calls = h.calls();
  const prompts = calls.filter((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:"));
  assert.equal(prompts.length, 2);
  const [reviewer, verifier] = prompts.map((call) => String(call.params?.sessionId));
  assert.notEqual(reviewer, verifier, "the verifier has a session of its own");
  assert.notEqual(pidOf(reviewer), pidOf(h.summary("chat-1").sessionId), "the review has an agent process of its own");
  assert.equal(pidOf(reviewer), pidOf(verifier));
  const setting = (sessionId: string, configId: string) => calls.filter((call) => call.method === "session/set_config_option" && call.params?.sessionId === sessionId && call.params?.configId === configId).map((call) => call.params?.value);
  assert.deepEqual([setting(reviewer!, "mode"), setting(verifier!, "mode")], [["ask"], ["ask"]]);
  assert.deepEqual([setting(reviewer!, "model"), setting(verifier!, "model")], [[], ["composer-2.5"]]);
  assert.match(JSON.stringify(prompts[1]?.params), /\\"title\\": \\"Reviewed wrong\\"/);
  // The diff goes along as an attachment, and the thread of the chat stays as it was.
  assert.match(JSON.stringify(prompts[0]?.params), /own-a\.txt/);
  assert.equal(h.of("user").length, 0);
  assert.equal(h.controller.summaries().length, 1, "a standalone Prism tab opens no chat");
  assert.equal(panel.title, "Uncommitted changes");

  // "Send to chat" puts the findings into the input box of the active chat.
  await h.controller.handle({ type: "review-send", reviewId });
  const attach = h.of("attach").at(-1);
  assert.equal(attach?.attachments[0]?.kind === "text" && attach.attachments[0].text.startsWith("Code review: Uncommitted changes. Do not merge as it is."), true);

  // The finished review is in the history. Its open tab comes to the front, and after the tab closed it opens again in a new one.
  await h.controller.handle({ type: "list-history" });
  const saved = h.of("history").at(-1)?.chats.find((item) => item.review);
  assert.equal(saved?.title, "Uncommitted changes");
  const shown = h.of("review").length;
  await h.controller.handle({ type: "review-open", saved: saved!.sessionId });
  assert.equal(h.of("review").length, shown + 1);
  assert.equal(h.of("review").at(-1)?.reviewId, reviewId);
  await h.controller.handle({ type: "review-dispose", reviewId });
  await h.controller.handle({ type: "review-open", saved: saved!.sessionId });
  assert.notEqual(h.of("review").at(-1)?.reviewId, reviewId);
  assert.deepEqual(h.of("review").at(-1)?.state, done);
});

test("a standalone Prism tab swaps its icon on background finish, routes Send to chat and history clicks to chats, and survives reload", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  h.controller.openEditor();
  const chatPanel = h.stub.panels[0]!;
  await chatPanel.send({ type: "ready" });
  await h.warm("chat-2");
  writeFileSync(path.join(h.root, "own-a.txt"), "changed\n");

  await chatPanel.send({ type: "review-open" });
  assert.equal(h.stub.panels.length, 2);
  assert.equal(h.controller.summaries().length, 2, "opening Prism creates no extra chat");
  const prismPanel = h.stub.panels[1]!;
  assert.match(prismPanel.webview.html, /data-beam-surface="prism"/);
  const iconName = () => path.basename((prismPanel.iconPath as Uri).path);
  assert.equal(iconName(), "prism-tab-idle.svg");

  await prismPanel.send({ type: "ready" });
  const initChats = (prismPanel.webview.posted as ToWebview[]).find((message): message is Extract<ToWebview, { type: "chats" }> => message.type === "chats");
  assert.deepEqual(initChats?.chats, []);
  assert.ok((initChats?.models?.length ?? 0) > 0, "standalone Prism tab gets workspace models for its pickers");
  const reviewId = h.of("review")[0]!.reviewId;
  await waitFor(() => h.of("review").some((message) => message.reviewId === reviewId && message.state.phase === "pick" && !message.state.loading), "pick step");

  // Unfocus window so finishing marks the Prism tab as unseen done and notifies.
  h.stub.focused = false;
  h.stub.focusListeners.forEach((listener) => listener());
  await prismPanel.send({ type: "review-start", reviewId, source: { kind: "uncommitted" } });
  const doneMsg = await waitFor(() => h.of("review").find((message) => message.reviewId === reviewId && message.state.phase === "done"), "finished review");
  assert.equal(prismPanel.title, "Uncommitted changes");
  assert.equal(iconName(), "prism-tab-done.svg");
  assert.ok(doneMsg.savedId, "finished review carries savedId for reload");
  assert.ok(h.stub.notices.some((note) => note.text.includes("Uncommitted changes")), "background Prism finish notifies");

  // Focusing the window clears the unseen dot back to idle.
  h.stub.focused = true;
  h.stub.focusListeners.forEach((listener) => listener());
  assert.equal(iconName(), "prism-tab-idle.svg");

  // Send to chat targets the chat editor tab, not the Prism tab.
  await prismPanel.send({ type: "review-send", reviewId });
  assert.ok((chatPanel.webview.posted as ToWebview[]).some((message) => message.type === "attach"), "findings attach to the chat tab");
  assert.ok(!(prismPanel.webview.posted as ToWebview[]).some((message) => message.type === "attach"));

  // Opening a chat from History inside a Prism tab opens a new chat editor tab instead of replacing the Prism tab.
  await prismPanel.send({ type: "open-history-chat", sessionId: "fake-elsewhere-9", title: "Old chat" });
  assert.equal(h.stub.panels.length, 3);
  assert.match(h.stub.panels[2]!.webview.html, /data-beam-surface="editor"/);

  // Reloading restores a Prism tab with its saved review rather than turning it into a chat.
  const restored = newPanel();
  await h.controller.deserializeWebviewPanel(restored as never, { prism: { saved: doneMsg.savedId } });
  assert.match(restored.webview.html, /data-beam-surface="prism"/);
  assert.equal(restored.title, "Uncommitted changes");
  await restored.send({ type: "ready" });
  assert.ok((restored.webview.posted as ToWebview[]).some((message) => message.type === "review" && message.state.phase === "done" && message.savedId === doneMsg.savedId));
});

test("the Review and Verify sessions stay out of the history, and a failed hide does not fail the review", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  await h.controller.prompt("earlier question", [], "chat-1");
  const own = h.summary("chat-1").sessionId!;
  writeFileSync(path.join(h.root, "own-a.txt"), "changed\n");
  const review = async () => {
    const seen = h.of("review").length;
    await h.controller.handle({ type: "review-open" });
    const reviewId = h.of("review")[seen]!.reviewId;
    const phase = (name: string) => h.of("review").find((message) => message.reviewId === reviewId && message.state.phase === name && !(message.state.phase === "pick" && message.state.loading));
    await waitFor(() => phase("pick"), "the pick step");
    await h.controller.handle({ type: "review-start", reviewId, source: { kind: "uncommitted" } });
    await waitFor(() => phase("done"), "the findings");
  };
  const reviewed = () => h.calls().filter((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:")).map((call) => String(call.params?.sessionId));

  await review();
  const [reviewer, verifier] = reviewed();
  assert.ok(reviewer && verifier);
  assert.deepEqual(h.shared.get("beam.hiddenChats"), [reviewer, verifier], "global state, so other windows of the root hide them too");
  assert.deepEqual((await h.controller.listChats()).map((entry) => entry.sessionId), [own]);

  // Hiding is cosmetic: a storage error is logged and the review still ends with its findings.
  h.shared.update = async () => {
    throw new Error("disk full");
  };
  await review();
  assert.equal(reviewed().length, 4);
  assert.ok(h.output.lines.some((line) => /could not hide .* from the history: disk full/.test(line)));
});

test("a Prism card in the thread holds the chat's messages while it reviews, hands the findings to the agent in one hidden message, and sends the held messages after the report", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  writeFileSync(path.join(h.root, "own-p.txt"), "changed\n");
  const cards = () => h.of("prism", "chat-1");
  const prompts = () => h.calls().filter((call) => call.method === "session/prompt" && call.params?.sessionId === h.summary("chat-1").sessionId);

  // A typed `/prism` opens the card and sends nothing to the agent. The card is a message of the chat, not a tab.
  await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "/prism", attachments: [] });
  const { reviewId } = await waitFor(() => cards().find((card) => card.state.phase === "pick" && !card.state.loading), "the pick card");
  assert.equal(h.of("user").length, 0);
  assert.equal(h.of("review").length, 0);
  assert.equal(prompts().length, 0);
  // A second `/prism` while the card is up keeps its flow.
  await h.controller.handle({ type: "prism-open", chatId: "chat-1" });
  assert.deepEqual([...new Set(cards().map((card) => card.reviewId))], [reviewId]);

  // A message that the user sends while the review runs joins the queue. The fake CLI ends a review within a few ms, so the message goes in at the first running step.
  const post = h.webview.postMessage;
  let held: Promise<void> | undefined;
  h.webview.postMessage = async (message: unknown) => {
    const sent = message as ToWebview;
    if (!held && sent.type === "prism" && sent.state.phase === "running") held = h.controller.handle({ type: "prompt", chatId: "chat-1", text: "while prism runs", attachments: [] });
    return post(message);
  };
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "uncommitted" } });
  await held;
  await waitFor(() => h.of("turn-end", "chat-1").length === 2, "the report turn and the held message's turn");
  await h.idle("chat-1");
  assert.deepEqual(h.of("queue", "chat-1").map((queue) => queue.items.map((item) => item.text)), [["while prism runs"], []]);
  assert.equal(cards().at(-1)?.state.phase, "done");
  // The report prompt carries the findings and comes first; the held message follows it. The hidden prompt shows no user message.
  const sent = prompts().map((call) => JSON.stringify(call.params));
  assert.equal(sent.length, 2);
  assert.match(sent[0]!, /Prism finished reviewing/);
  assert.match(sent[0]!, /Code review: Uncommitted changes/);
  assert.match(sent[1]!, /while prism runs/);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["while prism runs"]);
  // The review ran in an agent process of its own, and the card needs no notification.
  const [reviewer] = h.calls().filter((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:"));
  assert.notEqual(pidOf(String(reviewer?.params?.sessionId)), pidOf(h.summary("chat-1").sessionId));
  assert.equal(h.stub.notices.some((item) => item.text.startsWith("beam review finished")), false);
  // The card keeps no history entry while it runs and does not count as a Prism tab. A second `/prism` after the review makes a new card.
  await h.controller.handle({ type: "prism-open", chatId: "chat-1" });
  await waitFor(() => cards().some((card) => card.reviewId !== reviewId), "a new card");
});

test("Prism from the changes bar asks only for the models, which start at the chat's and are not saved; prism_review with a target reviews it after the turn without a card step, and with pickModel asks for the models", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  writeFileSync(path.join(h.root, "own-p.txt"), "changed\n");
  const cards = () => h.of("prism", "chat-1");
  const chatModel = { model: "fake-model", values: { effort: "medium", fast: "false" } };

  await h.controller.handle({ type: "prism-open", chatId: "chat-1" });
  const bar = await waitFor(() => cards().find((card) => card.state.phase === "pick" && !card.state.loading), "the models card");
  assert.ok(bar.state.phase === "pick");
  assert.deepEqual(bar.state.source, { kind: "uncommitted" });
  assert.deepEqual(bar.state.models, { reviewer: chatModel, verifier: chatModel });
  await h.controller.handle({ type: "review-model", reviewId: bar.reviewId, role: "verifier", model: "composer-2.5" });
  const picked = cards().at(-1)?.state;
  assert.deepEqual(picked?.phase === "pick" && picked.models.verifier, { model: "composer-2.5", values: {} });
  assert.equal(h.memory.get("beam.reviewModels"), undefined, "a card's pick is not saved");
  await h.controller.handle({ type: "review-dispose", reviewId: bar.reviewId });

  // A named target: nothing shows during the turn, and the review starts when it ends.
  const shown = cards().length;
  const turn = h.controller.prompt("slow", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "the turn");
  assert.match((await callTool(h, "prism_review", { target: "uncommitted" })).content[0]!.text, /when your turn ends/);
  assert.equal(cards().length, shown);
  await turn;
  const done = await waitFor(() => cards().slice(shown).find((card) => card.state.phase === "done"), "the review");
  assert.equal(cards().slice(shown).some((card) => card.state.phase === "pick"), false);
  await waitFor(() => h.calls().some((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("Prism finished reviewing")), "the report");
  await h.idle("chat-1");
  const calls = h.calls();
  const reviewer = String(calls.find((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:"))?.params?.sessionId);
  const setting = (configId: string) => calls.filter((call) => call.method === "session/set_config_option" && call.params?.sessionId === reviewer && call.params?.configId === configId).map((call) => call.params?.value);
  assert.deepEqual([setting("model"), setting("effort")], [["fake-model"], ["medium"]], "the review runs on the chat's model");

  // With pickModel, the card asks for the models of the named merge request; without a target it asks for everything.
  const before = cards().length;
  await callTool(h, "prism_review", { target: "https://gitlab.example.com/group/app/-/merge_requests/7", pickModel: true });
  const mr = await waitFor(() => cards().slice(before).find((card) => card.reviewId !== done.reviewId && card.state.phase === "pick" && !card.state.loading), "the models card of the merge request");
  assert.deepEqual(mr.state.phase === "pick" && mr.state.source, { kind: "mr", iid: 7, project: "group/app" });
  // `base` (and `head`) name a branch compare, and win over `target`.
  const compared = cards().length;
  await callTool(h, "prism_review", { base: "master", head: "feat/x", target: "uncommitted", pickModel: true });
  const branches = await waitFor(() => cards().slice(compared).find((card) => card.state.phase === "pick" && !card.state.loading && card.state.source?.kind === "compare"), "the models card of the compare");
  assert.deepEqual(branches.state.phase === "pick" && branches.state.source, { kind: "compare", base: "master", head: "feat/x" });
  await callTool(h, "prism_review", {});
  await waitFor(() => {
    const last = cards().at(-1)?.state;
    return last?.phase === "pick" && !last.loading && !last.source;
  }, "the whole pick step");
});

test("cancelling a Prism card closes it and sends the held messages at once, and a chat that works starts no review", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");
  writeFileSync(path.join(h.root, "own-p.txt"), "changed\n");
  const cards = () => h.of("prism", "chat-1");
  const slow = h.controller.prompt("slow first", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "the turn");
  await h.controller.handle({ type: "prism-open", chatId: "chat-1" });
  const { reviewId } = await waitFor(() => cards().find((card) => card.state.phase === "pick" && !card.state.loading), "the pick card");
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "uncommitted" } });
  assert.equal(cards().some((card) => card.state.phase === "running"), false, "the review waits for an idle chat");
  await slow;
  await h.idle("chat-1");

  const post = h.webview.postMessage;
  let held: Promise<void> | undefined;
  h.webview.postMessage = async (message: unknown) => {
    const sent = message as ToWebview;
    if (!held && sent.type === "prism" && sent.state.phase === "running") {
      held = (async () => {
        await h.controller.handle({ type: "prompt", chatId: "chat-1", text: "held one", attachments: [] });
        await h.controller.handle({ type: "review-dispose", reviewId });
      })();
    }
    return post(message);
  };
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "uncommitted" } });
  await held;
  await waitFor(() => h.of("user", "chat-1").some((message) => message.text === "held one"), "the held message");
  await h.idle("chat-1");
  assert.deepEqual(h.of("prism-closed", "chat-1").map((message) => message.reviewId), [reviewId]);
  assert.equal(cards().at(-1)?.state.phase, "running", "no pick step comes back");
  assert.equal(h.calls().some((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("Prism finished reviewing")), false);

  // Closing the chat drops its flow.
  await h.controller.handle({ type: "prism-open", chatId: "chat-1" });
  const next = await waitFor(() => cards().find((card) => card.reviewId !== reviewId), "a new card");
  h.controller.closeChat("chat-1");
  const shown = cards().length;
  await h.controller.handle({ type: "review-start", reviewId: next.reviewId, source: { kind: "uncommitted" } });
  assert.equal(cards().length, shown);
});

test("a merge request is listed with the GitLab token, checked out in a worktree that the agent explores, reviewed with its description, and wiped afterwards", async (t) => {
  const h = await setup(t);
  await h.ready();
  const origin = path.join(mkdtempSync(path.join(os.tmpdir(), "beam-controller-origin-")), "origin.git");
  folders.push(path.dirname(origin));
  git(path.dirname(origin), "init", "-q", "--bare", origin);
  const base = git(h.root, "rev-parse", "HEAD").trim();
  const branch = git(h.root, "branch", "--show-current").trim();
  git(h.root, "switch", "-q", "-c", "feature");
  writeFileSync(path.join(h.root, "b.txt"), "from the merge request\n");
  git(h.root, "add", ".");
  git(h.root, "commit", "-qm", "feature");
  const head = git(h.root, "rev-parse", "HEAD").trim();
  git(h.root, "push", "-q", origin, `${head}:refs/merge-requests/7/head`);
  git(h.root, "switch", "-q", branch);
  git(h.root, "branch", "-q", "-D", "feature");

  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.url} ${request.headers["private-token"]}`);
    const detail = request.url?.includes("/merge_requests/7");
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(detail ? { title: "Add b", description: "Adds the file b.", source_branch: "feature", target_branch: branch, diff_refs: { base_sha: base, head_sha: head } } : [{ iid: 7, title: "Add b", author: { username: "ana" }, source_branch: "feature", target_branch: branch, updated_at: new Date().toISOString() }]));
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/g/p.git`;
  git(h.root, "remote", "add", "origin", url);
  git(h.root, "config", `url.${origin}.insteadOf`, url);
  h.secrets.set("beam.gitlabToken", "secret-token");
  const states = () => h.of("review").map((message) => message.state);

  await h.controller.handle({ type: "review-open" });
  const reviewId = h.of("review")[0]!.reviewId;
  const listed = await waitFor(() => states().find((state) => state.phase === "pick" && state.gitlab?.requests), "the merge request list");
  assert.ok(listed.phase === "pick");
  assert.deepEqual(listed.gitlab?.requests?.map((request) => [request.iid, request.title, request.author]), [[7, "Add b", "ana"]]);
  assert.equal(listed.gitlab?.token, true);
  assert.match(seen[0] ?? "", /^\/api\/v4\/projects\/g%2Fp\/merge_requests\?state=opened.* secret-token$/);

  // Opening the tab again loads the list again, and the old list stays up until the new one comes.
  const before = states().length;
  await h.controller.handle({ type: "review-open", reviewId });
  const again = states().slice(before);
  assert.ok(again.length >= 2 && again.every((state) => state.phase === "pick" && state.gitlab?.requests?.length === 1));
  assert.equal(seen.length, 2);

  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "mr", iid: 7 } });
  const done = await waitFor(() => states().find((state) => state.phase === "done"), "the findings");
  assert.ok(done.phase === "done");
  assert.equal(done.result.subject, "Merge request !7: Add b");
  assert.equal(states().find((state) => state.phase === "running")?.phase === "running" && (states().find((state) => state.phase === "running") as { checkout: boolean }).checkout, true);

  const calls = h.calls();
  const sessions = calls.filter((call) => call.method === "session/new").map((call) => String(call.params?.cwd));
  const worktree = sessions.find((cwd) => cwd.startsWith(path.join(h.root, ".beamworktree") + path.sep));
  assert.ok(worktree, "the agent explores the worktree");
  assert.equal(sessions.filter((cwd) => cwd === worktree).length, 2, "both sessions start in it");
  const prompt = JSON.stringify(calls.find((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:"))?.params);
  assert.match(prompt, /merge request !7 \\"Add b\\"/);
  assert.match(prompt, /<description>\\nAdd b\\n\\nAdds the file b\.\\n<\/description>/);
  assert.match(prompt, /from the merge request/);
  // The user's clone is as before, and the worktree is gone.
  assert.equal(existsSync(worktree), false);
  assert.equal(git(h.root, "worktree", "list").trim().split("\n").length, 1);
  assert.equal(git(h.root, "status", "--porcelain"), "");
  assert.equal(git(h.root, "branch", "--show-current").trim(), branch);
  assert.equal(h.output.lines.join("\n").includes("secret-token"), false);

  // A merge request URL of another project is not reviewed from this origin.
  await h.controller.handle({ type: "review-open", reviewId, fresh: true });
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "mr", iid: 7, project: "other/app" } });
  const refused = await waitFor(() => states().find((state) => state.phase === "pick" && state.error), "the error");
  assert.equal(refused.phase === "pick" && refused.error, "Merge request !7 is in other/app, but no remote of this clone is.");
});

test("a branch compare lists the branches, reviews another branch in a worktree from its merge base, reviews the current branch in place with its uncommitted changes, and refuses a bad name", async (t) => {
  const h = await setup(t);
  await h.ready();
  const branch = git(h.root, "branch", "--show-current").trim();
  git(h.root, "switch", "-q", "-c", "feature");
  writeFileSync(path.join(h.root, "b.txt"), "only on the feature branch\n");
  git(h.root, "add", ".");
  git(h.root, "commit", "-qm", "feature");
  git(h.root, "switch", "-q", branch);
  writeFileSync(path.join(h.root, "c.txt"), "uncommitted on the current branch\n");
  const states = () => h.of("review").map((message) => message.state);

  await h.controller.handle({ type: "review-open" });
  const reviewId = h.of("review")[0]!.reviewId;
  const pick = await waitFor(() => states().find((state) => state.phase === "pick" && !state.loading), "the pick step");
  assert.ok(pick.phase === "pick");
  assert.equal(pick.branches?.current, branch);
  assert.deepEqual(pick.branches?.list, [branch, "feature"].sort());
  assert.equal(pick.branches?.base, ["main", "master"].includes(branch) ? branch : undefined);

  // Another branch: a worktree of its commit, the diff from the merge base, no uncommitted changes.
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "compare", base: branch, head: "feature" } });
  const done = await waitFor(() => states().find((state) => state.phase === "done"), "the findings");
  assert.ok(done.phase === "done");
  assert.equal(done.result.subject, `feature against ${branch}`);
  const prepared = states().find((state) => state.phase === "running" && state.facts);
  assert.deepEqual(prepared?.phase === "running" && prepared.facts?.[0], ["Reviewing", `feature, its commits since it left ${branch}`]);
  assert.equal((states().find((state) => state.phase === "running") as { checkout: boolean }).checkout, true);
  const calls = h.calls();
  const sessions = calls.filter((call) => call.method === "session/new").map((call) => String(call.params?.cwd));
  const worktree = sessions.find((cwd) => cwd.startsWith(path.join(h.root, ".beamworktree") + path.sep));
  assert.ok(worktree, "the agent explores the worktree");
  const prompt = JSON.stringify(calls.find((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:"))?.params);
  assert.match(prompt, new RegExp(`the branch feature against ${branch}`));
  assert.match(prompt, /only on the feature branch/);
  assert.doesNotMatch(prompt, /c\.txt/, "the uncommitted file of the current branch stays out");
  assert.equal(existsSync(worktree), false);
  assert.equal(git(h.root, "worktree", "list").trim().split("\n").length, 1);

  // No head: the current branch, reviewed in the agent root, with the uncommitted changes and no worktree.
  const seen = states().length;
  await h.controller.handle({ type: "review-open", reviewId, fresh: true });
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "compare", base: "feature" } });
  const inPlace = await waitFor(() => states().slice(seen).find((state) => state.phase === "done"), "the second findings");
  assert.ok(inPlace.phase === "done");
  assert.equal(inPlace.result.subject, `${branch} against feature, and uncommitted changes`);
  assert.equal((states().slice(seen).find((state) => state.phase === "running") as { checkout: boolean }).checkout, false);
  const second = h.calls().filter((call) => call.method === "session/prompt" && JSON.stringify(call.params).includes("What to review:")).at(-1);
  assert.match(JSON.stringify(second?.params), /c\.txt/);
  assert.equal(h.calls().filter((call) => call.method === "session/new").map((call) => String(call.params?.cwd)).at(-1), h.root);

  // A name that git would read as an option stops before any session starts.
  await h.controller.handle({ type: "review-open", reviewId, fresh: true });
  const sessionsBefore = h.calls().filter((call) => call.method === "session/new").length;
  await h.controller.handle({ type: "review-start", reviewId, source: { kind: "compare", base: "--output=x" } });
  const refused = await waitFor(() => states().find((state) => state.phase === "pick" && state.error), "the error");
  assert.equal(refused.phase === "pick" && refused.error, `"--output=x" is not a branch name.`);
  assert.equal(h.calls().filter((call) => call.method === "session/new").length, sessionsBefore);
});

test("whip steers quietly once per running job, ignores repeats, and resets when the job ends", async (t) => {
  const h = await setup(t);
  await h.ready();
  await h.warm("chat-1");

  // Whip while idle sends nothing.
  await h.controller.handle({ type: "whip", chatId: "chat-1" });
  assert.equal(promptTexts(h.calls()).length, 0);

  // First whip during a running turn silently steers it; a second whip in the same job sends nothing.
  const turn = h.controller.prompt("slow first", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 to run");
  await h.controller.handle({ type: "whip", chatId: "chat-1" });
  await h.controller.handle({ type: "whip", chatId: "chat-1" });
  assert.deepEqual(h.of("queue", "chat-1").at(-1)?.items ?? [], [], "quiet whip stays hidden from the queue bar");
  await turn;
  await waitFor(() => h.of("turn-end", "chat-1").length === 2 && h.summary("chat-1").status === "idle", "steered turn to finish");
  assert.deepEqual(promptTexts(h.calls()), ["slow first", steerPrompt(WHIP_PROMPT, ["slow first"], "steer")]);
  assert.deepEqual(h.of("user", "chat-1").map((message) => message.text), ["slow first"], "whip steer posts no user message");

  // Next job can be whipped once again.
  const turn2 = h.controller.prompt("slow second", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 second run");
  await h.controller.handle({ type: "whip", chatId: "chat-1" });
  await turn2;
  await waitFor(() => h.of("turn-end", "chat-1").length === 4 && h.summary("chat-1").status === "idle", "second steered turn");
  assert.equal(promptTexts(h.calls()).filter((text) => text.includes(WHIP_PROMPT)).length, 2);

  // Disabled beam.whip ignores whip messages.
  await h.controller.handle({ type: "set-setting", key: "whip", value: false });
  const turn3 = h.controller.prompt("slow third", [], "chat-1");
  await waitFor(() => h.summary("chat-1").status === "running", "chat-1 third run");
  await h.controller.handle({ type: "whip", chatId: "chat-1" });
  await turn3;
  assert.equal(promptTexts(h.calls()).filter((text) => text.includes(WHIP_PROMPT)).length, 2);
});
