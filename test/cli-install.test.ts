import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { newestCli, parseInstallScript } from "../src/cli-install";

test("the package URL comes from the first line of Cursor's Windows install script", () => {
  const script = "$downloadUrl = 'https://downloads.cursor.com/lab/2026.10.22-27dcf5f/'\nWrite-Host 'Install it from https://git-scm.com/download/win'\n";
  assert.deepEqual(parseInstallScript(script, "x64"), { version: "2026.10.22-27dcf5f", url: "https://downloads.cursor.com/lab/2026.10.22-27dcf5f/windows/x64/agent-cli-package.zip" });
  assert.equal(parseInstallScript(script, "arm64")?.url, "https://downloads.cursor.com/lab/2026.10.22-27dcf5f/windows/arm64/agent-cli-package.zip");
  assert.equal(parseInstallScript(script, "ia32")?.url.includes("/windows/x64/"), true);
  assert.equal(parseInstallScript("<html>blocked by proxy</html>", "x64"), undefined);
});

test("newestCli picks the newest dated folder that has an index.js", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "beam-cli-versions-"));
  try {
    for (const name of ["2026.9.30-aaa", "2026.10.2-bbb", "2026.10.22-ccc", ".download-2026.11.1-ddd", "promote-staged.cmd"]) {
      mkdirSync(path.join(dir, name));
      if (name !== "2026.10.22-ccc") writeFileSync(path.join(dir, name, "index.js"), "");
    }
    assert.equal(newestCli(dir), path.join(dir, "2026.10.2-bbb", "index.js"), "10.22 has no index.js, and 10.2 beats 9.30 by number");
    assert.equal(newestCli(path.join(dir, "missing")), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
