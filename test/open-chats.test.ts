import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOpenChats } from "../src/open-chats";

const record = (patch: Record<string, unknown> = {}) => ({ v: 1, instance: "run", next: 3, active: "chat-2", chats: [{ id: "chat-1", sessionId: "s1", title: "A", titled: true }, { id: "chat-2", title: "New chat", titled: false }], ...patch });

test("a tab keeps the absolute path of its worktree, and drops a relative one", () => {
  const saved = parseOpenChats(record({ chats: [{ id: "chat-1", title: "A", root: "/repo/.beamworktree/x" }, { id: "chat-2", title: "B", root: "rel/x" }] }), 8);
  assert.equal(saved?.chats[0]?.root, "/repo/.beamworktree/x");
  assert.equal(saved?.chats[1]?.root, undefined);
});

test("the model of each tab comes back with the record, and a broken one is dropped", () => {
  const saved = parseOpenChats(record({ chats: [
    { id: "chat-1", sessionId: "s1", title: "A", titled: true, model: { model: "composer-2.5", values: { fast: "true", broken: 3 } } },
    { id: "chat-2", title: "B", titled: false, model: "composer-2.5" },
  ] }), 8);
  assert.deepEqual(saved?.chats.map((chat) => chat.model), [{ model: "composer-2.5", values: { fast: "true" } }, undefined]);
});

test("a saved record comes back as it was", () => {
  assert.deepEqual(parseOpenChats(JSON.parse(JSON.stringify(record())), 8), {
    v: 1,
    instance: "run",
    next: 3,
    active: "chat-2",
    chats: [{ id: "chat-1", sessionId: "s1", title: "A", titled: true }, { id: "chat-2", title: "New chat", titled: false }],
  });
});

test("anything else is no record", () => {
  for (const raw of [undefined, null, "x", {}, record({ v: 2 }), record({ instance: "" }), record({ chats: [] }), record({ chats: [{ id: "tab" }] }), record({ chats: "x" })]) assert.equal(parseOpenChats(raw, 8), undefined);
});

test("the next ID stays above every tab, the active tab is one of the tabs, and the cap and duplicates apply", () => {
  assert.equal(parseOpenChats(record({ next: 1 }), 8)?.next, 3);
  assert.equal(parseOpenChats(record({ next: "7" }), 8)?.next, 3);
  assert.equal(parseOpenChats(record({ active: "chat-9" }), 8)?.active, "chat-1");
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `chat-${i + 1}`, title: "t", titled: false }));
  assert.equal(parseOpenChats(record({ chats: many }), 8)?.chats.length, 8);
  assert.equal(parseOpenChats(record({ chats: [many[0], many[0], { id: "chat-5", title: 3 }] }), 8)?.chats.map((chat) => chat.id).join(), "chat-1,chat-5");
  assert.equal(parseOpenChats(record({ chats: [{ id: "chat-1", sessionId: "", title: "A" }] }), 8)?.chats[0]?.sessionId, undefined);
});
