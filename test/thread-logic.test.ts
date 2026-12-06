import assert from "node:assert/strict";
import { test } from "node:test";
import { reduce, initialState, toTurns, type Item } from "../src/webview/state";
import type { ChatMessage, ChatStatus } from "../src/protocol";
import { followAction, glideStep, indicator, shouldGlide, turnText } from "../src/webview/thread-logic";

const itemsOf = (...messages: ChatMessage[]): Item[] => reduce(initialState, messages.map((message) => ({ ...message, chatId: "a" }))).byId.a?.items ?? [];
const indicatorFor = (status: ChatStatus, items: Item[]) => indicator(status, toTurns(items), items.at(-1));
const permission: ChatMessage = { type: "permission", id: "p", title: "`ls`", options: [] };

test("an idle chat shows no indicator", () => {
  assert.equal(indicatorFor("idle", itemsOf({ type: "user", text: "hi" })), null);
});

test("a busy chat with no turn or no agent row yet shows the logo", () => {
  assert.equal(indicatorFor("loading", []), "think");
  assert.equal(indicatorFor("starting", itemsOf({ type: "user", text: "hi" })), "think");
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" })), "think");
});

test("the newest turn decides, not an older one", () => {
  const items = itemsOf({ type: "user", text: "one" }, { type: "chunk", text: "Done" }, { type: "user", text: "two" });
  assert.equal(indicatorFor("running", items), "think");
});

test("streaming text or activity needs no indicator", () => {
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, { type: "thought", text: "Hmm" })), null);
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, { type: "chunk", text: "Hel" })), null);
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, { type: "chunk", text: "Looking" }, { type: "tool", id: "t", title: "Run", kind: "execute", status: "in_progress" })), null);
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, { type: "subagent", id: "s", name: "explore", task: "find", state: "running" })), null);
});

test("a loading chat keeps the quiet line until the replay ends", () => {
  assert.equal(indicatorFor("loading", itemsOf({ type: "user", text: "hi" }, { type: "chunk", text: "Hello" })), "working");
});

test("a note at the end of a running turn gets the quiet line", () => {
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, { type: "note", text: "Compacted" })), "working");
});

test("a pending permission request has no indicator, a resolved one does", () => {
  const pending = itemsOf({ type: "user", text: "hi" }, permission);
  assert.equal(indicatorFor("running", pending), null);
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, permission, { type: "permission-resolved", id: "p" })), "working");
});

test("a pending question has no indicator, an answered one does", () => {
  const question: ChatMessage = { type: "question", id: "q", questions: [{ id: "q1", prompt: "Which?", options: [{ id: "a", label: "A" }], allowMultiple: false }] };
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, question)), null);
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, question, { type: "question-resolved", id: "q", outcome: "skipped" })), "working");
});

test("a pending plan has no indicator, a decided one does", () => {
  const plan: ChatMessage = { type: "plan", id: "p", plan: "# P", todos: [] };
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, plan)), null);
  assert.equal(indicatorFor("running", itemsOf({ type: "user", text: "hi" }, plan, { type: "plan-resolved", id: "p", outcome: "rejected" })), "working");
});

test("the text of a turn is its assistant text, in order, without the other rows", () => {
  const items = itemsOf({ type: "user", text: "hi" }, { type: "thought", text: "Hmm" }, { type: "chunk", text: "First.\n" }, { type: "tool", id: "t", title: "Run", kind: "execute", status: "completed" }, { type: "chunk", text: "Second." });
  assert.equal(turnText(toTurns(items)[0]!), "First.\n\nSecond.");
});

test("a turn without assistant text has no text to copy", () => {
  assert.equal(turnText(toTurns(itemsOf({ type: "user", text: "hi" }, { type: "thought", text: "Hmm" }))[0]!), "");
});

const glide = (patch: Partial<Parameters<typeof shouldGlide>[0]>) => shouldGlide({ previous: 1000, height: 1100, loading: false, reduced: false, ...patch });

test("the thread glides when it grew, also by one line of streaming text", () => {
  assert.equal(glide({}), true);
  assert.equal(glide({ height: 1020 }), true);
});

test("the thread does not glide at its first update, during a replay, under reduced motion or when it did not grow", () => {
  assert.equal(glide({ previous: null }), false);
  assert.equal(glide({ loading: true }), false);
  assert.equal(glide({ reduced: true }), false);
  assert.equal(glide({ height: 1000 }), false);
  assert.equal(glide({ height: 900 }), false);
});

test("a glide step moves toward the target without passing it, at any frame rate", () => {
  assert.equal(glideStep(100, 100, 16), 100);
  assert.equal(glideStep(100, 100.4, 16), 100.4);
  const one = glideStep(100, 300, 16);
  assert.ok(one > 100 && one < 300);
  // Two short frames cover the same way as one frame of twice the length.
  assert.ok(Math.abs(glideStep(glideStep(100, 300, 8), 300, 8) - glideStep(100, 300, 16)) < 1e-9);
  assert.ok(glideStep(100, 300, 1e6) > 299.99 && glideStep(100, 300, 1e6) <= 300);
  assert.equal(glideStep(100, 300, 0), 100);
  assert.equal(glideStep(300, 100, -5), 300);
  let position = 100;
  for (let frame = 0; frame < 200 && position !== 300; frame++) position = glideStep(position, 300, 16);
  assert.equal(position, 300);
});

const follow = (patch: Partial<Parameters<typeof followAction>[0]>) => followAction({ previous: 1000, height: 1000, loading: false, reduced: false, newUser: false, ...patch });

test("followAction stays put when height did not grow unless first paint or new user message", () => {
  assert.equal(follow({}), "stay");
  assert.equal(follow({ height: 900 }), "stay");
  assert.equal(follow({ previous: null }), "jump");
  assert.equal(follow({ newUser: true }), "jump");
  assert.equal(follow({ height: 1080 }), "glide");
  assert.equal(follow({ height: 1080, loading: true }), "jump");
  assert.equal(follow({ height: 1080, reduced: true }), "jump");
});
