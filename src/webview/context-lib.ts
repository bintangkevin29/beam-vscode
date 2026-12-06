import type { ContextCategory, ContextUsage } from "../protocol";

/** From this share of the window on, the ring turns amber. */
export const HIGH = 0.8;
/** From this share on, it turns red. */
export const FULL = 0.95;

/** The order of the rows: what the CLI adds to every request first, then the conversation. A category that the CLI adds later goes before the conversation. */
const ORDER = ["system_prompt", "tools", "rules", "skills", "mcp", "subagents", "summarized_conversation", "conversation"];

/** 842, 9.4k, 90.2k, 471k, 1M, 1.2M. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.max(0, Math.round(tokens)));
  const trim = (value: number, digits: number) => value.toFixed(digits).replace(/\.0+$/, "");
  if (tokens < 100_000) return `${trim(tokens / 1000, 1)}k`;
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  return `${trim(tokens / 1_000_000, 1)}M`;
}

/** 0 to 1. A window that is overfull counts as full. */
export function fillOf(used: number, max: number): number {
  if (max <= 0) return 0;
  return Math.min(1, Math.max(0, used / max));
}

/** `<1%`, `4.2%`, `38%`. */
export function percentLabel(tokens: number, max: number): string {
  if (max <= 0 || tokens <= 0) return "0%";
  const percent = (Math.min(tokens, max) / max) * 100;
  if (percent < 1) return "<1%";
  if (percent < 10) return `${percent.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(percent)}%`;
}

export type Level = "ok" | "high" | "full";

export function levelOf(used: number, max: number): Level {
  const fill = fillOf(used, max);
  return fill >= FULL ? "full" : fill >= HIGH ? "high" : "ok";
}

export function usageTitle(usage: ContextUsage): string {
  return `${percentLabel(usage.used, usage.max)} of the context window used (${formatTokens(usage.used)} of ${formatTokens(usage.max)} tokens)`;
}

/** The categories in display order, largest share kept as the CLI reported it. Empty categories are dropped. */
export function sortedCategories(categories: ContextCategory[]): ContextCategory[] {
  const rank = (id: string) => {
    const at = ORDER.indexOf(id);
    return at === -1 ? ORDER.length - 1.5 : at;
  };
  return categories
    .filter((category) => category.tokens > 0)
    .map((category, index) => ({ category, index }))
    .sort((a, b) => rank(a.category.id) - rank(b.category.id) || a.index - b.index)
    .map(({ category }) => category);
}

export interface Slice {
  id: string;
  label: string;
  tokens: number;
  /** Share of the window, 0 to 100, for the stacked bar. The widths add up to the used share. */
  width: number;
  /** Share of the used context. A window of 1M tokens would show every row as `<1%` against the window, which does not tell what contributes. */
  percent: string;
}

/** The stacked bar: one slice for each category. */
export function slices(usage: ContextUsage): Slice[] {
  const total = Math.max(usage.max, usage.used);
  return sortedCategories(usage.categories).map(({ id, label, tokens }) => ({ id, label, tokens, width: (tokens / total) * 100, percent: percentLabel(tokens, usage.used) }));
}

/** What the window has left, never negative. */
export function freeTokens(usage: ContextUsage): number {
  return Math.max(0, usage.max - usage.used);
}
