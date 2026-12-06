import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { modelControls, optionByCategory, valueName } from "../models";
import { IMAGE_MIME_TYPES, type Attachment, type ChatSummary, type Delivery, type InsertText, type ModelCatalog, type RootInfo, type SlashCommand, type ToWebview } from "../protocol";
import { insertAt, pickToken, segments, tokenBeforeCaret, usedAttachments } from "../refs";
import { AttachmentChip } from "./chips";
import { DoodleCompanion } from "./doodle-companion";
import { WhipBar } from "./whip-bar";
import type { WhipThreat } from "./whip-lib";
import {
  DELIVERY_INFO,
  droppedUris,
  filterCommands,
  findMention,
  findSlash,
  insertReference,
  isLongPaste,
  isMacPlatform,
  liveTokens,
  loadDraft,
  modeInfo,
  modelBrand,
  nextPasteNumber,
  nextQuoteNumber,
  nextValue,
  pastPrompts,
  pasteAttachment,
  pruneDrafts,
  quoteAttachment,
  removeRange,
  replaceWithToken,
  rootName,
  rootTip,
  saveDraft,
  shortcutOf,
  type Edit,
  type Tokens,
} from "./composer-lib";
import { ContextMenu, DeliveryMenu, MentionList, ModeMenu, ModelMenu, PromptList, SkillMenu, SlashList, type MentionEntry } from "./composer-menus";
import { usageTitle } from "./context-lib";
import { ContextRing } from "./context-ring";
import { Icon } from "./icons";
import { ModelLogo } from "./model-logo";
import { BackgroundList, QueueList } from "./queue-list";
import { QUOTE_EVENT, type Quote } from "./quote";
import { isBusy, type ChatState } from "./state";
import { attachmentKey, readDropped, readImages, withAttachments } from "./util";
import { post } from "./vscode";

type FileResults = Extract<ToWebview, { type: "file-results" }>;
type MenuName = "mode" | "model" | "context" | "delivery" | "skill";

interface Mention {
  /** Index of the `@` in the input box. */
  start: number;
  query: string;
  /** The first search request of this `@`. Results of this request or a later one belong to it. */
  firstRequest: number;
}

/** A change that the next render writes into the textarea: the DOM still has the old text until then. */
interface Pending {
  selection: [number, number];
  focus: boolean;
  /** Check for an `@query` at the caret. Only the `@` button needs it. */
  mention: boolean;
}

const MAX_INPUT_HEIGHT = 220;
/** The mirror's padding at the end of a line. The CSS has the same 4px. */
const INPUT_PADDING_X = 4;
const MAC = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
const MOD = MAC ? "⌘" : "Ctrl+";
const WAIT_MODEL = "Wait until this chat finishes to change the model.";
const WAIT_THIS = "Wait until this chat finishes to change the mode.";

/**
 * The input box, its chips and the mode and model pickers of one chat. It listens to `attach`, `insert` and `file-results` on `window`, to drag and drop on `document` and to `Cmd/Ctrl+.` and `Cmd/Ctrl+/` on `document`, so it needs no state from `App`.
 * Files, folders and editor selections are tokens inside the text (a `<textarea>` with transparent text, and a mirror behind it that draws the tokens). Chips are for images and for the text that has no place in the text: the problems, terminal output and the git diff.
 * `App` gives it `key={chatId}`. A module-level draft keeps the text, tokens, chips and caret of each chat while another chat is active.
 */
export function Composer({ chatId, autoFocus, chat, root, chats, delivery, commands, pinned, multitask, catalog, showDoodle = true, whipCount = 0, whipTick = 0, onWhip, onError, children }: { chatId: string; autoFocus: boolean; chat: ChatState; root: RootInfo | null; chats: ChatSummary[]; delivery: Delivery; commands: SlashCommand[]; pinned: string[]; multitask: boolean; catalog: ModelCatalog; showDoodle?: boolean; whipCount?: number; whipTick?: number; onWhip?: () => void; onError: (message: string) => void; children?: ReactNode }) {
  const rootPath = root?.path;
  const [initial] = useState(() => loadDraft(chatId));
  const [text, setText] = useState(initial?.text ?? "");
  const [focused, setFocused] = useState(false);
  const [whipState, setWhipState] = useState<WhipThreat>("idle");
  useEffect(() => {
    if (!onWhip) setWhipState("idle");
  }, [onWhip]);
  const [cursor, setCursor] = useState(initial?.caret?.[0] ?? 0);
  const [chips, setChips] = useState<Attachment[]>(initial?.chips ?? []);
  const [fileResults, setFileResults] = useState<FileResults | null>(null);
  const [dragging, setDragging] = useState(false);
  const [mention, setMentionState] = useState<Mention | null>(null);
  const [selected, setSelected] = useState(0);
  /** The query of the `/` list, or `null` while the text is no slash word. */
  const [slash, setSlash] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ name: MenuName; keyboard: boolean } | null>(null);
  const [, refresh] = useReducer((count: number) => count + 1, 0);

  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const modeButton = useRef<HTMLButtonElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const skillButton = useRef<HTMLButtonElement>(null);
  const contextButton = useRef<HTMLButtonElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  /** Token text in the input box -> the reference it stands for. */
  const tokens = useRef<Tokens>(new Map(initial?.tokens));
  /** The text of the input box, also between a change and the render that shows it. */
  const value = useRef(text);
  /** The last known selection of the input box. The input box has no selection to read while it has no focus. */
  const caret = useRef<[number, number] | null>(initial?.caret ?? null);
  const pending = useRef<Pending | null>(null);
  const mentionNow = useRef<Mention | null>(null);
  const chipsNow = useRef(chips);
  chipsNow.current = chips;
  const nextRequest = useRef(1);
  /** The `@` that the user closed with Escape. Typing after it does not open the list again. */
  const dismissedAt = useRef(-1);
  const slashDismissed = useRef(false);

  const busy = isBusy(chat.status);
  /** The agent works on a turn, so a message needs a delivery. A chat that loads an earlier chat has no turn to steer. */
  const running = chat.status === "starting" || chat.status === "running";
  /** The user typed something while the agent works: the send button offers the deliveries instead of Stop. */
  const interjecting = running && (text.trim() !== "" || chips.length > 0);
  const modeOption = chat.options.find((option) => option.id === "mode");
  const modelOption = chat.options.find((option) => option.id === "model") ?? optionByCategory(chat.options, "model");
  const controls = useMemo(() => modelControls(chat.options), [chat.options]);
  const effort = controls.effort;
  const fast = controls.fast;
  const extras = controls.extras;
  const mode = modeOption ? modeInfo(modeOption.currentValue) : undefined;
  const results: MentionEntry[] | undefined = mention && fileResults && fileResults.requestId >= mention.firstRequest ? [...fileResults.contexts, ...fileResults.files] : undefined;
  const slashList = useMemo(() => (slash === null ? [] : filterCommands(commands, slash)), [commands, slash]);
  /** The Up-arrow list of earlier prompts is open. Any edit closes it. */
  const [recalling, setRecalling] = useState(false);
  const prompts = useMemo(() => (recalling ? pastPrompts(chat.items) : []), [recalling, chat.items]);
  /** Rows in the open list: the `/` list, the `@` list or the earlier prompts. */
  const count = slashList.length || (mention && results ? results.length : 0) || prompts.length;
  const active = count ? Math.min(selected, count - 1) : 0;

  const setMention = (next: Mention | null) => {
    mentionNow.current = next;
    setMentionState(next);
  };

  /** Writes the text and the caret. The textarea is controlled, so the DOM follows at the next render, and the layout effect below puts the caret in place. */
  const apply = (edit: Edit, options: { focus?: boolean; mention?: boolean } = {}) => {
    value.current = edit.value;
    caret.current = [edit.caret, edit.caret];
    pending.current = { selection: [edit.caret, edit.caret], focus: options.focus ?? false, mention: options.mention ?? false };
    setMention(null);
    setSlash(null);
    setRecalling(false);
    setText(edit.value);
    setCursor(edit.caret);
    refresh();
  };

  const currentSelection = (): [number, number] => {
    const element = input.current;
    if (pending.current) return pending.current.selection;
    if (element && document.activeElement === element) return [element.selectionStart, element.selectionEnd];
    return caret.current ?? [value.current.length, value.current.length];
  };

  const addChips = (added: Attachment[]) => setChips((current) => withAttachments(current, added));

  const insertMessage = (message: InsertText) => {
    const [from, to] = currentSelection();
    apply(insertReference(value.current, from, to, message, tokens.current), { focus: true });
  };

  /** A file, folder or selection becomes a token at the cursor. One without a token (a path with whitespace) and the other kinds become chips. */
  const attachMessage = (attachments: Attachment[]) => {
    const rest: Attachment[] = [];
    for (const attachment of attachments) {
      const token = pickToken(attachment, rootPath, liveTokens(value.current, tokens.current));
      if (!token) {
        rest.push(attachment);
        continue;
      }
      tokens.current.set(token, attachment);
      const [from, to] = currentSelection();
      apply(insertAt(value.current, from, to, token), { focus: true });
    }
    if (rest.length) addChips(rest);
  };

  const closeMenu = () => {
    setMenu(null);
    if (form.current?.contains(document.activeElement)) input.current?.focus();
  };
  const toggleMenu = (name: MenuName, keyboard: boolean) => {
    setMention(null);
    setMenu((current) => (current?.name === name ? null : { name, keyboard }));
  };
  /** Sets a config option; `close: false` keeps the menu open, as the Fast switch needs. */
  const setOption = (id: string, optionValue: string, close = true, after?: { id: string; value: string }) => {
    post({ type: "set-option", chatId, id, value: optionValue, ...(after ? { after } : {}) });
    if (!close) return;
    setMenu(null);
    input.current?.focus();
  };
  /** A model click keeps the effort that the CLI saved for that model; a flyout click picks the effort too, so the two changes go in one message: the effort option id belongs to the new model. */
  const pickModel = (value: string, level?: { id: string; value: string }) => setOption(modelOption?.id ?? "model", value, true, level);
  const cycleMode = () => {
    const next = modeOption && !busy ? nextValue(modeOption.values.map((entry) => entry.value), modeOption.currentValue) : undefined;
    if (modeOption && next !== undefined) setOption(modeOption.id, next, false);
    return next !== undefined;
  };
  const toggleModel = () => {
    if (!modelOption || busy) return false;
    if (menu?.name === "model") closeMenu();
    else toggleMenu("model", true);
    return true;
  };

  /** Heights and the mirror. Run after every render and when the width changes. */
  const fit = () => {
    const element = input.current;
    const ghost = mirror.current;
    if (!element || !ghost) return;
    const top = element.scrollTop;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_INPUT_HEIGHT)}px`;
    element.scrollTop = top;
    // A scrollbar narrows the textarea's text, so the mirror gets the same room.
    ghost.style.paddingRight = `${INPUT_PADDING_X + element.offsetWidth - element.clientWidth}px`;
    ghost.scrollTop = element.scrollTop;
  };

  const updateMention = (current: string, start: number, end: number) => {
    const query = commands.length ? findSlash(current, start, end) : undefined;
    // A select event before the render of an `apply` edit still sees the old text.
    if (query !== undefined && pending.current) return;
    if (query !== undefined) {
      setMention(null);
      if (slashDismissed.current) return setSlash(null);
      if (query !== slash) setSelected(0);
      setSlash(query);
      return setMenu(null);
    }
    slashDismissed.current = false;
    setSlash(null);
    const found = findMention(current, start, end);
    if (!found) {
      dismissedAt.current = -1;
      return setMention(null);
    }
    const open = mentionNow.current;
    if (found.start === dismissedAt.current || (open?.start === found.start && open.query === found.query)) return;
    const requestId = nextRequest.current++;
    setMention({ start: found.start, query: found.query, firstRequest: open?.start === found.start ? open.firstRequest : requestId });
    setSelected(0);
    setMenu(null);
    post({ type: "search-files", requestId, query: found.query });
  };

  // A restored draft keeps its caret, without taking the focus.
  useLayoutEffect(() => {
    if (initial?.caret) input.current?.setSelectionRange(initial.caret[0], initial.caret[1]);
    if (!autoFocus) return;
    input.current?.focus();
    // A new editor webview can mount before VS Code unhides and focuses its frame, making the first focus() a no-op.
    if (document.activeElement === input.current) {
      setFocused(true);
      return;
    }
    const retry = () => {
      if (document.activeElement === document.body) input.current?.focus();
    };
    window.addEventListener("focus", retry, { once: true });
    return () => window.removeEventListener("focus", retry);
  }, []);

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    const job = pending.current;
    pending.current = null;
    if (job) {
      if (job.focus) element.focus();
      element.setSelectionRange(job.selection[0], job.selection[1]);
      if (job.mention) updateMention(element.value, job.selection[0], job.selection[1]);
    }
    fit();
  });

  const quoteMessage = ({ text, from }: Quote) => {
    addChips([quoteAttachment(text, from, nextQuoteNumber(chipsNow.current))]);
    input.current?.focus();
  };

  const actions = useRef({ insertMessage, attachMessage, quoteMessage, cycleMode, toggleModel, closeMenu, menuOpen: false });
  actions.current = { insertMessage, attachMessage, quoteMessage, cycleMode, toggleModel, closeMenu, menuOpen: menu !== null };

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebview>) => {
      const message = event.data;
      if (message.type === "attach") actions.current.attachMessage(message.attachments);
      else if (message.type === "file-results") setFileResults((current) => (current && current.requestId > message.requestId ? current : message));
      else if (message.type === "insert") actions.current.insertMessage(message);
    };
    const onQuote = (event: Event) => actions.current.quoteMessage((event as CustomEvent<Quote>).detail);
    window.addEventListener("message", onMessage);
    window.addEventListener(QUOTE_EVENT, onQuote);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener(QUOTE_EVENT, onQuote);
    };
  }, []);

  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      event.preventDefault();
      setDragging(false);
      const data = event.dataTransfer;
      if (!data) return;
      const uris = droppedUris((type) => data.getData(type));
      if (uris.length) return post({ type: "dropped", uris });
      // Files from outside VS Code can arrive without a URI, so only their contents are available.
      if (data.files.length) {
        const dropped = [...data.files];
        const images = dropped.filter((file) => IMAGE_MIME_TYPES.includes(file.type));
        const rest = dropped.filter((file) => !IMAGE_MIME_TYPES.includes(file.type));
        if (images.length) void readImages(images, onError).then(addChips);
        if (rest.length) void readDropped(rest, onError).then((files) => {
          if (files.length) post({ type: "drop-files", files });
        });
        return;
      }
      onError(`beam can't read what you dropped (${[...data.types].join(", ") || "no data"}).`);
    };
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("dragleave", onDragLeave);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("dragleave", onDragLeave);
      document.removeEventListener("drop", onDrop);
    };
  }, [onError]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const shortcut = shortcutOf(event, MAC);
      const handled = shortcut === "cycle-mode" ? actions.current.cycleMode() : shortcut === "toggle-model" ? actions.current.toggleModel() : event.key === "Escape" && actions.current.menuOpen;
      if (!handled) return;
      event.preventDefault();
      if (event.key === "Escape") actions.current.closeMenu();
    };
    // A click outside the menus and their buttons closes them. The buttons toggle their own menu.
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-menu-root]")) setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("blur", close);
    };
  }, []);

  useEffect(() => {
    const wrap = input.current?.parentElement;
    if (!wrap) return;
    let width = wrap.clientWidth;
    const observer = new ResizeObserver(() => {
      if (wrap.clientWidth === width) return;
      width = wrap.clientWidth;
      fit();
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  // The mode and the model belong to this chat, so they lock while this chat works.
  const menuName = menu?.name;
  const hasUsage = chat.usage !== undefined;
  useEffect(() => {
    const gone = menuName === "mode" ? !modeOption || busy : menuName === "model" ? !modelOption || busy : menuName === "context" ? !hasUsage : menuName === "delivery" ? !interjecting : false;
    if (gone) setMenu(null);
  }, [menuName, modeOption, modelOption, busy, hasUsage, interjecting]);

  useEffect(() => {
    saveDraft(chatId, { text, tokens: tokens.current, chips, caret: caret.current });
  }, [chatId, text, chips]);
  useEffect(
    () => () => saveDraft(chatId, { text: value.current, tokens: tokens.current, chips: chipsNow.current, caret: caret.current }),
    [chatId],
  );
  useEffect(() => pruneDrafts(chats.map((other) => other.id)), [chats]);

  const pick = (entry: MentionEntry) => {
    if (!mention) return;
    const current = value.current;
    const end = mention.start + 1 + mention.query.length;
    if ("source" in entry) {
      post({ type: "add-context", source: entry.source, id: entry.id });
      apply(removeRange(current, mention.start, end), { focus: true });
      return;
    }
    const token = pickToken(entry, rootPath, liveTokens(current, tokens.current));
    if (token) {
      tokens.current.set(token, entry);
      apply(replaceWithToken(current, mention.start, end, token), { focus: true });
    } else {
      apply(removeRange(current, mention.start, end), { focus: true });
      addChips([entry]);
    }
  };

  const setPinned = (names: string[]) => post({ type: "set-pinned", names });

  /** The skill joins the pinned ones and the `/word` leaves the text, so the message that goes out has no slash in it. */
  const pickSlash = (command: SlashCommand) => {
    const [at] = currentSelection();
    if (!pinned.includes(command.name)) setPinned([...pinned, command.name]);
    apply({ value: value.current.slice(at).replace(/^\s+/, ""), caret: 0 }, { focus: true });
  };

  const recall = (prompt: string) => apply({ value: prompt, caret: prompt.length }, { focus: true });

  /** `how` is the user's pick in the send menu. Without it, the default applies. The extension uses the delivery only if the chat still works. */
  const send = (how?: Delivery) => {
    if (!chatId) return;
    const typed = value.current.trim() !== "" || chipsNow.current.length > 0;
    if (busy && !(running && typed)) return post({ type: "cancel", chatId });
    const trimmed = value.current.trim();
    const sent = withAttachments(usedAttachments(trimmed, tokens.current), chips);
    if (!trimmed && !sent.length) return;
    tokens.current.clear();
    apply({ value: "", caret: 0 }, { focus: true });
    setChips([]);
    post({ type: "prompt", chatId, text: trimmed, attachments: sent, delivery: how ?? delivery });
  };

  const pickDelivery = (next: Delivery) => {
    setMenu(null);
    if (next !== delivery) post({ type: "set-delivery", delivery: next });
    send(next);
  };

  const insertAtButton = () => {
    const [from, to] = currentSelection();
    const current = value.current;
    const lead = from > 0 && !/\s/.test(current.charAt(from - 1)) ? " @" : "@";
    apply({ value: current.slice(0, from) + lead + current.slice(to), caret: from + lead.length }, { focus: true, mention: true });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const composing = event.nativeEvent.isComposing;
    const element = event.currentTarget;
    if (!count && event.key === "ArrowUp" && !composing && !value.current && pastPrompts(chat.items, 1).length) {
      event.preventDefault();
      setRecalling(true);
      setSelected(Number.MAX_SAFE_INTEGER);
      return;
    }
    if (count && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSelected((active + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
      return;
    }
    // A command that is typed out in full sends with Enter; Tab still completes it.
    const typedOut = slashList.length > 0 && slashList[active]!.name === slash;
    if (count && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !composing && !(typedOut && event.key === "Enter")) {
      event.preventDefault();
      if (slashList.length) pickSlash(slashList[active]!);
      else if (prompts.length) recall(prompts[active]!);
      else pick(results![active]!);
      return;
    }
    if (recalling && event.key === "Escape") {
      event.preventDefault();
      setRecalling(false);
      return;
    }
    if (slash !== null && event.key === "Escape") {
      event.preventDefault();
      slashDismissed.current = true;
      setSlash(null);
      return;
    }
    if (mention && event.key === "Escape") {
      event.preventDefault();
      dismissedAt.current = mention.start;
      setMention(null);
      return;
    }
    if (event.key === "Backspace" && !composing && !event.metaKey && !event.ctrlKey && !event.altKey && element.selectionStart === element.selectionEnd) {
      const range = tokenBeforeCaret(element.value, element.selectionStart, tokens.current.keys());
      if (range) {
        event.preventDefault();
        // `execCommand` keeps the browser's undo history. It fires `input`, and `onChange` does the rest.
        element.setSelectionRange(range.start, range.end);
        if (!document.execCommand("delete")) apply(removeRange(element.value, range.start, range.end));
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !composing) {
      event.preventDefault();
      // While the agent works, Enter sends with the default delivery. An empty box does nothing.
      if (!busy || (running && (value.current.trim() !== "" || chipsNow.current.length > 0))) send();
    }
  };

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    value.current = element.value;
    caret.current = [element.selectionStart, element.selectionEnd];
    setFocused(true);
    setText(element.value);
    setCursor(element.selectionStart);
    setRecalling(false);
    updateMention(element.value, element.selectionStart, element.selectionEnd);
  };

  const parts = segments(text, tokens.current.keys());
  const modeName = modeOption ? valueName(modeOption, modeOption.currentValue) : "";
  const sendDisabled = !busy && !text.trim() && chips.length === 0;

  return (
    <footer className="composer-wrap">
      {showDoodle && <DoodleCompanion status={chat.status} focused={focused} text={text} cursor={cursor} whipState={onWhip ? whipState : "idle"} whipCount={onWhip ? whipCount : 0} whipTick={onWhip ? whipTick : 0} />}
      {children}
      <form
        ref={form}
        className={dragging ? "composer dragging" : "composer"}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {onWhip && <WhipBar onStateChange={setWhipState} onCrack={onWhip} />}
        {slashList.length > 0 && <SlashList commands={slashList} selected={active} query={slash ?? ""} onPick={pickSlash} onHover={setSelected} />}
        {prompts.length > 0 && <PromptList prompts={prompts} selected={active} onPick={recall} onHover={setSelected} />}
        {mention && results && <MentionList entries={results} selected={active} query={mention.query} rootPath={rootPath} onPick={pick} onHover={setSelected} />}
        <BackgroundList items={chat.items} onStop={(id) => post({ type: "stop-shell", chatId, id })} />
        <QueueList items={chat.queue} onRemove={(id) => post({ type: "unqueue", chatId, id })} onPromote={(id, delivery) => post({ type: "promote", chatId, id, delivery })} />
        {chips.length > 0 && (
          <div className="chips">
            {chips.map((attachment, index) => (
              <AttachmentChip key={attachmentKey(attachment, index)} attachment={attachment} rootPath={rootPath} onRemove={() => setChips((current) => current.filter((_, other) => other !== index))} />
            ))}
          </div>
        )}
        <div className="input-wrap">
          <div ref={mirror} className="input-mirror" aria-hidden="true">
            {parts.map((part, index) => (
              <span key={index} className={part.token ? "tok" : undefined}>
                {part.text}
              </span>
            ))}
            {"\n"}
          </div>
          <textarea
            ref={input}
            rows={2}
            value={text}
            aria-label="Message"
            placeholder={`Plan, build, or ask anything — @ to add context${commands.length ? ", / for commands" : ""}`}
            onChange={onChange}
            onFocus={(event) => {
              setFocused(true);
              setCursor(event.currentTarget.selectionStart);
            }}
            onSelect={(event) => {
              const element = event.currentTarget;
              caret.current = [element.selectionStart, element.selectionEnd];
              if (document.activeElement === element) setFocused(true);
              setCursor(element.selectionStart);
              updateMention(value.current, element.selectionStart, element.selectionEnd);
            }}
            onScroll={(event) => {
              if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop;
            }}
            onBlur={(event) => {
              caret.current = [event.currentTarget.selectionStart, event.currentTarget.selectionEnd];
              setFocused(false);
              setMention(null);
              setSlash(null);
              setRecalling(false);
            }}
            onPaste={(event) => {
              const images = [...event.clipboardData.files].filter((file) => IMAGE_MIME_TYPES.includes(file.type));
              if (images.length) {
                event.preventDefault();
                void readImages(images, onError).then(addChips);
                return;
              }
              const pasted = event.clipboardData.getData("text/plain");
              if (!isLongPaste(pasted)) return;
              event.preventDefault();
              const current = chipsNow.current;
              addChips([pasteAttachment(pasted, nextPasteNumber(current))]);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <div className="toolbar">
          {modeOption && (
            <button
              ref={modeButton}
              type="button"
              className={menu?.name === "mode" ? "pick mode-pick open" : "pick mode-pick"}
              data-mode={modeOption.currentValue}
              data-menu-root
              disabled={busy}
              title={busy ? WAIT_THIS : `${modeOption.name} (${MOD}.)`}
              aria-haspopup="menu"
              aria-expanded={menu?.name === "mode"}
              onClick={(event) => toggleMenu("mode", event.detail === 0)}
            >
              {mode && <Icon name={mode.icon} size={13} />}
              <span className="lbl">{modeName}</span>
              <Icon name="chevDown" size={12} className="chev" />
            </button>
          )}
          {modelOption && (
            <button
              ref={modelButton}
              type="button"
              className={menu?.name === "model" ? "pick model-pick open" : "pick model-pick"}
              data-menu-root
              disabled={busy}
              title={busy ? WAIT_MODEL : `${modelOption.name} (${MOD}/)`}
              aria-haspopup="menu"
              aria-expanded={menu?.name === "model"}
              onClick={(event) => toggleMenu("model", event.detail === 0)}
            >
              <ModelLogo brand={modelBrand(modelOption.currentValue, valueName(modelOption, modelOption.currentValue))} />
              <span className="lbl">{valueName(modelOption, modelOption.currentValue) || modelOption.name}</span>
              {effort && <span className="sub">· {effort.currentLabel}</span>}
              {fast?.current && <span className="sub">· fast</span>}
              <Icon name="chevDown" size={12} className="chev" />
            </button>
          )}
          <button
            type="button"
            className={multitask ? "icon-btn mt-btn on" : "icon-btn mt-btn"}
            title={multitask ? "Multitask on: beam tells the agent to split the work into parallel subagents" : "Multitask off"}
            aria-label="Multitask"
            aria-pressed={multitask}
            onClick={() => post({ type: "set-multitask", on: !multitask })}
          >
            <Icon name="fork" size={14} />
          </button>
          {(commands.length > 0 || pinned.length > 0) && (
            <button
              ref={skillButton}
              type="button"
              className={`pick skill-pick${pinned.length ? " pinned" : ""}${menu?.name === "skill" ? " open" : ""}`}
              data-menu-root
              title={pinned.length ? `Pinned: ${pinned.map((name) => `/${name}`).join(" ")}. beam puts them in front of every message.` : "Pin commands and skills to every message"}
              aria-haspopup="menu"
              aria-expanded={menu?.name === "skill"}
              onClick={(event) => toggleMenu("skill", event.detail === 0)}
            >
              <Icon name="slash" size={13} />
              <Icon name="chevDown" size={12} className="chev" />
            </button>
          )}
          <span className="grow" />
          {chat.usage && (
            <button
              ref={contextButton}
              type="button"
              className={menu?.name === "context" ? "icon-btn ctx-btn open" : "icon-btn ctx-btn"}
              data-menu-root
              title={usageTitle(chat.usage)}
              aria-label={usageTitle(chat.usage)}
              aria-haspopup="true"
              aria-expanded={menu?.name === "context"}
              onClick={(event) => toggleMenu("context", event.detail === 0)}
            >
              <ContextRing usage={chat.usage} />
            </button>
          )}
          <button type="button" className="icon-btn" title="Add context (@). To drop files from VS Code here, hold Shift while you drag." aria-label="Add context" onClick={insertAtButton}>
            <Icon name="at" size={15} />
          </button>
          <button type="button" className="icon-btn" title="Attach image" aria-label="Attach image" onClick={() => fileInput.current?.click()}>
            <Icon name="image" size={15} />
          </button>
          <input
            ref={fileInput}
            type="file"
            accept={IMAGE_MIME_TYPES.join(",")}
            multiple
            hidden
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              void readImages(files, onError).then(addChips);
            }}
          />
          <button
            ref={sendButton}
            type={interjecting ? "button" : "submit"}
            className={busy && !interjecting ? "send stop" : menu?.name === "delivery" ? "send open" : "send"}
            data-menu-root={interjecting ? "" : undefined}
            disabled={sendDisabled}
            title={interjecting ? `${DELIVERY_INFO[delivery].label} (Enter). Click to choose how to send.` : busy ? "Stop" : "Send (Enter)"}
            aria-label={interjecting ? "Send while the agent works" : busy ? "Stop" : "Send"}
            aria-haspopup={interjecting ? "menu" : undefined}
            aria-expanded={interjecting ? menu?.name === "delivery" : undefined}
            onClick={interjecting ? (event) => toggleMenu("delivery", event.detail === 0) : undefined}
          >
            <Icon name={busy && !interjecting ? "stop" : "arrowUp"} size={15} />
          </button>
        </div>
        {menu?.name === "mode" && modeOption && <ModeMenu anchor={modeButton} option={modeOption} focus={menu.keyboard} onPick={(next) => setOption(modeOption.id, next)} />}
        {menu?.name === "model" && modelOption && (
          <ModelMenu
            anchor={modelButton}
            rows={modelOption.values}
            title={modelOption.name}
            current={modelOption.currentValue}
            effort={effort}
            catalog={catalog}
            disabled={busy}
            focus={menu.keyboard}
            onPick={pickModel}
            footer={
              <>
                {extras.map((extra) => (
                  <div key={extra.id} role="group" aria-label={extra.name}>
                    <hr />
                    <div className="sec">{extra.name}</div>
                    {extra.values.map(({ value, name }) => (
                      <button key={value} type="button" className={value === extra.currentValue ? "mi on" : "mi"} role="menuitemradio" aria-checked={value === extra.currentValue} disabled={busy} onClick={() => setOption(extra.id, value)}>
                        <span className="grow">{name}</span>
                        <Icon name="check" size={14} className="check" />
                      </button>
                    ))}
                  </div>
                ))}
                {fast && (
                  <>
                    <hr />
                    <button type="button" className="mi" role="menuitemcheckbox" aria-checked={fast.current} disabled={busy} onClick={() => setOption(fast.optionId, fast.current ? fast.off.value : fast.on.value, false)}>
                      <span className="grow">
                        Fast mode
                        <span className="d">Lower latency</span>
                      </span>
                      <span className={fast.current ? "switch on" : "switch"} />
                    </button>
                  </>
                )}
              </>
            }
          />
        )}
        {menu?.name === "delivery" && interjecting && <DeliveryMenu anchor={sendButton} current={delivery} focus={menu.keyboard} onPick={pickDelivery} />}
        {menu?.name === "context" && chat.usage && <ContextMenu anchor={contextButton} usage={chat.usage} focus={menu.keyboard} />}
        {menu?.name === "skill" && (
          <SkillMenu
            anchor={skillButton}
            commands={commands}
            pinned={pinned}
            focus={menu.keyboard}
            onPick={setPinned}
          />
        )}
      </form>
      <div className="hint">
        <button type="button" className="root-chip" title={rootTip(root)} onClick={() => post({ type: "pick-root" })}>
          <Icon name="folder" size={11} />
          <b>{root ? rootName(root.path) : "No folder open"}</b>
        </button>
        {pinned.length > 0 ? (
          <span className="skill-tags" aria-label="Pinned commands and skills">
            {pinned.map((name) => (
              <span key={name} className="skill-tag" title={`/${name}. beam puts it in front of every message.`}>
                <Icon name="slash" size={10} />
                <span className="n">{name}</span>
                <button type="button" className="x" aria-label={`Unpin ${name}`} onClick={() => setPinned(pinned.filter((other) => other !== name))}>
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
          </span>
        ) : (
          mode && <span className="hint-mode">{mode.hint}</span>
        )}
      </div>
    </footer>
  );
}
