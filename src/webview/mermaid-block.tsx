import { useEffect, useState } from "react";
import { CodeBlock } from "./code-block";
import { useThemeVersion } from "./highlight";
import { Icon } from "./icons";
import { svgDataUrl, svgSize } from "./mermaid-lib";
import { renderDiagram, renderSvg, type Diagram } from "./mermaid-render";

const CACHE_LIMIT = 40;
/** A diagram shrinks to fit the panel, but not below this share of its size: the labels would be too small to read, so the block scrolls sideways instead. */
const MIN_SCALE = 0.7;
/** A thread remounts when its tab is closed and opened again, or when the webview reloads; the cache keeps its diagrams from being drawn again. */
const cache = new Map<string, Diagram>();

type DiagramLanguage = "mermaid" | "svg";

/** A `mermaid` or `svg` block of a reply. While it streams in, it shows as a code block: a half-written diagram is a syntax error. */
export function MermaidBlock({ code, language, complete }: { code: string; language: DiagramLanguage; complete: boolean }) {
  return complete ? <Rendered code={code} language={language} /> : <CodeBlock code={code} language={language} />;
}

function Rendered({ code, language }: { code: string; language: DiagramLanguage }) {
  const themeVersion = useThemeVersion();
  const key = `${themeVersion}\n${language}\n${code}`;
  const [diagram, setDiagram] = useState<{ key: string; value: Diagram } | null>(null);
  const [source, setSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const noun = language === "svg" ? "image" : "diagram";

  useEffect(() => {
    const cached = cache.get(key);
    if (cached) return setDiagram({ key, value: cached });
    let current = true;
    void (language === "svg" ? renderSvg : renderDiagram)(code).then((value) => {
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(key, value);
      if (current) setDiagram({ key, value });
    });
    return () => {
      current = false;
    };
  }, [key, code, language]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  // While the theme changes, the old diagram stays until the new one is ready.
  const value = diagram?.value;
  if (value && "error" in value) {
    return (
      <>
        <CodeBlock code={code} language={language} />
        <p className="mermaid-error" role="status">
          Could not draw this {noun}: {value.error}
        </p>
      </>
    );
  }
  const size = value && svgSize(value.svg);
  return (
    <div className={`code mermaid ${language}`}>
      <div className="code-bar">
        <span className="code-lang">{language}</span>
        <span className="code-actions">
          {copied && (
            <span className="code-flash" role="status">
              Copied
            </span>
          )}
          <button type="button" className="icon-btn" aria-label="Copy" title={`Copy the ${noun} source`} onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}>
            <Icon name={copied ? "check" : "copy"} size={14} />
          </button>
          <button type="button" className="btn ghost small" aria-pressed={source} title={source ? `Show the ${noun}` : `Show the ${noun} source`} onClick={() => setSource(!source)}>
            {source ? (language === "svg" ? "Image" : "Diagram") : "Source"}
          </button>
        </span>
      </div>
      {source ? (
        <pre>
          <code>{code}</code>
        </pre>
      ) : (
        <div className="mermaid-body" aria-busy={!value}>
          {value ? <img src={svgDataUrl(value.svg)} alt={language === "svg" ? "Image" : "Diagram"} style={size ? { width: size.width, minWidth: size.width * MIN_SCALE, aspectRatio: `${size.width} / ${size.height}` } : undefined} /> : <span className="mermaid-wait">Drawing {noun}…</span>}
        </div>
      )}
    </div>
  );
}
