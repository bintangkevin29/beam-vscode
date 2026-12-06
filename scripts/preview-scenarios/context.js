// Context scenario: `&scenario=context`. Sends `usage` for the sample chats with the categories of a real CLI store (CLI 2026.10.22-27dcf5f), and opens the popover of the active chat after 400 ms.
// `&used=<tokens>` (default 90188) and `&max=<tokens>` (default 1000000) set chat c1's window; `&used=850000` shows the amber ring, `&used=970000` the red one, `&used=300` the thin arc.
// `&none=1` sends no usage (no ring), `&open=0` does not open the popover. Chat c2 has a small window with a summarized conversation, chat c3 has no usage.
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  const used = Number(params.get("used") ?? 90188);
  const max = Number(params.get("max") ?? 1000000);
  // The shares of a real chat: rules and skills are a third of what the CLI sends before the first message.
  const shares = [
    ["system_prompt", "System prompt", 0.0228],
    ["tools", "Tool definitions", 0.0686],
    ["rules", "Rules", 0.2113],
    ["skills", "Skills", 0.2501],
    ["mcp", "MCP & dynamic tools", 0.0098],
    ["subagents", "Subagent definitions", 0.0207],
    ["conversation", "Conversation", 0.4167],
  ];
  const categories = shares.map(([id, label, share]) => ({ id, label, tokens: Math.max(1, Math.round(used * share)) }));
  if (params.get("none") !== "1") {
    sendChat("c1", { type: "usage", usage: { used, max, categories } });
    sendChat("c2", {
      type: "usage",
      usage: {
        used: 262000,
        max: 300000,
        categories: [
          { id: "system_prompt", label: "System prompt", tokens: 2950 },
          { id: "rules", label: "Rules", tokens: 33318 },
          { id: "skills", label: "Skills", tokens: 9305 },
          { id: "summarized_conversation", label: "Summarized conversation", tokens: 41000 },
          { id: "conversation", label: "Conversation", tokens: 175427 },
        ],
      },
    });
  }
  if (params.get("open") !== "0" && params.get("none") !== "1") {
    setTimeout(() => document.querySelector(".ctx-btn")?.click(), 400);
  }
});
