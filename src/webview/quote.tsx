import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { QuoteSource } from "../protocol";
import { isMacPlatform } from "./composer-lib";
import { Icon } from "./icons";

/** The window event that hands a quote from the thread to the composer. */
export const QUOTE_EVENT = "beam-quote";

export interface Quote {
  text: string;
  from: QuoteSource;
}

const BUTTON_WIDTH = 132;
const isMac = isMacPlatform(navigator.platform);

function sourceOf(node: Node): QuoteSource {
  const element = node instanceof Element ? node : node.parentElement;
  if (!element) return "reply";
  if (element.closest(".user-msg")) return "message";
  if (element.closest(".code, pre")) return "code";
  if (element.closest(".thought")) return "thought";
  if (element.closest(".card")) return "tool";
  return "reply";
}

/** The selection, when it is text inside the visible thread. */
function threadSelection(): { range: Range; quote: Quote } | undefined {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const thread = (container instanceof Element ? container : container.parentElement)?.closest(".messages");
  if (!thread || (thread as HTMLElement).hidden) return undefined;
  const text = selection.toString();
  if (!text.trim()) return undefined;
  const start = sourceOf(range.startContainer);
  const from = start === sourceOf(range.endContainer) ? start : "chat";
  return { range, quote: { text, from } };
}

/** Adds the thread's selected text to the input box as a chip. False when nothing in the thread is selected. */
export function quoteSelection(): boolean {
  const found = threadSelection();
  if (!found) return false;
  // Clear the thread selection before the listener focuses the textarea, or Chromium clears the new caret too.
  document.getSelection()?.removeAllRanges();
  window.dispatchEvent(new CustomEvent<Quote>(QUOTE_EVENT, { detail: found.quote }));
  return true;
}

/** A floating "Add to chat" button under a selection in the thread. */
export function QuoteButton() {
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    let dragging = false;
    const update = () => {
      const found = dragging ? undefined : threadSelection();
      const thread = found?.range.commonAncestorContainer.parentElement?.closest(".messages")?.getBoundingClientRect();
      // The button follows the last selected line that is in view; a selection that scrolled out of the thread hides it.
      const rects = found ? [...found.range.getClientRects()].filter((rect) => rect.width > 0 && (!thread || (rect.bottom > thread.top && rect.top < thread.bottom))) : [];
      const last = rects.at(-1);
      if (!last) return setPlace(null);
      const top = Math.min(last.bottom + 6, (thread?.bottom ?? innerHeight) - 30);
      setPlace({ top, left: Math.max(8, Math.min(last.right - BUTTON_WIDTH / 2, innerWidth - BUTTON_WIDTH - 8)) });
    };
    const down = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.(".quote-btn")) return;
      dragging = true;
      setPlace(null);
    };
    const up = () => {
      dragging = false;
      requestAnimationFrame(update);
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, []);

  if (!place) return null;
  return createPortal(
    <button
      type="button"
      className="quote-btn"
      style={{ top: place.top, left: place.left, width: BUTTON_WIDTH }}
      title="Add the selection to the message"
      // Keeps the selection: a click would clear it before onClick reads it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => quoteSelection()}
    >
      <Icon name="plus" size={12} />
      <span>Add to chat</span>
      <kbd>{isMac ? "⌘L" : "Ctrl+L"}</kbd>
    </button>,
    document.body,
  );
}
