/** The fence name of a block that the panel draws as a diagram. */
export function isMermaid(language: string): boolean {
  return language.toLowerCase() === "mermaid";
}

/** A block that the panel draws as an image: an `svg` fence, or an `xml`, `html` or unnamed fence whose whole text is one `<svg>` element. */
export function isSvg(code: string, language: string): boolean {
  const name = language.toLowerCase();
  return name === "svg" || (["", "xml", "html"].includes(name) && /^\s*(<\?xml[^>]*>\s*)?<svg\b[\s\S]*<\/svg>\s*$/i.test(code));
}

/** Blocks whose text is not code for a file: the Apply button stays away from them. */
export function canApply(language: string): boolean {
  return !["mermaid", "text", "txt", "plaintext"].includes(language.toLowerCase());
}

/** `block` is the Markdown source of a fenced block, from its opening fence to the end of its node. A block that streams in has no closing fence yet. */
export function isClosedFence(block: string): boolean {
  const lines = block.trimEnd().split("\n");
  const open = /^[\s>]*(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  if (!open || lines.length < 2) return false;
  const close = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(lines.at(-1)!)?.[1];
  return close !== undefined && close[0] === open[0] && close.length >= open.length;
}

export type MermaidColors = {
  background: string;
  text: string;
  muted: string;
  surface: string;
  surface2: string;
  border: string;
  accent: string;
  /** The text on a filled accent shape. */
  onAccent: string;
  font: string;
  dark: boolean;
};

/** Variables for Mermaid's `base` theme, the only one that takes them. Mermaid derives the colors that are not listed. */
export function themeVariables(colors: MermaidColors): Record<string, string | boolean> {
  return {
    darkMode: colors.dark,
    background: colors.background,
    fontFamily: colors.font,
    fontSize: "13px",
    textColor: colors.text,
    primaryColor: colors.surface2,
    primaryTextColor: colors.text,
    primaryBorderColor: colors.accent,
    secondaryColor: colors.surface,
    secondaryTextColor: colors.text,
    secondaryBorderColor: colors.border,
    tertiaryColor: colors.surface,
    tertiaryTextColor: colors.text,
    tertiaryBorderColor: colors.border,
    lineColor: colors.muted,
    mainBkg: colors.surface2,
    nodeBorder: colors.accent,
    nodeTextColor: colors.text,
    clusterBkg: colors.surface,
    clusterBorder: colors.border,
    edgeLabelBackground: colors.background,
    titleColor: colors.text,
    noteBkgColor: colors.surface,
    noteTextColor: colors.text,
    noteBorderColor: colors.border,
    actorBkg: colors.surface2,
    actorBorder: colors.accent,
    actorTextColor: colors.text,
    actorLineColor: colors.muted,
    signalColor: colors.muted,
    signalTextColor: colors.text,
    labelBoxBkgColor: colors.surface,
    labelBoxBorderColor: colors.border,
    labelTextColor: colors.text,
    loopTextColor: colors.text,
    activationBkgColor: colors.surface2,
    activationBorderColor: colors.accent,
    sequenceNumberColor: colors.onAccent,
  };
}

/** The natural size of a diagram, from the `width` and `height` in pixels of the `<svg>` tag, else from its `viewBox`. The image gets this width, so that a small diagram does not stretch to the panel. */
export function svgSize(svg: string): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*>/.exec(svg)?.[0] ?? "";
  const attribute = (name: string) => new RegExp(`\\s${name}="([^"]+)"`).exec(tag)?.[1]?.trim() ?? "";
  const pixels = [attribute("width"), attribute("height")].map((value) => (/^\d+(\.\d+)?(px)?$/.test(value) ? parseFloat(value) : NaN));
  const box = attribute("viewBox").split(/[\s,]+/).map(Number);
  const [width, height] = pixels.every((value) => value > 0) ? pixels : box.length === 4 ? box.slice(2) : [];
  return width && height && width > 0 && height > 0 ? { width, height } : null;
}

/** An `<img>` runs no script, so the SVG goes in as a `data:` URL and not into the DOM. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
