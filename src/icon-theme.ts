import { parse } from "jsonc-parser";
import * as vscode from "vscode";
import type { IconDef, IconThemeData } from "./protocol";

interface Associations {
  file?: string;
  folder?: string;
  fileNames?: Record<string, string>;
  fileExtensions?: Record<string, string>;
  languageIds?: Record<string, string>;
  folderNames?: Record<string, string>;
}

interface IconThemeFile extends Associations {
  fonts?: { id?: string; src?: { path: string }[]; size?: string }[];
  iconDefinitions?: Record<string, { iconPath?: string; fontCharacter?: string; fontColor?: string; fontSize?: string; fontId?: string }>;
  light?: Associations;
  highContrast?: Associations;
  usesCurrentColor?: boolean;
}

interface Contributes {
  iconThemes?: { id?: string; label?: string; path?: string }[];
  languages?: { id: string; extensions?: string[]; filenames?: string[] }[];
}

const contributes = (extension: vscode.Extension<unknown>) => (extension.packageJSON as { contributes?: Contributes }).contributes;

/** The folders of the extensions that offer icon themes. The webview may load images and fonts from them. */
export function iconThemeRoots(): vscode.Uri[] {
  return vscode.extensions.all.filter((extension) => contributes(extension)?.iconThemes?.length).map((extension) => extension.extensionUri);
}

/** Returns `null` for "None", for a theme that no installed extension offers (and no default), and on any failure. */
export async function loadIconTheme(webview: vscode.Webview): Promise<IconThemeData | null> {
  const config = vscode.workspace.getConfiguration("workbench");
  const value = config.get<string | null>("iconTheme");
  if (!value) return null;
  // VS Code shows the default theme for an ID that it does not know.
  for (const id of [value, config.inspect<string>("iconTheme")?.defaultValue]) {
    for (const extension of vscode.extensions.all) {
      const entry = contributes(extension)?.iconThemes?.find((theme) => (theme.id ?? theme.label) === id);
      if (!entry?.path) continue;
      const file = vscode.Uri.joinPath(extension.extensionUri, entry.path);
      return flatten(webview, vscode.Uri.joinPath(file, ".."), parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(file))) as IconThemeFile);
    }
  }
  return null;
}

function flatten(webview: vscode.Webview, dir: vscode.Uri, file: IconThemeFile): IconThemeData {
  const kind = vscode.window.activeColorTheme.kind;
  const over = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight ? file.light : kind === vscode.ColorThemeKind.HighContrast ? file.highContrast : undefined;
  const pick = <K extends "fileNames" | "fileExtensions" | "languageIds" | "folderNames">(key: K) => ({ ...file[key], ...over?.[key] });
  const fileNames = pick("fileNames");
  const fileExtensions = pick("fileExtensions");
  const languageIds = pick("languageIds");
  // A language ID is the weakest match, so it fills only the extensions and names that the theme leaves open.
  for (const extension of vscode.extensions.all) {
    for (const language of contributes(extension)?.languages ?? []) {
      const id = languageIds[language.id];
      if (!id) continue;
      for (const ext of language.extensions ?? []) fileExtensions[ext.replace(/^\./, "").toLowerCase()] ??= id;
      for (const name of language.filenames ?? []) fileNames[name.toLowerCase()] ??= id;
    }
  }
  const url = (path: string) => webview.asWebviewUri(vscode.Uri.joinPath(dir, path)).toString();
  const fonts = (file.fonts ?? []).flatMap((font) => (font.id && font.src?.[0] ? [{ id: font.id, uri: url(font.src[0].path), size: font.size }] : []));
  const icons: Record<string, IconDef> = {};
  for (const [id, def] of Object.entries(file.iconDefinitions ?? {})) {
    if (def.iconPath) icons[id] = { uri: url(def.iconPath) };
    else if (def.fontCharacter) {
      const font = fonts.find((candidate) => candidate.id === def.fontId) ?? fonts[0];
      const percent = parseFloat(def.fontSize ?? font?.size ?? "100");
      icons[id] = { char: String.fromCodePoint(parseInt(def.fontCharacter.replace(/^\\/, ""), 16)), font: font?.id, scale: percent / 100, color: def.fontColor };
    }
  }
  return {
    fonts: fonts.map(({ id, uri }) => ({ id, uri })),
    icons,
    currentColor: file.usesCurrentColor === true,
    file: over?.file ?? file.file,
    folder: over?.folder ?? file.folder,
    fileNames,
    fileExtensions,
    folderNames: pick("folderNames"),
  };
}
