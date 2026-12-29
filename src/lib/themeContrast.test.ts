// The two sets of theme.css against WCAG AA: 4.5 for text, 3 for a line or a
// surface that has to be seen. A new pair of a text on a fill in one style rule
// is found by itself; what a control inherits is listed here.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const theme = readFileSync(join(root, "src/lib/theme.css"), "utf8");
const styles = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".svelte"))
  .map((file) => readFileSync(join(root, "src", file), "utf8").split("<style>")[1] ?? "");

type Rgba = [number, number, number, number];

function parse(value: string): Rgba {
  const hex = /^#(..)(..)(..)$/.exec(value);
  if (hex) return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16), 1];
  const parts = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (!parts) throw new Error(`not a color of theme.css: ${value}`);
  return parts.slice(1).map(Number) as Rgba;
}

const read = (css: string) =>
  Object.fromEntries(
    [...css.matchAll(/^\s*--([\w-]+): ([^;]+);/gm)].map((match) => [match[1], parse(match[2])]),
  );
const [lightCss, darkCss] = theme.split("@media (prefers-color-scheme: dark)");
const light = read(lightCss);
const dark = read(darkCss);
const sets = { light, dark: { ...light, ...dark } };

const over = (top: Rgba, below: Rgba): Rgba => [
  top[0] * top[3] + below[0] * (1 - top[3]),
  top[1] * top[3] + below[1] * (1 - top[3]),
  top[2] * top[3] + below[2] * (1 - top[3]),
  1,
];

function luminance(color: Rgba): number {
  const [r, g, b] = color.slice(0, 3).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: Rgba, other: Rgba): number {
  const [dim, bright] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (bright + 0.05) / (dim + 0.05);
}

// "text on control": a color on a surface. "accent-key/accent" is a see-through
// surface with what is below it.
function ratio(set: Record<string, Rgba>, pair: string, opacity = 1): number {
  const color = (name: string) => {
    if (!(name in set)) throw new Error(`theme.css has no --${name}`);
    return set[name];
  };
  const [front, back] = pair.split(" on ");
  const surface = back
    .split("/")
    .map(color)
    .reduceRight((below, top) => over(top, below));
  const [r, g, b, a] = color(front);
  return contrast(over([r, g, b, a * opacity], surface), surface);
}

const tooLow = (pairs: string[], limit: number, opacity = 1) =>
  Object.entries(sets).flatMap(([name, set]) =>
    pairs
      .map((pair) => [pair, ratio(set, pair, opacity)] as const)
      .filter(([, value]) => value < limit)
      .map(([pair, value]) => `${name}: ${pair} ${value.toFixed(2)}`),
  );

const lines = (list: string) => list.trim().split(/\s*\n\s*/);

const TEXT = lines(`
  text on window
  text on panel
  text on surface
  text on control
  text on control-strong
  text on accent-tint
  text on danger-tint
  text-secondary on surface
  text-secondary on control
  text-secondary on notice
  text-secondary on danger-tint
  text-muted on window
  text-muted on panel
  text-muted on surface
  text-muted on control
  text-muted on control-strong
  text-muted on accent-tint
  text-muted on danger-tint
  accent-text on surface
  accent-text on control-hover
  accent-text on notice
  accent-text on accent-tint
  accent-text on accent-wash/surface
  accent-text on accent-wash/notice
  accent-text on panel-veil/stage-grid
  accent-text on panel-veil/panel
  on-accent on accent
  on-accent on accent-hover
  on-accent on accent-key/accent
  danger-text on surface
  danger-text on danger-tint
  danger-text on danger-wash/surface
  danger-text on danger-wash/danger-tint
  on-danger on danger
`);

const SHAPES = lines(`
  border-field on surface
  border-field on control
  accent-line on window
  accent-line on panel
  accent-line on surface
  accent-line on control
  accent-line on accent-tint
  accent-text on window
  accent-text on panel
  accent-text on surface
  accent on panel
  accent on surface
  toggle-knob on accent
  toggle-knob on border-field
  stage-frame on window
  target on surface
  target on window
  pending on surface
  danger-text on control
`);

describe("the light and the dark colors", () => {
  it("have the same names", () => {
    expect(Object.keys(light).length).toBeGreaterThan(30);
    expect(Object.keys(dark).length).toBeGreaterThan(20);
    expect(Object.keys(dark).filter((name) => !(name in light))).toEqual([]);
    expect(luminance(light.window)).toBeGreaterThan(luminance(light.text));
    expect(luminance(dark.window)).toBeLessThan(luminance(dark.text));
    expect(lightCss).toContain("color-scheme: light dark;");
  });

  it("are measured as WCAG does", () => {
    const set = { black: parse("#000000"), white: parse("#ffffff"), gray: parse("#767676") };
    expect(ratio(set, "black on white")).toBeCloseTo(21, 5);
    expect(ratio(set, "gray on white")).toBeCloseTo(4.54, 2);
    expect(ratio(set, "black on white", 0.5)).toBeCloseTo(3.98, 1);
  });

  it("make every text readable", () => {
    expect(tooLow(TEXT, 4.5)).toEqual([]);
  });

  it("make every line and shape visible that carries a meaning", () => {
    expect(tooLow(SHAPES, 3)).toEqual([]);
  });

  it("are listed here for every text that a style rule puts on a fill", () => {
    const found = styles.flatMap((style) =>
      [...style.matchAll(/\{([^{}]*)\}/g)].flatMap(([, rule]) => {
        const text = /(?:^|[\s;])color: var\(--([\w-]+)\)/.exec(rule)?.[1];
        const fill = /background: var\(--([\w-]+)\)/.exec(rule)?.[1];
        // What is not in theme.css is one of the fixed colors of overlay.css.
        return text && fill && text in light ? [`${text} on ${fill}`] : [];
      }),
    );
    expect(found.length).toBeGreaterThan(20);
    const listed = TEXT.map((pair) => pair.split("/")[0]);
    expect(found.filter((pair) => !listed.includes(pair))).toEqual([]);
  });

  // WCAG has no limit for a disabled control. It still has to be readable.
  it("keep a disabled control readable", () => {
    const opacities = styles.flatMap((style) =>
      [...style.matchAll(/:disabled \{[^}]*opacity: ([\d.]+)/g)].map((match) => Number(match[1])),
    );
    expect(opacities.length).toBeGreaterThan(4);
    expect(Math.min(...opacities)).toBe(0.62);
    const labels = ["text on surface", "text on control", "text-secondary on control"];
    expect(tooLow(labels, 3, 0.62)).toEqual([]);
  });

  // The color of a window before its page is drawn.
  it("reach the native window", () => {
    const rust = readFileSync(join(root, "src-tauri/src/main_window.rs"), "utf8");
    const constant = (name: string) =>
      new RegExp(`const ${name}: Color = Color\\(0x(..), 0x(..), 0x(..), 0xff\\);`)
        .exec(rust)
        ?.slice(1)
        .map((channel) => parseInt(channel, 16));
    expect(constant("WINDOW_LIGHT")).toEqual(light.window.slice(0, 3));
    expect(constant("WINDOW_DARK")).toEqual(dark.window.slice(0, 3));
  });
});
