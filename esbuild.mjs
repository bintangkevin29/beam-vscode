import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import * as esbuild from "esbuild";

const require = createRequire(import.meta.url);
const watch = process.argv.includes("--watch");
/** `--name=value` */
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const only = option("only");
if (only !== undefined && only !== "webview") throw new Error(`--only=${only}: the only value is "webview".`);
const outdir = option("outdir") ?? "dist/webview";
const outdirFromHere = path.relative(".", outdir);
if (outdirFromHere === "" || outdirFromHere === "dist") throw new Error(`--outdir=${outdir}: use a folder that holds only the webview build.`);

const extension = {
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  // jsonc-parser's UMD build hides its `require` calls from esbuild; its ESM build does not.
  mainFields: ["module", "main"],
};

const webview = {
  entryPoints: ["src/webview/chat.tsx"],
  outdir,
  chunkNames: "chunks/[name]-[hash]",
  assetNames: "assets/[name]-[hash]",
  loader: { ".mp3": "file" },
  platform: "browser",
  format: "esm",
  splitting: true,
  target: "es2022",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production") },
  minify: !watch,
};

// With --only=webview, only the webview's own folder is cleared, so the extension bundle in dist/ stays.
for (const folder of only === "webview" ? [outdir] : ["dist", outdir]) rmSync(folder, { recursive: true, force: true });

// src/usage.ts loads sql.js's WASM from next to the extension bundle.
if (only !== "webview") {
  mkdirSync("dist", { recursive: true });
  copyFileSync(require.resolve("sql.js/dist/sql-wasm.wasm"), "dist/sql-wasm.wasm");
}

for (const options of only === "webview" ? [webview] : [extension, webview]) {
  const context = await esbuild.context({ bundle: true, sourcemap: true, logLevel: "info", ...options });
  if (watch) {
    await context.watch();
  } else {
    await context.rebuild();
    await context.dispose();
  }
}
