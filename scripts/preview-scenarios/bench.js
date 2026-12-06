// Streams one long reply into the empty chat "c1", one chunk for each animation frame, and measures how long the frames get. Load it with `?scenario=bench&empty=1`; `scripts/bench-reply.mjs` drives it in headless Chrome and prints the result.
// `total=<n>` is the length of the reply in characters (default 30000), `size=<n>` the length of a chunk (default 100), `lines=<n>` the length of each code block (default 40), `lang=<name>` its fence name (default ts, empty for none). The result is in `window.beamBench` and in `#bench-result`.
(() => {
  const params = new URLSearchParams(location.search);
  const total = Number(params.get("total") ?? 30000);
  const size = Number(params.get("size") ?? 100);
  const lines = Number(params.get("lines") ?? 40);
  const lang = params.get("lang") ?? "ts";

  const code = (index) => Array.from({ length: lines }, (_, line) => `export function handler${index}x${line}(input: string, options: { retries: number }): Promise<string> { return fetch("/api/" + input).then((r) => r.text()); }`).join("\n");
  const section = (index) => `## Step ${index}\n\nThe parser keeps **comments** in \`src/parse.ts\` and reads [the tests](src/parse.test.ts) first. Then it walks the list:\n\n- first item with \`inline code\`\n- second item that is somewhat longer than the first one\n- third item\n\n\`\`\`${lang}\n${code(index)}\n\`\`\`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n`;
  let text = "";
  for (let index = 0; text.length < total; index++) text += section(index);
  text = text.slice(0, total);

  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  window.beamScenarios.push(async () => {
    const longTasks = [];
    new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((entry) => entry.duration))).observe({ type: "longtask", buffered: true });
    sendChat("c1", { type: "user", text: "Write a long reply.", attachments: [] });
    setStatus("c1", "running", { last: "Working…" });
    await frame();
    await frame();
    const intervals = [];
    window.beamBenchStarted = true;
    const started = performance.now();
    let last = started;
    for (let at = 0; at < text.length; at += size) {
      sendChat("c1", { type: "chunk", text: text.slice(at, at + size) });
      await frame();
      const now = performance.now();
      intervals.push(now - last);
      last = now;
    }
    await frame();
    await frame();
    const elapsed = performance.now() - started;
    const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
    const quarter = Math.max(1, Math.floor(intervals.length / 4));
    const sorted = [...intervals].sort((a, b) => a - b);
    window.beamBench = {
      chars: text.length,
      chunks: intervals.length,
      elapsedMs: Math.round(elapsed),
      // A frame is 16.7 ms when the main thread keeps up; the rest is work that did not fit.
      frameMeanMs: +mean(intervals).toFixed(1),
      frameFirstQuarterMs: +mean(intervals.slice(0, quarter)).toFixed(1),
      frameLastQuarterMs: +mean(intervals.slice(-quarter)).toFixed(1),
      frameP95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(1),
      frameMaxMs: +sorted.at(-1).toFixed(1),
      longTasks: longTasks.length,
      longTaskTotalMs: Math.round(longTasks.reduce((sum, value) => sum + value, 0)),
      longTaskMaxMs: Math.round(Math.max(0, ...longTasks)),
      domNodes: document.getElementsByTagName("*").length,
    };
    const result = document.createElement("pre");
    result.id = "bench-result";
    result.textContent = JSON.stringify(window.beamBench);
    document.body.append(result);
  });
})();
