// Measures what one streamed chunk costs for a long reply: the markdown pipeline and the Shiki highlight.
// Run: npx tsx scripts/bench-reply.mts
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

const code = (n: number) =>
  Array.from({ length: n }, (_, i) => `export function handler${i}(input: string, options: { retries: number }): Promise<string> { return fetch("/api/" + input).then((r) => r.text()); } // line ${i}`).join("\n");
const section = (i: number) =>
  `## Step ${i}\n\nThe parser keeps **comments** in \`src/parse.ts\` and reads [the tests](file:///a/b.ts) first. Then it walks the list:\n\n- first item with \`inline code\`\n- second item that is somewhat longer than the first one\n- third item\n\n\`\`\`ts\n${code(40)}\n\`\`\`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n`;

const full = Array.from({ length: 40 }, (_, i) => section(i)).join("");
const render = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, text));

const time = (fn: () => unknown, runs = 5) => {
  fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)]!;
};

console.log(`full reply: ${full.length} chars`);
for (const size of [5_000, 20_000, 50_000, 100_000, full.length]) {
  console.log(`markdown, whole text, ${String(size).padStart(7)} chars: ${time(() => render(full.slice(0, size))).toFixed(1)} ms`);
}

const shiki = await createHighlighterCore({ themes: [import("shiki/themes/dark-plus.mjs")], langs: [import("shiki/langs/typescript.mjs")], engine: createJavaScriptRegexEngine({ forgiving: true }) });
for (const lines of [20, 100, 400]) {
  const text = code(lines);
  console.log(`shiki, one block of ${String(lines).padStart(3)} lines (${text.length} chars): ${time(() => shiki.codeToTokensBase(text, { lang: "typescript", theme: "dark-plus" })).toFixed(1)} ms`);
}
