import { describe, expect, it } from "vitest";

import {
  annotationBounds,
  deserializeAnnotations,
  polygonShapePoints,
  serializeAnnotations,
  type Annotation,
  type TextAnnotation,
} from "./annotations";
import {
  resizeProblem,
  transformAnnotations,
  transformedSize,
  type ImageTransform,
} from "./imageTransform";

const IMAGE = { width: 400, height: 300 };
const RIGHT: ImageTransform = { kind: "rotate-right" };
const LEFT: ImageTransform = { kind: "rotate-left" };
const FLIP_H: ImageTransform = { kind: "flip-horizontal" };
const FLIP_V: ImageTransform = { kind: "flip-vertical" };
// Wider by 2, higher by 1.5.
const RESIZE: ImageTransform = { kind: "resize", width: 800, height: 450 };

const rect = { x: 40, y: 30, width: 100, height: 60 };
const color = "#cc0000";
const text: TextAnnotation = {
  kind: "text",
  id: 9,
  position: { x: 50, y: 40 },
  text: "Readable",
  color,
  fontSize: 20,
  background: true,
  backgroundOpacity: 1,
  measuredWidth: 90,
};
const all: Annotation[] = [
  { kind: "pen", id: 1, points: [{ x: 10, y: 20 }], color, width: 4 },
  { kind: "erase", id: 2, points: [{ x: 10, y: 20 }], width: 6, color: null },
  {
    kind: "arrow",
    id: 3,
    start: { x: 10, y: 20 },
    end: { x: 110, y: 20 },
    bend: { x: 60, y: 70 },
    color,
    width: 4,
  },
  {
    kind: "shape",
    id: 4,
    shape: "triangle",
    rect,
    color,
    width: 2,
    fill: false,
    fillOpacity: 0.2,
  },
  { kind: "highlight", id: 5, rect, color, opacity: 0.4 },
  { kind: "blur", id: 6, rect, radius: 10 },
  { kind: "pixelate", id: 7, rect, blockSize: 20 },
  { kind: "step", id: 8, position: { x: 10, y: 20 }, number: 6, color, radius: 14 },
  text,
  { kind: "image", id: 10, rect, dataUrl: null },
  {
    kind: "cut",
    id: 11,
    orientation: "horizontal",
    position: 50,
    start: 0,
    span: 400,
    color,
    width: 2,
    amplitude: 4,
    period: 12,
  },
];

function after(annotation: Annotation, ...steps: ImageTransform[]) {
  let size = IMAGE;
  let layer = [annotation];
  for (const step of steps) {
    layer = transformAnnotations(layer, size, step);
    size = transformedSize(size, step);
  }
  return layer[0];
}
const kind = (name: Annotation["kind"]) => all.find((annotation) => annotation.kind === name)!;

describe("where each kind ends up, worked out by hand", () => {
  // x' = 300 - y, y' = x
  it.each([
    ["pen", { points: [{ x: 280, y: 10 }], width: 4 }],
    ["erase", { points: [{ x: 280, y: 10 }], width: 6 }],
    ["arrow", { start: { x: 280, y: 10 }, end: { x: 280, y: 110 }, bend: { x: 230, y: 60 } }],
    ["highlight", { rect: { x: 210, y: 40, width: 60, height: 100 } }],
    ["image", { rect: { x: 210, y: 40, width: 60, height: 100 } }],
    ["blur", { rect: { x: 210, y: 40, width: 60, height: 100 }, radius: 10 }],
    ["pixelate", { rect: { x: 210, y: 40, width: 60, height: 100 }, blockSize: 20 }],
    ["step", { position: { x: 280, y: 10 }, number: 6, radius: 14 }],
    ["cut", { orientation: "vertical", position: 250, start: 0, span: 400, amplitude: 4 }],
  ] as const)("%s, rotated right", (name, expected) => {
    expect(after(kind(name), RIGHT)).toMatchObject(expected);
  });

  it("rotated left and flipped", () => {
    expect(after(kind("pen"), LEFT)).toMatchObject({ points: [{ x: 20, y: 390 }] });
    expect(after(kind("pen"), FLIP_H)).toMatchObject({ points: [{ x: 390, y: 20 }] });
    expect(after(kind("pen"), FLIP_V)).toMatchObject({ points: [{ x: 10, y: 280 }] });
    expect(after(kind("cut"), FLIP_V)).toMatchObject({ orientation: "horizontal", position: 250 });
  });

  it.each([
    ["pen", { points: [{ x: 20, y: 30 }], width: 8 }],
    ["erase", { points: [{ x: 20, y: 30 }], width: 12 }],
    ["arrow", { bend: { x: 120, y: 105 }, width: 8 }],
    ["shape", { rect: { x: 80, y: 45, width: 200, height: 90 }, width: 4 }],
    ["blur", { rect: { x: 80, y: 45, width: 200, height: 90 }, radius: 20 }],
    ["pixelate", { rect: { x: 80, y: 45, width: 200, height: 90 }, blockSize: 40 }],
    ["step", { position: { x: 20, y: 30 }, radius: 28 }],
    ["text", { position: { x: 100, y: 60 }, fontSize: 30, measuredWidth: 135 }],
    ["cut", { position: 75, span: 800, width: 4, amplitude: 6, period: 24 }],
  ] as const)("%s, resized", (name, expected) => {
    expect(after(kind(name), RESIZE)).toMatchObject(expected);
  });

  it("a smaller image keeps the least radius and block", () => {
    const small: ImageTransform = { kind: "resize", width: 40, height: 30 };
    expect(after(kind("blur"), small)).toMatchObject({ radius: 4 });
    expect(after(kind("pixelate"), small)).toMatchObject({ blockSize: 16 });
  });
});

describe("repeated steps", () => {
  it.each([
    ["four turns right", [RIGHT, RIGHT, RIGHT, RIGHT]],
    ["four turns left", [LEFT, LEFT, LEFT, LEFT]],
    ["right and left", [RIGHT, LEFT]],
    ["two flips", [FLIP_H, FLIP_H]],
    ["two vertical flips", [FLIP_V, FLIP_V]],
    ["both flips and a half turn", [FLIP_H, FLIP_V, RIGHT, RIGHT]],
  ])("%s give back every annotation", (_name, steps) => {
    for (const annotation of all) expect(after(annotation, ...steps)).toEqual(annotation);
  });

  it("every result can be stored and read back", () => {
    for (const step of [RIGHT, LEFT, FLIP_H, FLIP_V, RESIZE]) {
      // One point is not a stroke.
      const strokes = all.map((annotation) =>
        "points" in annotation
          ? { ...annotation, points: [...annotation.points, { x: 30, y: 50 }] }
          : annotation,
      );
      const layer = transformAnnotations(strokes, IMAGE, step);
      const read = deserializeAnnotations(JSON.parse(JSON.stringify(serializeAnnotations(layer))));
      expect(read).toEqual(layer);
    }
  });
});

describe("a triangle", () => {
  it.each([
    [RIGHT, "right"],
    [LEFT, "left"],
    [FLIP_V, "down"],
    [FLIP_H, undefined],
  ])("%j points its tip with the picture", (step, apex) => {
    const turned = after(kind("shape"), step);
    if (turned.kind !== "shape") throw new Error("not a shape");
    expect(turned.apex).toBe(apex);
    // The outline is the outline of before, moved corner by corner.
    const [w, h] = [IMAGE.width, IMAGE.height];
    const moved = polygonShapePoints("triangle", rect).map(({ x, y }) =>
      step === RIGHT
        ? { x: h - y, y: x }
        : step === LEFT
          ? { x: y, y: w - x }
          : step === FLIP_V
            ? { x, y: h - y }
            : { x: w - x, y },
    );
    const sorted = (points: { x: number; y: number }[]) =>
      points.map((p) => `${p.x},${p.y}`).sort();
    expect(sorted(polygonShapePoints("triangle", turned.rect, turned.apex))).toEqual(sorted(moved));
  });
});

describe("text", () => {
  const middle = (annotation: Annotation) => {
    const { x, y, width, height } = annotationBounds(annotation);
    return { x: x + width / 2, y: y + height / 2 };
  };

  it("stays as it is and its middle moves with the picture", () => {
    const from = middle(text);
    const turned = after(text, RIGHT);
    expect(turned).toEqual({ ...text, position: expect.anything() });
    expect(middle(turned).x).toBeCloseTo(300 - from.y);
    expect(middle(turned).y).toBeCloseTo(from.x);
    expect(middle(after(text, FLIP_H)).x).toBeCloseTo(400 - from.x);
  });

  it("is moved back into the image at its edge", () => {
    const low = { ...text, position: { x: 150, y: 270 } };
    const { x, width } = annotationBounds(after(low, RIGHT));
    expect(x).toBe(0);
    expect(width).toBe(annotationBounds(low).width);
  });

  it("is made smaller when the turned image is narrower than it", () => {
    const wide = { ...text, measuredWidth: 380, position: { x: 10, y: 100 } };
    const turned = after(wide, RIGHT);
    const { x, width } = annotationBounds(turned);
    expect(x).toBe(0);
    expect(width).toBeCloseTo(300);
    expect((turned as TextAnnotation).fontSize).toBeLessThan(20);
    // A flip leaves the width of the image alone.
    expect(after(wide, FLIP_H)).toMatchObject({ fontSize: 20 });
  });
});

describe("the size limits", () => {
  it.each([
    [1, 1],
    [16384, 4096],
    [7680, 4320],
  ])("takes %i x %i", (width, height) => {
    expect(resizeProblem({ width, height })).toBeNull();
  });
  it.each([
    [0, 10],
    [10, -1],
    [10.5, 10],
    [NaN, 10],
    [Infinity, 10],
    [16385, 1],
  ])("refuses %d x %d", (width, height) => {
    expect(resizeProblem({ width, height })).toContain("whole numbers from 1 to 16384");
  });
  it("refuses too many pixels", () => {
    expect(resizeProblem({ width: 16384, height: 4097 })).toContain("67 megapixels");
  });
});
