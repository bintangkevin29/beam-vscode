import { useId, useState } from "react";
import type { TodoItem } from "../protocol";
import { Chevron } from "./cards-parts";
import { Icon, Spinner } from "./icons";
import { InlineCode } from "./markdown";
import { TODOS_NUDGE, todoProgress } from "./todos-lib";
import { useChatId } from "./util";
import { post } from "./vscode";

/** The agent's live to-do list, above the composer. The head line always shows the progress and the current item; the list opens on a click. The × hides the list until it changes. `stale`: the agent stopped with open items, so the head line offers a button that asks it to update the list. */
export function TodosBar({ todos, stale }: { todos: TodoItem[] | undefined; stale: boolean }) {
  const chatId = useChatId();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  if (!todos?.length) return null;
  const signature = `${chatId}:${todos.map((todo) => `${todo.id}=${todo.status}`).join(",")}`;
  if (dismissed === signature) return null;
  const { done, total, current } = todoProgress(todos);
  return (
    <section className="todos-bar" data-open={open || undefined} data-done={done === total || undefined} aria-label="To-do list">
      <div className="todos-head">
        <button type="button" className="todos-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          <Chevron />
          <b>
            To-dos {done}/{total}
          </b>
          {current && (
            <span className="todos-current">
              <InlineCode text={current.content} />
            </span>
          )}
        </button>
        {stale && (
          <button type="button" className="btn small" title="The agent stopped with open items. Ask it to update the list." onClick={() => post({ type: "prompt", chatId, text: TODOS_NUDGE, attachments: [] })}>
            Ask to update
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Dismiss" title="Hide this list until it changes" onClick={() => setDismissed(signature)}>
          <Icon name="x" size={13} />
        </button>
      </div>
      <div className="todos-list">
        <div className="todos-clip" id={listId} inert={!open}>
          <ol className="plan-steps todos-steps">
            {todos.map((todo, index) => (
              <li key={todo.id} data-status={todo.status}>
                <span className="step-mark">{todo.status === "in_progress" ? <Spinner size={10} /> : todo.status === "completed" ? <Icon name="check" size={11} /> : index + 1}</span>
                <span className="step-text">
                  <InlineCode text={todo.content} />
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
