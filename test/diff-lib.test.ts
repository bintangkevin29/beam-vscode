import assert from "node:assert/strict";
import { test } from "node:test";
import { fenceLanguages, indentWidth, isDiffBlock, markRanges, parseDiff, pathLanguage, wordRanges } from "../src/webview/diff-lib";

const screenshotDiff = [
  "--- a/apps/pemweb-v2/AGENTS.md",
  "+++ b/apps/pemweb-v2/AGENTS.md",
  "@@ -121,4 +121,4 @@",
  " ## Sibling repos",
  " ",
  " - `../vulcan` - the React Native host app that opens this microsite",
  "-- `../digimon-webapp` - the older implementation of this same KYC flow",
  "+- Lorem ipsum dolor sit amet, consectetur adipiscing elit",
].join("\n");

test("isDiffBlock takes diff and patch fences, and a fence without a language that starts like a diff", () => {
  assert.equal(isDiffBlock("+a", "diff"), true);
  assert.equal(isDiffBlock("+a", "Patch"), true);
  assert.equal(isDiffBlock(screenshotDiff, ""), true);
  assert.equal(isDiffBlock("diff --git a/x b/x\n", ""), true);
  assert.equal(isDiffBlock(screenshotDiff, "ts"), false);
  assert.equal(isDiffBlock("- a list\n- of items", ""), false);
});

test("parseDiff reads the file header, the hunk and the line numbers", () => {
  const diff = parseDiff(screenshotDiff);
  assert.equal(diff.files.length, 1);
  const [file] = diff.files;
  assert.equal(file!.path, "apps/pemweb-v2/AGENTS.md");
  assert.equal(file!.status, "modified");
  assert.deepEqual([diff.added, diff.removed, diff.maxLine], [1, 1, 124]);
  assert.equal(file!.firstChange, 124);
  assert.deepEqual(
    file!.rows.map((row) => [row.type, row.line, row.text.slice(0, 12)]),
    [
      ["hunk", undefined, "@@ -121,4 +1"],
      ["ctx", 121, "## Sibling r"],
      ["ctx", 122, ""],
      ["ctx", 123, "- `../vulcan"],
      ["del", 124, "- `../digimo"],
      ["add", 124, "- Lorem ipsu"],
    ],
  );
  assert.deepEqual(file!.oldLines.length, 4);
  assert.deepEqual(file!.newLines.at(-1), "- Lorem ipsum dolor sit amet, consectetur adipiscing elit");
});

test("lines that share little get no word highlight", () => {
  const rows = parseDiff(screenshotDiff).files[0]!.rows;
  assert.equal(rows.at(-1)!.words, undefined);
  assert.equal(rows.at(-2)!.words, undefined);
});

test("a removed line and its replacement get the changed words", () => {
  const rows = parseDiff("@@ -1,2 +1,2 @@\n-const total = items.length;\n+const total = items.size;").files[0]!.rows;
  const [removed, added] = [rows[1]!, rows[2]!];
  assert.deepEqual(removed.words!.map(([start, end]) => removed.text.slice(start, end)), ["length"]);
  assert.deepEqual(added.words!.map(([start, end]) => added.text.slice(start, end)), ["size"]);
});

test("wordRanges joins changes that only whitespace separates", () => {
  const ranges = wordRanges("return a b;", "return c d;");
  assert.deepEqual(ranges, { old: [[7, 10]], new: [[7, 10]] });
  assert.equal(wordRanges("same", "same"), undefined);
});

test("wordRanges leaves the spaces around a change out, but marks a changed indent", () => {
  const added = "Tokens are cached by session ID and token ID.";
  const ranges = wordRanges("Tokens are cached by session ID.", added)!;
  assert.deepEqual(
    ranges.new.map(([start, end]) => added.slice(start, end)),
    ["and token ID"],
  );
  assert.deepEqual(wordRanges("  return value;", "    return value;"), { old: [[0, 2]], new: [[0, 4]] });
});

test("indentWidth counts spaces and tabs up to the first other character", () => {
  assert.equal(indentWidth("    return"), 4);
  assert.equal(indentWidth("\t\tx"), 4);
  assert.equal(indentWidth(" \tx"), 2);
  assert.equal(indentWidth("x  "), 0);
});

test("a hunk with too small counts keeps its lines, and the next file header still starts a file", () => {
  const diff = parseDiff(["--- a/one.ts", "+++ b/one.ts", "@@ -1,1 +1,1 @@", "-a", "+b", " c", "--- a/two.ts", "+++ b/two.ts", "@@ -5 +5 @@ fn()", "-x", "+y"].join("\n"));
  assert.deepEqual(
    diff.files.map((file) => file.path),
    ["one.ts", "two.ts"],
  );
  assert.deepEqual(
    diff.files[0]!.rows.map((row) => row.type),
    ["hunk", "del", "add", "ctx"],
  );
  assert.deepEqual(diff.files[1]!.rows[0], { type: "hunk", text: "@@ -5 +5 @@", section: "fn()" });
});

test("a removed line that starts with -- inside a hunk is not a file header", () => {
  const rows = parseDiff(["@@ -1,2 +1,2 @@", "--- old comment", "+++ new comment"].join("\n")).files[0]!.rows;
  assert.deepEqual(
    rows.map((row) => [row.type, row.text]),
    [
      ["hunk", "@@ -1,2 +1,2 @@"],
      ["del", "-- old comment"],
      ["add", "++ new comment"],
    ],
  );
});

test("git headers set new, deleted and renamed files", () => {
  const diff = parseDiff(
    [
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "index 0000000..e69de29",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const a = 1;",
      "+export const b = 2;",
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-gone",
      "\\ No newline at end of file",
      "diff --git a/src/a.ts b/src/b.ts",
      "similarity index 100%",
      "rename from src/a.ts",
      "rename to src/b.ts",
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
    ].join("\n"),
  );
  assert.deepEqual(
    diff.files.map((file) => [file.path, file.status, file.added, file.removed]),
    [
      ["src/new.ts", "added", 2, 0],
      ["src/old.ts", "deleted", 0, 1],
      ["src/b.ts", "renamed", 0, 0],
      ["logo.png", "modified", 0, 0],
    ],
  );
  assert.equal(diff.files[0]!.firstChange, 1);
  assert.deepEqual(diff.files[1]!.rows.at(-1), { type: "note", text: "No newline at end of file" });
  assert.deepEqual(diff.files[3]!.rows, [{ type: "note", text: "Binary files a/logo.png and b/logo.png differ" }]);
});

test("a diff without headers has no line numbers, and a line without a prefix is context", () => {
  const diff = parseDiff(["@@", "function a() {", "-  return 1;", "+  return 2;", "}"].join("\n"));
  const rows = diff.files[0]!.rows;
  assert.equal(diff.files[0]!.path, undefined);
  assert.equal(diff.maxLine, 0);
  assert.deepEqual(
    rows.map((row) => [row.type, row.line, row.text]),
    [
      ["hunk", undefined, "@@"],
      ["ctx", undefined, "function a() {"],
      ["del", undefined, "  return 1;"],
      ["add", undefined, "  return 2;"],
      ["ctx", undefined, "}"],
    ],
  );
});

test("a file header that is still streaming in does not show as a removed line", () => {
  assert.deepEqual(parseDiff("--- a/src/x.ts").files, []);
  assert.deepEqual(
    parseDiff("--- a/src/x.ts\n+++ b/src/x.ts").files.map((file) => file.path),
    ["src/x.ts"],
  );
});

test("the index of a line points into the side that it is highlighted with", () => {
  const file = parseDiff(["@@ -1,3 +1,3 @@", " a", "-b", "+B", " c"].join("\n")).files[0]!;
  const text = (row: (typeof file.rows)[number]) => (row.type === "del" ? file.oldLines : file.newLines)[row.index!];
  for (const row of file.rows.slice(1)) assert.equal(text(row), row.text);
});

test("pathLanguage uses the extension, or the name of a file without one", () => {
  assert.equal(pathLanguage("apps/x/AGENTS.md"), "md");
  assert.equal(pathLanguage("src/Component.TSX"), "tsx");
  assert.equal(pathLanguage("docker/Dockerfile"), "dockerfile");
  assert.equal(pathLanguage(".env"), ".env");
  assert.equal(pathLanguage(undefined), "");
});

test("fenceLanguages extracts language and file extension candidates from citations and paths", () => {
  assert.deepEqual(fenceLanguages(""), []);
  assert.deepEqual(fenceLanguages("TS"), ["ts"]);
  assert.deepEqual(fenceLanguages("6:31:src/webview/thread.css"), ["6:31:src/webview/thread.css", "css"]);
  assert.deepEqual(fenceLanguages("1:10:Dockerfile"), ["1:10:dockerfile", "dockerfile"]);
  assert.deepEqual(fenceLanguages("12:20:C:\\src\\app.tsx"), ["12:20:c:\\src\\app.tsx", "tsx"]);
  assert.deepEqual(fenceLanguages("C:\\src\\app.ts"), ["c:\\src\\app.ts", "ts"]);
  assert.deepEqual(fenceLanguages("md:docs/a.md"), ["md:docs/a.md", "md"]);
  assert.deepEqual(fenceLanguages("sh:scripts/run:10-20"), ["sh:scripts/run:10-20", "sh", "run"]);
  assert.deepEqual(fenceLanguages("file:src/a.css"), ["file:src/a.css", "file", "css"]);
  assert.deepEqual(fenceLanguages("src/chat.ts:12-18"), ["src/chat.ts:12-18", "ts"]);
});

test("markRanges cuts tokens at the edges of the ranges", () => {
  const parts = markRanges([{ content: "abc" }, { content: "def" }], [[2, 4]]);
  assert.deepEqual(
    parts.map((part) => [part.text, part.marked]),
    [
      ["ab", false],
      ["c", true],
      ["d", true],
      ["ef", false],
    ],
  );
  assert.deepEqual(
    markRanges([{ content: "abc" }], []).map((part) => part.text),
    ["abc"],
  );
});
