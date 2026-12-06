import { isModelOption } from "./chats";
import type { ConfigSelect, ModelCatalog } from "./protocol";

/** The key in the workspace state. */
export const MODEL_MEMORY_KEY = "beam.lastModel";

/** The key of the last option list that a session returned, so a new window shows the pickers before its session exists. */
export const OPTIONS_KEY = "beam.lastOptions";

/** The key of the last model catalog (`cursor/list_available_models`), so the effort flyout works before the run's first fetch. */
export const CATALOG_KEY = "beam.modelCatalog";

/** Reads the saved catalog. A model whose entry is not an array is dropped, and so is each option of the wrong shape. */
export function parseCatalog(raw: unknown): ModelCatalog | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>).filter(([, options]) => Array.isArray(options));
  return entries.length ? Object.fromEntries(entries.map(([model, options]) => [model, parseOptions(options)])) : undefined;
}

/** What the pickers show in a workspace that has no saved list: the modes that ACP has (fixed) and a model row that the first session fills. */
export const FALLBACK_OPTIONS: ConfigSelect[] = [
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    currentValue: "agent",
    values: [
      { value: "agent", name: "Agent" },
      { value: "plan", name: "Plan" },
      { value: "ask", name: "Ask" },
    ],
  },
  { id: "model", name: "Model", category: "model", currentValue: "", values: [] },
];

/** Reads the saved option list. An entry of the wrong shape is dropped. */
export function parseOptions(raw: unknown): ConfigSelect[] {
  if (!Array.isArray(raw)) return [];
  const text = (value: unknown) => typeof value === "string";
  return raw.filter(
    (option): option is ConfigSelect =>
      text(option?.id) && text(option.name) && text(option.currentValue) && Array.isArray(option.values) && option.values.every((entry: { value?: unknown; name?: unknown }) => text(entry?.value) && text(entry.name)),
  );
}

/** The model that the user chose last in a workspace, and its parameters (effort, fast, context, ...) by option ID. */
export interface RememberedModel {
  model: string;
  values: Record<string, string>;
}

/** Reads what the workspace state returned. Anything that is not a model with string values is dropped. */
export function parseRemembered(raw: unknown): RememberedModel | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { model, values } = raw as { model?: unknown; values?: unknown };
  if (typeof model !== "string" || !model) return undefined;
  const entries = values && typeof values === "object" ? Object.entries(values as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string") : [];
  return { model, values: Object.fromEntries(entries) };
}

/** The model of a chat's options with its parameters. The mode belongs to the chat and is not remembered. */
export function rememberedFrom(options: ConfigSelect[]): RememberedModel | undefined {
  const model = options.find((option) => option.id === "model");
  if (!model?.currentValue) return undefined;
  const values = options.filter((option) => option.id !== "model" && isModelOption(option)).map((option) => [option.id, option.currentValue] as const);
  return { model: model.currentValue, values: Object.fromEntries(values) };
}

/**
 * The options that `restoreOptions` should bring a new session to: the model first, then its parameters.
 * `undefined` when the CLI does not list the model (the list depends on the account), so the session keeps the model that it started with.
 * A parameter that the new model does not list is skipped later by `restoreOptions`.
 */
export function wantedFromRemembered(remembered: RememberedModel, fresh: ConfigSelect[]): ConfigSelect[] | undefined {
  const model = fresh.find((option) => option.id === "model");
  if (!model?.values.some((value) => value.value === remembered.model)) return undefined;
  const parameters = Object.entries(remembered.values).map(([id, currentValue]): ConfigSelect => ({ id, name: id, currentValue, values: [] }));
  return [{ ...model, currentValue: remembered.model }, ...parameters];
}

/**
 * What a new chat shows before its own session answers: the template of the newest answer, with the remembered model.
 * The parameters of another model are dropped, because they would not fit the remembered one.
 */
export function templateWithRemembered(template: ConfigSelect[], remembered: RememberedModel | undefined): ConfigSelect[] {
  const model = template.find((option) => option.id === "model");
  if (!remembered || !model?.values.some((value) => value.value === remembered.model)) return template;
  const same = model.currentValue === remembered.model;
  return template
    .filter((option) => same || !isModelOption(option) || option.id === "model")
    .map((option) => {
      if (option.id === "model") return { ...option, currentValue: remembered.model };
      const value = remembered.values[option.id];
      return same && value !== undefined && option.values.some((entry) => entry.value === value) ? { ...option, currentValue: value } : option;
    });
}
