// Runs the `bench` preview scenario in headless Chrome and prints how long the frames get while a long reply streams in.
// Usage: node scripts/bench-reply.mjs [--port=<n>] [--runs=<n>] [--timeout=<seconds>] [total=30000 size=100 lines=40 lang=ts ...]
// A preview server must run: `node esbuild.mjs --only=webview --outdir=<dir>`, then `WEBVIEW_DIST=<dir> PORT=<n> node scripts/webview-preview.mjs`. The extra arguments are query parameters of the scenario.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const port = Number(option("port", 4777));
const runs = Number(option("runs", 3));
const timeout = Number(option("timeout", 120));
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const query = new URLSearchParams({ scenario: "bench", empty: "1" });
for (const arg of args.filter((arg) => !arg.startsWith("--"))) query.set(...arg.split("="));
const url = `http://127.0.0.1:${port}/?${query}`;

const profile = await mkdtemp(path.join(tmpdir(), "beam-bench-"));
const debugPort = 9300 + Math.floor(Math.random() * 500);
const browser = spawn(chrome, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "--headless=new", "--no-first-run", "--disable-gpu", "--window-size=440,900", "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  let target;
  for (let attempt = 0; attempt < 50 && !target; attempt++) {
    await sleep(200);
    target = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json()).then((list) => list.find((entry) => entry.type === "page")).catch(() => undefined);
  }
  if (!target) throw new Error("Chrome did not start");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  let id = 0;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
  };
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      pending.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;

  console.log(url);
  for (let run = 1; run <= runs; run++) {
    await call("Page.navigate", { url });
    let result;
    let before;
    let after;
    const metrics = async () => Object.fromEntries((await call("Performance.getMetrics")).result.metrics.map((metric) => [metric.name, metric.value]));
    await call("Performance.enable");
    for (let attempt = 0; attempt < timeout * 50 && !result; attempt++) {
      await sleep(20);
      if (!before && (await evaluate("!!window.beamBenchStarted"))) before = await metrics();
      if (before) result = await evaluate("window.beamBench ? JSON.stringify(window.beamBench) : ''");
    }
    if (result) {
      after = await metrics();
      // The CPU time of the main thread (TaskDuration) and of scripts (ScriptDuration) while the reply streamed in, in milliseconds.
      result = JSON.stringify({ ...JSON.parse(result), cpuMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000), scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000), layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000) });
    }
    console.log(`run ${run}: ${result || `no result after ${timeout} seconds; page: ${await evaluate("JSON.stringify({ visibility: document.visibilityState, nodes: document.getElementsByTagName('*').length, text: document.body.innerText.slice(0, 300) })")}`}`);
  }
} finally {
  browser.kill();
  await sleep(300);
  await rm(profile, { recursive: true, force: true });
}
