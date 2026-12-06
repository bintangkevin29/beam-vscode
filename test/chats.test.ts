import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeAfterClose,
  answerText,
  asksAbout,
  blockingChat,
  echoesSkill,
  plansWhat,
  attentionCount,
  attentionTooltip,
  changedLines,
  compactionNote,
  noticeText,
  planTodos,
  describeLast,
  enqueue,
  finishedStep,
  getRecent,
  isModelOption,
  isResourceExhausted,
  RETRY_DELAYS_MS,
  retryNote,
  overlaps,
  parseAskQuestion,
  parseRecent,
  parseTodos,
  putRecent,
  RECENT_TTL,
  replyLine,
  restoreOptions,
  RunText,
  sharedWith,
  statusBarText,
  tabState,
  templateOptions,
  titleFromMessage,
  todosFromToolInput,
  toolStep,
  validAnswers,
  wantsTo,
  type ReviewWindow,
  parseCommands,
  cleanNames,
  pinnedText,
  splitSkills,
  MULTITASK_NOTE,
  PLAN_MODELS_NOTE,
  splitMultitask,
  stripAskNote,
  stripPlanModels,
  withAskNote,
  withMultitask,
  withPlanModels,
  planAttachment,
  BUILD_PROMPT,
  buildSubagentPrompt,
  isBuildPrompt,
  isPrismPrompt,
  isSystemPrompt,
  parseReviewTarget,
  PRISM_PROMPT,
} from "../src/chats";
import { textLabel, type ChatStatus, type ChatSummary, type ConfigSelect, type FileChangeInfo } from "../src/protocol";
import { TurnReview } from "../src/review";

const option = (id: string, currentValue: string, values: string[], category?: string): ConfigSelect => ({ id, name: id, category, currentValue, values: values.map((value) => ({ value, name: value })) });
const mode = (value = "agent") => option("mode", value, ["agent", "plan", "ask"], "mode");
const model = (value = "fake-model") => option("model", value, ["fake-model", "composer-2.5"], "model");
const effort = (value = "medium") => option("effort", value, ["low", "medium", "high"], "thought_level");
const fast = (value = "false") => option("fast", value, ["false", "true"], "model_config");

const chat = (id: string, fields: Partial<ChatSummary> = {}): ChatSummary => ({ id, title: id, status: "idle", waiting: false, unread: false, added: 0, removed: 0, ...fields });

test("a title is the first 44 characters of the message, or the whole message when it is shorter", () => {
  assert.equal(titleFromMessage("  Fix the\n  token refresh  "), "Fix the token refresh");
  assert.equal(titleFromMessage("x".repeat(44)), "x".repeat(44));
  assert.equal(titleFromMessage("x".repeat(45)), `${"x".repeat(44)}…`);
  assert.equal(titleFromMessage("😀".repeat(50)), `${"😀".repeat(44)}…`);
  assert.equal(titleFromMessage(" \n "), undefined);
});

test("a title echoes a skill when it starts with the skill's name", () => {
  assert.ok(echoesSkill("Caveman Ponytail", ["caveman", "ponytail"]));
  assert.ok(echoesSkill("  split to prs", ["split-to-prs"]));
  assert.ok(!echoesSkill("Fix Not Applied", ["caveman", "ponytail"]));
  assert.ok(!echoesSkill("Caveman Ponytail", []));
});

test("the model and its parameters are model options, the mode is not", () => {
  assert.deepEqual([mode(), model(), effort(), fast(), option("model", "x", [])].map(isModelOption), [false, true, true, true, true]);
  // A CLI that lists full model IDs without categories still has the `model` option.
  assert.equal(isModelOption({ id: "model" }), true);
  assert.equal(isModelOption({ id: "mode" }), false);
  assert.equal(isModelOption({ id: "context", category: "model_config" }), true);
  // A parameter with another category, or none, counts too: only the mode is a per-session option.
  assert.equal(isModelOption({ id: "verbosity", category: "other" }), true);
  assert.equal(isModelOption({ id: "verbosity" }), true);
  assert.equal(isModelOption({ id: "x", category: "mode" }), false);
});

test("a new chat starts in Agent mode with the model of the newest answer", () => {
  assert.deepEqual(templateOptions([mode("plan"), model("composer-2.5"), fast("true")]), [mode("agent"), model("composer-2.5"), fast("true")]);
  assert.deepEqual(templateOptions([]), []);
});

function fakeCli(initial: ConfigSelect[]) {
  const calls: string[] = [];
  let options = initial;
  const apply = async (id: string, value: string): Promise<ConfigSelect[]> => {
    calls.push(`${id}=${value}`);
    if (id === "model") options = [mode(), model(value), ...(value === "fake-model" ? [effort(), fast()] : [fast()])];
    else options = options.map((candidate) => (candidate.id === id ? { ...candidate, currentValue: value } : candidate));
    return options;
  };
  return { calls, apply };
}

test("restoring options applies the model first, then only the parameters that the new model has", async () => {
  const cli = fakeCli([mode(), model("fake-model"), effort("medium"), fast("false")]);
  // The chat's mode and effort come before its model in the list; the effort belongs to the model it had before.
  const wanted = [mode("plan"), effort("high"), model("composer-2.5"), fast("true")];
  const { options, failed } = await restoreOptions([mode(), model("fake-model"), effort("medium"), fast("false")], wanted, cli.apply);
  assert.deepEqual(cli.calls, ["model=composer-2.5", "mode=plan", "fast=true"]);
  assert.deepEqual(failed, []);
  assert.deepEqual(options, [mode("plan"), model("composer-2.5"), fast("true")]);
  assert.equal(options.some((candidate) => candidate.id === "effort"), false);
});

test("restoring options skips values that are already set, unlisted values and failed calls", async () => {
  const fresh = [mode(), model("fake-model"), effort("medium"), fast("false")];
  const calls: string[] = [];
  const result = await restoreOptions(fresh, [mode("plan"), model("fake-model"), effort("extreme"), fast("true")], async (id, value) => {
    calls.push(`${id}=${value}`);
    if (id === "fast") throw new Error("Invalid value");
    return fresh.map((candidate) => (candidate.id === id ? { ...candidate, currentValue: value } : candidate));
  });
  assert.deepEqual(calls, ["mode=plan", "fast=true"]);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0]?.id, "fast");
  assert.equal(result.options.find((candidate) => candidate.id === "mode")?.currentValue, "plan");
});

test("the step line names what the agent does", () => {
  const root = "/repo";
  assert.equal(toolStep({ kind: "read", title: "Read /repo/src/a.ts (1 - 30)", locations: ["/repo/src/a.ts"] }, root), "Reading src/a.ts");
  assert.equal(toolStep({ kind: "edit", title: "Edit `/repo/src/a.ts`", locations: ["/repo/src/a.ts"] }, root), "Editing src/a.ts");
  assert.equal(toolStep({ kind: "edit", title: "Edit File" }, root), "Editing a file");
  assert.equal(toolStep({ kind: "delete", title: "Delete File", locations: ["/repo/old.ts"] }, root), "Deleting old.ts");
  assert.equal(toolStep({ kind: "execute", title: "`pnpm test`", command: "pnpm test" }, root), "Running pnpm test");
  assert.equal(toolStep({ kind: "execute", title: "`pnpm test`" }, root), "Running pnpm test");
  assert.equal(toolStep({ kind: "search", title: "Find `*.json`" }, root), "Searching *.json");
  assert.equal(toolStep({ kind: "think", title: "Thinking" }, root), "Thinking");
  assert.equal(toolStep({ kind: "other", title: "Create Plan" }, root), "Create Plan");
  // A file outside the root keeps its absolute path.
  assert.equal(toolStep({ kind: "read", title: "Read", locations: ["/elsewhere/b.ts"] }, root), "Reading /elsewhere/b.ts");
});

test("the step line fits 60 characters and keeps the end of a path", () => {
  const deep = `/repo/${"folder/".repeat(12)}file.ts`;
  const line = toolStep({ kind: "read", title: "Read", locations: [deep] }, "/repo");
  assert.ok([...line].length <= 60);
  assert.ok(line.startsWith("Reading …"));
  assert.ok(line.endsWith("folder/file.ts"));
  const command = toolStep({ kind: "execute", title: "x", command: `echo ${"a".repeat(100)}\nsecond line` }, "/repo");
  assert.ok([...command].length <= 60);
  assert.ok(command.startsWith("Running echo aaa"));
  assert.ok(command.endsWith("…"));
  assert.ok(!command.includes("second"));
});

test("a permission request becomes 'Wants to ...'", () => {
  assert.equal(wantsTo("Delete `/repo/auth-v1.ts`", "edit", "/repo"), "Wants to delete auth-v1.ts");
  assert.equal(wantsTo("`rm -rf dist`", "execute", "/repo"), "Wants to run rm -rf dist");
  assert.equal(wantsTo("Not in allowlist: cat", "execute"), "Needs approval: Not in allowlist: cat");
  assert.equal(wantsTo("The agent is asking for permission", undefined), "Needs your approval");
  assert.equal(wantsTo(undefined, undefined), "Needs your approval");
  assert.ok([...wantsTo(`Delete ${"x".repeat(100)}`, "edit")].length <= 60);
});

test("a finished chat shows the first line of its reply, or Done, Stopped, or the error", () => {
  assert.equal(replyLine("\n\n## Fixed the cache key\n\nMore text."), "Fixed the cache key");
  assert.equal(replyLine("- **Done**: `19` tests pass"), "Done: 19 tests pass");
  assert.equal(replyLine("x".repeat(80))?.length, 60);
  assert.equal(replyLine("   "), undefined);
  assert.equal(finishedStep("All set.\nBye", "end_turn", false), "All set.");
  assert.equal(finishedStep("", "end_turn", false), "Done");
  assert.equal(finishedStep("partial", "cancelled", false), "Stopped");
  assert.equal(finishedStep("partial", undefined, true), "Stopped by an error");
});

test("the last line is the approval request first, then the running subagents, then the step, then the outcome", () => {
  const base = { status: "running" as const, runningSubagents: 0 };
  assert.equal(describeLast({ ...base, step: "Reading a.ts", outcome: "Done" }), "Reading a.ts");
  assert.equal(describeLast({ ...base, runningSubagents: 1, step: "Reading a.ts" }), "1 subagent running");
  assert.equal(describeLast({ ...base, runningSubagents: 2, step: "Reading a.ts" }), "2 subagents running");
  assert.equal(describeLast({ ...base, runningSubagents: 2, waitingFor: "Wants to delete a.ts" }), "Wants to delete a.ts");
  assert.equal(describeLast({ status: "idle", runningSubagents: 0, step: "Reading a.ts", outcome: "Done" }), "Done");
  assert.equal(describeLast({ status: "idle", runningSubagents: 0 }), undefined);
});

test("the changed lines skip reverted files and files without counts", () => {
  const file = (fields: Partial<FileChangeInfo>): FileChangeInfo => ({ path: "/a", source: "edit", status: "modified", revertible: true, reverted: false, ...fields });
  assert.deepEqual(changedLines([file({ added: 3, removed: 1 }), file({ added: 10, removed: 10, reverted: true }), file({}), file({ added: 2, removed: 0 })]), { added: 5, removed: 1 });
  assert.deepEqual(changedLines([]), { added: 0, removed: 0 });
});

test("the changed lines skip an other change in a shared file, because another chat's edit caused it", () => {
  const file = (fields: Partial<FileChangeInfo>): FileChangeInfo => ({ path: "/a", source: "edit", status: "modified", revertible: true, reverted: false, ...fields });
  const files = [file({ path: "/a", source: "edit", added: 1, removed: 1 }), file({ path: "/b", source: "other", added: 2, removed: 2 }), file({ path: "/c", source: "other", added: 4, removed: 0 })];
  assert.deepEqual(changedLines(files, new Set(["/b"])), { added: 5, removed: 1 });
  // An own edit in a shared file still counts.
  assert.deepEqual(changedLines(files, new Set(["/a", "/b"])), { added: 5, removed: 1 });
  assert.deepEqual(changedLines(files), { added: 7, removed: 3 });
});

test("attention counts chats that wait or finished unseen, not the chat the user looks at", () => {
  const chats = [chat("a", { waiting: true }), chat("b", { unread: true }), chat("c"), chat("d", { waiting: true, status: "running" })];
  assert.equal(attentionCount(chats, "a", true), 2);
  assert.equal(attentionCount(chats, "c", true), 3);
  assert.equal(attentionCount([chat("a", { unread: true })], "a", true), 0);
  assert.equal(attentionCount([], "a", true), 0);
});

test("with a hidden panel, attention counts the active chat too", () => {
  const chats = [chat("a", { waiting: true }), chat("b", { unread: true }), chat("c")];
  assert.equal(attentionCount(chats, "a", false), 2);
  assert.equal(attentionCount([chat("a", { unread: true })], "a", false), 1);
  assert.equal(attentionTooltip(chats, "a", false), "1 waiting for approval, 1 finished");
  assert.equal(attentionTooltip(chats, "a", true), "1 finished");
  assert.equal(attentionTooltip([chat("a")], "a", true), "");
});

test("the status bar text counts agents that work and agents that wait", () => {
  assert.equal(statusBarText([chat("a", { status: "running" }), chat("b", { status: "starting" }), chat("c", { status: "running", waiting: true })]), "$(sync~spin) 2 agents working · 1 waiting for approval");
  assert.equal(statusBarText([chat("a", { status: "running" }), chat("b")]), "$(sync~spin) 1 agent working");
  assert.equal(statusBarText([chat("a", { status: "running", waiting: true })]), "$(bell) 1 waiting for approval");
  assert.equal(statusBarText([chat("a"), chat("b", { status: "loading" })]), undefined);
  assert.equal(statusBarText([]), undefined);
});

test("closing the active tab activates the tab that takes its place, or the one before", () => {
  assert.equal(activeAfterClose(["a", "b", "c"], "b"), "c");
  assert.equal(activeAfterClose(["a", "b", "c"], "c"), "b");
  assert.equal(activeAfterClose(["a", "b"], "a"), "b");
  assert.equal(activeAfterClose(["a"], "a"), undefined);
});

test("a subagent's result is its newest uninterrupted run of message chunks", () => {
  const text = new RunText();
  text.message("Looking");
  text.message(" around.");
  assert.equal(text.text, "Looking around.");
  text.interrupt();
  text.message("The answer");
  text.message(" is 4");
  assert.equal(text.text, "The answer is 4");
  // An interruption without text after it keeps the run.
  text.interrupt();
  assert.equal(text.text, "The answer is 4");
  text.interrupt();
  text.interrupt();
  text.message("Final");
  assert.equal(text.text, "Final");
});

const window = (id: string, chatId: string, start: number, end: number | undefined, ...paths: string[]): ReviewWindow => ({ id, chatId, start, end, paths });

test("two turns overlap when each starts before the other ends", () => {
  assert.equal(overlaps({ start: 1, end: 4 }, { start: 3, end: 6 }), true);
  assert.equal(overlaps({ start: 3, end: 6 }, { start: 1, end: 4 }), true);
  assert.equal(overlaps({ start: 1, end: 3 }, { start: 3, end: 6 }), false);
  assert.equal(overlaps({ start: 1, end: 2 }, { start: 5 }), false);
  assert.equal(overlaps({ start: 1 }, { start: 5 }), true);
  assert.equal(overlaps({ start: 1, end: 10 }, { start: 3, end: 4 }), true);
});

test("a file is shared when a chat that ran at the same time touched it", () => {
  const mine = window("t2", "a", 2, 8);
  const running = window("t1", "b", 1, undefined, "/r/shared.ts", "/r/other.ts");
  const finishedLater = window("t3", "c", 5, 9, "/r/also.ts");
  const finishedBefore = window("t0", "d", 0, 2, "/r/early.ts");
  const startedAfter = window("t4", "e", 8, 12, "/r/late.ts");
  const own = window("t5", "a", 3, 4, "/r/mine.ts");
  const changed = ["/r/shared.ts", "/r/mine.ts", "/r/also.ts", "/r/early.ts", "/r/late.ts", "/r/untouched.ts"];
  assert.deepEqual(sharedWith(mine, [mine, running, finishedLater, finishedBefore, startedAfter, own], changed), ["/r/shared.ts", "/r/also.ts"]);
  assert.deepEqual(sharedWith(mine, [], changed), []);
  assert.deepEqual(sharedWith(mine, [running], []), []);
});

test("a review reports the files that its edit tool calls touched, also without a net change, and not the other changes", async () => {
  const review = new TurnReview("turn-1", undefined);
  review.track("/tmp/beam-chats-test-missing-a.txt");
  review.track("/tmp/beam-chats-test-missing-b.txt", true);
  review.track("/tmp/beam-chats-test-missing-a.txt");
  assert.deepEqual(review.touchedPaths(), ["/tmp/beam-chats-test-missing-a.txt", "/tmp/beam-chats-test-missing-b.txt"]);
  await review.finish();
  assert.deepEqual(review.touchedPaths(), ["/tmp/beam-chats-test-missing-a.txt", "/tmp/beam-chats-test-missing-b.txt"]);
});

test("enqueue puts a queued message last, and steer and interrupt before the queued ones in the order they came", () => {
  const item = (id: number, delivery: "steer" | "interrupt" | "queue") => ({ id, delivery });
  let queue = enqueue([], item(1, "queue"));
  queue = enqueue(queue, item(2, "queue"));
  assert.deepEqual(queue.map((entry) => entry.id), [1, 2]);
  queue = enqueue(queue, item(3, "interrupt"));
  queue = enqueue(queue, item(4, "steer"));
  queue = enqueue(queue, item(5, "queue"));
  assert.deepEqual(queue.map((entry) => entry.id), [3, 4, 1, 2, 5]);
  assert.deepEqual(enqueue([item(1, "queue")], item(2, "steer")).map((entry) => entry.id), [2, 1]);
});

test("parseAskQuestion reads the documented request and refuses one that the user could not answer by option ID", () => {
  const request = { toolCallId: "call_1", title: " Need input ", questions: [{ id: "q1", prompt: "Which mode?", options: [{ id: "agent", label: "Agent" }, { id: "plan" }], allowMultiple: true }, { id: "q2", prompt: "Sure?", options: [{ id: "y", label: "Yes" }] }] };
  assert.deepEqual(parseAskQuestion(request), {
    title: "Need input",
    questions: [
      { id: "q1", prompt: "Which mode?", options: [{ id: "agent", label: "Agent" }, { id: "plan", label: "plan" }], allowMultiple: true },
      { id: "q2", prompt: "Sure?", options: [{ id: "y", label: "Yes" }], allowMultiple: false },
    ],
  });
  assert.equal(parseAskQuestion({ questions: request.questions.slice(1) })?.title, undefined);
  for (const bad of [undefined, null, {}, { questions: [] }, { questions: [{ id: "q", prompt: "p", options: [] }] }, { questions: [{ id: "q", options: [{ id: "a" }] }] }, { questions: [{ prompt: "p", options: ["Yes", "No"] }] }, { questions: [request.questions[0], { id: "q3", prompt: "p" }] }]) assert.equal(parseAskQuestion(bad), undefined);
});

test("parseAskQuestion with requireIds=false accepts plain string options and omitted IDs for ask_user", () => {
  assert.deepEqual(
    parseAskQuestion({ title: " Next ", questions: [{ prompt: "Proceed?", options: [" Yes ", "No"] }, { id: "q0", prompt: "Keep?", options: [{ id: "k", label: "Keep" }, { label: "Drop" }] }] }, false),
    {
      title: "Next",
      questions: [
        { id: "q1", prompt: "Proceed?", options: [{ id: "o0", label: "Yes" }, { id: "o1", label: "No" }], allowMultiple: false },
        { id: "q0", prompt: "Keep?", options: [{ id: "k", label: "Keep" }, { id: "o1", label: "Drop" }], allowMultiple: false },
      ],
    },
  );
  for (const bad of [{ questions: [{ prompt: "p", options: [false, false] }] }, { questions: [{ prompt: "  ", options: ["Yes", "No"] }] }, { questions: [{ prompt: "p", options: ["", "  "] }] }]) {
    assert.equal(parseAskQuestion(bad, false), undefined);
  }
});

test("plansWhat names the plan, else says it is ready", () => {
  assert.equal(plansWhat("Rate limit the API"), "Plan: Rate limit the API");
  assert.equal(plansWhat("  "), "Plan: ready to build");
  assert.equal(plansWhat(undefined), "Plan: ready to build");
});

test("planAttachment carries the plan and its to-dos under a URI whose label names the plan", () => {
  const attachment = planAttachment({ name: "Rate limit & cache", overview: "Limit calls.", plan: "# Plan\n- step", todos: [{ content: "add limiter" }, { content: "test it" }] });
  assert.equal(textLabel(attachment.uri), "Plan: Rate limit & cache");
  assert.equal(attachment.text, "Limit calls.\n\n# Plan\n- step\n\nTo-dos:\n1. add limiter\n2. test it");
  assert.equal(planAttachment({ plan: "x", todos: [] }).text, "x");
  assert.equal(textLabel(planAttachment({ plan: "x", todos: [] }).uri), "Plan: Plan");
});

test("asksAbout names the title, else the first prompt, in one short line", () => {
  const questions = [{ id: "q", prompt: "Which color?", options: [{ id: "r", label: "Red" }], allowMultiple: false }];
  assert.equal(asksAbout("Need input", questions), "Asks: Need input");
  assert.equal(asksAbout(undefined, questions), "Asks: Which color?");
  assert.ok([...asksAbout("x".repeat(200), questions)].length <= 60);
});

test("validAnswers needs one answer for each question, with known options, and one option for a single-choice question", () => {
  const questions = [
    { id: "a", prompt: "A?", options: [{ id: "1", label: "One" }, { id: "2", label: "Two" }], allowMultiple: false },
    { id: "b", prompt: "B?", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }], allowMultiple: true },
  ];
  assert.deepEqual(validAnswers(questions, [{ questionId: "b", selectedOptionIds: ["x", "y", "x"] }, { questionId: "a", selectedOptionIds: ["2"] }]), [{ questionId: "a", selectedOptionIds: ["2"] }, { questionId: "b", selectedOptionIds: ["x", "y"] }]);
  for (const bad of [undefined, [], [{ questionId: "a", selectedOptionIds: ["1"] }], [{ questionId: "a", selectedOptionIds: ["1", "2"] }, { questionId: "b", selectedOptionIds: ["x"] }], [{ questionId: "a", selectedOptionIds: ["3"] }, { questionId: "b", selectedOptionIds: ["x"] }], [{ questionId: "a", selectedOptionIds: [] }, { questionId: "b", selectedOptionIds: ["x"] }], [{ questionId: "a", selectedOptionIds: ["1"] }, { questionId: "c", selectedOptionIds: ["x"] }]]) assert.equal(validAnswers(questions, bad), undefined);
  const typed = [{ questionId: "a", selectedOptionIds: [], text: " Three " }, { questionId: "b", selectedOptionIds: ["x"], text: "z" }];
  assert.equal(validAnswers(questions, typed), undefined);
  assert.deepEqual(validAnswers(questions, typed, true), [{ questionId: "a", selectedOptionIds: [], text: "Three" }, { questionId: "b", selectedOptionIds: ["x"], text: "z" }]);
  assert.equal(validAnswers(questions, [{ questionId: "a", selectedOptionIds: ["1"], text: "Three" }, { questionId: "b", selectedOptionIds: ["x"] }], true), undefined);
  assert.equal(validAnswers(questions, [{ questionId: "a", selectedOptionIds: [], text: "  " }, { questionId: "b", selectedOptionIds: ["x"] }], true), undefined);
});

test("answerText names each question with the labels that the user chose, and says so when the user skipped", () => {
  const questions = [
    { id: "a", prompt: "Which color?", options: [{ id: "1", label: "Red" }, { id: "2", label: "Blue" }], allowMultiple: false },
    { id: "b", prompt: "Which fruits?", options: [{ id: "x", label: "Apple" }, { id: "y", label: "Pear" }, { id: "z", label: "Plum" }], allowMultiple: true },
  ];
  assert.equal(answerText(questions, [{ questionId: "b", selectedOptionIds: ["x", "z"] }, { questionId: "a", selectedOptionIds: ["2"] }]), "My answers to your questions:\n- Which color? Blue\n- Which fruits? Apple, Plum");
  assert.equal(answerText(questions, [{ questionId: "a", selectedOptionIds: [], text: "Green" }, { questionId: "b", selectedOptionIds: ["y"], text: "Kiwi" }]), "My answers to your questions:\n- Which color? Green\n- Which fruits? Pear, Kiwi");
  assert.equal(answerText(questions, undefined), "I skipped your questions. Use your best judgment and continue.");
});

test("parseTodos reads the list of cursor/update_todos and drops items it cannot show", () => {
  assert.deepEqual(parseTodos({ toolCallId: "t", merge: true, todos: [{ id: "1", content: "A", status: "in_progress" }, { id: 2, content: "B" }, { id: "3" }, { content: "no id" }, null] }), {
    merge: true,
    todos: [
      { id: "1", content: "A", status: "in_progress" },
      { id: "2", content: "B", status: "pending" },
    ],
  });
  assert.equal(parseTodos({ todos: [] })?.merge, false);
  assert.equal(parseTodos({}), undefined);
  assert.equal(parseTodos(undefined), undefined);
});

test("todosFromToolInput reads the items of an Update TODOs tool call and turns TODO_STATUS_* into plain statuses", () => {
  const input = { _toolName: "updateTodos", todos: [{ id: "1", content: "A", status: "TODO_STATUS_IN_PROGRESS", createdAt: "1", dependencies: [] }, { id: "2", content: "B", status: "TODO_STATUS_COMPLETED" }, { id: "3", content: "C" }, { id: "4" }] };
  assert.deepEqual(todosFromToolInput(input), [
    { id: "1", content: "A", status: "in_progress" },
    { id: "2", content: "B", status: "completed" },
    { id: "3", content: "C", status: "pending" },
  ]);
  // The first `tool_call` of a replayed call has no list yet, and other tools are no lists.
  assert.equal(todosFromToolInput({ _toolName: "updateTodos" }), undefined);
  assert.equal(todosFromToolInput({ _toolName: "other", todos: [] }), undefined);
  assert.equal(todosFromToolInput(undefined), undefined);
});

test("resource_exhausted is the only error that retries, and its delays grow", () => {
  assert.equal(isResourceExhausted("RetriableError: [resource_exhausted] Error"), true);
  assert.equal(isResourceExhausted("RetriableError: [unavailable] Error"), false);
  assert.equal(isResourceExhausted("Authentication required"), false);
  assert.ok(RETRY_DELAYS_MS.length > 0);
  assert.ok(RETRY_DELAYS_MS.every((delay, index) => index === 0 || delay > (RETRY_DELAYS_MS[index - 1] ?? 0)));
  assert.equal(retryNote(15_000, 2, 3), "Cursor is rate-limited (resource_exhausted). Retrying in 15 s (2 of 3). Stop cancels the retry.");
});

test("parseCommands keeps the names of the CLI's commands and skills, sorted, without the ones that cannot be pinned", () => {
  const list = [{ name: "split-to-prs", description: " Split work " }, { name: "/goal" }, { name: "copy-request-id", description: "x" }, { name: "has space" }, { name: "goal", description: "dup" }, { description: "no name" }, null];
  assert.deepEqual(parseCommands(list), [{ name: "goal", description: "" }, { name: "split-to-prs", description: "Split work" }]);
  assert.deepEqual(parseCommands(undefined), []);
});

test("pinnedText puts the pinned commands in front of the message", () => {
  const commands = [{ name: "goal", description: "" }, { name: "caveman", description: "" }];
  assert.equal(pinnedText(["goal"], "ship it", commands), "/goal ship it");
  assert.equal(pinnedText(["goal", "caveman"], "ship it", commands), "/goal /caveman ship it");
  assert.equal(pinnedText(["goal"], "  ", commands), "/goal");
  assert.equal(pinnedText([], "ship it", commands), "ship it");
  // The user's own slash command wins, and a pin that the CLI no longer lists is skipped. Before the CLI sent its list, the pins apply.
  assert.equal(pinnedText(["goal"], "/loop 5m check", commands), "/loop 5m check");
  assert.equal(pinnedText(["gone"], "ship it", commands), "ship it");
  assert.equal(pinnedText(["gone", "goal"], "ship it", commands), "/goal ship it");
  assert.equal(pinnedText(["goal"], "ship it", []), "/goal ship it");
});

test("cleanNames reads a pin list and an older single name", () => {
  assert.deepEqual(cleanNames(["/goal", " caveman ", "goal", "", 3, null]), ["goal", "caveman"]);
  assert.deepEqual(cleanNames("/goal"), ["goal"]);
  assert.deepEqual(cleanNames(null), []);
  assert.deepEqual(cleanNames(undefined), []);
});

test("splitSkills takes the leading names that the CLI lists off the message", () => {
  const commands = [{ name: "goal", description: "" }, { name: "caveman", description: "" }];
  assert.deepEqual(splitSkills("/goal /caveman ship it", commands), { skills: ["goal", "caveman"], text: "ship it" });
  assert.deepEqual(splitSkills("/goal", commands), { skills: ["goal"], text: "" });
  assert.deepEqual(splitSkills("/goal /goal ship /caveman", commands), { skills: ["goal"], text: "ship /caveman" });
  // An unknown name, a path and a message without a slash stay as they are. Without the CLI's list, nothing is split.
  assert.deepEqual(splitSkills("/gone ship it", commands), { skills: [], text: "/gone ship it" });
  assert.deepEqual(splitSkills("/goal /src/a.ts", commands), { skills: ["goal"], text: "/src/a.ts" });
  assert.deepEqual(splitSkills("ship it", commands), { skills: [], text: "ship it" });
  assert.deepEqual(splitSkills("/goal ship it", []), { skills: [], text: "/goal ship it" });
});

test("withMultitask adds the note after the message, and splitMultitask takes it off again", () => {
  assert.equal(withMultitask("ship it", true), `ship it\n\n${MULTITASK_NOTE}`);
  assert.deepEqual(splitMultitask(withMultitask("ship it", true)), { multitask: true, text: "ship it" });
  assert.equal(withMultitask("ship it", false), "ship it");
  // Blank text has nothing to split, and a slash command would read the note as its arguments.
  assert.equal(withMultitask("  ", true), "  ");
  assert.equal(withMultitask("/loop 5m check", true), "/loop 5m check");
  assert.deepEqual(splitMultitask("ship it"), { multitask: false, text: "ship it" });
  assert.deepEqual(splitMultitask(`${MULTITASK_NOTE} then more`), { multitask: false, text: `${MULTITASK_NOTE} then more` });
  // With pinned names the note stays after the text, so the names still start the prompt.
  const commands = [{ name: "goal", description: "" }];
  const sent = pinnedText(["goal"], withMultitask("ship it", true), commands);
  assert.equal(sent, `/goal ship it\n\n${MULTITASK_NOTE}`);
  const skills = splitSkills(sent, commands);
  assert.deepEqual({ skills: skills.skills, ...splitMultitask(skills.text) }, { skills: ["goal"], multitask: true, text: "ship it" });
});

test("withAskNote adds the note after the message, and stripAskNote takes it off again", () => {
  assert.equal(stripAskNote(withAskNote("fix it")), "fix it");
  assert.equal(stripAskNote("fix it\n\nTo ask the user anything, a yes/no confirmation such as \"Should I apply it?\" included, call the `ask_user` tool of the `beam` MCP server instead of writing the question, then end your turn."), "fix it", "an older chat's note");
  assert.equal(withAskNote("/goal fix it"), "/goal fix it");
  assert.equal(withAskNote("  "), "  ");
  const all = withPlanModels(withMultitask(withAskNote("plan it"), true), true);
  const split = splitMultitask(stripPlanModels(all));
  assert.deepEqual({ multitask: split.multitask, text: stripAskNote(split.text) }, { multitask: true, text: "plan it" });
});

test("withPlanModels adds the note after the message, and stripPlanModels takes it off again", () => {
  assert.equal(withPlanModels("plan it", true), `plan it\n\n${PLAN_MODELS_NOTE}`);
  assert.equal(stripPlanModels(withPlanModels("plan it", true)), "plan it");
  assert.equal(withPlanModels("plan it", false), "plan it");
  assert.equal(withPlanModels("  ", true), "  ");
  assert.equal(withPlanModels("/goal plan it", true), "/goal plan it");
  assert.equal(stripPlanModels("plan it"), "plan it");
  // Both notes: the plan note is last, and each one comes off in turn.
  const both = withPlanModels(withMultitask("plan it", true), true);
  assert.deepEqual(splitMultitask(stripPlanModels(both)), { multitask: true, text: "plan it" });
});

test("planTodos numbers the entries and drops the ones without text", () => {
  assert.deepEqual(planTodos([{ content: "A", status: "completed" }, { content: "" }, null, { content: "B" }]), [
    { id: "plan-0", content: "A", status: "completed" },
    { id: "plan-3", content: "B", status: "pending" },
  ]);
  assert.deepEqual(planTodos(undefined), []);
});

test("noticeText prefixes warnings and errors; compactionNote speaks only when a compaction ends", () => {
  assert.equal(noticeText("info", "Hi"), "Hi");
  assert.equal(noticeText("warning", "Hi"), "Warning: Hi");
  assert.equal(noticeText("error", "Hi"), "Error: Hi");
  assert.equal(compactionNote("in_progress"), undefined);
  assert.equal(compactionNote("completed"), "Context compacted");
  assert.equal(compactionNote("failed", "too big"), "Context compaction failed: too big");
  assert.equal(compactionNote("cancelled"), "Context compaction cancelled");
});

test("buildSubagentPrompt names the legacy model ID only when there is one", () => {
  const withModel = buildSubagentPrompt("claude-opus-5-5-high");
  assert.match(withModel, /one Task subagent for the whole plan/);
  assert.match(withModel, /`subagent_type` generalPurpose and `model` `claude-opus-5-5-high`/);
  // The parent cannot write to-dos while its Task runs, so it seeds the ids and the subagent updates them.
  assert.match(withModel, /TodoWrite once, with merge false.*ids `1`/);
  assert.match(withModel, /tell the subagent to track the to-dos with TodoWrite, merge true, with those ids/);
  // The plain Build prompt implements the plan itself, so the two never read the same.
  assert.notEqual(withModel, BUILD_PROMPT);
  const without = buildSubagentPrompt();
  assert.doesNotMatch(without, /`model`/);
  assert.match(without, /`subagent_type` generalPurpose,/);
});

test("isPrismPrompt matches the hidden Prism prompt and no user text", () => {
  assert.ok(isPrismPrompt(PRISM_PROMPT));
  assert.ok(!isPrismPrompt("Prism finished reviewing the changes. Report them."));
  assert.ok(!isPrismPrompt(BUILD_PROMPT));
  assert.ok(!isPrismPrompt(""));
});

test("isSystemPrompt matches CLI-injected system notification turns and no user text", () => {
  assert.ok(isSystemPrompt("<timestamp>Sunday, Nov 22, 2026, 6:01 PM (UTC+7)</timestamp>\n<system_notification>\nThe following task has finished.\n<task>\nkind: shell\nstatus: success\n</task>\n</system_notification>"));
  assert.ok(isSystemPrompt("<timestamp>Monday, Nov 23, 2026, 3:46 PM (UTC+7)</timestamp>\n<system_notification>\nThe following task has finished.\n<task>\nkind: shell\nstatus: success\n</task>\n</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>"));
  assert.ok(isSystemPrompt("<system_notification>done</system_notification>"));
  assert.ok(isSystemPrompt("<task_notification>done</task_notification>\n<agent_notification>ok</agent_notification>"));
  assert.ok(isSystemPrompt("<system_reminder>note</system_reminder>"));
  assert.ok(isSystemPrompt("<system-reminder>note</system-reminder>"));
  assert.ok(!isSystemPrompt("<timestamp>Sunday, Nov 22, 2026</timestamp>"));
  assert.ok(!isSystemPrompt("<user_query>hello</user_query>"));
  assert.ok(!isSystemPrompt("<timestamp>Monday, Nov 23, 2026</timestamp>\n<user_query>hello</user_query>"));
  assert.ok(!isSystemPrompt("fix <system_notification> showing in history"));
  assert.ok(!isSystemPrompt("<system_notification>done</system_notification> why did this show?"));
  assert.ok(!isSystemPrompt("<system_notification>a</system_notification> middle <system_notification>b</system_notification>"));
  assert.ok(!isSystemPrompt(""));
});

test("parseReviewTarget reads the scopes, a merge request by number or URL, and a branch compare, and nothing else", () => {
  assert.deepEqual(parseReviewTarget(" Uncommitted "), { kind: "uncommitted" });
  assert.deepEqual(parseReviewTarget("branch"), { kind: "branch" });
  assert.deepEqual(parseReviewTarget("!231"), { kind: "mr", iid: 231 });
  assert.deepEqual(parseReviewTarget("231"), { kind: "mr", iid: 231 });
  assert.deepEqual(parseReviewTarget("https://gitlab.example.com/team/monorepo/-/merge_requests/231"), { kind: "mr", iid: 231, project: "team/monorepo" });
  assert.deepEqual(parseReviewTarget("https://gitlab/group/sub/app/-/merge_requests/7/diffs?view=inline"), { kind: "mr", iid: 7, project: "group/sub/app" });
  for (const other of [undefined, 231, "", "my changes", "https://gitlab/group/app/-/issues/3"]) assert.equal(parseReviewTarget(other), undefined);
  // A base branch wins over the target; a blank or non-text one counts as none.
  assert.deepEqual(parseReviewTarget(undefined, " master "), { kind: "compare", base: "master" });
  assert.deepEqual(parseReviewTarget(undefined, "origin/main", "feat/x"), { kind: "compare", base: "origin/main", head: "feat/x" });
  assert.deepEqual(parseReviewTarget("231", "master", " "), { kind: "compare", base: "master" });
  assert.deepEqual(parseReviewTarget("branch", "  ", "feat/x"), { kind: "branch" });
  assert.equal(parseReviewTarget(undefined, 5, "feat/x"), undefined);
});

test("isBuildPrompt matches both build prompts and no user text", () => {
  assert.ok(isBuildPrompt(BUILD_PROMPT));
  assert.ok(isBuildPrompt(buildSubagentPrompt()));
  assert.ok(isBuildPrompt(buildSubagentPrompt("grok-4.7-high-fast")));
  assert.ok(isBuildPrompt("Implement the plan with one Task subagent per to-do, one after another, never in parallel. For each to-do in order: …"));
  assert.ok(!isBuildPrompt("Implement the plan for the login page"));
  assert.ok(!isBuildPrompt(""));
});

test("a chat that edits is blocked by another running Agent chat on the same root, not by a reader or an idle one", () => {
  const item = (id: string, status: ChatStatus, modeValue: string | undefined, root?: string) => ({ id, status, options: modeValue ? [mode(modeValue)] : [], ...(root ? { root: { path: root } } : {}) });
  const me = item("a", "idle", "agent");
  assert.equal(blockingChat(me, [me, item("b", "running", "agent")])?.id, "b");
  assert.equal(blockingChat(me, [item("b", "starting", undefined)])?.id, "b");
  assert.equal(blockingChat(me, [item("b", "idle", "agent"), item("c", "running", "plan"), item("d", "running", "ask")]), undefined);
  assert.equal(blockingChat(me, [item("b", "running", "agent", "/repo/.beamworktree/x")]), undefined);
  assert.equal(blockingChat(item("a", "idle", "plan"), [item("b", "running", "agent")]), undefined);
  assert.equal(blockingChat(item("a", "idle", "agent", "/repo/.beamworktree/x"), [item("b", "running", "agent")]), undefined);
});

test("tabState maps waiting, busy, unread, and idle with waiting taking precedence", () => {
  assert.equal(tabState({ status: "idle", waiting: false, unread: false }), "idle");
  assert.equal(tabState({ status: "starting", waiting: false, unread: false }), "working");
  assert.equal(tabState({ status: "running", waiting: false, unread: false }), "working");
  assert.equal(tabState({ status: "loading", waiting: false, unread: false }), "working");
  assert.equal(tabState({ status: "running", waiting: true, unread: true }), "waiting");
  assert.equal(tabState({ status: "idle", waiting: false, unread: true }), "done");
});

test("recent chat tails trim to 12 items, expire after 48 hours, cap at 20 chats, and drop oversized payloads", () => {
  const t0 = 1_000_000;
  const items = Array.from({ length: 15 }, (_, i) => ({ kind: "assistant", text: `r${i + 1}`, key: i + 1 }));
  let store = putRecent({}, "s1", items, t0);
  assert.equal(getRecent(store, "s1", t0 + RECENT_TTL - 1)?.length, 12);
  assert.equal((getRecent(store, "s1", t0)![0] as { key: number }).key, 4);
  assert.equal(getRecent(store, "s1", t0 + RECENT_TTL), undefined);
  assert.deepEqual(parseRecent(store, t0 + RECENT_TTL), {});

  for (let i = 2; i <= 25; i++) store = putRecent(store, `s${i}`, [{ kind: "assistant", text: "ok", key: 1 }], t0 + i);
  assert.equal(Object.keys(store).length, 20);
  assert.equal(getRecent(store, "s1", t0 + 30), undefined);
  assert.ok(getRecent(store, "s25", t0 + 30));

  const huge = [{ kind: "assistant", text: "x".repeat(2_500_000), key: 1 }];
  const afterHuge = putRecent(store, "s-big", huge, t0 + 40);
  assert.equal(getRecent(afterHuge, "s-big", t0 + 40), undefined);
  assert.ok(getRecent(afterHuge, "s25", t0 + 40));
});
