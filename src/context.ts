import { execFile } from "node:child_process";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type * as acp from "@agentclientprotocol/sdk";
import { MAX_IMAGE_BYTES, isPasteUri, type Attachment } from "./protocol";
import { WORKTREE_DIR } from "./worktree";

const run = promisify(execFile);

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const SKIPPED_FOLDERS = new Set([".git", "node_modules", WORKTREE_DIR]);
const MAX_WALK_FILES = 50_000;
const CONTEXT_HEADING = "Additional ACP context:";
const LINK_HEADER = /^\[ACP resource_link\] .* \((file:\/\/\S+)\)$/;
const RESOURCE_HEADER = /^\[ACP embedded_resource\] (\S+)$/;
/** The CLI keeps the first 20,000 characters of each attachment's text and drops the rest. */
export const MAX_CONTEXT_CHARS = 20_000;
/** Room for beam's own lines around the text, such as a note about a cut. */
const MAX_BODY_CHARS = MAX_CONTEXT_CHARS - 500;
const MAX_UNTRACKED = 200;

/** A file or folder under the agent root. `path` is relative to the agent root and uses `/`. */
export interface FileEntry {
  path: string;
  folder: boolean;
}

/** The files that git does not ignore, and their folders. Without git, a walk that skips `.git` and `node_modules`. */
export async function listFiles(root: string): Promise<FileEntry[]> {
  const files = await gitFiles(root).catch(() => walk(root));
  const folders = new Set<string>();
  for (const file of files) {
    for (let index = file.indexOf("/"); index !== -1; index = file.indexOf("/", index + 1)) folders.add(file.slice(0, index));
  }
  return [...[...folders].map((folder) => ({ path: folder, folder: true })), ...files.map((file) => ({ path: file, folder: false }))];
}

async function gitFiles(root: string): Promise<string[]> {
  const list = async (...args: string[]) => {
    const { stdout } = await run("git", ["ls-files", "-z", ...args], { cwd: root, maxBuffer: 256 * 1024 * 1024, timeout: 15_000 });
    return stdout.split("\0").filter(Boolean);
  };
  // `--cached` also lists tracked files that are deleted in the working tree.
  const [files, deleted] = await Promise.all([list("--cached", "--others", "--exclude-standard"), list("--deleted")]);
  const gone = new Set(deleted);
  return [...new Set(files)].filter((file) => !gone.has(file));
}

async function walk(root: string): Promise<string[]> {
  const files: string[] = [];
  const queue = [""];
  while (queue.length && files.length < MAX_WALK_FILES) {
    const folder = queue.shift()!;
    const entries = await readdir(path.join(root, folder), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const relative = folder ? `${folder}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) files.push(relative);
      else if (!SKIPPED_FOLDERS.has(entry.name)) queue.push(relative);
    }
  }
  return files;
}

/** Splits a clicked file reference such as `a.ts`, `a.ts:12`, `a.ts:12:3`, `a.ts:12-18` or `a.ts#L12-L18` into the path and its 1-based line range (0 = none). */
export function splitFileRef(target: string): { file: string; line: number; last: number } {
  const match = /^(.+?)(?::(\d+)(?:-(\d+)|:\d+)?|#L(\d+)(?:-L?(\d+))?)?$/.exec(target);
  const line = Number(match?.[2] ?? match?.[4] ?? 0);
  return { file: match?.[1] ?? target, line, last: Number(match?.[3] ?? match?.[5] ?? line) };
}

/** The agent often cites a file by its bare name or a shortened path: the shortest listed file whose path ends with `file`. */
export function findBySuffix(entries: FileEntry[], file: string): string | undefined {
  const wanted = file.replace(/^\.?\//, "");
  let best: string | undefined;
  for (const entry of entries) {
    if (entry.folder || (entry.path !== wanted && !entry.path.endsWith(`/${wanted}`))) continue;
    if (best === undefined || entry.path.length < best.length) best = entry.path;
  }
  return best;
}

/** Best match first. Without a query, the recent files come first, then the entries nearest the agent root. */
export function searchFiles(entries: FileEntry[], query: string, recent: string[] = [], limit = 50): FileEntry[] {
  const wanted = query.trim().toLowerCase().replace(/^\.?\//, "");
  const recency = new Map(recent.map((file, index) => [file, recent.length - index]));
  const scored = entries.flatMap((entry) => {
    const tier = wanted ? matchTier(entry.path.toLowerCase(), wanted) : 1;
    return tier ? [{ entry, tier, recent: recency.get(entry.path) ?? 0, depth: wanted ? 0 : entry.path.split("/").length }] : [];
  });
  scored.sort((a, b) => b.tier - a.tier || b.recent - a.recent || a.depth - b.depth || a.entry.path.length - b.entry.path.length || (a.entry.path < b.entry.path ? -1 : 1));
  return scored.slice(0, limit).map(({ entry }) => entry);
}

/** 0 means no match. */
function matchTier(file: string, query: string): number {
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (name === query) return 6;
  if (name.startsWith(query)) return 5;
  if (name.includes(query)) return 4;
  if (file.includes(query)) return 3;
  if (isSubsequence(query, name)) return 2;
  return isSubsequence(query, file) ? 1 : 0;
}

function isSubsequence(query: string, text: string): boolean {
  let found = 0;
  for (const char of text) if (char === query[found]) found++;
  return found === query.length;
}

/** The folder of a session's long pastes. It lives outside every project root, so the CLI sends only the path of a file in it and the agent reads the file when it needs it. */
export function pasteDir(sessionId: string): string {
  return path.join(os.tmpdir(), "beam-paste", path.basename(sessionId));
}

/** The CLI reads each `resource_link` file as UTF-8 text, so an image file goes as an image and any other binary file as an `@path` in the text. With `pastes`, a long paste goes into a file in that folder instead of the prompt. */
export async function promptBlocks(text: string, attachments: Attachment[], root: string, pastes?: string): Promise<acp.ContentBlock[]> {
  const blocks: acp.ContentBlock[] = [];
  const mentions: string[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === "image") {
      blocks.push({ type: "image", mimeType: attachment.mimeType, data: attachment.data });
      continue;
    }
    if (attachment.kind === "text" && pastes && isPasteUri(attachment.uri)) {
      await mkdir(pastes, { recursive: true });
      const file = path.join(pastes, `paste-${Date.now()}-${new URL(attachment.uri).searchParams.get("n") ?? 0}.txt`);
      await writeFile(file, attachment.text);
      blocks.push({ type: "resource_link", uri: pathToFileURL(file).href, name: "pasted text" });
      continue;
    }
    // `initialize` reports `embeddedContext: false`, but the CLI adds the text under the URI.
    if (attachment.kind === "text") {
      blocks.push({ type: "resource", resource: { uri: attachment.uri, text: attachment.text } });
      continue;
    }
    const name = relativeName(root, attachment.path);
    const content = await fileContent(attachment.path);
    if (content === "link") {
      blocks.push({ type: "resource_link", uri: pathToFileURL(attachment.path).href, name });
      continue;
    }
    if (!text.includes(`@${name}`)) mentions.push(`@${name}`);
    if (content !== "binary") blocks.push({ type: "image", ...content });
  }
  const message = [text, mentions.join(" ")].filter(Boolean).join("\n\n");
  return message ? [{ type: "text", text: message }, ...blocks] : blocks;
}

async function fileContent(file: string): Promise<"link" | "binary" | { mimeType: string; data: string }> {
  try {
    const info = await stat(file);
    if (info.isDirectory()) return "link";
    const mimeType = IMAGE_TYPES[path.extname(file).toLowerCase()];
    if (mimeType && info.size <= MAX_IMAGE_BYTES) return { mimeType, data: (await readFile(file)).toString("base64") };
    return (await isBinary(file)) ? "binary" : "link";
  } catch {
    // The CLI then sends only the link's header line.
    return "link";
  }
}

async function isBinary(file: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8000), 0, 8000, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

function relativeName(root: string, file: string): string {
  const relative = path.relative(root, file);
  return !relative || relative.startsWith("..") || path.isAbsolute(relative) ? file : relative.split(path.sep).join("/");
}

/** The CLI stores the text of a prompt's `resource_link` files and embedded resources after the user's text, and a replay sends all of it as one text. `resources` has the URIs of the embedded resources. */
export function splitReplayedPrompt(text: string): { text: string; files: string[]; resources: string[] } {
  if (text.startsWith(STEER_START) || text.startsWith(STEER_START_FAILED)) {
    const end = text.indexOf(STEER_END);
    if (end !== -1) text = text.slice(end + STEER_END.length);
    else if (text.startsWith(FIRST_STEER_NOTE)) text = text.slice(FIRST_STEER_NOTE.length);
  }
  const start = text.startsWith(`${CONTEXT_HEADING}\n`) ? 0 : text.indexOf(`\n\n${CONTEXT_HEADING}\n`);
  if (start === -1) return { text, files: [], resources: [] };
  const lines = text.slice(start).split("\n");
  const files = lines.flatMap((line) => {
    const uri = LINK_HEADER.exec(line)?.[1];
    try {
      return uri ? [fileURLToPath(uri)] : [];
    } catch {
      return [];
    }
  });
  const resources = lines.flatMap((line) => RESOURCE_HEADER.exec(line)?.[1] ?? []);
  return { text: text.slice(0, start), files: [...new Set(files)], resources: [...new Set(resources)] };
}

/** A VS Code diagnostic, as the Problems panel shows it. */
export interface Problem {
  /** Absolute path. */
  path: string;
  /** 1-based. */
  line: number;
  column: number;
  severity: "error" | "warning" | "info";
  message: string;
  source?: string;
  code?: string;
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

/** One line for each problem, errors first, so that a cut keeps them. Paths are relative to `root` when it is given. `undefined` when there are no problems. */
export function formatProblems(problems: Problem[], root: string | undefined): { text: string; detail: string } | undefined {
  if (!problems.length) return undefined;
  const count = (severity: Problem["severity"]) => problems.filter((problem) => problem.severity === severity).length;
  const files = new Set(problems.map((problem) => problem.path)).size;
  const detail = `${[plural(count("error"), "error"), plural(count("warning"), "warning"), plural(count("info"), "info")].filter(Boolean).join(", ")} in ${plural(files, "file")}`;
  const sorted = [...problems].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line || a.column - b.column);
  const lines: string[] = [];
  let length = 0;
  for (const problem of sorted) {
    const origin = [problem.source, problem.code].filter(Boolean).join(" ");
    const line = `${root ? relativeName(root, problem.path) : problem.path}:${problem.line}:${problem.column} ${problem.severity}: ${problem.message.replace(/\n/g, "\n  ")}${origin ? ` [${origin}]` : ""}`;
    if (length + line.length > MAX_BODY_CHARS) break;
    lines.push(line);
    length += line.length + 1;
  }
  const more = sorted.length - lines.length;
  return { text: [`Problems in VS Code: ${detail}.`, ...lines, ...(more ? [notListed(more, "problem")] : [])].join("\n"), detail };
}

/** A command that ran in a VS Code terminal. `output` is the raw terminal data. */
export interface TerminalCommand {
  command: string;
  terminal: string;
  cwd?: string;
  output: string;
  running: boolean;
  exitCode?: number;
}

/** The command's output without escape sequences, cut to its end, because errors are usually at the end. */
export function formatTerminalOutput(command: TerminalCommand): { text: string; detail: string } {
  const lines = terminalText(command.output).split("\n");
  // With some zsh prompts, the output starts with the prompt and the command line again, for example `❯ pnpm test`.
  if (lines.length > 1 && lines[0]!.trimEnd().endsWith(command.command)) lines.shift();
  const clean = lines.join("\n");
  const shown = clean.length > MAX_BODY_CHARS ? `[beam cut the first ${clean.length - MAX_BODY_CHARS} characters.]\n${clean.slice(-MAX_BODY_CHARS)}` : clean;
  const place = `the VS Code terminal "${command.terminal}"${command.cwd ? `, in ${command.cwd}` : ""}`;
  return { text: `Output of \`${command.command}\` in ${place}, ${commandState(command)}:\n\n${shown || "(no output)"}`, detail: terminalDetail(command) };
}

export function terminalDetail(command: TerminalCommand): string {
  return `${command.terminal}, ${commandState(command)}`;
}

function commandState({ running, exitCode }: TerminalCommand): string {
  return running ? "still running" : exitCode === undefined ? "no exit code" : `exit code ${exitCode}`;
}

/** Removes escape sequences, and keeps the last write of each line that a carriage return overwrote, as with progress bars. */
export function terminalText(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()*+][0-9A-Za-z]|\x1b[@-_]/g, "")
    .replace(/\r+\n/g, "\n")
    .replace(/\r+$/, "")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .trimEnd();
}

/**
 * `git diff HEAD` under the agent root, with a summary first, and the names of untracked files. `undefined` when nothing changed.
 * With `base`, the diff starts at that commit (committed work too). With `head` as well, it is the diff between the two commits and the working tree and untracked files stay out.
 */
export async function gitDiff(root: string, base = "HEAD", head?: string, summaryOnly = false): Promise<{ text: string; detail: string } | undefined> {
  const git = async (...args: string[]) => {
    try {
      return (await run("git", ["-c", "core.quotePath=false", ...args], { cwd: root, maxBuffer: 256 * 1024 * 1024, timeout: 15_000 })).stdout;
    } catch (error) {
      const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
      throw stderr ? new Error(stderr) : error;
    }
  };
  // `ls-files` first: outside a repository, `git diff` fails with advice about `--no-index` instead of a plain error.
  const untracked = head ? [] : (await git("ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter(Boolean);
  // `summaryOnly` (the Prism pick step) skips the patch: it only needs the count line, and a big patch takes seconds.
  const diff = await git("diff", "--no-color", "--no-ext-diff", "--relative", ...(summaryOnly ? ["--shortstat"] : ["--stat=160", "--patch"]), base, ...(head ? [head] : []));
  if (!diff.trim() && !untracked.length) return undefined;
  const summary = /^ \d+ files? changed.*$/m.exec(diff)?.[0].trim();
  const detail = [summary, untracked.length && plural(untracked.length, "untracked file")].filter(Boolean).join(", ");
  const listed = untracked.slice(0, MAX_UNTRACKED);
  const untrackedPart = untracked.length ? ["Untracked files, not in the diff:", ...listed, ...(untracked.length > listed.length ? [notListed(untracked.length - listed.length, "untracked file")] : [])].join("\n") : "";
  const body = [untrackedPart, diff.trimEnd()].filter(Boolean).join("\n\n");
  const shown = body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}\n[beam cut the diff at ${MAX_BODY_CHARS} characters. Run \`git diff HEAD\` for the rest.]` : body;
  const short = (commit: string) => commit.slice(0, 10);
  const heading = head ? `Changes in ${root}, from \`git diff ${short(base)} ${short(head)}\`:` : base === "HEAD" ? `Uncommitted changes in ${root}, from \`git diff HEAD\`, staged and unstaged:` : `Changes in ${root} since ${short(base)}, from \`git diff ${short(base)}\`, committed, staged and unstaged:`;
  return { text: `${heading}\n\n${shown}`, detail };
}

/** The `@` list offers a text attachment when a word of its name starts with the query. */
export function matchesQuery(words: string, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  return !wanted || words.toLowerCase().split(/[^a-z0-9]+/).some((word) => word && word.startsWith(wanted));
}

function plural(count: number, noun: string): string {
  if (!count) return "";
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function notListed(count: number, noun: string): string {
  return count === 1 ? `1 more ${noun} is not listed.` : `${count} more ${noun}s are not listed.`;
}

const STEER_START = "[The user stopped your turn";
const STEER_START_FAILED = "[Your last turn failed with an error.";
export type StopKind = "steer" | "interrupt" | "failed";
const STEER_END = "\n[End of the note.]\n\n";
/** The note of the first version, which named no earlier message. Chats that used it still replay. */
const FIRST_STEER_NOTE = "[The user stopped your turn to steer you. Their message below is a correction or an addition to the task you were working on. Keep what you already did, carry on with the task, and follow the message.]\n\n";
const MAX_INTERRUPTED_CHARS = 2000;

/**
 * The text that the agent gets for a steering message. The CLI cannot take text into a running turn, so beam stops the turn and sends this as the next one.
 * The CLI can drop the message of a turn that was stopped right after it was sent (seen once: it was missing from the session's store), so the note repeats the messages of the stopped turns, `interrupted`, oldest first.
 * `interrupt`: the user stopped the turn to send a new message, which may change the task, so the note only gives the context. `failed`: the last turn ended with an error.
 * A replay removes the note again (`splitReplayedPrompt`).
 */
export function steerPrompt(text: string, interrupted: readonly string[] = [], kind: StopKind = "steer"): string {
  const earlier = interrupted.length
    ? ` A stopped turn can be missing from your context, so these are the messages that you were working on, oldest first:\n\n${interrupted.map(quoted).join("\n\n")}\n\n`
    : " ";
  if (kind === "interrupt") return `${STEER_START}.${earlier}The message after this note is the user's next message. Follow it.${STEER_END}${text}`;
  if (kind === "failed") return `${STEER_START_FAILED}${earlier}The message after this note is the user's next message. Follow it.${STEER_END}${text}`;
  return `${STEER_START} to steer you.${earlier}The message after this note is a correction or an addition to that task. Keep what you already did, carry on with the task, and follow the message.${STEER_END}${text}`;
}

function quoted(message: string): string {
  const text = message.length > MAX_INTERRUPTED_CHARS ? `${message.slice(0, MAX_INTERRUPTED_CHARS)}…` : message;
  return text.split("\n").map((line) => `> ${line}`).join("\n");
}

/** The prompt of a code block's Apply button. The fence is longer than any backtick run in the code, so a block with its own fences stays one block. */
export function applyCodePrompt(code: string, language: string): string {
  const fence = "`".repeat(Math.max(3, ...Array.from(code.matchAll(/`+/g), ([run]) => run.length + 1)));
  return `Apply this code block to the file it belongs to. Change only what the block changes.\n\n${fence}${language}\n${code}\n${fence}`;
}
