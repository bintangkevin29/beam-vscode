// Adds a second turn to the sample chat "c1" to look at the thread: a user message with tokens, a thought, a reply with every markdown element, a permission request and a note.
// Load it with `?scenario=thread`. `phase` picks the state: think (the breathing logo), thought (an open thought), working (a running tool, so the quiet line), stream (a reply that is still streaming; `at=<n>` cuts it after n characters), loading (a replay in progress), permission (a pending request), worktree (the offer of a git worktree, an idle chat with a pending card; use it with `empty=1`), question (a pending question with one single-choice question, which a click answers; `multi=1` adds a multiple-choice question, so the card has Submit and Skip), grow (the reply streams in 40-character chunks every 60 ms, then a tool call and a second reply of 20 paragraphs arrive at once, to look at the glide to the new bottom; scroll up during it and the thread stays where you are), done (default, a finished turn). `foot=1` keeps the message footer visible, `long=1` makes the user message 30 lines long. `turns=<n>` adds n finished turns (a read and a full reply with code blocks) to every chat of `?chats=<k>` (at most 3), to look at long chats: use it with `empty=1` and switch tabs.
(() => {
  const params = new URLSearchParams(location.search);
  const phase = params.get("phase") ?? "done";
  if (params.get("foot") === "1") {
    const style = document.createElement("style");
    style.textContent = ".msg-foot { opacity: 1 !important; }";
    document.head.append(style);
  }

  const text = "Review @parse.ts and the selection @parse.ts:12-18, then run the tests in @test/ and fix the problems. The log is in the screenshot." + (params.get("long") === "1" ? Array.from({ length: 30 }, (_, index) => `\nLine ${index + 1} of a long message.`).join("") : "");
  const attachments = () => [
    { kind: "file", path: root + "/src/parse.ts", folder: false },
    { kind: "text", uri: "file://" + root + "/src/parse.ts#L12-L18", text: "export function parse(text: string) {}", detail: "src/parse.ts, lines 12 to 18" },
    { kind: "file", path: root + "/test", folder: true },
    screenshot,
    contextAttachments.problems,
  ];

  const markdown = [
    "## What I found",
    "",
    "The parser in [`src/parse.ts`](src/parse.ts#L12) **drops** every line that starts with `//`, and *nothing else* looks at it afterwards. A very long path stays inside the panel: /Users/example/projects/monorepo/apps/web/src/middleware/very-long-file-name-that-keeps-going.test.tsx",
    "",
    "### Plan",
    "",
    "1. Keep comments as nodes in `parse`.",
    "2. Update the tests:",
    "   - the case in `test/parse.test.ts`",
    "   - the docs, see [the guide](https://example.com/docs)",
    "3. Run `pnpm test`.",
    "",
    "- [x] Read the parser",
    "- [ ] Write the new test",
    "",
    "#### Notes",
    "",
    "> Run the tests again after you pull. The cache is not cleared by `git pull`.",
    "",
    "| File | Lines | Status | A long column that makes the table wider than a narrow panel |",
    "| --- | --- | --- | --- |",
    "| `src/parse.ts` | 42 | changed | keeps comments as nodes |",
    "| `test/parse.test.ts` | 18 | new | covers the new case |",
    "",
    "---",
    "",
    "```ts",
    "export function parse(text: string): Node[] {",
    "  // Comments are kept as nodes, and this line is long enough to scroll sideways in a narrow panel: const result = text.split(\"\\n\").map(toNode);",
    '  return text.split("\\n").map((line, index) => ({ line, index, comment: line.startsWith("//") }));',
    "}",
    "```",
    "",
    "```bash",
    'pnpm test && echo "ok: $?"',
    "```",
    "",
    "```",
    "a block without a language",
    "```",
    "",
    "Done. The last paragraph ends the reply.",
  ].join("\n");

  const permission = (id) => ({
    type: "permission",
    id,
    title: "`pnpm test --filter web`",
    detail: "Not in allowlist: pnpm",
    options: [
      { optionId: id + "-once", name: "Allow", kind: "allow_once" },
      { optionId: id + "-always", name: "Always allow", kind: "allow_always" },
      { optionId: id + "-reject", name: "Deny", kind: "reject_once" },
    ],
  });

  const run = () => {
    const id = "c1";
    if (phase === "worktree") {
      sendChat(id, { type: "permission", id: "x3", title: "Another agent is working in this folder. Run this task in a new worktree?", options: [
        { optionId: "worktree", name: "New worktree", kind: "allow_once" },
        { optionId: "here", name: "Run here", kind: "allow_always" },
        { optionId: "cancel", name: "Cancel", kind: "reject_once" },
      ] });
      setStatus(id, "idle", { last: "Choose a worktree or this folder", waiting: true });
      return;
    }
    sendChat(id, { type: "user", text, attachments: attachments() });
    setStatus(id, "running", { last: "Working…" });
    if (phase === "think") return;
    if (phase === "loading") {
      sendChat(id, { type: "chunk", text: "A replayed reply." });
      setStatus(id, "loading");
      return;
    }
    sendChat(id, { type: "thought", text: "The user wants the parser to **keep comments**. I should read `src/parse.ts` first, then the tests, and check the problems list for type errors." });
    if (phase === "thought") return;
    sendChat(id, { type: "chunk", text: "Let me look at the parser and its tests." });
    sendChat(id, { type: "tool", id: "x1", title: "Read " + root + "/src/parse.ts", kind: "read", status: "completed", locations: [root + "/src/parse.ts"] });
    if (phase === "working") {
      sendChat(id, { type: "thought", text: "The parser drops `//` comments before building nodes, so I will run the test suite to verify the failing case first." });
      sendChat(id, { type: "tool", id: "x2", title: "`pnpm test`", kind: "execute", status: "in_progress", command: "pnpm test" });
      return;
    }
    if (phase === "permission") {
      sendChat(id, permission("x3"));
      return;
    }
    if (phase === "question") {
      const questions = [{ id: "q1", prompt: "Which test runner should I use for `src/parse.ts`?", options: [{ id: "bun", label: "bun:test" }, { id: "vitest", label: "Vitest" }, { id: "node", label: "node:test, no dependency" }], allowMultiple: false }];
      if (params.get("multi") === "1") questions.push({ id: "q2", prompt: "Which cases should the tests cover?", options: [{ id: "comments", label: "Comments" }, { id: "nested", label: "Nested blocks" }, { id: "errors", label: "Syntax errors" }], allowMultiple: true });
      sendChat(id, { type: "question", id: "x3", title: "Need your input", questions, other: true });
      setStatus(id, "running", { last: "Asks: Need your input", waiting: true });
      return;
    }
    sendChat(id, permission("x3"));
    sendChat(id, { type: "permission-resolved", id: "x3" });
    sendChat(id, { type: "tool", id: "x4", title: "`pnpm test`", kind: "execute", status: "completed", command: "pnpm test", output: "✔ parse keeps comments (0.4ms)\nℹ pass 1" });
    if (phase === "stream") {
      sendChat(id, { type: "chunk", text: markdown.slice(0, Number(params.get("at") ?? 900)) });
      return;
    }
    if (phase === "grow") {
      let at = 0;
      const tick = () => {
        sendChat(id, { type: "chunk", text: markdown.slice(at, at + 40) });
        at += 40;
        if (at < markdown.length) return void setTimeout(tick, 60);
        sendChat(id, { type: "tool", id: "x5", title: "Read " + root + "/src/parse.ts", kind: "read", status: "completed", locations: [root + "/src/parse.ts"] });
        sendChat(id, { type: "chunk", text: "Second reply.\n\n" + "A paragraph of the second reply.\n\n".repeat(20) });
        sendChat(id, { type: "turn-end", stopReason: "end_turn" });
        setStatus(id, "idle", { last: "Done" });
      };
      tick();
      return;
    }
    sendChat(id, { type: "chunk", text: markdown });
    sendChat(id, { type: "turn-end", stopReason: "cancelled" });
    setStatus(id, "idle", { last: "Stopped" });
  };

  const turns = Number(params.get("turns") ?? 0);
  if (turns) {
    window.beamScenarios.push(() => {
      for (const { id } of chats) {
        for (let index = 0; index < turns; index++) {
          sendChat(id, { type: "user", text: `Question ${index + 1} in ${id}`, attachments: [] });
          sendChat(id, { type: "tool", id: `${id}-r${index}`, title: "Read " + root + "/src/parse.ts", kind: "read", status: "completed", locations: [root + "/src/parse.ts"] });
          sendChat(id, { type: "chunk", text: markdown });
        }
      }
    });
  }

  window.beamScenarios.push(() => {
    if (config.empty && phase !== "worktree") return;
    // The sample turn of c1 streams in first; this turn follows when it is done.
    const wait = () => (chats.find((chat) => chat.id === "c1")?.status === "idle" ? run() : setTimeout(wait, 100));
    wait();
  });
})();
