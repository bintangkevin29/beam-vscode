// Replaces the sample chat "c1" with a reply that has mermaid blocks: a flowchart, a sequence diagram, a state diagram, an invalid diagram (falls back to a code block with a note), SVG images (an `svg` block and an `xml` block without `xmlns`, both on a checkered backdrop, and an `svg` block with no `<svg>` element that falls back to a code block), a block with no closing fence (a reply that was cut off) and a plain `text` block (no Apply button).
// Load it with `?scenario=mermaid`. `stream=1` streams the reply in chunks: a diagram shows as a code block until its closing fence arrives. `at=<n>` cuts the reply after n characters, so a block that is still arriving stays still (try 150). Try it in four themes (`theme=`) and at `width=340`.
(() => {
  const params = new URLSearchParams(location.search);
  const streaming = params.get("stream") === "1";
  const at = Number(params.get("at")) || undefined;

  const reply = [
    "Here is the flow of a prompt through beam:",
    "",
    "```mermaid",
    "flowchart LR",
    "  User[User] --> Panel[Chat panel]",
    "  Panel -->|prompt| Controller[ChatController]",
    "  Controller -->|session/prompt| CLI[agent acp]",
    "  CLI -->|session/update| Controller",
    "  Controller -->|chunk| Panel",
    "  subgraph review [Edit review]",
    "    Snapshot --> Changes[Changes card]",
    "  end",
    "  Controller --> Snapshot",
    "```",
    "",
    "And the permission round trip:",
    "",
    "```mermaid",
    "sequenceDiagram",
    "  participant U as User",
    "  participant B as beam",
    "  participant C as CLI",
    "  C->>B: session/request_permission",
    "  B->>U: permission card",
    "  U->>B: Allow",
    "  B-->>C: selected option",
    "  Note over C: the tool runs",
    "```",
    "",
    "The states of a chat:",
    "",
    "```mermaid",
    "stateDiagram-v2",
    "  [*] --> idle",
    "  idle --> running: prompt",
    "  running --> waiting: permission",
    "  waiting --> running: answer",
    "  running --> idle: end_turn",
    "```",
    "",
    "An invalid diagram, which the agent writes now and then:",
    "",
    "```mermaid",
    "flowchart LR",
    "  A --> --> B[",
    "```",
    "",
    "An SVG image with black strokes and no background, on the checkered backdrop:",
    "",
    "```svg",
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90">',
    '  <rect x="10" y="10" width="60" height="40" rx="6" fill="none" stroke="#000" stroke-width="3"/>',
    '  <circle cx="115" cy="45" r="30" fill="#3ccdcf" stroke="#000" stroke-width="3"/>',
    '  <text x="40" y="76" font-size="12" text-anchor="middle" fill="#000">box</text>',
    "</svg>",
    "```",
    "",
    "An `xml` block without `xmlns`, drawn too:",
    "",
    "```xml",
    '<svg viewBox="0 0 120 40">',
    '  <line x1="10" y1="20" x2="110" y2="20" stroke="#fff" stroke-width="4"/>',
    "</svg>",
    "```",
    "",
    "An `svg` block with no `<svg>` element:",
    "",
    "```svg",
    '<circle r="4"/>',
    "```",
    "",
    "A plain block, with no Apply button:",
    "",
    "```text",
    "apps/",
    "  web/",
    "    src/main.ts",
    "```",
    "",
    "A diagram that never got its closing fence:",
    "",
    "```mermaid",
    "flowchart TD",
    "  A --> B",
  ].join("\n");

  window.beamScenarios.push(() => {
    clearInterval(timers.get("c1"));
    timers.delete("c1");
    sendChat("c1", { type: "reset" });
    sendChat("c1", { type: "user", text: "Draw how a prompt moves through beam." });
    if (!streaming) {
      sendChat("c1", { type: "chunk", text: reply.slice(0, at) });
      if (at) return setStatus("c1", "running", { last: "Working…" });
      sendChat("c1", { type: "turn-end", stopReason: "end_turn" });
      setStatus("c1", "idle", { last: "Done" });
      return;
    }
    setStatus("c1", "running", { last: "Working…" });
    stream("c1", reply, () => {
      sendChat("c1", { type: "turn-end", stopReason: "end_turn" });
      setStatus("c1", "idle", { last: "Done" });
    });
  });
})();
