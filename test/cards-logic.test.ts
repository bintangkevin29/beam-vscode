import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditChangeInfo } from "../src/protocol";
import {
  activityHasRunning,
  activityLiveLabel,
  activityLiveThought,
  activitySummary,
  liveThoughtPreview,
  allAnswered,
  answersFrom,
  answersOnClick,
  changeTotals,
  chosenLabels,
  changesHeadline,
  currentStep,
  diffOwners,
  editNote,
  editNoteText,
  toggleOption,
  elapsedMs,
  exploreCount,
  exploreTarget,
  exploreVerb,
  fileCount,
  formatElapsed,
  kindIcon,
  outputLineCount,
  ranInParallel,
  shellCommand,
  shellState,
  sharedCount,
  sharedNote,
  splitPath,
  stateLabel,
  stepTarget,
  stepVerb,
  stripAnsi,
  subagentBadge,
  subagentModelLabel,
  subagentPhase,
  subagentsSummary,
  subagentsTitle,
  toolPhase,
} from "../src/webview/cards-logic";

const root = "/work/monorepo";

test("a tool call is running while pending or in progress, and failed only when the CLI says so", () => {
  assert.equal(toolPhase("pending"), "running");
  assert.equal(toolPhase("in_progress"), "running");
  assert.equal(toolPhase("completed"), "done");
  assert.equal(toolPhase("failed"), "failed");
});

test("a command that exits with a code is failed even when its status is completed", () => {
  assert.equal(shellState({ status: "in_progress" }), "running");
  assert.equal(shellState({ status: "completed" }), "passed");
  assert.equal(shellState({ status: "completed", detail: "exit code 1" }), "failed");
  assert.equal(shellState({ status: "failed" }), "failed");
  assert.equal(shellState({ status: "completed", detail: "new file" }), "passed");
  assert.equal(shellState({ status: "completed", background: "running" }), "background");
  assert.equal(shellState({ status: "completed", background: "succeeded" }), "passed");
  assert.equal(shellState({ status: "completed", background: "aborted" }), "cancelled");
});

test("outputLineCount counts the lines of the output", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`).join("\n");
  assert.equal(outputLineCount(lines(8)), 8);
});

test("stripAnsi removes color codes and operating system commands", () => {
  assert.equal(stripAnsi("\u001b[32mok\u001b[0m done"), "ok done");
  assert.equal(stripAnsi("\u001b[1;31mfail\u001b[m"), "fail");
  assert.equal(stripAnsi("\u001b]0;title\u0007text"), "text");
  assert.equal(stripAnsi("plain"), "plain");
});

test("the command line is one line, and the full command keeps its line breaks", () => {
  assert.deepEqual(shellCommand({ command: "echo a\n  echo b", title: "`echo a`" }), { line: "echo a echo b", full: "echo a\n  echo b" });
  assert.deepEqual(shellCommand({ title: "`pnpm test`" }), { line: "pnpm test", full: "pnpm test" });
});

test("splitPath shortens a path under the root and keeps one outside it", () => {
  assert.deepEqual(splitPath(`${root}/src/routes/users.ts`, root), { name: "users.ts", dir: "src/routes" });
  assert.deepEqual(splitPath(`${root}/package.json`, root), { name: "package.json", dir: "" });
  assert.deepEqual(splitPath("/etc/hosts", root), { name: "hosts", dir: "/etc" });
  assert.deepEqual(splitPath(`${root}/src/`, root), { name: "src", dir: "" });
  assert.deepEqual(splitPath(`${root}/src/a.ts`, undefined), { name: "a.ts", dir: "/work/monorepo/src" });
});

test("kindIcon picks an icon for each ACP kind", () => {
  assert.equal(kindIcon("read"), "files");
  assert.equal(kindIcon("search"), "search");
  assert.equal(kindIcon("fetch"), "at");
  assert.equal(kindIcon("think"), "bulb");
  assert.equal(kindIcon("other"), "sparkle");
  assert.equal(kindIcon("switch_mode"), "sparkle");
});

test("explored files: verb, target and count", () => {
  const read = { kind: "read", title: `Read ${root}/src/a.ts (1 - 30)`, locations: [`${root}/src/a.ts`] };
  const grep = { kind: "search", title: "Grep `skipComment`" };
  const find = { kind: "search", title: "Find `*.json`" };
  assert.equal(exploreVerb(read), "Read");
  assert.equal(exploreVerb(grep), "Grep");
  assert.equal(exploreVerb(find), "Search");
  assert.equal(exploreVerb({ kind: "fetch", title: "Fetch https://example.com" }), "Fetch");
  assert.deepEqual(exploreTarget(read, root), { text: "src/a.ts", path: `${root}/src/a.ts` });
  assert.deepEqual(exploreTarget(grep, root), { text: "skipComment" });
  assert.deepEqual(exploreTarget(find, root), { text: "*.json" });
  assert.deepEqual(exploreTarget({ kind: "read", title: `Read ${root}/b.ts` }, root), { text: "b.ts" });
});

test("explored files count a file or a query once", () => {
  const read = { kind: "read", title: "Read a", locations: ["/x/a.ts"] };
  assert.equal(exploreCount([read, { ...read, title: "Read a (1 - 5)" }, { kind: "read", title: "Read b", locations: ["/x/b.ts"] }]), 2);
  assert.equal(exploreCount([{ kind: "search", title: "Grep `a`" }, { kind: "search", title: "Grep `a`" }, { kind: "search", title: "Grep `b`" }]), 2);
  assert.equal(exploreCount([]), 0);
  assert.equal(fileCount(1), "1 file");
  assert.equal(fileCount(3), "3 files");
});

test("the step log and the current step name what the subagent does", () => {
  const read = { kind: "read", title: `Read ${root}/src/a.ts (1 - 1)`, locations: [`${root}/src/a.ts`] };
  const edit = { kind: "edit", title: `Edit \`${root}/src/b.ts\``, locations: [`${root}/src/b.ts`] };
  const pending = { kind: "edit", title: "Edit File" };
  const del = { kind: "delete", title: "Delete `/work/monorepo/c.ts`", locations: ["/work/monorepo/c.ts"] };
  const shell = { kind: "execute", title: "`bun test`", command: "bun test" };
  const search = { kind: "search", title: "Grep `limit`" };
  assert.equal(stepVerb(read), "Read");
  assert.equal(stepVerb(edit), "Edit");
  assert.equal(stepVerb(shell), "Shell");
  assert.equal(stepVerb(search), "Grep");
  assert.equal(stepVerb({ kind: "other", title: "MCP tool" }), "MCP");
  assert.equal(stepTarget(read, root), "src/a.ts");
  assert.equal(stepTarget(shell, root), "bun test");
  assert.equal(stepTarget(search, root), "limit");
  assert.equal(currentStep(undefined, root), "Starting…");
  assert.equal(currentStep(read, root), "Reading src/a.ts");
  assert.equal(currentStep(edit, root), "Editing src/b.ts");
  assert.equal(currentStep(pending, root), "Editing…");
  assert.equal(currentStep(del, root), "Deleting c.ts");
  assert.equal(currentStep(shell, root), "Running bun test");
  assert.equal(currentStep(search, root), "Searching limit");
  assert.equal(currentStep({ kind: "fetch", title: "Fetch https://bun.sh" }, root), "Fetching https://bun.sh");
  assert.equal(currentStep({ kind: "fetch", title: "Fetch" }, root), "Fetching…");
  assert.equal(currentStep({ kind: "think", title: "Plan the order" }, root), "Plan the order");
});

test("a subagent state maps to one of four phases, and any unknown ended state is a failure", () => {
  assert.equal(subagentPhase("running"), "running");
  assert.equal(subagentPhase("completed"), "completed");
  assert.equal(subagentPhase("cancelled"), "cancelled");
  assert.equal(subagentPhase("failed"), "failed");
  assert.equal(subagentPhase("disconnected"), "failed");
  assert.equal(subagentPhase("something-new"), "failed");
  assert.equal(stateLabel("completed"), "Completed");
  assert.equal(stateLabel("cancelled"), "Cancelled");
  assert.equal(stateLabel("disconnected"), "Disconnected");
  assert.equal(stateLabel("timed_out"), "Timed_out");
  assert.equal(stateLabel(""), "Ended");
});

test("the type badge names the known types and keeps an unknown name", () => {
  assert.deepEqual(subagentBadge("generalPurpose", "composer-2.5-fast"), { label: "General", tone: "general", title: "Model: composer-2.5-fast" });
  assert.deepEqual(subagentBadge("explore"), { label: "Explore", tone: "explore", title: undefined });
  assert.deepEqual(subagentBadge("reviewer", "m"), { label: "reviewer", tone: "other", title: "Model: m" });
  assert.equal(subagentBadge("").label, "Subagent");
});

test("the subagent model shows the picker name of its legacy ID, else the ID", () => {
  const planModel = {
    model: { id: "model", name: "Model", currentValue: "gpt-5.6-sol", values: [{ value: "claude-opus-5-5", name: "Claude Opus 5.5" }, { value: "gpt-5.6-sol", name: "GPT-5.6 Sol" }] },
    catalog: {},
    executors: { "claude-opus-5-5": "claude-opus-5-5-medium", "composer-2.5": "composer-2.5-fast" },
  };
  assert.equal(subagentModelLabel("claude-opus-5-5-medium", planModel), "Claude Opus 5.5");
  // No context, an unknown ID, and an ID whose model is not in the picker.
  assert.equal(subagentModelLabel("claude-opus-5-5-medium"), "claude-opus-5-5-medium");
  assert.equal(subagentModelLabel("grok-4.7-high-fast", planModel), "grok-4.7-high-fast");
  assert.equal(subagentModelLabel("composer-2.5-fast", planModel), "composer-2.5-fast");
});

test("the pill counts the running subagents, then says All done or sums up the other states", () => {
  assert.deepEqual(subagentsSummary(["running", "completed", "running"]), { label: "2 running", tone: "run", running: 2 });
  assert.deepEqual(subagentsSummary(["completed", "completed"]), { label: "All done", tone: "pass", running: 0 });
  assert.deepEqual(subagentsSummary(["completed"]), { label: "All done", tone: "pass", running: 0 });
  assert.deepEqual(subagentsSummary(["completed", "completed", "cancelled"]), { label: "2 done · 1 cancelled", tone: "neutral", running: 0 });
  assert.deepEqual(subagentsSummary(["failed"]), { label: "1 failed", tone: "fail", running: 0 });
  assert.deepEqual(subagentsSummary(["completed", "disconnected", "cancelled"]), { label: "1 done · 1 cancelled · 1 failed", tone: "fail", running: 0 });
  assert.deepEqual(subagentsSummary(["cancelled"]), { label: "1 cancelled", tone: "neutral", running: 0 });
  assert.equal(subagentsTitle(1), "1 subagent");
  assert.equal(subagentsTitle(3), "3 subagents");
});

test("elapsed time counts up while running and stops at the end, and a replayed subagent has none", () => {
  assert.equal(elapsedMs({ state: "running", startedAt: 1_000 }, 4_500), 3_500);
  assert.equal(elapsedMs({ state: "completed", startedAt: 1_000, endedAt: 3_000 }, 99_000), 2_000);
  assert.equal(elapsedMs({ state: "running" }, 5_000), undefined);
  assert.equal(elapsedMs({ state: "running", startedAt: 9_000 }, 5_000), 0);
  assert.equal(elapsedMs({ state: "cancelled", startedAt: 1_000 }, 5_000), 0);
});

test("formatElapsed uses seconds, minutes and hours", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(999), "0s");
  assert.equal(formatElapsed(12_400), "12s");
  assert.equal(formatElapsed(59_999), "59s");
  assert.equal(formatElapsed(60_000), "1m 00s");
  assert.equal(formatElapsed(125_000), "2m 05s");
  assert.equal(formatElapsed(3_600_000), "1h 00m");
  assert.equal(formatElapsed(3_725_000), "1h 02m");
  assert.equal(formatElapsed(-5), "0s");
});

test("subagents ran in parallel only when two of them overlap in time", () => {
  assert.equal(ranInParallel([{ state: "running", startedAt: 100 }, { state: "running", startedAt: 100 }]), true);
  assert.equal(ranInParallel([{ state: "completed", startedAt: 0, endedAt: 5 }, { state: "running", startedAt: 3 }]), true);
  assert.equal(ranInParallel([{ state: "completed", startedAt: 0, endedAt: 5 }, { state: "completed", startedAt: 2, endedAt: 9 }]), true);
  assert.equal(ranInParallel([{ state: "completed", startedAt: 0, endedAt: 5 }, { state: "running", startedAt: 5 }]), false);
  assert.equal(ranInParallel([{ state: "completed", startedAt: 0, endedAt: 5 }, { state: "completed", startedAt: 6, endedAt: 9 }]), false);
  assert.equal(ranInParallel([{ state: "running", startedAt: 1 }]), false);
  assert.equal(ranInParallel([{ state: "completed" }, { state: "completed" }]), false);
  assert.equal(ranInParallel([{ state: "completed" }, { state: "running", startedAt: 1 }]), false);
});

test("the changes head sums the lines of the files that have counts", () => {
  assert.deepEqual(changeTotals([{ added: 12, removed: 3 }, { added: 18 }, {}, { removed: 40 }]), { added: 30, removed: 43 });
  assert.deepEqual(changeTotals([]), { added: 0, removed: 0 });
});

test("the warning counts the shared files that the list shows, or else those that it names", () => {
  const files = [{ path: "/a" }, { path: "/b" }, { path: "/c" }];
  assert.equal(sharedCount(files, ["/a", "/c", "/x"]), 2);
  assert.equal(sharedCount(files, ["/x", "/y"]), 2);
  assert.equal(sharedCount(files, []), 0);
  assert.equal(sharedNote(1), "1 file was also changed by another chat");
  assert.equal(sharedNote(3), "3 files were also changed by another chat");
});

test("the head names the agent's files, then the other changes", () => {
  assert.deepEqual(changesHeadline(3, 0), { main: "3 files changed", extra: "" });
  assert.deepEqual(changesHeadline(1, 2), { main: "1 file changed", extra: "2 by commands or you" });
  assert.deepEqual(changesHeadline(0, 1), { main: "1 file changed by commands or you", extra: "" });
});

test("only the last edit card of a file in a turn shows the file's diff", () => {
  const edit = (id: string, path: string, turn?: string) => ({ kind: "tool" as const, key: 0, id, turn, tool: { title: "Edit", kind: "edit", status: "completed", locations: [path] } });
  const items = [edit("a", "/r/x.ts", "t1"), edit("b", "/r/y.ts", "t1"), edit("c", "/r/x.ts", "t1"), edit("d", "/r/x.ts", "t2"), edit("e", "/r/x.ts")];
  assert.deepEqual([...diffOwners(items)].sort(), ["b", "c", "d"]);
});

test("an edit card without a diff of its own says why", () => {
  const entry = { path: "/r/x.ts", source: "edit" as const, status: "modified" as const, added: 2, removed: 1, revertible: true, reverted: false };
  const card = { kind: "edit", status: "completed", path: "/r/x.ts", turn: "t1", own: undefined as EditChangeInfo | undefined, entry: undefined, owner: true, turnRunning: false };
  // The file's last card shows the diff once the turn's changes have the file.
  assert.equal(editNote({ ...card, entry }), undefined);
  // Before the turn ends, no card has an entry yet.
  assert.equal(editNote({ ...card, turnRunning: true }), "pending");
  // A finished turn without an entry: the file ended as it began, or could not be read.
  assert.equal(editNote(card), "unchanged");
  // An earlier card of the same file points to the last one, during the turn and after it, with or without a net change.
  for (const variant of [{ turnRunning: true }, { entry }, {}]) assert.equal(editNote({ ...card, ...variant, owner: false }), "again");
  // A replayed tool call has no turn, so beam has no copies of the file.
  assert.equal(editNote({ ...card, turn: undefined }), "history");
  assert.equal(editNote({ ...card, turn: undefined, owner: false }), "history");
  // A running or failed last card shows only its mark, but an earlier card still points to the last one, which has the counts.
  assert.equal(editNote({ ...card, status: "pending", turnRunning: true }), undefined);
  assert.equal(editNote({ ...card, status: "failed" }), undefined);
  assert.equal(editNote({ ...card, status: "failed", turn: undefined }), undefined);
  assert.equal(editNote({ ...card, status: "in_progress", owner: false, entry }), "again");
  assert.equal(editNote({ ...card, status: "failed", owner: false, entry }), "again");
  assert.equal(editNote({ ...card, status: "cancelled" }), "unchanged");
  // A card with its own change shows that change, whatever the later edits or the end of the turn do.
  for (const variant of [{ turnRunning: true }, { owner: false }, { entry }, { turn: undefined }]) assert.equal(editNote({ ...card, ...variant, own: { added: 1, removed: 1, patch: "@@" } }), undefined);
  assert.equal(editNote({ ...card, own: {} }), undefined, "no counts: beam could not compare the contents");
  // An edit that changed nothing says so.
  assert.equal(editNote({ ...card, own: { added: 0, removed: 0 }, owner: false }), "noop");
  // A card without a path has nothing to look up.
  assert.equal(editNote({ ...card, path: undefined }), undefined);
  // A delete is never superseded, because only edits own a diff.
  assert.equal(editNote({ ...card, kind: "delete", owner: false }), "unchanged");
  assert.equal(editNote({ ...card, kind: "delete", owner: false, entry: { ...entry, status: "deleted" } }), undefined);
  for (const note of ["again", "pending", "noop", "unchanged", "history"] as const) assert.ok(editNoteText[note].label && editNoteText[note].title);
});

test("a question card: a single-choice click replaces the choice, a multiple-choice click toggles it, and Submit needs a choice for each question", () => {
  const single = { id: "a", prompt: "A?", options: [{ id: "1", label: "One" }, { id: "2", label: "Two" }], allowMultiple: false };
  const multi = { id: "b", prompt: "B?", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }, { id: "z", label: "Z" }], allowMultiple: true };
  assert.deepEqual(toggleOption(["1"], "2", false), ["2"]);
  assert.deepEqual(toggleOption(["x"], "y", true), ["x", "y"]);
  assert.deepEqual(toggleOption(["x", "y"], "x", true), ["y"]);
  assert.equal(allAnswered([single, multi], { a: ["1"] }), false);
  assert.equal(allAnswered([single, multi], { a: ["1"], b: [] }), false);
  assert.equal(allAnswered([single, multi], { a: ["1"], b: ["z"] }), true);
  assert.deepEqual(answersFrom([single, multi], { b: ["z", "x"], a: ["2"] }), [{ questionId: "a", selectedOptionIds: ["2"] }, { questionId: "b", selectedOptionIds: ["z", "x"] }]);
  assert.equal(answersOnClick([single]), true);
  assert.equal(answersOnClick([multi]), false);
  assert.equal(answersOnClick([single, single]), false);
  assert.deepEqual(chosenLabels(multi, [{ questionId: "b", selectedOptionIds: ["z", "x"] }]), ["X", "Z"]);
  assert.deepEqual(chosenLabels(single, undefined), []);
  assert.equal(allAnswered([single, multi], { a: ["1"] }, { b: " " }), false);
  assert.equal(allAnswered([single, multi], { a: ["1"] }, { b: "w" }), true);
  assert.deepEqual(answersFrom([single], {}, { a: " Three " }), [{ questionId: "a", selectedOptionIds: [], text: "Three" }]);
  assert.deepEqual(chosenLabels(multi, [{ questionId: "b", selectedOptionIds: ["x"], text: "W" }]), ["X", "W"]);
});

test("activitySummary summarizes commands, changed files, explored files, subagents and thoughts", () => {
  const toolItem = (key: number, kind: string, title: string, extra: Record<string, unknown> = {}) => ({ key, kind: "tool" as const, id: `t${key}`, tool: { kind, title, status: "completed", ...extra } });
  const thought = (key: number) => ({ key, kind: "thought" as const, text: "thinking" });
  const sub = (key: number, state = "completed") => ({ key, kind: "subagent" as const, id: `s${key}`, name: "explore", task: "look", state, steps: [], replayed: false });

  assert.deepEqual(activitySummary([thought(1)]), { icon: "bulb", label: "Thought" });
  assert.deepEqual(activitySummary([thought(1), toolItem(2, "execute", "`git status`")]), { icon: "terminal", label: "Ran 1 command" });
  assert.deepEqual(
    activitySummary([
      thought(1),
      ...Array.from({ length: 12 }, (_, index) => toolItem(index + 2, "execute", `cmd ${index}`)),
      toolItem(20, "edit", "Edit a.ts", { locations: [`${root}/a.ts`] }),
      toolItem(21, "edit", "Edit a.ts", { locations: [`${root}/a.ts`] }),
    ]),
    { icon: "hammer", label: "Ran 12 commands and changed 1 file" },
  );
  assert.deepEqual(
    activitySummary([
      toolItem(1, "execute", "`pnpm test`"),
      toolItem(2, "read", "Read a.ts", { locations: [`${root}/a.ts`] }),
      toolItem(3, "edit", "Edit a.ts", { locations: [`${root}/a.ts`] }),
    ]),
    { icon: "hammer", label: "Ran 1 command, explored 1 file and changed 1 file" },
  );
  assert.deepEqual(activitySummary([sub(1), sub(2)]), { icon: "fork", label: "Used 2 subagents" });
});

test("activityHasRunning and activityLiveLabel report the newest live step", () => {
  const toolItem = (key: number, kind: string, title: string, status: string, extra: Record<string, unknown> = {}) => ({ key, kind: "tool" as const, id: `t${key}`, tool: { kind, title, status, ...extra } });
  const thought = (key: number) => ({ key, kind: "thought" as const, text: "hmm" });
  const sub = (key: number, state: string, steps: Array<{ id: string; tool: { kind: string; title: string; status: string; locations?: string[] } }> = []) => ({ key, kind: "subagent" as const, id: `s${key}`, name: "explore", task: "check routes", state, steps, replayed: false });

  assert.equal(activityHasRunning([thought(1), toolItem(2, "execute", "`ls`", "completed")]), false);
  assert.equal(activityHasRunning([thought(1), toolItem(2, "execute", "`ls`", "in_progress")]), true);
  assert.equal(activityHasRunning([sub(1, "running")]), true);
  assert.equal(activityLiveLabel([thought(1)], root), "Thinking…");
  assert.equal(activityLiveLabel([thought(1), toolItem(2, "execute", "`git status`", "in_progress", { command: "git status" })], root), "Running git status");
  assert.equal(activityLiveLabel([toolItem(1, "execute", "`ls`", "completed")], root), "Working…");
  assert.equal(activityLiveLabel([sub(1, "running")], root), "Running check routes");
  assert.equal(activityLiveLabel([sub(1, "running", [{ id: "p1", tool: { kind: "read", title: `Read ${root}/src/a.ts`, status: "in_progress", locations: [`${root}/src/a.ts`] } }])], root), "Reading src/a.ts");
  assert.equal(activityLiveLabel([sub(1, "running"), sub(2, "running")], root), "Running 2 subagents…");
});

test("liveThoughtPreview and activityLiveThought extract the newest thought preview line", () => {
  const toolItem = (key: number) => ({ key, kind: "tool" as const, id: `t${key}`, tool: { kind: "execute", title: "`pnpm test`", status: "in_progress" } });
  const thought = (key: number, text: string) => ({ key, kind: "thought" as const, text });

  assert.equal(liveThoughtPreview("**Checking the parser**\n\nLet me read `src/parse.ts`."), "Checking the parser");
  assert.equal(liveThoughtPreview("The parser drops `//` comments. Next I will check [the tests](test/parse.test.ts)."), "The parser drops // comments.");
  assert.equal(liveThoughtPreview("Still streaming mid-sentence with *emphasis*"), "Still streaming mid-sentence with emphasis");
  assert.equal(liveThoughtPreview("   \n  "), "");

  assert.equal(activityLiveThought([toolItem(1)]), undefined);
  assert.equal(activityLiveThought([thought(1, "   "), toolItem(2)]), undefined);
  assert.equal(activityLiveThought([thought(1, "First thought."), toolItem(2), thought(3, "**Updating tests**\nDetail"), toolItem(4)]), "Updating tests");
  assert.equal(activityLiveThought([thought(1, "First thought."), thought(2, "   "), toolItem(3)]), "First thought.");
});
