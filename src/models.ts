import type { ConfigSelect, ExecutorCatalog, ModelCatalog } from "./protocol";

export interface ModelParam {
  key: string;
  value: string;
}

export interface ParsedModel {
  base: string;
  params: ModelParam[];
  /** Set only when the value was written `base[]`, so that `formatModel` can restore it. */
  emptyBrackets?: true;
}

/** Fast is switched off for now (decided 2026-10-26): `modelControls` leaves it out, so the panel shows no Fast knob and no "· fast" hint. Set to `true` to bring it back. */
export const FAST_ENABLED = false;

export const EFFORT_KEYS = ["effort", "reasoning_effort", "reasoning"] as const;
export const EFFORT_ORDER: readonly string[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const EFFORT_LABELS: Record<string, string> = { xhigh: "Extra high" };

export interface EffortChoice {
  level: string;
  label: string;
  /** Post `{ type: "set-option", id: optionId, value }` to select this level. */
  optionId: string;
  value: string;
}

export interface ModelControls {
  /** The effort level. Present when the model has one. `editable` is true when there are two or more choices. */
  effort?: { optionId: string; name: string; current: string; currentLabel: string; choices: EffortChoice[]; editable: boolean };
  /** The Fast switch. Present when the model can be set both ways. */
  fast?: { optionId: string; current: boolean; on: { optionId: string; value: string }; off: { optionId: string; value: string } };
  /** The other model parameters (context size, optimize_for, ...): the `model_config` options except `fast`, as they came. */
  extras: ConfigSelect[];
}

export function modelBase(value: string): string {
  const open = value.indexOf("[");
  return open < 0 ? value : value.slice(0, open);
}

export function parseModel(value: string): ParsedModel {
  const open = value.indexOf("[");
  if (open < 0) return { base: value, params: [] };
  const close = value.lastIndexOf("]");
  const params = value
    .slice(open + 1, close > open ? close : undefined)
    .split(",")
    .filter((entry) => entry !== "")
    .map((entry): ModelParam => {
      const eq = entry.indexOf("=");
      return eq < 0 ? { key: entry, value: "" } : { key: entry.slice(0, eq), value: entry.slice(eq + 1) };
    });
  const model: ParsedModel = { base: value.slice(0, open), params };
  if (params.length === 0) model.emptyBrackets = true;
  return model;
}

export function formatModel(model: ParsedModel): string {
  if (model.params.length === 0) return model.emptyBrackets ? `${model.base}[]` : model.base;
  return `${model.base}[${model.params.map((param) => `${param.key}=${param.value}`).join(",")}]`;
}

export function effortLabel(level: string): string {
  return EFFORT_LABELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1);
}

export function optionByCategory(options: ConfigSelect[], category: string): ConfigSelect | undefined {
  return options.find((option) => option.category === category);
}

export function valueName(option: ConfigSelect, value: string): string {
  return option.values.find((entry) => entry.value === value)?.name ?? value;
}

const paramValue = (params: ModelParam[], key: string) => params.find((param) => param.key === key)?.value;
const withoutParam = (params: ModelParam[], key: string) => params.filter((param) => param.key !== key);

function sameParams(a: ModelParam[], b: ModelParam[]): boolean {
  const left = a.map((param) => `${param.key}=${param.value}`).sort();
  const right = b.map((param) => `${param.key}=${param.value}`).sort();
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function effortRank(level: string): number {
  const index = EFFORT_ORDER.indexOf(level);
  return index < 0 ? EFFORT_ORDER.length : index;
}

function compareEffort(a: string, b: string): number {
  return effortRank(a) - effortRank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function effortControl(optionId: string, name: string, current: string, choices: EffortChoice[]): NonNullable<ModelControls["effort"]> {
  const sorted = [...choices].sort((a, b) => compareEffort(a.level, b.level));
  // A switch such as Opus 5's thinking reads "On" alone, so it gets the option's name.
  const currentLabel = /^(on|off)$/i.test(current) ? `${name} ${current.toLowerCase()}` : effortLabel(current);
  return { optionId, name, current, currentLabel, choices: sorted, editable: sorted.length >= 2 };
}

/** Variants mode: the model option lists full `base[param=value,...]` strings, so the controls come from sibling strings. */
function variantControls(current: string, values: string[], fastEnabled: boolean): Pick<ModelControls, "effort" | "fast"> {
  const model = parseModel(current);
  const controls: Pick<ModelControls, "effort" | "fast"> = {};

  const effortKey = EFFORT_KEYS.find((key) => paramValue(model.params, key) !== undefined);
  if (effortKey !== undefined) {
    const level = paramValue(model.params, effortKey) ?? "";
    const rest = withoutParam(model.params, effortKey);
    const byLevel = new Map<string, string>([[level, current]]);
    for (const value of values) {
      const other = parseModel(value);
      const otherLevel = paramValue(other.params, effortKey);
      if (other.base !== model.base || otherLevel === undefined || byLevel.has(otherLevel)) continue;
      if (sameParams(withoutParam(other.params, effortKey), rest)) byLevel.set(otherLevel, value);
    }
    const choices = [...byLevel].map(([choiceLevel, value]): EffortChoice => ({ level: choiceLevel, label: effortLabel(choiceLevel), optionId: "model", value }));
    controls.effort = effortControl("model", "Effort", level, choices);
  }

  const fast = paramValue(model.params, "fast");
  if (fastEnabled && (fast === "true" || fast === "false")) {
    const rest = withoutParam(model.params, "fast");
    let on: string | undefined;
    let off: string | undefined;
    for (const value of values) {
      const other = parseModel(value);
      const state = paramValue(other.params, "fast");
      if (other.base !== model.base || (state !== "true" && state !== "false")) continue;
      if (!sameParams(withoutParam(other.params, "fast"), rest)) continue;
      if (state === "true" && (on === undefined || value === current)) on = value;
      if (state === "false" && (off === undefined || value === current)) off = value;
    }
    if (on !== undefined && off !== undefined) {
      controls.fast = { optionId: "model", current: fast === "true", on: { optionId: "model", value: on }, off: { optionId: "model", value: off } };
    }
  }

  return controls;
}

export function modelControls(options: ConfigSelect[], fastEnabled = FAST_ENABLED): ModelControls {
  const extras = options.filter((option) => option.category === "model_config" && option.id !== "fast");
  const thought = optionByCategory(options, "thought_level");
  const fastOption = options.find((option) => option.id === "fast");

  if (thought === undefined && fastOption === undefined) {
    const model = optionByCategory(options, "model") ?? options.find((option) => option.id === "model");
    return { ...(model ? variantControls(model.currentValue, model.values.map((entry) => entry.value), fastEnabled) : {}), extras };
  }

  const controls: ModelControls = { extras };
  if (thought !== undefined) {
    const choices = thought.values.map((entry): EffortChoice => ({ level: entry.value, label: effortLabel(entry.value), optionId: thought.id, value: entry.value }));
    controls.effort = effortControl(thought.id, thought.name, thought.currentValue, choices);
  }
  if (fastEnabled && fastOption !== undefined) {
    const states = fastOption.values.map((entry) => entry.value);
    if (states.length === 2 && states.includes("true") && states.includes("false")) {
      controls.fast = {
        optionId: fastOption.id,
        current: fastOption.currentValue === "true",
        on: { optionId: fastOption.id, value: "true" },
        off: { optionId: fastOption.id, value: "false" },
      };
    }
  }
  return controls;
}

/**
 * The one legacy model ID that the Task tool accepts for a model, or `undefined` when the CLI lists none.
 * The probe of 2026-10-27 found the tool takes a model only at the parameters the CLI saved for it, as one ID (`grok-4.7-high-fast`): a plain name and every other level or fast setting fail with "Invalid model selection". So a subagent cannot be given another effort than the model's saved one; the IDs are irregular, so each candidate is checked against the CLI's own list.
 */
export function executorSlug(model: string, options: ConfigSelect[], ids: readonly string[]): string | undefined {
  const effort = optionByCategory(options, "thought_level")?.currentValue;
  if (!effort) return undefined;
  const fast = options.find((option) => option.id === "fast")?.currentValue === "true";
  const forms = [`${model}-${effort}`, `cursor-${model}-${effort}`, `${model}-thinking-${effort}`];
  return forms.flatMap((form) => (fast ? [`${form}-fast`, form] : [form])).find((id) => ids.includes(id));
}

/** The words in backticks in `text`: the slugs of a reply to `PLAN_MODELS_NOTE` (and any other code words, which `executorChoices` entries never match). */
export function listedSlugs(text: string): Set<string> {
  return new Set([...text.matchAll(/`([^`\s]+)`/g)].map((found) => found[1]!));
}

/** `cursor/list_available_models` reports every model at its default parameters, but the Task tool takes the parameters that `cli-config.json` saved (`modelParameters`). This puts the saved values into the catalog's options. */
export function withSavedParameters(catalog: ModelCatalog, saved: Record<string, Array<{ id: string; value: string }>>): ModelCatalog {
  return Object.fromEntries(
    Object.entries(catalog).map(([model, options]) => [
      model,
      options.map((option) => {
        const value = saved[model]?.find((entry) => entry.id === option.id)?.value;
        return value === undefined ? option : { ...option, currentValue: value };
      }),
    ]),
  );
}

/** The legacy model ID that each model can be given as a subagent, by the model's value. A model without one is left out: the Task tool accepts no other. */
export function executorChoices(catalog: ModelCatalog, ids: readonly string[]): ExecutorCatalog {
  const executors: ExecutorCatalog = {};
  for (const [model, options] of Object.entries(catalog)) {
    const slug = executorSlug(model, options, ids);
    if (slug) executors[model] = slug;
  }
  return executors;
}
