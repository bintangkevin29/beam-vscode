import { useSyncExternalStore, type ReactElement } from "react";
import type { IconDef, IconThemeData } from "../protocol";
import { pickIcon } from "./file-icon-lib";
import { Icon } from "./icons";
import { baseName } from "./util";

const TEST_NAME = /\.(test|spec)\.[^.]+$/;

let iconTheme: IconThemeData | null = null;
const listeners = new Set<() => void>();

/** `null` brings back the badges. A font of the theme loads in the background; its glyphs show when it is there. */
export function setIconTheme(theme: IconThemeData | null): void {
  iconTheme = theme;
  for (const font of theme?.fonts ?? []) {
    const face = new FontFace(`beam-icon-${font.id}`, `url(${font.uri})`);
    document.fonts.add(face);
    face.load().catch(() => undefined);
  }
  for (const listener of listeners) listener();
}

function themed(theme: IconThemeData, def: IconDef, size: number): ReactElement | null {
  const box = { width: size, height: size };
  if (def.char) {
    // The glyph box is one em square, and a negative margin gives it the layout size of the icon box, so the glyph stays centered when it is bigger (Seti draws at 150%).
    const em = size * (def.scale ?? 1);
    return <span className="file-ico-glyph" style={{ width: em, height: em, margin: (size - em) / 2, fontFamily: `beam-icon-${def.font}`, fontSize: em, color: def.color }} aria-hidden="true">{def.char}</span>;
  }
  if (!def.uri) return null;
  if (theme.currentColor) return <span className="file-ico-mask" style={{ ...box, maskImage: `url(${def.uri})`, WebkitMaskImage: `url(${def.uri})` }} aria-hidden="true" />;
  return <img className="file-ico-img" src={def.uri} style={box} alt="" draggable={false} />;
}

/** The icon of the user's file icon theme, or a small badge with the file's extension, or a folder icon. `name` can be a path. The CSS is in base.css (`.file-ico`). */
export function FileIcon({ name, folder = false, size = 18 }: { name: string; folder?: boolean; size?: number }): ReactElement {
  const theme = useSyncExternalStore((listener) => (listeners.add(listener), () => void listeners.delete(listener)), () => iconTheme);
  const file = baseName(name);
  const def = theme && pickIcon(theme, file, folder);
  const icon = theme && def && themed(theme, def, size);
  if (icon) return icon;
  if (folder) return <Icon name="folder" size={Math.round(size * 0.8)} className="file-ico-folder" />;
  const dot = file.lastIndexOf(".");
  const extension = dot > 0 ? file.slice(dot + 1).toLowerCase() : "";
  const kind = TEST_NAME.test(file) ? "test" : ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].includes(extension) ? "code" : ["json", "jsonc", "yaml", "yml", "toml"].includes(extension) ? "data" : ["md", "mdx", "txt"].includes(extension) ? "doc" : "other";
  const label = extension === "json" || extension === "jsonc" ? "{}" : extension.slice(0, 3).toUpperCase() || "·";
  return (
    <span className="file-ico" data-kind={kind} style={{ width: size, height: size, fontSize: Math.max(6, Math.round(size * 0.47)) }} aria-hidden="true">
      {label}
    </span>
  );
}
