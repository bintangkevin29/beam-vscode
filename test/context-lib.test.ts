import assert from "node:assert/strict";
import { test } from "node:test";
import { fillOf, formatTokens, freeTokens, levelOf, percentLabel, slices, sortedCategories, usageTitle } from "../src/webview/context-lib";
import type { ContextUsage } from "../src/protocol";

const usage: ContextUsage = {
  used: 90188,
  max: 1_000_000,
  categories: [
    { id: "conversation", label: "Conversation", tokens: 37586 },
    { id: "skills", label: "Skills", tokens: 22555 },
    { id: "extra", label: "Extra", tokens: 100 },
    { id: "system_prompt", label: "System prompt", tokens: 2057 },
    { id: "mcp", label: "MCP", tokens: 0 },
  ],
};

test("formatTokens", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(842), "842");
  assert.equal(formatTokens(1000), "1k");
  assert.equal(formatTokens(9400), "9.4k");
  assert.equal(formatTokens(90188), "90.2k");
  assert.equal(formatTokens(99_960), "100k");
  assert.equal(formatTokens(470_565), "471k");
  assert.equal(formatTokens(1_000_000), "1M");
  assert.equal(formatTokens(1_250_000), "1.3M");
  assert.equal(formatTokens(300_000), "300k");
});

test("fillOf clamps to the window", () => {
  assert.equal(fillOf(50, 100), 0.5);
  assert.equal(fillOf(150, 100), 1);
  assert.equal(fillOf(-1, 100), 0);
  assert.equal(fillOf(5, 0), 0);
});

test("percentLabel", () => {
  assert.equal(percentLabel(0, 100), "0%");
  assert.equal(percentLabel(1, 1000), "<1%");
  assert.equal(percentLabel(42, 1000), "4.2%");
  assert.equal(percentLabel(50, 1000), "5%");
  assert.equal(percentLabel(380, 1000), "38%");
  assert.equal(percentLabel(2000, 1000), "100%");
  assert.equal(percentLabel(5, 0), "0%");
});

test("levelOf turns amber at 80% and red at 95%", () => {
  assert.equal(levelOf(79, 100), "ok");
  assert.equal(levelOf(80, 100), "high");
  assert.equal(levelOf(94, 100), "high");
  assert.equal(levelOf(95, 100), "full");
  assert.equal(levelOf(300, 100), "full");
});

test("sortedCategories orders by what the CLI adds first, keeps unknown ones before the conversation and drops empty ones", () => {
  assert.deepEqual(sortedCategories(usage.categories).map((category) => category.id), ["system_prompt", "skills", "extra", "conversation"]);
});

test("slices are shares of the window, and an overfull window uses the used tokens as the whole", () => {
  const rows = slices(usage);
  assert.deepEqual(rows.map((row) => row.id), ["system_prompt", "skills", "extra", "conversation"]);
  assert.equal(rows[0]!.width, 0.2057);
  // The percentages are shares of the used tokens, so they stay readable in a window of a million tokens.
  assert.equal(rows[3]!.percent, "42%");
  assert.equal(rows[0]!.percent, "2.3%");
  const over = slices({ used: 300, max: 100, categories: [{ id: "conversation", label: "Conversation", tokens: 300 }] });
  assert.equal(over[0]!.width, 100);
  assert.equal(over[0]!.percent, "100%");
});

test("freeTokens and usageTitle", () => {
  assert.equal(freeTokens(usage), 909_812);
  assert.equal(freeTokens({ ...usage, used: 2_000_000 }), 0);
  assert.equal(usageTitle(usage), "9% of the context window used (90.2k of 1M tokens)");
});
