import assert from "node:assert/strict";
import { test } from "node:test";
import { EFFORT_KEYS, EFFORT_ORDER, FAST_ENABLED, effortLabel, executorChoices, executorSlug, formatModel, modelBase, modelControls as controlsFor, listedSlugs, optionByCategory, parseModel, valueName, withSavedParameters } from "../src/models";
import type { ConfigSelect } from "../src/protocol";

// The tests of the Fast switch run with the flag on; the flag has its own test at the end.
const modelControls = (options: ConfigSelect[]) => controlsFor(options, true);

const samples = [
  "composer-2.5[fast=true]",
  "claude-opus-5-5[context=300k,effort=medium,fast=false]",
  "claude-opus-5[thinking=true,context=300k,effort=high,fast=false]",
  "claude-opus-4-7[thinking=true,context=300k,effort=xhigh,fast=false]",
  "grok-4.7[context=256k,reasoning_effort=high,fast=true]",
  "gpt-5.6-sol[context=272k,reasoning=medium,fast=false]",
  "gemini-4-argon[reasoning_effort=medium]",
  "gemini-3.1-pro[]",
  "auto-smart[optimize_for=balanced]",
  "claude-opus-4-5[thinking=true]",
];

const select = (id: string, name: string, category: string | undefined, currentValue: string, values: string[]): ConfigSelect => ({
  id,
  name,
  ...(category === undefined ? {} : { category }),
  currentValue,
  values: values.map((value) => ({ value, name: value })),
});

const modelNames = ["claude-opus-5-5", "gpt-5.6-sol", "grok-4.7", "composer-2.5", "gemini-3.1-pro", "auto-smart"];
const model = (current: string) => select("model", "Model", "model", current, modelNames);
const mode = select("mode", "Mode", "mode", "agent", ["agent", "plan", "ask"]);
const fast = (current: string, values = ["false", "true"]) => select("fast", "Fast", "model_config", current, values);
const context = (current: string, values: string[]) => select("context", "Context", "model_config", current, values);

const opusOptions = [
  model("claude-opus-5-5"),
  mode,
  context("300k", ["300k", "1m"]),
  select("effort", "Effort", "thought_level", "medium", ["medium", "xhigh", "low", "max", "high"]),
  fast("false"),
];

const levels = (options: ConfigSelect[]) => modelControls(options).effort?.choices.map((choice) => choice.level);

test("parseModel splits the base and keeps the parameter order", () => {
  assert.deepEqual(parseModel("claude-opus-5[thinking=true,context=300k,effort=high,fast=false]"), {
    base: "claude-opus-5",
    params: [
      { key: "thinking", value: "true" },
      { key: "context", value: "300k" },
      { key: "effort", value: "high" },
      { key: "fast", value: "false" },
    ],
  });
});

test("parseModel never throws and handles values without brackets or parameters", () => {
  assert.deepEqual(parseModel("x"), { base: "x", params: [] });
  assert.deepEqual(parseModel("x[]").params, []);
  assert.deepEqual(parseModel("").params, []);
  assert.deepEqual(parseModel("x[a=b=c]").params, [{ key: "a", value: "b=c" }]);
  assert.deepEqual(parseModel("x[a=b").params, [{ key: "a", value: "b" }]);
  assert.deepEqual(parseModel("x[flag,a=1]").params, [
    { key: "flag", value: "" },
    { key: "a", value: "1" },
  ]);
  for (const odd of ["[", "]", "[]", "][", "x[[", "x]]", ",,,", "x[,]", "x[=]"]) {
    assert.doesNotThrow(() => modelControls([select("model", "Model", "model", odd, [odd])]));
  }
});

test("formatModel restores every sample, with and without brackets", () => {
  for (const sample of samples) assert.equal(formatModel(parseModel(sample)), sample);
  assert.equal(formatModel(parseModel("x")), "x");
  assert.equal(formatModel(parseModel("x[]")), "x[]");
  assert.equal(formatModel({ base: "x", params: [{ key: "a", value: "1" }] }), "x[a=1]");
});

test("modelBase is the part before the bracket", () => {
  assert.equal(modelBase("claude-opus-5-5[context=300k,effort=medium]"), "claude-opus-5-5");
  assert.equal(modelBase("gemini-3.1-pro[]"), "gemini-3.1-pro");
  assert.equal(modelBase("auto"), "auto");
});

test("effortLabel names the known levels and capitalizes the others", () => {
  assert.equal(effortLabel("none"), "None");
  assert.equal(effortLabel("minimal"), "Minimal");
  assert.equal(effortLabel("low"), "Low");
  assert.equal(effortLabel("medium"), "Medium");
  assert.equal(effortLabel("high"), "High");
  assert.equal(effortLabel("xhigh"), "Extra high");
  assert.equal(effortLabel("max"), "Max");
  assert.equal(effortLabel("ultra"), "Ultra");
  assert.equal(effortLabel(""), "");
  assert.deepEqual(EFFORT_KEYS, ["effort", "reasoning_effort", "reasoning"]);
  assert.deepEqual(EFFORT_ORDER, ["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
});

test("optionByCategory finds the first option of a category, valueName falls back to the value", () => {
  assert.equal(optionByCategory(opusOptions, "mode"), mode);
  assert.equal(optionByCategory(opusOptions, "thought_level")?.id, "effort");
  assert.equal(optionByCategory(opusOptions, "nothing"), undefined);
  assert.equal(optionByCategory([select("a", "A", undefined, "x", ["x"])], "model"), undefined);
  const named: ConfigSelect = { id: "m", name: "M", currentValue: "a", values: [{ value: "a", name: "Alpha" }] };
  assert.equal(valueName(named, "a"), "Alpha");
  assert.equal(valueName(named, "b"), "b");
});

test("parameterized mode: claude-opus-5-5 has editable effort in EFFORT_ORDER, Fast and the context extra", () => {
  const controls = modelControls(opusOptions);
  assert.deepEqual(controls.effort, {
    optionId: "effort",
    name: "Effort",
    current: "medium",
    currentLabel: "Medium",
    editable: true,
    choices: [
      { level: "low", label: "Low", optionId: "effort", value: "low" },
      { level: "medium", label: "Medium", optionId: "effort", value: "medium" },
      { level: "high", label: "High", optionId: "effort", value: "high" },
      { level: "xhigh", label: "Extra high", optionId: "effort", value: "xhigh" },
      { level: "max", label: "Max", optionId: "effort", value: "max" },
    ],
  });
  assert.deepEqual(controls.fast, { optionId: "fast", current: false, on: { optionId: "fast", value: "true" }, off: { optionId: "fast", value: "false" } });
  assert.deepEqual(controls.extras, [context("300k", ["300k", "1m"])]);
});

test("parameterized mode: gpt-5.6-sol puts the none level first", () => {
  const options = [
    model("gpt-5.6-sol"),
    mode,
    context("272k", ["272k", "1m"]),
    select("reasoning", "Reasoning", "thought_level", "none", ["max", "medium", "none", "xhigh", "low", "high"]),
    fast("true"),
  ];
  const controls = modelControls(options);
  assert.deepEqual(levels(options), ["none", "low", "medium", "high", "xhigh", "max"]);
  assert.equal(controls.effort?.optionId, "reasoning");
  assert.equal(controls.effort?.name, "Reasoning");
  assert.equal(controls.effort?.currentLabel, "None");
  assert.equal(controls.effort?.choices[0]?.label, "None");
  assert.equal(controls.fast?.current, true);
  assert.deepEqual(controls.extras.map((option) => option.id), ["context"]);
});

test("parameterized mode: grok-4.7 uses reasoning_effort and has four levels", () => {
  const options = [
    model("grok-4.7"),
    mode,
    context("256k", ["256k", "500k"]),
    select("reasoning_effort", "Reasoning effort", "thought_level", "high", ["low", "medium", "high", "xhigh"]),
    fast("false"),
  ];
  const controls = modelControls(options);
  assert.equal(controls.effort?.optionId, "reasoning_effort");
  assert.equal(controls.effort?.current, "high");
  assert.deepEqual(levels(options), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(controls.effort?.choices.map((choice) => choice.optionId), Array(4).fill("reasoning_effort"));
  assert.equal(controls.effort?.editable, true);
});

test("parameterized mode: the effort option is found by category, not by id", () => {
  const options = [model("x"), mode, select("brainpower", "Brain power", "thought_level", "low", ["low", "high"])];
  assert.equal(modelControls(options).effort?.optionId, "brainpower");
  const wrongCategory = [model("x"), mode, select("effort", "Effort", "model_config", "low", ["low", "high"])];
  assert.equal(modelControls(wrongCategory).effort, undefined);
  assert.deepEqual(modelControls(wrongCategory).extras.map((option) => option.id), ["effort"]);
});

test("parameterized mode: with several thought_level options the first wins", () => {
  const options = [
    model("x"),
    select("effort", "Effort", "thought_level", "low", ["low", "high"]),
    select("reasoning", "Reasoning", "thought_level", "none", ["none", "max"]),
  ];
  assert.equal(modelControls(options).effort?.optionId, "effort");
});

test("parameterized mode: composer-2.5 has only the Fast switch", () => {
  const controls = modelControls([model("composer-2.5"), mode, fast("true")]);
  assert.equal(controls.effort, undefined);
  assert.deepEqual(controls.fast, { optionId: "fast", current: true, on: { optionId: "fast", value: "true" }, off: { optionId: "fast", value: "false" } });
  assert.deepEqual(controls.extras, []);
});

test("parameterized mode: gemini-3.1-pro has no controls", () => {
  assert.deepEqual(modelControls([model("gemini-3.1-pro"), mode]), { extras: [] });
});

test("parameterized mode: auto-smart has only the optimize_for extra", () => {
  const optimize = select("optimize_for", "Optimize for", "model_config", "balanced", ["intelligence", "balanced", "cost"]);
  const controls = modelControls([model("auto-smart"), mode, optimize]);
  assert.equal(controls.effort, undefined);
  assert.equal(controls.fast, undefined);
  assert.deepEqual(controls.extras, [optimize]);
});

test("parameterized mode: the Fast switch needs exactly the values true and false, in any order", () => {
  const withFast = (values: string[]) => modelControls([model("composer-2.5"), fast("true", values)]).fast;
  assert.deepEqual(withFast(["true", "false"])?.on, { optionId: "fast", value: "true" });
  assert.deepEqual(withFast(["false", "true"])?.off, { optionId: "fast", value: "false" });
  assert.equal(withFast(["true"]), undefined);
  assert.equal(withFast(["false"]), undefined);
  assert.equal(withFast(["true", "false", "maybe"]), undefined);
  assert.equal(withFast(["on", "off"]), undefined);
  assert.equal(withFast(["true", "true"]), undefined);
});

test("parameterized mode: the fast option is found by id, so a fast option of another id is an extra", () => {
  const controls = modelControls([model("x"), select("speed", "Speed", "model_config", "true", ["true", "false"])]);
  assert.equal(controls.fast, undefined);
  assert.deepEqual(controls.extras.map((option) => option.id), ["speed"]);
});

test("parameterized mode: extras keep their order and ignore other categories and options without one", () => {
  const first = context("300k", ["300k", "1m"]);
  const second = select("optimize_for", "Optimize for", "model_config", "balanced", ["cost", "balanced"]);
  const options = [
    model("x"),
    mode,
    first,
    select("effort", "Effort", "thought_level", "low", ["low", "high"]),
    select("unrelated", "Unrelated", "other", "a", ["a", "b"]),
    select("plain", "Plain", undefined, "a", ["a", "b"]),
    fast("false"),
    second,
  ];
  const controls = modelControls(options);
  assert.deepEqual(controls.extras, [first, second]);
  assert.equal(controls.effort?.optionId, "effort");
});

test("parameterized mode: one effort value is read-only, and an unknown level sorts last, alphabetically", () => {
  const single = modelControls([model("x"), select("effort", "Effort", "thought_level", "high", ["high"])]);
  assert.equal(single.effort?.editable, false);
  assert.equal(single.effort?.choices.length, 1);
  const options = [model("x"), select("effort", "Effort", "thought_level", "ultra", ["ultra", "max", "zeta", "none", "alpha", "low"])];
  assert.deepEqual(levels(options), ["none", "low", "max", "alpha", "ultra", "zeta"]);
  assert.equal(modelControls(options).effort?.currentLabel, "Ultra");
});

test("parameterized mode: an on/off thought option reads with its name", () => {
  const options = [model("x"), select("thinking", "Thinking", "thought_level", "on", ["off", "on"])];
  assert.equal(modelControls(options).effort?.currentLabel, "Thinking on");
});

test("options without a model option or without any model control give empty controls", () => {
  assert.deepEqual(modelControls([]), { extras: [] });
  assert.deepEqual(modelControls([mode]), { extras: [] });
});

const opus = (effort: string, extra = "context=300k", fastValue = "false") => `claude-opus-5-5[${extra},effort=${effort},fast=${fastValue}]`;
const variants = (current: string, values: string[]) => [select("model", "Model", "model", current, values), mode];

test("variants mode, today's list: one value per model gives a read-only effort", () => {
  for (const current of samples) {
    const controls = modelControls(variants(current, samples));
    assert.deepEqual(controls.extras, []);
    if (controls.effort) {
      assert.equal(controls.effort.editable, false, current);
      assert.equal(controls.effort.choices.length, 1, current);
    }
  }
  assert.deepEqual(modelControls(variants("claude-opus-5[thinking=true,context=300k,effort=high,fast=false]", samples)).effort, {
    optionId: "model",
    name: "Effort",
    current: "high",
    currentLabel: "High",
    editable: false,
    choices: [{ level: "high", label: "High", optionId: "model", value: "claude-opus-5[thinking=true,context=300k,effort=high,fast=false]" }],
  });
});

test("variants mode: the effort parameter is found under each of its three names", () => {
  assert.equal(modelControls(variants(samples[1] ?? "", samples)).effort?.current, "medium");
  assert.equal(modelControls(variants(samples[4] ?? "", samples)).effort?.current, "high");
  assert.equal(modelControls(variants(samples[5] ?? "", samples)).effort?.current, "medium");
  assert.equal(modelControls(variants(samples[6] ?? "", samples)).effort?.current, "medium");
  assert.equal(modelControls(variants("m[reasoning=low,reasoning_effort=high]", [])).effort?.optionId, "model");
});

test("variants mode: models without an effort parameter have none", () => {
  for (const current of ["composer-2.5[fast=true]", "gemini-3.1-pro[]", "auto-smart[optimize_for=balanced]", "claude-opus-4-5[thinking=true]", "plain"]) {
    assert.equal(modelControls(variants(current, samples)).effort, undefined, current);
  }
});

test("variants mode: a synthetic list with several levels gives editable choices with full model strings", () => {
  const values = [opus("xhigh"), opus("low"), opus("max"), "composer-2.5[fast=true]", opus("high"), opus("medium")];
  const effort = modelControls(variants(opus("medium"), values)).effort;
  assert.deepEqual(effort, {
    optionId: "model",
    name: "Effort",
    current: "medium",
    currentLabel: "Medium",
    editable: true,
    choices: [
      { level: "low", label: "Low", optionId: "model", value: opus("low") },
      { level: "medium", label: "Medium", optionId: "model", value: opus("medium") },
      { level: "high", label: "High", optionId: "model", value: opus("high") },
      { level: "xhigh", label: "Extra high", optionId: "model", value: opus("xhigh") },
      { level: "max", label: "Max", optionId: "model", value: opus("max") },
    ],
  });
});

test("variants mode: siblings with another base or another parameter are not choices", () => {
  const values = [
    opus("low"),
    opus("medium"),
    opus("high", "context=200k"),
    opus("max", "context=300k,thinking=true"),
    opus("xhigh", "context=300k", "true"),
    "claude-opus-5[context=300k,effort=max,fast=false]",
    "claude-opus-5-5-extra[context=300k,effort=max,fast=false]",
  ];
  assert.deepEqual(levels(variants(opus("medium"), values)), ["low", "medium"]);

  const thinking = "claude-opus-5[thinking=true,context=300k,effort=high,fast=false]";
  const thinkingValues = [
    thinking,
    "claude-opus-5[thinking=false,context=300k,effort=low,fast=false]",
    "claude-opus-5[thinking=true,context=300k,effort=max,fast=false]",
    "claude-opus-5[context=300k,effort=medium,fast=false]",
  ];
  assert.deepEqual(levels(variants(thinking, thinkingValues)), ["high", "max"]);

  const other = ["m[effort=low,fast=false]", "m[reasoning=high,fast=false]", "m[effort=high,reasoning=low,fast=false]"];
  assert.deepEqual(levels(variants("m[effort=medium,fast=false]", other)), ["low", "medium"]);
});

test("variants mode: a different parameter order still matches, and the choice keeps the list's own string", () => {
  const shuffled = "claude-opus-5-5[fast=false,effort=high,context=300k]";
  const effort = modelControls(variants(opus("low"), [opus("low"), shuffled])).effort;
  assert.deepEqual(effort?.choices, [
    { level: "low", label: "Low", optionId: "model", value: opus("low") },
    { level: "high", label: "High", optionId: "model", value: shuffled },
  ]);
  const twice = modelControls(variants(opus("high"), [opus("high"), "claude-opus-5-5[effort=high,context=300k,fast=false]"])).effort?.choices;
  assert.deepEqual(twice?.map((choice) => choice.value), [opus("high")]);
});

test("variants mode: the current value stays a choice when the list does not contain it", () => {
  const effort = modelControls(variants(opus("medium"), ["composer-2.5[fast=true]"])).effort;
  assert.equal(effort?.editable, false);
  assert.deepEqual(effort?.choices, [{ level: "medium", label: "Medium", optionId: "model", value: opus("medium") }]);
  assert.deepEqual(levels(variants(opus("medium"), [opus("low"), opus("high")])), ["low", "medium", "high"]);
});

test("variants mode: an unknown level sorts after the known ones, alphabetically", () => {
  const values = [opus("ultra"), opus("max"), opus("zeta"), opus("low"), opus("alpha")];
  assert.deepEqual(levels(variants(opus("ultra"), values)), ["low", "max", "alpha", "ultra", "zeta"]);
});

test("variants mode: the Fast switch needs both values in the list, with every other parameter equal", () => {
  const on = "composer-2.5[fast=true]";
  const off = "composer-2.5[fast=false]";
  assert.deepEqual(modelControls(variants(on, [on, off])).fast, { optionId: "model", current: true, on: { optionId: "model", value: on }, off: { optionId: "model", value: off } });
  assert.equal(modelControls(variants(off, [off, on])).fast?.current, false);
  assert.equal(modelControls(variants(on, [on])).fast, undefined);
  assert.equal(modelControls(variants(on, [on, "composer-2[fast=false]"])).fast, undefined);
  assert.equal(modelControls(variants("m[fast=maybe]", ["m[fast=maybe]", "m[fast=true]", "m[fast=false]"])).fast, undefined);

  const claudeOn = opus("medium", "context=300k", "true");
  const claudeOff = opus("medium");
  const values = [claudeOff, claudeOn, opus("high", "context=300k", "true"), opus("medium", "context=200k", "true"), "claude-opus-5-5[fast=true,effort=medium,context=300k]"];
  assert.equal(modelControls(variants(claudeOff, values)).fast?.on.value, claudeOn);
  assert.equal(modelControls(variants(claudeOn, values)).fast?.off.value, claudeOff);
  assert.equal(modelControls(variants(claudeOff, [claudeOff, opus("high", "context=300k", "true")])).fast, undefined);
});

test("variants mode: the effort choices keep the fast setting of the current model", () => {
  const values = [opus("low"), opus("low", "context=300k", "true"), opus("high"), opus("high", "context=300k", "true"), opus("max")];
  const slow = modelControls(variants(opus("high"), values));
  assert.deepEqual(slow.effort?.choices.map((choice) => choice.value), [opus("low"), opus("high"), opus("max")]);
  assert.equal(slow.fast?.on.value, opus("high", "context=300k", "true"));
  assert.equal(slow.fast?.off.value, opus("high"));
  const quick = modelControls(variants(opus("high", "context=300k", "true"), values));
  assert.deepEqual(quick.effort?.choices.map((choice) => choice.value), [opus("low", "context=300k", "true"), opus("high", "context=300k", "true")]);
});

test("the Fast flag is off, and with it off no model gets a Fast switch in either picker mode", () => {
  assert.equal(FAST_ENABLED, false);
  const parameterized = [model("composer-2.5"), mode, fast("true")];
  assert.equal(controlsFor(parameterized).fast, undefined);
  assert.equal(controlsFor(parameterized, false).fast, undefined);
  assert.ok(modelControls(parameterized).fast);
  const withEffort = controlsFor(opusOptions);
  assert.equal(withEffort.fast, undefined);
  assert.equal(withEffort.effort?.current, "medium");
  assert.deepEqual(withEffort.extras, [context("300k", ["300k", "1m"])]);
  const on = "composer-2.5[fast=true]";
  const off = "composer-2.5[fast=false]";
  assert.equal(controlsFor(variants(on, [on, off])).fast, undefined);
  assert.ok(modelControls(variants(on, [on, off])).fast);
  const values = [opus("low"), opus("low", "context=300k", "true"), opus("high"), opus("high", "context=300k", "true")];
  assert.deepEqual(controlsFor(variants(opus("high"), values)).effort?.choices.map((choice) => choice.value), [opus("low"), opus("high")]);
});

// The IDs of `agent --list-models` on the test account (2026-10-27, CLI 2026.10.22-27dcf5f): irregular, so a candidate is only usable when the CLI lists it.
const CLI_IDS = [
  "auto",
  "gpt-5.3-codex-low",
  "claude-opus-5-thinking-high",
  "gpt-5.6-sol-high",
  "cursor-grok-4.5-high",
  "gemini-3.7-flash-high",
  "claude-sonnet-5-thinking-high",
  "grok-4.7-low",
  "grok-4.7-high-fast",
  "composer-2.5",
  "composer-2.5-fast",
];

const thought = (id: string, currentValue: string, values: string[]): ConfigSelect[] => [select(id, "Effort", "thought_level", currentValue, values)];

test("executorSlug takes the model's saved level in the plain, cursor or thinking form, with -fast when the model has Fast on", () => {
  assert.equal(executorSlug("claude-opus-5", thought("effort", "high", ["low", "high"]), CLI_IDS), "claude-opus-5-thinking-high");
  assert.equal(executorSlug("claude-sonnet-5", thought("effort", "high", ["high"]), CLI_IDS), "claude-sonnet-5-thinking-high");
  assert.equal(executorSlug("grok-4.5", thought("reasoning_effort", "high", ["high"]), CLI_IDS), "cursor-grok-4.5-high");
  assert.equal(executorSlug("gemini-3.7-flash", thought("reasoning_effort", "high", ["high"]), CLI_IDS), "gemini-3.7-flash-high");
  // The level comes from the saved value only: the probe found the Task tool rejects every other level.
  assert.equal(executorSlug("grok-4.7", thought("reasoning_effort", "low", ["low", "high"]), CLI_IDS), "grok-4.7-low");
  // With Fast on, the saved ID carries -fast; without one in the list, the slower form.
  assert.equal(executorSlug("grok-4.7", [...thought("reasoning_effort", "high", ["high"]), fast("true")], CLI_IDS), "grok-4.7-high-fast");
  assert.equal(executorSlug("grok-4.7", [...thought("reasoning_effort", "high", ["high"]), fast("false")], CLI_IDS), undefined);
  assert.equal(executorSlug("grok-4.7", thought("reasoning_effort", "high", ["high"]), [...CLI_IDS, "grok-4.7-high"]), "grok-4.7-high");
  // No effort option, no ID: composer-2.5 has none, and the plain ID is not a level.
  assert.equal(executorSlug("composer-2.5", [], CLI_IDS), undefined);
  assert.equal(executorSlug("claude-opus-5", thought("effort", "xhigh", ["xhigh"]), []), undefined);
});

test("executorChoices keeps one ID for each model that has one, and leaves out the models that the Task tool cannot run", () => {
  const catalog = {
    "grok-4.7": [...thought("reasoning_effort", "high", ["low", "high"]), fast("true")],
    "grok-4.5": [...thought("reasoning_effort", "high", ["high"]), fast("false")],
    "composer-2.5": [],
    "auto-smart": [{ id: "optimize_for", name: "Optimize For", category: "model_config", currentValue: "balanced", values: [{ value: "balanced", name: "Balanced" }] }],
  };
  assert.deepEqual(executorChoices(catalog, CLI_IDS), { "grok-4.7": "grok-4.7-high-fast", "grok-4.5": "cursor-grok-4.5-high" });
  assert.deepEqual(executorChoices({}, CLI_IDS), {});
});

test("withSavedParameters puts the saved levels into a catalog that holds the defaults, so executorSlug builds the saved level's ID", () => {
  const catalog = { "grok-4.7": [...thought("reasoning_effort", "high", ["low", "high", "xhigh"]), fast("true")], "gemini-4": thought("reasoning_effort", "medium", ["medium"]) };
  const saved = { "grok-4.7": [{ id: "reasoning_effort", value: "xhigh" }, { id: "fast", value: "false" }, { id: "nope", value: "1" }] };
  const merged = withSavedParameters(catalog, saved);
  assert.equal(optionByCategory(merged["grok-4.7"]!, "thought_level")?.currentValue, "xhigh");
  assert.equal(merged["grok-4.7"]?.find((option) => option.id === "fast")?.currentValue, "false");
  assert.deepEqual(merged["gemini-4"], catalog["gemini-4"], "a model without saved parameters keeps its own");
  assert.equal(catalog["grok-4.7"]![0]!.currentValue, "high", "the catalog is not changed");
  assert.equal(executorSlug("grok-4.7", merged["grok-4.7"]!, ["grok-4.7-xhigh", "grok-4.7-high-fast"]), "grok-4.7-xhigh");
});

test("listedSlugs takes the words in backticks, whole, and nothing else", () => {
  assert.deepEqual([...listedSlugs("Allowed:\n- `grok-4.7-high-fast`\n- `gpt-5.6-sol-medium`\nnot `two words` and plain-text-slug")], ["grok-4.7-high-fast", "gpt-5.6-sol-medium"]);
  assert.equal(listedSlugs("no code here").size, 0);
  assert.equal(listedSlugs("").size, 0);
});
