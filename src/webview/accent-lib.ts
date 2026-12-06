import { ACCENT_RE } from "../protocol";

/** beam's own teal, the value of an empty `beam.accentColor`. */
export const DEFAULT_ACCENT = "#3ccdcf";
export const ACCENT_PRESETS = [DEFAULT_ACCENT, "#4f8cff", "#8b6cf6", "#e05cc0", "#ef5b5b", "#f08a3c", "#e8b923", "#3fd18f"];

export function hslToHex(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** Hue (0-360) and saturation (0-100) of a `#rrggbb` color. */
export function hexToHs(hex: string): [number, number] {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return [0, 0];
  const hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, (d / (1 - Math.abs(max + Math.min(r, g, b) - 1))) * 100];
}

/** The color under a point of the wheel, `dx` and `dy` from its center. Hue is the angle (0 at the top, clockwise, like `conic-gradient`), saturation the distance, lightness fixed at 50%. */
export function wheelColor(dx: number, dy: number, radius: number): string {
  const hue = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  return hslToHex(hue, Math.min(Math.hypot(dx, dy) / radius, 1) * 100, 50);
}

/** Text on an accent fill: beam's dark teal on a light color, white on a dark one. 0.179 is where black and white give equal contrast (WCAG luminance). */
export function onAccent(hex: string): string {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#042a2b" : "#ffffff";
}

/** The CSS variables that `beam.accentColor` overrides on `body`. Empty for an empty or invalid value, so the theme's own accent stays. */
// ponytail: one color for every theme kind; a light theme may need a darker accent-text, so the user picks one that reads there.
export function accentVars(hex: string): Record<string, string> {
  if (!ACCENT_RE.test(hex)) return {};
  return { "--beam-accent": hex, "--beam-accent-text": hex, "--beam-accent-solid": hex, "--beam-on-accent": onAccent(hex) };
}
