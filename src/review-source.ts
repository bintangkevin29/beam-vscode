// The git side of a review: which commits to review, and a checkout of a merge request or branch to explore. No `vscode` import.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitDiff } from "./context";
import { canWorktree, createWorktree, removeWorktree, worktreeName } from "./worktree";

const run = promisify(execFile);

type Diff = NonNullable<Awaited<ReturnType<typeof gitDiff>>>;

/** `GIT_TERMINAL_PROMPT=0` makes a fetch that needs a password fail, instead of waiting for input that nobody can give. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  try {
    return (await run("git", args, { cwd, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    throw stderr ? new Error(stderr.split("\n").slice(-3).join("\n")) : error;
  }
}

/** Every remote with its URL as written in the config. `git remote get-url` applies `url.<base>.insteadOf` and may name another server. Empty without git or remotes. */
export async function listRemotes(root: string): Promise<Array<{ name: string; url: string }>> {
  const text = await git(root, "config", "--get-regexp", "^remote\\..*\\.url$").catch(() => "");
  return text.split("\n").flatMap((line) => {
    const match = /^remote\.(.+)\.url (.+)$/.exec(line);
    return match ? [{ name: match[1]!, url: match[2]! }] : [];
  });
}

/** The commit where the branch left its upstream: the diff from there is what a push would add. `undefined` without an upstream, and when nothing is unpushed. */
export async function upstreamBase(root: string): Promise<{ base: string; upstream: string } | undefined> {
  try {
    const [upstream, base, head] = await Promise.all([git(root, "rev-parse", "--abbrev-ref", "@{upstream}"), git(root, "merge-base", "HEAD", "@{upstream}"), git(root, "rev-parse", "HEAD")]);
    return base && base !== head ? { base, upstream } : undefined;
  } catch {
    return undefined;
  }
}

/** The local and remote branches for the compare tab, and the default to compare against: `origin/HEAD`'s branch, else `main`, else `master`. `undefined` outside a git repository. */
export async function listBranches(root: string): Promise<{ current: string; list: string[]; base?: string } | undefined> {
  try {
    // `%(refname)`, not `:short`: git shortens `refs/remotes/origin/HEAD` to `origin`.
    const [refs, shown, originHead] = await Promise.all([
      git(root, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"),
      git(root, "branch", "--show-current"),
      git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => ""),
    ]);
    const current = shown || "HEAD";
    const list = refs.split("\n").filter((ref) => ref && !ref.endsWith("/HEAD")).map((ref) => ref.replace(/^refs\/(?:heads|remotes)\//, ""));
    if (!list.includes(current)) list.unshift(current);
    return { current, list, base: [originHead, "main", "master"].find((name) => name && list.includes(name)) };
  } catch {
    return undefined;
  }
}

/** A branch name from the agent or the webview is an argument for git: a leading `-` would be an option, and `--end-of-options` closes the door as well. */
async function resolveRef(root: string, name: string): Promise<string> {
  if (!name || name.startsWith("-")) throw new Error(`"${name}" is not a branch name.`);
  return git(root, "rev-parse", "--verify", "--end-of-options", `${name}^{commit}`).catch(() => {
    throw new Error(`The branch ${name} is not in this clone. Remote branches are as old as the last fetch.`);
  });
}

/** The commits of a branch compare: the diff runs from `mergeBase` (where `head` left `base`, as a merge request shows it) to `headSha`. A missing `head` is `HEAD`. `current` is the checked-out branch, or `HEAD` when detached. */
export async function resolveCompare(root: string, base: string, head?: string): Promise<{ mergeBase: string; headSha: string; current: string }> {
  const current = (await git(root, "branch", "--show-current")) || "HEAD";
  const [baseSha, headSha] = await Promise.all([resolveRef(root, base), resolveRef(root, head ?? "HEAD")]);
  const mergeBase = await git(root, "merge-base", baseSha, headSha).catch(() => {
    throw new Error(`${head ?? current} and ${base} have no common history.`);
  });
  return { mergeBase, headSha, current };
}

export interface Checkout {
  /** The folder that the agent explores. */
  cwd: string;
  head: string;
  diff?: Diff;
  /** Deletes the worktree. Never throws. */
  cleanup: () => Promise<void>;
}

const needWorktree = async (root: string) => {
  if (!(await canWorktree(root))) throw new Error("This review needs the agent root to be the top folder of its git repository, because beam checks the code out in a worktree.");
};

/**
 * A detached worktree of a merge request's head, from `refs/merge-requests/<iid>/head` of `remote` (GitLab keeps that ref for every request), so the agent explores the code of the request while the user's branch, index and files stay as they are. `base` is the commit that the request branched from.
 * The fetch uses the user's own git login, not the GitLab token. Needs the agent root to be the git top level, like every worktree of beam.
 */
export async function checkoutMergeRequest(root: string, remote: string, iid: number, base: string): Promise<Checkout> {
  await needWorktree(root);
  await git(root, "fetch", "--end-of-options", remote, `refs/merge-requests/${iid}/head`);
  return checkoutCommit(root, await git(root, "rev-parse", "FETCH_HEAD^{commit}"), base, `mr ${iid}`);
}

/** A detached worktree of the commit `head`, and the diff from `base`. `name` makes the folder name. The merge request and the branch compare share it. */
export async function checkoutCommit(root: string, head: string, base: string, name: string): Promise<Checkout> {
  await needWorktree(root);
  await git(root, "cat-file", "-e", `${base}^{commit}`).catch(() => {
    throw new Error(`The commit ${base.slice(0, 10)}, where the changes started, is not in this clone. Fetch its target branch and try again.`);
  });
  const cwd = await createWorktree(root, worktreeName(name), head);
  const cleanup = () => removeWorktree(root, cwd).catch(() => undefined);
  try {
    return { cwd, head, diff: await gitDiff(cwd, base, head), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
