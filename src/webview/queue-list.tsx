import type { Delivery, QueuedMessage } from "../protocol";
import { shellCommand } from "./cards-logic";
import { Icon, Spinner } from "./icons";
import type { Item } from "./state";

/** The shell commands that the agent left running in the background, above the input box, so the user knows they still run. */
export function BackgroundList({ items, onStop }: { items: Item[]; onStop: (id: string) => void }) {
  const shells = items.flatMap((item) => (item.kind === "tool" && item.tool.background === "running" ? [{ id: item.id, ...shellCommand(item.tool) }] : []));
  if (!shells.length) return null;
  return (
    <ul className="queued" aria-label="Commands running in the background">
      {shells.map((shell) => (
        <li key={shell.id} className="queued-row">
          <span className="queued-tag" data-delivery="background">
            <Spinner size={9} /> Background
          </span>
          <span className="queued-text" title={shell.full}>
            {shell.line}
          </span>
          <button type="button" className="icon-btn queued-x" title="Stop" aria-label={`Stop ${shell.line}`} onClick={() => onStop(shell.id)}>
            <Icon name="stop" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}

const TAGS: Record<Delivery, string> = { steer: "Steering", interrupt: "Interrupting", queue: "Queued" };

/** The messages that wait for the end of the running turn, above the input box. A message that steers or interrupts is only here until the agent has stopped. */
export function QueueList({ items, onRemove, onPromote }: { items: QueuedMessage[]; onRemove: (id: number) => void; onPromote: (id: number, delivery: Delivery) => void }) {
  if (!items.length) return null;
  return (
    <ul className="queued" aria-label="Messages waiting for the agent">
      {items.map((item) => (
        <li key={item.id} className="queued-row">
          <span className="queued-tag" data-delivery={item.delivery}>
            {TAGS[item.delivery]}
          </span>
          <span className="queued-text" title={item.text}>
            {item.text.replace(/\s+/g, " ").trim() || "Attachments"}
          </span>
          {item.delivery !== "interrupt" && (
            <button type="button" className="queued-promote" onClick={() => onPromote(item.id, item.delivery === "queue" ? "steer" : "interrupt")}>
              {item.delivery === "queue" ? "Steer" : "Interrupt"}
            </button>
          )}
          <button type="button" className="icon-btn queued-x" title="Remove" aria-label="Remove from the queue" onClick={() => onRemove(item.id)}>
            <Icon name="x" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}
