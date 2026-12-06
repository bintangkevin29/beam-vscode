import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { AgentExitError, AgentProcess, cliCall, isCliTooOld, parseCliAccount, readCliVersion, readSavedParameters, withoutCoauthorTrailer, type AgentEvent, type AgentOptions } from "../src/acp/agent";

test("cliCall goes through cmd.exe on Windows and quotes only what needs it", () => {
  const env = { NODE_USE_SYSTEM_CA: "1" };
  assert.deepEqual(cliCall("agent", ["acp"], "darwin"), { file: "agent", args: ["acp"], shell: false, env });
  assert.deepEqual(cliCall("C:\\Users\\a\\agent.cmd", ["acp"], "win32"), { file: "C:\\Users\\a\\agent.cmd acp", args: [], shell: true, env });
  assert.equal(cliCall("C:\\Program Files (x86)\\agent.cmd", ["mcp", "enable", "a&b"], "win32").file, '"C:\\Program Files (x86)\\agent.cmd" mcp enable "a&b"');
  assert.throws(() => cliCall("agent", ["mcp", "enable", "%PATH%"], "win32"));
  assert.throws(() => cliCall("agent", ["mcp", "enable", "a!b"], "win32"));
  assert.throws(() => cliCall("agent", ["mcp", "enable", 'a"&calc'], "win32"));
});

test("a CLI index.js runs on the editor's own Node, with any argument, on every platform", async () => {
  assert.deepEqual(cliCall("C:\\a\\index.js", ["mcp", "enable", 'a"!%'], "win32"), { file: process.execPath, args: ["C:\\a\\index.js", "mcp", "enable", 'a"!%'], shell: false, env: { NODE_USE_SYSTEM_CA: "1", ELECTRON_RUN_AS_NODE: "1", CURSOR_INVOKED_AS: "agent" } });
  const dir = mkdtempSync(path.join(os.tmpdir(), "beam-cli-js-"));
  try {
    const index = path.join(dir, "index.js");
    writeFileSync(index, 'console.log(process.argv[2] === "--version" && process.env.CURSOR_INVOKED_AS === "agent" ? "2026.10.22-test" : "wrong");\n');
    assert.equal(await readCliVersion(index), "2026.10.22-test");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const fakeAgent = path.join(import.meta.dirname, "fake-agent.mjs");
const folder = mkdtempSync(path.join(os.tmpdir(), "beam-agent-test-"));
after(() => rmSync(folder, { recursive: true, force: true }));

function start(options: Partial<AgentOptions> = {}): { agent: Promise<AgentProcess>; events: AgentEvent[]; exited: Promise<AgentEvent> } {
  const events: AgentEvent[] = [];
  let onExit!: (event: AgentEvent) => void;
  const exited = new Promise<AgentEvent>((resolve) => (onExit = resolve));
  const agent = AgentProcess.start({
    agentPath: fakeAgent,
    cwd: folder,
    requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    ...options,
    onEvent: (event) => {
      events.push(event);
      if (event.kind === "exit") onExit(event);
    },
  });
  return { agent, events, exited };
}

test("the version check reads `agent --version` and refuses only a dated version older than the minimum", async () => {
  assert.equal(await readCliVersion(fakeAgent), "2026.10.22-fake");
  assert.equal(isCliTooOld("2026.10.14-941492e"), true);
  assert.equal(isCliTooOld("agent 2026.9.30-abc"), true);
  assert.equal(isCliTooOld("2026.10.19-6bbf2c4"), false);
  assert.equal(isCliTooOld("2026.10.22-27dcf5f"), false);
  assert.equal(isCliTooOld("2027.1.2-abc"), false);
  assert.equal(isCliTooOld("1.2.3"), false);
});

test("withoutCoauthorTrailer appends the git config after the entries that the environment holds, and git drops the trailer with it", () => {
  const env = withoutCoauthorTrailer({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "x", KEEP: "1" });
  assert.equal(env.KEEP, "1");
  assert.equal(env.GIT_CONFIG_COUNT, "3");
  assert.equal(env.GIT_CONFIG_KEY_0, "user.name");
  assert.equal(env.GIT_CONFIG_KEY_1, "trailer.beam-coauthor.key");
  assert.equal(env.GIT_CONFIG_VALUE_2, "doNothing");
  assert.equal(withoutCoauthorTrailer({}).GIT_CONFIG_COUNT, "2");
  // A test run inside a beam agent inherits beam's own GIT_CONFIG_* (which already drops the trailer), so the baseline must not.
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_CONFIG_")));
  const git = (extra: NodeJS.ProcessEnv, trailer: string) =>
    execFileSync("git", ["interpret-trailers", "--trailer", trailer], { input: "msg\n", encoding: "utf8", env: { ...base, ...extra } });
  const cursor = "Co-authored-by: Cursor <cursoragent@cursor.com>";
  assert.match(git({}, cursor), /Co-authored-by/);
  assert.doesNotMatch(git(withoutCoauthorTrailer({}), cursor), /Co-authored-by/);
  assert.match(git(withoutCoauthorTrailer({}), "Signed-off-by: a <a@a>"), /Signed-off-by/);
});

test("readSavedParameters reads `modelParameters` of cli-config.json and gives an empty answer for a missing or broken file", async () => {
  const dir = mkdtempSync(path.join(folder, "cfg-"));
  assert.deepEqual(await readSavedParameters(dir), {});
  writeFileSync(path.join(dir, "cli-config.json"), JSON.stringify({ modelParameters: { "claude-opus-5-5": [{ id: "effort", value: "max" }, { id: "x" }, 3], "gpt-5-mini": [], bad: "no" } }));
  assert.deepEqual(await readSavedParameters(dir), { "claude-opus-5-5": [{ id: "effort", value: "max" }], "gpt-5-mini": [], bad: [] });
  writeFileSync(path.join(dir, "cli-config.json"), "{ not json");
  assert.deepEqual(await readSavedParameters(dir), {});
});

test("a prompt fails with the exit code when the CLI exits during the turn", async () => {
  const { agent: starting, events, exited } = start();
  const agent = await starting;
  const { sessionId } = await agent.newSession(folder);

  const error = await agent.prompt(sessionId, [{ type: "text", text: "please crash" }]).then(
    () => undefined,
    (rejection: unknown) => rejection,
  );
  assert.ok(error instanceof AgentExitError);
  assert.equal(error.code, 3);
  assert.equal(error.message, "The Cursor CLI exited with code 3.");
  assert.deepEqual(await exited, { kind: "exit", code: 3, signal: null });
  assert.ok(events.some((event) => event.kind === "update" && event.notification.update.sessionUpdate === "agent_message_chunk"));
  await assert.rejects(agent.newSession(folder), AgentExitError);
});

type Select = { id: string; category?: string; currentValue: string; options: Array<{ value: string }> };
const selects = (options: unknown): Select[] => options as Select[];
const summary = (options: unknown) => selects(options).map((option) => `${option.id}${option.category ? `(${option.category})` : ""}=${option.currentValue}`).join(" ");
const textOf = (events: AgentEvent[], sessionId: string) =>
  events.flatMap((event) => (event.kind === "update" && event.notification.sessionId === sessionId && event.notification.update.sessionUpdate === "agent_message_chunk" && event.notification.update.content.type === "text" ? [event.notification.update.content.text] : [])).join("");

test("the parameterized model picker lists plain model names and adds the parameters of the selected model", async () => {
  const { agent: starting } = start();
  const agent = await starting;
  const { sessionId, configOptions } = await agent.newSession(folder);
  assert.equal(summary(configOptions), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  assert.deepEqual(selects(configOptions)[1]?.options.map((option) => option.value), ["fake-model", "composer-2.5"]);

  const composer = await agent.setConfigOption(sessionId, "model", "composer-2.5");
  assert.equal(summary(composer.configOptions), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=false");
  const fast = await agent.setConfigOption(sessionId, "fast", "true");
  assert.equal(summary(fast.configOptions), "mode(mode)=agent model(model)=composer-2.5 fast(model_config)=true");
  const back = await agent.setConfigOption(sessionId, "model", "fake-model");
  assert.equal(summary(back.configOptions), "mode(mode)=agent model(model)=fake-model effort(thought_level)=medium fast(model_config)=false");
  agent.dispose();
});

test("the CLI rejects an unlisted model, an unlisted value and a parameter that the model doesn't have, with -32602", async () => {
  const { agent: starting } = start();
  const agent = await starting;
  const { sessionId } = await agent.newSession(folder);
  await agent.setConfigOption(sessionId, "model", "composer-2.5");
  for (const [id, value] of [["model", "composer-2.5[fast=true]"], ["fast", "maybe"], ["effort", "high"]] as const) {
    await assert.rejects(agent.setConfigOption(sessionId, id, value), { code: -32602 });
  }
  agent.dispose();
});

test("without the parameterized flag, the model list is the old flat list", async () => {
  const { agent: starting } = start({ clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  const agent = await starting;
  const { configOptions } = await agent.newSession(folder);
  assert.equal(summary(configOptions), "mode=agent model=fake-model");
  assert.deepEqual(selects(configOptions)[1]?.options.map((option) => option.value), ["fake-model", "composer-2.5[fast=true]"]);
  agent.dispose();
});

test("one process keeps the mode per session and the model and its parameters for all sessions", async () => {
  const { agent: starting } = start();
  const agent = await starting;
  const a = await agent.newSession(folder);
  const b = await agent.newSession(folder);
  assert.notEqual(a.sessionId, b.sessionId);

  await agent.setConfigOption(a.sessionId, "mode", "plan");
  await agent.setConfigOption(a.sessionId, "effort", "high");
  await agent.setConfigOption(a.sessionId, "fast", "true");
  // A call that sets the current mode again reads the options of the other session.
  const read = await agent.setConfigOption(b.sessionId, "mode", "agent");
  assert.equal(summary(read.configOptions), "mode(mode)=agent model(model)=fake-model effort(thought_level)=high fast(model_config)=true");
  const created = await agent.newSession(folder);
  assert.equal(summary(created.configOptions), "mode(mode)=agent model(model)=fake-model effort(thought_level)=high fast(model_config)=true");
  const aAgain = await agent.setConfigOption(a.sessionId, "mode", "plan");
  assert.equal(summary(aAgain.configOptions), "mode(mode)=plan model(model)=fake-model effort(thought_level)=high fast(model_config)=true");

  // A model change resets the parameters to the defaults of the new model, for every session.
  await agent.setConfigOption(b.sessionId, "model", "composer-2.5");
  const afterModel = await agent.setConfigOption(a.sessionId, "mode", "plan");
  assert.equal(summary(afterModel.configOptions), "mode(mode)=plan model(model)=composer-2.5 fast(model_config)=false");
  agent.dispose();
});

test("two sessions of one process run their turns at the same time, and a cancel ends only its own turn", async () => {
  const slow = process.env.FAKE_AGENT_SLOW_MS;
  process.env.FAKE_AGENT_SLOW_MS = "1500";
  try {
    const { agent: starting, events } = start();
    const agent = await starting;
    const a = await agent.newSession(folder);
    const b = await agent.newSession(folder);

    const started = Date.now();
    const turnA = agent.prompt(a.sessionId, [{ type: "text", text: "slow alpha" }]);
    const turnB = agent.prompt(b.sessionId, [{ type: "text", text: "slow beta" }]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await agent.cancel(a.sessionId);
    const [responseA, responseB] = await Promise.all([turnA, turnB]);
    const elapsed = Date.now() - started;

    assert.equal(responseA.stopReason, "cancelled");
    assert.equal(responseB.stopReason, "end_turn");
    assert.ok(elapsed >= 1400 && elapsed < 2900, `both turns took ${elapsed} ms: they ran one after the other, or the cancel stopped both`);
    assert.equal(textOf(events, a.sessionId), "stopped early");
    assert.equal(textOf(events, b.sessionId), "fake reply: slow beta");
    agent.dispose();
  } finally {
    if (slow === undefined) delete process.env.FAKE_AGENT_SLOW_MS;
    else process.env.FAKE_AGENT_SLOW_MS = slow;
  }
});

test("a permission request carries the session ID of the session whose turn asked, and the turn goes on after the answer", async () => {
  const requests: string[] = [];
  const { agent: starting, events } = start({
    requestPermission: async (request) => {
      requests.push(`${request.sessionId}: ${request.toolCall.title}`);
      return { outcome: { outcome: "selected", optionId: "allow-once" } };
    },
  });
  const agent = await starting;
  const { sessionId } = await agent.newSession(folder);
  const response = await agent.prompt(sessionId, [{ type: "text", text: "ask for permission" }]);
  assert.equal(response.stopReason, "end_turn");
  assert.deepEqual(requests, [`${sessionId}: Delete \`/fake/doomed.txt\``]);
  assert.equal(textOf(events, sessionId), "permission: allow-once");
  agent.dispose();
});

test("the fake subagent sends its updates under its own session ID, and the subagent events arrive as raw updates", async () => {
  const { agent: starting, events } = start();
  const agent = await starting;
  const { sessionId } = await agent.newSession(folder);
  await agent.prompt(sessionId, [{ type: "text", text: "use a subagent" }]);
  const raw = events.flatMap((event) => (event.kind === "raw-update" ? [event.notification] : []));
  assert.deepEqual(raw.map((notification) => `${notification.sessionId === sessionId}:${notification.update.sessionUpdate}:${notification.update.state ?? ""}`), ["true:subagent_spawned:", "true:subagent_state_update:completed"]);
  const subagent = String(raw[0]?.update.subagentSessionId);
  assert.ok(raw[0]?.update._meta && JSON.stringify(raw[0].update._meta).includes("fake-task-"));
  assert.equal(textOf(events, subagent), "Looking around. The answer is 4");
  agent.dispose();
});

test("a CLI that doesn't answer `initialize` in time is stopped", async () => {
  const { agent, exited } = start({ args: ["--hang", "initialize"], timeouts: { initialize: 300 } });
  await assert.rejects(agent, { message: "The Cursor CLI didn't answer `initialize` and sent nothing for 0.3 seconds." });
  assert.deepEqual(await exited, { kind: "exit", code: null, signal: "SIGTERM" });
});

test("a CLI that doesn't answer `session/new` in time is stopped", async () => {
  const { agent: starting, exited } = start({ args: ["--hang", "session/new"], timeouts: { newSession: 300 } });
  const agent = await starting;
  await assert.rejects(agent.newSession(folder), { message: "The Cursor CLI didn't answer `session/new` and sent nothing for 0.3 seconds." });
  assert.deepEqual(await exited, { kind: "exit", code: null, signal: "SIGTERM" });
});

test("a CLI that doesn't answer `session/load` in time is stopped", async () => {
  const { agent: starting, exited } = start({ args: ["--hang", "session/load"], timeouts: { load: 300 } });
  const agent = await starting;
  await assert.rejects(agent.loadSession("fake-elsewhere-1", folder), { message: "The Cursor CLI didn't answer `session/load` and sent nothing for 0.3 seconds." });
  assert.deepEqual(await exited, { kind: "exit", code: null, signal: "SIGTERM" });
});

test("a CLI that stays silent during a turn is stopped", async () => {
  const { agent: starting, exited } = start({ args: ["--hang", "session/prompt"], timeouts: { prompt: 300 } });
  const agent = await starting;
  const { sessionId } = await agent.newSession(folder);
  await assert.rejects(agent.prompt(sessionId, [{ type: "text", text: "hello" }]), { message: "The Cursor CLI didn't answer `session/prompt` and sent nothing for 0.3 seconds." });
  assert.deepEqual(await exited, { kind: "exit", code: null, signal: "SIGTERM" });
});

test("a `session/list` that gets no answer fails but leaves the process running", async () => {
  const { agent: starting, events } = start({ args: ["--hang", "session/list"], timeouts: { list: 300 } });
  const agent = await starting;
  await assert.rejects(agent.listSessions(folder), { message: "The Cursor CLI didn't answer `session/list` and sent nothing for 0.3 seconds." });
  assert.equal(events.some((event) => event.kind === "exit"), false);
  assert.ok((await agent.newSession(folder)).sessionId);
  agent.dispose();
});

test("a turn that waits for the user's answer is not cut by the time limit", async () => {
  const { agent: starting } = start({
    timeouts: { prompt: 300 },
    requestPermission: async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return { outcome: { outcome: "selected", optionId: "allow-once" } };
    },
  });
  const agent = await starting;
  const { sessionId } = await agent.newSession(folder);
  assert.equal((await agent.prompt(sessionId, [{ type: "text", text: "ask for permission" }])).stopReason, "end_turn");
  agent.dispose();
});

test("parseCliAccount reads the user of `agent status --format json` and gives null for anything else", () => {
  const status = { status: "authenticated", isAuthenticated: true, userInfo: { email: "a@b.c", firstName: "Ada", lastName: "Lovelace", teamId: 1, teamName: "Team" } };
  assert.deepEqual(parseCliAccount(JSON.stringify(status)), { email: "a@b.c", name: "Ada Lovelace", team: "Team" });
  assert.deepEqual(parseCliAccount(JSON.stringify({ ...status, userInfo: { email: "a@b.c" } })), { email: "a@b.c", name: undefined, team: undefined });
  assert.equal(parseCliAccount(JSON.stringify({ status: "unauthenticated", isAuthenticated: false })), null);
  assert.equal(parseCliAccount(JSON.stringify({ isAuthenticated: true })), null, "logged in but no user details");
  assert.equal(parseCliAccount("Not logged in"), null);
});
