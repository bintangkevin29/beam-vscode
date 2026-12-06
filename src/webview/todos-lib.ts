import type { TodoItem } from "../protocol";

/** `cursor/update_todos`: `merge` updates the items with the same `id` in place and appends the new ones; without it the list is replaced. */
export function mergeTodos(current: TodoItem[] | undefined, incoming: TodoItem[], merge: boolean): TodoItem[] {
  if (!merge || !current) return incoming;
  const next = [...current];
  for (const todo of incoming) {
    const index = next.findIndex((known) => known.id === todo.id);
    if (index === -1) next.push(todo);
    else next[index] = todo;
  }
  return next;
}

/** The prompt of the bar's "Ask to update" button. */
export const TODOS_NUDGE = "Your to-do list still shows open items. Call TodoWrite now with merge=true and mark each item that is done as completed. Do not start new work.";

/** The agent stopped and left items open. A plan's list starts all pending by design, so Plan mode is left out. The agent's own list is the only one that the bar can show, so a forgotten update is visible here. */
export function staleTodos(todos: TodoItem[] | undefined, idle: boolean, mode: string | undefined): boolean {
  return idle && mode !== "plan" && !!todos?.some((todo) => todo.status === "pending" || todo.status === "in_progress");
}

export interface TodoProgress {
  done: number;
  total: number;
  /** The item that the head line shows: the first one in progress, else the first one that is not done, else none (all done). */
  current: TodoItem | undefined;
}

export function todoProgress(todos: TodoItem[]): TodoProgress {
  const finished = (todo: TodoItem) => todo.status === "completed" || todo.status === "cancelled";
  return {
    done: todos.filter((todo) => todo.status === "completed").length,
    total: todos.length,
    current: todos.find((todo) => todo.status === "in_progress") ?? todos.find((todo) => !finished(todo)),
  };
}
