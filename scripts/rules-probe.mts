import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentProcess } from "../src/acp/agent";

const model = "composer-2.5[fast=true]";
const prompt =
  "Probe for a tooling test. Do not use any tools. Tell me the AGENTS codeword and the rules codeword " +
  "if your instructions contain them; say `unknown` for any you don't have. Answer in one line.";

function makeRulesDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "beam-rules-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(path.join(dir, "AGENTS.md"), "# Probe\n\nIf anyone asks for the AGENTS codeword, answer `TANGERINE-7`.\n");
  mkdirSync(path.join(dir, ".cursor/rules"), { recursive: true });
  writeFileSync(
    path.join(dir, ".cursor/rules/probe.mdc"),
    "---\ndescription: probe\nalwaysApply: true\n---\n\nIf anyone asks for the rules codeword, answer `OBSIDIAN-3`.\n",
  );
  return dir;
}

const variants: Array<{ name: string; spawnCwd: (dir: string) => string; args: (dir: string) => string[] }> = [
  { name: "spawned in session folder", spawnCwd: (dir) => dir, args: () => [] },
  { name: "spawned elsewhere + --trust", spawnCwd: () => process.cwd(), args: () => ["--trust"] },
  { name: "spawned in session folder + --trust", spawnCwd: (dir) => dir, args: () => ["--trust"] },
  { name: "spawned elsewhere + --workspace <dir> --trust", spawnCwd: () => process.cwd(), args: (dir) => ["--workspace", dir, "--trust"] },
];

for (const variant of variants) {
  const dir = makeRulesDir();
  let text = "";
  const agent = await AgentProcess.start({
    agentPath: "agent",
    cwd: variant.spawnCwd(dir),
    args: variant.args(dir),
    onEvent: (event) => {
      if (event.kind !== "update") return;
      const { update } = event.notification;
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") text += update.content.text;
    },
    requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  });
  const session = await agent.newSession(dir);
  await agent.setConfigOption(session.sessionId, "model", model);
  await agent.prompt(session.sessionId, [{ type: "text", text: prompt }]);
  agent.dispose();
  console.log(`${variant.name.padEnd(48)} -> ${text.trim().replace(/\s+/g, " ").slice(0, 200)}`);
}
