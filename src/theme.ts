import { parse } from "jsonc-parser";
import * as vscode from "vscode";
import type { ThemeData } from "./protocol";

interface ThemeContribution {
  id?: string;
  label?: string;
  uiTheme?: string;
  path?: string;
}

interface ThemeFile {
  include?: unknown;
  colors?: Record<string, string>;
  tokenColors?: unknown;
}

/** Returns `null` for a theme that no installed extension contributes, or whose token colors are in a `.tmTheme` file. */
export async function loadColorTheme(themeId: string): Promise<ThemeData | null> {
  for (const extension of vscode.extensions.all) {
    const themes = (extension.packageJSON as { contributes?: { themes?: ThemeContribution[] } }).contributes?.themes;
    // VS Code's settings ID for a theme is its `id`, or its `label` when it has no `id`.
    const theme = themes?.find((entry) => (entry.id ?? entry.label) === themeId);
    if (!theme?.path) continue;
    const resolved = await readThemeFile(vscode.Uri.joinPath(extension.extensionUri, theme.path), 0);
    if (!resolved) return null;
    const type = theme.uiTheme === "vs" || theme.uiTheme === "hc-light" ? "light" : "dark";
    return { name: themeId, type, ...resolved };
  }
  return null;
}

async function readThemeFile(uri: vscode.Uri, depth: number): Promise<Omit<ThemeData, "name" | "type"> | null> {
  if (depth > 5) return null;
  const file = parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))) as ThemeFile;
  const base = typeof file.include === "string" ? await readThemeFile(vscode.Uri.joinPath(uri, "..", file.include), depth + 1) : { colors: {}, tokenColors: [] };
  if (!base) return null;
  if (typeof file.tokenColors === "string") return null;
  return {
    colors: { ...base.colors, ...file.colors },
    tokenColors: [...base.tokenColors, ...(Array.isArray(file.tokenColors) ? file.tokenColors : [])],
  };
}
