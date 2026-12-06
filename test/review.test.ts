import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { changeFromDiff, lineStats, Snapshot, TurnReview, unifiedPatch } from "../src/review";

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function folder(): string {
  const created = mkdtempSync(path.join(os.tmpdir(), "beam-review-test-"));
  folders.push(created);
  return created;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=test@beam", "-c", "user.name=test", ...args], { cwd }).toString();

/** A repository with committed `a.txt`, `gone.txt` and `sub/b.txt`, an untracked `draft.txt` and an ignored `.env`. */
function repo(): string {
  const root = folder();
  git(root, "init", "-q");
  writeFileSync(path.join(root, "a.txt"), "one\ntwo\n");
  writeFileSync(path.join(root, "gone.txt"), "bye\n");
  writeFileSync(path.join(root, ".gitignore"), ".env\n");
  mkdirSync(path.join(root, "sub"));
  writeFileSync(path.join(root, "sub", "b.txt"), "b\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  writeFileSync(path.join(root, "draft.txt"), "draft\n");
  writeFileSync(path.join(root, ".env"), "KEY=1\n");
  return root;
}

test("the snapshot has tracked, modified and untracked files, not ignored ones, and leaves the index alone", async () => {
  const root = repo();
  writeFileSync(path.join(root, "a.txt"), "one\nTWO\n");
  const status = git(root, "status", "--porcelain");
  const snapshot = await Snapshot.take(root);
  try {
    assert.equal((await snapshot.read(path.join(root, "a.txt")))?.toString(), "one\nTWO\n");
    assert.equal((await snapshot.read(path.join(root, "draft.txt")))?.toString(), "draft\n");
    assert.equal(await snapshot.read(path.join(root, ".env")), undefined);
    assert.equal(await snapshot.read(path.join(os.tmpdir(), "elsewhere.txt")), undefined);
    assert.equal(git(root, "status", "--porcelain"), status);
    assert.equal(git(root, "diff", "--cached", "--name-only"), "");
  } finally {
    await snapshot.dispose();
  }
});

test("an agent root in a subfolder reads its files through the prefix", async () => {
  const root = repo();
  const snapshot = await Snapshot.take(path.join(root, "sub"));
  try {
    assert.equal((await snapshot.read(path.join(root, "sub", "b.txt")))?.toString(), "b\n");
    assert.equal(await snapshot.read(path.join(root, "a.txt")), undefined);
  } finally {
    await snapshot.dispose();
  }
});

test("a turn reports modified, new and deleted files with line counts, and leaves out files without a net change", async () => {
  const root = repo();
  const file = (name: string) => path.join(root, name);
  const review = new TurnReview("turn-1", await Snapshot.take(root));

  review.track(file("a.txt"));
  writeFileSync(file("a.txt"), "one\nTWO\nthree\n");
  review.track(file("new.txt"), true);
  writeFileSync(file("new.txt"), "fresh\n");
  review.track(file("gone.txt"));
  unlinkSync(file("gone.txt"));
  review.track(file("draft.txt"));

  const changes = await review.finish();
  assert.deepEqual(
    changes.map(({ path: changed, before, after }) => [path.basename(changed), before?.toString() ?? before, after?.toString() ?? after]),
    [
      ["a.txt", "one\ntwo\n", "one\nTWO\nthree\n"],
      ["new.txt", null, "fresh\n"],
      ["gone.txt", "bye\n", null],
    ],
  );
  assert.deepEqual(
    review.info().map(({ path: changed, patch, ...rest }) => [path.basename(changed), rest]),
    [
      ["a.txt", { source: "edit", status: "modified", added: 2, removed: 1, revertible: true, reverted: false }],
      ["new.txt", { source: "edit", status: "added", added: 1, removed: 0, revertible: true, reverted: false }],
      ["gone.txt", { source: "edit", status: "deleted", added: 0, removed: 1, revertible: true, reverted: false }],
    ],
  );
  assert.equal((await review.before(file("a.txt")))?.toString(), "one\ntwo\n");
  assert.deepEqual(
    review.info().map(({ patch }) => patch),
    ["@@ -1,2 +1,3 @@\n one\n-two\n+TWO\n+three\n", "@@ -0,0 +1,1 @@\n+fresh\n", "@@ -1,1 +0,0 @@\n-bye\n"],
  );
});

test("each edit of a file is compared with the file after the edit before it, and the first with the file before the turn", async () => {
  const root = repo();
  const file = path.join(root, "a.txt");
  const review = new TurnReview("turn-1", await Snapshot.take(root));
  review.track(file);
  writeFileSync(file, "one\nTWO\n");
  assert.deepEqual(await review.edited(file), { added: 1, removed: 1, patch: "@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n" });
  writeFileSync(file, "one\nTWO\nthree\n");
  assert.deepEqual(await review.edited(file), { added: 1, removed: 0, patch: "@@ -1,2 +1,3 @@\n one\n TWO\n+three\n" });
  // An edit that completes without a change to the file has no patch.
  assert.deepEqual(await review.edited(file), { added: 0, removed: 0 });
  // An edit that restores the file has its own change, while the turn has no net change.
  writeFileSync(file, "one\ntwo\n");
  assert.deepEqual(await review.edited(file), { added: 1, removed: 2, patch: "@@ -1,3 +1,2 @@\n one\n-TWO\n-three\n+two\n" });
  assert.deepEqual(await review.finish(), []);
});

test("an edit of a new file is compared with no file, a delete with the file before, and unreadable contents give no change", async () => {
  const root = repo();
  const review = new TurnReview("turn-1", await Snapshot.take(root));
  const fresh = path.join(root, "fresh.txt");
  review.track(fresh, true);
  writeFileSync(fresh, "x\n");
  assert.deepEqual(await review.edited(fresh), { added: 1, removed: 0, patch: "@@ -0,0 +1,1 @@\n+x\n" });
  const gone = path.join(root, "gone.txt");
  review.track(gone);
  unlinkSync(gone);
  assert.deepEqual(await review.edited(gone), { added: 0, removed: 1, patch: "@@ -1,1 +0,0 @@\n-bye\n" });
  // A file outside the snapshot with no early copy has nothing to compare with.
  const outside = path.join(folder(), "outside.txt");
  writeFileSync(outside, "a\n");
  assert.deepEqual(await review.edited(outside), {});
  await review.finish();
});

test("the change of a replayed edit comes from the CLI's diff entry: whole texts, a created file with a header line, and a delete", () => {
  const file = "/r/a.txt";
  assert.deepEqual(changeFromDiff({ path: file, oldText: "a\nb\n", newText: "a\nB\n" }), { added: 1, removed: 1, patch: "@@ -1,2 +1,2 @@\n a\n-b\n+B\n" });
  assert.deepEqual(changeFromDiff({ path: file, oldText: "a\n", newText: "a\n" }), { added: 0, removed: 0 });
  // The CLI's creation entry: the first character of each header line is gone, and the new text follows the `++ b/` line.
  assert.deepEqual(changeFromDiff({ path: file, oldText: "-- /dev/null", newText: "++ b//r/a.txt\nx\ny\n" }), { added: 2, removed: 0, patch: "@@ -0,0 +1,2 @@\n+x\n+y\n" });
  assert.deepEqual(changeFromDiff({ path: file, oldText: null, newText: "x\n" }), { added: 1, removed: 0, patch: "@@ -0,0 +1,1 @@\n+x\n" });
  // A new file whose text has no header line is taken as it is.
  assert.deepEqual(changeFromDiff({ path: file, oldText: "-- /dev/null", newText: "x\n" }), { added: 1, removed: 0, patch: "@@ -0,0 +1,1 @@\n+x\n" });
  // A delete has the path as the old text and no new text, so there is nothing to compare.
  assert.deepEqual(changeFromDiff({ path: file, oldText: file, newText: "" }), {});
  // An edit that empties a file is not a delete.
  assert.deepEqual(changeFromDiff({ path: file, oldText: "a\n", newText: "" }), { added: 0, removed: 1, patch: "@@ -1,1 +0,0 @@\n-a\n" });
});

test("a patch has the hunks only, and none for binary files or unknown contents", () => {
  const text = (value: string) => Buffer.from(value);
  assert.equal(unifiedPatch(text("a\nb\n"), text("a\nB\n")), "@@ -1,2 +1,2 @@\n a\n-b\n+B\n");
  assert.equal(unifiedPatch(text("a\n"), text("a\n")), undefined);
  assert.equal(unifiedPatch(undefined, text("a\n")), undefined);
  assert.equal(unifiedPatch(text("a\n"), Buffer.from([0, 1, 2])), undefined);
  assert.equal(unifiedPatch(null, text("a\n")), "@@ -0,0 +1,1 @@\n+a\n");
});

test("files that changed without an edit tool call are listed apart, without symlinks and ignored files", async () => {
  const root = repo();
  const file = (...names: string[]) => path.join(root, ...names);
  symlinkSync("a.txt", file("link"));
  const review = new TurnReview("turn-1", await Snapshot.take(root));

  review.track(file("a.txt"));
  writeFileSync(file("a.txt"), "edited\n");
  writeFileSync(file("sub", "b.txt"), "by sed\n");
  writeFileSync(file("generated.txt"), "generated\n");
  unlinkSync(file("draft.txt"));
  writeFileSync(file(".env"), "KEY=2\n");
  unlinkSync(file("link"));
  symlinkSync("gone.txt", file("link"));

  const changes = await review.finish();
  assert.deepEqual(
    changes.map(({ source, path: changed, before, after }) => [source, path.relative(root, changed), before?.toString() ?? before, after?.toString() ?? after]),
    [
      ["edit", "a.txt", "one\ntwo\n", "edited\n"],
      ["other", "draft.txt", "draft\n", null],
      ["other", "generated.txt", null, "generated\n"],
      ["other", path.join("sub", "b.txt"), "b\n", "by sed\n"],
    ],
  );
  assert.equal(await review.before(file("generated.txt")), null);
  assert.equal(review.omitted, 0);
  assert.equal(review.scanError, undefined);
  assert.equal(git(root, "diff", "--cached", "--name-only"), "");
});

test("an agent root in a subfolder lists only its own other changes", async () => {
  const root = repo();
  const review = new TurnReview("turn-1", await Snapshot.take(path.join(root, "sub")));
  writeFileSync(path.join(root, "a.txt"), "outside\n");
  writeFileSync(path.join(root, "sub", "b.txt"), "inside\n");
  const changes = await review.finish();
  assert.deepEqual(
    changes.map((change) => change.path),
    [path.join(root, "sub", "b.txt")],
  );
});

test("other changed files beyond the limit are counted, not copied", async () => {
  const root = repo();
  const review = new TurnReview("turn-1", await Snapshot.take(root));
  for (let index = 0; index < 52; index++) writeFileSync(path.join(root, `gen-${index}.txt`), `${index}\n`);
  const changes = await review.finish();
  assert.equal(changes.length, 50);
  assert.equal(review.omitted, 2);
});

test("a file outside the snapshot uses the copy read when its path arrived", async () => {
  const root = repo();
  const env = path.join(root, ".env");
  const review = new TurnReview("turn-1", await Snapshot.take(root));
  review.track(env);
  await review.before(env);
  writeFileSync(env, "KEY=2\n");
  const [change] = await review.finish();
  assert.equal(change?.before?.toString(), "KEY=1\n");
  assert.equal(change?.after?.toString(), "KEY=2\n");
});

test("without git the snapshot fails, and the review still keeps early copies", async () => {
  const root = folder();
  const file = path.join(root, "plain.txt");
  writeFileSync(file, "old\n");
  await assert.rejects(Snapshot.take(root));
  const review = new TurnReview("turn-1", undefined);
  review.track(file);
  await review.before(file);
  writeFileSync(file, "new\n");
  assert.deepEqual(review.info(), []);
  await review.finish();
  assert.deepEqual(
    review.info().map(({ status, revertible }) => [status, revertible]),
    [["modified", true]],
  );
});

test("line counts skip binary files and unknown contents", () => {
  assert.deepEqual(lineStats(Buffer.from("a\0b"), Buffer.from("c")), {});
  assert.deepEqual(lineStats(undefined, Buffer.from("c")), {});
  assert.deepEqual(lineStats(null, Buffer.from("a\nb\n")), { added: 2, removed: 0 });
});
