import { execFile } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentRoot } from "./root";

const run = promisify(execFile);

export const WORKTREE_DIR = ".beamworktree";

export const worktreeRoot = (dir: string): AgentRoot => ({ path: dir, source: "detected", marker: WORKTREE_DIR });

/** `fix-login-bug-k3x9a` for "Fix login bug!". The time suffix keeps two chats with the same text apart; only `[a-z0-9-]`, so it is a safe folder and branch name. */
export const worktreeName = (text: string) =>
  `${text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 30).replace(/-+$/, "") || "chat"}-${Date.now().toString(36).slice(-5)}`;

/** Only a git top level: a root in a subfolder would need that subfolder's path inside the worktree too. */
export async function canWorktree(root: string): Promise<boolean> {
  try {
    const { stdout } = await run("git", ["rev-parse", "--show-toplevel"], { cwd: root, timeout: 5000 });
    return (await realpath(stdout.trim())) === (await realpath(root));
  } catch {
    return false;
  }
}

/**
 * Checks out HEAD at `<root>/.beamworktree/<name>` on the new branch `beam/<name>`. The folder ignores itself with its own `.gitignore`, so the user's ignore files and `.git/info/exclude` stay as they are.
 * With `ref`, it checks out that commit with no branch (a review of a merge request, which `removeWorktree` wipes afterwards).
 */
export async function createWorktree(root: string, name: string, ref?: string): Promise<string> {
  const base = path.join(root, WORKTREE_DIR);
  await mkdir(base, { recursive: true });
  await writeFile(path.join(base, ".gitignore"), "*\n", { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const dir = path.join(base, name);
  await run("git", ["worktree", "add", ...(ref ? ["--detach", dir, ref] : [dir, "-b", `beam/${name}`])], { cwd: root, timeout: 120_000 });
  return dir;
}

/** Deletes a worktree folder and git's record of it, also when the agent left files in it. */
export async function removeWorktree(root: string, dir: string): Promise<void> {
  await run("git", ["worktree", "remove", "--force", dir], { cwd: root, timeout: 60_000 });
}
