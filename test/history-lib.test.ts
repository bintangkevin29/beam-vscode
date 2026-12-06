import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_CHATS, type ChatSummary, type HistoryEntry } from "../src/protocol";
import { CAP_TITLE } from "../src/webview/header-status";
import { ageLabel, entryTitle, filterHistory, groupHistory, historyBlock, openChatOf, titleParts, UNTITLED } from "../src/webview/history-lib";

// Monday 2026-10-26, 15:00 in the local time zone, so the day groups do not depend on the zone of the machine.
const now = new Date(2026, 9, 26, 15, 0).getTime();
const at = (month: number, day: number, hour = 12, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).toISOString();
const entry = (sessionId: string, title: string | undefined, updatedAt?: string): HistoryEntry => ({ sessionId, title, updatedAt, current: false });
const summary = (id: string, patch: Partial<ChatSummary> = {}): ChatSummary => ({ id, title: id, status: "idle", waiting: false, unread: false, added: 0, removed: 0, ...patch });

test("a chat without a title, or with a blank one, is Untitled chat", () => {
  assert.equal(entryTitle(entry("a", undefined)), UNTITLED);
  assert.equal(entryTitle(entry("a", "  ")), UNTITLED);
  assert.equal(entryTitle(entry("a", " Fix the build ")), "Fix the build");
});

test("the filter needs every word of the query in the title, in any order and any case", () => {
  const list = [entry("1", "Fix token refresh in auth middleware"), entry("2", "Add rate limiting"), entry("3", undefined)];
  assert.deepEqual(filterHistory(list, "").map((item) => item.sessionId), ["1", "2", "3"]);
  assert.deepEqual(filterHistory(list, "  ").map((item) => item.sessionId), ["1", "2", "3"]);
  assert.deepEqual(filterHistory(list, "AUTH fix").map((item) => item.sessionId), ["1"]);
  assert.deepEqual(filterHistory(list, "rate auth").map((item) => item.sessionId), []);
  assert.deepEqual(filterHistory(list, "untitled").map((item) => item.sessionId), ["3"]);
});

test("titleParts marks each match, longest word first, and escapes regex characters", () => {
  assert.deepEqual(titleParts("Fix token refresh", ""), [{ text: "Fix token refresh", match: false }]);
  assert.deepEqual(titleParts("Fix token refresh", "TOKEN fix"), [
    { text: "Fix", match: true },
    { text: " ", match: false },
    { text: "token", match: true },
    { text: " refresh", match: false },
  ]);
  assert.deepEqual(titleParts("Why does a.b (x) fail?", "a.b (x"), [
    { text: "Why does ", match: false },
    { text: "a.b", match: true },
    { text: " ", match: false },
    { text: "(x", match: true },
    { text: ") fail?", match: false },
  ]);
  assert.deepEqual(titleParts("auth", "au auth"), [{ text: "auth", match: true }]);
});

test("the groups follow the calendar days, not the last 24 hours", () => {
  const groups = groupHistory(
    [
      entry("a", "now", at(10, 26, 14, 59)),
      entry("b", "this morning", at(10, 26, 0, 5)),
      entry("c", "last night", at(10, 25, 23, 50)),
      entry("d", "six days ago", at(10, 20, 9)),
      entry("e", "seven days ago", at(10, 19, 9)),
      entry("f", "no date", undefined),
      entry("g", "broken date", "not a date"),
    ],
    now,
  );
  assert.deepEqual(
    groups.map((group) => [group.label, group.entries.map((item) => item.sessionId)]),
    [
      ["Today", ["a", "b"]],
      ["Yesterday", ["c"]],
      ["Previous 7 days", ["d"]],
      ["Earlier", ["e", "f", "g"]],
    ],
  );
  assert.deepEqual(groupHistory([], now), []);
});

test("a chat from the future counts as today", () => {
  assert.equal(groupHistory([entry("a", "x", at(10, 27, 9))], now)[0]?.label, "Today");
  assert.equal(ageLabel(at(10, 27, 9), now), "now");
});

test("the age is now, minutes, hours, Yesterday, a weekday, a date, and a date with the year", () => {
  assert.equal(ageLabel(undefined, now), "");
  assert.equal(ageLabel("nope", now), "");
  assert.equal(ageLabel(at(10, 26, 14, 59), now), "1m");
  assert.equal(ageLabel(new Date(now - 20_000).toISOString(), now), "now");
  assert.equal(ageLabel(at(10, 26, 14, 15), now), "45m");
  assert.equal(ageLabel(at(10, 26, 10, 0), now), "5h");
  assert.equal(ageLabel(at(10, 25, 23, 50), now), "Yesterday");
  assert.equal(ageLabel(at(10, 23, 9), now), new Date(2026, 9, 23).toLocaleDateString(undefined, { weekday: "short" }));
  assert.equal(ageLabel(at(10, 12, 9), now), new Date(2026, 9, 12).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  assert.equal(ageLabel(at(12, 31, 9, 0, 2025), now), new Date(2025, 11, 31).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
});

test("the open chat comes from the live summaries by session ID", () => {
  const chats = [summary("c1", { sessionId: "s1" }), summary("c2")];
  assert.equal(openChatOf({ sessionId: "s1" }, chats)?.id, "c1");
  assert.equal(openChatOf({ sessionId: "s2" }, chats), undefined);
  // A new tab has no session yet, and an empty session ID must not match it.
  assert.equal(openChatOf({ sessionId: "" }, chats), undefined);
});

test("an open chat always opens; any other needs a free tab, and other chats may work", () => {
  const idle = [summary("c1", { sessionId: "s1" }), summary("c2")];
  assert.equal(historyBlock({ sessionId: "s1" }, idle), null);
  assert.equal(historyBlock({ sessionId: "s9" }, idle), null);

  // A chat loads in its own agent process, so a running or loading chat does not block it.
  const busy = [summary("c1", { sessionId: "s1", status: "running" }), summary("c2")];
  assert.equal(historyBlock({ sessionId: "s1" }, busy), null);
  assert.equal(historyBlock({ sessionId: "s9" }, busy), null);
  assert.equal(historyBlock({ sessionId: "s9" }, [summary("c1", { status: "loading" })]), null);

  const full = Array.from({ length: MAX_CHATS }, (_, index) => summary(`c${index}`, { sessionId: `s${index}` }));
  assert.equal(historyBlock({ sessionId: "s3" }, full), null);
  assert.equal(historyBlock({ sessionId: "s99" }, full), CAP_TITLE);
  // A saved review opens in a Prism tab, so full chat tabs do not block it.
  assert.equal(historyBlock({ sessionId: "r1", review: true }, full), null);
});
