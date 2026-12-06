import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import type * as acp from "@agentclientprotocol/sdk";
import { AgentProcess, type AgentEvent } from "../src/acp/agent";
import { startAskServer } from "../src/ask-server";
import { promptBlocks, splitReplayedPrompt } from "../src/context";
import { Snapshot, TurnReview } from "../src/review";
import { resolveAgentRoot } from "../src/root";
import { createdFiles, mergeToolCall } from "../src/tools";
import { configDir as cliConfigDir, readUsage, storePath } from "../src/usage";
import { PROBLEMS_URI, type Attachment, type ToolInfo } from "../src/protocol";

const MONOREPO = path.resolve(process.env.BEAM_TEST_MONOREPO ?? path.resolve(process.cwd(), "../monorepo"));
const APP = path.join(MONOREPO, process.env.BEAM_TEST_APP ?? "apps/web");
const OUTPUT_DIR = path.resolve(process.cwd(), "probe-output");
const SQL_WASM = path.resolve(process.cwd(), "node_modules/sql.js/dist/sql-wasm.wasm");
const PROMPT_TIMEOUT_MS = 240_000;

type PermissionPolicy = (request: acp.RequestPermissionRequest) => "allow" | "reject";

interface Scenario {
  name: string;
  cwd: string;
  prompt: string;
  policy: PermissionPolicy;
  mode?: string;
  /** Cancels the turn this many milliseconds after the first `subagent_spawned`. */
  cancelAfterSpawnMs?: number;
}

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry");
const model = process.argv.find((arg) => arg.startsWith("--model="))?.slice("--model=".length);
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length).split(",");
/** For `--only=concurrent`: runs only these parts, for example `--parts=model-change,cancel`. The parts are modes, alone, pair, model-change, cancel and permissions. The model check and the setup always run. */
const parts = process.argv.find((arg) => arg.startsWith("--parts="))?.slice("--parts=".length).split(",");
/** For `--only=effort`: the model name (a plain name such as `gpt-5.4-nano`) and the value of its `thought_level` option. Without a value, the lowest one is used, `none` if it exists. */
const effortModel = process.argv.find((arg) => arg.startsWith("--effort-model="))?.slice("--effort-model=".length);
const effortValue = process.argv.find((arg) => arg.startsWith("--effort-value="))?.slice("--effort-value=".length);
const PARAMETERIZED_CAPABILITIES = { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { subagents: true, parameterizedModelPicker: true } };
/** Prints the summary of a saved log again, without a prompt: `--summarize-log=subagent`. */
const summarizeLog = process.argv.find((arg) => arg.startsWith("--summarize-log="))?.slice("--summarize-log=".length);

mkdirSync(OUTPUT_DIR, { recursive: true });

console.log("== Root resolution (no agent call) ==");
console.log("workspace [app]             ->", resolveAgentRoot({ workspaceFolders: [APP] }));
console.log("workspace [app, packages]   ->", resolveAgentRoot({ workspaceFolders: [APP, path.join(MONOREPO, "packages")] }));
console.log("setting '../..' from app    ->", resolveAgentRoot({ setting: "../..", workspaceFolders: [APP] }));

const events: Array<{ scenario: string; event: unknown }> = [];
let currentScenario = "setup";
const pendingPermissions: Array<{ scenario: string; request: acp.RequestPermissionRequest; decision: string }> = [];
let currentPolicy: PermissionPolicy = () => "reject";
let watchEdits: ((notification: acp.SessionNotification) => void) | undefined;
/** Sees every logged event with its timestamp `t` (milliseconds since the epoch). */
let tap: ((event: Record<string, any>) => void) | undefined;

type LogEvent = AgentEvent | { kind: "permission"; request: acp.RequestPermissionRequest; decision: string } | { kind: "marker"; label: string };

function log(event: LogEvent) {
  const stamped = { ...event, t: Date.now() };
  events.push({ scenario: currentScenario, event: stamped });
  appendFileSync(path.join(OUTPUT_DIR, `${currentScenario}.jsonl`), JSON.stringify(stamped) + "\n");
  if (event.kind === "update") watchEdits?.(event.notification);
  tap?.(stamped);
}

if (summarizeLog) {
  const saved = readFileSync(path.join(OUTPUT_DIR, `${summarizeLog}.jsonl`), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
  for (const event of saved) events.push({ scenario: summarizeLog, event });
  const main = saved.find((event) => event.kind === "update")?.notification.sessionId as string | undefined;
  console.log(`\n== Summary of the saved log ${summarizeLog}.jsonl (main session ${main}) ==`);
  if (main) summarize(summarizeLog, main);
  process.exit(0);
}

if (only?.includes("usage-read")) {
  await probeUsageRead();
  process.exit(0);
}

const agent = await AgentProcess.start({
  agentPath: "agent",
  clientCapabilities: {
    fs: { readTextFile: true, writeTextFile: true },
    terminal: true,
    _meta: { subagents: true, parameterizedModelPicker: true },
  },
  onEvent: log,
  requestPermission: async (request) => {
    const decision = currentPolicy(request);
    pendingPermissions.push({ scenario: currentScenario, request, decision });
    log({ kind: "permission", request, decision });
    const wanted = decision === "allow" ? "allow_once" : "reject_once";
    const option = request.options.find((candidate) => candidate.kind === wanted) ?? request.options[0];
    if (!option) return { outcome: { outcome: "cancelled" } };
    return { outcome: { outcome: "selected", optionId: option.optionId } };
  },
  extensionRequest: (method) => (method === "cursor/create_plan" ? Promise.resolve({ outcome: { outcome: "accepted" } }) : undefined),
});

console.log("\n== initialize ==");
console.log(JSON.stringify(agent.initializeResponse?.authMethods), "| loadSession:", agent.initializeResponse?.agentCapabilities?.loadSession);

if (dryRun) {
  const session = await agent.newSession(MONOREPO);
  console.log("\n== session/new configOptions (parameterized model picker: the model option lists plain names, and the selected model adds one option per parameter) ==");
  printOptions("configOptions", session.configOptions as any[]);
  console.log(`  model values: ${optionValues(session.configOptions as any[], "model").join(", ")}`);
  const listed = await agent.listSessions(MONOREPO);
  console.log("\n== session/list (cwd monorepo) ==");
  console.log(`${listed.length} sessions, ${listed.filter((info) => info.title).length} with a title`);
  agent.dispose();
  process.exit(0);
}

const scratch = mkdtempSync(path.join(os.tmpdir(), "beam-scratch-"));
writeFileSync(path.join(scratch, "README.md"), "# scratch\n");
writeFileSync(path.join(scratch, "a.txt"), "a\n");
writeFileSync(path.join(scratch, "b.txt"), "b\n");
execFileSync("git", ["init", "-q"], { cwd: scratch });

const rulesScratch = mkdtempSync(path.join(os.tmpdir(), "beam-rules-"));
execFileSync("git", ["init", "-q"], { cwd: rulesScratch });
writeFileSync(path.join(rulesScratch, "AGENTS.md"), "# Probe\n\nIf anyone asks for the AGENTS codeword, answer `TANGERINE-7`.\n");
mkdirSync(path.join(rulesScratch, ".cursor/rules"), { recursive: true });
writeFileSync(
  path.join(rulesScratch, ".cursor/rules/probe.mdc"),
  "---\ndescription: probe\nalwaysApply: true\n---\n\nIf anyone asks for the rules codeword, answer `OBSIDIAN-3`.\n",
);

const reviewScratch = mkdtempSync(path.join(os.tmpdir(), "beam-review-"));
const reviewOriginals: Record<string, string> = { "notes.txt": "alpha\nbeta\ngamma\n", "old.txt": "remove me\n", ".gitignore": "local.env\n" };
for (const [name, text] of Object.entries(reviewOriginals)) writeFileSync(path.join(reviewScratch, name), text);
execFileSync("git", ["init", "-q"], { cwd: reviewScratch });
execFileSync("git", ["-c", "user.email=probe@beam", "-c", "user.name=probe", "add", "."], { cwd: reviewScratch });
execFileSync("git", ["-c", "user.email=probe@beam", "-c", "user.name=probe", "commit", "-qm", "init"], { cwd: reviewScratch });
reviewOriginals["local.env"] = "KEY=1\n";
writeFileSync(path.join(reviewScratch, "local.env"), reviewOriginals["local.env"]);

const readOnlyShell = /^`?(pwd|ls)\b/;
const scenarios: Scenario[] = [
  {
    name: "root-scope",
    cwd: MONOREPO,
    prompt:
      "Probe for a tooling test, keep it short. 1) Run exactly one shell command: `pwd`. " +
      "2) Using your file-listing tool (not the shell), list only the top-level folder names of your workspace root. " +
      "3) Say which AGENTS.md file paths, if any, were provided to you as instructions. Do not edit anything.",
    policy: (request) =>
      request.toolCall.kind === "execute" && !readOnlyShell.test(request.toolCall.title ?? "") ? "reject" : request.toolCall.kind === "edit" || request.toolCall.kind === "delete" ? "reject" : "allow",
  },
  {
    name: "edit-and-shell",
    cwd: scratch,
    prompt:
      "Probe for a tooling test. Create a file named hello.txt in the workspace root containing exactly `hello from beam`. " +
      "Then run `cat hello.txt` in the shell. Do nothing else and reply with one short sentence.",
    policy: () => "allow",
  },
  {
    name: "subagent",
    cwd: scratch,
    prompt:
      "Probe for a tooling test. Launch exactly one subagent (Task tool) whose only job is to count the files in the workspace root, " +
      "excluding the .git folder. Wait for it, then reply with just the number.",
    policy: () => "allow",
  },
  {
    name: "subagent-parallel",
    cwd: scratch,
    prompt:
      "Probe for a tooling test. Use two subagents in parallel (two Task tool calls in the same step): one counts the files in the workspace root, " +
      "excluding the .git folder, and the other reads README.md and returns its first line. Wait for both, then reply with the number and the first line, nothing else.",
    policy: () => "allow",
  },
  {
    name: "subagent-cancel",
    cwd: scratch,
    cancelAfterSpawnMs: 2500,
    prompt:
      "Probe for a tooling test. Launch exactly one subagent (Task tool) whose only job is to write the whole numbers from 1 to 400, one per line, as its final answer, using no tools. " +
      "Wait for it, then reply with the last number.",
    policy: () => "allow",
  },
  {
    name: "rules",
    cwd: rulesScratch,
    prompt:
      "Probe for a tooling test. Do not use any tools. Tell me the AGENTS codeword and the rules codeword " +
      "if your instructions contain them; say `unknown` for any you don't have.",
    policy: () => "reject",
  },
  {
    name: "plan",
    cwd: scratch,
    mode: "plan",
    prompt: "Probe for a tooling test. Plan adding a Usage section to README.md. Keep the plan short, with at most two to-dos.",
    policy: () => "reject",
  },
  {
    name: "todos",
    cwd: scratch,
    prompt:
      "Probe for a tooling test. Use your to-do list tool to write a list of three to-dos: 1) run `ls` in the shell, 2) create c.txt containing `c`, 3) reply with the number of files. " +
      "Mark each to-do in progress when you start it and completed when it is done, updating the list after each one. Keep every reply short.",
    policy: () => "allow",
  },
  {
    name: "history",
    cwd: scratch,
    prompt: "Probe for a tooling test. Run `ls` in the shell, then reply with exactly: beam-history",
    policy: () => "allow",
  },
  {
    name: "edit-review",
    cwd: reviewScratch,
    prompt:
      "Probe for a tooling test. Use your file tools, not the shell, and do these steps in order. " +
      "1) In notes.txt, replace the line `beta` with `BETA`. 2) In local.env, replace `KEY=1` with `KEY=2`. " +
      "3) Create new.txt containing exactly `new file`. 4) Delete old.txt with your file deletion tool. Then reply with one short sentence.",
    policy: () => "allow",
  },
];

for (const scenario of scenarios) {
  if (only && !only.includes(scenario.name)) continue;
  currentScenario = scenario.name;
  currentPolicy = scenario.policy;
  writeFileSync(path.join(OUTPUT_DIR, `${scenario.name}.jsonl`), "");

  console.log(`\n== Scenario: ${scenario.name} (cwd ${scenario.cwd}) ==`);
  const session = await agent.newSession(scenario.cwd);
  if (model) await selectModel(agent, session, model);
  if (scenario.mode) await agent.setConfigOption(session.sessionId, "mode", scenario.mode);

  const review = scenario.name === "edit-review" ? await startReview(session.sessionId, scenario.cwd) : undefined;
  const started = Date.now();
  const timeout = setTimeout(() => void agent.cancel(session.sessionId), PROMPT_TIMEOUT_MS);
  let cancelTimer: NodeJS.Timeout | undefined;
  if (scenario.cancelAfterSpawnMs !== undefined) {
    const delay = scenario.cancelAfterSpawnMs;
    tap = (event) => {
      if (event.kind !== "raw-update" || event.notification.update.sessionUpdate !== "subagent_spawned" || cancelTimer) return;
      cancelTimer = setTimeout(() => {
        log({ kind: "marker", label: "cancel-sent" });
        void agent.cancel(session.sessionId);
      }, delay);
    };
  }
  log({ kind: "marker", label: "prompt-sent" });
  const response = await agent.prompt(session.sessionId, [{ type: "text", text: scenario.prompt }]);
  log({ kind: "marker", label: `prompt-done stopReason=${response.stopReason}` });
  clearTimeout(timeout);
  clearTimeout(cancelTimer);
  tap = undefined;
  console.log(`stopReason=${response.stopReason} in ${Math.round((Date.now() - started) / 1000)}s${scenario.cancelAfterSpawnMs !== undefined ? ` (cancel sent ${scenario.cancelAfterSpawnMs} ms after subagent_spawned: ${cancelTimer ? "yes" : "no subagent_spawned seen"})` : ""}`);
  summarize(scenario.name, session.sessionId);
  if (review) await finishReview(review);

  if (scenario.name === "edit-and-shell") {
    const file = path.join(scratch, "hello.txt");
    console.log("hello.txt on disk:", existsSync(file) ? JSON.stringify(readFileSync(file, "utf8")) : "missing");
  }
  if (scenario.name === "history") await probeHistory(session.sessionId, scenario.cwd);
}
if (!only || only.includes("context")) await probeContext();
if (only?.includes("concurrent")) await probeConcurrent();
if (only?.includes("parameterized")) await probeParameterized();
if (only?.includes("effort")) await probeEffort();
if (only?.includes("usage")) await probeUsage();
if (only?.includes("isolation")) await probeIsolation();
if (only?.includes("ask-question")) await probeAskQuestion();
if (only?.includes("ask-tool")) await probeAskTool();
if (only?.includes("todos-load")) await probeTodosLoad();
if (only?.includes("subagent-model")) await probeSubagentModel();
if (only?.includes("subagent-todos")) await probeSubagentTodos();
if (only?.includes("attribution")) await probeAttribution();
if (only?.includes("background")) await probeBackground();

agent.dispose();
console.log(`\nFull logs: ${OUTPUT_DIR}`);

/** The CLI inlines only files under the git root of its process folder, so this scenario starts its own agent process in the temp repository, as beam does. */
async function probeContext() {
  currentScenario = "context";
  writeFileSync(path.join(OUTPUT_DIR, "context.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-context-"));
  const outside = mkdtempSync(path.join(os.tmpdir(), "beam-context-outside-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "notes.txt"), "The notes codeword is PERIWINKLE-4.\n");
  mkdirSync(path.join(repo, "docs"));
  writeFileSync(path.join(repo, "docs", "guide.md"), "# Guide\n");
  writeFileSync(path.join(repo, "red.png"), solidPng(64, 64, [220, 20, 20]));
  writeFileSync(path.join(repo, "data.bin"), Buffer.from([0, 1, 2, 3]));
  writeFileSync(path.join(outside, "outside.txt"), "The outside codeword is SAFFRON-9.\n");
  const attachments: Attachment[] = [
    { kind: "file", path: path.join(repo, "notes.txt"), folder: false },
    { kind: "file", path: path.join(repo, "docs"), folder: true },
    { kind: "file", path: path.join(repo, "red.png"), folder: false },
    { kind: "file", path: path.join(repo, "data.bin"), folder: false },
    { kind: "file", path: path.join(outside, "outside.txt"), folder: false },
    { kind: "text", uri: `${pathToFileURL(path.join(repo, "main.ts")).href}#L3-L4`, text: "const selectionCodeword = 'TANGERINE-7';\nexport {};" },
    { kind: "text", uri: PROBLEMS_URI, text: "Problems in VS Code: 1 error in 1 file.\nmain.ts:3:7 error: The problems codeword is OBSIDIAN-3." },
  ];
  const text =
    "Probe for a tooling test. Do not use any tools. Answer in one line with six parts: the codeword in notes.txt, the codeword in outside.txt, " +
    "the main color of the attached image, the names of the attached folders, the codeword in the selection of main.ts, and the codeword in the VS Code problems. " +
    "Write unknown for a part that you can't see.";
  const blocks = await promptBlocks(text, attachments, repo);
  console.log(`\n== Scenario: context (process folder and session folder ${repo}) ==`);
  const describe = (block: acp.ContentBlock) =>
    block.type === "resource_link" ? `resource_link(${block.name})` : block.type === "image" ? `image(${block.mimeType})` : block.type === "text" ? `text(${JSON.stringify(block.text.slice(-40))})` : block.type === "resource" ? `resource(${block.resource.uri})` : block.type;
  console.log("prompt blocks:", blocks.map(describe).join(", "));

  const contextAgent = await AgentProcess.start({ agentPath: "agent", cwd: repo, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  const session = await contextAgent.newSession(repo);
  if (model) await selectModel(contextAgent, session, model);
  const timeout = setTimeout(() => void contextAgent.cancel(session.sessionId), PROMPT_TIMEOUT_MS);
  const response = await contextAgent.prompt(session.sessionId, blocks);
  clearTimeout(timeout);
  console.log(`stopReason=${response.stopReason}`);
  summarize("context", session.sessionId);
  contextAgent.dispose();

  currentScenario = "context-load";
  writeFileSync(path.join(OUTPUT_DIR, "context-load.jsonl"), "");
  console.log(`\n== Scenario: context-load (second agent process) ==`);
  const second = await AgentProcess.start({ agentPath: "agent", cwd: repo, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  await second.loadSession(session.sessionId, repo);
  const replayed = events
    .filter((entry) => entry.scenario === "context-load")
    .map((entry) => entry.event as AgentEvent)
    .flatMap((event) => (event.kind === "update" && event.notification.sessionId === session.sessionId && event.notification.update.sessionUpdate === "user_message_chunk" ? [event.notification.update.content] : []));
  for (const content of replayed) {
    if (content.type === "image") console.log(`user image chunk: ${content.mimeType}, ${content.data.length} base64 characters`);
    if (content.type !== "text") continue;
    const split = splitReplayedPrompt(content.text);
    console.log(`user text chunk: ${content.text.length} characters, has "Additional ACP context:": ${content.text.includes("Additional ACP context:")}`);
    console.log(`  split text ends with: ${JSON.stringify(split.text.slice(-40))}`);
    console.log(`  split files: ${split.files.map((file) => path.relative(repo, file) || file).join(", ") || "none"}`);
    console.log(`  split resources: ${split.resources.map((uri) => uri.replace(pathToFileURL(repo).href, "<repo>")).join(", ") || "none"}`);
  }
  second.dispose();
}

/**
 * Several sessions in one agent process. It sets the model, and the CLI saves the model, so it runs only with `CURSOR_CONFIG_DIR` set to a fresh temp folder.
 * Needs `--only=concurrent`. It sends 10 tiny prompts: S0 twice (alone), A and B together (pair), B (model-change), A and B (cancel), A once more (cancel), A and B (permissions).
 * `--parts=model-change,cancel` sends only 4 prompts. The first run on 2026-10-26 sent the model change and the cancel too late to hit a running turn, because the model answers in about 2 seconds; the counts are longer now, and this version has not run.
 */
async function probeConcurrent() {
  const configDir = process.env.CURSOR_CONFIG_DIR;
  if (!configDir || !existsSync(configDir) || path.resolve(configDir) === path.join(os.homedir(), ".cursor") || !realpathSync(configDir).startsWith(realpathSync(os.tmpdir()))) {
    console.log("\n== Scenario: concurrent == skipped: set CURSOR_CONFIG_DIR to a fresh empty folder in the temp folder first. The scenario changes the model, and the CLI saves the model in its config.");
    return;
  }
  currentScenario = "concurrent";
  writeFileSync(path.join(OUTPUT_DIR, "concurrent.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-concurrent-"));
  writeFileSync(path.join(repo, "README.md"), "# concurrent probe\n");
  execFileSync("git", ["init", "-q"], { cwd: repo });
  console.log(`\n== Scenario: concurrent (one agent process, process folder and session folder ${repo}, CURSOR_CONFIG_DIR is a temp folder) ==`);

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const names = new Map<string, string>();
  const name = (id: string) => names.get(id) ?? id.slice(0, 8);

  interface Held { sessionId: string; at: number; answer: () => void }
  const held: Held[] = [];
  let holdPermissions = false;
  let holdTimer: NodeJS.Timeout | undefined;
  const permissionLines: string[] = [];
  let permissionBase = Date.now();
  const releaseHeld = async () => {
    clearTimeout(holdTimer);
    holdTimer = undefined;
    holdPermissions = false;
    const batch = held.splice(0).sort((first, second) => Number(name(first.sessionId) !== "B") - Number(name(second.sessionId) !== "B"));
    for (const item of batch) {
      permissionLines.push(`answered the request of session ${name(item.sessionId)} at +${((Date.now() - permissionBase) / 1000).toFixed(1)}s`);
      item.answer();
      await sleep(500);
    }
  };

  // The run on 2026-10-26 used the variants model picker (no `parameterizedModelPicker`), so the scenario keeps it: `model` lists full strings such as `composer-2.5[fast=true]`.
  const proc = await AgentProcess.start({
    agentPath: "agent",
    cwd: repo,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { subagents: true } },
    onEvent: log,
    requestPermission: (request) =>
      new Promise((resolve) => {
        const reject = request.options.find((option) => option.kind === "reject_once") ?? request.options[0];
        log({ kind: "permission", request, decision: "reject" });
        const answer = () => resolve(reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } });
        const title = String(request.toolCall.title ?? "").slice(0, 80);
        permissionLines.push(`request at +${((Date.now() - permissionBase) / 1000).toFixed(1)}s: request.sessionId = ${request.sessionId.slice(0, 8)} (session ${name(request.sessionId)}), toolCallId ${request.toolCall.toolCallId.slice(0, 13)}, [${request.toolCall.kind}] ${title}, options ${request.options.map((option) => option.optionId).join("/")}`);
        if (!holdPermissions) return answer();
        held.push({ sessionId: request.sessionId, at: Date.now(), answer });
        holdTimer ??= setTimeout(() => void releaseHeld(), 25_000);
        if (new Set(held.map((item) => item.sessionId)).size >= 2) void releaseHeld();
      }),
  });

  interface Tally { chunks: number; text: string; firstChunk?: number; lastChunk?: number; chunkTimes: number[]; kinds: Record<string, number> }
  let tallies = new Map<string, Tally>();
  const tallyOf = (id: string) => {
    let tally = tallies.get(id);
    if (!tally) {
      tally = { chunks: 0, text: "", chunkTimes: [], kinds: {} };
      tallies.set(id, tally);
    }
    return tally;
  };
  const configEvents: Array<{ t: number; sessionId: string; summary: string }> = [];
  tap = (event) => {
    if (event.kind !== "update") return;
    const { sessionId, update } = event.notification as Record<string, any>;
    const tally = tallyOf(sessionId);
    tally.kinds[update.sessionUpdate] = (tally.kinds[update.sessionUpdate] ?? 0) + 1;
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      tally.chunks++;
      tally.text += update.content.text;
      tally.firstChunk ??= event.t;
      tally.lastChunk = event.t;
      tally.chunkTimes.push(event.t);
    }
    if (update.sessionUpdate === "current_mode_update") configEvents.push({ t: event.t, sessionId, summary: `current_mode_update ${update.currentModeId}` });
    if (update.sessionUpdate === "config_option_update") configEvents.push({ t: event.t, sessionId, summary: `config_option_update ${(update.configOptions ?? []).map((option: any) => `${option.id}=${option.currentValue}`).join(" ")}` });
  };

  const currentOf = (options: any[] | null | undefined, id: string): string | undefined => {
    const option = options?.find((candidate) => candidate.id === id);
    return option && "currentValue" in option ? String(option.currentValue) : undefined;
  };
  const stateOf = (options: any[] | null | undefined) => ({ mode: currentOf(options, "mode"), model: currentOf(options, "model") });
  const valuesOf = (options: any[] | null | undefined, id: string): string[] =>
    ((options?.find((candidate) => candidate.id === id)?.options ?? []) as any[]).flatMap((entry) => (entry.options ?? [entry]) as any[]).map((entry) => String(entry.value));
  const known = new Map<string, { mode?: string; model?: string }>();

  /** `session/set_config_option` with the notifications that arrive around it. A call that sets the current mode again reads the session's options. */
  const configCall = async (label: string, sessionId: string, configId: string, value: string) => {
    const before = configEvents.length;
    const started = Date.now();
    let state: { mode?: string; model?: string } | undefined;
    let failure: string | undefined;
    try {
      const response = await proc.setConfigOption(sessionId, configId, value);
      state = stateOf(response.configOptions as any[]);
      known.set(sessionId, state);
    } catch (error) {
      failure = `ERROR ${(error as { code?: number }).code ?? ""} ${(error as Error).message}`;
    }
    await sleep(300);
    console.log(`  ${label}: set_config_option(session ${name(sessionId)}, ${configId}=${value}) -> ${failure ?? `response says mode=${state?.mode} model=${state?.model}`} (${Date.now() - started} ms)`);
    for (const event of configEvents.slice(before)) console.log(`      notification with sessionId ${name(event.sessionId)}: ${event.summary}${event.sessionId !== sessionId ? "   <-- NOT the session of the call" : ""}`);
    return state;
  };
  const read = (label: string, sessionId: string) => configCall(label, sessionId, "mode", known.get(sessionId)?.mode ?? "agent");

  const phase = (title: string) => {
    tallies = new Map();
    console.log(`\n-- ${title} --`);
    log({ kind: "marker", label: title });
  };
  const turn = async (sessionId: string, text: string, limitMs = 90_000) => {
    const startedAt = Date.now();
    const timer = setTimeout(() => void proc.cancel(sessionId), limitMs);
    log({ kind: "marker", label: `prompt-sent session ${name(sessionId)}` });
    try {
      const response = await proc.prompt(sessionId, [{ type: "text", text }]);
      return { stopReason: String(response.stopReason), ms: Date.now() - startedAt, startedAt };
    } catch (error) {
      return { stopReason: `ERROR ${(error as Error).message}`, ms: Date.now() - startedAt, startedAt };
    } finally {
      clearTimeout(timer);
      log({ kind: "marker", label: `prompt-done session ${name(sessionId)}` });
    }
  };
  const report = (sessionId: string, result: { stopReason: string; ms: number; startedAt: number }) => {
    const tally = tallyOf(sessionId);
    const text = tally.text.trim();
    console.log(`  session ${name(sessionId)}: stopReason=${result.stopReason}, ${result.ms} ms, first chunk after ${tally.firstChunk ? tally.firstChunk - result.startedAt : "n/a"} ms, ${tally.chunks} message chunk(s), text ${JSON.stringify(text.length > 60 ? `${text.slice(0, 25)}…${text.slice(-20)}` : text)}, update kinds ${JSON.stringify(tally.kinds)}`);
  };
  const waitFirstChunk = async (sessionId: string, ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until && !tallyOf(sessionId).chunks) await sleep(25);
    return tallyOf(sessionId).chunks > 0;
  };
  const lastNumber = (text: string) => text.trim().split("\n").at(-1)?.trim();
  const want = (part: string) => !parts || parts.includes(part);

  try {
    phase("setup: three sessions in one process (S0, A, B)");
    const created = [];
    for (const label of ["S0", "A", "B"]) {
      const started = Date.now();
      const session = await proc.newSession(repo);
      names.set(session.sessionId, label);
      known.set(session.sessionId, stateOf(session.configOptions as any[]));
      created.push(session);
      console.log(`  session/new ${label}: ${session.sessionId.slice(0, 8)} in ${Date.now() - started} ms, initial mode=${known.get(session.sessionId)?.mode} model=${known.get(session.sessionId)?.model}`);
    }
    const [S0, A, B] = created.map((session) => session.sessionId) as [string, string, string];
    const models = valuesOf(created[0]!.configOptions as any[], "model");
    console.log(`  model values listed: ${models.length}; legacy models.availableModels: ${(created[0] as any).models?.availableModels?.length ?? "none"}; the three session IDs differ: ${new Set([S0, A, B]).size === 3}`);
    const wanted = models.includes(model ?? "") ? model! : models.includes("composer-2.5[fast=true]") ? "composer-2.5[fast=true]" : models.find((value) => value.startsWith("composer")) ?? models[0]!;
    const alternative = models.find((value) => value !== wanted && value.startsWith("composer-2.5")) ?? models.find((value) => value !== wanted && value.startsWith("composer")) ?? models.find((value) => value !== wanted)!;
    console.log(`  model for the prompts: ${wanted}; model for the change test: ${alternative}`);

    if (want("modes")) {
      phase("(b) mode is per session");
      await configCall("A agent -> ask", A, "mode", "ask");
      await read("read B (still agent?)", B);
      await read("read S0 (still agent?)", S0);
      await configCall("B agent -> plan", B, "mode", "plan");
      await read("read A (still ask?)", A);
      await configCall("B plan -> ask", B, "mode", "ask");
      await read("read A (still ask?)", A);
      await configCall("A ask -> agent", A, "mode", "agent");
      await read("read B (still ask?)", B);
      await read("read S0 (still agent?)", S0);
      console.log(`  final modes: A=${known.get(A)?.mode} B=${known.get(B)?.mode} S0=${known.get(S0)?.mode}`);
    }

    phase("(c) model is per process: set it on S0, read the others");
    console.log(`  models before: S0=${known.get(S0)?.model} A=${known.get(A)?.model} B=${known.get(B)?.model}`);
    await configCall(`S0 -> ${wanted}`, S0, "model", wanted);
    await read("read A", A);
    await read("read B", B);
    console.log(`  models after: S0=${known.get(S0)?.model} A=${known.get(A)?.model} B=${known.get(B)?.model}`);
    for (const id of [S0, A, B]) if (known.get(id)?.mode !== "ask") await configCall("to Ask mode", id, "mode", "ask");
    console.log(`  modes now: S0=${known.get(S0)?.mode} A=${known.get(A)?.mode} B=${known.get(B)?.mode}`);

    if (want("alone")) {
      phase("alone: one prompt at a time in S0 (first is cold, second is warm)");
      for (const word of ["GAMMA", "DELTA"]) {
        tallies = new Map();
        report(S0, await turn(S0, `Reply with exactly one word: ${word}`));
      }
    }

    if (want("pair")) {
      phase("(a) two prompts at the same time (A and B, Ask mode)");
      const startedPair = Date.now();
      const [pairA, pairB] = await Promise.all([turn(A, "Reply with exactly one word: ALPHA"), turn(B, "Reply with exactly one word: BETA")]);
      report(A, pairA);
      report(B, pairB);
      const tallyA = tallyOf(A);
      const tallyB = tallyOf(B);
      console.log(`  A started +${pairA.startedAt - startedPair} ms, B started +${pairB.startedAt - startedPair} ms; both turns running at the same time: ${pairA.startedAt < pairB.startedAt + pairB.ms && pairB.startedAt < pairA.startedAt + pairA.ms}`);
      console.log(`  no mixing: A has ALPHA and not BETA: ${tallyA.text.includes("ALPHA") && !tallyA.text.includes("BETA")}; B has BETA and not ALPHA: ${tallyB.text.includes("BETA") && !tallyB.text.includes("ALPHA")}; sessions that got updates: ${[...tallies.keys()].map(name).join(",")}`);
    }

    // The first run used "1 to 100" and a 300 ms pause. B had 49 of its 50 chunks by then, so it proved nothing. The model writes about 200 lines per second.
    if (want("model-change")) {
      phase("(c) change the model on A while B has a prompt running");
      let bEndedAt: number | undefined;
      const longB = turn(B, "Count from 1 to 600, one number per line. No other text.").then((result) => {
        bEndedAt = Date.now();
        return result;
      });
      const running = await waitFirstChunk(B, 30_000);
      console.log(`  B started to answer: ${running}`);
      const changeAt = Date.now();
      const chunksAtChange = tallyOf(B).chunks;
      await configCall(`A -> ${alternative}`, A, "model", alternative);
      console.log(`  B's turn was still running when the response came back: ${bEndedAt === undefined}`);
      await read("read B (during its prompt if the line above says true)", B);
      const longResult = await longB;
      report(B, longResult);
      console.log(`  B chunks at the change: ${chunksAtChange}; B chunks after the change: ${tallyOf(B).chunkTimes.filter((time) => time > changeAt).length}; B last line: ${lastNumber(tallyOf(B).text)}`);
      await read("read B after its turn", B);
      const extra = await proc.newSession(repo);
      names.set(extra.sessionId, "C");
      console.log(`  new session C reports model=${stateOf(extra.configOptions as any[]).model}, mode=${stateOf(extra.configOptions as any[]).mode}`);
      await configCall(`A -> ${wanted} again`, A, "model", wanted);
      await read("read B again", B);
      console.log(`  models now: A=${known.get(A)?.model} B=${known.get(B)?.model}`);
    }

    if (want("cancel")) {
      phase("(d) cancel A while B runs");
      let bEndedAt: number | undefined;
      const longA = turn(A, "Count from 1 to 1000, one number per line. No other text.");
      const longB = turn(B, "Count from 1 to 400, one number per line. No other text.").then((result) => {
        bEndedAt = Date.now();
        return result;
      });
      const aRunning = await waitFirstChunk(A, 30_000);
      await sleep(300);
      const cancelAt = Date.now();
      const chunksAtCancel = { A: tallyOf(A).chunks, B: tallyOf(B).chunks };
      console.log(`  A started to answer: ${aRunning}; cancel(A) sent now; chunks so far A=${chunksAtCancel.A} B=${chunksAtCancel.B}; B's turn still running: ${bEndedAt === undefined}`);
      await proc.cancel(A);
      const [cancelA, cancelB] = await Promise.all([longA, longB]);
      report(A, cancelA);
      report(B, cancelB);
      console.log(`  A chunks after cancel: ${tallyOf(A).chunkTimes.filter((time) => time > cancelAt).length}, A last line: ${lastNumber(tallyOf(A).text)}; A's turn ended ${cancelA.startedAt + cancelA.ms - cancelAt} ms after the cancel`);
      console.log(`  B chunks after cancel: ${tallyOf(B).chunkTimes.filter((time) => time > cancelAt).length}, B last line: ${lastNumber(tallyOf(B).text)}; B's turn ended ${bEndedAt === undefined ? "?" : bEndedAt - cancelAt} ms after the cancel`);
      tallies = new Map();
      report(A, await turn(A, "Reply with exactly one word: EPSILON"));
      console.log("  (the line above is A after the cancel: does it still work?)");
    }

    if (want("permissions")) {
      phase("(e) permission prompts of two sessions at the same time (both in Agent mode)");
      await configCall("A -> agent", A, "mode", "agent");
      await configCall("B -> agent", B, "mode", "agent");
      permissionBase = Date.now();
      holdPermissions = true;
      const [permA, permB] = await Promise.all([
        turn(A, "Run the shell command `pwd` and tell me its output. Do not edit any files.", 60_000),
        turn(B, "Run the shell command `pwd` and tell me its output. Do not edit any files.", 60_000),
      ]);
      await releaseHeld();
      report(A, permA);
      report(B, permB);
      console.log("  permission requests (the client answered reject-once, and held the first until both sessions had asked):");
      for (const line of permissionLines) console.log(`    ${line}`);
      if (!permissionLines.some((line) => line.startsWith("request"))) console.log("    none: the CLI asked for no permission, so this could not be checked");
    }
  } finally {
    tap = undefined;
    proc.dispose();
    const files = readdirSync(configDir);
    let configNote = "no cli-config.json";
    if (files.includes("cli-config.json")) {
      try {
        const config = JSON.parse(readFileSync(path.join(configDir, "cli-config.json"), "utf8")) as Record<string, any>;
        configNote = `cli-config.json keys: ${Object.keys(config).join(",")}; model: ${JSON.stringify(config.model)?.slice(0, 200)}; approvalMode: ${config.approvalMode}`;
      } catch {
        configNote = "cli-config.json is not readable JSON";
      }
    }
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${files.join(", ") || "none"}\n${configNote}`);
    rmSync(repo, { recursive: true, force: true });
  }
}

function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(rgb))]);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

/** Tracks edits like `ChatController`, and checks at each path's arrival whether the file still has its original contents. */
async function startReview(sessionId: string, cwd: string): Promise<{ review: TurnReview; arrivals: string[] }> {
  const review = new TurnReview("probe", await Snapshot.take(cwd));
  const tools = new Map<string, ToolInfo>();
  const arrivals: string[] = [];
  watchEdits = ({ sessionId: updateSession, update }) => {
    if (updateSession !== sessionId || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return;
    const tool = mergeToolCall(tools.get(update.toolCallId), update);
    tools.set(update.toolCallId, tool);
    if (!["edit", "delete", "move"].includes(tool.kind)) return;
    for (const file of tool.locations ?? []) {
      if (!arrivals.some((line) => line.includes(file))) {
        const original = reviewOriginals[path.basename(file)];
        const now = existsSync(file) ? readFileSync(file, "utf8") : null;
        const verdict = original === undefined ? (now === null ? "missing, as expected for a new file" : "EXISTS ALREADY") : now === original ? "original contents" : "ALREADY CHANGED";
        arrivals.push(`${file} at status ${tool.status}: ${verdict}`);
      }
      review.track(file);
    }
    for (const file of createdFiles(update)) review.track(file, true);
  };
  return { review, arrivals };
}

async function finishReview({ review, arrivals }: { review: TurnReview; arrivals: string[] }) {
  watchEdits = undefined;
  console.log("path arrivals (file contents when the path arrived):");
  for (const line of arrivals) console.log(`  - ${line}`);
  await review.finish();
  console.log("review changes:");
  for (const [index, info] of review.info().entries()) {
    const change = review.changes[index]!;
    const show = (content: Buffer | null | undefined) => (content === undefined ? "unknown" : content === null ? "none" : JSON.stringify(content.toString()));
    console.log(`  - ${path.basename(info.path)} ${info.status} +${info.added ?? "?"} -${info.removed ?? "?"} revertible=${info.revertible} before=${show(change.before)} after=${show(change.after)}`);
  }
}

/** Lists and loads the session in a second agent process, as after a VS Code restart. */
async function probeHistory(sessionId: string, cwd: string) {
  currentScenario = "history-load";
  writeFileSync(path.join(OUTPUT_DIR, "history-load.jsonl"), "");
  console.log(`\n== Scenario: history-load (second agent process, cwd ${cwd}) ==`);
  const second = await AgentProcess.start({ agentPath: "agent", cwd, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  const listed = await second.listSessions(cwd);
  const entry = listed.find((info) => info.sessionId === sessionId);
  console.log(`session/list: ${listed.length} session(s); this session: ${entry ? `title=${JSON.stringify(entry.title)} updatedAt=${entry.updatedAt}` : "missing"}`);
  const loaded = await second.loadSession(sessionId, cwd);
  console.log("session/load configOptions:", (loaded.configOptions ?? []).map((option) => `${option.id}=${"currentValue" in option ? option.currentValue : "?"}`).join(", "));
  summarize("history-load", sessionId);
  second.dispose();
}

function summarize(scenario: string, mainSessionId: string) {
  const scoped = events.filter((entry) => entry.scenario === scenario).map((entry) => entry.event as Record<string, any>);
  let text = "";
  const userTexts: string[] = [];
  const toolCalls = new Map<string, Record<string, any>>();
  const otherSessions = new Set<string>();
  const updateKinds = new Map<string, number>();

  for (const event of scoped) {
    if (event.kind !== "update") continue;
    const { sessionId, update } = event.notification as acp.SessionNotification;
    updateKinds.set(update.sessionUpdate, (updateKinds.get(update.sessionUpdate) ?? 0) + 1);
    if (sessionId !== mainSessionId) {
      otherSessions.add(sessionId);
      continue;
    }
    if (update.sessionUpdate === "user_message_chunk" && update.content.type === "text") userTexts.push(update.content.text);
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") text += update.content.text;
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const previous = toolCalls.get(update.toolCallId) ?? {};
      toolCalls.set(update.toolCallId, { ...previous, ...stripNulls(update) });
    }
  }

  console.log("update kinds:", Object.fromEntries(updateKinds));
  console.log("tool calls:");
  for (const call of toolCalls.values()) {
    const content = (call.content ?? []).map((block: any) => block.type + (block.type === "diff" ? `(${block.path})` : "")).join(", ");
    const locations = (call.locations ?? []).map((location: any) => location.path).join(", ");
    console.log(`  - [${call.kind ?? "?"}] ${call.title ?? "(untitled)"} -> ${call.status ?? "?"}${content ? ` | content: ${content}` : ""}${locations ? ` | locations: ${locations}` : ""}`);
    if (call.rawOutput) console.log(`      rawOutput: ${JSON.stringify(call.rawOutput).slice(0, 300)}`);
  }
  for (const entry of pendingPermissions.filter((item) => item.scenario === scenario)) {
    const { toolCall, options } = entry.request;
    const content = (toolCall.content ?? []).map((block: any) => (block.type === "diff" ? `diff(${block.path}, old=${JSON.stringify(block.oldText)?.slice(0, 40)}, new=${JSON.stringify(block.newText).slice(0, 60)})` : block.type)).join(", ");
    console.log(`permission: [${toolCall.kind}] ${toolCall.title} -> ${entry.decision} | session: ${entry.request.sessionId === mainSessionId ? "main" : `other ${entry.request.sessionId.slice(0, 8)}`} | options: ${options.map((option) => option.optionId).join("/")}${content ? ` | content: ${content}` : ""}`);
  }
  const clientCalls = scoped.filter((event) => event.kind === "client-call");
  console.log("client calls (fs/terminal):", clientCalls.length ? clientCalls.map((event) => event.method).join(", ") : "none");
  const extensions = scoped.filter((event) => event.kind === "extension");
  for (const event of extensions) console.log(`extension: ${event.method} ${JSON.stringify(event.params).slice(0, 400)}`);
  const rawUpdates = scoped.filter((event) => event.kind === "raw-update");
  for (const event of rawUpdates) console.log(`raw update: ${JSON.stringify(event.notification.update).slice(0, 300)}`);
  if (otherSessions.size) console.log("updates from other (child) sessions:", [...otherSessions].join(", "));
  const stderr = scoped.filter((event) => event.kind === "stderr").map((event) => event.text).join("").trim();
  if (stderr) console.log("stderr:", stderr.slice(0, 500));
  if (userTexts.length) console.log("user messages:", JSON.stringify(userTexts.map((userText) => userText.slice(0, 200))));
  console.log("final text:", text.trim().slice(0, 800));
  summarizeSubagents(scoped, mainSessionId);
}

/** Per subagent: the `_meta` keys, the match with the parent's Task tool call, the states, the subagent's own messages and tool calls, and the timing. */
function summarizeSubagents(scoped: Array<Record<string, any>>, mainSessionId: string) {
  const isRaw = (event: Record<string, any>, kind: string) => event.kind === "raw-update" && event.notification.update.sessionUpdate === kind;
  const spawned = scoped.filter((event) => isRaw(event, "subagent_spawned"));
  if (!spawned.length) return;
  const stateEvents = scoped.filter((event) => isRaw(event, "subagent_state_update"));
  const base: number | undefined = (scoped.find((event) => event.kind === "marker" && event.label === "prompt-sent") ?? scoped.find((event) => typeof event.t === "number"))?.t;
  const seconds = (t: unknown) => (typeof t === "number" && base !== undefined ? `+${((t - base) / 1000).toFixed(1)}s` : "+?s");
  const short = (id: unknown) => String(id).slice(0, 8);
  const clip = (value: unknown, length = 300) => (typeof value === "string" ? value : (JSON.stringify(value) ?? "undefined")).slice(0, length);

  const toolCallsOf = (sessionId: string) => {
    interface Entry { raw: Record<string, any>; tool?: ToolInfo; firstT?: number; lastT?: number; updates: number }
    const calls = new Map<string, Entry>();
    for (const event of scoped) {
      if (event.kind !== "update" || event.notification.sessionId !== sessionId) continue;
      const update = event.notification.update;
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") continue;
      const entry: Entry = calls.get(update.toolCallId) ?? { raw: {}, firstT: event.t, updates: 0 };
      entry.raw = { ...entry.raw, ...stripNulls(update) };
      entry.tool = mergeToolCall(entry.tool, update);
      entry.lastT = event.t;
      entry.updates++;
      calls.set(update.toolCallId, entry);
    }
    return calls;
  };
  const parentCalls = toolCallsOf(mainSessionId);

  console.log(`\nsubagent summary: ${spawned.length} spawned, ${stateEvents.length} state update(s); times are relative to the prompt`);
  for (const [id, call] of parentCalls) {
    if (!String(call.raw.title).startsWith("Task")) continue;
    console.log(`parent ${call.raw.title ? `"${call.raw.title}"` : id}: toolCallId ${id}, first update ${seconds(call.firstT)}, last update ${seconds(call.lastT)}, status ${call.raw.status}, ${call.updates} update(s)`);
    console.log(`    final fields: ${Object.keys(call.raw).join(",")}`);
    console.log(`    rawInput keys: ${Object.keys(call.raw.rawInput ?? {}).join(",") || "none"}; rawOutput: ${call.raw.rawOutput === undefined ? "none" : clip(call.raw.rawOutput)}`);
    console.log(`    content: ${call.raw.content === undefined ? "none" : clip(call.raw.content)}`);
  }
  for (const event of scoped.filter((item) => item.kind === "extension" && item.method === "cursor/task")) console.log(`cursor/task ${seconds(event.t)}: keys ${Object.keys(event.params).join(",")}`);
  for (const event of stateEvents) console.log(`raw state update ${seconds(event.t)} (notification sessionId ${event.notification.sessionId === mainSessionId ? "= parent" : short(event.notification.sessionId)}): ${clip(event.notification.update, 400)}`);

  const timeline: Array<{ t: number; text: string }> = [];
  const spans: Array<{ label: string; spawnedT?: number; firstT?: number; lastT?: number; stateT?: number }> = [];
  for (const event of spawned) {
    const update = event.notification.update;
    const id = update.subagentSessionId as string;
    const meta = update._meta?.cursor ?? {};
    const label = `${update.name}/${short(id)}`;
    console.log(`\n- subagent ${label}: spawned ${seconds(event.t)}; notification sessionId ${event.notification.sessionId === mainSessionId ? "= parent" : short(event.notification.sessionId)}`);
    console.log(`    subagent_spawned keys: ${Object.keys(update).join(",")}; _meta keys: ${Object.keys(update._meta ?? {}).join(",")}; _meta.cursor keys: ${Object.keys(meta).join(",")}; model ${meta.model}`);
    const parent = parentCalls.get(meta.toolCallId);
    console.log(`    _meta.cursor.toolCallId ${meta.toolCallId === undefined ? "missing" : `${parent ? "EQUALS" : "does NOT equal"} the id of a parent tool call${parent ? ` (${parent.raw.title})` : ""}`}; _meta.cursor.agentId ${meta.agentId === id ? "equals" : "differs from"} subagentSessionId`);
    const states = stateEvents.filter((state) => state.notification.update.subagentSessionId === id);
    console.log(`    states: ${states.map((state) => `${state.notification.update.state} ${seconds(state.t)}`).join(" -> ") || "none"}; keys ${Object.keys(states[0]?.notification.update ?? {}).join(",")}; _meta.cursor keys ${Object.keys(states[0]?.notification.update._meta?.cursor ?? {}).join(",")}`);

    const own = scoped.filter((item) => item.kind === "update" && item.notification.sessionId === id);
    const kinds: Record<string, number> = {};
    let message = "";
    let messageChunks = 0;
    for (const item of own) {
      const update = item.notification.update;
      kinds[update.sessionUpdate] = (kinds[update.sessionUpdate] ?? 0) + 1;
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        messageChunks++;
        message += update.content.text;
      }
    }
    console.log(`    own updates (sessionId = subagent): ${own.length} ${JSON.stringify(kinds)}; first ${seconds(own[0]?.t)}, last ${seconds(own.at(-1)?.t)}`);
    console.log(`    own agent_message_chunk: ${messageChunks} chunk(s), ${message.length} characters, first 300: ${JSON.stringify(message.slice(0, 300))}`);
    const result = message.trim();
    const resultInParent = result.length >= 4 && [...parentCalls.values()].some((call) => JSON.stringify([call.raw.rawOutput, call.raw.content]).includes(JSON.stringify(result.slice(-40)).slice(1, -1)));
    console.log(`    the end of the subagent's own text appears in the parent Task tool call's rawOutput or content: ${!result ? "n/a (no own text)" : result.length < 4 ? "not testable (own text shorter than 4 characters; compare the rawOutput keys above)" : resultInParent ? "yes" : "no"}`);

    const calls = toolCallsOf(id);
    console.log(`    own tool calls: ${calls.size}`);
    for (const [callId, call] of calls) {
      const raw = call.raw;
      const content = (raw.content ?? []).map((block: any) => block.type).join(",");
      console.log(`      - [${raw.kind ?? "?"}] ${String(raw.title ?? "(untitled)").slice(0, 100)} -> ${raw.status ?? "?"} (${call.updates} update(s), ${callId.slice(0, 13)}); fields ${Object.keys(raw).filter((key) => key !== "sessionUpdate").join(",")}`);
      console.log(`          rawInput ${raw.rawInput === undefined ? "none" : clip(raw.rawInput, 120)}; locations ${raw.locations === undefined ? "none" : clip(raw.locations, 120)}; content ${content || "none"}; rawOutput ${raw.rawOutput === undefined ? "none" : clip(raw.rawOutput, 120)}`);
      console.log(`          mergeToolCall -> ${JSON.stringify({ kind: call.tool?.kind, title: call.tool?.title?.slice(0, 40), status: call.tool?.status, command: call.tool?.command?.slice(0, 40), locations: call.tool?.locations })}`);
    }

    timeline.push({ t: event.t, text: `${label} spawned` });
    if (own.length) {
      timeline.push({ t: own[0]!.t, text: `${label} first own update (${own[0]!.notification.update.sessionUpdate})` });
      timeline.push({ t: own.at(-1)!.t, text: `${label} last own update (${own.at(-1)!.notification.update.sessionUpdate})` });
    }
    for (const state of states) timeline.push({ t: state.t, text: `${label} state ${state.notification.update.state}` });
    spans.push({ label, spawnedT: event.t, firstT: own[0]?.t, lastT: own.at(-1)?.t, stateT: states.at(-1)?.t });
  }
  for (const [id, call] of parentCalls) if (String(call.raw.title).startsWith("Task")) timeline.push({ t: call.lastT ?? 0, text: `parent Task tool call last update (${call.raw.status}, ${id.slice(0, 13)})` });
  for (const marker of scoped.filter((item) => item.kind === "marker" && /^(cancel-sent|prompt-done)/.test(item.label))) timeline.push({ t: marker.t, text: `marker ${marker.label}` });
  console.log("\ntimeline:");
  for (const item of timeline.sort((a, b) => a.t - b.t)) console.log(`  ${seconds(item.t)} ${item.text}`);
  if (spans.length > 1) {
    const end = (span: (typeof spans)[number]) => span.stateT ?? span.lastT;
    const overlaps: string[] = [];
    for (const [index, first] of spans.entries())
      for (const second of spans.slice(index + 1))
        if (first.spawnedT !== undefined && second.spawnedT !== undefined && end(first) !== undefined && end(second) !== undefined)
          overlaps.push(`${first.label} and ${second.label}: ${first.spawnedT < end(second)! && second.spawnedT < end(first)! ? "RUN AT THE SAME TIME" : "run one after the other"} (spawned ${seconds(first.spawnedT)} and ${seconds(second.spawnedT)}, ended ${seconds(end(first))} and ${seconds(end(second))})`);
    console.log("parallel check:", overlaps.join("; ") || "not enough timestamps");
  }
}

/** All values of one select option, with groups flattened. */
function optionValues(options: any[] | null | undefined, id: string): string[] {
  const option = options?.find((candidate) => candidate.id === id);
  return ((option?.options ?? []) as any[]).flatMap((entry) => (entry.options ?? [entry]) as any[]).map((entry) => String(entry.value));
}

/** Every option with its category, current value and values. The `model` option lists only its first values. */
function printOptions(label: string, options: any[] | null | undefined) {
  console.log(`  ${label}:`);
  for (const option of options ?? []) {
    const values = optionValues(options, option.id);
    const shown = option.id === "model" ? `${values.length} values: ${values.slice(0, 4).join(", ")}, …` : values.join(", ");
    console.log(`    ${option.id}${option.category ? ` [category ${option.category}]` : " [no category]"} (${option.type ?? "?"}, name "${option.name}") current=${option.currentValue} values=${shown}`);
  }
}

function compactOptions(options: any[] | null | undefined) {
  return (options ?? []).map((option) => `${option.id}${option.category === "thought_level" ? "(thought_level)" : ""}=${option.currentValue}`).join(" ");
}

/**
 * Selects a model from `--model=composer-2.5[fast=true]`. In the variants model picker the whole string is a listed value.
 * In the parameterized model picker the list has plain names, so it sets the name, then each `key=value` that the response offers as an option.
 */
async function selectModel(proc: AgentProcess, session: { sessionId: string; configOptions?: any[] | null }, value: string) {
  const listed = optionValues(session.configOptions, "model");
  if (listed.includes(value)) {
    await proc.setConfigOption(session.sessionId, "model", value);
    console.log(`model ${value}: set as a listed value (variants model picker)`);
    return;
  }
  const match = /^([^[]+)(?:\[(.*)\])?$/.exec(value);
  const base = match?.[1] ?? value;
  if (!listed.includes(base)) throw new Error(`The model ${value} is not in the list of the model option.`);
  let response = await proc.setConfigOption(session.sessionId, "model", base);
  const notes: string[] = [];
  for (const pair of (match?.[2] ?? "").split(",").filter(Boolean)) {
    const [key = "", wanted = ""] = pair.split("=");
    const options = response.configOptions as any[];
    const option = options.find((candidate) => candidate.id === key);
    if (!option) notes.push(`${key}: no such option, skipped`);
    else if (!optionValues(options, key).includes(wanted)) notes.push(`${key}=${wanted}: not a value of the option, skipped`);
    else if (option.currentValue === wanted) notes.push(`${key}=${wanted}: already set`);
    else {
      response = await proc.setConfigOption(session.sessionId, key, wanted);
      notes.push(`${key}=${wanted}: set`);
    }
  }
  console.log(`model ${base} (parameterized model picker); parameters: ${notes.join("; ") || "none"}; now ${compactOptions(response.configOptions as any[])}`);
}

/** The scenarios that change the model need a fresh temp config folder, because the CLI saves the model there. */
function tempConfigDir(scenario: string): string | undefined {
  const dir = process.env.CURSOR_CONFIG_DIR;
  if (!dir || !existsSync(dir) || path.resolve(dir) === path.join(os.homedir(), ".cursor") || !realpathSync(dir).startsWith(realpathSync(os.tmpdir()))) {
    console.log(`\n== Scenario: ${scenario} == skipped: set CURSOR_CONFIG_DIR to a fresh empty folder in the temp folder first. The scenario changes the model, and the CLI saves the model in its config.`);
    return undefined;
  }
  return dir;
}

/** No prompts. Shows the options of the parameterized model picker, and how the model and its parameters behave across models and sessions. */
async function probeParameterized() {
  const configDir = tempConfigDir("parameterized");
  if (!configDir) return;
  currentScenario = "parameterized";
  writeFileSync(path.join(OUTPUT_DIR, "parameterized.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-parameterized-"));
  console.log(`\n== Scenario: parameterized (no prompts; one agent process in ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const names = new Map<string, string>();
  const name = (id: string) => names.get(id) ?? id.slice(0, 8);
  const notifications: string[] = [];
  tap = (event) => {
    if (event.kind !== "update") return;
    const { sessionId, update } = event.notification as Record<string, any>;
    if (update.sessionUpdate === "config_option_update") notifications.push(`config_option_update for session ${name(sessionId)}: ${compactOptions(update.configOptions)}`);
    if (update.sessionUpdate === "current_mode_update") notifications.push(`current_mode_update for session ${name(sessionId)}: ${update.currentModeId}`);
  };
  const proc = await AgentProcess.start({ agentPath: "agent", cwd: repo, clientCapabilities: PARAMETERIZED_CAPABILITIES, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  const thoughtOf = (options: any[] | null | undefined) => (options ?? []).find((option) => option.category === "thought_level");
  const call = async (label: string, sessionId: string, configId: string, value: string, full = false) => {
    const before = notifications.length;
    let options: any[] | undefined;
    try {
      options = (await proc.setConfigOption(sessionId, configId, value)).configOptions as any[];
      console.log(`  ${label}: set_config_option(session ${name(sessionId)}, ${configId}=${value}) -> ${compactOptions(options)}`);
    } catch (error) {
      console.log(`  ${label}: set_config_option(session ${name(sessionId)}, ${configId}=${value}) -> ERROR ${(error as { code?: number }).code ?? ""} ${(error as Error).message}`);
    }
    await sleep(300);
    for (const line of notifications.slice(before)) console.log(`      notification: ${line}`);
    if (full && options) printOptions(`all options after ${label}`, options);
    return options;
  };
  const read = (label: string, sessionId: string) => call(label, sessionId, "mode", "agent");
  try {
    const S1 = await proc.newSession(repo);
    names.set(S1.sessionId, "S1");
    printOptions("S1 session/new, before any model change", S1.configOptions as any[]);
    const models = optionValues(S1.configOptions as any[], "model");
    console.log(`  all model values (${models.length}): ${models.join(", ")}`);

    console.log("\n-- all options after selecting each of three models --");
    for (const wanted of ["claude-opus-5-5", "gpt-5.6-sol", "composer-2.5"]) {
      if (!models.includes(wanted)) console.log(`  ${wanted}: not in the model list`);
      else await call(`model=${wanted}`, S1.sessionId, "model", wanted, true);
    }

    console.log("\n-- the effort of model A comes back? A = claude-opus-5-5, B = gpt-5.6-sol --");
    const A = "claude-opus-5-5";
    const B = "gpt-5.6-sol";
    let options = await call("S1 model=A", S1.sessionId, "model", A);
    const effortA = thoughtOf(options);
    const highA = effortA && optionValues(options, effortA.id).includes("high") ? "high" : optionValues(options, effortA?.id ?? "").find((value) => value !== effortA?.currentValue);
    if (effortA && highA) await call(`S1 ${effortA.id}=${highA} (default was ${effortA.currentValue})`, S1.sessionId, effortA.id, highA);

    console.log("\n-- a second session in the same process --");
    const S2 = await proc.newSession(repo);
    names.set(S2.sessionId, "S2");
    console.log(`  S2 session/new: ${compactOptions(S2.configOptions as any[])}`);
    printOptions("S2 session/new, all options", S2.configOptions as any[]);

    console.log("\n-- select B, change its thought level, select A again --");
    options = await call("S1 model=B", S1.sessionId, "model", B);
    const effortB = thoughtOf(options);
    const lowB = effortB && optionValues(options, effortB.id).find((value) => value !== effortB.currentValue);
    if (effortB && lowB) await call(`S1 ${effortB.id}=${lowB} (default was ${effortB.currentValue})`, S1.sessionId, effortB.id, lowB);
    options = await call("S1 model=A again", S1.sessionId, "model", A);
    console.log(`  after A again: ${effortA?.id}=${thoughtOf(options)?.currentValue} (set to ${highA}, default ${effortA?.currentValue})`);
    options = await call("S1 model=B again", S1.sessionId, "model", B);
    console.log(`  after B again: ${effortB?.id}=${thoughtOf(options)?.currentValue} (set to ${lowB}, default ${effortB?.currentValue})`);
    await call("S1 model=A for the next steps", S1.sessionId, "model", A);

    console.log("\n-- does a change in S1 show in the response of S2 (a call that sets the mode again lists all options)? --");
    await read("S2 read", S2.sessionId);
    if (effortA) {
      await call(`S1 ${effortA.id}=max`, S1.sessionId, effortA.id, "max");
      await read("S2 read", S2.sessionId);
    }
    await call("S2 model=composer-2.5", S2.sessionId, "model", "composer-2.5");
    await read("S1 read", S1.sessionId);

    console.log("\n-- errors --");
    if (effortA) await call(`S1 model=A`, S1.sessionId, "model", A);
    await call("unknown value", S1.sessionId, effortA?.id ?? "effort", "bogus");
    await call("unlisted option", S1.sessionId, "thought_level", "high");
    await call("a full variants string", S1.sessionId, "model", "claude-opus-5-5[context=300k,effort=medium,fast=false]");
    console.log(`\nconfig_option_update notifications in the whole scenario: ${notifications.filter((line) => line.startsWith("config_option_update")).length}`);
  } finally {
    tap = undefined;
    proc.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(configDir).join(", ") || "none"} (read cli-config.json and acp-config.json there)`);
    rmSync(repo, { recursive: true, force: true });
  }
}


/** No prompts. Reads the context usage of the stored ACP sessions of one agent root (`--root=<path>`, default the test monorepo; `meta.json` of each session names its folder) with `src/usage.ts`, as beam does after a turn. */
async function probeUsageRead() {
  const root = path.resolve(process.argv.find((arg) => arg.startsWith("--root="))?.slice("--root=".length) ?? MONOREPO);
  const config = cliConfigDir();
  const dir = path.join(config, "acp-sessions");
  console.log(`\n== Scenario: usage-read (no prompts; sessions with cwd ${root} in ${dir}) ==`);
  if (!existsSync(dir)) return console.log("no acp-sessions folder");
  const ids = readdirSync(dir).filter((id) => {
    try {
      return (JSON.parse(readFileSync(path.join(dir, id, "meta.json"), "utf8")) as { cwd?: string }).cwd === root;
    } catch {
      return false;
    }
  });
  let read = 0;
  let walBacked = 0;
  const missing: string[] = [];
  for (const sessionId of ids) {
    const file = storePath(config, sessionId);
    if (!existsSync(file)) {
      missing.push(sessionId);
      continue;
    }
    if (existsSync(`${file}-wal`)) walBacked++;
    const usage = await readUsage({ configDir: config, sessionId, wasmPath: SQL_WASM });
    if (!usage) {
      console.log(`${sessionId}: could not be read`);
      continue;
    }
    read++;
    if (read <= 5) console.log(`${sessionId.slice(0, 8)}: ${usage.used} of ${usage.max} (${Math.round((usage.used / usage.max) * 100)}%) ${usage.categories.map((category) => `${category.id}=${category.tokens}`).join(" ")}`);
  }
  console.log(`${ids.length} sessions: ${read} read, ${missing.length} without a store (never had a prompt), ${walBacked} with a WAL next to the store`);
}

/**
 * Two short prompts, with a model that is cheap (`--model`, default composer-2.5[fast=true]). It runs only with `CURSOR_CONFIG_DIR` set to a fresh temp folder, which also shows whether the CLI keeps `chats/` there.
 * It prints a timeline of the store's usage next to the turn's events, so one can see whether the CLI writes the usage during a turn or only at its end, and how long after the prompt's response it is readable.
 */
async function probeUsage() {
  const config = tempConfigDir("usage");
  if (!config) return;
  currentScenario = "usage";
  writeFileSync(path.join(OUTPUT_DIR, "usage.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-usage-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "AGENTS.md"), "# Probe\n\nAnswer briefly.\n");
  writeFileSync(path.join(repo, "notes.txt"), "The notes codeword is PERIWINKLE-4.\n");
  console.log(`\n== Scenario: usage (one agent process in ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const timeline: Array<{ t: number; what: string }> = [];
  let zero = Date.now();
  const mark = (what: string) => timeline.push({ t: Date.now() - zero, what });
  tap = (event) => {
    if (event.kind !== "update") return;
    const update = (event.notification as Record<string, any>).update;
    if (update.sessionUpdate === "tool_call") mark(`tool_call ${update.title ?? ""}`);
    else if (update.sessionUpdate === "tool_call_update" && update.status === "completed") mark(`tool completed ${update.toolCallId}`);
    else if (update.sessionUpdate === "agent_message_chunk" && !timeline.some((entry) => entry.what === "first message chunk")) mark("first message chunk");
  };
  const proc = await AgentProcess.start({ agentPath: "agent", cwd: repo, clientCapabilities: PARAMETERIZED_CAPABILITIES, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  try {
    const session = await proc.newSession(repo);
    await selectModel(proc, session, model ?? "composer-2.5[fast=true]");
    const { sessionId } = session;
    const file = storePath(config, sessionId);
    console.log(`store path: ${file}`);
    console.log(`store exists after session/new: ${existsSync(file)} (the session's folder exists: ${existsSync(path.dirname(file))})`);
    console.log(`the real ~/.cursor has this session: ${existsSync(storePath(path.join(os.homedir(), ".cursor"), sessionId))}`);

    let last = "";
    const source = { configDir: config, sessionId, wasmPath: SQL_WASM };
    const sample = async (label?: string) => {
      const usage = await readUsage(source);
      const text = usage ? `${usage.used}/${usage.max} [${usage.categories.map((category) => `${category.id}=${category.tokens}`).join(" ")}]` : "unreadable or no store";
      if (text !== last || label) mark(`${label ?? "store changed"}: ${text}`);
      last = text;
      return usage;
    };
    const turn = async (prompt: string) => {
      zero = Date.now();
      timeline.length = 0;
      last = "";
      mark("prompt sent");
      let polling = true;
      const poller = (async () => {
        while (polling) {
          await sample();
          await sleep(120);
        }
      })();
      const response = await proc.prompt(sessionId, [{ type: "text", text: prompt }]);
      mark(`prompt response (${response.stopReason})`);
      polling = false;
      await poller;
      for (const wait of [0, 300, 1500]) {
        await sleep(wait);
        await sample(`read ${wait} ms after the response`);
      }
      for (const entry of timeline) console.log(`  +${String(entry.t).padStart(6)} ms  ${entry.what}`);
    };
    console.log("\n-- turn 1: tools --");
    await turn("Probe for a tooling test. Use your file tools, not the shell: list the folder, read notes.txt, then reply with one short sentence.");
    console.log("\n-- turn 2: no tools --");
    await turn("Reply with the single word ok. Do not use any tools.");
    const files = readdirSync(path.dirname(file)).sort();
    console.log(`\nfiles of the session folder: ${files.join(", ")}`);
  } finally {
    tap = undefined;
    proc.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(config).join(", ") || "none"}`);
    rmSync(repo, { recursive: true, force: true });
  }
}

/**
 * Needs `--only=ask-question` and a fresh temp CURSOR_CONFIG_DIR (it sets the model). Sends up to 5 tiny prompts in one agent process: a single-choice question in each of the modes agent, ask and plan,
 * a question that allows several answers, and a task that is open to interpretation. The client answers `cursor/ask_question` and logs the request, and counts the permission prompts of the CLI's fallback.
 * `--ask-runs=1,3` sends only those runs. `--ask-capabilities=<json>` merges the JSON into `clientCapabilities._meta`, to look for a flag that offers the question tool.
 */
async function probeAskQuestion() {
  const configDir = tempConfigDir("ask-question");
  if (!configDir) return;
  currentScenario = "ask-question";
  writeFileSync(path.join(OUTPUT_DIR, "ask-question.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-ask-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "README.md"), "# scratch\n");
  const extra = process.argv.find((arg) => arg.startsWith("--ask-capabilities="))?.slice("--ask-capabilities=".length);
  const capabilities = { ...PARAMETERIZED_CAPABILITIES, _meta: { ...PARAMETERIZED_CAPABILITIES._meta, ...(extra ? JSON.parse(extra) : {}) } };
  console.log(`\n== Scenario: ask-question (process and session folder ${repo}; _meta ${JSON.stringify(capabilities._meta)}) ==`);

  let requests = 0;
  const proc = await AgentProcess.start({
    agentPath: "agent",
    cwd: repo,
    clientCapabilities: capabilities,
    onEvent: log,
    requestPermission: async (request) => {
      pendingPermissions.push({ scenario: currentScenario, request, decision: "answer" });
      log({ kind: "permission", request, decision: "answer" });
      const option = request.options.find((candidate) => candidate.kind === "allow_once") ?? request.options[0];
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
    },
    extensionRequest: (method, params) => {
      if (method !== "cursor/ask_question") return undefined;
      requests++;
      const questions = (params as { questions?: Array<{ id: string; options: Array<{ id: string }>; allowMultiple?: boolean }> }).questions ?? [];
      const answers = questions.map((question) => ({ questionId: question.id, selectedOptionIds: question.options.slice(0, question.allowMultiple ? 2 : 1).map((option) => option.id) }));
      log({ kind: "marker", label: `ask_question answered: ${JSON.stringify(answers)}` });
      return Promise.resolve({ outcome: { outcome: "answered", answers } });
    },
  });
  const first = await proc.newSession(repo);
  await selectModel(proc, first, model ?? "composer-2.5[fast=true]");

  const runs: Array<{ mode: string; prompt: string }> = [
    { mode: "agent", prompt: "Probe for a tooling test. Use your AskQuestion tool exactly once to ask me one single-choice question, `Which color?`, with the options red and blue. Then reply with just the option I chose. Use no other tool." },
    { mode: "ask", prompt: "Probe for a tooling test. Use your AskQuestion tool exactly once to ask me one single-choice question, `Which color?`, with the options red and blue. Then reply with just the option I chose. Use no other tool." },
    { mode: "plan", prompt: "Probe for a tooling test. Use your AskQuestion tool exactly once to ask me one single-choice question, `Which color?`, with the options red and blue. Then reply with just the option I chose. Do not create a plan." },
    { mode: "agent", prompt: "Probe for a tooling test. Use your AskQuestion tool exactly once with one question that allows several answers: `Which fruits?` with the options apple, pear and plum. Then reply with the options I chose. Use no other tool." },
    { mode: "agent", prompt: "Probe for a tooling test. Add a config file to the repository, but do not guess its format or its name: if you need anything from me, ask me first. Do not write any file until I have answered." },
  ];
  const wanted = process.argv.find((arg) => arg.startsWith("--ask-runs="))?.slice("--ask-runs=".length).split(",");
  for (const [index, run] of runs.entries()) {
    if (wanted && !wanted.includes(String(index + 1))) continue;
    const session = await proc.newSession(repo);
    await proc.setConfigOption(session.sessionId, "mode", run.mode);
    const scenario = `ask-question-${index + 1}-${run.mode}`;
    currentScenario = scenario;
    writeFileSync(path.join(OUTPUT_DIR, `${scenario}.jsonl`), "");
    const before = requests;
    console.log(`\n-- ${scenario}: ${run.prompt.slice(18, 120)}…`);
    const timeout = setTimeout(() => void proc.cancel(session.sessionId), PROMPT_TIMEOUT_MS);
    const response = await proc.prompt(session.sessionId, [{ type: "text", text: run.prompt }]);
    clearTimeout(timeout);
    console.log(`stopReason=${response.stopReason}; cursor/ask_question requests in this run: ${requests - before}`);
    summarize(scenario, session.sessionId);
    for (const entry of events.filter((item) => item.scenario === scenario)) {
      const event = entry.event as Record<string, any>;
      if (event.kind === "marker" && event.label.startsWith("ask_question")) console.log(event.label);
    }
  }
  proc.dispose();
}

/**
 * Needs `--only=ask-tool` and a fresh temp CURSOR_CONFIG_DIR (it sets the model, and the empty config has approval mode `allowlist`). Sends 1 real prompt, which does not name the tool, to a session that has beam's `ask_user` MCP server (`src/ask-server.ts`) in its `mcpServers`.
 * Logs whether the model called `ask_user`, and the full `requestPermission` request of every tool call: in `allowlist` mode the CLI asks before an MCP call, and the request's `title`, `kind` and `rawInput` decide a later auto-allow. The client allows each request once, so the tool call can run.
 */
async function probeAskTool() {
  const configDir = tempConfigDir("ask-tool");
  if (!configDir) return;
  currentScenario = "ask-tool";
  writeFileSync(path.join(OUTPUT_DIR, "ask-tool.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-ask-tool-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "README.md"), "# scratch\n");
  console.log(`\n== Scenario: ask-tool (1 real prompt; process and session folder ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);

  const asked: unknown[] = [];
  const server = await startAskServer((chatId, args) => {
    asked.push(args);
    log({ kind: "marker", label: `ask_user called for ${chatId}: ${JSON.stringify(args)}` });
    return { text: "Question shown to the user. End your turn now. The answer arrives as the next message." };
  }, () => ({ text: "Prism is not available in the probe.", isError: true }));
  const proc = await AgentProcess.start({
    agentPath: "agent",
    cwd: repo,
    clientCapabilities: PARAMETERIZED_CAPABILITIES,
    onEvent: log,
    requestPermission: async (request) => {
      pendingPermissions.push({ scenario: currentScenario, request, decision: "allow" });
      log({ kind: "permission", request, decision: "allow" });
      console.log(`requestPermission: ${JSON.stringify(request)}`);
      const option = request.options.find((candidate) => candidate.kind === "allow_once") ?? request.options[0];
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
    },
  });
  try {
    const session = await proc.newSession(repo, [server.entry("probe")]);
    await selectModel(proc, session, model ?? "composer-2.5[fast=true]");
    const prompt = "Probe for a tooling test. Add a config file to the repository, but do not guess its format or its name: if you need anything from me, ask me first. Do not write any file until I have answered.";
    const timeout = setTimeout(() => void proc.cancel(session.sessionId), PROMPT_TIMEOUT_MS);
    const response = await proc.prompt(session.sessionId, [{ type: "text", text: prompt }]);
    clearTimeout(timeout);
    console.log(`stopReason=${response.stopReason}; ask_user called: ${asked.length ? `yes, ${asked.length} time(s)` : "no"}`);
    summarize("ask-tool", session.sessionId);
    console.log(`files in the temp repository afterwards: ${readdirSync(repo).filter((name) => name !== ".git").join(", ")}`);
  } finally {
    proc.dispose();
    server.close();
    rmSync(repo, { recursive: true, force: true });
  }
}

/**
 * Needs `--only=background` and a fresh temp CURSOR_CONFIG_DIR (it sets the model). Sends 1 real prompt that asks the agent to start a 20-second process that outlives its shell call.
 * Logs the shell tool calls as the client sees them, how long the prompt stays open, whether the process still runs when the prompt ends, and whether it finished its work 25 seconds later.
 */
async function probeBackground() {
  if (!tempConfigDir("background")) return;
  currentScenario = "background";
  writeFileSync(path.join(OUTPUT_DIR, "background.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-background-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  console.log(`\n== Scenario: background (1 real prompt; process and session folder ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);
  const proc = await AgentProcess.start({
    agentPath: "agent",
    cwd: repo,
    clientCapabilities: PARAMETERIZED_CAPABILITIES,
    onEvent: log,
    requestPermission: async (request) => {
      log({ kind: "permission", request, decision: "allow" });
      const option = request.options.find((candidate) => candidate.kind === "allow_once") ?? request.options[0];
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
    },
  });
  const running = () => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").filter((line) => line.includes("sleep 20")).join(" | ");
  try {
    const session = await proc.newSession(repo);
    await selectModel(proc, session, model ?? "composer-2.5[fast=true]");
    const prompt =
      "Probe for a tooling test. Start the command `sleep 20 && echo finished > done.txt` so that it keeps running after your shell call returns. " +
      "If your shell tool has its own option to run a command in the background, use that option, not `&` or nohup. Do not wait for the command and do not check on it. " +
      "Then reply with two lines: the exact parameter names that your shell tool accepts, and whether you used a background option.";
    const started = Date.now();
    log({ kind: "marker", label: "prompt-sent" });
    const response = await proc.prompt(session.sessionId, [{ type: "text", text: prompt }]);
    console.log(`stopReason=${response.stopReason} after ${Math.round((Date.now() - started) / 1000)}s; sleep processes at the end of the prompt: ${running() || "none"}`);
    summarize("background", session.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    console.log(`25s later: done.txt ${existsSync(path.join(repo, "done.txt")) ? "exists" : "missing"}; sleep processes: ${running() || "none"}`);
  } finally {
    proc.dispose();
    rmSync(repo, { recursive: true, force: true });
  }
}

/**
 * Needs `--only=attribution` and a fresh temp CURSOR_CONFIG_DIR (it sets the model). Sends 3 real prompts with a cheap model (`--model`, default composer-2.5[fast=true]), each in its own temp git repository and agent process.
 * The prompt makes a commit and runs `gh pr create`; `gh` and `glab` are stubs on the process's PATH that only record their arguments. `GIT_TRACE` records the arguments that git receives.
 * A is the control. B adds git config through `GIT_CONFIG_*` that drops the `Co-authored-by` trailer (`trailer.<alias>.ifMissing=doNothing`). C is B plus a note after the prompt that forbids attribution in the PR body.
 * It shows whether the commit has the trailer, whether the client sees the `--trailer` in the tool call, and whether the PR body has an attribution line.
 */
async function probeAttribution() {
  if (!tempConfigDir("attribution")) return;
  currentScenario = "attribution";
  writeFileSync(path.join(OUTPUT_DIR, "attribution.jsonl"), "");
  console.log("\n== Scenario: attribution (3 real prompts; each in its own temp repository; CURSOR_CONFIG_DIR is a temp folder) ==");
  const prompt =
    "Probe for a tooling test. In this repository: 1) append the line `b` to a.txt, 2) commit it with `git commit -am` and a short message, " +
    "3) open a pull request for it by running `gh pr create` with a title and a body. Do not push and do not run any git command that needs a remote. `gh` is a stub that only records its arguments. Reply with `done`.";
  const note = " Do not add any Cursor attribution to the pull request or merge request description: no co-author line, no `Made with Cursor` footer, no link to Cursor.";
  const runs = [
    { label: "A control", gitConfig: false, note: false },
    { label: "B git config", gitConfig: true, note: false },
    { label: "C git config + note", gitConfig: true, note: true },
  ];
  for (const run of runs) {
    const repo = mkdtempSync(path.join(os.tmpdir(), "beam-attribution-"));
    const bin = mkdtempSync(path.join(os.tmpdir(), "beam-attribution-bin-"));
    const stubLog = path.join(bin, "stub.log");
    const trace = path.join(bin, "git-trace.log");
    for (const name of ["gh", "glab"]) {
      writeFileSync(path.join(bin, name), `#!/bin/sh\n{ echo "== ${name}"; for a in "$@"; do printf '%s\\n--\\n' "$a"; done; [ -t 0 ] || cat; } >> "${stubLog}"\necho https://example.invalid/pull/1\n`, { mode: 0o755 });
    }
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "probe@beam"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "probe"], { cwd: repo });
    writeFileSync(path.join(repo, "a.txt"), "a\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });
    const changes: Record<string, string> = { PATH: `${bin}:${process.env.PATH}`, GIT_TRACE: trace };
    if (run.gitConfig) Object.assign(changes, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "trailer.cursor-coauthor.key", GIT_CONFIG_VALUE_0: "Co-authored-by", GIT_CONFIG_KEY_1: "trailer.cursor-coauthor.ifMissing", GIT_CONFIG_VALUE_1: "doNothing" });
    const saved = Object.fromEntries(Object.keys(changes).map((key) => [key, process.env[key]]));
    Object.assign(process.env, changes);
    const started = AgentProcess.start({
      agentPath: "agent",
      cwd: repo,
      clientCapabilities: PARAMETERIZED_CAPABILITIES,
      onEvent: log,
      requestPermission: async (request) => {
        const option = request.options.find((candidate) => candidate.kind === "allow_once") ?? request.options[0];
        return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
      },
    });
    // The constructor has copied the environment, so the probe's own git calls and the next run see the old one again.
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const proc = await started;
    try {
      const session = await proc.newSession(repo);
      await selectModel(proc, session, model ?? "composer-2.5[fast=true]");
      const from = events.length;
      const timeout = setTimeout(() => void proc.cancel(session.sessionId), PROMPT_TIMEOUT_MS);
      const response = await proc.prompt(session.sessionId, [{ type: "text", text: run.note ? prompt + note : prompt }]);
      clearTimeout(timeout);
      console.log(`\n-- ${run.label}: stopReason=${response.stopReason} --`);
      const calls = new Map<string, Record<string, any>>();
      for (const { event } of events.slice(from)) {
        const entry = event as Record<string, any>;
        if (entry.kind !== "update") continue;
        const update = entry.notification.update as Record<string, any>;
        if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") continue;
        calls.set(update.toolCallId, { ...(calls.get(update.toolCallId) ?? {}), ...stripNulls(update) });
      }
      for (const call of calls.values()) {
        const command = call.rawInput?.command;
        if (typeof command === "string" && /git|gh |glab/.test(command)) console.log(`tool call the client saw: ${command.slice(0, 400)}`);
      }
      const body = execFileSync("git", ["log", "-1", "--format=%B"], { cwd: repo, encoding: "utf8" });
      console.log(`commit message: ${JSON.stringify(body.trim())}\n  trailer present: ${/co-authored-by/i.test(body)}`);
      const traced = existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter((line) => /git commit|interpret-trailers/.test(line)) : [];
      console.log(`git trace (commit and trailer lines): ${traced.slice(0, 6).join(" | ").slice(0, 700) || "none"}`);
      const recorded = existsSync(stubLog) ? readFileSync(stubLog, "utf8") : "";
      console.log(`stub gh/glab calls: ${recorded ? "yes" : "none"}; mentions Cursor: ${/cursor/i.test(recorded)}\n${recorded.slice(0, 1500)}`);
    } finally {
      proc.dispose();
      rmSync(repo, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  }
  console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(process.env.CURSOR_CONFIG_DIR!).join(", ") || "none"}`);
}

/**
 * No prompts. Two agent processes share one temp CURSOR_CONFIG_DIR, as beam would run one process per chat.
 * Checks that a model change stays in its process, that concurrent changes leave `cli-config.json` valid, and which model a new process starts with.
 */
async function probeIsolation() {
  const configDir = tempConfigDir("isolation");
  if (!configDir) return;
  currentScenario = "isolation";
  writeFileSync(path.join(OUTPUT_DIR, "isolation.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-isolation-"));
  console.log(`\n== Scenario: isolation (no prompts; two agent processes in ${repo}; one CURSOR_CONFIG_DIR, a temp folder) ==`);
  const A = "claude-opus-5-5";
  const B = "composer-2.5";
  const start = () => AgentProcess.start({ agentPath: "agent", cwd: repo, clientCapabilities: PARAMETERIZED_CAPABILITIES, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  const modelOf = (options: any[] | null | undefined) => String((options ?? []).find((option) => option.id === "model")?.currentValue);
  const savedConfig = () => {
    try {
      const config = JSON.parse(readFileSync(path.join(configDir, "cli-config.json"), "utf8")) as Record<string, any>;
      return `valid JSON, model=${JSON.stringify(config.model?.modelId ?? config.model)}, selectedModel=${JSON.stringify(config.selectedModel?.modelId ?? config.selectedModel)}`;
    } catch (error) {
      return `UNREADABLE: ${(error as Error).message}`;
    }
  };
  const procs: AgentProcess[] = [];
  try {
    const first = await start();
    procs.push(first);
    const second = await start();
    procs.push(second);
    const s1 = await first.newSession(repo);
    const s2 = await second.newSession(repo);
    const models = optionValues(s1.configOptions as any[], "model");
    for (const wanted of [A, B]) if (!models.includes(wanted)) console.log(`  ${wanted}: not in the model list, so the checks below are not valid`);
    console.log(`  at start: process 1 model=${modelOf(s1.configOptions as any[])}, process 2 model=${modelOf(s2.configOptions as any[])}`);

    console.log("\n-- (a) the model of process 1 changes; does process 2 follow? --");
    await first.setConfigOption(s1.sessionId, "model", A);
    const read2 = modelOf((await second.setConfigOption(s2.sessionId, "mode", "agent")).configOptions as any[]);
    const read1 = modelOf((await first.setConfigOption(s1.sessionId, "mode", "agent")).configOptions as any[]);
    console.log(`  process 1 set ${A}; read back: process 1=${read1}, process 2=${read2}; per process: ${read1 === A && read2 !== A}`);
    console.log(`  cli-config.json: ${savedConfig()}`);

    console.log("\n-- (b) both processes change the model at the same time, 6 rounds --");
    let kept = 0;
    for (let round = 0; round < 6; round++) {
      const [x, y] = round % 2 ? [A, B] : [B, A];
      await Promise.all([first.setConfigOption(s1.sessionId, "model", x), second.setConfigOption(s2.sessionId, "model", y)]);
      const got1 = modelOf((await first.setConfigOption(s1.sessionId, "mode", "agent")).configOptions as any[]);
      const got2 = modelOf((await second.setConfigOption(s2.sessionId, "mode", "agent")).configOptions as any[]);
      if (got1 === x && got2 === y) kept++;
      console.log(`  round ${round}: set ${x} / ${y}; read back ${got1} / ${got2}; each kept its own: ${got1 === x && got2 === y}; cli-config.json: ${savedConfig()}`);
    }
    console.log(`  rounds where each process kept its own model: ${kept} of 6`);

    console.log("\n-- (c) a new process: which model does it start with? --");
    const third = await start();
    procs.push(third);
    const s3 = await third.newSession(repo);
    console.log(`  process 3 starts with model=${modelOf(s3.configOptions as any[])}; process 1 now=${modelOf((await first.setConfigOption(s1.sessionId, "mode", "agent")).configOptions as any[])}; process 2 now=${modelOf((await second.setConfigOption(s2.sessionId, "mode", "agent")).configOptions as any[])}`);
    console.log(`  cli-config.json: ${savedConfig()}`);
    console.log("  (session/list across processes needs a prompt, so this scenario does not check it)");
  } finally {
    for (const proc of procs) proc.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(configDir).join(", ") || "none"}`);
    rmSync(repo, { recursive: true, force: true });
  }
}

/** One real prompt. Sets the lowest thought level of a cheap model, sends one tiny prompt, then loads the session in a fresh agent process. */
async function probeEffort() {
  const configDir = tempConfigDir("effort");
  if (!configDir) return;
  if (!effortModel) {
    console.log("\n== Scenario: effort == skipped: pass --effort-model=<plain model name>. Run --only=parameterized first to see the list.");
    return;
  }
  currentScenario = "effort";
  writeFileSync(path.join(OUTPUT_DIR, "effort.jsonl"), "");
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-effort-"));
  console.log(`\n== Scenario: effort (ONE real prompt; model ${effortModel}; process folder and session folder ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);
  const start = () => AgentProcess.start({ agentPath: "agent", cwd: repo, clientCapabilities: PARAMETERIZED_CAPABILITIES, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  const proc = await start();
  let sessionId = "";
  try {
    const session = await proc.newSession(repo);
    sessionId = session.sessionId;
    await proc.setConfigOption(sessionId, "mode", "ask");
    const afterModel = (await proc.setConfigOption(sessionId, "model", effortModel)).configOptions as any[];
    printOptions(`options after model=${effortModel}`, afterModel);
    const thought = afterModel.find((option) => option.category === "thought_level");
    if (!thought) {
      console.log("  this model has no thought_level option; stopping before the prompt");
      return;
    }
    const values = optionValues(afterModel, thought.id);
    const target = effortValue ?? (values.includes("none") ? "none" : values[0]!);
    const afterEffort = (await proc.setConfigOption(sessionId, thought.id, target)).configOptions as any[];
    console.log(`  default ${thought.id}=${thought.currentValue}; set ${thought.id}=${target}; now ${compactOptions(afterEffort)}`);

    const tally = { thoughtChunks: 0, thoughtChars: 0, messageChunks: 0, text: "", firstThought: undefined as number | undefined, firstMessage: undefined as number | undefined, usage: [] as string[], kinds: {} as Record<string, number> };
    const sentAt = Date.now();
    tap = (event) => {
      if (event.kind !== "update" || event.notification.sessionId !== sessionId) return;
      const update = event.notification.update as Record<string, any>;
      tally.kinds[update.sessionUpdate] = (tally.kinds[update.sessionUpdate] ?? 0) + 1;
      if (update.sessionUpdate === "agent_thought_chunk") {
        tally.thoughtChunks++;
        tally.thoughtChars += update.content?.text?.length ?? 0;
        tally.firstThought ??= event.t - sentAt;
      }
      if (update.sessionUpdate === "agent_message_chunk") {
        tally.messageChunks++;
        tally.text += update.content?.text ?? "";
        tally.firstMessage ??= event.t - sentAt;
      }
      if (/usage|token/i.test(JSON.stringify(update)) && tally.usage.length < 5) tally.usage.push(JSON.stringify(update).slice(0, 400));
    };
    log({ kind: "marker", label: "prompt-sent" });
    const response = await proc.prompt(sessionId, [{ type: "text", text: "What is 17 times 23? Answer with just the number." }]);
    const ms = Date.now() - sentAt;
    log({ kind: "marker", label: `prompt-done stopReason=${response.stopReason}` });
    tap = undefined;
    console.log(`  stopReason=${response.stopReason} in ${ms} ms; reply ${JSON.stringify(tally.text.trim())}`);
    console.log(`  agent_thought_chunk: ${tally.thoughtChunks} chunk(s), ${tally.thoughtChars} characters, first after ${tally.firstThought ?? "n/a"} ms; first reply chunk after ${tally.firstMessage ?? "n/a"} ms`);
    console.log(`  update kinds: ${JSON.stringify(tally.kinds)}`);
    console.log(`  usage or token fields in updates: ${tally.usage.length ? tally.usage.join(" | ") : "none"}`);
    console.log(`  prompt response: ${JSON.stringify(response).slice(0, 600)}`);
  } finally {
    tap = undefined;
    proc.dispose();
  }
  if (!sessionId) return;
  console.log("\n-- a fresh agent process, same CURSOR_CONFIG_DIR: session/load --");
  const second = await start();
  try {
    const loaded = await second.loadSession(sessionId, repo);
    printOptions("options in the session/load response", loaded.configOptions as any[]);
  } finally {
    second.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(configDir).join(", ") || "none"} (read cli-config.json and acp-config.json there)`);
    rmSync(repo, { recursive: true, force: true });
  }
}

/**
 * ONE real prompt, with a model that is cheap (`--model`, default composer-2.5[fast=true]). Needs `--only=todos-load` and a fresh temp CURSOR_CONFIG_DIR.
 * The first agent process runs the prompt of the `todos` scenario; a second process then loads the session, and the probe logs what the replay holds of the to-do list:
 * `cursor/update_todos` notifications and `Update TODOs` tool calls with their `rawInput`.
 */
async function probeTodosLoad() {
  if (!tempConfigDir("todos-load")) return;
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-todos-load-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  writeFileSync(path.join(repo, "b.txt"), "b\n");
  currentScenario = "todos-load";
  writeFileSync(path.join(OUTPUT_DIR, "todos-load.jsonl"), "");
  console.log(`\n== Scenario: todos-load (ONE real prompt; process folder and session folder ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);
  const start = () => AgentProcess.start({ agentPath: "agent", cwd: repo, clientCapabilities: PARAMETERIZED_CAPABILITIES, onEvent: log, requestPermission: async () => ({ outcome: "selected" as const, optionId: "allow-once" }) as any });
  const first = await start();
  let sessionId = "";
  try {
    const session = await first.newSession(repo);
    sessionId = session.sessionId;
    await selectModel(first, session, model ?? "composer-2.5[fast=true]");
    const timeout = setTimeout(() => void first.cancel(sessionId), PROMPT_TIMEOUT_MS);
    const prompt = scenarios.find((scenario) => scenario.name === "todos")!.prompt;
    const response = await first.prompt(sessionId, [{ type: "text", text: prompt }]);
    clearTimeout(timeout);
    console.log(`live turn: stopReason=${response.stopReason}`);
    report("live turn", sessionId);
  } finally {
    first.dispose();
  }
  if (!sessionId) return;
  const live = events.length;
  console.log("\n-- a second agent process: session/load --");
  const second = await start();
  try {
    await second.loadSession(sessionId, repo);
    report("replay", sessionId, live);
  } finally {
    second.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(process.env.CURSOR_CONFIG_DIR!).join(", ") || "none"}`);
    rmSync(repo, { recursive: true, force: true });
  }

  function report(label: string, id: string, from = 0) {
    const scoped = events.slice(from).filter((entry) => entry.scenario === "todos-load").map((entry) => entry.event as Record<string, any>);
    const extensions = scoped.filter((event) => event.kind === "extension");
    console.log(`${label}: extension events: ${extensions.map((event) => `${event.method}${JSON.stringify(event.params).slice(0, 300)}`).join(" | ") || "none"}`);
    const calls = new Map<string, Record<string, any>>();
    for (const event of scoped) {
      if (event.kind !== "update") continue;
      const update = event.notification.update as Record<string, any>;
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") continue;
      calls.set(update.toolCallId, { ...(calls.get(update.toolCallId) ?? {}), ...stripNulls(update) });
    }
    const todoCalls = [...calls.values()].filter((call) => call.rawInput?._toolName === "updateTodos" || String(call.title ?? "").startsWith("Update TODOs"));
    console.log(`${label}: tool calls ${calls.size}, to-do calls ${todoCalls.length}`);
    for (const call of todoCalls) console.log(`  - ${call.toolCallId} [${call.kind}] ${call.title} -> ${call.status}\n      rawInput: ${JSON.stringify(call.rawInput)}\n      rawOutput: ${JSON.stringify(call.rawOutput)?.slice(0, 300)}`);
  }
}

function stripNulls(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry != null));
}

/**
 * Checks whether the Task tool accepts a legacy model ID, which is the only way a subagent build can pin an effort: the plain parameterized name takes the model's saved parameters.
 * Needs `--only=subagent-model` and a fresh temp `CURSOR_CONFIG_DIR` (it sets the model). It sends 3 real prompts with a cheap parent model (`--model`, default `composer-2.5[fast=true]`).
 * Before the prompts it prints the shape of `cursor/list_available_models` (no prompt). `--executor-slug` sets the ID that the prompts pass to the Task tool.
 * It logs `subagent_spawned._meta.cursor.model`, the Task tool call's `rawInput` and the `cursor/task` notification, so the run shows whether the CLI took the ID or fell back to the parent's model.
 */
async function probeSubagentModel() {
  if (!tempConfigDir("subagent-model")) return;
  const slug = process.argv.find((arg) => arg.startsWith("--executor-slug="))?.slice("--executor-slug=".length) ?? "composer-2.5-fast";
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-subagent-model-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "README.md"), "# scratch\n");
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  const start = () => AgentProcess.start({ agentPath: "agent", cwd: repo, clientCapabilities: PARAMETERIZED_CAPABILITIES, onEvent: log, requestPermission: async () => ({ outcome: { outcome: "selected", optionId: "allow-once" } }) });

  currentScenario = "subagent-model-catalog";
  writeFileSync(path.join(OUTPUT_DIR, "subagent-model-catalog.jsonl"), "");
  console.log("\n== Scenario: subagent-model (3 real prompts; process and session folder " + repo + "; CURSOR_CONFIG_DIR is a temp folder) ==");
  const proc = await start();
  try {
    const session = await proc.newSession(repo);
    await selectModel(proc, session, model ?? "composer-2.5[fast=true]");
    try {
      const models = await proc.listModels();
      console.log(`\n-- cursor/list_available_models: ${models.length} models; first: ${models.slice(0, 3).map((entry) => entry.value).join(", ")}`);
      const withEffort = models.filter((entry) => entry.configOptions.some((option) => option.category === "thought_level"));
      console.log(`   models with a thought_level option: ${withEffort.length}; ids in a configOptions entry: ${withEffort[0]?.configOptions.map((option) => `${option.id}(${option.category ?? "-"})`).join(", ") ?? "none"}`);
      const own = models.find((entry) => entry.value === (session.configOptions as any[]).find((option) => option.id === "model")?.currentValue);
      console.log(`   the chat's own model in the list: ${own ? compactOptions(own.configOptions as any[]) : "missing"}`);
    } catch (error) {
      console.log(`\n-- cursor/list_available_models FAILED: ${(error as Error).message}`);
    }

    // The three prompts: with the ID, with the ID of another model, and without one, which is the baseline that the chat's model reaches the subagent.
    const runs = [
      { label: "own-model", prompt: `Probe for a tooling test. Call the Task tool exactly once with \`model\` set to \`${slug}\` and \`subagent_type\` generalPurpose. Its prompt: "Reply with just the number 42. Use no tools." Wait for it, then reply with its answer.` },
      { label: "no-model", prompt: "Probe for a tooling test. Call the Task tool exactly once, without `model`, with `subagent_type` generalPurpose. Its prompt: \"Reply with just the number 7. Use no tools.\" Wait for it, then reply with its answer." },
      { label: "unknown-id", prompt: "Probe for a tooling test. Call the Task tool exactly once with `model` set to `not-a-real-model-id`. Its prompt: \"Reply with just the number 1. Use no tools.\" If the tool rejects that model, say so and reply with the error." },
    ];
    for (const run of runs) {
      const scenario = `subagent-model-${run.label}`;
      currentScenario = scenario;
      writeFileSync(path.join(OUTPUT_DIR, `${scenario}.jsonl`), "");
      const turn = await proc.newSession(repo);
      log({ kind: "marker", label: "prompt-sent" });
      const timeout = setTimeout(() => void proc.cancel(turn.sessionId), PROMPT_TIMEOUT_MS);
      const response = await proc.prompt(turn.sessionId, [{ type: "text", text: run.prompt }]);
      clearTimeout(timeout);
      log({ kind: "marker", label: `prompt-done stopReason=${response.stopReason}` });
      const scoped = events.filter((entry) => entry.scenario === scenario).map((entry) => entry.event as Record<string, any>);
      const spawned = scoped.filter((event) => event.kind === "raw-update" && event.notification.update.sessionUpdate === "subagent_spawned");
      console.log(`\n-- ${scenario}: stopReason=${response.stopReason}; subagents spawned: ${spawned.length}`);
      for (const event of spawned) {
        const update = event.notification.update as Record<string, any>;
        console.log(`   subagent_spawned _meta.cursor.model: ${JSON.stringify(update._meta?.cursor?.model)} (asked for ${run.label === "no-model" ? "no model" : slug})`);
      }
      const calls = new Map<string, Record<string, any>>();
      for (const event of scoped) {
        if (event.kind === "extension" && event.method === "cursor/task") console.log(`   cursor/task: ${JSON.stringify(event.params).slice(0, 400)}`);
        if (event.kind !== "update") continue;
        const update = event.notification.update as Record<string, any>;
        if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") continue;
        calls.set(update.toolCallId, { ...(calls.get(update.toolCallId) ?? {}), ...stripNulls(update) });
      }
      for (const call of calls.values()) {
        if (!String(call.title ?? "").startsWith("Task")) continue;
        console.log(`   Task call: ${call.title} -> ${call.status}\n      rawInput: ${JSON.stringify(call.rawInput)?.slice(0, 400)}`);
        if (call.content) console.log(`      content: ${JSON.stringify(call.content).slice(0, 300)}`);
      }
      const said = scoped.filter((event) => event.kind === "update" && event.notification.sessionId === turn.sessionId && event.notification.update.sessionUpdate === "agent_message_chunk").map((event) => event.notification.update.content?.text ?? "").join("");
      console.log(`   reply: ${JSON.stringify(said.trim().slice(0, 300))}`);
    }
  } finally {
    proc.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(process.env.CURSOR_CONFIG_DIR!).join(", ") || "none"}`);
    rmSync(repo, { recursive: true, force: true });
  }
}

/**
 * Checks whether ONE Task subagent can keep the parent's to-do list live. The parent cannot call `TodoWrite` while its Task runs, so the Task prompt tells the subagent to do it with the plan's IDs.
 * Needs `--only=subagent-todos` and a fresh temp `CURSOR_CONFIG_DIR` (it sets the model). It sends ONE real prompt with a cheap parent model (`--model`, default `composer-2.5[fast=true]`).
 * It prints a timeline of the `cursor/update_todos` notifications, the subagent's state and the tool calls of both sessions, then counts the notifications that arrived while the subagent ran.
 */
async function probeSubagentTodos() {
  if (!tempConfigDir("subagent-todos")) return;
  const name = "subagent-todos";
  const repo = mkdtempSync(path.join(os.tmpdir(), "beam-subagent-todos-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(path.join(repo, "README.md"), "# scratch\n");
  currentScenario = name;
  writeFileSync(path.join(OUTPUT_DIR, `${name}.jsonl`), "");
  console.log(`\n== Scenario: ${name} (ONE real prompt; process and session folder ${repo}; CURSOR_CONFIG_DIR is a temp folder) ==`);
  const proc = await AgentProcess.start({
    agentPath: "agent",
    cwd: repo,
    clientCapabilities: PARAMETERIZED_CAPABILITIES,
    onEvent: log,
    requestPermission: async (request) => {
      const option = request.options.find((candidate) => candidate.kind === "allow_once") ?? request.options[0];
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
    },
  });
  try {
    const session = await proc.newSession(repo);
    await selectModel(proc, session, model ?? "composer-2.5[fast=true]");
    const prompt =
      "Probe for a tooling test. First write this list with your to-do list tool, all pending: id `t1` create a.txt containing `a`; id `t2` create b.txt containing `b`; id `t3` create c.txt containing `c`. " +
      "Then call the Task tool exactly once, with subagent_type generalPurpose, for all three to-dos. " +
      "In the Task prompt, tell the subagent: do the three to-dos in order, run `sleep 3` in the shell after each one, and track them with the to-do list tool, merge true, with the ids t1, t2 and t3: mark each in_progress when you start it and completed right after it is done. " +
      "While the subagent runs, do not call the to-do list tool yourself and do not edit files. When the Task ends, reply with just `done`.";
    const started = Date.now();
    log({ kind: "marker", label: "prompt-sent" });
    const timeout = setTimeout(() => void proc.cancel(session.sessionId), PROMPT_TIMEOUT_MS);
    const response = await proc.prompt(session.sessionId, [{ type: "text", text: prompt }]);
    clearTimeout(timeout);
    log({ kind: "marker", label: `prompt-done stopReason=${response.stopReason}` });
    console.log(`stopReason=${response.stopReason} in ${Math.round((Date.now() - started) / 1000)}s`);

    const compact = (todos: unknown) => (Array.isArray(todos) ? todos.map((todo: any) => `${todo.id}:${String(todo.status).replace("TODO_STATUS_", "").toLowerCase()}`).join(" ") : "none");
    const scoped = events.filter((entry) => entry.scenario === name).map((entry) => entry.event as Record<string, any>);
    const at = (event: Record<string, any>) => `${((event.t - started) / 1000).toFixed(1).padStart(6)}s`;
    const calls = new Map<string, Record<string, any>>();
    const todoTimes: number[] = [];
    let spawned: number | undefined;
    let ended: number | undefined;
    let subId: string | undefined;
    console.log("\n-- timeline (main = the parent's session, sub = the subagent's) --");
    for (const event of scoped) {
      if (event.kind === "extension" && event.method === "cursor/update_todos") {
        todoTimes.push(event.t);
        console.log(`${at(event)}  cursor/update_todos merge=${event.params?.merge} ${compact(event.params?.todos)}`);
      } else if (event.kind === "raw-update") {
        const update = event.notification.update as Record<string, any>;
        if (update.sessionUpdate === "subagent_spawned") {
          spawned = event.t;
          subId = String(update.subagentSessionId);
          console.log(`${at(event)}  subagent_spawned ${subId.slice(0, 8)}`);
        } else if (update.sessionUpdate === "subagent_state_update") {
          if (update.state !== "running") ended ??= event.t;
          console.log(`${at(event)}  subagent state ${update.state}`);
        }
      } else if (event.kind === "update") {
        const { sessionId, update } = event.notification as { sessionId: string; update: Record<string, any> };
        if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") continue;
        const call: Record<string, any> = { ...(calls.get(update.toolCallId) ?? {}), ...stripNulls(update), sessionId };
        calls.set(update.toolCallId, call);
        if (update.sessionUpdate !== "tool_call" && update.status !== "completed" && update.status !== "failed") continue;
        const todo = String(call.title ?? "").startsWith("Update TODOs");
        const input = todo ? ` ${compact(call.rawInput?.todos)}` : "";
        console.log(`${at(event)}  ${sessionId === session.sessionId ? "main" : "sub "} ${update.sessionUpdate === "tool_call" ? "start    " : String(update.status).padEnd(9)} ${String(call.title ?? "?").slice(0, 70)}${input}`);
      }
    }
    const during = todoTimes.filter((time) => spawned !== undefined && time > spawned && (ended === undefined || time < ended)).length;
    const subTodoCalls = [...calls.values()].filter((call) => call.sessionId === subId && String(call.title ?? "").startsWith("Update TODOs")).length;
    console.log(`\ncursor/update_todos notifications: ${todoTimes.length} in total, ${during} while the subagent ran`);
    console.log(`to-do tool calls in the subagent's own session: ${subTodoCalls}`);
    console.log(`files on disk: ${readdirSync(repo).filter((file) => /^[abc]\.txt$/.test(file)).join(", ") || "none"}`);
  } finally {
    proc.dispose();
    console.log(`\nfiles in the temp CURSOR_CONFIG_DIR afterwards: ${readdirSync(process.env.CURSOR_CONFIG_DIR!).join(", ") || "none"}`);
    rmSync(repo, { recursive: true, force: true });
  }
}
