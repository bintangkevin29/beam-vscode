import type { Attachment } from "./protocol";

export interface TokenNames {
  short: string;
  long: string;
}

export interface MessageSegment {
  token: boolean;
  text: string;
  attachment?: Attachment;
}

interface Selection {
  path: string;
  start: number;
  end: number;
}

const TERMINATORS = ",;!?)]}\"'";

function normalizePath(value: string): string {
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(value);
  const slashed = (windows ? value.replace(/\\/g, "/") : value).replace(/(.)\/+$/, "$1");
  return /^[A-Za-z]:$/.test(slashed) ? `${slashed}/` : slashed;
}

/** Windows paths compare without case, because a `file:` URI writes the drive letter in lower case. */
function pathKey(value: string): string {
  return /^[A-Za-z]:\//.test(value) ? value.toLowerCase() : value;
}

function relativeTo(file: string, rootPath: string | undefined): string | undefined {
  if (!rootPath) return undefined;
  const base = normalizePath(rootPath);
  const prefix = base.endsWith("/") ? base : `${base}/`;
  return pathKey(file).startsWith(pathKey(prefix)) ? file.slice(prefix.length) || undefined : undefined;
}

/** `fileURLToPath` is not available in the webview, so the path comes from `URL` and `decodeURIComponent`. */
function parseSelection(uri: string): Selection | undefined {
  try {
    const url = new URL(uri);
    const lines = /^#L(\d+)(?:-L(\d+))?$/.exec(url.hash);
    if (url.protocol !== "file:" || !lines) return undefined;
    const decoded = decodeURIComponent(url.pathname);
    const local = /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded;
    const start = Number(lines[1]);
    return { path: normalizePath(url.host && url.host !== "localhost" ? `//${url.host}${local}` : local), start, end: lines[2] ? Number(lines[2]) : start };
  } catch {
    return undefined;
  }
}

/** `undefined` for images and for text attachments without a file position (problems, terminal output, git diff). */
export function tokenNames(attachment: Attachment, rootPath: string | undefined): TokenNames | undefined {
  if (attachment.kind === "file") return names(normalizePath(attachment.path), attachment.folder, rootPath, "");
  if (attachment.kind !== "text") return undefined;
  const selection = parseSelection(attachment.uri);
  if (!selection) return undefined;
  return names(selection.path, false, rootPath, selection.start === selection.end ? `:${selection.start}` : `:${selection.start}-${selection.end}`);
}

function names(file: string, folder: boolean, rootPath: string | undefined, suffix: string): TokenNames | undefined {
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (!name) return undefined;
  const end = `${folder ? "/" : ""}${suffix}`;
  const result = { short: `@${name}${end}`, long: `@${relativeTo(file, rootPath) ?? file}${end}` };
  // A token cannot contain whitespace, so an attachment with a space in its path has no token and stays a chip.
  return /\s/.test(result.short + result.long) ? undefined : result;
}

/** The same file/folder (same path) or the same selection (same URI, or the same file and lines) -> true. */
export function sameReference(a: Attachment, b: Attachment): boolean {
  if (a.kind === "file") return b.kind === "file" && a.folder === b.folder && pathKey(normalizePath(a.path)) === pathKey(normalizePath(b.path));
  if (a.kind !== "text") return a === b;
  if (b.kind !== "text") return false;
  if (a.uri === b.uri) return true;
  const first = parseSelection(a.uri);
  const second = parseSelection(b.uri);
  return !!first && !!second && pathKey(first.path) === pathKey(second.path) && first.start === second.start && first.end === second.end;
}

/** Short token if it is free or already maps to the same reference, else the long token. `undefined` when the attachment has no token, or when both tokens belong to other references (a top-level file whose name a deeper file took). */
export function pickToken(attachment: Attachment, rootPath: string | undefined, tokens: ReadonlyMap<string, Attachment>): string | undefined {
  const found = tokenNames(attachment, rootPath);
  if (!found) return undefined;
  const available = (token: string) => {
    const taken = tokens.get(token);
    return !taken || sameReference(taken, attachment);
  };
  return available(found.short) ? found.short : available(found.long) ? found.long : undefined;
}

/** Whether a token that ends at `end` is complete. A `:` before a digit goes on as a line range, so `@auth.ts` is not in `@auth.ts:10-12`. */
function endsToken(text: string, end: number): boolean {
  if (end >= text.length) return true;
  const next = text.charAt(end);
  const after = text.charAt(end + 1);
  if (/\s/.test(next)) return true;
  if (next === ".") return !after || /\s/.test(after);
  if (next === ":") return !/\d/.test(after);
  return TERMINATORS.includes(next);
}

/** Occurrences of the known tokens in the text, longest token first, no overlaps, sorted by start. A token matches only at the start of the text or after whitespace, and only before the end of the text, whitespace, or sentence punctuation. */
export function findTokens(text: string, tokens: Iterable<string>): Array<{ start: number; end: number; token: string }> {
  const sorted = [...new Set(tokens)].filter((token) => token.length > 1 && token.startsWith("@")).sort((a, b) => b.length - a.length);
  const found: Array<{ start: number; end: number; token: string }> = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !/\s/.test(text.charAt(at - 1))) continue;
    const token = sorted.find((candidate) => text.startsWith(candidate, at) && endsToken(text, at + candidate.length));
    if (!token) continue;
    found.push({ start: at, end: at + token.length, token });
    at += token.length - 1;
  }
  return found;
}

/** Segments for the mirror and for a user message: plain text pieces and token pieces in order. Concatenating `text` of all segments gives the input back. */
export function segments(text: string, tokens: Iterable<string>): Array<{ token: boolean; text: string }> {
  const parts: Array<{ token: boolean; text: string }> = [];
  let at = 0;
  for (const { start, end } of findTokens(text, tokens)) {
    if (start > at) parts.push({ token: false, text: text.slice(at, start) });
    parts.push({ token: true, text: text.slice(start, end) });
    at = end;
  }
  if (at < text.length) parts.push({ token: false, text: text.slice(at) });
  return parts;
}

/** Inserts `text` at [from, to) of `value`, with a space before it unless the text before is whitespace or the start, and a space after it unless whitespace follows. The caret goes after the token and its trailing space, and after an existing space that follows, but not past a line break. */
export function insertAt(value: string, from: number, to: number, text: string): { value: string; caret: number } {
  const start = Math.min(Math.max(from, 0), value.length);
  const before = value.slice(0, start);
  const after = value.slice(Math.min(Math.max(to, start), value.length));
  const lead = start > 0 && !/\s/.test(before.slice(-1)) ? " " : "";
  const trail = after && /\s/.test(after.charAt(0)) ? "" : " ";
  const skip = after.charAt(0) === " " ? 1 : 0;
  const inserted = lead + text + trail;
  return { value: before + inserted + after, caret: before.length + inserted.length + skip };
}

/** For Backspace with a collapsed caret: the range of the known token that ends at the caret, or ends one space before it, so the whole token goes. */
export function tokenBeforeCaret(value: string, caret: number, tokens: Iterable<string>): { start: number; end: number } | undefined {
  for (const { start, end } of findTokens(value, tokens)) {
    if (end === caret || (end + 1 === caret && value.charAt(end) === " ")) return { start, end: caret };
  }
  return undefined;
}

/** The attachments whose token occurs in the text, each once, in order of first occurrence. */
export function usedAttachments(text: string, tokens: ReadonlyMap<string, Attachment>): Attachment[] {
  const used: Attachment[] = [];
  for (const { token } of findTokens(text, tokens.keys())) {
    const attachment = tokens.get(token);
    if (attachment && !used.some((other) => sameReference(other, attachment))) used.push(attachment);
  }
  return used;
}

/** Splits a user message into segments, and tells which attachments became tokens in the text and which stay chips. */
export function userMessageParts(text: string, attachments: Attachment[], rootPath: string | undefined): { segments: MessageSegment[]; chips: Attachment[] } {
  const named = attachments.flatMap((attachment) => {
    const found = tokenNames(attachment, rootPath);
    return found ? [{ attachment, ...found }] : [];
  });
  const tokens = new Map<string, Attachment>();
  for (const { attachment, long } of named) if (!tokens.has(long)) tokens.set(long, attachment);
  const longUsed = new Set(findTokens(text, tokens.keys()).map(({ token }) => token));
  for (const { attachment, short, long } of named) {
    // Two files can share a short token. The one whose long token is in the text got the long token, because the short one was taken.
    const shared = named.some((other) => other.short === short && !sameReference(other.attachment, attachment));
    if (!tokens.has(short) && !(shared && longUsed.has(long))) tokens.set(short, attachment);
  }
  const parts = segments(text, tokens.keys()).map((part): MessageSegment => {
    const attachment = part.token ? tokens.get(part.text) : undefined;
    return attachment ? { ...part, attachment } : part;
  });
  const used = parts.flatMap((part) => part.attachment ?? []);
  return { segments: parts, chips: attachments.filter((attachment) => !used.some((other) => sameReference(other, attachment))) };
}
