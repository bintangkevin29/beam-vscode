import type { ToExtension } from "../protocol";

/** `getState` and `setState` are missing in the stubs of the preview scenarios. */
declare function acquireVsCodeApi(): { postMessage(message: ToExtension): void; getState?(): unknown; setState?(state: unknown): void };

const api = acquireVsCodeApi();

/** An editor tab shows one chat and has no tab strip. */
export const inEditor = document.body.dataset.beamSurface === "editor";
/** A standalone Prism editor tab: shows one review with no chat behind it. */
export const inPrism = document.body.dataset.beamSurface === "prism";
/** The view of the activity bar button: beam's home, with no chat of its own. */
export const inHome = document.body.dataset.beamSurface === "home";

export function post(message: ToExtension): void {
  api.postMessage(message);
}

export function loadSaved(): unknown {
  return api.getState?.();
}

export function save(state: unknown): void {
  api.setState?.(state);
}
