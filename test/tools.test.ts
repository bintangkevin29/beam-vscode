import assert from "node:assert/strict";
import { test } from "node:test";
import type * as acp from "@agentclientprotocol/sdk";
import type { ToolInfo } from "../src/protocol";
import { createdFiles, mergeToolCall } from "../src/tools";

function run(updates: (acp.ToolCall | acp.ToolCallUpdate)[]): ToolInfo | undefined {
  return updates.reduce<ToolInfo | undefined>((tool, update) => mergeToolCall(tool, update), undefined);
}

test("an edit keeps its path title and marks a new file", () => {
  const tool = run([
    { toolCallId: "1", title: "Edit File", kind: "edit", status: "pending", rawInput: {} },
    { toolCallId: "1", title: "Edit `/repo/hello.txt`", locations: [{ path: "/repo/hello.txt" }], rawInput: { path: "/repo/hello.txt" } },
    { toolCallId: "1", status: "in_progress" },
    { toolCallId: "1", status: "completed", content: [{ type: "diff", path: "/repo/hello.txt", oldText: "-- /dev/null", newText: "++ b//repo/hello.txt\n+hello" }] },
  ]);
  assert.deepEqual(tool, {
    title: "Edit `/repo/hello.txt`",
    kind: "edit",
    status: "completed",
    detail: "new file",
    command: undefined,
    output: undefined,
    locations: ["/repo/hello.txt"],
  });
});

test("an edit of an existing file has no detail", () => {
  const tool = run([{ toolCallId: "1", kind: "edit", status: "completed", content: [{ type: "diff", path: "/repo/a.ts", oldText: "a", newText: "b" }] }]);
  assert.equal(tool?.detail, undefined);
});

test("a shell command keeps its command and shows stdout and stderr", () => {
  const tool = run([
    { toolCallId: "2", title: "`cat hello.txt`", kind: "execute", status: "pending", rawInput: { command: "cat hello.txt" } },
    { toolCallId: "2", status: "in_progress" },
    { toolCallId: "2", status: "completed", rawOutput: { exitCode: 1, stdout: "partial\n", stderr: "cat: hello.txt: No such file or directory\n" } },
  ]);
  assert.equal(tool?.command, "cat hello.txt");
  assert.equal(tool?.output, "partial\ncat: hello.txt: No such file or directory");
  assert.equal(tool?.detail, "exit code 1");
  assert.equal(tool?.status, "completed");
});

test("long shell output keeps only its end", () => {
  const tool = run([{ toolCallId: "3", kind: "execute", status: "completed", rawOutput: { exitCode: 0, stdout: `${"x".repeat(30_000)}END`, stderr: "" } }]);
  assert.ok(tool?.output?.startsWith("…\n"));
  assert.ok(tool?.output?.endsWith("END"));
  assert.equal(tool?.output?.length, 20_002);
});

test("a relative path resolves against the session folder", () => {
  const update: acp.ToolCallUpdate = { toolCallId: "1", status: "completed", locations: [{ path: "src/a.css" }], content: [{ type: "diff", path: "src/new.ts", oldText: null, newText: "x" }] };
  assert.deepEqual(mergeToolCall(undefined, update, "/repo").locations, ["/repo/src/a.css"]);
  assert.deepEqual(mergeToolCall(undefined, { ...update, locations: [{ path: "/abs/b.ts" }] }, "/repo").locations, ["/abs/b.ts"]);
  assert.deepEqual(createdFiles(update, "/repo"), ["/repo/src/new.ts"]);
  assert.deepEqual(mergeToolCall(undefined, update).locations, ["src/a.css"]);
});
