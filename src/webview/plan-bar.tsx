import { useId, useState } from "react";
import { PlanCard } from "./cards";
import { Chevron } from "./cards-parts";
import { isBusy, type ChatState } from "./state";

/** The accepted plan above the composer while the agent works, closed by default, so the user can read it again while the thread scrolls on. */
export function PlanBar({ chat }: { chat: ChatState }) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const plan = chat.items.findLast((item) => item.kind === "plan");
  if (plan?.outcome !== "accepted" || !isBusy(chat.status)) return null;
  return (
    <section className="todos-bar plan-bar" data-open={open || undefined} aria-label="Plan">
      <div className="todos-head">
        <button type="button" className="todos-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <Chevron />
          <b>Plan</b>
          {plan.name && <span className="todos-current">{plan.name}</span>}
        </button>
      </div>
      <div className="todos-list">
        <div className="todos-clip" id={bodyId} inert={!open}>
          <PlanCard plan={plan} />
        </div>
      </div>
    </section>
  );
}
