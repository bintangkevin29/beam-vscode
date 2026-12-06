import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { reapOrphans, trackAgent } from "../src/orphans";

// Runs for a minute and has a command line that ends in " acp", like the CLI's.
const fakeAgent = (last = "acp") => spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", last], { stdio: "ignore" });
const DEAD = 2_000_000_000;
const exited = (child: ReturnType<typeof fakeAgent>) => new Promise((resolve) => (child.exitCode !== null || child.signalCode ? resolve(null) : child.once("exit", resolve)));

test("reapOrphans stops an agent whose owner is dead, and keeps the rest", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "beam-orphans-"));
  const file = path.join(dir, "agents.txt");
  const orphan = fakeAgent();
  const owned = fakeAgent();
  const reused = fakeAgent("other");
  try {
    await writeFile(file, `${orphan.pid} ${DEAD}\n${owned.pid} ${process.pid}\n${reused.pid} ${DEAD}\n${DEAD - 1} ${DEAD}\n`);
    assert.deepEqual(await reapOrphans(file), [orphan.pid]);
    await exited(orphan);
    assert.equal(owned.exitCode, null);
    assert.equal(reused.exitCode, null);
    assert.equal(await readFile(file, "utf8"), `${owned.pid} ${process.pid}\n`);
  } finally {
    for (const child of [orphan, owned, reused]) child.kill();
    await rm(dir, { recursive: true });
  }
});

test("trackAgent writes the owner, and a missing file reaps nothing", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "beam-orphans-"));
  const file = path.join(dir, "sub", "agents.txt");
  try {
    assert.deepEqual(await reapOrphans(file), []);
    await trackAgent(file, 4242);
    assert.equal(await readFile(file, "utf8"), `4242 ${process.pid}\n`);
  } finally {
    await rm(dir, { recursive: true });
  }
});
