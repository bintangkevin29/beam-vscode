import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Writes one line, `<agent pid> <owner pid>`, so a later run can find an agent that outlived the extension host (SIGKILL, crash). */
export async function trackAgent(file: string, pid: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `${pid} ${process.pid}\n`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Stops the agent processes whose extension host is gone, and drops the lines of agents that have ended.
 * shortcut: a reused PID is told apart only by a command line that ends in ` acp`, and `ps` is missing on Windows, so nothing is killed there. Two windows that start at once can lose a line, so one orphan stays.
 * Returns the PIDs it stopped.
 */
export async function reapOrphans(file: string): Promise<number[]> {
  const text = await readFile(file, "utf8").catch(() => "");
  const keep: string[] = [];
  const stopped: number[] = [];
  for (const line of text.split("\n")) {
    const [pid, owner] = line.split(" ").map(Number);
    if (!pid || !owner || !alive(pid)) continue;
    if (alive(owner)) {
      keep.push(line);
      continue;
    }
    const command = await run("ps", ["-o", "command=", "-p", String(pid)]).then((result) => result.stdout.trim(), () => "");
    if (!command.endsWith(" acp")) continue;
    process.kill(pid);
    stopped.push(pid);
  }
  const next = keep.map((line) => `${line}\n`).join("");
  if (next !== text) await writeFile(file, next).catch(() => undefined);
  return stopped;
}
