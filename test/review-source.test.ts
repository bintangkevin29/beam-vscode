import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { checkoutCommit, checkoutMergeRequest, listBranches, resolveCompare, upstreamBase } from "../src/review-source";

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=test@beam", "-c", "user.name=test", ...args], { cwd }).toString().trim();
const folder = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "beam-review-source-"));
  folders.push(dir);
  return dir;
};

/** A clone of a bare `origin` that has one commit, with the folder's real path (macOS temp folders are symlinks). */
function clone(): { origin: string; root: string } {
  const origin = path.join(folder(), "origin.git");
  git(path.dirname(origin), "init", "-q", "--bare", "-b", "main", origin);
  const root = path.join(folder(), "clone");
  git(path.dirname(root), "clone", "-q", origin, root);
  writeFileSync(path.join(root, "a.txt"), "one\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  git(root, "push", "-q", "origin", "HEAD:main");
  git(root, "branch", "--set-upstream-to=origin/main");
  return { origin, root };
}

test("the review base is where the branch left its upstream, and missing when nothing is unpushed or no upstream exists", async () => {
  const { root } = clone();
  assert.equal(await upstreamBase(root), undefined);
  const pushed = git(root, "rev-parse", "HEAD");
  writeFileSync(path.join(root, "a.txt"), "two\n");
  git(root, "commit", "-qam", "local");
  assert.deepEqual(await upstreamBase(root), { base: pushed, upstream: "origin/main" });
  git(root, "branch", "--unset-upstream");
  assert.equal(await upstreamBase(root), undefined);
});

test("a merge request is checked out in a detached worktree, and cleanup wipes it and leaves the user's clone alone", async () => {
  const { origin, root } = clone();
  const base = git(root, "rev-parse", "HEAD");
  // The request's branch exists only on the server, under GitLab's ref.
  git(root, "switch", "-q", "-c", "feature");
  writeFileSync(path.join(root, "a.txt"), "one\nchanged\n");
  writeFileSync(path.join(root, "b.txt"), "new file\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "feature");
  const head = git(root, "rev-parse", "HEAD");
  git(root, "push", "-q", origin, `${head}:refs/merge-requests/7/head`);
  git(root, "switch", "-q", "main");
  git(root, "branch", "-q", "-D", "feature");
  git(root, "gc", "-q", "--prune=now");
  const before = { branches: git(root, "branch", "--all"), status: git(root, "status", "--porcelain"), main: git(root, "rev-parse", "HEAD") };

  const checkout = await checkoutMergeRequest(root, "origin", 7, base);
  assert.equal(checkout.head, head);
  assert.equal(readFileSync(path.join(checkout.cwd, "b.txt"), "utf8"), "new file\n");
  assert.equal(git(checkout.cwd, "rev-parse", "HEAD"), head);
  assert.match(checkout.diff!.text, /^Changes in .*, from `git diff [0-9a-f]{10} [0-9a-f]{10}`:\n\n/);
  assert.match(checkout.diff!.text, /\n\+changed\n/);
  assert.match(checkout.diff!.text, /\ndiff --git a\/b\.txt b\/b\.txt\n/);
  assert.equal(checkout.diff!.detail, "2 files changed, 2 insertions(+)");

  await checkout.cleanup();
  assert.equal(existsSync(checkout.cwd), false);
  assert.equal(git(root, "worktree", "list").split("\n").length, 1);
  assert.deepEqual({ branches: git(root, "branch", "--all"), status: git(root, "status", "--porcelain"), main: git(root, "rev-parse", "HEAD") }, before);
  // A second cleanup is harmless.
  await checkout.cleanup();
});

test("a merge request that origin does not have fails with git's message and leaves no worktree", async () => {
  const { root } = clone();
  await assert.rejects(checkoutMergeRequest(root, "origin", 99, git(root, "rev-parse", "HEAD")), /couldn't find remote ref refs\/merge-requests\/99\/head/);
  assert.equal(git(root, "worktree", "list").split("\n").length, 1);
});

/** `clone()` plus a local branch `feature` with two commits (a changed `a.txt`, a new `b.txt`), and `main` one commit ahead of where `feature` started. The checked-out branch is `main`. */
function diverged() {
  const { root } = clone();
  const fork = git(root, "rev-parse", "HEAD");
  git(root, "switch", "-q", "-c", "feature");
  writeFileSync(path.join(root, "a.txt"), "one\nchanged\n");
  git(root, "commit", "-qam", "feature 1");
  writeFileSync(path.join(root, "b.txt"), "new file\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "feature 2");
  const head = git(root, "rev-parse", "HEAD");
  git(root, "switch", "-q", "main");
  writeFileSync(path.join(root, "c.txt"), "main moved on\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "main moves");
  return { root, fork, head };
}

test("listBranches lists local and remote branches without origin/HEAD, names the current one and picks origin/HEAD's branch as the base", async () => {
  const { root } = diverged();
  git(root, "remote", "set-head", "origin", "main");
  const branches = await listBranches(root);
  assert.deepEqual(branches, { current: "main", list: ["feature", "main", "origin/main"], base: "origin/main" });
  // Without origin/HEAD the base falls back to main, then master.
  git(root, "remote", "set-head", "origin", "--delete");
  assert.equal((await listBranches(root))?.base, "main");
  git(root, "branch", "-m", "main", "master");
  git(root, "branch", "-q", "-D", "-r", "origin/main");
  assert.deepEqual(await listBranches(root), { current: "master", list: ["feature", "master"], base: "master" });
  // A detached HEAD is called HEAD, and the folder outside git has no branches.
  git(root, "checkout", "-q", "--detach");
  assert.equal((await listBranches(root))?.current, "HEAD");
  assert.equal(await listBranches(folder()), undefined);
});

test("resolveCompare diffs from the merge base, as a merge request does, for the current branch and another one", async () => {
  const { root, fork, head } = diverged();
  const main = git(root, "rev-parse", "HEAD");
  assert.deepEqual(await resolveCompare(root, "feature"), { mergeBase: fork, headSha: main, current: "main" });
  assert.deepEqual(await resolveCompare(root, "main", "feature"), { mergeBase: fork, headSha: head, current: "main" });
  assert.equal((await resolveCompare(root, "origin/main", "feature")).mergeBase, fork);
});

test("resolveCompare refuses a name that git would read as an option, a missing branch and unrelated histories", async () => {
  const { root } = diverged();
  await assert.rejects(resolveCompare(root, "--output=x"), /"--output=x" is not a branch name/);
  await assert.rejects(resolveCompare(root, "main", "-h"), /"-h" is not a branch name/);
  await assert.rejects(resolveCompare(root, ""), /is not a branch name/);
  await assert.rejects(resolveCompare(root, "nope"), /The branch nope is not in this clone/);
  assert.equal(existsSync(path.join(root, "x")), false);
  git(root, "switch", "-q", "--orphan", "island");
  writeFileSync(path.join(root, "i.txt"), "island\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "island");
  await assert.rejects(resolveCompare(root, "main"), /island and main have no common history/);
});

test("a branch is checked out in a detached worktree from its merge base, and cleanup leaves the user's clone alone", async () => {
  const { root, head } = diverged();
  const { mergeBase, headSha } = await resolveCompare(root, "main", "feature");
  assert.equal(headSha, head);
  const before = { branches: git(root, "branch", "--all"), status: git(root, "status", "--porcelain"), main: git(root, "rev-parse", "HEAD") };

  const checkout = await checkoutCommit(root, headSha, mergeBase, "compare feature");
  assert.equal(git(checkout.cwd, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(path.join(checkout.cwd, "b.txt"), "utf8"), "new file\n");
  assert.equal(existsSync(path.join(checkout.cwd, "c.txt")), false);
  assert.match(checkout.diff!.text, /\n\+changed\n/);
  assert.doesNotMatch(checkout.diff!.text, /main moved on/);
  assert.equal(checkout.diff!.detail, "2 files changed, 2 insertions(+)");

  await checkout.cleanup();
  assert.equal(existsSync(checkout.cwd), false);
  assert.equal(git(root, "worktree", "list").split("\n").length, 1);
  assert.deepEqual({ branches: git(root, "branch", "--all"), status: git(root, "status", "--porcelain"), main: git(root, "rev-parse", "HEAD") }, before);
});

test("a commit that is not in the clone fails before any worktree exists", async () => {
  const { root, head } = diverged();
  await assert.rejects(checkoutCommit(root, head, "0".repeat(40), "compare feature"), /is not in this clone/);
  assert.equal(git(root, "worktree", "list").split("\n").length, 1);
});
