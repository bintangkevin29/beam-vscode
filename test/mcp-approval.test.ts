import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { approvalKey, checkMcpApprovals, parseLoginNeeded, projectDir } from "../src/mcp-approval";

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A project with an `.cursor/mcp.json`, and a data folder for the CLI's approvals. `findGitRoot` stands in for git. */
function project(servers: Record<string, unknown>) {
  const base = mkdtempSync(path.join(tmpdir(), "beam-mcp-test-"));
  folders.push(base);
  const root = path.join(base, "repo");
  mkdirSync(path.join(root, ".cursor"), { recursive: true });
  writeFileSync(path.join(root, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: servers }));
  const env = { CURSOR_DATA_DIR: path.join(base, "data") };
  const approvals = path.join(projectDir(root, env), "mcp-approvals.json");
  const approve = (...entries: string[]) => {
    mkdirSync(path.dirname(approvals), { recursive: true });
    writeFileSync(approvals, JSON.stringify(entries));
  };
  const check = (agentRoot = root) => checkMcpApprovals(agentRoot, env, async () => root);
  return { root, env, approvals, approve, check };
}

test("approvalKey is the entry that the CLI writes (taken from `agent mcp enable`)", () => {
  assert.equal(approvalKey("graft", { command: "graft", args: ["mcp"] }, "/Users/dev/project"), "graft-db28f7e2bba06deb");
});

test("approvalKey resolves ${env:NAME} when the variable is set and leaves it when it is not", () => {
  const server = { command: "x", env: { A: "${env:BEAM_SET}", B: "${env:BEAM_UNSET}" }, args: ["${env:BEAM_SET}", "${workspaceFolder}"] };
  const resolved = { command: "x", env: { A: "value", B: "${env:BEAM_UNSET}" }, args: ["value", "${workspaceFolder}"] };
  assert.equal(approvalKey("s", server, "/r", { BEAM_SET: "value" }), approvalKey("s", resolved, "/r", {}));
  assert.notEqual(approvalKey("s", server, "/r", { BEAM_SET: "other" }), approvalKey("s", server, "/r", { BEAM_SET: "value" }));
});

test("parseLoginNeeded finds the servers that `agent mcp list` prints without a login", () => {
  assert.deepEqual(parseLoginNeeded("trail: ready\natlassian: requires_authentication\r\nmy server: requires_authentication\nx: failed\n"), ["atlassian", "my server"]);
  assert.deepEqual(parseLoginNeeded(""), []);
});

test("projectDir names the CLI's folder for a project", () => {
  assert.equal(projectDir("/Users/me/www/my app", { CURSOR_DATA_DIR: "/data" }), "/data/projects/Users-me-www-my-app");
});

test("a server without an approval is reported, an approved one is not", async () => {
  const p = project({ graft: { command: "graft", args: ["mcp"] }, other: { url: "https://example.com/mcp" } });
  assert.deepEqual((await p.check())?.unapproved, ["graft", "other"]);
  p.approve(approvalKey("graft", { command: "graft", args: ["mcp"] }, p.root));
  assert.deepEqual((await p.check())?.unapproved, ["other"]);
  p.approve(approvalKey("graft", { command: "graft", args: ["mcp"] }, p.root), approvalKey("other", { url: "https://example.com/mcp" }, p.root));
  assert.equal(await p.check(), undefined);
});

test("a changed server config needs a new approval", async () => {
  const p = project({ graft: { command: "graft", args: ["mcp", "--more"] } });
  p.approve(approvalKey("graft", { command: "graft", args: ["mcp"] }, p.root));
  assert.deepEqual((await p.check())?.unapproved, ["graft"]);
});

test("a disabled server is not reported", async () => {
  const p = project({ graft: { command: "graft" } });
  mkdirSync(projectDir(p.root, p.env), { recursive: true });
  writeFileSync(path.join(projectDir(p.root, p.env), "mcp-disabled.json"), JSON.stringify(["graft"]));
  assert.equal(await p.check(), undefined);
});

test("the CLI reads the git root of the agent root, so a folder inside it is checked there", async () => {
  const p = project({ graft: { command: "graft" } });
  const inside = path.join(p.root, "apps", "web");
  mkdirSync(inside, { recursive: true });
  const found = await p.check(inside);
  assert.equal(found?.projectRoot, p.root);
  assert.deepEqual(found?.unapproved, ["graft"]);
});

test("no file, a broken file or no servers give no report", async () => {
  const p = project({});
  assert.equal(await p.check(), undefined);
  writeFileSync(path.join(p.root, ".cursor", "mcp.json"), "{ not json");
  assert.equal(await p.check(), undefined);
  rmSync(path.join(p.root, ".cursor", "mcp.json"));
  assert.equal(await p.check(), undefined);
});
