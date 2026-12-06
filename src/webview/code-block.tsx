import { Fragment, memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ThemedToken } from "shiki/core";
import { splitPath } from "./cards-logic";
import { Stat } from "./cards-parts";
import { indentWidth, isDiffBlock, markRanges, parseDiff, pathLanguage, type DiffFile, type DiffRow } from "./diff-lib";
import { FileIcon } from "./file-icon";
import { FileLink } from "./file-link";
import { highlight, useThemeVersion } from "./highlight";
import { Icon } from "./icons";
import { canApply } from "./mermaid-lib";
import { useChatId } from "./util";
import { post } from "./vscode";

const ITALIC = 1;
const BOLD = 2;
const UNDERLINE = 4;
const STRIKETHROUGH = 8;

/** A longer diff shows this many rows and a button for the rest. A diff that is only a few rows longer shows whole. */
const COLLAPSED_ROWS = 24;
const COLLAPSE_SLACK = 6;
/** In columns. A deeper indent would leave too little width for a wrapped line in a narrow panel. */
const MAX_HANGING_INDENT = 24;

type Highlighted = { source: string; tokens: ThemedToken[][] };
type StyledToken = Pick<ThemedToken, "content" | "color" | "fontStyle">;

/** A fenced block of a reply. A `diff` or `patch` block gets the diff view. */
export function CodeBlock({ code, language }: { code: string; language: string }) {
  return isDiffBlock(code, language) ? <DiffBlock code={code} language={language} /> : <PlainCode code={code} language={language} />;
}

/** While a reply streams in, a block highlights at most this often. A long block takes tens of milliseconds to highlight and to draw, and the text after the highlighted part shows as plain text in between. */
const HIGHLIGHT_INTERVAL_MS = 250;

/** The result can belong to an older `code` while a reply streams in, so the caller checks `source`. */
function useHighlight(code: string, language: string): Highlighted | null {
  const themeVersion = useThemeVersion();
  const [highlighted, setHighlighted] = useState<Highlighted | null>(null);
  const last = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!language) return;
    let current = true;
    const run = () => {
      last.current = performance.now();
      void highlight(code, language).then((tokens) => current && setHighlighted(tokens && { source: code, tokens }));
    };
    const wait = last.current === undefined ? 0 : Math.max(0, last.current + HIGHLIGHT_INTERVAL_MS - performance.now());
    const timer = wait > 0 ? setTimeout(run, wait) : undefined;
    if (!timer) run();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [code, language, themeVersion]);
  return language ? highlighted : null;
}

/** Its own component so that the spans of a long block are not reconciled again for each new character of the text after them. */
const HighlightedLines = memo(function HighlightedLines({ tokens }: { tokens: ThemedToken[][] }) {
  return tokens.map((line, index) => (
    <span key={index}>
      {index > 0 && "\n"}
      {line.map((token, tokenIndex) => (
        <span key={tokenIndex} style={tokenStyle(token)}>
          {token.content}
        </span>
      ))}
    </span>
  ));
});

function PlainCode({ code, language }: { code: string; language: string }) {
  const highlighted = useHighlight(code, language);
  const [wrap, setWrap] = useState(false);
  // While a reply streams in, the newest characters show as plain text until the next highlight finishes.
  const shown = highlighted && code.startsWith(highlighted.source) ? highlighted : null;
  return (
    <div className="code" data-wrap={wrap || undefined}>
      <div className="code-bar">
        <span className="code-lang">{language || "text"}</span>
        <CodeActions code={code} language={language} wrap={wrap} onWrap={() => setWrap(!wrap)} />
      </div>
      <pre>
        <code>
          {shown ? <HighlightedLines tokens={shown.tokens} /> : code}
          {shown && code.slice(shown.source.length)}
        </code>
      </pre>
    </div>
  );
}

function DiffBlock({ code, language }: { code: string; language: string }) {
  const diff = useMemo(() => parseDiff(code), [code]);
  const [wrap, setWrap] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const multi = diff.files.length > 1;
  const single = multi ? undefined : diff.files[0];
  const total = diff.files.reduce((sum, file) => sum + file.rows.length + (multi ? 1 : 0), 0);
  const collapsible = total > COLLAPSED_ROWS + COLLAPSE_SLACK;
  let budget = collapsible && !expanded ? COLLAPSED_ROWS : Infinity;
  const limits = diff.files.map((file) => {
    const limit = Math.min(file.rows.length + (multi ? 1 : 0), budget);
    budget -= limit;
    return limit;
  });
  const digits = diff.maxLine ? String(diff.maxLine).length : 0;
  return (
    <div className="code diff" data-wrap={wrap || undefined} data-clipped={(collapsible && !expanded) || undefined}>
      <div className="code-bar">
        {single?.path ? <FileTitle file={single} /> : <span className="code-lang">{multi ? `${diff.files.length} files` : language || "diff"}</span>}
        <Stat added={diff.added} removed={diff.removed} />
        <CodeActions code={code} language={language} wrap={wrap} onWrap={() => setWrap(!wrap)} />
      </div>
      <div className="diff-body" data-numbers={digits > 0 || undefined} style={{ "--diff-digits": digits } as CSSProperties}>
        <div className="diff-rows">
          {diff.files.map((file, index) => limits[index]! > 0 && <DiffFileRows key={index} file={file} head={multi} limit={limits[index]!} />)}
        </div>
      </div>
      {collapsible && (
        <button type="button" className="code-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Icon name="chevDown" size={13} />
          {expanded ? "Show less" : `Show ${total - COLLAPSED_ROWS} more lines`}
        </button>
      )}
    </div>
  );
}

/** The diff of an edit card: hunks without file headers, from the turn's before and after copies. `path` only picks the syntax colors. */
export function InlineDiff({ patch, path }: { patch: string; path: string }) {
  const file = useMemo(() => {
    const parsed = parseDiff(patch);
    const first = parsed.files[0];
    return first && { file: { ...first, path }, digits: parsed.maxLine ? String(parsed.maxLine).length : 0 };
  }, [patch, path]);
  const [expanded, setExpanded] = useState(false);
  if (!file) return null;
  const total = file.file.rows.length;
  const collapsible = total > COLLAPSED_ROWS + COLLAPSE_SLACK;
  const limit = collapsible && !expanded ? COLLAPSED_ROWS : total;
  return (
    <div className="diff inline-diff" data-clipped={(collapsible && !expanded) || undefined}>
      <div className="diff-body" data-numbers={file.digits > 0 || undefined} style={{ "--diff-digits": file.digits } as CSSProperties}>
        <div className="diff-rows">
          <DiffFileRows file={file.file} head={false} limit={limit} />
        </div>
      </div>
      {collapsible && (
        <button type="button" className="code-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Icon name="chevDown" size={13} />
          {expanded ? "Show less" : `Show ${total - COLLAPSED_ROWS} more lines`}
        </button>
      )}
    </div>
  );
}

/** Each side of a file is highlighted as one text, so a string or a comment that spans lines keeps its color. */
function DiffFileRows({ file, head, limit }: { file: DiffFile; head: boolean; limit: number }) {
  const language = pathLanguage(file.path);
  const before = useHighlight(file.removed ? file.oldLines.join("\n") : "", file.removed ? language : "");
  const after = useHighlight(file.newLines.join("\n"), language);
  return (
    <>
      {head && (
        <div className="diff-file">
          <FileTitle file={file} />
          <Stat added={file.added} removed={file.removed} />
        </div>
      )}
      {file.rows.slice(0, head ? limit - 1 : limit).map((row, index) => (
        <DiffLine key={index} row={row} tokens={row.index === undefined ? undefined : (row.type === "del" ? before : after)?.tokens[row.index]} />
      ))}
    </>
  );
}

const SIGNS: Record<DiffRow["type"], string> = { add: "+", del: "−", ctx: "", hunk: "", note: "" };

function DiffLine({ row, tokens }: { row: DiffRow; tokens?: StyledToken[] }) {
  if (row.type === "hunk" || row.type === "note") {
    return (
      <div className="diff-row" data-type={row.type} title={row.type === "hunk" ? [row.text, row.section].filter(Boolean).join(" ") : undefined}>
        <span className="diff-ln" />
        <span className="diff-sign" />
        <span className="diff-code">
          {row.text}
          {row.section && <span className="diff-section"> {row.section}</span>}
        </span>
      </div>
    );
  }
  // The highlight of an older text while a reply streams in.
  const current = tokens && tokens.map((token) => token.content).join("") === row.text ? tokens : [{ content: row.text }];
  // A changed word can span several tokens; one span for the run keeps its background in one piece.
  const runs: Array<{ marked: boolean; parts: Array<{ token: StyledToken; text: string }> }> = [];
  for (const part of markRanges(current, row.words ?? [])) {
    const last = runs.at(-1);
    if (last?.marked === part.marked) last.parts.push(part);
    else runs.push({ marked: part.marked, parts: [part] });
  }
  const indent = Math.min(indentWidth(row.text), MAX_HANGING_INDENT);
  return (
    <div className="diff-row" data-type={row.type}>
      <span className="diff-ln">{row.line}</span>
      <span className="diff-sign">{SIGNS[row.type]}</span>
      <span className="diff-code" style={indent ? ({ "--diff-indent": `${indent}ch` } as CSSProperties) : undefined}>
        {runs.map((run, runIndex) => {
          const parts = run.parts.map((part, index) => (
            <span key={index} style={tokenStyle(part.token)}>
              {part.text}
            </span>
          ));
          return run.marked ? (
            <span key={runIndex} className="diff-word">
              {parts}
            </span>
          ) : (
            <Fragment key={runIndex}>{parts}</Fragment>
          );
        })}
      </span>
    </div>
  );
}

const STATUS_TAGS: Record<Exclude<DiffFile["status"], "modified">, { label: string; className: string }> = {
  added: { label: "new", className: "tag new" },
  deleted: { label: "deleted", className: "tag del" },
  renamed: { label: "renamed", className: "tag muted" },
};

function FileTitle({ file }: { file: DiffFile }) {
  const path = file.path ?? "";
  if (!path) return <span className="code-lang">changes</span>;
  const { name, dir } = splitPath(path, undefined);
  const tag = file.status === "modified" ? undefined : STATUS_TAGS[file.status];
  const title = file.status === "renamed" ? `${file.oldPath} → ${file.newPath}` : path;
  return (
    <span className="code-file">
      <FileIcon name={name} size={16} />
      <span className="fname" title={title}>
        {file.status === "deleted" ? (
          name
        ) : (
          <FileLink path={file.firstChange ? `${path}#L${file.firstChange}` : path} title={title}>
            {name}
          </FileLink>
        )}
      </span>
      {dir && (
        <span className="fdir" title={title}>
          {dir}
        </span>
      )}
      {tag && <span className={tag.className}>{tag.label}</span>}
    </span>
  );
}

function CodeActions({ code, language, wrap, onWrap }: { code: string; language: string; wrap: boolean; onWrap: () => void }) {
  const chatId = useChatId();
  const [done, setDone] = useState<"Copied" | "Inserted" | null>(null);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 1200);
    return () => clearTimeout(timer);
  }, [done]);

  return (
    <span className="code-actions">
      {done && (
        <span className="code-flash" role="status">
          {done}
        </span>
      )}
      <button type="button" className="icon-btn" aria-pressed={wrap} aria-label="Wrap lines" title={wrap ? "Keep long lines on one line" : "Wrap long lines"} onClick={onWrap}>
        <Icon name="wrap" size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Copy"
        title="Copy"
        onClick={() => {
          void navigator.clipboard.writeText(code);
          setDone("Copied");
        }}
      >
        <Icon name={done === "Copied" ? "check" : "copy"} size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Insert"
        title="Insert at the cursor in the editor"
        onClick={() => {
          post({ type: "insert-code", code });
          setDone("Inserted");
        }}
      >
        <Icon name={done === "Inserted" ? "check" : "cursor"} size={14} />
      </button>
      {canApply(language) && (
        <button type="button" className="btn ghost small" title="Switch to Agent mode and ask the agent to apply this code to its file" onClick={() => post({ type: "apply-code", chatId, code, language })}>
          Apply
        </button>
      )}
    </span>
  );
}

function tokenStyle(token: Pick<ThemedToken, "color" | "fontStyle">): CSSProperties | undefined {
  if (!token.color && !token.fontStyle) return undefined;
  const fontStyle = token.fontStyle ?? 0;
  const decorations = [fontStyle & UNDERLINE && "underline", fontStyle & STRIKETHROUGH && "line-through"].filter(Boolean).join(" ");
  return {
    color: token.color,
    fontStyle: fontStyle & ITALIC ? "italic" : undefined,
    fontWeight: fontStyle & BOLD ? "bold" : undefined,
    textDecoration: decorations || undefined,
  };
}
