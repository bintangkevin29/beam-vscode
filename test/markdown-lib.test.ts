import assert from "node:assert/strict";
import { test } from "node:test";
import { isFilePath, splitBlocks } from "../src/webview/markdown-lib";

const check = (text: string, expected: string[]) => {
  const blocks = splitBlocks(text);
  assert.deepEqual(blocks, expected);
  assert.equal(blocks.join(""), text);
};

test("splitBlocks: a text without a blank line is one block", () => {
  check("", [""]);
  check("one line", ["one line"]);
  check("a\nb\nc", ["a\nb\nc"]);
});

test("splitBlocks: blocks keep the blank lines after them", () => {
  check("# Title\n\nA paragraph.\n\n\nAnother one.", ["# Title\n\n", "A paragraph.\n\n\n", "Another one."]);
});

test("splitBlocks: trailing blank lines stay with the last block", () => {
  check("A.\n\nB.\n\n", ["A.\n\n", "B.\n\n"]);
});

test("splitBlocks: a fenced block with blank lines stays whole, also while its closing fence is missing", () => {
  check("Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nOutro", ["Intro\n\n", "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n", "Outro"]);
  check("Intro\n\n```ts\nconst a = 1;\n\nconst b", ["Intro\n\n", "```ts\nconst a = 1;\n\nconst b"]);
});

test("splitBlocks: a fence closes only with the same character and at least the same length", () => {
  check("````md\n```\n\n~~~\n\n````\n\nafter", ["````md\n```\n\n~~~\n\n````\n\n", "after"]);
  check("~~~\na\n\n```\n\nb\n~~~\n\nc", ["~~~\na\n\n```\n\nb\n~~~\n\n", "c"]);
});

test("splitBlocks: an indented line continues the block before it", () => {
  check("1. one\n\n   still one\n\n2. two", ["1. one\n\n   still one\n\n2. two"]);
  check("- a\n\n\tb\n\nafter", ["- a\n\n\tb\n\n", "after"]);
});

test("splitBlocks: a list with blank lines between its items stays whole, a paragraph after it does not", () => {
  check("- a\n\n- b\n\nA paragraph.", ["- a\n\n- b\n\n", "A paragraph."]);
  check("Text\n\n- a\n\n- b", ["Text\n\n", "- a\n\n- b"]);
});

test("splitBlocks: a link definition stops the split", () => {
  const text = "See [the guide][g].\n\nMore.\n\n[g]: https://example.com";
  check(text, [text]);
});

test("isFilePath: a path with a short extension is a file, a dotted identifier, a version and a command are not", () => {
  assert.equal(isFilePath("src/chat.ts"), true);
  assert.equal(isFilePath("chat.ts:12-18"), true);
  assert.equal(isFilePath("/Users/me/app/package.json"), true);
  assert.equal(isFilePath("C:\\app\\x.ts"), true);
  assert.equal(isFilePath("README.md"), true);
  assert.equal(isFilePath("beam.agentRoot"), false);
  assert.equal(isFilePath("composer-2.5"), false);
  assert.equal(isFilePath("v1.2.3"), false);
  assert.equal(isFilePath("@scope/pkg"), false);
  assert.equal(isFilePath("pnpm test"), false);
  assert.equal(isFilePath(""), false);
});

test("splitBlocks: the earlier blocks do not change when the text grows", () => {
  const full = "# A\n\nText with `code`.\n\n```ts\nlet x;\n\nlet y;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd.";
  const final = splitBlocks(full);
  for (let length = 1; length <= full.length; length++) {
    const blocks = splitBlocks(full.slice(0, length));
    assert.equal(blocks.join(""), full.slice(0, length));
    // A block that is followed by another one is final, but its last blank line can still be on its way.
    for (let index = 0; index < blocks.length - 1; index++) assert.equal(blocks[index]!.trimEnd(), final[index]!.trimEnd());
  }
});
