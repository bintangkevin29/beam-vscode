// History scenario: `&scenario=history`. Sends `show-history` after 600 ms, as `beam.showHistory` does, so the popover opens by itself. The default list has two chats that are open (c1 and c3, marked "open"), one without a title, and every day group.
// `&state=empty` answers with no chats, `&state=error` with an error and a retry that works the second time, `&state=slow` takes 4 s, `&state=many` lists 40 chats. `&idle=1` sets every chat to idle; otherwise the sample chats run, and chats that are not open cannot load. `&busy=1` sets c2 to running. `&open=0` does not open the popover.
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  const state = params.get("state");
  const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const answer = (message) => send({ type: "history", ...message });
  let tries = 0;
  if (state === "slow") window.beamHistoryDelay = 4000;
  if (state === "empty") window.beamHistory = () => answer({ chats: [] });
  if (state === "error") {
    window.beamHistory = () => {
      if (tries++) return window.beamHistoryDefault();
      answer({ chats: [], error: "Couldn't list the chats: the Cursor CLI did not answer session/list in time." });
    };
  }
  if (state === "many") {
    const topics = ["auth middleware", "rate limiting", "nx affected", "focus trap", "session store", "deploy pipeline", "flaky tests", "token refresh"];
    window.beamHistory = () => answer({ chats: Array.from({ length: 40 }, (_, index) => ({ sessionId: `session-m${index}`, title: `Chat ${index + 1} about ${topics[index % topics.length]}`, updatedAt: ago(index * index * 20), current: false })) });
  }
  if (params.get("idle") === "1") chats.forEach((chat) => setStatus(chat.id, "idle", { waiting: false, last: "Done" }));
  if (params.get("busy") === "1") setStatus("c2", "running", { last: "Running pnpm test", waiting: false });
  if (params.get("open") !== "0") setTimeout(() => send({ type: "show-history" }), 600);
});
