import { Children, createContext, isValidElement, memo, useContext, useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./code-block";
import { FileLink } from "./file-link";
import { isFilePath, splitBlocks } from "./markdown-lib";
import { isClosedFence, isMermaid, isSvg } from "./mermaid-lib";
import { MermaidBlock } from "./mermaid-block";

type HastNode = NonNullable<ExtraProps["node"]>["children"][number];

/** The text that `Markdown` renders, so that a block can tell whether its closing fence has arrived. */
const Source = createContext("");

/** Set inside a file link, so the inline code of a path there does not link the same file again. */
const InLink = createContext(false);

const components: Components = {
  pre({ node }) {
    const source = useContext(Source);
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") return null;
    const classes = Array.isArray(code.properties.className) ? code.properties.className.map(String) : [];
    const language = classes.find((name) => name.startsWith("language-"))?.slice("language-".length) ?? "";
    const text = textOf(code).replace(/\n$/, "");
    const diagram = isMermaid(language) ? "mermaid" : isSvg(text, language) ? "svg" : undefined;
    if (!diagram) return <CodeBlock code={text} language={language} />;
    const { start, end } = node?.position ?? {};
    const block = start?.offset !== undefined && end?.offset !== undefined ? source.slice(start.offset, end.offset) : "";
    return <MermaidBlock code={text} language={diagram} complete={isClosedFence(block)} />;
  },
  a({ href, children }) {
    const inLink = useContext(InLink);
    if (!href || href.startsWith("#")) return <span>{children}</span>;
    // A link inside a link is invalid HTML: the code link of a path already opens the file.
    if (!isFileReference(href)) return <a href={href}>{children}</a>;
    if (inLink) return <span>{children}</span>;
    return (
      <InLink.Provider value={true}>
        <FileLink path={filePath(href)}>{children}</FileLink>
      </InLink.Provider>
    );
  },
  // Only inline code reaches this: `pre` above renders a whole block itself.
  code({ children }) {
    const inLink = useContext(InLink);
    const parts = Children.toArray(children);
    const text = parts.length === 1 && typeof parts[0] === "string" ? parts[0] : undefined;
    // ponytail: a dotted word such as `beam.agentRoot` looks like a path here; the click then only warns. Require a known extension if that noise matters.
    if (text && !inLink && isFilePath(text)) return <FileLink path={text}><code className="inline-code">{text}</code></FileLink>;
    return <code className="inline-code">{children}</code>;
  },
  table({ children }) {
    return (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    );
  },
};

/** Styled by `.prose` (and its legacy name `.message`) in markdown.css: wrap it in one of them. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => splitBlocks(text), [text]);
  return blocks.map((block, index) => <MarkdownBlock key={index} text={block} />);
});

/** A block that did not change is not parsed and rendered again while the reply streams in; only the last one is. */
const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return (
    <Source.Provider value={text}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={urlTransform}>
        {text}
      </ReactMarkdown>
    </Source.Provider>
  );
});

/** Renders `code` spans in a tool call title such as ``Edit `src/chat.ts` ``. */
export function InlineCode({ text }: { text: string }) {
  return text.split("`").map((part, index) =>
    index % 2 === 1 ? (
      <code key={index} className="inline-code">
        {part}
      </code>
    ) : (
      part
    ),
  );
}

function textOf(node: HastNode): string {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}

/** react-markdown removes `file:` URLs by default; `FileLink` handles them without an `href`. */
function urlTransform(url: string): string {
  return url.startsWith("file:") ? url : defaultUrlTransform(url);
}

function isFileReference(href: string): boolean {
  return href.startsWith("file:") || /^[a-z]:[\\/]/i.test(href) || !/^[a-z][a-z0-9+.-]*:/i.test(href);
}

function filePath(href: string): string {
  const path = href.replace(/^file:\/\//, "");
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}
