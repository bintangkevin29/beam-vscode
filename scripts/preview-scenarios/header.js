// Header scenario: `&scenario=header` (the chats of `?chats=3` give c2 and c3 their messages).
// Replaces the chats with up to eight: every status, a long title, changed lines and last steps. With all eight, the + button is at the cap. c1 is the active chat and works from 3 s on.
// `&n=<1..8>` sets the number of chats (default 8). `&alerts=0` sends no alerts. Otherwise the scenario sends them: "needs approval" for c2 after 2 s, "finished" for c3 after 9 s, and a second one for the long title of c5 after 10 s, which replaces the first.
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  const count = Math.min(8, Math.max(1, Number(params.get("n") ?? 8) || 8));
  const all = [
    { id: "c1", title: "Make parse keep comments", status: "running", waiting: false, unread: false, last: "Running pnpm test", added: 30, removed: 3 },
    { id: "c2", title: "Remove the old auth module", status: "running", waiting: true, unread: false, last: "Wants to delete src/auth-v1.ts", added: 0, removed: 0 },
    { id: "c3", title: "Add a README for web", status: "idle", waiting: false, unread: true, last: "Done", added: 18, removed: 0 },
    { id: "c4", title: "Fix the flaky login test", status: "idle", waiting: false, unread: false, last: "Done", added: 4, removed: 4 },
    { id: "c5", title: "Refactor the entire authentication and session management layer to use the new token store", status: "running", waiting: false, unread: false, last: "2 subagents running", added: 212, removed: 187 },
    { id: "c6", title: "New chat", status: "starting", waiting: false, unread: false, added: 0, removed: 0 },
    { id: "c7", title: "Bump dependencies", status: "idle", waiting: false, unread: true, last: "Done", added: 2, removed: 2 },
    { id: "c8", title: "Explain the build pipeline", status: "idle", waiting: false, unread: false, added: 0, removed: 0 },
  ];
  chats = all.slice(0, count).map((chat) => ({ ...chat, sessionId: `session-${chat.id}` }));
  active = "c1";
  nextChat = 9;
  chats.slice(3).forEach((chat) => sendChat(chat.id, { type: "state", status: chat.status, options: optionsOf(chat.id) }));
  sendChats();
  // The sample turn of c1 ends after about a second and sets it to idle. It is the active chat, so it should show the spinner.
  setTimeout(() => setStatus("c1", "running", { last: "Running pnpm test" }), 3000);

  if (params.get("alerts") === "0") return;
  const alertLater = (chatId, kind, ms) => setTimeout(() => chats.some((chat) => chat.id === chatId) && send({ type: "alert", chatId, kind }), ms);
  alertLater("c2", "waiting", 2000);
  alertLater("c3", "finished", 9000);
  alertLater("c5", "waiting", 10000);
});
