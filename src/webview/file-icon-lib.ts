import type { IconDef, IconThemeData } from "../protocol";

/** Picks the icon of a file or folder like VS Code does: the whole name, then the longest extension, then the default. `base` is a file name, not a path. */
export function pickIcon(theme: IconThemeData, base: string, folder: boolean): IconDef | undefined {
  const name = base.toLowerCase();
  if (folder) return theme.icons[theme.folderNames[name] ?? theme.folder ?? ""];
  let id = theme.fileNames[name];
  // "a.test.ts" tries "test.ts", then "ts".
  for (let dot = name.indexOf("."); !id && dot >= 0; dot = name.indexOf(".", dot + 1)) id = theme.fileExtensions[name.slice(dot + 1)];
  return theme.icons[id ?? theme.file ?? ""];
}
