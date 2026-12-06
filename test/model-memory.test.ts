import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCatalog, parseOptions, parseRemembered, rememberedFrom, templateWithRemembered, wantedFromRemembered } from "../src/model-memory";
import type { ConfigSelect } from "../src/protocol";

const option = (id: string, currentValue: string, values: string[], category?: string): ConfigSelect => ({ id, name: id, category, currentValue, values: values.map((value) => ({ value, name: value })) });
const mode = (value = "agent") => option("mode", value, ["agent", "plan", "ask"], "mode");
const model = (value = "fake-model") => option("model", value, ["fake-model", "composer-2.5"], "model");
const effort = (value = "medium") => option("effort", value, ["low", "medium", "high"], "thought_level");
const fast = (value = "false") => option("fast", value, ["false", "true"], "model_config");

test("the workspace state is read as a model with string parameters, and anything else is dropped", () => {
  assert.deepEqual(parseRemembered({ model: "composer-2.5", values: { fast: "true", broken: 3 } }), { model: "composer-2.5", values: { fast: "true" } });
  assert.deepEqual(parseRemembered({ model: "composer-2.5" }), { model: "composer-2.5", values: {} });
  assert.equal(parseRemembered(undefined), undefined);
  assert.equal(parseRemembered("composer-2.5"), undefined);
  assert.equal(parseRemembered({ model: "", values: {} }), undefined);
  assert.equal(parseRemembered({ model: 7 }), undefined);
});

test("a saved option list is read back whole, and an entry of the wrong shape is dropped", () => {
  const good = [mode("plan"), model(), effort()];
  assert.deepEqual(parseOptions(JSON.parse(JSON.stringify(good))), good);
  assert.deepEqual(parseOptions([...good, { id: "x", name: "x", currentValue: 3, values: [] }, { id: "y", name: "y", currentValue: "a", values: [{ value: 1 }] }, null]), good);
  assert.deepEqual(parseOptions("nope"), []);
  assert.deepEqual(parseOptions(undefined), []);
});

test("a saved model catalog is read back, and a model whose entry is not a list is dropped", () => {
  const good = { "fake-model": [effort(), fast()], "composer-2.5": [] };
  assert.deepEqual(parseCatalog(JSON.parse(JSON.stringify(good))), good);
  assert.deepEqual(parseCatalog({ ...good, broken: "x" }), good);
  assert.equal(parseCatalog([effort()]), undefined);
  assert.equal(parseCatalog({}), undefined);
  assert.equal(parseCatalog(undefined), undefined);
});

test("what a chat remembers is its model and parameters, never its mode", () => {
  assert.deepEqual(rememberedFrom([mode("plan"), model("fake-model"), effort("high"), fast("true")]), { model: "fake-model", values: { effort: "high", fast: "true" } });
  assert.deepEqual(rememberedFrom([mode(), model("composer-2.5")]), { model: "composer-2.5", values: {} });
  assert.equal(rememberedFrom([mode()]), undefined);
  assert.equal(rememberedFrom([]), undefined);
});

test("a remembered model becomes the options to restore, model first", () => {
  const wanted = wantedFromRemembered({ model: "composer-2.5", values: { fast: "true" } }, [mode(), model("fake-model"), effort(), fast()]);
  assert.deepEqual(wanted?.map(({ id, currentValue }) => `${id}=${currentValue}`), ["model=composer-2.5", "fast=true"]);
});

test("a model that the CLI does not list is not restored, so its parameters never reach another model", () => {
  assert.equal(wantedFromRemembered({ model: "gone-model", values: { effort: "high" } }, [mode(), model(), effort()]), undefined);
  assert.equal(wantedFromRemembered({ model: "fake-model", values: {} }, [mode()]), undefined);
});

test("a new chat shows the remembered model, and the parameters of another model are dropped", () => {
  const template = [mode(), model("fake-model"), effort("low"), fast("false")];
  assert.deepEqual(templateWithRemembered(template, { model: "composer-2.5", values: { fast: "true" } }), [mode(), model("composer-2.5")]);
  // The same model keeps its parameters, with the remembered values where the template lists them.
  assert.deepEqual(templateWithRemembered(template, { model: "fake-model", values: { effort: "high", fast: "bogus" } }), [mode(), model("fake-model"), effort("high"), fast("false")]);
  assert.equal(templateWithRemembered(template, undefined), template);
  assert.equal(templateWithRemembered(template, { model: "gone-model", values: {} }), template);
  assert.deepEqual(templateWithRemembered([], { model: "composer-2.5", values: {} }), []);
});
