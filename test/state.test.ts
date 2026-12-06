import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage, ChatSummary, ToWebview } from "../src/protocol";
import { activeChat, attentionCount, groupActivityItems, initialState, isBusy, reduce, toTurns } from "../src/webview/state";
import type { ActivitySubRow, AppState, Item, SubagentItem, Turn } from "../src/webview/state";

const summary = (id: string, patch: Partial<ChatSummary> = {}): ChatSummary => ({ id, title: "New chat", status: "idle", waiting: false, unread: false, added: 0, removed: 0, ...patch });
const chats = (list: ChatSummary[], active: string, instance = "run-1"): ToWebview => ({ type: "chats", chats: list, active, root: null, apiKey: false, instance });
const to = (chatId: string, ...messages: ChatMessage[]): ToWebview[] => messages.map((message) => ({ ...message, chatId }));
const tool = (id: string, status: string, kind = "execute"): ChatMessage => ({ type: "tool", id, title: `Tool ${id}`, kind, status });
const itemsOf = (state: AppState, id = "a"): Item[] => state.byId[id]?.items ?? [];
const shape = (turn: Turn) => turn.rows.map((row) => (row.kind === "item" ? row.item.kind : `${row.kind}:${row.items.length}`));
const subagent = (state: AppState, id: string, chatId = "a"): SubagentItem => {
  const found = itemsOf(state, chatId).find((item) => item.kind === "subagent" && item.id === id);
  assert.ok(found?.kind === "subagent", `subagent ${id} exists`);
  return found;
};
const spawn = (id: string, patch: Partial<Omit<Extract<ChatMessage, { type: "subagent" }>, "type">> = {}): ChatMessage => ({ type: "subagent", id, name: "generalPurpose", task: `Task ${id}`, state: "running", ...patch });
const step = (id: string, toolId: string, status: string, title = `Step ${toolId}`): ChatMessage => ({ type: "subagent-step", id, tool: { id: toolId, title, kind: "read", status } });

test("chunks of the same kind join; a different item starts a new one", () => {
  const state = reduce(initialState, to("a", { type: "user", text: "hi" }, { type: "thought", text: "Think" }, { type: "thought", text: "ing" }, { type: "chunk", text: "Hel" }, { type: "chunk", text: "lo" }, tool("a", "pending"), { type: "chunk", text: "Done" }));
  assert.deepEqual(
    itemsOf(state).map((item) => [item.kind, "text" in item ? item.text : ""]),
    [
      ["user", "hi"],
      ["thought", "Thinking"],
      ["assistant", "Hello"],
      ["tool", ""],
      ["assistant", "Done"],
    ],
  );
});

test("a tool update keeps the card in place and the reply keeps streaming", () => {
  const state = reduce(initialState, to("a", tool("a", "pending"), { type: "chunk", text: "one " }, tool("a", "completed"), { type: "chunk", text: "two" }));
  const items = itemsOf(state);
  assert.equal(items.length, 2);
  const [card, reply] = items;
  assert.equal(card?.kind === "tool" && card.tool.status, "completed");
  assert.equal(card?.key, 1);
  assert.equal(reply?.kind === "assistant" && reply.text, "one two");
});

test("a resolved permission prompt stays, disabled", () => {
  const state = reduce(
    initialState,
    to("a", { type: "permission", id: "1", title: "`cat`", options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }] }, { type: "permission-resolved", id: "1" }),
  );
  const [prompt] = itemsOf(state);
  assert.equal(prompt?.kind === "permission" && prompt.resolved, true);
});

test("a Prism card is replaced by its review ID and keeps its place", () => {
  const pick = { phase: "pick", models: {}, local: {}, gitlab: null } as const;
  const running = { phase: "running", subject: "Uncommitted changes", step: "review", started: 1, checkout: false } as const;
  const state = reduce(initialState, to("a", { type: "user", text: "hi" }, { type: "prism", reviewId: "prism-1", state: pick }, { type: "chunk", text: "after" }, { type: "prism", reviewId: "prism-1", state: running }, { type: "prism", reviewId: "prism-2", state: pick }));
  assert.deepEqual(
    itemsOf(state).map((item) => (item.kind === "prism" ? `prism ${item.id} ${item.state.phase}` : item.kind)),
    ["user", "prism prism-1 running", "assistant", "prism prism-2 pick"],
  );
  const closed = reduce(state, to("a", { type: "prism-closed", reviewId: "prism-1" }));
  assert.deepEqual(itemsOf(closed).map((item) => (item.kind === "prism" ? item.id : item.kind)), ["user", "assistant", "prism-2"]);
});

test("an error keeps its buttons; the chats message sets the root and the API key flag", () => {
  const root = { path: "/repo", source: "detected", marker: "nx.json" } as const;
  const state = reduce(initialState, [
    { type: "chats", chats: [summary("a")], active: "a", root, apiKey: true, instance: "run-1" },
    ...to("a", { type: "error", message: "Authentication required", actions: ["sign-in", "set-api-key"] }, { type: "error", message: "Something else" }),
  ]);
  assert.equal(state.apiKey, true);
  assert.deepEqual(state.root, root);
  assert.deepEqual(
    itemsOf(state).map((item) => item.kind === "error" && item.actions),
    [["sign-in", "set-api-key"], []],
  );
});

test("signed-in and a finished turn drop sign-in errors and keep other errors", () => {
  const start: Parameters<typeof reduce>[1] = [
    { type: "chats", chats: [summary("a")], active: "a", root: null, apiKey: false, instance: "run-1" },
    ...to("a", { type: "error", message: "Authentication required", actions: ["sign-in", "set-api-key"] }, { type: "error", message: "Something else" }),
  ];
  const kinds = (state: ReturnType<typeof reduce>) => itemsOf(state).map((item) => item.kind === "error" && item.message);
  assert.deepEqual(kinds(reduce(initialState, [...start, ...to("a", { type: "signed-in" })])), ["Something else"]);
  assert.deepEqual(kinds(reduce(initialState, [...start, ...to("a", { type: "turn-end", stopReason: "end_turn" })])), ["Something else"]);
});

test("an edit card keeps its turn; a changes card updates in place after a revert", () => {
  const file = { path: "/repo/a.txt", source: "edit", status: "modified", added: 1, removed: 1, revertible: true, reverted: false } as const;
  const state = reduce(
    initialState,
    to(
      "a",
      { type: "tool", id: "e", title: "Edit `/repo/a.txt`", kind: "edit", status: "completed", locations: ["/repo/a.txt"], turn: "turn-1" },
      { type: "changes", turn: "turn-1", files: [file] },
      { type: "user", text: "next" },
      { type: "changes", turn: "turn-1", files: [{ ...file, reverted: true }] },
    ),
  );
  const [edit, changes] = itemsOf(state);
  assert.equal(edit?.kind === "tool" && edit.turn, "turn-1");
  assert.equal(itemsOf(state).length, 3);
  assert.equal(changes?.kind === "changes" && changes.files[0]?.reverted, true);
});

test("a changes card keeps the files that another chat changed too", () => {
  const file = { path: "/repo/a.txt", source: "edit", status: "modified", revertible: true, reverted: false } as const;
  const state = reduce(initialState, to("a", { type: "changes", turn: "t1", files: [file] }, { type: "changes", turn: "t2", files: [file], omitted: 2, sharedWith: ["/repo/a.txt"] }));
  const [first, second] = itemsOf(state);
  assert.deepEqual(first?.kind === "changes" && [first.omitted, first.sharedWith], [0, []]);
  assert.deepEqual(second?.kind === "changes" && [second.omitted, second.sharedWith], [2, ["/repo/a.txt"]]);
});

test("a replayed image joins the newest user message, or starts one after other items", () => {
  const image = { kind: "image", name: "image", mimeType: "image/png", data: "AAAA" } as const;
  const state = reduce(
    initialState,
    to(
      "a",
      { type: "user", text: "look", attachments: [{ kind: "file", path: "/repo/a.ts", folder: false }] },
      { type: "user-attachment", attachment: image },
      { type: "chunk", text: "ok" },
      { type: "user-attachment", attachment: image },
    ),
  );
  assert.deepEqual(
    itemsOf(state).map((item) => (item.kind === "user" ? `user ${item.text}: ${item.attachments.map((attachment) => attachment.kind).join(",")}` : item.kind)),
    ["user look: file,image", "assistant", "user : image"],
  );
});

test("a stop reason other than end_turn adds a note; reset clears the chat", () => {
  const stopped = reduce(initialState, to("a", { type: "turn-end", stopReason: "end_turn" }, { type: "turn-end", stopReason: "cancelled" }));
  assert.deepEqual(
    itemsOf(stopped).map((item) => item.kind === "note" && item.text),
    ["Stopped: cancelled"],
  );
  assert.deepEqual(itemsOf(reduce(stopped, to("a", { type: "reset" }))), []);
});

test("messages go to the chat they name; a background chat gets its chunks and nothing leaks", () => {
  const opened = reduce(initialState, [chats([summary("a"), summary("b")], "a")]);
  const state = reduce(opened, [...to("b", { type: "user", text: "work" }, { type: "chunk", text: "back" }, { type: "chunk", text: "ground" }), ...to("a", { type: "chunk", text: "front" })]);
  assert.equal(state.active, "a");
  assert.deepEqual(
    itemsOf(state, "a").map((item) => item.kind === "assistant" && item.text),
    ["front"],
  );
  assert.deepEqual(
    itemsOf(state, "b").map((item) => ("text" in item ? item.text : "")),
    ["work", "background"],
  );
  const switched = reduce(state, [{ type: "local-switch", chatId: "b" }]);
  assert.equal(activeChat(switched).items.length, 2);
  assert.equal(activeChat(switched).nextKey, 3);
  assert.equal(itemsOf(switched, "a")[0]?.key, 1);
});

test("a message for an unknown chat creates its state, and the first chats message keeps it", () => {
  const early = reduce(initialState, to("a", { type: "chunk", text: "early" }));
  assert.deepEqual(Object.keys(early.byId), ["a"]);
  assert.equal(activeChat(early).items.length, 0);
  const state = reduce(early, [chats([summary("a")], "a")]);
  assert.equal(activeChat(state).items.length, 1);
});

test("the chats message sets the list and drops the state of a closed chat", () => {
  const root = { path: "/repo", source: "setting" } as const;
  const opened = reduce(initialState, [chats([summary("a"), summary("b"), summary("c")], "a"), ...to("a", { type: "chunk", text: "A" }), ...to("b", { type: "chunk", text: "B" }), ...to("c", { type: "chunk", text: "C" })]);
  const state = reduce(opened, [{ type: "chats", chats: [summary("a", { title: "Fix bug", waiting: true, last: "Wants to delete a.ts", added: 3, removed: 1 }), summary("c", { unread: true })], active: "c", root, apiKey: true, instance: "run-1" }]);
  assert.deepEqual(Object.keys(state.byId).sort(), ["a", "c"]);
  assert.equal(itemsOf(state, "a").length, 1);
  assert.equal(itemsOf(state, "c").length, 1);
  assert.equal(state.active, "c");
  assert.deepEqual(state.root, root);
  assert.equal(state.apiKey, true);
  assert.deepEqual(
    state.chats.map((chat) => [chat.id, chat.title, chat.waiting, chat.unread, chat.last, chat.added, chat.removed]),
    [
      ["a", "Fix bug", true, false, "Wants to delete a.ts", 3, 1],
      ["c", "New chat", false, true, undefined, 0, 0],
    ],
  );
});

test("the chats message creates empty states for new chats and takes their status from the list", () => {
  const opened = reduce(initialState, [chats([summary("a")], "a"), ...to("a", { type: "state", status: "idle", options: [] })]);
  const state = reduce(opened, [chats([summary("a", { status: "running" }), summary("b", { status: "loading" })], "b")]);
  assert.equal(state.byId.a?.status, "running");
  assert.equal(state.byId.b?.status, "loading");
  assert.deepEqual(state.byId.b?.items, []);
  assert.equal(activeChat(state).status, "loading");
});

test("local-switch makes the chat active at once and clears its unread flag only", () => {
  const opened = reduce(initialState, [chats([summary("a"), summary("b", { unread: true }), summary("c", { unread: true, waiting: true })], "a")]);
  const state = reduce(opened, [{ type: "local-switch", chatId: "b" }]);
  assert.equal(state.active, "b");
  assert.deepEqual(
    state.chats.map((chat) => [chat.id, chat.unread, chat.waiting]),
    [
      ["a", false, false],
      ["b", false, false],
      ["c", true, true],
    ],
  );
  assert.equal(reduce(state, [{ type: "local-switch", chatId: "b" }]), state);
});

test("activeChat is an empty chat while no chat is active", () => {
  const empty = activeChat(initialState);
  assert.deepEqual([empty.status, empty.options, empty.items, empty.nextKey], ["idle", [], [], 1]);
  assert.equal(activeChat(reduce(initialState, [chats([summary("a")], "a")])).items.length, 0);
});

test("local-error adds an error without buttons to the active chat only", () => {
  const opened = reduce(initialState, [chats([summary("a"), summary("b")], "a")]);
  const state = reduce(opened, [{ type: "local-error", message: "Could not read image" }]);
  assert.deepEqual(
    itemsOf(state, "a").map((item) => item.kind === "error" && [item.message, item.actions]),
    [["Could not read image", []]],
  );
  assert.deepEqual(itemsOf(state, "b"), []);
});

test("a state message sets the status and options of its own chat", () => {
  const model = { id: "model", name: "Model", currentValue: "m1", values: [{ value: "m1", name: "M1" }] };
  const opened = reduce(initialState, [chats([summary("a"), summary("b")], "a")]);
  const state = reduce(opened, to("b", { type: "state", status: "running", options: [model] }));
  assert.equal(state.byId.b?.status, "running");
  assert.deepEqual(state.byId.b?.options, [model]);
  assert.equal(state.byId.a?.status, "idle");
  assert.deepEqual(state.byId.a?.options, []);
});

test("a settings message replaces the values and an equal one keeps the state", () => {
  assert.equal(initialState.settings.coauthorCommits, false);
  assert.equal(initialState.settings.doodle, true);
  assert.equal(initialState.settings.whip, true);
  const next = { coauthorCommits: true, model: "", agentPath: "agent", accentColor: "", doodle: false, whip: false };
  const on = reduce(initialState, [{ type: "settings", settings: next }]);
  assert.equal(on.settings.coauthorCommits, true);
  assert.equal(on.settings.doodle, false);
  assert.equal(on.settings.whip, false);
  assert.equal(reduce(on, [{ type: "settings", settings: { ...next } }]), on);
  assert.equal(reduce(on, [{ type: "settings", settings: { ...next, model: "composer-2.5" } }]).settings.model, "composer-2.5");
});

test("global messages leave the state alone", () => {
  const opened = reduce(initialState, [chats([summary("a")], "a")]);
  const state = reduce(opened, [
    { type: "alert", chatId: "a", kind: "finished" },
    { type: "attach", attachments: [] },
    { type: "insert", text: "@a.ts" },
    { type: "file-results", requestId: 1, files: [], contexts: [] },
    { type: "theme", theme: null },
  ]);
  assert.equal(state, opened);
});

test("a subagent starts running with the time it arrived and no steps", () => {
  const state = reduce(initialState, to("a", spawn("s1", { toolCallId: "task-1", model: "composer-2.5" })), 1000);
  assert.deepEqual(subagent(state, "s1"), {
    kind: "subagent",
    key: 1,
    id: "s1",
    name: "generalPurpose",
    task: "Task s1",
    state: "running",
    toolCallId: "task-1",
    model: "composer-2.5",
    startedAt: 1000,
    steps: [],
    replayed: false,
  });
});

test("subagent steps are upserted by tool ID and keep the order of first appearance", () => {
  let state = reduce(initialState, to("a", spawn("s1"), spawn("s2")), 1000);
  state = reduce(state, to("a", step("s1", "t1", "pending", "Reading a.ts"), step("s1", "t2", "pending", "Reading b.ts"), step("s2", "t1", "pending", "Other")), 2000);
  state = reduce(state, to("a", step("s1", "t1", "completed", "Read a.ts")), 3000);
  assert.deepEqual(
    subagent(state, "s1").steps.map((entry) => [entry.id, entry.tool.title, entry.tool.status]),
    [
      ["t1", "Read a.ts", "completed"],
      ["t2", "Reading b.ts", "pending"],
    ],
  );
  assert.equal("id" in subagent(state, "s1").steps[0]!.tool, false);
  assert.deepEqual(
    subagent(state, "s2").steps.map((entry) => entry.tool.title),
    ["Other"],
  );
});

test("a step or a result of an unknown subagent is ignored", () => {
  const opened = reduce(initialState, [chats([summary("a"), summary("b")], "a"), ...to("a", spawn("s1"))], 1000);
  const state = reduce(opened, [...to("a", step("nope", "t1", "pending"), { type: "subagent-result", id: "nope", text: "x" }), ...to("b", step("s1", "t1", "pending"))], 2000);
  assert.deepEqual(state.byId.a, opened.byId.a);
  assert.deepEqual(state.byId.b?.items, []);
});

test("a subagent keeps its steps and result when its state changes, and stops its timer once", () => {
  let state = reduce(initialState, to("a", spawn("s1")), 1000);
  state = reduce(state, to("a", step("s1", "t1", "completed"), { type: "subagent-result", id: "s1", text: "first" }, { type: "subagent-result", id: "s1", text: "Found 3 routes" }), 2000);
  assert.equal(subagent(state, "s1").result, "Found 3 routes");
  state = reduce(state, to("a", spawn("s1")), 3000);
  assert.deepEqual([subagent(state, "s1").state, subagent(state, "s1").startedAt, subagent(state, "s1").endedAt], ["running", 1000, undefined]);
  state = reduce(state, to("a", spawn("s1", { state: "completed" })), 5000);
  state = reduce(state, to("a", spawn("s1", { state: "completed" })), 9000);
  const done = subagent(state, "s1");
  assert.deepEqual([done.state, done.startedAt, done.endedAt, done.steps.length, done.result], ["completed", 1000, 5000, 1, "Found 3 routes"]);
  assert.equal(itemsOf(state).length, 1);
});

test("a state other than running ends the subagent; one that arrives ended has both times", () => {
  let state = reduce(initialState, to("a", spawn("s1")), 1000);
  state = reduce(state, to("a", spawn("s1", { state: "failed" })), 4000);
  assert.deepEqual([subagent(state, "s1").state, subagent(state, "s1").endedAt], ["failed", 4000]);
  state = reduce(state, to("a", spawn("s2", { state: "completed" })), 6000);
  assert.deepEqual([subagent(state, "s2").startedAt, subagent(state, "s2").endedAt], [6000, 6000]);
});

test("a replayed subagent has no times, also when it ends", () => {
  let state = reduce(initialState, to("a", spawn("s1", { replayed: true })), 1000);
  assert.equal("startedAt" in subagent(state, "s1"), false);
  assert.equal(subagent(state, "s1").replayed, true);
  state = reduce(state, to("a", spawn("s1", { state: "completed", replayed: true })), 2000);
  const done = subagent(state, "s1");
  assert.deepEqual([done.state, "startedAt" in done, "endedAt" in done, done.replayed], ["completed", false, false, true]);
});

test("a turn end cancels the subagents that still run, in that chat only", () => {
  let state = reduce(initialState, [chats([summary("a"), summary("b")], "a"), ...to("a", spawn("s1"), spawn("s2"), spawn("s3", { replayed: true })), ...to("b", spawn("s1"))], 1000);
  state = reduce(state, to("a", spawn("s2", { state: "completed" })), 2000);
  state = reduce(state, to("a", { type: "turn-end", stopReason: "cancelled" }), 3000);
  assert.deepEqual(
    ["s1", "s2", "s3"].map((id) => [subagent(state, id).state, subagent(state, id).endedAt]),
    [
      ["cancelled", 3000],
      ["completed", 2000],
      ["cancelled", undefined],
    ],
  );
  assert.deepEqual([subagent(state, "s1", "b").state, subagent(state, "s1", "b").endedAt], ["running", undefined]);
  assert.deepEqual(
    itemsOf(state).filter((item) => item.kind === "note").map((item) => item.kind === "note" && item.text),
    ["Stopped: cancelled"],
  );
});

test("an end_turn also ends running subagents, and a late state update still sets the state", () => {
  let state = reduce(initialState, to("a", spawn("s1")), 1000);
  state = reduce(state, to("a", { type: "turn-end", stopReason: "end_turn" }), 2000);
  assert.deepEqual([subagent(state, "s1").state, subagent(state, "s1").endedAt], ["cancelled", 2000]);
  assert.equal(itemsOf(state).length, 1);
  state = reduce(state, to("a", spawn("s1", { state: "completed" })), 3000);
  assert.deepEqual([subagent(state, "s1").state, subagent(state, "s1").endedAt], ["completed", 2000]);
});

const subShape = (rows: ActivitySubRow[]) => rows.map((row) => (row.kind === "item" ? row.item.kind : `${row.kind}:${row.items.length}`));

test("toTurns splits at user items and keeps items before the first one in a turn without user", () => {
  const state = reduce(initialState, to("a", { type: "chunk", text: "welcome" }, { type: "user", text: "one" }, { type: "chunk", text: "r1" }, { type: "user", text: "two" }, tool("t", "completed"), { type: "chunk", text: "r2" }));
  const turns = toTurns(itemsOf(state));
  assert.deepEqual(
    turns.map((turn) => [turn.key, turn.user?.text, shape(turn)]),
    [
      [1, undefined, ["assistant"]],
      [2, "one", ["assistant"]],
      [4, "two", ["activity:1", "assistant"]],
    ],
  );
  assert.deepEqual(toTurns([]), []);
  assert.deepEqual(toTurns(itemsOf(reduce(initialState, to("a", { type: "user", text: "alone" })))).map((turn) => [turn.user?.text, turn.rows.length]), [["alone", 0]]);
});

test("toTurns collapses consecutive thoughts, tools and subagents into one activity row and splits on other rows", () => {
  const state = reduce(
    initialState,
    to("a", { type: "user", text: "go" }, { type: "thought", text: "hm" }, tool("r1", "completed", "read"), spawn("s1"), tool("x", "completed", "execute"), { type: "chunk", text: "mid" }, spawn("s2"), tool("e1", "completed", "edit")),
  );
  const [turn] = toTurns(itemsOf(state));
  assert.deepEqual(shape(turn!), ["activity:4", "assistant", "activity:2"]);
  const [first] = turn!.rows;
  assert.equal(first?.kind === "activity" && first.key, 2);
});

test("toTurns hides the Task tool call of a subagent, whichever arrives first, and keeps the activity group intact", () => {
  const task = (id: string): ChatMessage => ({ type: "tool", id, title: `Task: ${id}`, kind: "other", status: "completed" });
  const before = reduce(initialState, to("a", { type: "user", text: "go" }, task("c1"), spawn("s1", { toolCallId: "c1" }), task("c2"), spawn("s2", { toolCallId: "c2" })));
  assert.deepEqual(shape(toTurns(itemsOf(before))[0]!), ["activity:2"]);
  const after = reduce(initialState, to("a", { type: "user", text: "go" }, spawn("s1", { toolCallId: "c1" }), spawn("s2", { toolCallId: "c2" }), task("c1"), task("c2")));
  assert.deepEqual(shape(toTurns(itemsOf(after))[0]!), ["activity:2"]);
  const other = reduce(after, to("a", task("c3")));
  assert.deepEqual(shape(toTurns(itemsOf(other))[0]!), ["activity:3"]);
  const first = reduce(initialState, to("a", task("c1"), spawn("s1", { toolCallId: "c1" })));
  assert.deepEqual(
    toTurns(itemsOf(first)).map((turn) => [turn.key, shape(turn)]),
    [[2, ["activity:1"]]],
  );
  assert.equal(itemsOf(after).length, 5);
});

test("groupActivityItems groups consecutive subagents and read/search calls inside an activity group", () => {
  const state = reduce(
    initialState,
    to("a", { type: "user", text: "go" }, tool("r1", "completed", "read"), tool("s1", "completed", "search"), tool("r2", "completed", "read"), tool("e1", "completed", "edit"), spawn("a1"), spawn("a2"), { type: "thought", text: "hm" }, tool("r3", "completed", "read"), tool("x", "completed", "execute")),
  );
  const [row] = toTurns(itemsOf(state))[0]!.rows;
  assert.equal(row?.kind, "activity");
  const inner = groupActivityItems(row.items);
  assert.deepEqual(subShape(inner), ["explore:3", "tool", "subagents:2", "thought", "explore:1", "tool"]);
  assert.deepEqual(inner[0]?.kind === "explore" && inner[0].items.map((item) => item.id), ["r1", "s1", "r2"]);
  assert.deepEqual(inner[2]?.kind === "subagents" && inner[2].items.map((item) => item.id), ["a1", "a2"]);
});

test("toTurns does not group activity across turns, and a tool update keeps its run", () => {
  const state = reduce(initialState, to("a", tool("r1", "pending", "read"), { type: "user", text: "next" }, tool("r2", "pending", "read"), tool("r1", "completed", "read")));
  assert.deepEqual(toTurns(itemsOf(state)).map(shape), [["activity:1"], ["activity:1"]]);
});

test("attentionCount counts the other chats that wait or have unread results", () => {
  const list = [summary("a", { waiting: true, unread: true }), summary("b", { unread: true }), summary("c", { waiting: true }), summary("d", { waiting: true, unread: true }), summary("e")];
  assert.equal(attentionCount(list, "a"), 3);
  assert.equal(attentionCount(list, "e"), 4);
  assert.equal(attentionCount(list, ""), 4);
  assert.equal(attentionCount([], "a"), 0);
});

test("isBusy is true for every status but idle", () => {
  assert.deepEqual((["idle", "starting", "running", "loading"] as const).map(isBusy), [false, true, true, true]);
});

test("a turn that ends early closes the tool calls that were still running, including a subagent's steps", () => {
  const state = reduce(
    initialState,
    to(
      "a",
      { type: "user", text: "go" },
      { type: "tool", id: "t1", title: "Read a.ts", kind: "read", status: "completed" },
      { type: "tool", id: "t2", title: "`pnpm test`", kind: "execute", status: "in_progress" },
      { type: "tool", id: "t3", title: "Task: x", kind: "other", status: "pending" },
      { type: "subagent", id: "s1", name: "explore", task: "look", state: "running" },
      { type: "subagent-step", id: "s1", tool: { id: "p1", title: "Read b.ts", kind: "read", status: "in_progress" } },
      { type: "subagent-step", id: "s1", tool: { id: "p2", title: "Read c.ts", kind: "read", status: "completed" } },
      { type: "turn-end", stopReason: "cancelled" },
    ),
    1000,
  );
  const items = itemsOf(state);
  assert.deepEqual(
    items.flatMap((item) => (item.kind === "tool" ? [item.tool.status] : [])),
    ["completed", "cancelled", "cancelled"],
  );
  const subagent = items.find((item): item is SubagentItem => item.kind === "subagent");
  assert.deepEqual(subagent?.steps.map((step) => step.tool.status), ["cancelled", "completed"]);
  assert.equal(subagent?.state, "cancelled");
});

test("usage belongs to its chat, survives other messages and clears with null", () => {
  const usage = { used: 10, max: 100, categories: [{ id: "rules", label: "Rules", tokens: 10 }] };
  let state = reduce(initialState, [chats([summary("a"), summary("b")], "a"), ...to("a", { type: "usage", usage })]);
  assert.deepEqual(state.byId.a?.usage, usage);
  assert.equal(state.byId.b?.usage, undefined);
  state = reduce(state, [...to("a", { type: "user", text: "hi" }, { type: "turn-end", stopReason: "end_turn" }), chats([summary("a", { status: "running" }), summary("b")], "a")]);
  assert.deepEqual(state.byId.a?.usage, usage);
  state = reduce(state, to("a", { type: "usage", usage: null }));
  assert.equal(state.byId.a?.usage, undefined);
});

test("the queue belongs to its chat, a new list replaces the old one, and the delivery is app-wide", () => {
  const queued = (id: number, text: string) => ({ id, text, delivery: "queue" as const });
  let state = reduce(initialState, [chats([summary("a"), summary("b")], "a"), ...to("a", { type: "queue", items: [queued(1, "one"), queued(2, "two")] })]);
  assert.deepEqual(state.byId.a?.queue.map((item) => item.text), ["one", "two"]);
  assert.deepEqual(state.byId.b?.queue, []);
  state = reduce(state, to("a", { type: "queue", items: [queued(2, "two")] }));
  assert.deepEqual(state.byId.a?.queue.map((item) => item.id), [2]);
  // A `chats` message keeps the queue.
  state = reduce(state, [chats([summary("a", { status: "running" }), summary("b")], "a")]);
  assert.deepEqual(state.byId.a?.queue.map((item) => item.id), [2]);

  assert.equal(initialState.delivery, "queue");
  const steer = reduce(state, [{ type: "delivery", delivery: "steer" }]);
  assert.equal(steer.delivery, "steer");
  assert.equal(reduce(steer, [{ type: "delivery", delivery: "steer" }]), steer);
});

test("to-do lists replace or merge by ID, belong to their chat, and a reset clears them", () => {
  const todo = (id: string, status: string) => ({ id, content: `Item ${id}`, status });
  const list = (state: AppState, id = "a") => state.byId[id]?.todos?.map((item) => `${item.id}:${item.status}`);
  let state = reduce(initialState, to("a", { type: "todos", merge: false, todos: [todo("1", "in_progress"), todo("2", "pending")] }));
  state = reduce(state, to("a", { type: "todos", merge: true, todos: [todo("1", "completed"), todo("2", "in_progress"), todo("3", "pending")] }));
  assert.deepEqual(list(state), ["1:completed", "2:in_progress", "3:pending"]);
  assert.equal(list(state, "b"), undefined);
  state = reduce(state, to("a", { type: "turn-end", stopReason: "end_turn" }));
  assert.equal(list(state)?.length, 3);
  state = reduce(state, to("a", { type: "todos", merge: false, todos: [todo("9", "pending")] }));
  assert.deepEqual(list(state), ["9:pending"]);
  state = reduce(state, to("a", { type: "reset" }));
  assert.equal(list(state), undefined);
});

test("a chats message from another run drops the restored transcript; the same run keeps it", () => {
  const restored: AppState = { ...initialState, instance: "run-1", byId: { a: { status: "idle", options: [], items: [{ kind: "assistant", text: "old", key: 1 }], nextKey: 2, queue: [] } } };
  assert.equal(itemsOf(reduce(restored, [chats([summary("a")], "a", "run-1")])).length, 1);
  assert.equal(itemsOf(reduce(restored, [chats([summary("a")], "a", "run-2")])).length, 0);
  // A panel that restored nothing adopts the first run it sees and keeps the live messages that came before.
  const live = reduce(initialState, [...to("a", { type: "chunk", text: "hi" }), chats([summary("a")], "a", "run-2")]);
  assert.equal(itemsOf(live).length, 1);
  assert.equal(live.instance, "run-2");
});

test("a restored transcript stops the tool calls of a turn that ended while the panel was away", () => {
  const running: AppState = {
    ...initialState,
    instance: "run-1",
    byId: { a: { status: "running", options: [], items: [{ kind: "tool", id: "t", tool: { title: "Run", kind: "execute", status: "in_progress" }, key: 1 }], nextKey: 2, queue: [] } },
  };
  const still = reduce(running, [chats([summary("a", { status: "running" })], "a")]);
  assert.equal((itemsOf(still)[0] as { tool: { status: string } }).tool.status, "in_progress");
  const ended = reduce(running, [chats([summary("a")], "a")]);
  assert.equal((itemsOf(ended)[0] as { tool: { status: string } }).tool.status, "cancelled");
});

test("a permission or question card that the extension sends again replaces the closed copy", () => {
  const option = { optionId: "allow-once", name: "Allow", kind: "allow_once" } as const;
  const closed: AppState = {
    ...initialState,
    instance: "run-1",
    byId: { a: { status: "running", options: [], items: [{ kind: "permission", id: "1", title: "rm", options: [option], resolved: true, key: 1 }, { kind: "assistant", text: "later", key: 2 }], nextKey: 3, queue: [] } },
  };
  const state = reduce(closed, to("a", { type: "permission", id: "1", title: "rm", options: [option] }));
  const items = itemsOf(state);
  assert.equal(items.length, 2);
  assert.equal(items[0]?.kind === "permission" && items[0].resolved, false);
  assert.equal(items[0]?.key, 1);
});

test("an open question card stays below the reply that the agent writes after it", () => {
  const ask: ChatMessage = { type: "question", id: "q", questions: [{ id: "1", prompt: "Next?", options: [{ id: "a", label: "A" }], allowMultiple: false }] };
  const open = reduce(initialState, to("a", { type: "user", text: "hi" }, ask, { type: "chunk", text: "Found " }, { type: "chunk", text: "one." }, tool("t", "pending")));
  assert.deepEqual(itemsOf(open).map((item) => item.kind), ["user", "assistant", "tool", "question"]);
  assert.equal((itemsOf(open)[1] as { text: string }).text, "Found one.");
  const done = reduce(open, to("a", { type: "question-resolved", id: "q", outcome: "answered" }, { type: "chunk", text: "More" }));
  assert.deepEqual(itemsOf(done).map((item) => item.kind), ["user", "assistant", "tool", "question", "assistant"]);
});

test("the CLI's command list and the pinned commands are kept for the whole panel", () => {
  const commands = [{ name: "goal", description: "Set a goal" }];
  const state = reduce(initialState, [{ type: "commands", commands }, { type: "pinned", names: ["goal", "loop"] }]);
  assert.deepEqual(state.commands, commands);
  assert.deepEqual(state.pinned, ["goal", "loop"]);
  assert.equal(reduce(state, [{ type: "commands", commands: [...commands] }]), state, "the same list changes nothing");
  assert.equal(reduce(state, [{ type: "pinned", names: ["goal", "loop"] }]), state, "the same pins change nothing");
  assert.deepEqual(reduce(state, [{ type: "pinned", names: [] }]).pinned, []);
});

test("a user message keeps the skills that beam put in front of it", () => {
  const skillsOf = (skills: string[]) => {
    const { key, ...item } = itemsOf(reduce(initialState, to("a", { type: "user", text: "ship it", skills })))[0]!;
    return item;
  };
  assert.deepEqual(skillsOf(["goal"]), { kind: "user", text: "ship it", attachments: [], skills: ["goal"] });
  assert.deepEqual(skillsOf([]), { kind: "user", text: "ship it", attachments: [] });
});

test("the Multitask toggle is kept for the whole panel, and a user message keeps the flag only when it is set", () => {
  const on = reduce(initialState, [{ type: "multitask", on: true }]);
  assert.equal(on.multitask, true);
  assert.equal(reduce(on, [{ type: "multitask", on: true }]), on, "the same value changes nothing");
  assert.equal(reduce(on, [{ type: "multitask", on: false }]).multitask, false);
  const { key, ...item } = itemsOf(reduce(initialState, to("a", { type: "user", text: "ship it", multitask: true })))[0]!;
  assert.deepEqual(item, { kind: "user", text: "ship it", attachments: [], multitask: true });
  const { key: other, ...plain } = itemsOf(reduce(initialState, to("a", { type: "user", text: "ship it", multitask: false })))[0]!;
  assert.deepEqual(plain, { kind: "user", text: "ship it", attachments: [] });
});

test("the model catalog and the executor levels are kept for the whole panel", () => {
  const catalog = { "claude-opus-5-5": [{ id: "effort", name: "Effort", category: "thought_level", currentValue: "medium", values: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }] };
  const executors = { "claude-opus-5-5": "claude-opus-5-5-medium" };
  const state = reduce(initialState, [{ type: "model-catalog", catalog }, { type: "executors", executors }]);
  assert.deepEqual(state.catalog, catalog);
  assert.deepEqual(state.executors, executors);
  assert.equal(reduce(state, [{ type: "model-catalog", catalog }]), state, "the same catalog changes nothing");
  assert.deepEqual(reduce(initialState, []).catalog, {});
});

test("seed fills an empty chat with the kept items, adds a loading note for a cut, closes running tools, and leaves a chat with items alone", () => {
  const kept = [
    { kind: "user", text: "hi", attachments: [], key: 5 },
    { kind: "tool", id: "t", tool: { id: "t", title: "Run", kind: "execute", status: "in_progress" }, key: 6 },
    { kind: "bad" },
  ];
  let state = reduce(initialState, [chats([summary("a")], "a"), ...to("a", { type: "seed", items: kept })]);
  assert.deepEqual(itemsOf(state).map((item) => item.kind), ["note", "user", "tool"]);
  const run = itemsOf(state)[2];
  assert.equal(run?.kind === "tool" && run.tool.status, "cancelled");
  assert.equal(state.byId.a?.nextKey, 7);
  assert.equal(state.byId.a?.seeded, 3);

  // A whole chat from key 1 has nothing cut, and a second seed changes nothing.
  state = reduce(initialState, [chats([summary("b")], "b"), ...to("b", { type: "seed", items: [{ kind: "assistant", text: "x", key: 1 }] })]);
  assert.deepEqual(itemsOf(state, "b").map((item) => item.kind), ["assistant"]);
  assert.equal(reduce(state, to("b", { type: "seed", items: kept })), state);
});

test("replay replaces the seeded items, keeps what came after them below it, counts the swap, and is ignored without a seed", () => {
  const kept = [{ kind: "assistant", text: "tail", key: 9 }];
  const replay: ChatMessage = { type: "replay", messages: [{ type: "user", text: "first", attachments: [] }, { type: "chunk", text: "old reply" }, { type: "user", text: "second", attachments: [] }, { type: "chunk", text: "tail" }] };
  const seeded = reduce(initialState, [chats([summary("a")], "a"), ...to("a", { type: "seed", items: kept }, { type: "user", text: "typed meanwhile", attachments: [] })]);
  const state = reduce(seeded, to("a", replay));
  assert.deepEqual(itemsOf(state).map((item) => (item.kind === "user" || item.kind === "assistant" ? item.text : item.kind)), ["first", "old reply", "second", "tail", "typed meanwhile"]);
  assert.deepEqual(itemsOf(state).map((item) => item.key), [1, 2, 3, 4, 5]);
  assert.equal(state.byId.a?.nextKey, 6);
  assert.equal(state.byId.a?.seeded, undefined);
  assert.equal(state.byId.a?.swapped, 1);

  // No seed, no swap: a second replay or a replay for a live chat adds nothing.
  assert.equal(reduce(state, to("a", replay)), state);
});

test("each Prism tab keeps its own step; a step comes to the front only when the extension says so; closing removes one tab", () => {
  const pick = { phase: "pick" as const, models: {}, local: {}, gitlab: null };
  const run = { phase: "running" as const, subject: "Uncommitted changes", step: "review" as const, started: 1, checkout: false };
  const a = reduce(initialState, [{ type: "review", reviewId: "p1", state: pick, front: true }]);
  assert.deepEqual(a.reviews, { p1: pick });
  assert.equal(a.reviewFront, "p1");
  const two = reduce(a, [{ type: "review", reviewId: "p2", state: pick, front: true }]);
  assert.deepEqual(Object.keys(two.reviews), ["p1", "p2"]);
  assert.equal(two.reviewFront, "p2");
  const hidden = reduce(two, [{ type: "local-review-hide" }]);
  assert.equal(hidden.reviewFront, "");
  // An update of a tab that nobody looks at changes its step and leaves the front alone.
  const updated = reduce(hidden, [{ type: "review", reviewId: "p1", state: run }]);
  assert.equal(updated.reviews.p1?.phase, "running");
  assert.equal(updated.reviews.p2, pick);
  assert.equal(updated.reviewFront, "");
  assert.deepEqual(Object.keys(updated.reviews), ["p1", "p2"], "the tab keeps its place");
  const closed = reduce(reduce(updated, [{ type: "review", reviewId: "p2", state: pick, front: true }]), [{ type: "local-review-close", reviewId: "p2" }]);
  assert.deepEqual(Object.keys(closed.reviews), ["p1"]);
  assert.equal(closed.reviewFront, "");
  assert.equal(reduce(closed, [{ type: "local-review-close", reviewId: "p2" }]), closed, "closing a closed tab changes nothing");
});
