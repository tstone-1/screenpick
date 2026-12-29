// Colors belong in theme.css (the app's own windows) or overlay.css (what lies
// over a capture or the live screen). One written into a component would keep its
// value in the other theme, and nothing else would notice.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..");
const read = (...path: string[]) => readFileSync(join(src, ...path), "utf8");
const components = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".svelte"))
  .map((file) => file.replaceAll("\\", "/"))
  .sort();

// The colors a component may hold, with the reason. Every entry has to occur.
const ALLOWED: Record<string, string[]> = {
  // The transparency pattern of the canvas, as in every image editor. SVG
  // attributes cannot read a custom property.
  "lib/EditorStage.svelte": ["#ffffff", "#c9ced6", "#c9ced6"],
  // The ring of the swatch that opens the color chooser stands for all colors.
  "lib/ColorPicker.svelte": ["red", "#ff8a00", "#f0b429", "lime", "aqua", "blue", "magenta", "red"],
};

// The CSS names, without `transparent` and `currentcolor`, which are no colors
// of their own.
const NAMES =
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen";
const NAME = `(?<![\\w-])(?:${NAMES.replaceAll(" ", "|")})(?![\\w-])`;
const CODE = "#(?:[\\da-f]{8}|[\\da-f]{6}|[\\da-f]{3,4})(?![\\w-])";
const FUNCTION = "\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\([^)]*\\)";

function colorsIn(component: string): string[] {
  const [markup, styles = ""] = component
    .replace(/\/\*.*?\*\/|<!--.*?-->|^\s*\/\/[^\n]*$/gms, "")
    .split("<style>");
  const values = [...styles.matchAll(/[\w-]+\s*:\s*([^;{}]+);/g)].map((match) => match[1]);
  // Outside the styles a word is a color only where one is set.
  const settings = [
    ...markup.matchAll(
      /(?:fill|stroke|color|background|border|outline|shadow)(?:=["'{]|: )([^;>]*)/gi,
    ),
  ].map((match) => match[1]);
  const any = new RegExp(`${CODE}|${FUNCTION}`, "gi");
  return [
    ...(markup.match(any) ?? []),
    ...settings.flatMap((value) => value.match(new RegExp(NAME, "gi")) ?? []),
    ...values.flatMap((value) => value.match(new RegExp(`${any.source}|${NAME}`, "gi")) ?? []),
  ];
}

// Without the dark set, whose names themeContrast.test.ts compares.
const defined = (file: string) =>
  [
    ...read("lib", file)
      .split("@media")[0]
      .matchAll(/^\s*(--[\w-]+):/gm),
  ].map((match) => match[1]);

describe("the colors of the components", () => {
  it("come from the two color files", () => {
    expect(components.length).toBeGreaterThan(10);
    const found = Object.fromEntries(
      components.map((file) => [file, colorsIn(read(file))]).filter(([, colors]) => colors.length),
    );
    expect(found).toEqual(ALLOWED);
  });

  it("are recognized in every notation", () => {
    const style = (value: string) => `<p></p><style>p { color: ${value}; }</style>`;
    for (const color of [
      "#fff",
      "#12345678",
      "rgb(1 2 3)",
      "hsl(1, 2%, 3%)",
      "oklch(1 0 0)",
      "RED",
    ])
      expect(colorsIn(style(color))).toEqual([color]);
    expect(colorsIn(style("var(--text)"))).toEqual([]);
    expect(colorsIn(style("transparent"))).toEqual([]);
    expect(colorsIn('<rect fill="white" />')).toEqual(["white"]);
    expect(colorsIn("<p style={`border: 1px solid #abc`}>black</p>")).toEqual(["#abc"]);
    expect(
      colorsIn("{#each a as b}<!-- #fff -->{/each}<style>/* red; */ p { white-space: pre; }"),
    ).toEqual([]);
  });

  it("exist, and none is left over", () => {
    const names = [...defined("theme.css"), ...defined("overlay.css")];
    expect(new Set(names).size).toBe(names.length);
    const used = [...components, "lib/theme.css"].flatMap((file) =>
      [...read(file).matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]),
    );
    expect([...new Set(used)].sort()).toEqual([...names].sort());
  });
});

// A page without its file has no error, only controls without colors.
describe("the pages", () => {
  const colorFiles = (file: string) =>
    [...read(file).matchAll(/import "#lib\/(\w+)\.css"/g)].map((match) => match[1]);

  it("load the files of the colors they use", () => {
    expect(colorFiles("routes/+page.svelte")).toEqual(["theme", "overlay"]);
    expect(colorFiles("routes/screen-picker/+page.svelte")).toEqual(["theme"]);
    // Transparent windows over the live screen: theme.css must not reach them.
    for (const page of ["countdown", "region-selector", "screen-overlay", "window-selector"])
      expect(colorFiles(`routes/${page}/+page.svelte`)).toEqual(["overlay"]);
  });
});
