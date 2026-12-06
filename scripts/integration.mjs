import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const extensionRoot = process.cwd();
const workspace = process.argv[2] ?? process.env.BEAM_TEST_WORKSPACE ?? extensionRoot;
const userData = mkdtempSync(path.join(os.tmpdir(), "beam-vscode-user-"));
const extensions = mkdtempSync(path.join(os.tmpdir(), "beam-vscode-ext-"));
const resultPath = path.join(os.tmpdir(), "beam-integration.json");
rmSync(resultPath, { force: true });

// The `code` shell launcher returns immediately; the app binary stays in the foreground until tests finish.
const vscodeBinary = process.env.VSCODE_BINARY ?? "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const run = spawnSync(
  vscodeBinary,
  [
    "--user-data-dir", userData,
    "--extensions-dir", extensions,
    "--disable-workspace-trust",
    // Crashpad would outlive VS Code while the CLI's detached worker-server runs, and keep this script's stderr open.
    "--disable-crash-reporter",
    "--skip-welcome",
    "--skip-release-notes",
    `--extensionDevelopmentPath=${extensionRoot}`,
    `--extensionTestsPath=${path.join(extensionRoot, "test", "integration.cjs")}`,
    workspace,
  ],
  { stdio: "inherit", env: { ...process.env, BEAM_INTEGRATION_RESULT: resultPath }, timeout: 300_000 },
);

rmSync(userData, { recursive: true, force: true });
rmSync(extensions, { recursive: true, force: true });

if (!existsSync(resultPath)) {
  console.error(`No result written (exit ${run.status}, signal ${run.signal}).`);
  process.exit(1);
}
const result = JSON.parse(readFileSync(resultPath, "utf8"));
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
