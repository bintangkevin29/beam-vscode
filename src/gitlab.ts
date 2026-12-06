// Reads merge requests from a GitLab server with a personal access token (scope `read_api`). beam only reads: it never writes to GitLab.
import type { MergeRequestInfo } from "./protocol";

export interface Remote {
  /** `https://gitlab.example.com`, with a port when the remote URL has one. An ssh remote gives https. */
  origin: string;
  /** `group/subgroup/project` */
  project: string;
}

export interface MergeRequestDetail {
  title: string;
  description: string;
  source: string;
  target: string;
  /** The commit that the request branched from, and the newest commit of its branch. */
  base: string;
  head: string;
}

export class GitlabError extends Error {}

/** The server and project of a git remote URL: `https://user@host/group/project.git`, `git@host:group/project.git` and `ssh://git@host:2222/group/project.git`. */
export function parseRemote(url: string): Remote | undefined {
  const text = url.trim();
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(text);
  let origin: string;
  let path: string;
  if (scp) {
    origin = `https://${scp[1]}`;
    path = scp[2]!;
  } else {
    try {
      const parsed = new URL(text);
      origin = parsed.protocol === "http:" || parsed.protocol === "https:" ? `${parsed.protocol}//${parsed.host}` : `https://${parsed.hostname}`;
      path = parsed.pathname;
    } catch {
      return undefined;
    }
  }
  const project = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return project.includes("/") ? { origin, project } : undefined;
}

export type NamedRemote = Remote & { name: string };

/** The remote to read a merge request from: the one `name`d, else the only one of `project`, else the only one at all, else the `saved` pick. `undefined` means the user must pick. */
export function pickRemote(remotes: NamedRemote[], name?: string, project?: string, saved?: string): NamedRemote | undefined {
  if (name) return remotes.find((remote) => remote.name === name);
  const fit = project ? remotes.filter((remote) => remote.project.toLowerCase() === project.toLowerCase()) : remotes;
  return fit.length === 1 ? fit[0] : fit.find((remote) => remote.name === saved);
}

async function get(remote: Remote, token: string, route: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${remote.origin}/api/v4/${route}`, { headers: { "PRIVATE-TOKEN": token }, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    throw new GitlabError(`beam couldn't reach ${remote.origin}${cause ? ` (${cause})` : ""}.`);
  }
  if (response.status === 401) throw new GitlabError("GitLab rejected the token. Set a new one with the read_api scope.");
  if (response.status === 404) throw new GitlabError(`GitLab has no project ${remote.project}, or the token can't see it.`);
  if (!response.ok) throw new GitlabError(`GitLab answered ${response.status}.`);
  return response.json();
}

const project = (remote: Remote) => `projects/${encodeURIComponent(remote.project)}/merge_requests`;
const text = (value: unknown) => (typeof value === "string" ? value : "");

export function parseMergeRequests(data: unknown): MergeRequestInfo[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw: Record<string, unknown> | null) => {
    const iid = Number(raw?.iid);
    if (!raw || !Number.isInteger(iid)) return [];
    const author = (raw.author as { username?: unknown } | null)?.username;
    return [{ iid, title: text(raw.title), author: text(author), source: text(raw.source_branch), target: text(raw.target_branch), draft: raw.draft === true || raw.work_in_progress === true, updated: text(raw.updated_at) }];
  });
}

/** `base_sha` is null when the branch shares no history with its target; `start_sha` then stands in. */
export function parseMergeRequest(data: unknown): MergeRequestDetail {
  const raw = (data ?? {}) as Record<string, unknown>;
  const refs = (raw.diff_refs ?? {}) as Record<string, unknown>;
  const base = text(refs.base_sha) || text(refs.start_sha);
  const head = text(refs.head_sha) || text(raw.sha);
  if (!base || !head) throw new GitlabError("GitLab has no diff for this merge request yet. Try again in a moment.");
  return { title: text(raw.title), description: text(raw.description), source: text(raw.source_branch), target: text(raw.target_branch), base, head };
}

/** The open merge requests of the project, newest change first. */
export async function listMergeRequests(remote: Remote, token: string): Promise<MergeRequestInfo[]> {
  return parseMergeRequests(await get(remote, token, `${project(remote)}?state=opened&order_by=updated_at&per_page=50`));
}

export async function getMergeRequest(remote: Remote, token: string, iid: number): Promise<MergeRequestDetail> {
  return parseMergeRequest(await get(remote, token, `${project(remote)}/${iid}`));
}
