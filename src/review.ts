import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTwoFilesPatch, diffLines } from "diff";
import type { EditChangeInfo, FileChangeInfo } from "./protocol";

/** Larger files get no copy, so no diff and no revert. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15_000;
const DIFF_TIMEOUT_MS = 500;
/** Git modes of a missing file and of regular files. A symlink's blob is its target path, so writing it back would write through the link. */
const FILE_MODES = new Set(["000000", "100644", "100755"]);
// ponytail: one `git cat-file` per file keeps the turn end short only for a few files; read the blobs with `git cat-file --batch` if real turns need more.
const MAX_OTHER_FILES = 50;

/** File contents; `null` means the file does not exist. */
export type Content = Buffer | null;

/**
 * The working tree of the agent root at the start of a turn, as a git tree: tracked and untracked files, without ignored files.
 * Git writes its index and new objects to a temp folder and reads existing objects from the repository, so the repository's index and objects stay unchanged.
 */
export class Snapshot {
  private constructor(
    private readonly root: string,
    /** The agent root relative to the top of the repository, for example `apps/web/`. */
    private readonly prefix: string,
    private readonly tree: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly dir: string,
  ) {}

  /** Fails when the agent root is not in a git repository. */
  static async take(root: string): Promise<Snapshot> {
    const [prefix = "", index = "", objects = ""] = (await git(root, ["rev-parse", "--show-prefix", "--git-path", "index", "--git-path", "objects"])).toString().split("\n");
    const dir = await mkdtemp(path.join(os.tmpdir(), "beam-snapshot-"));
    try {
      const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, "index"), GIT_OBJECT_DIRECTORY: path.join(dir, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: path.resolve(root, objects) };
      await mkdir(env.GIT_OBJECT_DIRECTORY);
      // With the repository's index, git hashes only the files that changed since. A repository without commits can have no index.
      await copyFile(path.resolve(root, index), env.GIT_INDEX_FILE).catch(() => undefined);
      await git(root, ["add", "--all", "--", "."], env);
      const tree = (await git(root, ["write-tree"], env)).toString().trim();
      return new Snapshot(root, prefix, tree, env, dir);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** `undefined` when the snapshot does not have the file: it is outside the agent root, ignored, in a submodule or did not exist. */
  async read(file: string): Promise<Buffer | undefined> {
    const relative = path.relative(this.root, file);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined;
    return git(this.root, ["cat-file", "blob", `${this.tree}:${this.prefix}${relative.split(path.sep).join("/")}`], this.env).catch(() => undefined);
  }

  /** The regular files under the agent root that differ from the snapshot now, whoever changed them. Adds the current files to the temp index only. */
  async changedFiles(): Promise<Array<{ path: string; created: boolean }>> {
    await git(this.root, ["add", "--all", "--", "."], this.env);
    const tree = (await git(this.root, ["write-tree"], this.env)).toString().trim();
    const fields = (await git(this.root, ["diff-tree", "-r", "-z", "--no-renames", "--relative", this.tree, tree], this.env)).toString().split("\0");
    const changed: Array<{ path: string; created: boolean }> = [];
    // Each change is `:<old mode> <new mode> <old hash> <new hash> <status>`, then the path relative to the agent root.
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const [oldMode = "", newMode = "", , , status] = fields[index]!.slice(1).split(" ");
      if (FILE_MODES.has(oldMode) && FILE_MODES.has(newMode)) changed.push({ path: path.join(this.root, ...fields[index + 1]!.split("/")), created: status === "A" });
    }
    return changed;
  }

  dispose(): Promise<void> {
    return rm(this.dir, { recursive: true, force: true });
  }
}

export interface FileChange {
  path: string;
  /** `other`: no edit tool call touched the file, so a shell command, the user or another program changed it. */
  source: "edit" | "other";
  /** `undefined` when beam has no copy of the file from before the turn. */
  before: Content | undefined;
  after: Content;
  added?: number;
  removed?: number;
  reverted: boolean;
}

interface Tracked {
  /** Read when the path first arrives. In one probe run that was before the CLI wrote the file. Used for files that the snapshot does not have. */
  early: Promise<Content | undefined>;
  /** The CLI's diff marked the file as new. */
  created: boolean;
}

/** The files that the edit tool calls of one turn touched, and their contents before and after the turn. */
export class TurnReview {
  private readonly tracked = new Map<string, Tracked>();
  private readonly befores = new Map<string, Content | undefined>();
  /** The contents of each file after its newest edit tool call, read by `edited`. */
  private readonly latest = new Map<string, Content | undefined>();
  /** The reads of `edited` run one after another. */
  private reading: Promise<void> = Promise.resolve();
  /** The files with a net change: the edited files in the order the turn first touched them, then the other changed files. Filled by `finish`. */
  changes: FileChange[] = [];
  /** Other changed files beyond `MAX_OTHER_FILES`, which have no copies and are not in `changes`. */
  omitted = 0;
  /** Set when `finish` could not look for other changed files. */
  scanError?: unknown;

  constructor(
    readonly id: string,
    private snapshot: Snapshot | undefined,
  ) {}

  track(file: string, created = false): void {
    const tracked = this.tracked.get(file) ?? { early: readContent(file), created: false };
    tracked.created ||= created;
    this.tracked.set(file, tracked);
  }

  /**
   * The change that one completed edit tool call made. It compares the file now with the contents after the file's previous edit in this turn, or with the contents before the turn for the first one. The calls run one after another, in the order they are made.
   * A write that comes after the tool call's completed update but before the read shows up in this edit, as the next edit's change then is smaller.
   */
  edited(file: string): Promise<EditChangeInfo> {
    const run = this.reading.then(async () => {
      const before = this.latest.has(file) ? this.latest.get(file) : await this.before(file);
      const after = await readContent(file);
      this.latest.set(file, after);
      if (before === undefined || after === undefined) return {};
      const patch = unifiedPatch(before, after);
      return { ...lineStats(before, after), ...(patch === undefined ? {} : { patch }) };
    });
    this.reading = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** The file's contents before the turn. */
  async before(file: string): Promise<Content | undefined> {
    if (this.befores.has(file)) return this.befores.get(file);
    const fromSnapshot = await this.snapshot?.read(file);
    if (fromSnapshot) return fromSnapshot;
    const tracked = this.tracked.get(file);
    if (!tracked) return undefined;
    return tracked.created ? null : tracked.early;
  }

  /** Reads the current contents of the touched files, looks for other changed files in the snapshot and deletes the snapshot. Leaves out files without a net change. */
  async finish(): Promise<FileChange[]> {
    // An edit that completed last may still be reading, and it needs the snapshot.
    await this.reading;
    for (const file of this.tracked.keys()) {
      const before = await this.before(file);
      this.befores.set(file, before);
      const after = await readContent(file);
      if (after === undefined || sameContent(before, after)) continue;
      this.changes.push({ path: file, source: "edit", before, after, ...lineStats(before, after), reverted: false });
    }
    await this.findOtherChanges().catch((error: unknown) => (this.scanError = error));
    await this.dispose();
    return this.changes;
  }

  private async findOtherChanges(): Promise<void> {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    let kept = 0;
    for (const { path: file, created } of await snapshot.changedFiles()) {
      if (this.tracked.has(file)) continue;
      if (kept === MAX_OTHER_FILES) {
        this.omitted++;
        continue;
      }
      const before = created ? null : await snapshot.read(file);
      const after = await readContent(file);
      if (after === undefined || sameContent(before, after)) continue;
      this.befores.set(file, before);
      this.changes.push({ path: file, source: "other", before, after, ...lineStats(before, after), reverted: false });
      kept++;
    }
  }

  /**
   * The files that an edit tool call touched, even when they have no net change. Another chat's review that ran at the same time uses this to warn about shared files.
   * The other changes are left out: the scan lists every file that changed during the turn, so it also lists the files that another chat's agent edited.
   */
  touchedPaths(): string[] {
    return [...this.tracked.keys()];
  }

  async dispose(): Promise<void> {
    const snapshot = this.snapshot;
    this.snapshot = undefined;
    await snapshot?.dispose();
  }

  info(): FileChangeInfo[] {
    return this.changes.map(({ path, source, before, after, added, removed, reverted }) => {
      const patch = source === "edit" ? unifiedPatch(before, after) : undefined;
      return {
        path,
        source,
        status: before === null ? "added" : after === null ? "deleted" : "modified",
        added,
        removed,
        revertible: before !== undefined,
        reverted,
        ...(patch === undefined ? {} : { patch }),
      };
    });
  }
}

/** The patch is part of the `changes` message, so a larger one is left out. The Diff button still opens the whole file. */
const MAX_PATCH_CHARS = 200_000;

/** Hunks with three lines of context and no file headers. `undefined` for binary files, unknown contents, a diff that takes too long and a patch that is too large. */
export function unifiedPatch(before: Content | undefined, after: Content): string | undefined {
  if (before === undefined) return undefined;
  const [oldText, newText] = [before, after].map((content) => (content === null ? "" : content.includes(0) ? undefined : content.toString("utf8")));
  if (oldText === undefined || newText === undefined) return undefined;
  const patch = createTwoFilesPatch("a", "b", oldText, newText, "", "", { context: 3, timeout: DIFF_TIMEOUT_MS });
  // The first three lines are the separator and the two file headers.
  const hunks = patch?.split("\n").slice(3).join("\n");
  return hunks && hunks.length <= MAX_PATCH_CHARS ? hunks : undefined;
}

/**
 * The change of an edit tool call from the `diff` entry in its completed update, for a replayed chat, which has no copies of files. The entry has the whole text of the file before and after the edit, with two exceptions (verified on CLI `2026.10.22-27dcf5f`):
 * a created file has `oldText` `-- /dev/null` and a `newText` that starts with a `++ b/<path>` header line, and a delete has the path as `oldText` and an empty `newText`, so a delete has no change here.
 */
export function changeFromDiff(block: { path: string; oldText?: string | null; newText: string }): EditChangeInfo {
  const { oldText, newText } = block;
  if (oldText === block.path && newText === "") return {};
  const created = oldText == null || /^-+ \/dev\/null/.test(oldText);
  const lines = newText.split("\n");
  const content = created && /^\+{2,3} /.test(lines[0] ?? "") ? lines.slice(1).join("\n") : newText;
  const before = created ? null : Buffer.from(oldText);
  const after = Buffer.from(content);
  const patch = unifiedPatch(before, after);
  return { ...lineStats(before, after), ...(patch === undefined ? {} : { patch }) };
}

/** `undefined` when the file is too large, not a regular file or unreadable. */
export async function readContent(file: string): Promise<Content | undefined> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    return await readFile(file);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

export function sameContent(a: Content | undefined, b: Content | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.equals(b);
}

/** No counts for binary files, unknown contents or a diff that takes too long. */
export function lineStats(before: Content | undefined, after: Content): { added?: number; removed?: number } {
  if (before === undefined) return {};
  const [oldText, newText] = [before, after].map((content) => (content === null ? "" : content.includes(0) ? undefined : content.toString("utf8")));
  if (oldText === undefined || newText === undefined) return {};
  const changes = diffLines(oldText, newText, { timeout: DIFF_TIMEOUT_MS });
  if (!changes) return {};
  let added = 0;
  let removed = 0;
  for (const change of changes) {
    if (change.added) added += change.count;
    else if (change.removed) removed += change.count;
  }
  return { added, removed };
}

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env, encoding: "buffer", maxBuffer: MAX_FILE_BYTES + 1024, timeout: GIT_TIMEOUT_MS }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}
