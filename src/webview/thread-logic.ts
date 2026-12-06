import type { ChatStatus } from "../protocol";
import type { Item, Turn } from "./state";

/** `think`: the newest turn has no agent row yet, so the breathing logo shows. `working`: the newest row is not streaming text, so a quiet line shows. */
export type Indicator = "think" | "working" | null;

/** What the end of the thread shows while the chat is busy. `last` is the chat's last item. */
export function indicator(status: ChatStatus, turns: Turn[], last: Item | undefined): Indicator {
  if (status === "idle") return null;
  const newest = turns.at(-1);
  if (!newest || newest.rows.length === 0) return "think";
  // A replay streams nothing, so the line tells that the chat is still loading.
  if (status === "loading") return "working";
  // Streaming text and live activity groups show their own status, so no quiet line below them.
  if (last?.kind === "assistant" || last?.kind === "thought" || last?.kind === "tool" || last?.kind === "subagent") return null;
  // A pending permission request waits for the user, not for the agent.
  if (last?.kind === "permission" && !last.resolved) return null;
  if (last?.kind === "question" && !last.outcome) return null;
  if (last?.kind === "plan" && !last.outcome) return null;
  return "working";
}

/** The assistant text of a turn, for the Copy button. */
export function turnText(turn: Turn): string {
  return turn.rows
    .flatMap((row) => (row.kind === "item" && row.item.kind === "assistant" ? [row.item.text.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
}

/** The time in milliseconds in which the thread covers about two thirds of the way to its bottom. */
const FOLLOW_TIME = 90;

/** Whether the thread moves to its new bottom with a glide or jumps. It glides whenever the content grew, also for one more chunk of streaming text: the glide follows the live bottom, so the next chunk only moves its target. It jumps at the first update, during a replay and under reduced motion. `previous` is the scroll height after the last update, null at the first one. */
export function shouldGlide({ previous, height, loading, reduced }: { previous: number | null; height: number; loading: boolean; reduced: boolean }): boolean {
  return previous !== null && !loading && !reduced && height > previous;
}

export type FollowAction = "stay" | "jump" | "glide";

/** What an auto-following thread does after a render. Stays put when height did not grow (unless a new user message arrived), so re-renders from usage polls or scroll-button toggles never yank scroll position. */
export function followAction({ previous, height, loading, reduced, newUser }: { previous: number | null; height: number; loading: boolean; reduced: boolean; newUser: boolean }): FollowAction {
  if (previous === null) return "jump";
  if (height <= previous) return newUser ? "jump" : "stay";
  return shouldGlide({ previous, height, loading, reduced }) ? "glide" : "jump";
}

/** The scroll position one frame later, `elapsed` milliseconds after the last one: it closes a share of the way to `target` that does not depend on the frame rate. Within half a pixel it arrives. */
export function glideStep(current: number, target: number, elapsed: number): number {
  const rest = target - current;
  if (Math.abs(rest) < 0.5) return target;
  return current + rest * (1 - Math.exp(-Math.max(0, elapsed) / FOLLOW_TIME));
}
