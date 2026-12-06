import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const WORKSPACE_MARKERS = ["pnpm-workspace.yaml", "nx.json", "turbo.json", "lerna.json", "rush.json"];

export type AgentRootSource = "setting" | "detected" | "workspace-folder";

export interface AgentRoot {
  path: string;
  source: AgentRootSource;
  /** File that identified the root when it was auto-detected. */
  marker?: string;
}

export interface ResolveAgentRootInput {
  /** Value of `beam.agentRoot`; empty means auto-detect. */
  setting?: string;
  /** Folder that relative `setting` values resolve against. */
  settingBase?: string;
  workspaceFolders: string[];
}

export function resolveAgentRoot({ setting, settingBase, workspaceFolders }: ResolveAgentRootInput): AgentRoot | undefined {
  const firstFolder = workspaceFolders[0];

  if (setting?.trim()) {
    const expanded = setting.trim().replace(/^~(?=$|[\\/])/, os.homedir());
    const base = settingBase ?? firstFolder ?? process.cwd();
    return { path: path.resolve(base, expanded), source: "setting" };
  }

  const detected = workspaceFolders.map(detectRepoRoot).filter((root) => root !== undefined);
  const containsAll = detected.find((root) => workspaceFolders.every((folder) => isInside(folder, root.path)));
  const root = containsAll ?? detected[0];
  if (root) return root;

  return firstFolder ? { path: firstFolder, source: "workspace-folder" } : undefined;
}

/** Workspace folders the agent can't see from `root`; pass them with `--add-dir`. */
export function foldersOutsideRoot(root: string, workspaceFolders: string[]): string[] {
  return workspaceFolders.filter((folder) => !isInside(folder, root));
}

export interface RootCandidate {
  label: string;
  description: string;
  /** The value for `beam.agentRoot`; empty means detection. */
  value: string;
}

/** The roots that the picker offers: detection, the repo root that each workspace folder belongs to, and the folders themselves. */
export function rootCandidates(workspaceFolders: string[]): RootCandidate[] {
  const seen = new Set<string>();
  const candidates: RootCandidate[] = [{ label: "Auto-detect", description: "detect the repo root", value: "" }];
  const add = (folder: string, why: string) => {
    if (seen.has(folder)) return;
    seen.add(folder);
    candidates.push({ label: path.basename(folder) || folder, description: `${folder}, ${why}`, value: folder });
  };
  for (const folder of workspaceFolders) {
    const detected = detectRepoRoot(folder);
    if (detected && detected.path !== folder) add(detected.path, `the repo root of ${path.basename(folder) || folder}`);
    add(folder, "workspace folder");
  }
  return candidates;
}

function detectRepoRoot(start: string): AgentRoot | undefined {
  let gitRoot: AgentRoot | undefined;
  for (const dir of ancestors(start)) {
    const marker = WORKSPACE_MARKERS.find((name) => existsSync(path.join(dir, name)));
    if (marker) return { path: dir, source: "detected", marker };
    if (hasPackageWorkspaces(dir)) return { path: dir, source: "detected", marker: "package.json#workspaces" };
    if (!gitRoot && existsSync(path.join(dir, ".git"))) gitRoot = { path: dir, source: "detected", marker: ".git" };
  }
  return gitRoot;
}

function* ancestors(start: string): Generator<string> {
  let dir = path.resolve(start);
  while (true) {
    yield dir;
    const parent = path.dirname(dir);
    if (parent === dir || dir === os.homedir()) return;
    dir = parent;
  }
}

function hasPackageWorkspaces(dir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { workspaces?: unknown };
    return manifest.workspaces != null;
  } catch {
    return false;
  }
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
