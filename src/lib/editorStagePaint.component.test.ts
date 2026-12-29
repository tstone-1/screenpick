// @vitest-environment jsdom
//
// The export paints one annotation after the other; the stage puts them on
// layers with a z-index. These tests read the stacking order the stage really
// has and compare it with the order of the export, and check where the frames
// of the crop and cut tools are drawn.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { annotationsInPaintOrder, type Annotation, type CropRect } from "./annotations";
import EditorStage from "./EditorStage.svelte";
import { editor } from "./editor.svelte";

// jsdom does not load the component's styles, so they are put into the page as
// they are written in the file. Selectors with `:global` are skipped by jsdom.
beforeAll(() => {
  const source = readFileSync(join(process.cwd(), "src", "lib", "EditorStage.svelte"), "utf8");
  const style = document.createElement("style");
  style.textContent = /<style>([\s\S]*)<\/style>/.exec(source)![1];
  document.head.append(style);
  // The drawing of a pixelate needs a canvas; its order does not.
  HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(null);
});

let count = 0;
beforeEach(() => {
  const path = `/paint-${++count}.png`;
  editor.openCapture({
    mode: "region",
    title: path,
    path,
    width: 200,
    height: 150,
    assetUrl: path,
  });
  editor.activeTool = "select";
});
afterEach(cleanup);

// Every annotation is recognisable by its x position, which is its id.
const rect = (id: number): CropRect => ({ x: id, y: 10, width: 20, height: 20 });
const make = {
  erase: (id: number): Annotation => ({
    kind: "erase",
    id,
    points: [
      { x: id, y: 5 },
      { x: id, y: 25 },
    ],
    width: 6,
    color: "#101010",
  }),
  cut: (id: number): Annotation => ({
    kind: "cut",
    id,
    orientation: "vertical",
    position: id,
    start: 0,
    span: 150,
    color: "#ffffff",
    width: 2,
    amplitude: 0,
    period: 16,
  }),
  blur: (id: number): Annotation => ({ kind: "blur", id, rect: rect(id), radius: 4 }),
  pixelate: (id: number): Annotation => ({
    kind: "pixelate",
    id,
    rect: rect(id),
    blockSize: 16,
  }),
  highlight: (id: number): Annotation => ({
    kind: "highlight",
    id,
    rect: rect(id),
    color: "#ffff00",
    opacity: 0.4,
  }),
  pen: (id: number): Annotation => ({
    kind: "pen",
    id,
    points: [
      { x: id, y: 5 },
      { x: id, y: 25 },
    ],
    color: "#d73535",
    width: 4,
  }),
  arrow: (id: number): Annotation => ({
    kind: "arrow",
    id,
    start: { x: id, y: 5 },
    end: { x: id, y: 60 },
    color: "#d73535",
    width: 4,
  }),
  shape: (id: number): Annotation => ({
    kind: "shape",
    id,
    shape: "rectangle",
    rect: rect(id),
    color: "#d73535",
    width: 3,
    fill: true,
    fillOpacity: 1,
  }),
  step: (id: number): Annotation => ({
    kind: "step",
    id,
    position: { x: id, y: 20 },
    number: 1,
    radius: 10,
    color: "#d73535",
  }),
  text: (id: number): Annotation => ({
    kind: "text",
    id,
    position: { x: id, y: 10 },
    text: "Label",
    color: "#d73535",
    fontSize: 14,
    background: false,
    backgroundOpacity: 0,
  }),
  image: (id: number): Annotation => ({ kind: "image", id, rect: rect(id), dataUrl: null }),
};

// The element that shows an annotation. Blur and pixelate also have an outline
// in the drawing layer, which is not exported.
function idOf(element: Element): number | null {
  const x = (name: string) => Number(element.getAttribute(name));
  if (element.matches(".text-annotation, .cut-source, .pasted-section"))
    return parseFloat((element as HTMLElement).style.left);
  if (element.matches(".blur-rect, .pixelate-rect"))
    return parseFloat((element as HTMLElement).style.left);
  if (element.matches(".blur-outline, .arrow-shaft, defs *, .step-number")) return null;
  if (element.matches("path"))
    return parseFloat(/^M ([\d.]+)/.exec(element.getAttribute("d")!)![1]);
  if (element.matches("rect")) return x("x");
  if (element.matches("circle")) return x("cx");
  if (element.matches("polyline, polygon")) return parseFloat(element.getAttribute("points")!);
  return null;
}

const level = (element: Element) => Number(getComputedStyle(element).zIndex) || 0;

// Bottom to top, by the rules of the browser: groups in document order, inside
// a group the layers by z-index, everything else by document order.
function stageOrder(container: Element): number[] {
  const painted: { id: number; group: number; z: number; index: number }[] = [];
  [...container.querySelectorAll(".composite-group")].forEach((group, groupIndex) => {
    // The group is a stacking context of its own, or the layers of two groups
    // would mix.
    expect(getComputedStyle(group).position).toBe("absolute");
    expect(level(group)).toBe(1);
    for (const layer of group.children) {
      expect(getComputedStyle(layer).position).toBe("absolute");
      for (const element of [layer, ...layer.querySelectorAll("*")]) {
        const id = idOf(element);
        if (id === null || painted.some((entry) => entry.id === id)) continue;
        painted.push({ id, group: groupIndex, z: level(layer), index: painted.length });
      }
    }
  });
  return painted
    .sort((a, b) => a.group - b.group || a.z - b.z || a.index - b.index)
    .map((entry) => entry.id);
}

const ids = (annotations: Annotation[]) => annotations.map((annotation) => annotation.id);
const kinds = Object.keys(make) as (keyof typeof make)[];

describe("the stage paints in the order of the export", () => {
  async function check(annotations: Annotation[]) {
    editor.annotations = annotations;
    const { container } = render(EditorStage);
    // At 100 % a position on the stage is the position in the image.
    editor.setEditorZoom(1);
    await tick();
    const order = stageOrder(container);
    expect(order).toHaveLength(annotations.length);
    expect(order).toEqual(ids(annotationsInPaintOrder(annotations)));
    return order;
  }

  // Added from top to bottom, so only the layers can put them right, and two of
  // each kind for the order inside a layer.
  const topDown = kinds.filter((kind) => kind !== "image").reverse();
  const mixed = (first: number) =>
    [...topDown, ...topDown].map((kind, index) => make[kind](first + index));

  it("for every kind, added in the reverse order", async () => {
    const order = await check(mixed(1));
    // The control: this layer is not in the order in which it was added.
    expect(order).not.toEqual(order.toSorted((a, b) => a - b));
  });

  it("for marks below and above a pasted section", async () => {
    await check([...mixed(1), make.image(50), ...mixed(60)]);
  });

  it("for two sections next to each other and one at the bottom", async () => {
    await check([make.image(1), make.text(2), make.image(3), make.image(4), make.erase(5)]);
  });

  it("for a group that is kept after its section was deleted", async () => {
    const order = await check([make.text(1), { ...make.shape(2), startsGroup: true }]);
    expect(order).toEqual([1, 2]);
  });

  it.each(kinds)("with a %s below and above every other kind", async (kind) => {
    const others = kinds.map((other, index) => make[other](10 + index));
    await check([make[kind](1), ...others, make[kind](40)]);
  });
});

describe("the crop frame", () => {
  const frame = () => document.querySelector<HTMLElement>(".crop-selection");
  const box = (element: HTMLElement | null) => {
    const { left, top, width, height } = element!.style;
    return [left, top, width, height].map(parseFloat);
  };

  beforeEach(() => {
    editor.activeTool = "crop";
    render(EditorStage);
  });

  it.each([0.5, 1, 2])("lies on the image pixels it names, at zoom %d", async (zoom) => {
    editor.cropRect = { x: 20, y: 30, width: 81, height: 40 };
    editor.setEditorZoom(zoom);
    await tick();
    expect(box(frame())).toEqual([20, 30, 81, 40].map((side) => side * zoom));
    // The size of the result, whatever the zoom.
    expect(frame()!.textContent.trim()).toBe("81 × 40");
    // Positions count from the image, so the frame of the image is the parent.
    expect(frame()!.parentElement).toBe(document.querySelector(".image-frame"));
    const { width, height } = document.querySelector<HTMLElement>(".image-frame")!.style;
    expect([width, height].map(parseFloat)).toEqual([200 * zoom, 150 * zoom]);
  });

  it("shows the drag while there is one, and the frame after it", async () => {
    editor.setEditorZoom(1);
    editor.cropRect = { x: 1, y: 2, width: 3, height: 4 };
    editor.cropDraft = { x: 50, y: 60, width: 70, height: 20 };
    await tick();
    expect(box(frame())).toEqual([50, 60, 70, 20]);
    editor.cropDraft = null;
    await tick();
    expect(box(frame())).toEqual([1, 2, 3, 4]);
  });

  it("is there for its own tool only", async () => {
    editor.cropRect = { x: 20, y: 30, width: 80, height: 40 };
    await tick();
    expect(frame()).not.toBeNull();
    editor.activeTool = "pen";
    await tick();
    expect(frame()).toBeNull();
  });

  it("takes a press outside the image, in a margin that moves with it", async () => {
    editor.setEditorZoom(2);
    editor.panBy(12, -7);
    await tick();
    const image = document.querySelector<HTMLElement>(".image-frame")!;
    const gutter = document.querySelector<HTMLElement>(".drag-gutter")!;
    // 48 px on every side, on the screen and not in the image.
    expect([gutter.style.width, gutter.style.height]).toEqual(["496px", "396px"]);
    expect(image.style.transform).not.toBe("translate(0px, 0px)");
    expect(gutter.style.transform).toBe(image.style.transform);
  });

  it("marks a cut by its band in the same way", async () => {
    editor.activeTool = "cut";
    editor.cutBand = { x: 0, y: 40, width: 200, height: 25 };
    editor.setEditorZoom(2);
    await tick();
    const cut = document.querySelector<HTMLElement>(".cut-selection");
    expect(box(cut)).toEqual([0, 80, 400, 50]);
    expect(cut!.querySelector("span")!.textContent.trim()).toBe("25px");
  });
});
