import { startTransition, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ToWebview } from "../protocol";
import { accentVars } from "./accent-lib";
import { ChangesBar } from "./cards";
import { PlanBar } from "./plan-bar";
import { TodosBar } from "./todos-bar";
import { Composer } from "./composer";
import { clearDrafts } from "./composer-lib";
import { Header, Toasts } from "./header";
import { setIconTheme } from "./file-icon";
import { setTheme } from "./highlight";
import { flush, persist, restoreState, watchPersistence } from "./persist";
import { QuoteButton, quoteSelection } from "./quote";
import { ReviewScreen } from "./review";
import { SettingsScreen } from "./settings";
import { activeChat, chatOf, initialState, isBusy, reduce, type Action, type AppState } from "./state";
import { Thread } from "./thread";
import { staleTodos } from "./todos-lib";
import { ChatIdContext } from "./util";
import { inEditor, inPrism, post, save } from "./vscode";

/** `dispatch` takes a batch of actions. `reduce` has an optional clock parameter, which React's `useReducer` types do not accept. */
const reducer = (state: AppState, actions: Action[]) => reduce(state, actions);

export function App() {
  // The transcripts and the drafts of the last save come back; the `chats` message of the extension decides whether they still belong to it.
  const [state, dispatch] = useReducer(reducer, undefined, () => (inPrism ? initialState : restoreState()));
  const instance = useRef(state.instance);
  const showError = useCallback((message: string) => dispatch([{ type: "local-error", message }]), []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const activeRef = useRef("");
  const canResetRef = useRef(false);
  const closeRef = useRef(() => {});

  // Inline style on body beats the theme-kind rules in base.css, so one color holds in every theme.
  useEffect(() => {
    const vars = Object.entries(accentVars(state.settings.accentColor));
    for (const [name, value] of vars) document.body.style.setProperty(name, value);
    return () => vars.forEach(([name]) => document.body.style.removeProperty(name));
  }, [state.settings.accentColor]);

  useEffect(() => {
    let pending: Action[] = [];
    let frame = 0;
    const onMessage = (event: MessageEvent<ToWebview>) => {
      const message = event.data;
      switch (message.type) {
        case "theme":
          return void setTheme(message.theme);
        case "icon-theme":
          return setIconTheme(message.theme);
        // The composer, the header and the toasts handle these on their own.
        case "attach":
        case "insert":
        case "file-results":
        case "alert":
        case "history":
        case "show-history":
          return;
      }
      if (message.type === "chats") {
        if (instance.current && instance.current !== message.instance) clearDrafts();
        instance.current = message.instance;
      }
      pending.push(message);
      // One render per frame, not one per streamed chunk.
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const batch = pending;
        pending = [];
        dispatch(batch);
      });
    };
    const reportTheme = () => post({ type: "theme-changed", themeId: document.body.dataset.vscodeThemeId ?? "" });
    const observer = new MutationObserver(reportTheme);
    observer.observe(document.body, { attributeFilter: ["data-vscode-theme-id", "data-vscode-theme-kind"] });
    window.addEventListener("message", onMessage);
    // Capture on window runs before the listener that forwards keys to VS Code, so stopping here keeps cmd+n from opening an editor.
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = navigator.platform.startsWith("Mac") ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const key = event.key.toLowerCase();
      if (!mod || event.shiftKey || event.altKey || (key !== "n" && key !== "r" && key !== "w" && key !== "l")) return;
      // Without a selection in the thread, cmd+l stays VS Code's.
      if (key === "l" && !quoteSelection()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === "l") return;
      if (key === "n") post({ type: "open-chat" });
      else if (key === "w") closeRef.current();
      else if (canResetRef.current) post({ type: "reset-chat", chatId: activeRef.current });
    };
    window.addEventListener("keydown", onKeyDown, true);
    const onFocus = () => post({ type: "focus" });
    window.addEventListener("focus", onFocus);
    post({ type: "ready", instance: state.instance || undefined, have: Object.entries(state.byId).flatMap(([id, chat]) => (chat.items.length ? [id] : [])) });
    reportTheme();
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("focus", onFocus);
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => (inPrism ? undefined : watchPersistence()), []);
  useEffect(() => {
    if (!inPrism) persist(state);
  }, [state]);
  useEffect(() => {
    if (!inPrism) return;
    const saved = state.reviewSaved[state.reviewFront];
    save({ prism: saved ? { saved } : true });
  }, [state.reviewFront, state.reviewSaved]);

  const chat = activeChat(state);
  const models = chat.options.find((option) => option.id === "model")?.values ?? state.models;
  const rootPath = state.root?.path;
  const frontReview = state.reviews[state.reviewFront];
  const canReset = !inPrism && !frontReview && (chat.items.length > 0 || chat.status === "loading");
  activeRef.current = state.active;
  canResetRef.current = canReset;
  const hideReview = () => {
    dispatch([{ type: "local-review-hide" }]);
    post({ type: "review-close", reviewId: state.reviewFront });
  };
  const closeReview = (reviewId: string) => {
    dispatch([{ type: "local-review-close", reviewId }]);
    post({ type: "review-dispose", reviewId });
  };
  closeRef.current = () => {
    if (inPrism) {
      if (state.reviewFront) closeReview(state.reviewFront);
      return;
    }
    if (frontReview) return closeReview(state.reviewFront);
    flush();
    post({ type: "close-chat", chatId: state.active });
  };
  const switchChat = (chatId: string) => {
    if (state.reviewFront) hideReview();
    dispatch([{ type: "local-switch", chatId }]);
    post({ type: "switch-chat", chatId });
  };

  // Only the active chat mounts its thread at once. The other threads mount one at a time in a transition, which React slices and input interrupts, so a window with many long chats does not freeze at load. Chat IDs repeat across extension runs, so the run is part of the key: a thread must not carry folds onto a new chat.
  const threadKey = (id: string) => `${state.instance}:${id}`;
  const [mounted, setMounted] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const add = (id: string) => setMounted((set) => new Set(set).add(threadKey(id)));
    const missing = state.chats.filter((item) => !mounted.has(threadKey(item.id)));
    if (missing.some((item) => item.id === state.active)) return add(state.active);
    if (!missing[0]) return;
    const timer = setTimeout(() => startTransition(() => add(missing[0]!.id)), 300);
    return () => clearTimeout(timer);
  }, [state.chats, state.active, state.instance, mounted]);

  // A tab that opens or that the user switches to gives its input box the focus. A restored tab on startup does not.
  const restored = useRef(state.instance !== "");
  const [whipCount, setWhipCount] = useState(0);
  const [whipTick, setWhipTick] = useState(0);
  const whipCountRef = useRef(0);
  const wasBusyRef = useRef(false);
  const lastActive = useRef(state.active);
  const fresh = lastActive.current !== state.active && (lastActive.current !== "" || (inEditor && !restored.current));
  useEffect(() => {
    lastActive.current = state.active;
    whipCountRef.current = 0;
    wasBusyRef.current = false;
    setWhipCount(0);
    setWhipTick(0);
    // A new chat or a switch from outside the tabs leaves Prism's tab.
    if (state.reviewFront) hideReview();
  }, [state.active]);

  // Reset whip injuries and faster shimmer once a running job finishes; short delay avoids clearing on a steer's transient idle tick.
  useEffect(() => {
    if (isBusy(chat.status)) {
      wasBusyRef.current = true;
      return;
    }
    if (!wasBusyRef.current || whipCount === 0) return;
    const id = setTimeout(() => {
      whipCountRef.current = 0;
      wasBusyRef.current = false;
      setWhipCount(0);
    }, 250);
    return () => clearTimeout(id);
  }, [chat.status, whipCount]);

  useEffect(() => {
    if (state.settings.whip) return;
    whipCountRef.current = 0;
    setWhipCount(0);
    setWhipTick(0);
  }, [state.settings.whip]);

  const onWhip = () => {
    if (!state.settings.whip) return;
    const next = whipCountRef.current + 1;
    whipCountRef.current = next;
    setWhipCount(next);
    setWhipTick((tick) => tick + 1);
    if (next === 1 && isBusy(chat.status) && state.active) {
      post({ type: "whip", chatId: state.active });
    }
  };

  return (
    <div className="app app-frame" data-whip={state.settings.whip && whipCount > 0 ? String(Math.min(whipCount, 3)) : undefined} inert={settingsOpen}>
      {/* A portal, because the screen must stay outside the inert chat. */}
      {settingsOpen && createPortal(<SettingsScreen settings={state.settings} root={state.root} apiKey={state.apiKey} models={models} onClose={() => setSettingsOpen(false)} />, document.getElementById("app")!)}
      <ChatIdContext.Provider value={state.active}>
        <Header root={state.root} apiKey={state.apiKey} chats={state.chats} active={state.active} onSwitch={switchChat} onOpenSettings={() => setSettingsOpen(true)} reviews={state.reviews} reviewFront={state.reviewFront} canReset={canReset} onOpenReview={(reviewId) => post({ type: "review-open", reviewId })} onCloseReview={closeReview} />
        <div className="app-main">
          {!inPrism &&
            state.chats.map(({ id }) =>
              id === state.active || mounted.has(threadKey(id)) ? (
                <ChatIdContext.Provider key={threadKey(id)} value={id}>
                  <Thread chat={chatOf(state, id)} rootPath={rootPath} hidden={id !== state.active || Boolean(frontReview)} catalog={state.catalog} executors={state.executors} />
                </ChatIdContext.Provider>
              ) : null,
            )}
          {frontReview && <ReviewScreen key={state.reviewFront} reviewId={state.reviewFront} state={frontReview} models={models} chat={inPrism ? undefined : chat} catalog={state.catalog} onClose={inPrism ? undefined : hideReview} />}
        </div>
        {!inPrism && !frontReview && (
          <>
            <QuoteButton />
            <Composer key={`composer-${state.active}`} chatId={state.active} autoFocus={fresh} chat={chat} root={state.root} chats={state.chats} delivery={state.delivery} commands={state.commands} pinned={state.pinned} multitask={state.multitask} catalog={state.catalog} showDoodle={state.settings.doodle} whipCount={state.settings.whip ? whipCount : 0} whipTick={state.settings.whip ? whipTick : 0} onWhip={state.settings.whip ? onWhip : undefined} onError={showError}>
              <PlanBar key={state.active} chat={chat} />
              <TodosBar todos={chat.todos} stale={staleTodos(chat.todos, chat.status === "idle", chat.options.find((option) => option.id === "mode")?.currentValue)} />
              <ChangesBar chat={chat} rootPath={rootPath} />
            </Composer>
          </>
        )}
        {!inPrism && <Toasts chats={state.chats} active={state.active} onSwitch={switchChat} />}
      </ChatIdContext.Provider>
    </div>
  );
}
