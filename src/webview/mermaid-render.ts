import { themeVariables, type MermaidColors } from "./mermaid-lib";

export type Diagram = { svg: string } | { error: string };

// Mermaid is large, so it loads with the first diagram.
const mermaid = () => import("mermaid").then((module) => module.default);

let queue: Promise<unknown> = Promise.resolve();
let counter = 0;
let pixel: CanvasRenderingContext2D | null | undefined;

/** One at a time: Mermaid measures text in the document, and renders that overlap disturb each other. */
export function renderDiagram(code: string): Promise<Diagram> {
  const result = queue.then(() => render(code));
  queue = result.catch(() => undefined);
  return result;
}

/** The HTML parser takes SVG as a page takes inline SVG: without `xmlns` and with small mistakes. A parsed document runs no script and loads nothing. The serializer adds the `xmlns` that an `<img>` needs to draw the SVG. */
export async function renderSvg(code: string): Promise<Diagram> {
  const svg = new DOMParser().parseFromString(code, "text/html").querySelector("svg");
  return svg ? { svg: new XMLSerializer().serializeToString(svg) } : { error: "no <svg> element" };
}

async function render(code: string): Promise<Diagram> {
  const id = `beam-mermaid-${++counter}`;
  try {
    const lib = await mermaid();
    const colors = readColors();
    lib.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "base",
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      fontFamily: colors.font,
      themeVariables: themeVariables(colors),
    });
    return { svg: (await lib.render(id, code)).svg };
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)).split("\n").find((line) => line.trim()) ?? "Invalid diagram" };
  } finally {
    document.getElementById(`d${id}`)?.remove();
  }
}

function readColors(): MermaidColors {
  const style = getComputedStyle(document.body);
  const token = (name: string, fallback: string) => resolveColor(style.getPropertyValue(name), fallback);
  const dark = !document.body.classList.contains("vscode-light") && !document.body.classList.contains("vscode-high-contrast-light");
  return {
    background: token("--beam-code-bg", dark ? "#1f1f1f" : "#ffffff"),
    text: token("--beam-text", dark ? "#cccccc" : "#333333"),
    muted: token("--beam-muted", "#888888"),
    surface: token("--beam-surface", dark ? "#252526" : "#f3f3f3"),
    surface2: token("--beam-surface-2", dark ? "#2d2d2d" : "#ececec"),
    border: token("--beam-border-strong", "#888888"),
    accent: token("--beam-accent-solid", "#3ccdcf"),
    onAccent: token("--beam-on-accent", "#042a2b"),
    font: style.getPropertyValue("--beam-sans").trim() || "sans-serif",
    dark,
  };
}

/** Mermaid does color math on its theme variables and cannot parse `color-mix()` or `var()`, so the browser turns the value into a plain color. */
function resolveColor(value: string, fallback: string): string {
  pixel ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pixel || !value.trim()) return fallback;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = "#000000";
  pixel.fillStyle = value.trim();
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data as unknown as [number, number, number, number];
  return a === 255 ? `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)})`;
}
