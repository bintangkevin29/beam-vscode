import { useSyncExternalStore } from "react";
import { createHighlighterCore, type HighlighterCore, type LanguageRegistration, type ThemedToken, type ThemeRegistrationAny } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { ThemeData } from "../protocol";
import { fenceLanguages } from "./diff-lib";

type Loader<T> = () => Promise<{ default: T }>;

// Each import becomes its own chunk. All of Shiki's languages together are about 10 MB.
const languages: Record<string, Loader<LanguageRegistration[]>> = {
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  make: () => import("shiki/langs/make.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

/** Markdown fence names and VS Code language IDs (from Add Selection) that differ from the Shiki names above. */
const aliases: Record<string, string> = {
  bash: "shellscript",
  "c++": "cpp",
  cc: "cpp",
  cjs: "javascript",
  console: "shellscript",
  cs: "csharp",
  cts: "typescript",
  docker: "dockerfile",
  dockercompose: "yaml",
  gql: "graphql",
  golang: "go",
  h: "c",
  hpp: "cpp",
  htm: "html",
  javascriptreact: "jsx",
  js: "javascript",
  json5: "jsonc",
  kt: "kotlin",
  makefile: "make",
  md: "markdown",
  mjs: "javascript",
  mts: "typescript",
  patch: "diff",
  ps1: "powershell",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "shellscript",
  shell: "shellscript",
  svg: "xml",
  ts: "typescript",
  typescriptreact: "tsx",
  yml: "yaml",
  zsh: "shellscript",
};

const fallbackThemes: Record<string, Loader<ThemeRegistrationAny>> = {
  "vscode-light": () => import("shiki/themes/light-plus.mjs"),
  "vscode-high-contrast": () => import("shiki/themes/github-dark-high-contrast.mjs"),
  "vscode-high-contrast-light": () => import("shiki/themes/github-light-high-contrast.mjs"),
};
const defaultTheme: Loader<ThemeRegistrationAny> = () => import("shiki/themes/dark-plus.mjs");

let highlighter: Promise<HighlighterCore> | undefined;
const loadingLanguages = new Map<string, Promise<void>>();
let themeName: string | undefined;
let themeVersion = 0;
const listeners = new Set<() => void>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({ themes: [], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) });
  return highlighter;
}

/** `null` selects the bundled theme that matches the webview's theme kind. */
export async function setTheme(data: ThemeData | null): Promise<void> {
  const shiki = await getHighlighter();
  const kind = document.body.dataset.vscodeThemeKind ?? "";
  const fallback = async () => (await (fallbackThemes[kind] ?? defaultTheme)()).default;
  let theme: ThemeRegistrationAny = data?.tokenColors.length ? ({ ...data, name: `beam-${themeVersion + 1}` } as ThemeRegistrationAny) : await fallback();
  try {
    await shiki.loadTheme(theme);
  } catch {
    if (!data?.tokenColors.length) return;
    theme = await fallback();
    await shiki.loadTheme(theme);
  }
  themeName = theme.name;
  themeVersion++;
  for (const listener of listeners) listener();
}

/** Changes after each `setTheme`, so code blocks highlight again. */
export function useThemeVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => themeVersion,
  );
}

function resolveLanguage(language: string): string | undefined {
  for (const name of fenceLanguages(language)) {
    if (Object.hasOwn(languages, name)) return name;
    if (Object.hasOwn(aliases, name)) return aliases[name];
  }
  return undefined;
}

/** Returns `null` for an unknown language or before the first theme has loaded. */
export async function highlight(code: string, language: string): Promise<ThemedToken[][] | null> {
  const id = resolveLanguage(language);
  const loader = id ? languages[id] : undefined;
  if (!id || !loader || !themeName) return null;
  const shiki = await getHighlighter();
  if (!loadingLanguages.has(id)) loadingLanguages.set(id, loader().then((module) => shiki.loadLanguage(module.default)));
  await loadingLanguages.get(id);
  return shiki.codeToTokensBase(code, { lang: id, theme: themeName });
}
