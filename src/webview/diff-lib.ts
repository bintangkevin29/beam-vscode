import { diffWordsWithSpace } from "diff";

/** A character range `[start, end)` of a line. */
export type Range = readonly [number, number];

export interface DiffRow {
  type: "add" | "del" | "ctx" | "hunk" | "note";
  /** The line without its `+`, `-` or space, the `@@ … @@` part of a hunk header, or the text of a note. */
  text: string;
  /** The text after the second `@@` of a hunk header: often the function or the heading that the hunk is in. */
  section?: string;
  /** The gutter number: the old line for `del`, the new line for `add` and `ctx`. Missing when no hunk header gave a start. */
  line?: number;
  /** The line's index in its file's `oldLines` (`del`) or `newLines` (`add`, `ctx`), for the syntax highlight. */
  index?: number;
  /** The ranges that differ from the paired removed or added line. */
  words?: Range[];
}

export interface DiffFile {
  oldPath?: string;
  newPath?: string;
  /** The new path, or the old one for a deleted file. */
  path?: string;
  status: "modified" | "added" | "deleted" | "renamed";
  rows: DiffRow[];
  added: number;
  removed: number;
  /** The line of the new file where the first change is. */
  firstChange?: number;
  /** The context and removed lines, and the context and added lines, in order: the two sides that get highlighted. */
  oldLines: string[];
  newLines: string[];
}

export interface ParsedDiff {
  files: DiffFile[];
  added: number;
  removed: number;
  /** The largest gutter number, for the width of the gutter. */
  maxLine: number;
}

const HUNK = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@+ ?(.*)$/;
const LOOSE_HUNK = /^@@(?:.*?@@)? ?(.*)$/;
const GIT_HEADER = /^diff --git (?:"?a\/(.+?)"? "?b\/(.+?)"?|.*)$/;
const EXTENDED_HEADER = /^(index |new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index|rename from |rename to |copy from |copy to )/;

/** A `diff` or `patch` block, or a block without a language that starts like a unified diff. */
export function isDiffBlock(code: string, language: string): boolean {
  const name = language.toLowerCase();
  if (name === "diff" || name === "patch") return true;
  return !name && (/^diff --git /.test(code) || /^--- .*\n\+\+\+ .*\n@@ /.test(code));
}

/** The name that `highlight` gets for a file: its extension, or the whole name for `Dockerfile` and `Makefile`. */
export function pathLanguage(path: string | undefined): string {
  const name = path?.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : name;
}

/** Candidate language names for a fenced block's info string, in lookup order: the string itself, then the language or file extension from `start:end:path`, `lang:path` or `path`. */
export function fenceLanguages(fence: string): string[] {
  const raw = fence.trim().toLowerCase();
  if (!raw) return [];
  const names = [raw];
  const add = (name: string) => {
    if (name && !names.includes(name)) names.push(name);
  };
  const body = raw.replace(/^\d+(?::\d+)?:/, "").replace(/:\d+(?:-\d+)?$/, "");
  const colon = body.indexOf(":");
  if (colon > 0 && !/^[a-z]:[\\/]/.test(body)) {
    add(body.slice(0, colon));
    add(pathLanguage(body.slice(colon + 1)));
  } else {
    add(pathLanguage(body));
  }
  return names;
}

/** Agents write diffs by hand, so the parser is lenient: wrong hunk counts, missing headers, `@@` without numbers and context lines without their space all render. */
export function parseDiff(code: string): ParsedDiff {
  const lines = code.split(/\r?\n/);
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let hasHeader = false;
  let oldLine: number | undefined;
  let newLine: number | undefined;
  let oldLeft = 0;
  let newLeft = 0;

  const start = (): DiffFile => {
    file = { status: "modified", rows: [], added: 0, removed: 0, oldLines: [], newLines: [] };
    files.push(file);
    hasHeader = false;
    oldLine = newLine = undefined;
    oldLeft = newLeft = 0;
    return file;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const next = lines[index + 1];
    const inHunk = oldLeft > 0 || newLeft > 0;

    const git = GIT_HEADER.exec(line);
    if (git) {
      const current = start();
      hasHeader = true;
      if (git[1]) current.oldPath = git[1];
      if (git[2]) current.newPath = git[2];
      continue;
    }
    if (file && hasHeader && file.rows.length === 0 && EXTENDED_HEADER.test(line)) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("rename from ")) file.oldPath = line.slice("rename from ".length);
      else if (line.startsWith("rename to ")) file.newPath = line.slice("rename to ".length);
      continue;
    }
    const fileHeader = line.startsWith("--- ") && next?.startsWith("+++ ") && (!inHunk || (/^--- (a\/|\/dev\/null)/.test(line) && /^\+\+\+ (b\/|\/dev\/null)/.test(next)));
    if (fileHeader) {
      const current = file && hasHeader && file.rows.length === 0 ? file : start();
      hasHeader = true;
      const before = headerPath(line, "a/");
      const after = headerPath(next!, "b/");
      if (before === null) current.status = "added";
      else current.oldPath = before;
      if (after === null) current.status = "deleted";
      else current.newPath = after;
      index++;
      continue;
    }
    // While a reply streams in, a file header can arrive one line at a time.
    if (!inHunk && next === undefined && line.startsWith("--- ") && (/^--- (a\/|\/dev\/null)/.test(line) || !file?.rows.length)) continue;

    const current = file ?? start();
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLine = Number(hunk[3]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      current.rows.push({ type: "hunk", text: line.slice(0, line.length - hunk[5]!.length).trimEnd(), section: hunk[5] || undefined });
      continue;
    }
    const loose = line.startsWith("@@") ? LOOSE_HUNK.exec(line) : null;
    if (loose) {
      oldLine = newLine = undefined;
      oldLeft = newLeft = 0;
      current.rows.push({ type: "hunk", text: line.slice(0, line.length - loose[1]!.length).trimEnd(), section: loose[1] || undefined });
      continue;
    }
    if (/^Binary files .* differ$/.test(line) || line.startsWith("\\")) {
      current.rows.push({ type: "note", text: line.replace(/^\\\s*/, "") });
      continue;
    }

    const sign = line[0];
    if (sign === "+") {
      current.rows.push({ type: "add", text: line.slice(1), line: newLine, index: current.newLines.length });
      current.newLines.push(line.slice(1));
      current.added++;
      current.firstChange ??= newLine;
      if (newLine !== undefined) newLine++;
      newLeft = Math.max(0, newLeft - 1);
    } else if (sign === "-") {
      current.rows.push({ type: "del", text: line.slice(1), line: oldLine, index: current.oldLines.length });
      current.oldLines.push(line.slice(1));
      current.removed++;
      current.firstChange ??= newLine;
      if (oldLine !== undefined) oldLine++;
      oldLeft = Math.max(0, oldLeft - 1);
    } else {
      const text = sign === " " ? line.slice(1) : line;
      current.rows.push({ type: "ctx", text, line: newLine, index: current.newLines.length });
      current.oldLines.push(text);
      current.newLines.push(text);
      if (oldLine !== undefined) oldLine++;
      if (newLine !== undefined) newLine++;
      oldLeft = Math.max(0, oldLeft - 1);
      newLeft = Math.max(0, newLeft - 1);
    }
  }

  let maxLine = 0;
  for (const current of files) {
    current.path = current.status === "deleted" ? current.oldPath : (current.newPath ?? current.oldPath);
    if (current.status === "modified" && current.oldPath && current.newPath && current.oldPath !== current.newPath) current.status = "renamed";
    pairWords(current.rows);
    for (const row of current.rows) maxLine = Math.max(maxLine, row.line ?? 0);
  }
  return { files, added: files.reduce((sum, current) => sum + current.added, 0), removed: files.reduce((sum, current) => sum + current.removed, 0), maxLine };
}

/** The path of a `---` or `+++` line without its `a/` or `b/` and without a timestamp after a tab. `null` for `/dev/null`. */
function headerPath(line: string, prefix: string): string | null {
  const path = line.slice(4).split("\t")[0]!.trim().replace(/^"(.*)"$/, "$1");
  if (path === "/dev/null") return null;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** In each run of removed lines followed by added lines, the first removed line pairs with the first added line, and so on. */
function pairWords(rows: DiffRow[]): void {
  for (let index = 0; index < rows.length; ) {
    if (rows[index]!.type !== "del") {
      index++;
      continue;
    }
    const delStart = index;
    while (rows[index]?.type === "del") index++;
    const addStart = index;
    while (rows[index]?.type === "add") index++;
    const pairs = Math.min(addStart - delStart, index - addStart);
    for (let offset = 0; offset < pairs; offset++) {
      const removed = rows[delStart + offset]!;
      const added = rows[addStart + offset]!;
      const ranges = wordRanges(removed.text, added.text);
      if (!ranges) continue;
      removed.words = ranges.old;
      added.words = ranges.new;
    }
  }
}

const MAX_WORD_DIFF_LENGTH = 2000;
const MIN_SHARED = 0.4;

/** The changed words of a removed line and its added line. `undefined` when the lines share too little for a word highlight to help. */
export function wordRanges(before: string, after: string): { old: Range[]; new: Range[] } | undefined {
  if (before === after || before.length + after.length > MAX_WORD_DIFF_LENGTH) return undefined;
  const changes = diffWordsWithSpace(before, after, { maxEditLength: 300 });
  if (!changes) return undefined;
  const old: Array<[number, number]> = [];
  const next: Array<[number, number]> = [];
  let oldOffset = 0;
  let newOffset = 0;
  let shared = 0;
  for (const change of changes) {
    const length = change.value.length;
    if (change.added) {
      next.push([newOffset, newOffset + length]);
      newOffset += length;
    } else if (change.removed) {
      old.push([oldOffset, oldOffset + length]);
      oldOffset += length;
    } else {
      shared += change.value.replace(/\s/g, "").length;
      oldOffset += length;
      newOffset += length;
    }
  }
  const longest = Math.max(before.replace(/\s/g, "").length, after.replace(/\s/g, "").length);
  if (longest === 0 || shared / longest < MIN_SHARED) return undefined;
  return { old: joinRanges(old, before), new: joinRanges(next, after) };
}

/** Joins ranges that touch or that only whitespace separates, so `a b` → `c d` marks one run instead of two words and a gap. Then trims the whitespace at the edges of each run, unless the run is only whitespace, as in a changed indent. */
function joinRanges(ranges: Array<[number, number]>, text: string): Range[] {
  const joined: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = joined.at(-1);
    if (last && /^\s*$/.test(text.slice(last[1], range[0]))) last[1] = range[1];
    else joined.push([range[0], range[1]]);
  }
  return joined.map(([start, end]) => {
    const part = text.slice(start, end);
    if (!part.trim()) return [start, end] as const;
    return [start + (part.length - part.trimStart().length), end - (part.length - part.trimEnd().length)] as const;
  });
}

/** The width of a line's leading whitespace in columns, for the hanging indent of a wrapped line. */
export function indentWidth(text: string, tabSize = 2): number {
  let width = 0;
  for (const char of text) {
    if (char === " ") width++;
    else if (char === "\t") width += tabSize - (width % tabSize);
    else break;
  }
  return width;
}

/** Cuts a line's tokens at the edges of `ranges`, so each changed word can have its own span. */
export function markRanges<T extends { content: string }>(tokens: readonly T[], ranges: readonly Range[]): Array<{ token: T; text: string; marked: boolean }> {
  const parts: Array<{ token: T; text: string; marked: boolean }> = [];
  let offset = 0;
  let current = 0;
  for (const token of tokens) {
    const end = token.content.length;
    let start = 0;
    while (start < end) {
      const at = offset + start;
      while (current < ranges.length && ranges[current]![1] <= at) current++;
      const range = ranges[current];
      const inside = range !== undefined && range[0] <= at;
      const stop = range === undefined ? end : Math.min(end, (inside ? range[1] : range[0]) - offset);
      parts.push({ token, text: token.content.slice(start, stop), marked: inside });
      start = stop;
    }
    offset += end;
  }
  return parts;
}
