import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findShell, parseShellFile } from "../src/background-shells";

const header = (command: string, status: string, startedAt: string) =>
  `---\npid: 76767\ncwd: "/tmp/repo"\ncommand: ${JSON.stringify(command)}\ntitle: "Background sleep"\nstatus: ${status}\nstarted_at: ${startedAt}\nrunning_for_ms: 20262    \n---\n`;

test("a finished background shell has its status, exit code and output without the footer", () => {
  const text = `${header("sleep 20 && echo finished", "succeeded", "2026-10-30T08:07:33.552Z")}\nline 1\nline 2\n\n---\nexit_code: 0\nelapsed_ms: 20262\nended_at: 2026-10-30T08:07:53.814Z\n---\n`;
  const shell = parseShellFile(text, "/x/1.txt");
  assert.deepEqual(shell, { file: "/x/1.txt", command: "sleep 20 && echo finished", status: "succeeded", startedAt: Date.parse("2026-10-30T08:07:33.552Z"), pid: 76767, exitCode: 0, output: "line 1\nline 2" });
});

test("a running shell has no exit code, and other files are not shells", () => {
  const shell = parseShellFile(`${header("pnpm dev", "running", "2026-10-30T08:07:33.552Z")}\nready on :3000\n`);
  assert.equal(shell?.status, "running");
  assert.equal(shell?.exitCode, undefined);
  assert.equal(shell?.output, "ready on :3000");
  assert.equal(parseShellFile("---\npid: 1\ncwd: /tmp\nlast_command: ls\nlast_exit_code: 0\n---\noutput\n"), undefined);
  assert.equal(parseShellFile("plain text"), undefined);
});

test("findShell takes the oldest untaken file of the command that started after the tool call", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "beam-shells-"));
  try {
    const since = Date.parse("2026-10-30T08:00:00.000Z");
    writeFileSync(path.join(dir, "1.txt"), header("pnpm dev", "succeeded", "2026-10-30T07:59:00.000Z"));
    writeFileSync(path.join(dir, "2.txt"), header("pnpm dev", "running", "2026-10-30T08:00:02.000Z"));
    writeFileSync(path.join(dir, "3.txt"), header("pnpm dev", "running", "2026-10-30T08:00:05.000Z"));
    writeFileSync(path.join(dir, "4.txt"), header("ls", "running", "2026-10-30T08:00:01.000Z"));
    const first = await findShell(dir, "pnpm dev", since, new Set());
    assert.equal(first?.file, path.join(dir, "2.txt"));
    const second = await findShell(dir, " pnpm dev ", since, new Set([first!.file]));
    assert.equal(second?.file, path.join(dir, "3.txt"));
    assert.equal(await findShell(path.join(dir, "missing"), "pnpm dev", since, new Set()), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
