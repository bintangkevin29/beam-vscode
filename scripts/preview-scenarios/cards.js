// Replaces the sample chat "c1" with a replayed turn and two live turns to look at the cards: tool calls, explored files, edits, shell commands, plan, subagents, Prism cards (finished, running, pick) and the changes of both live turns.
// Load it with `?scenario=cards`. The replayed turn has no turn: its first edit has its own change from the CLI's replay, and its second has none, so it says "no diff". Turn 1 is finished, so its changes are the compact card in the thread. Its `lexer.ts` is edited three times and each card has its own diff; its `format.ts` is edited and edited back, so each card has a diff although the turn has no net change; `parse.ts`, `parse.test.ts` and `old-parser.ts` have no change of their own, so their cards use the turn's changes. Turn 2 is still running: one subagent has a ticking timer, its changes are the bar above the input box, and its `admin.ts` is edited three times: the first card has a diff, the second says "no change", and the third has no change of its own yet and says "diff soon".
// `turns=1` stops after turn 1, so its changes card sits in the thread and the pinned bar shows it. `idle=1` sets the chat to idle, so Revert and Build are enabled. Revert and Reapply update the files in the bar and in the card, like the extension does.
(() => {
  const params = new URLSearchParams(location.search);
  const idle = params.get("idle") === "1";
  const at = (path) => root + "/" + path;
  const tool = (id, kind, title, status, extra = {}) => ({ type: "tool", id, kind, title, status, ...extra });
  const file = (path, source, status, counts, extra = {}) => ({ path: at(path), source, status, ...counts, revertible: true, reverted: false, ...extra });

  const PARSE_PATCH = [
    "@@ -9,10 +9,14 @@ export function parse(input: string) {",
    "   const tokens = tokenize(input);",
    "-  const cached = cache.get(input);",
    "-  if (cached && cached.version !== VERSION) {",
    "-    return cached.value;",
    "-  }",
    "+  const key = `${VERSION}:${input}`;",
    "+  const cached = cache.get(key);",
    "+",
    "+  if (cached) return cached.value;",
    "+  cache.set(key, { value: build(tokens) });",
    " ",
    "   return build(tokens);",
  ].join("\n");
  const TEST_PATCH = ["@@ -0,0 +1,6 @@", '+import { expect, test } from "bun:test";', '+import { parse } from "../src/parse";', "+", '+test("parse caches by version", () => {', '+  expect(parse("a")).toBe(parse("a"));', "+});"].join("\n");
  const edit = (added, removed, patch) => ({ added, removed, ...(patch ? { patch } : {}) });
  const LEXER_STEPS = [
    edit(1, 1, ["@@ -12,3 +12,3 @@ export class Lexer {", "   private pos = 0;", "-  private state = 0;", "+  private mode = 0;", "   constructor(private input: string) {}"].join("\n")),
    edit(2, 1, ["@@ -40,3 +40,4 @@ function skip(line: string) {", "   const text = line.trim();", '-  return text.startsWith("//");', '+  if (text.startsWith("//")) return true;', "+  return false;", " }"].join("\n")),
    edit(1, 2, ["@@ -40,4 +40,3 @@ function skip(line: string) {", "   const text = line.trim();", '-  if (text.startsWith("//")) return true;', "-  return false;", "+  return false;", " }"].join("\n")),
  ];
  const FORMAT_STEPS = [edit(1, 1, ["@@ -3,2 +3,2 @@", "-export const WIDTH = 80; // the width of a formatted line, in columns, before the formatter breaks it onto the next line", "+export const WIDTH = 100; // the width of a formatted line, in columns, before the formatter breaks it onto the next line", " export const TAB = 2;"].join("\n")), edit(1, 1, ["@@ -3,2 +3,2 @@", "-export const WIDTH = 100;", "+export const WIDTH = 80;", " export const TAB = 2;"].join("\n"))];
  const ADMIN_STEPS = [edit(1, 0, ["@@ -8,0 +9,1 @@", '+router.get("/admin", requireRole("admin"), listUsers);'].join("\n")), edit(0, 0)];
  const LEXER_PATCH = [LEXER_STEPS[0].patch, ["@@ -40,3 +40,3 @@ function skip(line: string) {", "   const text = line.trim();", '-  return text.startsWith("//");', "+  return false;", " }"].join("\n")].join("\n");
  const LONG_PATCH = ["@@ -1,0 +1,40 @@", ...Array.from({ length: 40 }, (_, index) => `+export const limit${index} = ${index};`)].join("\n");

  const turns = {
    "turn-1": {
      omitted: 2,
      sharedWith: [at("src/parse.ts")],
      files: [
        file("src/parse.ts", "edit", "modified", { added: 5, removed: 4 }, { patch: PARSE_PATCH }),
        file("src/lexer.ts", "edit", "modified", { added: 2, removed: 2 }, { patch: LEXER_PATCH }),
        file("test/parse.test.ts", "edit", "added", { added: 6, removed: 0 }, { patch: TEST_PATCH }),
        file("src/old-parser.ts", "edit", "deleted", { added: 0, removed: 40 }, { reverted: true }),
        file("src/generated/schema.ts", "other", "added", { added: 120, removed: 0 }),
      ],
    },
    "turn-2": {
      omitted: 0,
      sharedWith: [at("src/routes/users.ts"), at("package.json")],
      files: [
        file("src/middleware/rateLimit.ts", "edit", "added", { added: 40, removed: 0 }, { patch: LONG_PATCH }),
        file("src/routes/users.ts", "edit", "modified", { added: 6, removed: 2 }),
        file("src/middleware/legacy.ts", "edit", "deleted", { added: 0, removed: 22 }),
        file(".env.local", "edit", "modified", {}, { revertible: false }),
        file("package.json", "other", "modified", { added: 1, removed: 1 }),
        file("bun.lock", "other", "modified", { added: 14, removed: 9 }),
      ],
    },
  };
  const sendChanges = (turn) => sendChat("c1", { type: "changes", turn, files: turns[turn].files, omitted: turns[turn].omitted, sharedWith: turns[turn].sharedWith });

  // The stub of the page answers a revert with its own sample files, so this scenario answers it with the files of its two turns.
  const original = window.acquireVsCodeApi;
  window.acquireVsCodeApi = () => {
    const api = original();
    return {
      postMessage(message) {
        if (message.type !== "revert" && message.type !== "reapply") return api.postMessage(message);
        console.log("to extension", JSON.stringify(message));
        const entry = turns[message.turn];
        if (!entry) return;
        entry.files = entry.files.map((item) => (message.paths.includes(item.path) ? { ...item, reverted: message.type === "revert" } : item));
        sendChanges(message.turn);
      },
    };
  };

  const subs = [
    { id: "sa1", name: "explore", task: "Find where the route handlers and the middleware chain are set up", model: "composer-2.5-fast" },
    { id: "sa2", name: "generalPurpose", task: "Draft a token bucket limiter with tests", model: "composer-2.5-fast" },
    { id: "sa3", name: "generalPurpose", task: "Register the limiter on the user routes and update the OpenAPI document", model: "claude-opus-5-5-medium" },
    { id: "sa4", name: "generalPurpose", task: "Check the load test script for hard-coded limits" },
    { id: "sa5", name: "generalPurpose", task: "Migrate the Redis store to the new client", model: "composer-2.5-fast" },
    { id: "sa6", name: "reviewer", task: "Review the previous change for style problems" },
  ];
  const spawn = (index, extra = {}) => {
    const sub = subs[index];
    sendChat("c1", tool("task-" + sub.id, "other", "Task: " + sub.task, "in_progress"));
    sendChat("c1", { type: "subagent", id: sub.id, name: sub.name, task: sub.task, state: "running", toolCallId: "task-" + sub.id, model: sub.model, ...extra });
  };
  const step = (id, n, kind, title, status, extra = {}) => sendChat("c1", { type: "subagent-step", id, tool: { id: id + "-" + n, kind, title, status, ...extra } });
  const state = (id, value) => sendChat("c1", { type: "subagent", id, name: subs.find((sub) => sub.id === id).name, task: subs.find((sub) => sub.id === id).task, state: value });

  const run = () => {
    // The plan card's split button offers a model and an effort for the Task subagent of "Build with subagent". Without the catalog the card still builds, with the chat's model.
    window.beamCatalog = {
      "claude-opus-5-5": [
        { id: "context", name: "Context", category: "model_config", values: [{ value: "300k", name: "300k" }, { value: "1m", name: "1m" }], currentValue: "300k" },
        { id: "effort", name: "Effort", category: "thought_level", values: ["low", "medium", "high", "xhigh", "max"].map((value) => ({ value, name: value === "xhigh" ? "Extra High" : value[0].toUpperCase() + value.slice(1) })), currentValue: "medium" },
      ],
      "gpt-5.6-sol": [
        { id: "effort", name: "Reasoning", category: "thought_level", values: ["none", "low", "medium", "high", "xhigh", "max"].map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) })), currentValue: "medium" },
      ],
      "composer-2.5": [],
    };
    window.beamExecutors = { "claude-opus-5-5": "claude-opus-5-5-medium", "gpt-5.6-sol": "gpt-5.6-sol-medium" };
    send({ type: "model-catalog", catalog: window.beamCatalog });
    send({ type: "executors", executors: window.beamExecutors });
    // A parameterized model list, as the CLI sends it in that mode, so the plan card's picker has effort flyouts. The page's own options are the variants strings.
    const models = [
      { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
      { value: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
      { value: "composer-2.5", name: "Composer 2.5" },
    ];
    optionsById.c1 = [
      { id: "model", name: "Model", category: "model", currentValue: "claude-opus-5-5", values: models },
      { id: "mode", name: "Mode", category: "mode", currentValue: "agent", values: [{ value: "agent", name: "Agent" }, { value: "plan", name: "Plan" }, { value: "ask", name: "Ask" }] },
      ...window.beamCatalog["claude-opus-5-5"].map((option) => ({ ...option, currentValue: option.category === "thought_level" ? "medium" : option.currentValue })),
      { id: "fast", name: "Fast", category: "model_config", currentValue: "false", values: [{ value: "false", name: "Off" }, { value: "true", name: "On" }] },
    ];
    setStatus("c1", idle ? "idle" : "running", { last: "2 subagents running" });
    // Replace the sample turn of the page and stop its streaming reply.
    clearInterval(timers.get("c1"));
    timers.delete("c1");
    sendChat("c1", { type: "reset" });

    // A turn replayed from the history: its tool calls have no turn, so beam has no copies of the files.
    sendChat("c1", { type: "user", text: "Rename the lexer's state field." });
    sendChat("c1", tool("replay-1-1", "edit", "Edit `" + at("src/lexer.ts") + "`", "completed", { locations: [at("src/lexer.ts")], edit: LEXER_STEPS[0] }));
    sendChat("c1", tool("replay-1-2", "edit", "Edit `" + at("src/lexer.ts") + "`", "completed", { locations: [at("src/lexer.ts")] }));
    sendChat("c1", { type: "chunk", text: "Renamed `state` to `mode` in the lexer." });

    // Turn 1: finished.
    sendChat("c1", { type: "user", text: "Make the parser keep comments, then add a test and remove the old parser." });
    sendChat("c1", { type: "thought", text: "The parser drops lines that start with `//`. I need to keep them as nodes." });
    sendChat("c1", tool("a1", "read", "Read " + at("src/parse.ts"), "completed", { locations: [at("src/parse.ts")] }));
    sendChat("c1", tool("a2", "search", "Grep `skipComment`", "completed"));
    sendChat("c1", tool("a3", "read", "Read " + at("src/lexer.ts") + " (1 - 120)", "completed", { locations: [at("src/lexer.ts")] }));
    sendChat("c1", tool("a4", "read", "Read " + at("src/parse.ts"), "completed", { locations: [at("src/parse.ts")] }));
    sendChat("c1", tool("b1", "edit", "Edit `" + at("src/parse.ts") + "`", "completed", { locations: [at("src/parse.ts")], turn: "turn-1" }));
    sendChat("c1", tool("b2", "edit", "Edit `" + at("test/parse.test.ts") + "`", "completed", { detail: "new file", locations: [at("test/parse.test.ts")], turn: "turn-1" }));
    sendChat("c1", tool("b3", "delete", "Delete `" + at("src/old-parser.ts") + "`", "completed", { locations: [at("src/old-parser.ts")], turn: "turn-1" }));
    // One file edited three times, with a net change, and one file edited twice and back to where it began.
    ["b4", "b5", "b6"].forEach((id, index) => sendChat("c1", tool(id, "edit", "Edit `" + at("src/lexer.ts") + "`", "completed", { locations: [at("src/lexer.ts")], turn: "turn-1", edit: LEXER_STEPS[index] })));
    ["b7", "b8"].forEach((id, index) => sendChat("c1", tool(id, "edit", "Edit `" + at("src/format.ts") + "`", "completed", { locations: [at("src/format.ts")], turn: "turn-1", edit: FORMAT_STEPS[index] })));
    sendChat("c1", tool("c1", "execute", "`pnpm test`", "completed", { command: "pnpm test", output: "> tsx --test test/*.test.ts\n✔ parse keeps comments (0.4ms)\nℹ tests 1\nℹ pass 1" }));
    sendChat("c1", tool("c2", "execute", "`cat missing.txt`", "completed", { detail: "exit code 1", command: "cat missing.txt", output: "cat: missing.txt: No such file or directory" }));
    sendChat("c1", { type: "chunk", text: "Done: comments are kept, the test passes and the old parser is gone." });
    sendChanges("turn-1");
    sendChat("c1", { type: "turn-end", stopReason: "end_turn" });

    if (params.get("turns") === "1") return;
    // Turn 2: running.
    sendChat("c1", { type: "user", text: "Add rate limiting to the API. Use subagents for the research and the draft." });
    sendChat("c1", { type: "chunk", text: "I'll split this up: one subagent reads the routes while another drafts the limiter." });
    // A group of three that run at the same time: one finishes, one finishes later, one keeps running.
    spawn(0);
    spawn(1);
    spawn(2);
    step("sa1", 1, "read", "Read " + at("src/app.ts") + " (1 - 90)", "completed", { locations: [at("src/app.ts")] });
    step("sa1", 2, "search", "Find `src/routes/*.ts`", "completed");
    step("sa2", 1, "read", "Read " + at("src/auth/cache.ts") + " (1 - 60)", "completed", { locations: [at("src/auth/cache.ts")] });
    step("sa2", 2, "edit", "Edit `" + at("src/middleware/rateLimit.ts") + "`", "completed", { locations: [at("src/middleware/rateLimit.ts")] });
    step("sa2", 3, "execute", "`bun test rateLimit`", "completed", { command: "bun test rateLimit", output: "4 passed" });
    step("sa3", 1, "read", "Read " + at("src/routes/users.ts") + " (1 - 80)", "completed", { locations: [at("src/routes/users.ts")] });
    step("sa3", 2, "edit", "Edit `" + at("src/routes/users.ts") + "`", "in_progress", { locations: [at("src/routes/users.ts")] });
    sendChat("c1", { type: "chunk", text: "While they work, I read the plugin docs." });
    // Explored files that are still being read.
    sendChat("c1", tool("d1", "read", "Read " + at("docs/limits.md"), "completed", { locations: [at("docs/limits.md")] }));
    sendChat("c1", tool("d2", "read", "Read " + at("src/config.ts"), "in_progress", { locations: [at("src/config.ts")] }));
    sendChat("c1", tool("d3", "search", "Find `**/*.limit.ts`", "in_progress"));
    // A single subagent that is cancelled.
    spawn(3);
    sendChat("c1", { type: "chunk", text: "The load test has no limits of its own. Next, the Redis store." });
    // A group of two: one failed, one replayed, which has no timer.
    spawn(4);
    step("sa5", 1, "read", "Read " + at("src/store/redis.ts"), "completed", { locations: [at("src/store/redis.ts")] });
    spawn(5, { replayed: true });
    state("sa6", "completed");
    sendChat("c1", { type: "thought", text: "The subagents are busy. I can already write the edits that do not depend on them." });
    // Tool calls of the parent: edits in every state, then other kinds, then shell commands.
    sendChat("c1", tool("e0", "edit", "Edit File", "pending"));
    sendChat("c1", tool("e1", "edit", "Edit `" + at("src/routes/users.ts") + "`", "in_progress", { locations: [at("src/routes/users.ts")], turn: "turn-2" }));
    sendChat("c1", tool("e2", "edit", "Edit `" + at("src/middleware/rateLimit.ts") + "`", "completed", { detail: "new file", locations: [at("src/middleware/rateLimit.ts")], turn: "turn-2" }));
    sendChat("c1", tool("e3", "edit", "Edit `" + at("src/config.ts") + "`", "failed", { locations: [at("src/config.ts")] }));
    sendChat("c1", tool("e4", "delete", "Delete `" + at("src/middleware/legacy.ts") + "`", "completed", { locations: [at("src/middleware/legacy.ts")], turn: "turn-2" }));
    sendChat("c1", tool("e5", "edit", "Edit `" + at("src/routes/users.ts") + "`", "completed", { locations: [at("src/routes/users.ts")], turn: "turn-2" }));
    sendChat("c1", tool("e6", "edit", "Edit `" + at(".env.local") + "`", "completed", { locations: [at(".env.local")], turn: "turn-2" }));
    // A file that the running turn edited three times: two cards have their own change, the third is still being read.
    ["e7", "e8", "e9"].forEach((id, index) => sendChat("c1", tool(id, "edit", "Edit `" + at("src/routes/admin.ts") + "`", "completed", { locations: [at("src/routes/admin.ts")], turn: "turn-2", ...(index < 2 ? { edit: ADMIN_STEPS[index] } : {}) })));
    sendChat("c1", tool("f1", "fetch", "Fetch https://bun.sh/docs/test/writing", "completed"));
    sendChat("c1", tool("f2", "think", "Plan the middleware order", "completed"));
    sendChat("c1", tool("f3", "other", "MCP `github.list_issues`", "completed", { output: "3 open issues:\n#41 Rate limit the login route\n#44 Limit uploads\n#52 Document the limits", locations: [at("docs/limits.md")] }));
    sendChat("c1", tool("f4", "other", "Switch to Agent mode", "completed"));
    sendChat("c1", tool("g1", "execute", "`bun test --watch=false`", "in_progress", { command: "bun test --watch=false" }));
    sendChat("c1", tool("g2", "execute", "`pnpm typecheck`", "completed", { command: "pnpm typecheck", output: "$ tsc --noEmit" }));
    sendChat("c1", tool("g2b", "execute", "`pnpm dev`", "completed", { command: "pnpm dev", background: "running", output: "> next dev\n▲ Ready on http://localhost:3000" }));
    sendChat("c1", tool("g3", "execute", "`bun test rateLimit`", "completed", { detail: "exit code 1", command: "bun test rateLimit", output: Array.from({ length: 12 }, (_, i) => (i === 3 ? "error: expected 100, received 99" : i === 4 ? "      at limit (src/middleware/rateLimit.ts:41:11)" : `✔ case ${i + 1} (0.${i + 2}ms)`)).join("\n") }));
    sendChat("c1", tool("g4", "execute", "`git log --oneline -n 20`", "completed", { command: "git log --oneline -n 20", output: Array.from({ length: 20 }, (_, i) => `${(0xa1b2c3 + i * 4099).toString(16)} Change number ${20 - i}`).join("\n") }));
    sendChat("c1", tool("g5", "execute", "`for i in $(seq 1 3); do curl -s -o /dev/null -w '%{http_code}\\n' http://localhost:3000/api/users --header 'Authorization: Bearer token'; done`", "completed", { command: "for i in $(seq 1 3); do curl -s -o /dev/null -w '%{http_code}\\n' http://localhost:3000/api/users --header 'Authorization: Bearer token'; done", output: "200\n200\n429" }));
    sendChat("c1", { type: "plan", id: "plan-cards", name: "Rate limit the API", overview: "Add a token bucket in `src/middleware/rateLimit.ts` and register it on the user routes.", plan: "# Rate limit the API\n\n## Approach\n\nA token bucket keyed by user ID. See [`src/app.ts`](src/app.ts).\n\n- 100 requests per minute\n- `429` with a `Retry-After` header", todos: [
      { content: "Read the route setup in `src/app.ts`", status: "completed" },
      { content: "Draft `rateLimit(limit, window)` with tests", status: "in_progress" },
      { content: "Register the limiter on the user routes", status: "pending" },
      { content: "Document the limits", status: "cancelled" },
    ] });
    sendChanges("turn-2");
    // Prism cards of the thread: a finished review (one line), a running one, the pick step of the changes bar (models only, at the chat's model) and the full pick step. Start, Cancel and the model picks do nothing here; `scenario=review` plays the wizard.
    const finding = (id, severity) => ({ id, file: "src/auth/redirect.ts", startLine: 18, endLine: 24, severity, kind: "defect", title: "The redirect trusts the `next` query parameter", detail: "No check.", confidence: 0.9, verdict: "confirmed" });
    sendChat("c1", { type: "prism", reviewId: "prism-done", state: { phase: "done", result: { advice: "fix", subject: "Uncommitted changes", findings: [finding("F1", "high"), finding("F2", "medium")], dropped: [] } } });
    sendChat("c1", { type: "prism", reviewId: "prism-run", state: { phase: "running", subject: "Uncommitted changes", step: "review", started: Date.now() - 83_000, checkout: false, activity: "Reading src/auth/redirect.ts", facts: [["Reviewing", "Staged, unstaged and new files"], ["Against", "HEAD, the last commit"], ["Changes", "3 files changed, 12 insertions(+), 2 deletions(-)"]] } });
    const chatModel = { model: "composer-2.5[fast=true]", values: {} };
    sendChat("c1", { type: "prism", reviewId: "prism-diff", state: { phase: "pick", models: { reviewer: chatModel, verifier: chatModel }, local: { uncommitted: "3 files changed, 1 untracked file" }, gitlab: null, source: { kind: "uncommitted" } } });
    sendChat("c1", { type: "prism", reviewId: "prism-pick", state: { phase: "pick", models: {}, local: { uncommitted: "3 files changed, 1 untracked file", branch: { upstream: "origin/main", detail: "9 files changed, 214 insertions(+), 40 deletions(-)" } }, gitlab: null } });
    setStatus("c1", idle ? "idle" : "running", { last: "2 subagents running" });

    // The states that arrive later give the subagents their times.
    setTimeout(() => {
      state("sa1", "completed");
      sendChat("c1", { type: "subagent-result", id: "sa1", text: "Route handlers live in `src/routes/*.ts`, and `src/app.ts` builds the middleware chain with `app.use`.\nThe limiter must come after the auth middleware, because it keys on the user ID.\nThe tests use `bun test` and the helpers in `test/helpers.ts`.\nThe OpenAPI document is generated by `scripts/openapi.ts`; nobody edits it by hand." });
      sendChat("c1", tool("task-sa1", "other", "Task: " + subs[0].task, "completed"));
    }, 2400);
    setTimeout(() => {
      state("sa2", "completed");
      sendChat("c1", { type: "subagent-result", id: "sa2", text: "Added `rateLimit(100, \"1m\")`, keyed by user ID, with 4 passing tests." });
      sendChat("c1", tool("task-sa2", "other", "Task: " + subs[1].task, "completed"));
    }, 5200);
    setTimeout(() => state("sa4", "cancelled"), 1200);
    setTimeout(() => state("sa5", "failed"), 3700);
  };

  window.beamScenarios.push(run);
})();
