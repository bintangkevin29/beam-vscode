import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_CHATS } from "../src/protocol";
import { agentStatus, atCap, CAP_TITLE, credentialsLabel, editorStatus, needsSwitch, prismStatus, prismTitle, rootName, shortTitle, tabAfterClose, tabLabel, tabTarget, toastText } from "../src/webview/header-status";

const chat = (patch: Partial<{ status: "idle" | "starting" | "running" | "loading"; waiting: boolean; unread: boolean; last: string }> = {}) => ({ title: "Fix the build", status: "idle" as const, waiting: false, unread: false, ...patch });

test("a chat that waits is Needs approval, even while it is busy", () => {
  assert.equal(agentStatus(chat({ waiting: true, status: "running" })), "waiting");
  assert.equal(agentStatus(chat({ waiting: true, unread: true })), "waiting");
});

test("every status but idle is Working; idle is Finished only while unread", () => {
  for (const status of ["starting", "running", "loading"] as const) assert.equal(agentStatus(chat({ status })), "working");
  assert.equal(agentStatus(chat({ status: "running", unread: true })), "working");
  assert.equal(agentStatus(chat({ unread: true })), "done");
  assert.equal(agentStatus(chat()), "idle");
});

test("the tab label is the title and the status label", () => {
  assert.equal(tabLabel(chat({ status: "running" })), "Fix the build · Working");
  assert.equal(tabLabel(chat({ waiting: true })), "Fix the build · Needs approval");
  assert.equal(tabLabel(chat({ unread: true })), "Fix the build · Finished");
  assert.equal(tabLabel(chat()), "Fix the build · Idle");
});

test("editorStatus shows live progress and stays absent while idle", () => {
  assert.equal(editorStatus(chat()), undefined);
  assert.equal(editorStatus(chat({ unread: true })), "Finished");
  assert.equal(editorStatus(chat({ status: "starting", last: "Done" })), "Starting…");
  assert.equal(editorStatus(chat({ status: "loading", last: "Done" })), "Loading…");
  assert.equal(editorStatus(chat({ status: "running" })), "Working");
  assert.equal(editorStatus(chat({ status: "running", last: "Running pnpm test" })), "Running pnpm test");
  assert.equal(editorStatus(chat({ waiting: true, status: "running" })), "Needs approval");
  assert.equal(editorStatus(chat({ waiting: true, status: "running", last: "Wants to delete a.ts" })), "Wants to delete a.ts");
});

test("shortTitle keeps 34 characters and adds an ellipsis only when it cuts", () => {
  const exact = "x".repeat(34);
  assert.equal(shortTitle(exact), exact);
  assert.equal(shortTitle(`${exact}y`), `${exact}…`);
  assert.equal(shortTitle("short"), "short");
  const emoji = "😀".repeat(40);
  assert.equal(shortTitle(emoji), `${"😀".repeat(34)}…`);
});

test("the toast text names the chat and what happened", () => {
  assert.equal(toastText("waiting", "Remove auth"), "“Remove auth” needs your approval");
  assert.equal(toastText("finished", "Remove auth"), "“Remove auth” finished");
  assert.equal(toastText("finished", "a".repeat(40)), `“${"a".repeat(34)}…” finished`);
});

test("rootName is the last folder of the root path", () => {
  assert.equal(rootName({ path: "/work/monorepo", source: "detected", marker: "nx.json" }), "monorepo");
  assert.equal(rootName({ path: "/work/monorepo/", source: "setting" }), "monorepo");
  assert.equal(rootName({ path: "C:\\work\\app", source: "workspace-folder" }), "app");
  assert.equal(rootName({ path: "/", source: "workspace-folder" }), "/");
  assert.equal(rootName(null), "");
});

test("the credentials row says which login the agent uses", () => {
  assert.equal(credentialsLabel(true), "Using CURSOR_API_KEY from beam");
  assert.equal(credentialsLabel(true, true), "Saved Cursor login overrides beam's API key — sign out of the CLI to use CURSOR_API_KEY");
  assert.equal(credentialsLabel(false), "Using the saved Cursor login");
});

test("the cap is MAX_CHATS and its tooltip names it", () => {
  assert.equal(atCap(MAX_CHATS - 1), false);
  assert.equal(atCap(MAX_CHATS), true);
  assert.equal(atCap(MAX_CHATS + 1), true);
  assert.equal(CAP_TITLE, `beam keeps at most ${MAX_CHATS} chats open. Close one first.`);
});

test("a click switches unless the chat is active and has been seen", () => {
  assert.equal(needsSwitch({ id: "a", unread: false }, "b"), true);
  assert.equal(needsSwitch({ id: "a", unread: true }, "b"), true);
  assert.equal(needsSwitch({ id: "a", unread: false }, "a"), false);
  assert.equal(needsSwitch({ id: "a", unread: true }, "a"), true);
});

test("arrow keys wrap around, Home and End jump, other keys do nothing", () => {
  assert.equal(tabTarget(3, 0, "ArrowRight"), 1);
  assert.equal(tabTarget(3, 2, "ArrowRight"), 0);
  assert.equal(tabTarget(3, 0, "ArrowLeft"), 2);
  assert.equal(tabTarget(3, 2, "ArrowLeft"), 1);
  assert.equal(tabTarget(3, 1, "Home"), 0);
  assert.equal(tabTarget(3, 1, "End"), 2);
  assert.equal(tabTarget(3, 1, "ArrowDown"), null);
  assert.equal(tabTarget(1, 0, "ArrowRight"), 0);
  assert.equal(tabTarget(0, 0, "ArrowRight"), null);
});

test("closing a tab moves the focus to the next one, else the previous one", () => {
  assert.equal(tabAfterClose(3, 0), 1);
  assert.equal(tabAfterClose(3, 1), 2);
  assert.equal(tabAfterClose(3, 2), 1);
  assert.equal(tabAfterClose(2, 1), 0);
  assert.equal(tabAfterClose(1, 0), null);
});

test("a Prism tab is titled by what it reviews, and works or finishes like a chat", () => {
  const pick = { phase: "pick" as const, models: {}, local: {}, gitlab: null };
  const running = { phase: "running" as const, subject: "Uncommitted changes", step: "review" as const, started: 1, checkout: false };
  const done = { phase: "done" as const, result: { advice: "merge" as const, subject: "Merge request !7: Add b", findings: [], dropped: [] } };
  assert.deepEqual([pick, running, done].map(prismTitle), ["Prism", "Uncommitted changes", "Merge request !7: Add b"]);
  assert.deepEqual([prismStatus(pick, false), prismStatus(running, true), prismStatus(done, false), prismStatus(done, true)], ["idle", "working", "done", "idle"]);
});
