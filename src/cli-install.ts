import { execFile } from "node:child_process";
import { createWriteStream, existsSync, readdirSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { promisify } from "node:util";

/** The Windows installer is a PowerShell script, which some company machines block. Its first line names the package folder of the newest CLI. */
export const INSTALL_SCRIPT_URL = "https://cursor.com/install?win32=true";

/** The package URL and version from the installer script: `$downloadUrl = 'https://downloads.cursor.com/lab/<version>/'`. */
export function parseInstallScript(script: string, arch: string): { version: string; url: string } | undefined {
  const base = /\$downloadUrl\s*=\s*'(https:\/\/[^']+\/)'/.exec(script)?.[1];
  const version = base && /\/([^/]+)\/$/.exec(base)?.[1];
  if (!base || !version) return undefined;
  return { version, url: `${base}windows/${arch === "arm64" ? "arm64" : "x64"}/agent-cli-package.zip` };
}

/** The `index.js` of the newest `<year>.<month>.<day>-<commit>` folder in `versionsDir`, the layout of both the official installer and `installCli`. */
export function newestCli(versionsDir: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(versionsDir);
  } catch {
    return undefined;
  }
  const key = (name: string) => {
    const date = /^(\d{4})\.(\d{1,2})\.(\d{1,2})/.exec(name);
    return date ? Number(date[1]) * 10_000 + Number(date[2]) * 100 + Number(date[3]) : undefined;
  };
  return names
    .map((name) => ({ name, key: key(name) }))
    .filter((entry): entry is { name: string; key: number } => entry.key !== undefined && existsSync(path.join(versionsDir, entry.name, "index.js")))
    .sort((a, b) => b.key - a.key)
    .map((entry) => path.join(versionsDir, entry.name, "index.js"))[0];
}

/** Downloads the newest CLI package into `versionsDir/<version>` and returns its `index.js`. Windows only: it extracts with the system's `tar.exe` (bsdtar), because Git's GNU `tar` on PATH can't read a zip. */
export async function installCli(versionsDir: string, arch = process.arch): Promise<string> {
  const script = await fetchOk(INSTALL_SCRIPT_URL).then((response) => response.text());
  const latest = parseInstallScript(script, arch);
  if (!latest) throw new Error("couldn't find the package URL in Cursor's install script");
  const target = path.join(versionsDir, latest.version);
  if (existsSync(path.join(target, "index.js"))) return path.join(target, "index.js");
  const work = path.join(versionsDir, `.download-${latest.version}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    const zip = path.join(work, "agent-cli-package.zip");
    const response = await fetchOk(latest.url);
    await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(zip));
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    await promisify(execFile)(tar, ["-xf", zip, "-C", work], { timeout: 300_000 });
    await rename(path.join(work, "dist-package"), target);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return path.join(target, "index.js");
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`);
  return response;
}
