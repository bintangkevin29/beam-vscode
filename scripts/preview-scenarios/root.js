// Root scenario: `&scenario=root&source=<source>` opens the All agents menu, which has the item "Change agent root…".
// `source=detected` (default), `source=setting` or `source=workspace-folder` changes the root's tooltip; the chip below the input box and the menu item both post `pick-root`.
window.beamScenarios.push(() => {
  const source = new URLSearchParams(location.search).get("source") ?? "detected";
  const rootInfo = source === "detected" ? { path: "/work/monorepo", source, marker: "nx.json" } : { path: "/work/monorepo", source };
  send({ type: "chats", chats, active, root: rootInfo, apiKey: true, instance: "preview" });
  // The header renders after the scenario runs.
  setTimeout(() => document.querySelector('button[title="All agents"]')?.click(), 300);
});
