// Serves a built webview in a normal browser with a stub VS Code API and sample messages.
// Build it first: `node esbuild.mjs --only=webview --outdir=<dir>` (or `pnpm build`). WEBVIEW_DIST names the folder (default dist/webview), PORT the port (default 4777).
// Query parameters of `/`: theme=dark|light|hc|hc-light (default dark), empty=1 (no items, to see the start screen), chats=3 (three chats with different statuses), width=<px> (a panel width), surface=editor (an editor tab: one chat, no tab strip), surface=home (the view of the activity bar button: no chat, every chat in the list).
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import zlib from "node:zlib";

const port = Number(process.env.PORT ?? 4777);
const distDir = path.resolve(process.env.WEBVIEW_DIST ?? "dist/webview");
const root = "/work/monorepo";

/** A PNG of one color, as base64. */
function solidPng(width, height, rgb) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(rgb))]);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

const screenshot = { kind: "image", name: "screenshot.png", mimeType: "image/png", data: solidPng(240, 120, [40, 90, 160]) };
const selection = { kind: "text", uri: `file://${root}/src/parse.ts#L12-L18`, text: "export function parse(text: string) {}", detail: "src/parse.ts, lines 12 to 18" };
const terminalOutput = { kind: "text", uri: "beam:terminal?command=pnpm%20test", text: "Output of `pnpm test`", detail: "zsh, exit code 1" };
const contexts = [
  { source: "problems", uri: "beam:problems", detail: "2 errors, 1 warning in 2 files" },
  { source: "terminal", uri: "beam:terminal?command=pnpm%20test", detail: "zsh, exit code 1", id: 1 },
  { source: "diff", uri: "beam:diff", detail: "uncommitted changes" },
];
const contextWords = { problems: "problems errors warnings diagnostics lint", terminal: "terminal output pnpm test", diff: "git diff changes" };
const contextAttachments = {
  problems: { kind: "text", uri: "beam:problems", text: "Problems in VS Code: 2 errors, 1 warning in 2 files.", detail: "2 errors, 1 warning in 2 files" },
  terminal: terminalOutput,
  diff: { kind: "text", uri: "beam:diff", text: "Uncommitted changes", detail: "3 files changed, 10 insertions(+), 2 deletions(-)" },
};
const rootFiles = ["package.json", "nx.json", "README.md", "src/parse.ts", "src/parse.test.ts", "src/old-parser.ts", "src/webview/chat.css", "test/parse.test.ts", "apps/web/package.json", "apps/web/src/main.ts"];
const rootFolders = ["src", "src/webview", "test", "apps", "apps/web", "apps/web/src"];

const reply = [
  "Here is the change. The agent root is `monorepo`, so paths are relative to it.",
  "",
  "## What changed",
  "",
  "1. **Parser**: [`src/parse.ts`](src/parse.ts#L12) now keeps comments.",
  "2. Tests in `test/parse.test.ts` cover the new case. See [the docs](https://example.com/docs).",
  "",
  "| File | Lines |",
  "| --- | --- |",
  "| `src/parse.ts` | 42 |",
  "| `test/parse.test.ts` | 18 |",
  "",
  "```ts",
  "export function parse(text: string): Node[] {",
  "  // Comments are kept as nodes.",
  '  return text.split("\\n").map((line, index) => ({ line, index, comment: line.startsWith("//") }));',
  "}",
  "```",
  "",
  "```bash",
  'pnpm test && echo "ok: $?"',
  "```",
  "",
  "```",
  "plain text block without a language",
  "```",
  "",
  "> Run the tests again after you pull.",
].join("\n");

const options = [
  {
    id: "mode",
    name: "Mode",
    currentValue: "agent",
    values: [
      { value: "agent", name: "Agent" },
      { value: "plan", name: "Plan" },
      { value: "ask", name: "Ask" },
    ],
  },
  {
    id: "model",
    name: "Model",
    currentValue: "composer-2.5[fast=true]",
    values: [
      { value: "auto-smart[optimize_for=balanced]", name: "Auto Balance" },
      { value: "composer-2.5[fast=true]", name: "Composer 2.5" },
      { value: "claude-opus-5-5[context=300k,effort=medium,fast=false]", name: "Claude Opus 5.5" },
      { value: "gpt-5.6-sol[context=272k,reasoning=medium,fast=false]", name: "GPT-5.6 Sol" },
    ],
  },
];

const plan = {
  type: "plan",
  id: "plan1",
  name: "Add README.md",
  overview: "Document the folder: what `index.js` does and how to run it.",
  plan: "# Add README.md\n\n## Proposed structure\n\n1. **Title** and a one-sentence description\n2. **Usage**: `node index.js`, expected output `hello`\n\nThe entry point is [`index.js`](index.js).",
  todos: [
    { content: "Draft README.md", status: "completed" },
    { content: "Check the commands against index.js", status: "in_progress" },
    { content: "Add a license section", status: "pending" },
  ],
};

/** Messages of the sample chat "c1", without `chatId`. */
const chatMessages = [
  {
    type: "user",
    text: "Make @src/parse.ts keep comments, like in the screenshot, then run the tests in @test/.",
    attachments: [{ kind: "file", path: `${root}/src/parse.ts`, folder: false }, { kind: "file", path: `${root}/test`, folder: true }, selection, terminalOutput, screenshot],
  },
  { type: "thought", text: "The parser drops lines that start with `//`. I need to **keep** them as nodes, then run the tests." },
  { type: "tool", id: "t1", title: `Read ${root}/src/parse.ts`, kind: "read", status: "completed", locations: [`${root}/src/parse.ts`] },
  { type: "tool", id: "t2", title: `Edit \`${root}/src/parse.ts\``, kind: "edit", status: "completed", locations: [`${root}/src/parse.ts`], turn: "turn-1" },
  { type: "tool", id: "t3", title: `Edit \`${root}/test/parse.test.ts\``, kind: "edit", status: "completed", detail: "new file", locations: [`${root}/test/parse.test.ts`], turn: "turn-1" },
  { type: "permission", id: "p1", title: "`pnpm test`", detail: "Not in allowlist: pnpm", options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }, { optionId: "allow-always", name: "Allow always", kind: "allow_always" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" }] },
  { type: "permission-resolved", id: "p1" },
  { type: "tool", id: "t4", title: "`pnpm test`", kind: "execute", status: "completed", command: "pnpm test", output: "> tsx --test test/*.test.ts\n✔ parse keeps comments (0.4ms)\nℹ tests 1\nℹ pass 1" },
  { type: "tool", id: "t5", title: "`cat missing.txt`", kind: "execute", status: "completed", detail: "exit code 1", command: "cat missing.txt", output: "cat: missing.txt: No such file or directory" },
  { type: "subagent", id: "s1", name: "generalPurpose", task: "Count the files in the workspace root", state: "completed", toolCallId: "t6", model: "composer-2.5" },
  { type: "tool", id: "t6", title: "Task: Count workspace root files", kind: "other", status: "in_progress" },
];

/** The other chats of `?chats=3`. */
const otherChatMessages = {
  c2: [
    { type: "user", text: "Remove the old auth module and its tests." },
    { type: "tool", id: "d1", title: `Delete \`${root}/src/auth-v1.ts\``, kind: "edit", status: "pending", locations: [`${root}/src/auth-v1.ts`] },
    { type: "permission", id: "p2", title: "Delete `src/auth-v1.ts`", options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" }] },
  ],
  c3: [
    { type: "user", text: "Add a README for the web app." },
    { type: "chunk", text: "I added `apps/web/README.md` with the run commands. See [the file](apps/web/README.md)." },
  ],
};

const chatSummaries = [
  { id: "c1", title: "Make parse keep comments", status: "running", waiting: false, unread: false, last: "Working…", added: 30, removed: 3, sessionId: "session-c1" },
  { id: "c2", title: "Remove the old auth module", status: "running", waiting: true, unread: false, last: "Wants to delete src/auth-v1.ts", added: 0, removed: 0, sessionId: "session-c2" },
  { id: "c3", title: "Add a README for web", status: "idle", waiting: false, unread: true, last: "Done", added: 18, removed: 0, sessionId: "session-c3" },
];

const changedFiles = [
  { path: `${root}/src/parse.ts`, source: "edit", status: "modified", added: 12, removed: 3, revertible: true, reverted: false },
  { path: `${root}/test/parse.test.ts`, source: "edit", status: "added", added: 18, removed: 0, revertible: true, reverted: false },
  { path: `${root}/src/old-parser.ts`, source: "edit", status: "deleted", added: 0, removed: 40, revertible: true, reverted: true },
  { path: `${root}/.env.local`, source: "edit", status: "modified", revertible: false, reverted: false },
  { path: `${root}/src/generated/schema.ts`, source: "other", status: "added", added: 120, removed: 0, revertible: true, reverted: false },
  { path: `${root}/package.json`, source: "other", status: "modified", added: 1, removed: 1, revertible: true, reverted: false },
];

/** Values of the `--vscode-*` variables that the webview CSS uses, from the built-in themes: [Dark Modern, Light Modern, Dark High Contrast, Light High Contrast]. `null`: the theme does not define it, so the CSS fallback shows. */
const themeVariables = {
  "--vscode-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "--vscode-descriptionForeground": ["#9d9d9d", "#717171", "#ffffffb3", "#292929b3"],
  "--vscode-editor-background": ["#1f1f1f", "#ffffff", "#000000", "#ffffff"],
  "--vscode-editor-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "--vscode-editor-selectionBackground": ["#264f78", "#add6ff", "#ffffff55", "#0f4a8540"],
  "--vscode-sideBar-background": ["#181818", "#f8f8f8", "#000000", "#ffffff"],
  "--vscode-panel-border": ["#2b2b2b", "#e5e5e5", "#6fc3df", "#0f4a85"],
  "--vscode-widget-border": ["#313131", "#c8c8c8", "#6fc3df", "#0f4a85"],
  "--vscode-widget-shadow": ["#0000005c", "#00000029", null, null],
  "--vscode-contrastBorder": [null, null, "#6fc3df", "#0f4a85"],
  "--vscode-contrastActiveBorder": [null, null, "#f38518", "#006bbd"],
  "--vscode-focusBorder": ["#0078d4", "#005fb8", "#f38518", "#006bbd"],
  "--vscode-input-background": ["#313131", "#ffffff", "#000000", "#ffffff"],
  "--vscode-input-border": ["#3c3c3c", "#cecece", "#6fc3df", "#0f4a85"],
  "--vscode-input-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "--vscode-editorWidget-background": ["#202020", "#f8f8f8", "#0c141f", "#ffffff"],
  "--vscode-quickInput-background": ["#222222", "#f8f8f8", "#0c141f", "#ffffff"],
  "--vscode-quickInput-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "--vscode-toolbar-hoverBackground": ["#5a5d5e50", "#b8b8b850", null, null],
  "--vscode-list-activeSelectionBackground": ["#04395e", "#e8e8e8", null, null],
  "--vscode-list-activeSelectionForeground": ["#ffffff", "#000000", null, null],
  "--vscode-textCodeBlock-background": ["#2b2b2b", "#dcdcdc66", "#ffffff1a", "#f2f2f2"],
  "--vscode-textBlockQuote-border": ["#616161", "#007acc80", "#ffffff", "#292929"],
  "--vscode-textLink-foreground": ["#4daafc", "#005fb8", "#21a6ff", "#0f4a85"],
  "--vscode-textLink-activeForeground": ["#4daafc", "#005fb8", "#21a6ff", "#0f4a85"],
  "--vscode-errorForeground": ["#f85149", "#f85149", "#f48771", "#b5200d"],
  "--vscode-testing-iconPassed": ["#73c991", "#73c991", "#73c991", "#007100"],
  "--vscode-charts-green": ["#89d185", "#388a34", "#89d185", "#374e06"],
  "--vscode-editorWarning-foreground": ["#cca700", "#bf8803", "#ffcc00", "#895503"],
  "--vscode-inputValidation-warningBorder": ["#b89500", "#b89500", "#6fc3df", "#0f4a85"],
  "--vscode-inputValidation-errorBorder": ["#be1100", "#be1100", "#6fc3df", "#0f4a85"],
  "--vscode-editorGroupHeader-tabsBackground": ["#181818", "#f8f8f8", "#000000", "#ffffff"],
  "--vscode-terminal-background": ["#181818", "#f8f8f8", "#000000", "#ffffff"],
  "--vscode-terminal-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "--vscode-dropdown-background": ["#313131", "#ffffff", "#000000", "#ffffff"],
  "--vscode-dropdown-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "--vscode-dropdown-border": ["#3c3c3c", "#cecece", "#6fc3df", "#0f4a85"],
  "--vscode-gitDecoration-addedResourceForeground": ["#81b88b", "#587c0c", "#a1e3ad", "#374e06"],
  "--vscode-gitDecoration-deletedResourceForeground": ["#c74e39", "#ad0707", "#c74e39", "#ad0707"],
  "--vscode-scrollbarSlider-background": ["#79797966", "#64646466", "#6fc3df66", "#0f4a8566"],
  "--vscode-scrollbarSlider-hoverBackground": ["#646464b3", "#646464b3", "#6fc3dfb3", "#0f4a85b3"],
};
const fonts = `--vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; --vscode-font-size: 13px; --vscode-editor-font-family: Menlo, Monaco, "Courier New", monospace; --vscode-editor-font-size: 12px;`;

/** The body classes and the theme kind are what VS Code sets on a webview. */
const themes = {
  dark: { index: 0, id: "Default Dark Modern", kind: "vscode-dark", classes: "vscode-dark" },
  light: { index: 1, id: "Default Light Modern", kind: "vscode-light", classes: "vscode-light" },
  hc: { index: 2, id: "Default High Contrast", kind: "vscode-high-contrast", classes: "vscode-high-contrast" },
  "hc-light": { index: 3, id: "Default High Contrast Light", kind: "vscode-high-contrast-light", classes: "vscode-high-contrast vscode-high-contrast-light" },
};

function renderPage({ theme, empty, chatCount, width, scenarios, surface }) {
  const variables = Object.entries(themeVariables).flatMap(([name, values]) => (values[theme.index] ? [`${name}: ${values[theme.index]};`] : []));
  const chats = chatSummaries.slice(0, chatCount).map((chat) => (empty && chat.id === "c1" ? { ...chat, title: "New chat", status: "idle", last: undefined, added: 0, removed: 0 } : chat));
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="/chat.css">
  <style>
    :root { ${fonts} ${variables.join(" ")} }
    html { background: var(--vscode-sideBar-background); }
    ${width ? "body { width: " + width + "px; border-right: 1px solid var(--vscode-panel-border, #8888); }" : ""}
  </style>
  <title>Webview preview (${theme.id})</title>
</head>
<body class="${theme.classes}" data-beam-version="0.0.1"${surface ? ` data-beam-surface="${surface}"` : ""} data-vscode-theme-kind="${theme.kind}" data-vscode-theme-id="${theme.id}">
  <div id="app"></div>
  <script>
    const config = ${JSON.stringify({ empty })};
    const root = ${JSON.stringify(root)};
    const rootInfo = { path: root, source: "detected", marker: "nx.json" };
    const chatMessages = ${JSON.stringify(chatMessages)};
    const otherChatMessages = ${JSON.stringify(otherChatMessages)};
    const reply = ${JSON.stringify(reply)};
    const plan = ${JSON.stringify(plan)};
    let changedFiles = ${JSON.stringify(changedFiles)};
    const defaultOptions = ${JSON.stringify(options)};
    const optionsById = {};
    const optionsOf = (id) => (optionsById[id] ??= defaultOptions);
    const entries = [...${JSON.stringify(rootFolders)}.map((file) => ({ file, folder: true })), ...${JSON.stringify(rootFiles)}.map((file) => ({ file, folder: false }))];
    const screenshot = ${JSON.stringify(screenshot)};
    const selection = ${JSON.stringify(selection)};
    const contexts = ${JSON.stringify(contexts)};
    const contextWords = ${JSON.stringify(contextWords)};
    const contextAttachments = ${JSON.stringify(contextAttachments)};
    const send = (message) => window.postMessage(message, "*");
    const sendChat = (chatId, message) => send({ ...message, chatId });

    let chats = ${JSON.stringify(chats)};
    let active = "c1";
    let nextChat = 4;
    const timers = new Map();
    const sendChats = () => send({ type: "chats", chats: document.body.dataset.beamSurface === "prism" ? [] : chats, active: document.body.dataset.beamSurface === "prism" ? "" : active, root: rootInfo, apiKey: true, instance: "preview", ...(document.body.dataset.beamSurface === "prism" ? { models: defaultOptions.find((option) => option.id === "model")?.values ?? [] } : {}) });
    const patchChat = (id, patch) => {
      chats = chats.map((chat) => (chat.id === id ? { ...chat, ...patch } : chat));
    };
    const setStatus = (id, status, patch = {}) => {
      patchChat(id, { status, ...patch });
      sendChat(id, { type: "state", status, options: optionsOf(id) });
      sendChats();
    };
    const openChat = () => {
      const id = "c" + nextChat++;
      chats = [...chats, { id, title: "New chat", status: "idle", waiting: false, unread: false, added: 0, removed: 0 }];
      active = id;
      sendChat(id, { type: "state", status: "idle", options: optionsOf(id) });
      sendChats();
    };
    /** Streams text as chunks, like the CLI does, then calls done. */
    const stream = (id, text, done) => {
      let offset = 0;
      const timer = setInterval(() => {
        sendChat(id, { type: "chunk", text: text.slice(offset, offset + 12) });
        offset += 12;
        if (offset < text.length) return;
        clearInterval(timer);
        timers.delete(id);
        done();
      }, 20);
      timers.set(id, timer);
    };

    /** The send-while-running flow of the extension: messages that wait for the end of the turn, urgent ones (steer, interrupt) first. */
    const queues = {};
    let pinnedNames = new URLSearchParams(location.search).get("pinned")?.split(",") ?? [];
    let multitaskOn = new URLSearchParams(location.search).get("multitask") === "1";
    let nextQueued = 1;
    const postQueue = (id) => sendChat(id, { type: "queue", items: (queues[id] ?? []).map(({ id, text, delivery }) => ({ id, text, delivery })) });
    const enqueue = (id, item) => {
      const queue = queues[id] ?? [];
      const urgent = queue.filter((other) => other.delivery !== "queue").length;
      const entry = { id: nextQueued++, ...item };
      queues[id] = item.delivery === "queue" ? [...queue, entry] : [...queue.slice(0, urgent), entry, ...queue.slice(urgent)];
      postQueue(id);
    };
    const runNext = (id) => {
      const next = (queues[id] ?? []).shift();
      if (!next) return;
      postQueue(id);
      runTurn(id, next.text, []);
    };
    const stopTurn = (id) => {
      clearInterval(timers.get(id));
      timers.delete(id);
      sendChat(id, { type: "turn-end", stopReason: "cancelled" });
      setStatus(id, "idle", { last: "Stopped" });
      runNext(id);
    };
    const runTurn = (id, text, attachments) => {
      sendChat(id, { type: "user", text, attachments, skills: pinnedNames, ...(multitaskOn && text.trim() ? { multitask: true } : {}) });
      const title = chats.find((chat) => chat.id === id)?.title;
      setStatus(id, "running", { last: "Working…", ...(title === "New chat" ? { title: text.slice(0, 40) || "New chat" } : {}) });
      stream(id, "Preview reply to: " + text + ". This sample reply is long enough to give you time to type another message while it streams in. ".repeat(4), () => {
        sendChat(id, { type: "turn-end", stopReason: "end_turn" });
        setStatus(id, "idle", { last: "Done" });
        runNext(id);
      });
    };

    /** The long sample turn of chat c1. It ends with the error cards, the plan, and chips in the input box. */
    const demo = () => {
      chatMessages.forEach((message) => sendChat("c1", message));
      stream("c1", reply, () => {
        sendChat("c1", { type: "tool", id: "t6", title: "Task: Count workspace root files", kind: "other", status: "completed" });
        sendChat("c1", { type: "turn-end", stopReason: "cancelled" });
        sendChat("c1", { type: "changes", turn: "turn-1", files: changedFiles, omitted: 3 });
        sendChat("c1", { type: "error", message: "Authentication required", actions: ["sign-in", "set-api-key"] });
        sendChat("c1", {
          type: "error",
          message: "The Cursor CLI couldn't start a session with the API key from beam (Failed to initialize session services). Check the key, or remove it to use the saved Cursor login.",
          actions: ["set-api-key", "clear-api-key"],
        });
        sendChat("c1", plan);
        setStatus("c1", "idle", { last: "Done" });
        send({ type: "attach", attachments: [{ kind: "file", path: root + "/src/parse.test.ts", folder: false }, { kind: "file", path: root + "/apps/web", folder: true }, selection, screenshot] });
      });
    };

    /** Scenario scripts (?scenario=NAME loads scripts/preview-scenarios/NAME.js) push a function here. They are classic scripts that run after this one, so they can use send, sendChat, sendChats, patchChat, setStatus, optionsById, defaultOptions, stream, chats, active, root and rootInfo. The functions run after the sample chats, when the webview posts ready. */
    window.beamScenarios = [];
    window.beamPosted = [];
    /** The answer to list-history, after beamHistoryDelay ms. The open chats c1 to c3 are in the list, so their rows are marked. The history scenario replaces them; beamHistoryDefault keeps this answer. */
    window.beamHistoryDelay = 250;
    window.beamHistory = () => {
      const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
      send({
        type: "history",
        chats: [
          { sessionId: "session-c1", title: "Make parse keep comments", updatedAt: ago(2), current: false },
          { sessionId: "session-c3", title: "Add a README for web", updatedAt: ago(35), current: false },
          { sessionId: "review-r1", title: "Merge request !7: Add b", updatedAt: ago(60 * 3), current: false, review: true },
          { sessionId: "session-e1", title: "Why does nx affected rebuild ui?", updatedAt: ago(60 * 5), current: false },
          { sessionId: "session-e2", title: "Migrate the dialog to the new focus trap", updatedAt: ago(60 * 26), current: false },
          { sessionId: "session-e3", updatedAt: ago(60 * 30), current: false },
          { sessionId: "session-e4", title: "Write tests for the session store", updatedAt: ago(60 * 24 * 4), current: false },
          { sessionId: "session-e5", title: "Explain the web deploy pipeline", updatedAt: ago(60 * 24 * 12), current: false },
          { sessionId: "session-e6", title: "Refactor the entire authentication and session management layer to use the new token store", updatedAt: ago(60 * 24 * 40), current: false },
        ],
      });
    };
    window.beamHistoryDefault = window.beamHistory;
    window.acquireVsCodeApi = () => ({
      // The saved state survives a reload of the page, as in VS Code. "?fresh=1" ignores it.
      getState: () => (new URLSearchParams(location.search).has("fresh") ? undefined : JSON.parse(sessionStorage.getItem("beamState") ?? "null") ?? undefined),
      setState: (state) => sessionStorage.setItem("beamState", JSON.stringify(state)),
      postMessage(message) {
        window.beamPosted.push(message);
        console.log("to extension", JSON.stringify(message));
        const id = message.chatId;
        if (message.type === "theme-changed") send({ type: "theme", theme: null });
        if (message.type === "set-option") {
          for (const change of [message, message.after].filter(Boolean)) {
            optionsById[id] = optionsOf(id).map((option) => (option.id === change.id ? { ...option, currentValue: change.value } : option));
          }
          setStatus(id, chats.find((chat) => chat.id === id)?.status ?? "idle");
        }
        if (message.type === "set-delivery") send({ type: "delivery", delivery: message.delivery });
        if (message.type === "set-pinned") send({ type: "pinned", names: (pinnedNames = message.names) });
        if (message.type === "set-multitask") send({ type: "multitask", on: (multitaskOn = message.on) });
        if (message.type === "set-coauthor") send({ type: "settings", settings: (window.previewSettings = { doodle: true, whip: true, model: "", agentPath: "agent", accentColor: "", ...window.previewSettings, coauthorCommits: message.commits }) });
        if (/^review-|gitlab-token$/.test(message.type)) window.beamReview?.(message);
        if (message.type === "get-account") setTimeout(() => send({ type: "account", account: { name: "Ada Lovelace", email: "ada@example.com", team: "Example Team" } }), 400);
        if (message.type === "set-setting") send({ type: "settings", settings: (window.previewSettings = { coauthorCommits: false, doodle: true, whip: true, model: "", agentPath: "agent", accentColor: "", ...window.previewSettings, [message.key]: typeof message.value === "boolean" ? message.value : message.value || (message.key === "agentPath" ? "agent" : "") }) });
        if (message.type === "prompt") {
          if (chats.find((chat) => chat.id === id)?.status === "running" && message.delivery) {
            enqueue(id, { text: message.text, delivery: message.delivery });
            if (message.delivery !== "queue") stopTurn(id);
          } else runTurn(id, message.text, message.attachments);
        }
        if (message.type === "unqueue") {
          queues[id] = (queues[id] ?? []).filter((item) => item.id !== message.id);
          postQueue(id);
        }
        if (message.type === "cancel") {
          queues[id] = [];
          postQueue(id);
          stopTurn(id);
        }
        if (message.type === "permission") {
          sendChat(id, { type: "permission-resolved", id: message.id });
          patchChat(id, { waiting: false });
          sendChats();
        }
        if (message.type === "answer-question") {
          sendChat(id, { type: "question-resolved", id: message.id, outcome: message.outcome, answers: message.answers });
          patchChat(id, { waiting: false });
          sendChats();
        }
        if (message.type === "build-plan" || message.type === "reject-plan") {
          sendChat(id, { type: "plan-resolved", id: message.id, outcome: message.type === "build-plan" ? "accepted" : "rejected" });
        }
        if (message.type === "ready") {
          // The catalog of the CLI's list_available_models and the executor slugs, which the scenarios may replace.
          if (window.beamCatalog) send({ type: "model-catalog", catalog: window.beamCatalog });
          if (window.beamExecutors) send({ type: "executors", executors: window.beamExecutors });
        }
        if (message.type === "open-chat") {
          if (chats.length >= 8) sendChat(active, { type: "error", message: "The panel keeps at most 8 chats open. Close one first." });
          else openChat();
        }
        if (message.type === "switch-chat") {
          active = message.chatId;
          patchChat(active, { unread: false });
          sendChats();
        }
        if (message.type === "close-chat") {
          chats = chats.filter((chat) => chat.id !== message.chatId);
          if (!chats.length) openChat();
          else {
            if (active === message.chatId) active = chats[0].id;
            sendChats();
          }
        }
        if (message.type === "reset-chat") {
          chats = chats.filter((chat) => chat.id !== message.chatId);
          openChat();
        }
        if (message.type === "rename-chat") {
          const title = message.title.replace(/\s+/g, " ").trim();
          if (title) {
            patchChat(message.chatId, { title });
            sendChats();
          }
        }
        if (message.type === "search-files") {
          const query = message.query.toLowerCase();
          const files = entries
            .filter(({ file }) => file.toLowerCase().includes(query))
            .sort((a, b) => a.file.length - b.file.length)
            .map(({ file, folder }) => ({ kind: "file", path: root + "/" + file, folder }));
          const matching = contexts.filter((option) => contextWords[option.source].split(" ").some((word) => word.startsWith(query)));
          setTimeout(() => send({ type: "file-results", requestId: message.requestId, files, contexts: matching }), 30);
        }
        if (message.type === "add-context") send({ type: "attach", attachments: [contextAttachments[message.source]] });
        if (message.type === "dropped") {
          send({ type: "attach", attachments: message.uris.map((uri) => ({ kind: "file", path: decodeURI(uri.replace(/^file:\\/\\//, "")), folder: false })) });
        }
        if (message.type === "drop-files") {
          send({ type: "attach", attachments: message.files.map(({ name }) => ({ kind: "file", path: "/tmp/beam-drop-x/" + name, folder: false })) });
        }
        if (message.type === "revert" || message.type === "reapply") {
          changedFiles = changedFiles.map((file) => (message.paths.includes(file.path) ? { ...file, reverted: message.type === "revert" } : file));
          sendChat(id, { type: "changes", turn: message.turn, files: changedFiles, omitted: 3 });
        }
        if (message.type === "list-history") setTimeout(() => window.beamHistory(), window.beamHistoryDelay);
        if (message.type === "open-history-chat") {
          const open = chats.find((chat) => chat.sessionId === message.sessionId);
          if (open) {
            active = open.id;
            patchChat(active, { unread: false });
            sendChats();
          } else if (chats.length < 8) {
            const id = "c" + nextChat++;
            chats = [...chats, { id, title: message.title ?? "New chat", status: "idle", waiting: false, unread: false, last: "Restored from history", added: 0, removed: 0, sessionId: message.sessionId }];
            active = id;
            sendChat(id, { type: "state", status: "idle", options: optionsOf(id) });
            if (message.cached) {
              sendChat(id, { type: "seed", items: message.cached });
              // The CLI takes a few seconds to load; its replay then replaces the kept items.
              setTimeout(() => sendChat(id, { type: "replay", messages: [{ type: "user", text: "The first message of this chat" }, { type: "chunk", text: "The whole conversation, loaded." }, ...message.cached.flatMap((item) => (item.kind === "user" ? [{ type: "user", text: item.text }] : item.kind === "assistant" ? [{ type: "chunk", text: item.text }] : []))] }), 2500);
            } else {
              sendChat(id, { type: "user", text: message.title ?? "An earlier message" });
              sendChat(id, { type: "chunk", text: "This is a restored chat." });
              sendChat(id, { type: "turn-end", stopReason: "end_turn" });
            }
            sendChats();
          }
        }
        if (message.type !== "ready") return;
        sendChats();
        chats.forEach((chat) => sendChat(chat.id, { type: "state", status: chat.status, options: optionsOf(chat.id) }));
        if (!config.empty) {
          demo();
          for (const [id, items] of Object.entries(otherChatMessages)) if (chats.some((chat) => chat.id === id)) items.forEach((item) => sendChat(id, item));
        }
        window.beamScenarios.forEach((run) => run());
      },
    });
  </script>
  ${scenarios.map((code) => `<script>\n${code}\n</script>`).join("\n  ")}
  <script type="module" src="/chat.js"></script>
</body>
</html>`;
}

const types = { ".js": "text/javascript", ".css": "text/css", ".map": "application/json", ".mp3": "audio/mpeg" };

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/") {
    const params = url.searchParams;
    const width = Number(params.get("width"));
    const names = (params.get("scenario") ?? "").split(",").filter((name) => /^[a-z0-9-]+$/.test(name));
    const scenarios = await Promise.all(names.map((name) => readFile(path.resolve("scripts/preview-scenarios", `${name}.js`), "utf8").catch(() => `console.error("No preview scenario ${name}");`)));
    const page = renderPage({
      scenarios,
      theme: themes[params.get("theme") ?? "dark"] ?? themes.dark,
      empty: params.get("empty") === "1",
      chatCount: params.get("chats") === "3" ? 3 : 1,
      surface: ["editor", "home", "prism"].includes(params.get("surface")) ? params.get("surface") : "",
      width: Number.isInteger(width) && width > 0 ? width : 0,
    });
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(page);
    return;
  }
  const file = path.join(distDir, path.normalize(url.pathname));
  if (!file.startsWith(distDir)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Webview preview: http://127.0.0.1:${port}/ (serving ${distDir})`));
