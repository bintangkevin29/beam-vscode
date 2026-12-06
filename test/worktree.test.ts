import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Snapshot } from "../src/review";
import { canWorktree, createWorktree, WORKTREE_DIR, worktreeName } from "../src/worktree";

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=test@beam", "-c", "user.name=test", ...args], { cwd }).toString();

/** A repository with a committed `a.txt` and `sub/b.txt`. */
function repo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "beam-worktree-test-"));
  folders.push(root);
  git(root, "init", "-q");
  writeFileSync(path.join(root, "a.txt"), "one\n");
  mkdirSync(path.join(root, "sub"));
  writeFileSync(path.join(root, "sub", "b.txt"), "b\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  return root;
}

test("a worktree has HEAD's files on its own branch, and git in the main checkout does not see the folder", async () => {
  const root = repo();
  writeFileSync(path.join(root, "a.txt"), "uncommitted\n");
  const dir = await createWorktree(root, "one");
  assert.equal(dir, path.join(root, WORKTREE_DIR, "one"));
  assert.equal(readFileSync(path.join(dir, "a.txt"), "utf8"), "one\n");
  assert.equal(git(dir, "branch", "--show-current").trim(), "beam/one");
  assert.equal(git(root, "status", "--porcelain").trim(), "M a.txt");
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(readFileSync(path.join(root, WORKTREE_DIR, ".gitignore"), "utf8"), "*\n");
  // The second worktree keeps the first one's ignore file.
  await createWorktree(root, "two");
  assert.ok(existsSync(path.join(root, WORKTREE_DIR, "two", "a.txt")));
  assert.equal(git(root, "status", "--porcelain").trim(), "M a.txt");
});

test("the snapshot of the main checkout leaves the worktrees out, and the snapshot of a worktree works", async () => {
  const root = repo();
  const dir = await createWorktree(root, "snap");
  writeFileSync(path.join(dir, "a.txt"), "changed in the worktree\n");
  const main = await Snapshot.take(root);
  const inside = await Snapshot.take(dir);
  try {
    assert.equal(await main.read(path.join(dir, "a.txt")), undefined);
    assert.equal((await main.read(path.join(root, "a.txt")))?.toString(), "one\n");
    assert.equal((await inside.read(path.join(dir, "a.txt")))?.toString(), "changed in the worktree\n");
    writeFileSync(path.join(dir, "new.txt"), "x\n");
    assert.deepEqual((await inside.changedFiles()).map((file) => path.relative(dir, file.path)), ["new.txt"]);
    assert.deepEqual(await main.changedFiles(), []);
  } finally {
    await main.dispose();
    await inside.dispose();
  }
});

test("only the top level of a git repository can get a worktree", async () => {
  const root = repo();
  assert.equal(await canWorktree(root), true);
  assert.equal(await canWorktree(path.join(root, "sub")), false);
  assert.equal(await canWorktree(await createWorktree(root, "top")), true);
  const plain = mkdtempSync(path.join(os.tmpdir(), "beam-worktree-plain-"));
  folders.push(plain);
  assert.equal(await canWorktree(plain), false);
});

test("the worktree name is a slug of the message plus a time suffix, and a text without letters gets `chat`", () => {
  assert.match(worktreeName("Fix login bug!"), /^fix-login-bug-[a-z0-9]{5}$/);
  assert.match(worktreeName("a".repeat(50) + " b"), /^a{30}-[a-z0-9]{5}$/);
  assert.match(worktreeName("…日本"), /^chat-[a-z0-9]{5}$/);
});
