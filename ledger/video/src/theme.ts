// Palette and motion helpers shared by every scene.
// Values follow the app's "paper and ink" design direction.

export const C = {
  paper: "#F6F2E9",
  paperDeep: "#EDE7DA",
  ink: "#20211D",
  inkSoft: "#4A4B44",
  muted: "#8C8878",
  rule: "#D8D1C2",
  green: "#4C6B4F",
  greenSoft: "#8FA88C",
  orange: "#B07338",
  gold: "#C9A15C",
};

export const F = {
  serif: 'Georgia, "Songti SC", "Noto Serif SC", "Source Han Serif SC", serif',
  sans: '-apple-system, "PingFang SC", "Noto Sans SC", "Helvetica Neue", sans-serif',
  mono: '"SF Mono", Menlo, "JetBrains Mono", "Courier New", monospace',
};

export const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);
export const easeInOut = (p: number) =>
  p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;

/** 0→1 across [a,b] frames, clamped, with an eased curve. */
export function ramp(frame: number, a: number, b: number, easing = easeOut) {
  const p = Math.min(1, Math.max(0, (frame - a) / Math.max(1, b - a)));
  return easing(p);
}

export const money = (n: number) =>
  Math.round(n).toLocaleString("en-US").replace(/,/g, ",");
