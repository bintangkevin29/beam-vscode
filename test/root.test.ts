import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { foldersOutsideRoot, resolveAgentRoot, rootCandidates } from "../src/root";

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A temp folder with the given files and folders; a path that ends with `/` is a folder. */
function tree(...entries: string[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "beam-root-test-"));
  folders.push(root);
  for (const entry of entries) {
    const target = path.join(root, entry);
    if (entry.endsWith("/")) mkdirSync(target, { recursive: true });
    else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, entry.endsWith("package.json") ? "{}" : "");
    }
  }
  return root;
}

function withHome<T>(home: string, run: () => T): T {
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    return run();
  } finally {
    process.env.HOME = saved;
  }
}

test("the setting wins; a relative setting resolves against the setting base, else the first folder, and ~ is the home folder", () => {
  const root = tree("repo/nx.json", "repo/apps/web/");
  const app = path.join(root, "repo/apps/web");
  assert.deepEqual(resolveAgentRoot({ setting: " ../.. ", workspaceFolders: [app] }), { path: path.join(root, "repo"), source: "setting" });
  assert.deepEqual(resolveAgentRoot({ setting: "sub", settingBase: root, workspaceFolders: [app] }), { path: path.join(root, "sub"), source: "setting" });
  assert.deepEqual(resolveAgentRoot({ setting: "/abs/path", workspaceFolders: [app] }), { path: "/abs/path", source: "setting" });
  assert.deepEqual(
    withHome(root, () => resolveAgentRoot({ setting: "~/repo", workspaceFolders: [app] })),
    { path: path.join(root, "repo"), source: "setting" },
  );
  assert.deepEqual(resolveAgentRoot({ setting: "  ", workspaceFolders: [app] }), { path: path.join(root, "repo"), source: "detected", marker: "nx.json" });
});

test("detection takes the nearest workspace marker, even above a nearer .git", () => {
  const root = tree("mono/pnpm-workspace.yaml", "mono/.git/", "mono/packages/lib/.git/", "mono/packages/lib/src/");
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: [path.join(root, "mono/packages/lib/src")] }), {
    path: path.join(root, "mono"),
    source: "detected",
    marker: "pnpm-workspace.yaml",
  });
});

test("a worktree inside the repo resolves to itself: its .git is a file, and the repo's .git is further up", () => {
  const root = tree("repo/.git/", "repo/nx.json", "repo/.beamworktree/a/.git", "repo/.beamworktree/a/nx.json", "repo/.beamworktree/a/src/", "plain/.git/", "plain/.beamworktree/b/.git", "plain/.beamworktree/b/src/");
  const a = path.join(root, "repo/.beamworktree/a");
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: [a] }), { path: a, source: "detected", marker: "nx.json" });
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: [path.join(a, "src")] }), { path: a, source: "detected", marker: "nx.json" });
  const b = path.join(root, "plain/.beamworktree/b");
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: [path.join(b, "src")] }), { path: b, source: "detected", marker: ".git" });
  assert.deepEqual(rootCandidates([a]).map((candidate) => candidate.value), ["", a]);
});

test("package.json counts as a marker only with a workspaces field; without any marker the nearest .git wins", () => {
  const root = tree("plain/.git/", "plain/package.json", "plain/app/", "ws/app/");
  writeFileSync(path.join(root, "ws/package.json"), JSON.stringify({ workspaces: ["app"] }));
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: [path.join(root, "plain/app")] }), { path: path.join(root, "plain"), source: "detected", marker: ".git" });
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: [path.join(root, "ws/app")] }), { path: path.join(root, "ws"), source: "detected", marker: "package.json#workspaces" });
});

test("detection doesn't look above the home folder, and falls back to the first workspace folder", () => {
  const root = tree("nx.json", "home/project/");
  const project = path.join(root, "home/project");
  assert.deepEqual(withHome(path.join(root, "home"), () => resolveAgentRoot({ workspaceFolders: [project] })), { path: project, source: "workspace-folder" });
  assert.equal(resolveAgentRoot({ workspaceFolders: [] }), undefined);
});

test("with several folders, a detected root that contains all of them wins over the first folder's root", () => {
  const root = tree(".git/", "one/turbo.json", "one/app/", "two/");
  const folders = [path.join(root, "one/app"), path.join(root, "two")];
  assert.deepEqual(resolveAgentRoot({ workspaceFolders: folders }), { path: root, source: "detected", marker: ".git" });
});

test("the root picker offers detection, the repo root of each folder and the folders themselves, each once", () => {
  const root = tree(".git/", "repo/nx.json", "repo/apps/web/", "other/");
  const app = path.join(root, "repo/apps/web");
  const candidates = rootCandidates([app, path.join(root, "other")]);
  // `other` has no marker of its own, so its repo root is the outer `.git`.
  assert.deepEqual(candidates.map((candidate) => candidate.value), ["", path.join(root, "repo"), app, root, path.join(root, "other")]);
  assert.equal(candidates[0]!.label, "Auto-detect");
  assert.match(candidates[1]!.description, /the repo root of web$/);
});

test("folders outside the root are the ones to pass with --add-dir, and a shared name prefix is not inside", () => {
  assert.deepEqual(foldersOutsideRoot("/work/app", ["/work/app", "/work/app/src", "/work/app2", "/other"]), ["/work/app2", "/other"]);
});
