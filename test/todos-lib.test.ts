import assert from "node:assert/strict";
import { test } from "node:test";
import type { TodoItem } from "../src/protocol";
import { mergeTodos, staleTodos, todoProgress } from "../src/webview/todos-lib";

const todo = (id: string, status: string): TodoItem => ({ id, content: `Item ${id}`, status });

test("mergeTodos replaces without merge, and updates by ID with it", () => {
  const first = [todo("1", "in_progress"), todo("2", "pending")];
  assert.deepEqual(mergeTodos(first, [todo("9", "pending")], false), [todo("9", "pending")]);
  assert.deepEqual(mergeTodos(undefined, [todo("1", "pending")], true), [todo("1", "pending")]);
  assert.deepEqual(mergeTodos(first, [todo("1", "completed"), todo("3", "pending")], true), [todo("1", "completed"), todo("2", "pending"), todo("3", "pending")]);
  assert.equal(first[0]?.status, "in_progress");
});

test("todoProgress counts the completed items and names the current one", () => {
  assert.deepEqual(todoProgress([]), { done: 0, total: 0, current: undefined });
  assert.equal(todoProgress([todo("1", "completed"), todo("2", "pending"), todo("3", "in_progress")]).current?.id, "3");
  assert.equal(todoProgress([todo("1", "completed"), todo("2", "pending")]).current?.id, "2");
  assert.deepEqual(todoProgress([todo("1", "completed"), todo("2", "cancelled")]), { done: 1, total: 2, current: undefined });
});

test("staleTodos flags open items of an idle chat that is not in Plan mode", () => {
  const open = [todo("1", "completed"), todo("2", "pending")];
  assert.equal(staleTodos(open, true, "agent"), true);
  assert.equal(staleTodos([todo("1", "in_progress")], true, undefined), true);
  assert.equal(staleTodos(open, false, "agent"), false, "a running turn may still update the list");
  assert.equal(staleTodos(open, true, "plan"), false, "a plan's list starts all pending");
  assert.equal(staleTodos([todo("1", "completed"), todo("2", "cancelled")], true, "agent"), false);
  assert.equal(staleTodos([], true, "agent"), false);
  assert.equal(staleTodos(undefined, true, "agent"), false);
});
