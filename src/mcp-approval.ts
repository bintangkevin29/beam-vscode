import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { cliCall } from "./acp/agent";

/** The folder of the CLI's per-project files: `$CURSOR_DATA_DIR`, else `~/.cursor`, then `projects/<root with every other character as "-">`. */
export function projectDir(projectRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const data = env.CURSOR_DATA_DIR?.trim() ? env.CURSOR_DATA_DIR : path.join(homedir(), ".cursor");
  return path.join(data, "projects", projectRoot.replace(/[^a-zA-Z0-9]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, ""));
}

/** The CLI replaces `${env:NAME}` in every string of a server before it hashes the config, and leaves it when the variable is unset. `${workspaceFolder}` and `${userHome}` stay as they are. */
function withEnv(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === "string") return value.replace(/\$\{env:([^}]+)\}/g, (match, name: string) => env[name] ?? match);
  if (Array.isArray(value)) return value.map((item) => withEnv(item, env));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withEnv(item, env)]));
  return value;
}

/** The entry that the CLI writes to `mcp-approvals.json` for a server of the project's `.cursor/mcp.json`. It changes when the server's config changes. */
export function approvalKey(name: string, server: unknown, projectRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const hash = createHash("sha256").update(JSON.stringify({ path: projectRoot, server: withEnv(server, env) })).digest("hex").slice(0, 16);
  return `${name}-${hash}`;
}

export interface McpApprovalCheck {
  /** The folder whose `.cursor/mcp.json` the CLI reads (the git root of the agent root). */
  projectRoot: string;
  /** The servers of that file that the CLI skips in ACP mode, because nobody approved them. */
  unapproved: string[];
}

function gitRoot(folder: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "--show-toplevel"], { cwd: folder, timeout: 5000 }, (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined));
  });
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Finds the servers of the project's `.cursor/mcp.json` that the CLI will not load over ACP. `agent` asks the user to approve a server, `agent acp` has no such question and skips it.
 * Returns `undefined` when nothing is wrong or when a file is unreadable: the check must never get in the way of a chat.
 */
export async function checkMcpApprovals(agentRoot: string, env: NodeJS.ProcessEnv = process.env, findGitRoot: (folder: string) => Promise<string | undefined> = gitRoot): Promise<McpApprovalCheck | undefined> {
  const projectRoot = (await findGitRoot(agentRoot)) ?? agentRoot;
  const config = await readJson(path.join(projectRoot, ".cursor", "mcp.json"));
  const servers = (config as { mcpServers?: unknown } | undefined)?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return undefined;
  const folder = projectDir(projectRoot, env);
  const approvals = await readJson(path.join(folder, "mcp-approvals.json"));
  const approved = new Set(Array.isArray(approvals) ? approvals.filter((entry): entry is string => typeof entry === "string") : []);
  const disabledList = await readJson(path.join(folder, "mcp-disabled.json"));
  const disabled = new Set(Array.isArray(disabledList) ? disabledList : []);
  const unapproved = Object.entries(servers)
    .filter(([name, server]) => server && typeof server === "object" && !disabled.has(name) && !approved.has(approvalKey(name, server, projectRoot, env)))
    .map(([name]) => name);
  return unapproved.length ? { projectRoot, unapproved } : undefined;
}

/** The servers that `agent mcp list` prints as `<name>: requires_authentication`. */
export function parseLoginNeeded(stdout: string): string[] {
  return stdout.split(/\r?\n/).flatMap((line) => /^\s*(\S.*?):\s*requires_authentication\s*$/.exec(line)?.[1] ?? []);
}

/**
 * The MCP servers that have no login for this folder. The CLI keeps OAuth tokens per project folder (`mcp-auth.json` in `projectDir`), so a login in the IDE or in another folder does not count, and `agent acp` cannot log in.
 * Runs in the agent root, like the agent process. `agent mcp list` can take 15 seconds; any failure gives an empty list.
 */
export function listLoginNeeded(agentPath: string, agentRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  return new Promise((resolve) => {
    const call = cliCall(agentPath, ["mcp", "list"]);
    execFile(call.file, call.args, { cwd: agentRoot, env: { ...env, ...call.env }, timeout: 60000, shell: call.shell }, (error, stdout) => resolve(error ? [] : parseLoginNeeded(stdout)));
  });
}

/** Approves a server the way `agent mcp enable` does, which writes the CLI's own entry. It runs in the agent root, because the CLI finds the project there. */
export function approveMcpServer(agentPath: string, agentRoot: string, name: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((resolve, reject) => {
    const call = cliCall(agentPath, ["mcp", "enable", name]);
    execFile(call.file, call.args, { cwd: agentRoot, env: { ...env, ...call.env }, timeout: 30000, shell: call.shell }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || stdout || error.message).trim()));
      else resolve();
    });
  });
}
