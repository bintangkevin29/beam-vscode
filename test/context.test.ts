import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { applyCodePrompt, findBySuffix, formatProblems, formatTerminalOutput, gitDiff, listFiles, matchesQuery, MAX_CONTEXT_CHARS, promptBlocks, searchFiles, splitFileRef, splitReplayedPrompt, steerPrompt, terminalText, type FileEntry, type Problem } from "../src/context";
import { DIFF_URI, pasteUri, planUri, PROBLEMS_URI, terminalUri, textLabel } from "../src/protocol";

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function folder(): string {
  const created = mkdtempSync(path.join(os.tmpdir(), "beam-context-test-"));
  folders.push(created);
  return created;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=test@beam", "-c", "user.name=test", ...args], { cwd }).toString();
const file = (filePath: string): FileEntry => ({ path: filePath, folder: false });

test("the list has tracked and untracked files and their folders, not ignored or deleted files", async () => {
  const root = folder();
  git(root, "init", "-q");
  mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  writeFileSync(path.join(root, ".gitignore"), ".env\n");
  writeFileSync(path.join(root, "src", "deep", "a.ts"), "a\n");
  writeFileSync(path.join(root, "gone.txt"), "bye\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  unlinkSync(path.join(root, "gone.txt"));
  writeFileSync(path.join(root, "draft.txt"), "draft\n");
  writeFileSync(path.join(root, ".env"), "KEY=1\n");

  const entries = await listFiles(root);
  assert.deepEqual(entries.map((entry) => `${entry.path}${entry.folder ? "/" : ""}`).sort(), [".gitignore", "draft.txt", "src/", "src/deep/", "src/deep/a.ts"]);
});

test("without git, the list skips node_modules, .git and the worktrees", async () => {
  const root = folder();
  mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  mkdirSync(path.join(root, ".beamworktree", "one", "src"), { recursive: true });
  mkdirSync(path.join(root, "lib"));
  writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "x\n");
  writeFileSync(path.join(root, ".beamworktree", "one", "src", "copy.ts"), "copy\n");
  writeFileSync(path.join(root, "lib", "b.js"), "b\n");
  writeFileSync(path.join(root, "README.md"), "# r\n");

  const entries = await listFiles(root);
  assert.deepEqual(entries.map((entry) => `${entry.path}${entry.folder ? "/" : ""}`).sort(), ["README.md", "lib/", "lib/b.js"]);
});

test("search ranks an exact name, then a name prefix, a name part, a path part and scattered letters", () => {
  const entries = [file("docs/chat-notes.md"), file("src/webview/chat.css"), file("src/chat.ts"), file("src/chatter.ts"), file("src/mychat.ts"), file("charts/a.txt"), file("src/c-h-a-t.md")];
  assert.deepEqual(
    searchFiles(entries, "chat.ts").map((entry) => entry.path),
    ["src/chat.ts", "src/mychat.ts", "src/chatter.ts"],
  );
  assert.deepEqual(
    searchFiles(entries, "chat").map((entry) => entry.path),
    ["src/chat.ts", "src/chatter.ts", "docs/chat-notes.md", "src/webview/chat.css", "src/mychat.ts", "src/c-h-a-t.md", "charts/a.txt"],
  );
  assert.deepEqual(
    searchFiles(entries, "src/web").map((entry) => entry.path),
    ["src/webview/chat.css"],
  );
});

test("a clicked reference splits into path and line range, and a bare name finds the shortest file that ends with it", () => {
  assert.deepEqual(splitFileRef("A.java:390-408"), { file: "A.java", line: 390, last: 408 });
  assert.deepEqual(splitFileRef("a/b.ts:12:3"), { file: "a/b.ts", line: 12, last: 12 });
  assert.deepEqual(splitFileRef("a.ts#L5-L9"), { file: "a.ts", line: 5, last: 9 });
  assert.deepEqual(splitFileRef("/x/a.ts"), { file: "/x/a.ts", line: 0, last: 0 });
  const entries = [file("x/deep/dir/A.java"), file("x/A.java"), file("x/BA.java"), { path: "A.java/d", folder: true }];
  assert.equal(findBySuffix(entries, "A.java"), "x/A.java");
  assert.equal(findBySuffix(entries, "dir/A.java"), "x/deep/dir/A.java");
  assert.equal(findBySuffix(entries, "none.java"), undefined);
});

test("an open file comes first among equal matches; without a query, open files come first, then the top level", () => {
  const entries = [{ path: "src", folder: true }, file("src/a.ts"), file("lib/a.ts"), file("README.md"), file("src/deep/b.ts")];
  assert.deepEqual(
    searchFiles(entries, "a.ts", ["src/a.ts"]).map((entry) => entry.path),
    ["src/a.ts", "lib/a.ts"],
  );
  assert.deepEqual(
    searchFiles(entries, "", ["src/deep/b.ts"], 3).map((entry) => entry.path),
    ["src/deep/b.ts", "src", "README.md"],
  );
});

test("a text file or a folder becomes a resource link, an image file an image, any other binary file a path in the text", async () => {
  const root = folder();
  mkdirSync(path.join(root, "docs"));
  writeFileSync(path.join(root, "notes.txt"), "hello\n");
  writeFileSync(path.join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  writeFileSync(path.join(root, "data.bin"), Buffer.from([1, 0, 2]));
  const attachments = [
    { kind: "file" as const, path: path.join(root, "notes.txt"), folder: false },
    { kind: "file" as const, path: path.join(root, "docs"), folder: true },
    { kind: "file" as const, path: path.join(root, "logo.png"), folder: false },
    { kind: "file" as const, path: path.join(root, "data.bin"), folder: false },
    { kind: "image" as const, name: "pasted.png", mimeType: "image/png", data: "AAAA" },
  ];

  const blocks = await promptBlocks("Look at @logo.png", attachments, root);
  assert.deepEqual(blocks, [
    { type: "text", text: "Look at @logo.png\n\n@data.bin" },
    { type: "resource_link", uri: pathToFileURL(path.join(root, "notes.txt")).href, name: "notes.txt" },
    { type: "resource_link", uri: pathToFileURL(path.join(root, "docs")).href, name: "docs" },
    { type: "image", mimeType: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]).toString("base64") },
    { type: "image", mimeType: "image/png", data: "AAAA" },
  ]);
  assert.deepEqual(await promptBlocks("", [attachments[4]!], root), [{ type: "image", mimeType: "image/png", data: "AAAA" }]);
});

test("a text attachment becomes an embedded resource without a mention in the text", async () => {
  const selection = { kind: "text" as const, uri: "file:///repo/src/a.ts#L3-L4", text: "const a = 1;\nconst b = 2;", detail: "src/a.ts, lines 3 to 4" };
  assert.deepEqual(await promptBlocks("Explain", [selection, { kind: "text", uri: PROBLEMS_URI, text: "Problems in VS Code: 1 error." }], "/repo"), [
    { type: "text", text: "Explain" },
    { type: "resource", resource: { uri: selection.uri, text: selection.text } },
    { type: "resource", resource: { uri: PROBLEMS_URI, text: "Problems in VS Code: 1 error." } },
  ]);
});

test("a long paste goes into a file in the paste folder and the prompt gets only its link", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "beam-paste-test-"));
  try {
    const paste = { kind: "text" as const, uri: pasteUri(40, 1), text: "line\n".repeat(40) };
    const blocks = await promptBlocks("Fix this", [paste], "/repo", path.join(dir, "session"));
    const link = blocks[1];
    assert.equal(link?.type, "resource_link");
    assert.equal(readFileSync(fileURLToPath(link.type === "resource_link" ? link.uri : ""), "utf8"), paste.text);
    assert.deepEqual(await promptBlocks("Fix this", [paste], "/repo"), [{ type: "text", text: "Fix this" }, { type: "resource", resource: { uri: paste.uri, text: paste.text } }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a replayed prompt loses the inlined file text and keeps the file paths and resource URIs", () => {
  const notes = path.join(os.tmpdir(), "repo", "notes (1).txt");
  const docs = path.join(os.tmpdir(), "repo", "docs");
  const terminal = terminalUri("pnpm test");
  const stored = [
    "Compare these",
    "",
    "Additional ACP context:",
    `[ACP resource_link] notes (1).txt (${pathToFileURL(notes).href})`,
    "line one",
    "[ACP resource_link] not a header",
    `[ACP resource_link] docs (${pathToFileURL(docs).href})`,
    `[ACP embedded_resource] ${PROBLEMS_URI}`,
    "Problems in VS Code: 1 error.",
    `[ACP embedded_resource] ${terminal}`,
    "Output of `pnpm test`",
  ].join("\n");
  assert.deepEqual(splitReplayedPrompt(stored), { text: "Compare these", files: [notes, docs], resources: [PROBLEMS_URI, terminal] });
  assert.deepEqual(splitReplayedPrompt(stored.slice(stored.indexOf("Additional"))).files, [notes, docs]);
  assert.deepEqual(splitReplayedPrompt("No context here"), { text: "No context here", files: [], resources: [] });
});

test("a replayed plan attachment comes back as its chip, also for a name with spaces and symbols", () => {
  const uri = planUri("Rate limit & cache");
  const stored = `Implement the plan.\n\nAdditional ACP context:\n[ACP embedded_resource] ${uri}\n# Plan\n- step`;
  assert.deepEqual(splitReplayedPrompt(stored), { text: "Implement the plan.", files: [], resources: [uri] });
  assert.equal(textLabel(uri), "Plan: Rate limit & cache");
});

test("a chip label comes from the URI", () => {
  assert.equal(textLabel(PROBLEMS_URI), "Problems");
  assert.equal(textLabel(DIFF_URI), "Git diff");
  assert.equal(textLabel(terminalUri("pnpm test --filter=a && echo ok")), "Terminal: pnpm test --filter=a && echo ok");
  assert.equal(textLabel(`${pathToFileURL("/repo/src/my file.ts").href}#L92-L101`), "my file.ts:92-101");
  assert.equal(textLabel("file:///repo/a.ts#L7"), "a.ts:7");
  assert.equal(textLabel("untitled:Untitled-1#L1-L3"), "Untitled-1:1-3");
});

test("problems list errors first, with paths relative to the agent root", () => {
  const problem = (severity: Problem["severity"], file: string, line: number, message: string, extra: Partial<Problem> = {}): Problem => ({ path: file, line, column: 2, severity, message, ...extra });
  const problems = [
    problem("warning", "/repo/src/b.ts", 4, "'x' is unused.", { source: "ts", code: "6133" }),
    problem("error", "/repo/src/b.ts", 9, "Type error.\n  Details here."),
    problem("info", "/elsewhere/c.md", 1, "Note", { source: "cSpell" }),
    problem("error", "/repo/src/a.ts", 12, "Cannot find name 'foo'.", { source: "ts", code: "2304" }),
  ];
  assert.deepEqual(formatProblems(problems, "/repo"), {
    detail: "2 errors, 1 warning, 1 info in 3 files",
    text: [
      "Problems in VS Code: 2 errors, 1 warning, 1 info in 3 files.",
      "src/a.ts:12:2 error: Cannot find name 'foo'. [ts 2304]",
      "src/b.ts:9:2 error: Type error.\n    Details here.",
      "src/b.ts:4:2 warning: 'x' is unused. [ts 6133]",
      "/elsewhere/c.md:1:2 info: Note [cSpell]",
    ].join("\n"),
  });
  assert.equal(formatProblems([], "/repo"), undefined);

  const many = Array.from({ length: 2000 }, (_, index) => problem("warning", "/repo/a.ts", index + 1, "A long warning message that repeats."));
  const cut = formatProblems(many, "/repo")!;
  assert.ok(cut.text.length < MAX_CONTEXT_CHARS);
  assert.match(cut.text, /\n\d+ more problems are not listed\.$/);
});

test("terminal text loses escape sequences and keeps the last write of an overwritten line", () => {
  const raw = "\x1b]633;C\x07\x1b[32m✔ passed\x1b[0m\r\n10%\r50%\r100%\r\n\x1b(Bdone\x1b[K\r\n\r\n";
  assert.equal(terminalText(raw), "✔ passed\n100%\ndone");
});

test("terminal output keeps the end of a long output and names the command's state", () => {
  const command = { command: "pnpm test", terminal: "zsh", cwd: "/repo", output: "ok\r\n", running: false, exitCode: 1 };
  assert.deepEqual(formatTerminalOutput(command), { text: 'Output of `pnpm test` in the VS Code terminal "zsh", in /repo, exit code 1:\n\nok', detail: "zsh, exit code 1" });
  assert.equal(formatTerminalOutput({ ...command, running: true, output: "" }).detail, "zsh, still running");
  assert.ok(formatTerminalOutput({ ...command, output: "\x1b[35m❯\x1b[0m pnpm test\r\nok\r\n" }).text.endsWith(":\n\nok"));
  assert.ok(formatTerminalOutput({ ...command, command: "echo hi", output: "say echo hi\r\n" }).text.endsWith(":\n\nsay echo hi"));
  const long = formatTerminalOutput({ ...command, output: `${"start\n".repeat(5000)}the error at the end` });
  assert.ok(long.text.length < MAX_CONTEXT_CHARS);
  assert.match(long.text, /\[beam cut the first \d+ characters\.\]/);
  assert.ok(long.text.endsWith("the error at the end"));
});

test("the git diff has staged and unstaged changes and untracked names under the agent root, without ignored files", async () => {
  const root = folder();
  git(root, "init", "-q");
  mkdirSync(path.join(root, "app"));
  writeFileSync(path.join(root, ".gitignore"), "*.log\n");
  writeFileSync(path.join(root, "outside.txt"), "one\n");
  writeFileSync(path.join(root, "app", "a.txt"), "one\n");
  writeFileSync(path.join(root, "app", "b.txt"), "one\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  assert.equal(await gitDiff(path.join(root, "app")), undefined);

  writeFileSync(path.join(root, "outside.txt"), "two\n");
  writeFileSync(path.join(root, "app", "a.txt"), "two\n");
  writeFileSync(path.join(root, "app", "b.txt"), "two\n");
  git(root, "add", "app/b.txt");
  writeFileSync(path.join(root, "app", "new.txt"), "new\n");
  writeFileSync(path.join(root, "app", "debug.log"), "log\n");

  const diff = (await gitDiff(path.join(root, "app")))!;
  assert.equal(diff.detail, "2 files changed, 2 insertions(+), 2 deletions(-), 1 untracked file");
  assert.match(diff.text, /^Uncommitted changes in .*app, from `git diff HEAD`, staged and unstaged:\n\nUntracked files, not in the diff:\nnew\.txt\n\n a\.txt \| 2 \+-\n/);
  assert.match(diff.text, /\ndiff --git a\/a\.txt b\/a\.txt\n/);
  assert.match(diff.text, /\ndiff --git a\/b\.txt b\/b\.txt\n/);
  assert.doesNotMatch(diff.text, /outside\.txt|debug\.log/);
  assert.equal(git(root, "diff", "--cached", "--name-only").trim(), "app/b.txt");
  assert.equal((await gitDiff(path.join(root, "app"), "HEAD", undefined, true))!.detail, diff.detail);
});

test("the git diff of a folder outside git fails with git's message", async () => {
  await assert.rejects(gitDiff(folder()), /not a git repository/);
});

test("the @ list matches a text attachment by a word prefix", () => {
  assert.ok(matchesQuery("problems errors", ""));
  assert.ok(matchesQuery("problems errors", "err"));
  assert.ok(matchesQuery("terminal output pnpm test", "pnpm"));
  assert.ok(!matchesQuery("problems errors", "rors"));
  assert.ok(!matchesQuery("git diff changes", "src/"));
});

test("the apply prompt fences the code with more backticks than the code has in a row", () => {
  assert.ok(applyCodePrompt("const a = 1;", "ts").endsWith("\n\n```ts\nconst a = 1;\n```"));
  assert.ok(applyCodePrompt("Run:\n```sh\nls\n```", "md:docs/a.md").endsWith("\n\n````md:docs/a.md\nRun:\n```sh\nls\n```\n````"));
});

test("a steering prompt carries a note, repeats the stopped messages, and a replay shows only the user's text", () => {
  const plain = steerPrompt("use tabs");
  assert.ok(plain.startsWith("[The user stopped your turn to steer you."));
  assert.ok(plain.endsWith("\n[End of the note.]\n\nuse tabs"));
  assert.doesNotMatch(plain, />/);
  assert.deepEqual(splitReplayedPrompt(plain), { text: "use tabs", files: [], resources: [] });

  const long = "x".repeat(3000);
  const sent = steerPrompt("answer in english", ["commit then", `two\nlines ${long}`]);
  assert.ok(sent.includes("> commit then\n\n> two\n> lines xxx"));
  assert.ok(sent.includes("…"), "a long message is cut");
  assert.ok(sent.length < 2400 + 700);
  assert.deepEqual(splitReplayedPrompt(sent), { text: "answer in english", files: [], resources: [] });

  const withFile = `${sent}\n\nAdditional ACP context:\n[ACP resource_link] a.txt (${pathToFileURL("/tmp/a.txt").href})\nhello`;
  assert.equal(splitReplayedPrompt(withFile).text, "answer in english");
  assert.deepEqual(splitReplayedPrompt(withFile).files, ["/tmp/a.txt"]);

  const interrupt = steerPrompt("do this instead", ["commit then"], "interrupt");
  assert.ok(interrupt.startsWith("[The user stopped your turn. ") && interrupt.includes("> commit then") && !interrupt.includes("steer"));
  assert.equal(splitReplayedPrompt(interrupt).text, "do this instead");
  const failed = steerPrompt("retry", ["where is the time from?"], "failed");
  assert.ok(failed.startsWith("[Your last turn failed with an error.") && failed.includes("> where is the time from?"));
  assert.equal(splitReplayedPrompt(failed).text, "retry");

  // A message that contains `]` and blank lines is not cut short.
  assert.equal(splitReplayedPrompt(steerPrompt("a]\n\nb", ["c]\n\nd"])).text, "a]\n\nb");
  // Chats that were steered with the first version of the note still replay.
  const first = "[The user stopped your turn to steer you. Their message below is a correction or an addition to the task you were working on. Keep what you already did, carry on with the task, and follow the message.]\n\nuse spaces";
  assert.equal(splitReplayedPrompt(first).text, "use spaces");
});
