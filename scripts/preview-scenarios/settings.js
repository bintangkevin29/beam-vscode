// Settings scenario: `&scenario=settings`. Clicks the gear in the header after 300 ms, so the settings screen is open over chat c1. `&screen=0` leaves the screen closed, `&accent=%23rrggbb` starts with that accent color. `&on=1` starts with the co-author switch on. `&doodle=0` or `&whip=0` starts with that toggle off. The preview answers `set-coauthor` and `set-setting` with a `settings` message, so the switch flips, the Default model picker (rows from chat c1's `model` option) keeps the pick, and the CLI path field keeps what you type (Enter or blur).
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  window.previewSettings = { coauthorCommits: params.get("on") === "1", model: "", agentPath: "agent", accentColor: params.get("accent") || "", doodle: params.get("doodle") !== "0", whip: params.get("whip") !== "0" };
  setTimeout(() => send({ type: "settings", settings: window.previewSettings }), 150);
  if (params.get("screen") !== "0") setTimeout(() => document.querySelector('button[aria-label="Settings"]')?.click(), 300);
});
