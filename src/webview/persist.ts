import { clearDrafts, exportDrafts, importDrafts, watchDrafts } from "./composer-lib";
import { RECENT_TTL, remember, restore, snapshot, type RecentMap } from "./persist-lib";
import { initialState, type AppState, type Item } from "./state";
import { loadSaved, post, save } from "./vscode";

/** At most one save per second while something changes. A reload can lose the last second. */
const DELAY = 1000;

let latest: AppState | undefined;
let recent: RecentMap = {};
const sent = new Map<string, string>();
let timer = 0;

/** The state that the last save left, with its drafts loaded into the input boxes. Any failure gives the empty state. */
export function restoreState(): AppState {
  try {
    const restored = restore(loadSaved());
    if (restored) {
      importDrafts(restored.drafts);
      recent = restored.recent;
      return { ...initialState, instance: restored.instance, byId: restored.byId, record: restored.record };
    }
  } catch {
    clearDrafts();
  }
  return initialState;
}

/** Saves `state` soon. Without an argument, it saves the last state again, with the drafts as they are then. */
export function persist(state?: AppState): void {
  let urgent = false;
  if (state) {
    if (latest) {
      urgent = state.chats.some(({ id }) => {
        const prev = latest?.byId[id];
        const next = state.byId[id];
        return !!next?.items.length && next.seeded === undefined && ((prev && prev.status !== "idle" && next.status === "idle") || next.swapped !== prev?.swapped);
      });
    }
    latest = state;
    recent = remember(recent, state, Date.now());
  }
  if (!latest) return;
  if (urgent) return flush();
  if (timer) return;
  timer = window.setTimeout(flush, DELAY);
}

export function flush(): void {
  window.clearTimeout(timer);
  timer = 0;
  if (!latest) return;
  try {
    const saved = snapshot(latest, exportDrafts(), recent);
    if (saved) save(saved);
  } catch {
    // A save that fails must not break the panel.
  }
  if (!latest.instance) return;
  for (const { id, sessionId } of latest.chats) {
    const entry = sessionId ? recent[sessionId] : undefined;
    if (!sessionId || !entry?.items.length || latest.byId[id]?.seeded !== undefined) continue;
    try {
      const key = JSON.stringify(entry.items);
      if (sent.get(sessionId) === key) continue;
      sent.set(sessionId, key);
      post({ type: "keep-recent", sessionId, items: entry.items });
    } catch {
      // A sync that fails must not break the panel.
    }
  }
}

/** The kept newest items of a chat that left the panel less than `RECENT_TTL` ago. */
export function recentItems(sessionId: string): Item[] | undefined {
  const entry = recent[sessionId];
  return entry && Date.now() - entry.at < RECENT_TTL ? entry.items : undefined;
}

/** Starts the saves that drafts and a hidden panel need. Returns the stop function. */
export function watchPersistence(): () => void {
  const onHide = () => {
    if (document.visibilityState === "hidden") flush();
  };
  watchDrafts(() => persist());
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", flush);
  return () => {
    watchDrafts(undefined);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", flush);
    window.clearTimeout(timer);
    timer = 0;
  };
}
