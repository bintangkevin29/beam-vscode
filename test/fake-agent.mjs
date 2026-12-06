#!/usr/bin/env node
// A stand-in for the Cursor CLI in tests. It answers the ACP requests that beam sends, without network or model.
// `--version` prints FAKE_AGENT_VERSION. `--hang <method>` never answers that method. FAKE_AGENT_LOG names a file that gets one JSON line for each message that the fake receives.
// One process holds several sessions and runs their prompts at the same time. The mode belongs to a session, the model and its parameters to the process, as in the CLI.
// FAKE_AGENT_STORE names a file that several fake processes share, like the CLI's storage: a session with a prompt, and its title, show in `session/list` of every process. Without it, a process lists only its own sessions.
// A prompt that contains "crash" exits with code 3. "slow" holds the turn for FAKE_AGENT_SLOW_MS (600) milliseconds, and `session/cancel` ends it with `cancelled`.
// "permission" asks the client for permission and waits for the answer. "ask question" (with "multi" or "malformed") sends `cursor/ask_question` and reports the outcome in its reply. "subagent" runs one subagent. "model slugs that the" (the plan models note) lists the allowed Task models. "name me" sends a title with `session_info_update` ("Goal Fake" when the prompt starts with `/goal`). "write /abs/path word" writes a file with edit tool calls, after FAKE_AGENT_WRITE_MS (50); with "parallel", all edit tool calls start before the first write. "delay <ms>" waits before the tool calls. `session/load` replays a user message ("/goal replayed message" for a session ID with "skills"), three completed edit tool calls with `diff` entries (a modify, a created file and a delete) and a reply; a session ID with "todos" also replays three `Update TODOs` tool calls.
// `mcp enable <name>` appends the name and the folder to FAKE_MCP_LOG and exits (1 with FAKE_MCP_FAIL). Any other `mcp` command (`mcp list`) prints nothing and exits.
// A prompt of beam's review (it holds an example `{"findings": [` or `{"verdicts": [`) gets a json block: one high finding, or a confirmed verdict for every finding ID in the prompt.
// "exhausted <n>" fails the first n prompts that contain "exhausted" with `RetriableError: [resource_exhausted]` (per process), then answers; "exhausted-tool <n>" runs an edit tool call first. "create plan" sends `cursor/create_plan` and reports the outcome in its reply.
// "todos" sends four `cursor/update_todos` notifications like the CLI: a full list, then three merges that complete each item in turn.
// "updates" sends `plan`, `usage_update` and, when `initialize` advertised `session.notices` and `session.compaction`, `notice` and `compaction_*` updates.
// After `session/new` it sends `available_commands_update` with three commands, one of them `copy-request-id`, which beam must not offer.
// With `clientCapabilities._meta.parameterizedModelPicker` in `initialize`, `model` lists plain names and the selected model adds `effort` and `fast` options, like the CLI. Without it, the old flat list.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log(process.env.FAKE_AGENT_VERSION ?? "2026.10.22-fake");
  process.exit(0);
}
if (args.includes("--list-models")) {
  // The legacy IDs of `agent --list-models`, each with its client name, as the real CLI prints them.
  console.log("Available models\n");
  for (const id of ["fake-model-low", "fake-model-medium", "fake-model-high", "fake-model-high-fast", "composer-2.5", "composer-2.5-fast"]) console.log(`${id} - Fake`);
  process.exit(0);
}
if (args[0] === "mcp" && args[1] === "enable") {
  // `agent mcp enable <name>`: the test reads FAKE_MCP_LOG to see which server was approved, and in which folder.
  if (process.env.FAKE_MCP_LOG) appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify({ name: args[2], cwd: process.cwd() })}\n`);
  process.exit(process.env.FAKE_MCP_FAIL ? 1 : 0);
}
if (args[0] === "mcp") process.exit(0);
if (args[0] === "status" && args.includes("--format") && args.includes("json")) {
  const file = process.env.FAKE_AGENT_ACCOUNT_FILE;
  if (file && existsSync(file)) console.log(readFileSync(file, "utf8"));
  else console.log(JSON.stringify({ status: "unauthenticated", isAuthenticated: false }));
  process.exit(0);
}
if (args[0] === "logout") {
  const file = process.env.FAKE_AGENT_ACCOUNT_FILE;
  if (file && existsSync(file)) writeFileSync(file, JSON.stringify({ status: "unauthenticated", isAuthenticated: false }));
  process.exit(0);
}
const hang = args.includes("--hang") ? args[args.indexOf("--hang") + 1] : undefined;
const slowMs = Number(process.env.FAKE_AGENT_SLOW_MS ?? 600);

const MODES = [["agent", "Agent"], ["plan", "Plan"], ["ask", "Ask"]];
const LEGACY_MODELS = [["fake-model", "Fake"], ["composer-2.5[fast=true]", "Composer 2.5 Fast"]];
const MODELS = [["fake-model", "Fake"], ["composer-2.5", "Composer 2.5"]];
const FAST = { name: "Fast", category: "model_config", values: ["false", "true"], default: "false" };
const PARAMS = {
  "fake-model": { effort: { name: "Effort", category: "thought_level", values: ["low", "medium", "high"], default: "medium" }, fast: FAST },
  "composer-2.5": { fast: FAST },
};

const COMMANDS = [
  { name: "copy-request-id", description: "Copy the last request ID to clipboard" },
  { name: "split-to-prs", description: "Split current work into small reviewable PRs" },
  { name: "goal", description: "" },
];

let exhaustedLeft;
let parameterized = false;
let sessionCapabilities = {};
const shared = { model: process.env.FAKE_AGENT_MODEL ?? "fake-model", params: {} };
const modes = new Map();
const prompted = new Set();
const titles = new Map();
let nextSession = 1;
let nextRequest = 1;
const pending = new Map();
const cancels = new Map();

/** Writes a stored session line, for the processes that share FAKE_AGENT_STORE. */
const store = (fields) => {
  if (process.env.FAKE_AGENT_STORE) appendFileSync(process.env.FAKE_AGENT_STORE, JSON.stringify(fields) + "\n");
};
/** The sessions that `session/list` shows: the shared store, or else this process's own. */
function storedSessions() {
  if (!process.env.FAKE_AGENT_STORE) return [...prompted].map((sessionId) => ({ sessionId, title: titles.get(sessionId) ?? null }));
  const found = new Map();
  if (existsSync(process.env.FAKE_AGENT_STORE)) {
    for (const line of readFileSync(process.env.FAKE_AGENT_STORE, "utf8").split("\n").filter(Boolean)) {
      const { sessionId, title } = JSON.parse(line);
      found.set(sessionId, title ?? found.get(sessionId) ?? null);
    }
  }
  return [...found].map(([sessionId, title]) => ({ sessionId, title }));
}

const defaults = (model) => Object.fromEntries(Object.entries(PARAMS[model] ?? {}).map(([id, spec]) => [id, spec.default]));
shared.params = defaults(shared.model);

const select = (id, name, category, currentValue, values) => ({
  id,
  name,
  ...(category ? { category } : {}),
  type: "select",
  currentValue,
  options: values.map(([value, label]) => ({ value, name: label })),
});

function configOptions(sessionId) {
  const options = [select("mode", "Mode", parameterized ? "mode" : undefined, modes.get(sessionId) ?? "agent", MODES)];
  if (!parameterized) return [...options, select("model", "Model", undefined, shared.model, LEGACY_MODELS)];
  options.push(select("model", "Model", "model", shared.model, MODELS));
  for (const [id, spec] of Object.entries(PARAMS[shared.model] ?? {})) {
    options.push(select(id, spec.name, spec.category, shared.params[id], spec.values.map((value) => [value, value])));
  }
  return options;
}

const invalid = (message) => Object.assign(new Error(message), { code: -32602 });
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = (sessionId, fields) => send({ method: "session/update", params: { sessionId, update: fields } });
const text = (sessionUpdate, value) => ({ sessionUpdate, content: { type: "text", text: value } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A request from the fake to the client; resolves with the client's response. */
function ask(method, params) {
  const id = `fake-${nextRequest++}`;
  send({ id, method, params });
  return new Promise((resolve) => pending.set(id, resolve));
}

/** Waits for `ms`, or until `session/cancel` for the session. Returns true when cancelled. */
function hold(sessionId, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cancels.delete(sessionId);
      resolve(false);
    }, ms);
    cancels.set(sessionId, () => {
      clearTimeout(timer);
      cancels.delete(sessionId);
      resolve(true);
    });
  });
}

function setConfigOption({ sessionId, configId, value }) {
  if (configId === "mode") {
    if (!MODES.some(([mode]) => mode === value)) throw invalid(`Invalid mode ID: ${value}. Valid modes: agent, plan, ask`);
    modes.set(sessionId, value);
    update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: value });
  } else if (configId === "model") {
    if (!(parameterized ? MODELS : LEGACY_MODELS).some(([model]) => model === value)) throw invalid(`Invalid model value: ${value}`);
    shared.model = value;
    shared.params = defaults(value);
  } else if (parameterized && PARAMS[shared.model]?.[configId]) {
    if (!PARAMS[shared.model][configId].values.includes(value)) throw invalid(`Invalid ${configId} value: ${value}`);
    shared.params[configId] = value;
  } else {
    throw invalid(`Unknown config option: ${configId}`);
  }
  return { configOptions: configOptions(sessionId) };
}

async function runSubagent(sessionId, task) {
  const taskCall = `fake-task-${nextRequest++}`;
  const subagent = `fake-sub-${nextRequest++}`;
  update(sessionId, { sessionUpdate: "tool_call", toolCallId: taskCall, title: `Task: ${task}`, kind: "other", status: "pending", rawInput: { prompt: task } });
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: taskCall, status: "in_progress" });
  const meta = { cursor: { toolCallId: taskCall, agentId: subagent, model: "fake-model" } };
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "subagent_spawned", subagentSessionId: subagent, name: "generalPurpose", task, capabilities: {}, _meta: meta } } });
  await sleep(40);
  update(subagent, text("agent_message_chunk", "Looking around. "));
  update(subagent, { sessionUpdate: "tool_call", toolCallId: "sub-read", title: "Read /fake/notes.txt (1 - 1)", kind: "read", status: "pending", locations: [{ path: "/fake/notes.txt" }], rawInput: { path: "/fake/notes.txt" } });
  update(subagent, { sessionUpdate: "tool_call_update", toolCallId: "sub-read", status: "completed" });
  update(subagent, text("agent_message_chunk", "The "));
  update(subagent, text("agent_message_chunk", "answer is 4"));
  await sleep(40);
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "subagent_state_update", subagentSessionId: subagent, state: "completed", _meta: meta } } });
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: taskCall, status: "completed", rawOutput: { durationMs: 80, isBackground: false } });
}

async function prompt({ sessionId, prompt: blocks }) {
  // beam's ask note (`ASK_NOTE` in `src/chats.ts`) goes after every message; the replies echo the message without it.
  const input = blocks.map((block) => block.text ?? "").join("").replace(/\n\nTo ask the user anything, .*? then end your turn\./, "");
  prompted.add(sessionId);
  store({ sessionId });
  // beam's review prompts (`src/code-review.ts`) end with an example of the block that they ask for. The reviewer finds one high problem in the file `a.ts`, the verifier confirms every finding it was given. The prompts hold words such as "crash", so this comes first.
  if (input.includes('{"findings": [')) {
    update(sessionId, text("agent_message_chunk", 'Read the diff.\n```json\n{"findings": [{"file": "a.ts", "start_line": 2, "end_line": 3, "severity": "high", "kind": "defect", "title": "Reviewed wrong", "detail": "It breaks.", "confidence": 0.9}]}\n```'));
    return { stopReason: "end_turn" };
  }
  if (input.includes('{"verdicts": [')) {
    const ids = [...input.matchAll(/"id": "(F\d+)"/g)].map((match) => match[1]);
    update(sessionId, text("agent_message_chunk", `\`\`\`json\n${JSON.stringify({ verdicts: ids.map((id) => ({ id, verdict: "confirmed", reason: "Line 2 shows it.", duplicate_of: null })) })}\n\`\`\``));
    return { stopReason: "end_turn" };
  }
  // The note of `steerPrompt` after a failed turn repeats the message that crashed.
  if (input.replace(/^\[Your last turn failed[\s\S]*?\n\[End of the note\.\]\n\n/, "").includes("crash")) {
    update(sessionId, text("agent_message_chunk", "about to crash"));
    setTimeout(() => process.exit(3), 50);
    return undefined;
  }
  const exhausted = /exhausted(-tool)? (\d+)/.exec(input);
  if (exhausted) {
    exhaustedLeft ??= Number(exhausted[2]);
    if (exhaustedLeft > 0) {
      exhaustedLeft -= 1;
      if (exhausted[1]) update(sessionId, { sessionUpdate: "tool_call", toolCallId: `fake-exhausted-${nextRequest++}`, title: "Read File", kind: "read", status: "completed", rawInput: {} });
      throw Object.assign(new Error("RetriableError: [resource_exhausted] Error"), { code: -32603 });
    }
  }
  if (input.includes("name me") && !titles.has(sessionId)) {
    // Like the CLI, a prompt that starts with a skill gets a title made of the skill's name.
    const title = input.startsWith("/goal") ? "Goal Fake" : "Fake chat title";
    titles.set(sessionId, title);
    store({ sessionId, title });
    update(sessionId, { sessionUpdate: "session_info_update", title });
  }
  if (input.includes("todos")) {
    const todo = (id, content, status) => ({ id, content, status });
    const notify = (todos, merge) => send({ method: "cursor/update_todos", params: { toolCallId: `fake-todos-${nextRequest++}`, todos, merge } });
    notify([todo("1", "First", "in_progress"), todo("2", "Second", "pending"), todo("3", "Third", "pending")], false);
    await sleep(20);
    notify([todo("1", "First", "completed"), todo("2", "Second", "in_progress")], true);
    await sleep(20);
    notify([todo("2", "Second", "completed"), todo("3", "Third", "in_progress")], true);
    await sleep(20);
    notify([todo("3", "Third", "completed")], true);
  }
  // "updates" sends the stable updates that the CLI is not known to send. `notice` and `compaction_*` only when `initialize` advertised them, as the ACP schema demands.
  if (input.includes("updates")) {
    update(sessionId, { sessionUpdate: "plan", entries: [{ content: "Read", priority: "high", status: "completed" }, { content: "Write", priority: "medium", status: "in_progress" }] });
    update(sessionId, { sessionUpdate: "usage_update", used: 1200, size: 200000 });
    if (sessionCapabilities.notices) update(sessionId, { sessionUpdate: "notice", severity: "warning", title: "Model switched" });
    if (sessionCapabilities.compaction) {
      update(sessionId, { sessionUpdate: "compaction_update", compactionId: "c1", status: "in_progress" });
      update(sessionId, { sessionUpdate: "compaction_summary_chunk", compactionId: "c1", content: { type: "text", text: "summary" } });
      update(sessionId, { sessionUpdate: "compaction_update", compactionId: "c1", status: "completed" });
    }
  }
  if (input.includes("subagent")) await runSubagent(sessionId, "count the files");
  // "model slugs that the" is the plan models note (`PLAN_MODELS_NOTE`): the reply lists the Task tool's allowed models, as the agent's own instructions do.
  if (input.includes("model slugs that the")) update(sessionId, text("agent_message_chunk", "- `other-model-high`\n- `fake-model-low`\n"));
  const delay = /\bdelay (\d+)/.exec(input);
  if (delay) await sleep(Number(delay[1]));
  // "write /abs/path word" edits a file, with the tool call updates of the CLI: the path arrives before the write.
  const writes = [...input.matchAll(/\bwrite (\/\S+) (\S+)/g)].map(([, file, content]) => ({ id: `fake-edit-${nextRequest++}`, file, content }));
  const announce = ({ id, file }) => {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: id, title: "Edit File", kind: "edit", status: "pending", rawInput: {} });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: id, title: `Edit \`${file}\``, locations: [{ path: file }], rawInput: { path: file } });
  };
  // "parallel" announces every edit before the first write, as the CLI does for the parallel tool calls of one step.
  if (input.includes("parallel")) writes.forEach(announce);
  for (const write of writes) {
    if (!input.includes("parallel")) announce(write);
    await sleep(Number(process.env.FAKE_AGENT_WRITE_MS ?? 50));
    writeFileSync(write.file, `${write.content}\n`);
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: write.id, status: "completed" });
  }
  // "ask question" sends `cursor/ask_question` with one single-choice question. "multi" adds a multiple-choice one, and "malformed" sends a question without options, which the client cannot show.
  if (input.includes("ask question")) {
    const questions = input.includes("malformed")
      ? [{ id: "q1", prompt: "Pick one?", options: [], allowMultiple: false }]
      : [
          { id: "q1", prompt: "Which color?", options: [{ id: "red", label: "Red" }, { id: "blue", label: "Blue" }], allowMultiple: false },
          ...(input.includes("multi") ? [{ id: "q2", prompt: "Which fruits?", options: [{ id: "apple", label: "Apple" }, { id: "pear", label: "Pear" }, { id: "plum", label: "Plum" }], allowMultiple: true }] : []),
        ];
    const response = await ask("cursor/ask_question", { toolCallId: `fake-ask-${nextRequest++}`, title: "Need input", questions });
    const outcome = response?.outcome;
    const said = response?.error ? `error ${response.error.code}` : outcome?.outcome === "answered" ? `answered ${outcome.answers.map((answer) => `${answer.questionId}=${answer.selectedOptionIds.join("+")}`).join(",")}` : outcome?.outcome ?? "none";
    update(sessionId, text("agent_message_chunk", `question: ${said}`));
    return { stopReason: "end_turn" };
  }
  // "create plan" sends `cursor/create_plan` and reports the outcome in its reply.
  if (input.includes("create plan")) {
    const response = await ask("cursor/create_plan", { toolCallId: `fake-plan-${nextRequest++}`, name: "Fake plan", overview: "Do the thing", plan: "# Fake plan\n\n- step one", todos: [{ id: "1", content: "step one", status: "pending" }], isProject: false, phases: [] });
    const outcome = response?.outcome;
    update(sessionId, text("agent_message_chunk", `plan: ${response?.error ? `error ${response.error.code}` : outcome?.outcome ?? "none"}`));
    return { stopReason: "end_turn" };
  }
  if (input.includes("permission")) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: `fake-delete-${nextRequest++}`, title: "Delete File", kind: "delete", status: "pending", rawInput: {} });
    const response = await ask("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "fake-delete", title: "Delete `/fake/doomed.txt`", kind: "edit", status: "pending" },
      options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" }],
    });
    update(sessionId, text("agent_message_chunk", `permission: ${response?.outcome?.optionId ?? response?.outcome?.outcome ?? "none"}`));
    return { stopReason: "end_turn" };
  }
  if (input.includes("slow")) {
    update(sessionId, text("agent_thought_chunk", "thinking slowly"));
    if (await hold(sessionId, slowMs)) {
      update(sessionId, text("agent_message_chunk", "stopped early"));
      return { stopReason: "cancelled" };
    }
  }
  update(sessionId, text("agent_message_chunk", `fake reply: ${input}`));
  return { stopReason: "end_turn" };
}

function answer(method, params) {
  switch (method) {
    case "initialize":
      parameterized = Boolean(params?.clientCapabilities?._meta?.parameterizedModelPicker);
      sessionCapabilities = params?.clientCapabilities?.session ?? {};
      return { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] };
    case "session/new": {
      const sessionId = `fake-${process.pid}-${nextSession++}`;
      modes.set(sessionId, "agent");
      // Like the CLI, the list comes after the answer of `session/new`.
      setTimeout(() => update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: COMMANDS }), 10);
      return { sessionId, configOptions: configOptions(sessionId) };
    }
    case "session/load":
      update(params.sessionId, text("user_message_chunk", params.sessionId.includes("skills") ? "/goal replayed message" : "replayed message"));
      // The completed update of a replayed edit has a `diff` entry: the whole text before and after, a created file as `-- /dev/null` and a `++ b/<path>` header line, a delete as the path and no text.
      for (const [id, kind, path, oldText, newText] of [
        ["replay-1-1", "edit", "/fake/replayed.txt", "one\ntwo\n", "one\nTWO\n"],
        ["replay-1-2", "edit", "/fake/created.txt", "-- /dev/null", "++ b//fake/created.txt\nfresh\n"],
        ["replay-1-3", "delete", "/fake/doomed.txt", "/fake/doomed.txt", ""],
      ]) {
        update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: id, title: `${kind === "delete" ? "Delete" : "Edit"} \`${path}\``, kind, status: "pending", locations: [{ path }], rawInput: { path } });
        update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "diff", path, oldText, newText }] });
      }
      // A session whose ID has "todos" also replays what the CLI replays of the to-do list: only `Update TODOs` tool calls (no `cursor/update_todos`), a full list first and then merges, with `TODO_STATUS_*` statuses.
      if (params.sessionId.includes("todos")) {
        const todo = (id, content, status) => ({ id, content, status: `TODO_STATUS_${status}`, createdAt: "1", updatedAt: "1", dependencies: [] });
        [
          [todo("1", "First", "IN_PROGRESS"), todo("2", "Second", "PENDING")],
          [todo("1", "First", "COMPLETED"), todo("2", "Second", "IN_PROGRESS")],
          [todo("2", "Second", "COMPLETED")],
        ].forEach((todos, index) => {
          const id = `replay-0-${index * 3 + 2}`;
          update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: id, title: "Update TODOs", kind: "other", status: "pending", rawInput: { _toolName: "updateTodos" } });
          update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId: id, title: `Update TODOs: ${todos.map((item) => item.content).join(", ")}`, status: "completed", rawInput: { _toolName: "updateTodos", todos } });
        });
      }
      update(params.sessionId, text("agent_message_chunk", "replayed reply"));
      return { configOptions: configOptions(params.sessionId) };
    case "session/list":
      return { sessions: storedSessions().map(({ sessionId, title }) => ({ sessionId, cwd: params?.cwd ?? "", title, updatedAt: new Date().toISOString() })) };
    case "session/set_config_option":
      return setConfigOption(params);
    case "cursor/list_available_models":
      // The parameters of every model, as the agent extension method reports them: in parameterized mode a session lists only its own model's.
      return {
        models: (parameterized ? MODELS : LEGACY_MODELS).map(([value, name]) => ({
          value,
          name,
          configOptions: Object.entries(PARAMS[value] ?? {}).map(([id, spec]) => select(id, spec.name, spec.category, spec.values[0], spec.values.map((option) => [option, option]))),
        })),
      };
    case "session/prompt":
      return prompt(params);
  }
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (process.env.FAKE_AGENT_LOG) appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ pid: process.pid, method: message.method, params: message.params }) + "\n");
  if (message.method === undefined) {
    // The client's answer to a request of the fake.
    pending.get(message.id)?.(message.result ?? (message.error ? { error: message.error } : undefined));
    pending.delete(message.id);
    return;
  }
  if (message.method === "session/cancel") return cancels.get(message.params?.sessionId)?.();
  if (message.id === undefined || message.method === hang) return;
  Promise.resolve()
    .then(() => answer(message.method, message.params))
    .then(
      (result) => {
        if (result !== undefined) send({ id: message.id, result });
      },
      (error) => send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } }),
    );
});
