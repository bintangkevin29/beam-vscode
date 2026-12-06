import assert from "node:assert/strict";
import { test } from "node:test";
import { DIFF_URI, textLabel, type Attachment, type RootInfo } from "../src/protocol";
import { pickToken, usedAttachments } from "../src/refs";
import {
  droppedUris,
  filterCommands,
  findMention,
  findSlash,
  insertReference,
  isLongPaste,
  isMacPlatform,
  liveTokens,
  loadDraft,
  menuLeft,
  modeInfo,
  modelBrand,
  byBrand,
  nextPasteNumber,
  nextQuoteNumber,
  nextValue,
  pastPrompts,
  pasteAttachment,
  pruneDrafts,
  quoteAttachment,
  removeRange,
  replaceWithToken,
  rootName,
  rootTip,
  saveDraft,
  shortcutOf,
  splitMatch,
  type Tokens,
} from "../src/webview/composer-lib";

const file = (path: string, folder = false): Attachment => ({ kind: "file", path, folder });
const selection = (uri: string): Attachment => ({ kind: "text", uri, text: "code" });

test("insertReference puts a token at the cursor and registers it", () => {
  const tokens: Tokens = new Map();
  const auth = selection("file:///repo/src/auth.ts#L10-L12");
  const edit = insertReference("Look at ", 8, 8, { text: "@auth.ts:10-12", long: "@src/auth.ts:10-12", attachment: auth }, tokens);
  assert.equal(edit.value, "Look at @auth.ts:10-12 ");
  assert.equal(edit.caret, edit.value.length);
  assert.equal(tokens.get("@auth.ts:10-12"), auth);
});

test("insertReference without an attachment inserts plain text and registers nothing", () => {
  const tokens: Tokens = new Map();
  const edit = insertReference("a b", 1, 1, { text: "src/auth.ts" }, tokens);
  assert.equal(edit.value, "a src/auth.ts b");
  assert.equal(tokens.size, 0);
});

test("two selections of the same file and range share one token", () => {
  const tokens: Tokens = new Map();
  const first = selection("file:///repo/src/auth.ts#L3-L5");
  const second = selection("file:///repo/src/auth.ts#L3-L5");
  const message = (attachment: Attachment) => ({ text: "@auth.ts:3-5", long: "@src/auth.ts:3-5", attachment });
  const one = insertReference("", 0, 0, message(first), tokens);
  const two = insertReference(one.value, one.caret, one.caret, message(second), tokens);
  assert.equal(two.value, "@auth.ts:3-5 @auth.ts:3-5 ");
  assert.equal(tokens.size, 1);
});

test("a short token that stands for another file in the text makes the next one use the long token", () => {
  const tokens: Tokens = new Map();
  const first = file("/repo/auth.ts");
  const second = file("/repo/src/auth.ts");
  const one = insertReference("", 0, 0, { text: "@auth.ts", long: "@auth.ts", attachment: first }, tokens);
  const two = insertReference(one.value, one.caret, one.caret, { text: "@auth.ts", long: "@src/auth.ts", attachment: second }, tokens);
  assert.equal(two.value, "@auth.ts @src/auth.ts ");
  assert.deepEqual([...tokens.keys()].sort(), ["@auth.ts", "@src/auth.ts"]);
});

test("a short token that left the text is free again", () => {
  const tokens: Tokens = new Map([["@auth.ts", file("/repo/auth.ts")]]);
  const second = file("/repo/src/auth.ts");
  const edit = insertReference("hello ", 6, 6, { text: "@auth.ts", long: "@src/auth.ts", attachment: second }, tokens);
  assert.equal(edit.value, "hello @auth.ts ");
  assert.equal(tokens.get("@auth.ts"), second);
  assert.equal(liveTokens("no token here", tokens).size, 0);
});

test("pickToken with live tokens ignores a token that left the text", () => {
  const tokens: Tokens = new Map([["@auth.ts", file("/repo/auth.ts")]]);
  const second = file("/repo/src/auth.ts");
  assert.equal(pickToken(second, "/repo", tokens), "@src/auth.ts");
  assert.equal(pickToken(second, "/repo", liveTokens("nothing", tokens)), "@auth.ts");
  assert.equal(pickToken(second, "/repo", liveTokens("see @auth.ts now", tokens)), "@src/auth.ts");
});

test("only the attachments whose token is still in the text are sent", () => {
  const tokens: Tokens = new Map();
  const a = file("/repo/a.ts");
  const b = file("/repo/b.ts");
  insertReference("", 0, 0, { text: "@a.ts", attachment: a }, tokens);
  insertReference("", 0, 0, { text: "@b.ts", attachment: b }, tokens);
  assert.deepEqual(usedAttachments("only @b.ts is left", tokens), [b]);
});

test("replaceWithToken replaces the typed @query and adds a space unless whitespace follows", () => {
  assert.deepEqual(replaceWithToken("see @au", 4, 7, "@auth.ts"), { value: "see @auth.ts ", caret: 13 });
  assert.deepEqual(replaceWithToken("see @au and more", 4, 7, "@auth.ts"), { value: "see @auth.ts and more", caret: 13 });
  assert.deepEqual(replaceWithToken("see @au\nnext", 4, 7, "@auth.ts"), { value: "see @auth.ts\nnext", caret: 12 });
  assert.deepEqual(replaceWithToken("@au", 0, 3, "@src/"), { value: "@src/ ", caret: 6 });
});

test("removeRange drops the typed @query and one of two spaces that meet", () => {
  assert.deepEqual(removeRange("fix @prob now", 4, 9), { value: "fix now", caret: 4 });
  assert.deepEqual(removeRange("@prob", 0, 5), { value: "", caret: 0 });
  assert.deepEqual(removeRange("fix @prob", 4, 9), { value: "fix ", caret: 4 });
  assert.deepEqual(removeRange("fix @prob\nnow", 4, 9), { value: "fix \nnow", caret: 4 });
});

test("findMention finds the @query that ends at a collapsed caret", () => {
  assert.deepEqual(findMention("look at @src/w", 14, 14), { start: 8, query: "src/w" });
  assert.deepEqual(findMention("@", 1, 1), { start: 0, query: "" });
  assert.deepEqual(findMention("a\n@b", 4, 4), { start: 2, query: "b" });
  assert.equal(findMention("mail me@example.com", 19, 19), undefined);
  assert.equal(findMention("look at @src", 12, 8), undefined);
  assert.equal(findMention("look at @src and", 16, 16), undefined);
  assert.deepEqual(findMention("look at @src and", 12, 12), { start: 8, query: "src" });
});

test("findSlash finds a slash word at the start of the text only", () => {
  assert.equal(findSlash("/", 1, 1), "");
  assert.equal(findSlash("/split", 6, 6), "split");
  assert.equal(findSlash("/split", 3, 3), "sp");
  assert.equal(findSlash("/split-to-prs now", 17, 17), undefined);
  assert.equal(findSlash(" /split", 7, 7), undefined);
  assert.equal(findSlash("see /split", 10, 10), undefined);
  assert.equal(findSlash("/src/app", 8, 8), undefined);
  assert.equal(findSlash("/split", 6, 1), undefined);
});

test("filterCommands puts name prefixes before other matches", () => {
  const commands = [
    { name: "multi-model-review", description: "Review with several models" },
    { name: "split-to-prs", description: "Split work into PRs" },
    { name: "review", description: "Check a diff" },
    { name: "goal", description: "Keep going" },
  ];
  assert.deepEqual(filterCommands(commands, "").map((command) => command.name), ["multi-model-review", "split-to-prs", "review", "goal"]);
  assert.deepEqual(filterCommands(commands, "rev").map((command) => command.name), ["review", "multi-model-review"]);
  assert.deepEqual(filterCommands(commands, "DIFF").map((command) => command.name), ["review"]);
  assert.deepEqual(filterCommands(commands, "zzz"), []);
});

test("splitMatch marks the first occurrence without regard to case", () => {
  assert.deepEqual(splitMatch("AuthService.ts", "serv"), { before: "Auth", match: "Serv", after: "ice.ts" });
  assert.equal(splitMatch("auth.ts", "zzz"), undefined);
  assert.equal(splitMatch("auth.ts", ""), undefined);
  assert.deepEqual(splitMatch("a.b", "."), { before: "a", match: ".", after: "b" });
});

test("menuLeft keeps a menu under its button and inside the container", () => {
  assert.equal(menuLeft(90, 230, 416), 90);
  assert.equal(menuLeft(90, 230, 316), 86);
  assert.equal(menuLeft(90, 316, 316), 0);
  assert.equal(menuLeft(90, 400, 316), 0);
  assert.equal(menuLeft(0, 230, 316), 0);
});

test("modeInfo knows agent, plan and ask, and nothing else", () => {
  assert.equal(modeInfo("agent")?.hint, "Agent can edit files and run commands");
  assert.equal(modeInfo("plan")?.hint, "Plan reads code and proposes steps first");
  assert.equal(modeInfo("ask")?.hint, "Ask is read-only");
  assert.equal(modeInfo("debug"), undefined);
  assert.equal(modeInfo("toString"), undefined);
  assert.equal(modeInfo("__proto__"), undefined);
});

test("nextValue cycles through the values", () => {
  assert.equal(nextValue(["agent", "plan", "ask"], "agent"), "plan");
  assert.equal(nextValue(["agent", "plan", "ask"], "ask"), "agent");
  assert.equal(nextValue(["agent", "plan", "ask"], "unknown"), "agent");
  assert.equal(nextValue(["agent"], "agent"), undefined);
  assert.equal(nextValue([], "agent"), undefined);
});

test("shortcutOf uses Cmd on macOS and Ctrl elsewhere", () => {
  const key = (name: string, modifiers: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({ key: name, metaKey: false, ctrlKey: false, altKey: false, ...modifiers });
  assert.equal(shortcutOf(key(".", { metaKey: true }), true), "cycle-mode");
  assert.equal(shortcutOf(key("/", { metaKey: true }), true), "toggle-model");
  assert.equal(shortcutOf(key(".", { ctrlKey: true }), true), undefined);
  assert.equal(shortcutOf(key(".", { ctrlKey: true }), false), "cycle-mode");
  assert.equal(shortcutOf(key("/", { ctrlKey: true }), false), "toggle-model");
  assert.equal(shortcutOf(key("/", { metaKey: true }), false), undefined);
  assert.equal(shortcutOf(key(".", { metaKey: true, altKey: true }), true), undefined);
  assert.equal(shortcutOf(key(".", { metaKey: true, ctrlKey: true }), true), undefined);
  assert.equal(shortcutOf(key("l", { metaKey: true }), true), undefined);
  assert.equal(shortcutOf(key("."), true), undefined);
});

test("isMacPlatform", () => {
  assert.equal(isMacPlatform("MacIntel"), true);
  assert.equal(isMacPlatform("Win32"), false);
  assert.equal(isMacPlatform("Linux x86_64"), false);
  assert.equal(isMacPlatform(""), false);
});

test("rootName and rootTip describe the agent root", () => {
  assert.equal(rootName("/work/monorepo"), "monorepo");
  assert.equal(rootName("/work/monorepo/"), "monorepo");
  assert.equal(rootName("C:\\work\\app"), "app");
  assert.equal(rootName("/"), "/");
  const detected: RootInfo = { path: "/work/monorepo", source: "detected", marker: "nx.json" };
  assert.equal(rootTip(detected), "Agent root: /work/monorepo\nDetected from nx.json");
  assert.equal(rootTip({ path: "/work/a", source: "setting" }), "Agent root: /work/a\nSet in the settings");
  assert.equal(rootTip({ path: "/work/a", source: "workspace-folder" }), "Agent root: /work/a\nThe first workspace folder");
  assert.equal(rootTip(null), "No folder open");
});

test("drafts: an empty draft is no draft, and closed chats are pruned", () => {
  const draft = (text: string, chips: Attachment[] = []) => ({ text, tokens: new Map(), chips, caret: null });
  saveDraft("c1", draft("hello"));
  saveDraft("c2", draft("", [{ kind: "image", name: "a.png", mimeType: "image/png", data: "AA" }]));
  saveDraft("c3", draft(""));
  assert.equal(loadDraft("c1")?.text, "hello");
  assert.equal(loadDraft("c2")?.chips.length, 1);
  assert.equal(loadDraft("c3"), undefined);
  pruneDrafts([]);
  assert.ok(loadDraft("c1"));
  pruneDrafts(["c2"]);
  assert.equal(loadDraft("c1"), undefined);
  assert.ok(loadDraft("c2"));
  saveDraft("c2", draft(""));
  assert.equal(loadDraft("c2"), undefined);
});

test("a context option has no token", () => {
  assert.equal(pickToken({ kind: "text", uri: DIFF_URI, text: "d" }, "/repo", new Map()), undefined);
  assert.equal(pickToken(selection("file:///repo/a.ts#L1"), "/repo", new Map()), "@a.ts:1");
});

test("a long paste becomes a chip, a short one stays text", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");
  assert.equal(isLongPaste(lines(9)), false);
  assert.equal(isLongPaste(lines(10)), true);
  assert.equal(isLongPaste(`${lines(9)}\n\n\n`), false);
  assert.equal(isLongPaste("x".repeat(1500)), true);
  assert.equal(isLongPaste("x".repeat(100)), false);

  const chip = pasteAttachment(`${lines(12)}\r\n`, 1);
  assert.equal(chip.uri, "beam:paste?lines=12&n=1");
  assert.equal(chip.text, lines(12));
  assert.equal(textLabel(chip.uri), "Pasted text · 12 lines");
  assert.equal(chip.detail, `${lines(6)}\n…`);
});

test("paste chips get their own numbers", () => {
  const first = pasteAttachment("a\n".repeat(20), 1);
  const second = pasteAttachment("b\n".repeat(20), nextPasteNumber([first]));
  assert.notEqual(first.uri, second.uri);
  assert.equal(nextPasteNumber([]), 1);
  assert.equal(nextPasteNumber([file("/a.ts"), second]), 3);
});

test("a quote from the thread is a chip that names its source and line count", () => {
  const code = quoteAttachment("\nconst a = 1;\r\nconst b = 2;\n\n", "code", 1);
  assert.equal(code.uri, "beam:quote?from=code&lines=2&n=1");
  assert.equal(code.text, "const a = 1;\nconst b = 2;");
  assert.equal(textLabel(code.uri), "Code · 2 lines");
  assert.equal(textLabel(quoteAttachment("done", "reply", 1).uri), "Reply · 1 line");
  assert.equal(textLabel(quoteAttachment("x", "tool", 1).uri), "Tool output · 1 line");
  assert.equal(textLabel("beam:quote?from=bogus&lines=3&n=1"), "Chat · 3 lines");
  const paste = pasteAttachment("a\n".repeat(20), 4);
  assert.equal(nextQuoteNumber([paste]), 1);
  assert.equal(nextQuoteNumber([paste, code, quoteAttachment("y", "chat", 5)]), 6);
});

test("droppedUris reads the URI lists first, then the resource list, then plain paths", () => {
  const from = (data: Record<string, string>) => droppedUris((type) => data[type] ?? "");
  assert.deepEqual(from({ "text/uri-list": "# c\r\nfile:///a/b.ts\r\nfile:///a/c.ts\r\n" }), ["file:///a/b.ts", "file:///a/c.ts"]);
  assert.deepEqual(from({ "application/vnd.code.uri-list": "file:///x", "text/uri-list": "file:///y" }), ["file:///x"]);
  assert.deepEqual(from({ resourceurls: JSON.stringify(["file:///r.ts"]) }), ["file:///r.ts"]);
  assert.deepEqual(from({ "text/plain": "/Users/me/a b.ts\nC:\\w\\c.ts" }), ["/Users/me/a b.ts", "C:\\w\\c.ts"]);
  assert.deepEqual(from({ "text/plain": "just some text" }), []);
  assert.deepEqual(from({ resourceurls: "{oops", "text/plain": "file:///p.ts" }), ["file:///p.ts"]);
  assert.deepEqual(from({}), []);
});

test("byBrand groups models by brand and keeps the CLI order", () => {
  const rows = ["", "composer-2.5", "claude-opus-5-5", "gemini-4-argon", "gpt-5.6-sol", "new-x", "claude-fable-5", "gpt-5.5", "auto"].map((value) => ({ value, name: value }));
  assert.deepEqual(
    byBrand(rows).map((row) => row.value),
    ["", "composer-2.5", "auto", "claude-opus-5-5", "claude-fable-5", "gemini-4-argon", "gpt-5.6-sol", "gpt-5.5", "new-x"],
  );
});

test("modelBrand finds the company from a model value or name", () => {
  assert.equal(modelBrand("claude-opus-5-5"), "claude");
  assert.equal(modelBrand("x", "Sonnet 5.5"), "claude");
  assert.equal(modelBrand("gpt-5.6-sol"), "openai");
  assert.equal(modelBrand("gemini-4-argon"), "gemini");
  assert.equal(modelBrand("composer-2.5[fast=true]"), "cursor");
  assert.equal(modelBrand("auto"), "cursor");
  assert.equal(modelBrand("cursor-grok-4.6"), "grok");
  assert.equal(modelBrand("kimi-k3"), "kimi");
  assert.equal(modelBrand("glm-5.2"), "glm");
  assert.equal(modelBrand("muse-spark-1.3"), "meta");
  assert.equal(modelBrand("deepseek-v41-flash-1017"), "deepseek");
  assert.equal(modelBrand("something-new"), undefined);
});

test("pastPrompts lists the chat's prompts oldest first, each once at its newest place", () => {
  const user = (text: string, key: number) => ({ kind: "user" as const, text, attachments: [], key });
  const items = [user("a", 1), { kind: "assistant" as const, text: "reply", key: 2 }, user("b", 3), user("  ", 4), user("a", 5), user("c", 6)];
  assert.deepEqual(pastPrompts(items), ["b", "a", "c"]);
  assert.deepEqual(pastPrompts(items, 2), ["a", "c"]);
  assert.deepEqual(pastPrompts([]), []);
});
