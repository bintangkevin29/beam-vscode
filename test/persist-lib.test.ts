import assert from "node:assert/strict";
import { test } from "node:test";
import type { Attachment, ReviewResult } from "../src/protocol";
import { clearDrafts, exportDrafts, importDrafts, loadDraft, saveDraft } from "../src/webview/composer-lib";
import { MAX_ITEMS, RECENT_ITEMS, RECENT_TTL, remember, restore, snapshot } from "../src/webview/persist-lib";
import { initialState, type AppState, type ChatState, type Item } from "../src/webview/state";

const chat = (items: Item[], patch: Partial<ChatState> = {}): ChatState => ({ status: "idle", options: [], items, nextKey: items.length + 1, queue: [], ...patch });
const assistant = (key: number, text = "x"): Item => ({ kind: "assistant", text, key });
const stateOf = (byId: Record<string, ChatState>, instance = "run-1"): AppState => ({ ...initialState, instance, byId });
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const image: Attachment = { kind: "image", name: "a.png", mimeType: "image/png", data: "AAAA" };

test("a saved transcript comes back after JSON, with the unread parts of the chat state reset", () => {
  const items: Item[] = [{ kind: "user", text: "hi", attachments: [], key: 1 }, assistant(2, "hello")];
  const state = stateOf({ a: chat(items, { status: "running", queue: [{ id: 1, text: "later", delivery: "queue" }], todos: [{ id: "1", content: "do", status: "pending" }] }) });
  const saved = snapshot(state, {});
  assert.ok(saved);
  const restored = restore(roundTrip(saved));
  assert.equal(restored?.instance, "run-1");
  const back = restored?.byId.a;
  assert.equal(back?.items.length, 2);
  assert.equal(back?.status, "running");
  assert.deepEqual(back?.queue, []);
  assert.deepEqual(back?.options, []);
  assert.equal(back?.todos?.length, 1);
  assert.equal(back?.nextKey, 3);
});

test("an editor tab's chat entry is saved under `editor` and comes back", () => {
  const record = { id: "chat-3", sessionId: "s-1", title: "Work", titled: true };
  const saved = snapshot({ ...stateOf({ "chat-3": chat([]) }), record }, {});
  assert.deepEqual((roundTrip(saved) as { editor?: unknown }).editor, record);
  assert.deepEqual(restore(roundTrip(saved))?.record, record);
  assert.equal(restore(roundTrip(snapshot(stateOf({ a: chat([]) }), {})))?.record, undefined);
});

test("nothing is saved before the extension run is known, and a broken or foreign save restores nothing", () => {
  assert.equal(snapshot(stateOf({ a: chat([assistant(1)]) }, ""), {}), null);
  for (const raw of [undefined, null, "x", {}, { v: 1, instance: "i", chats: {} }, { v: 3, instance: "i", chats: {} }, { v: 2, instance: "", chats: {} }, { v: 2, instance: "i" }]) assert.equal(restore(raw), null);
});

test("a chat keeps its newest items, and a restored key never repeats", () => {
  const items = Array.from({ length: MAX_ITEMS + 50 }, (_, i) => assistant(i + 1));
  const saved = snapshot(stateOf({ a: chat(items) }), {});
  assert.equal(saved?.chats.a?.items.length, MAX_ITEMS);
  assert.equal(saved?.chats.a?.items[0]?.key, 51);
  const bad = restore({ v: 2, instance: "i", chats: { a: { status: "weird", items: [assistant(7), { kind: 3 }, null], nextKey: 1 } }, drafts: {} });
  assert.equal(bad?.byId.a?.items.length, 1);
  assert.equal(bad?.byId.a?.nextKey, 8);
  assert.equal(bad?.byId.a?.status, "idle");
});

test("open permission and question cards come back closed", () => {
  const items: Item[] = [
    { kind: "permission", id: "1", title: "rm", options: [], resolved: false, key: 1 },
    { kind: "question", id: "2", questions: [], key: 2 },
    { kind: "question", id: "3", questions: [], outcome: "answered", key: 3 },
    { kind: "plan", id: "4", plan: "# P", todos: [], key: 4 },
    { kind: "plan", id: "5", plan: "# P", todos: [], outcome: "rejected", key: 5 },
  ];
  const back = restore(roundTrip(snapshot(stateOf({ a: chat(items) }), {})))?.byId.a?.items;
  assert.equal(back?.[0]?.kind === "permission" && back[0].resolved, true);
  assert.equal(back?.[1]?.kind === "question" && back[1].outcome, "cancelled");
  assert.equal(back?.[2]?.kind === "question" && back[2].outcome, "answered");
  assert.equal(back?.[3]?.kind === "plan" && back[3].outcome, "cancelled");
  assert.equal(back?.[4]?.kind === "plan" && back[4].outcome, "rejected");
});

test("a Prism card comes back only when it is done", () => {
  const result: ReviewResult = { advice: "merge", findings: [], dropped: [], subject: "Uncommitted changes" };
  const items: Item[] = [
    { kind: "prism", id: "prism-1", state: { phase: "pick", models: {}, local: {}, gitlab: null }, key: 1 },
    { kind: "prism", id: "prism-2", state: { phase: "running", subject: "Uncommitted changes", step: "review", started: 1, checkout: false }, key: 2 },
    { kind: "prism", id: "prism-3", state: { phase: "done", result }, key: 3 },
  ];
  const back = restore(roundTrip(snapshot(stateOf({ a: chat(items) }), {})))?.byId.a?.items;
  assert.deepEqual(back?.map((item) => item.kind === "prism" && item.id), ["prism-3"]);
});

test("images go first when the save is too big", () => {
  const big: Attachment = { ...image, data: "A".repeat(3_500_000) };
  const items: Item[] = [{ kind: "user", text: "look", attachments: [big], key: 1 }, assistant(2)];
  const saved = snapshot(stateOf({ a: chat(items) }), { a: { text: "draft", tokens: [], chips: [big], caret: null } });
  const user = saved?.chats.a?.items[0];
  assert.equal(user?.kind === "user" && user.attachments.length, 0);
  assert.equal(saved?.chats.a?.items.length, 2);
  assert.equal(saved?.drafts.a?.chips.length, 0);
  assert.equal(saved?.drafts.a?.text, "draft");
});

test("drafts survive JSON with their tokens, and a malformed draft is skipped", () => {
  clearDrafts();
  const file: Attachment = { kind: "file", path: "/repo/a.ts", folder: false };
  saveDraft("a", { text: "see @a.ts", tokens: new Map([["@a.ts", file]]), chips: [image], caret: [9, 9] });
  saveDraft("empty", { text: "", tokens: new Map(), chips: [], caret: null });
  const saved = roundTrip(exportDrafts()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(saved), ["a"]);
  clearDrafts();
  importDrafts({ ...saved, bad: { text: 1 } });
  const draft = loadDraft("a");
  assert.equal(draft?.text, "see @a.ts");
  assert.deepEqual(draft?.tokens.get("@a.ts"), file);
  assert.deepEqual(draft?.caret, [9, 9]);
  assert.equal(loadDraft("bad"), undefined);
  clearDrafts();
});

test("the history cache keeps a dozen items per session, outlives the tab, and drops entries after 48 hours", () => {
  const items = Array.from({ length: 20 }, (_, i) => assistant(i + 1));
  const open = { ...stateOf({ a: chat(items) }), chats: [{ id: "a", sessionId: "s1", title: "t", status: "idle" as const, waiting: false, unread: false, added: 0, removed: 0 }] };
  const t0 = 1_000_000;
  let recent = remember({}, open, t0);
  assert.equal(recent.s1?.items.length, RECENT_ITEMS);
  assert.equal(recent.s1?.items[0]?.key, 9);

  // The tab closes: the tail stays. A chat without items or a session adds nothing.
  recent = remember(recent, stateOf({}), t0 + 1000);
  assert.deepEqual(Object.keys(recent), ["s1"]);

  const saved = snapshot(open, {}, recent);
  assert.equal(restore(roundTrip(saved), t0 + RECENT_TTL - 1)?.recent.s1?.items.length, RECENT_ITEMS);
  assert.deepEqual(restore(roundTrip(saved), t0 + RECENT_TTL)?.recent, {});
  assert.deepEqual(remember(recent, stateOf({}), t0 + RECENT_TTL), {});
});

test("the history cache keeps no images, skips seeded chats, and a save without it restores an empty cache", () => {
  const user: Item = { kind: "user", text: "look", attachments: [image], key: 1 };
  const open = { ...stateOf({ a: chat([user]) }), chats: [{ id: "a", sessionId: "s1", title: "t", status: "idle" as const, waiting: false, unread: false, added: 0, removed: 0 }] };
  const kept = remember({}, open, 1).s1?.items[0];
  assert.equal(kept?.kind === "user" && kept.attachments.length, 0);
  const seeded = { ...stateOf({ a: chat([{ kind: "note", text: "Loading conversation…", key: 0 }, assistant(9)], { seeded: 2 }) }), chats: open.chats };
  assert.equal(remember({ s1: { at: 1, items: [assistant(9)] } }, seeded, 2).s1?.items.length, 1);
  assert.deepEqual(restore({ v: 2, instance: "i", chats: {}, drafts: {} })?.recent, {});
});
