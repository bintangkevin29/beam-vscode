import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type ShellStatus = "running" | "succeeded" | "failed" | "aborted";

export interface ShellFile {
  file: string;
  command: string;
  status: ShellStatus;
  startedAt: number;
  pid?: number;
  exitCode?: number;
  output: string;
}

const STATUSES: ShellStatus[] = ["running", "succeeded", "failed", "aborted"];
const MAX_OUTPUT = 20_000;

/**
 * The CLI writes one `<project dir>/terminals/<shell ID>.txt` for each background shell: a `---` header with `command`, `status` and `started_at`, the output, and at the end a `---` footer with `exit_code`.
 * The header values other than `status` are JSON strings. Returns `undefined` for any other file, such as the Cursor IDE's terminal files in the same folder.
 */
export function parseShellFile(text: string, file = ""): ShellFile | undefined {
  const header = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!header) return undefined;
  const fields = new Map<string, string>();
  for (const line of (header[1] ?? "").split("\n")) {
    const cut = line.indexOf(": ");
    if (cut > 0) fields.set(line.slice(0, cut), line.slice(cut + 2).trim());
  }
  const status = fields.get("status") as ShellStatus | undefined;
  const command = jsonString(fields.get("command"));
  const startedAt = Date.parse(jsonString(fields.get("started_at")) ?? "");
  if (!status || !STATUSES.includes(status) || command === undefined || Number.isNaN(startedAt)) return undefined;
  let body = text.slice(header[0].length);
  const footer = /\n?---\n(exit_code: (-?\d+|unknown)|error: .*)\n[\s\S]*$/.exec(body);
  if (footer) body = body.slice(0, footer.index);
  const exitCode = footer?.[2] && footer[2] !== "unknown" ? Number(footer[2]) : undefined;
  const output = body.replace(/^\n+|\n+$/g, "");
  const pid = Number(fields.get("pid"));
  return { file, command, status, startedAt, pid: Number.isInteger(pid) && pid > 0 ? pid : undefined, exitCode, output: output.length > MAX_OUTPUT ? `…\n${output.slice(-MAX_OUTPUT)}` : output };
}

function jsonString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return value;
  }
}

export async function readShellFile(file: string): Promise<ShellFile | undefined> {
  return parseShellFile(await readFile(file, "utf8").catch(() => ""), file);
}

/**
 * The background shell of a shell tool call that started at `since`: the oldest file in `dir` with the same command that started then or later, and that no other tool call took (`taken`).
 * shortcut: matches by command and start time only, because the file has no tool call ID; two chats on one root that start the same command at the same moment can swap their cards.
 */
export async function findShell(dir: string, command: string, since: number, taken: Set<string>): Promise<ShellFile | undefined> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const found: ShellFile[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    if (!name.endsWith(".txt") || taken.has(file)) continue;
    const info = await stat(file).catch(() => undefined);
    if (!info || info.mtimeMs < since) continue;
    const shell = await readShellFile(file);
    if (shell && shell.command === command.trim() && shell.startedAt >= since) found.push(shell);
  }
  return found.sort((a, b) => a.startedAt - b.startedAt)[0];
}
