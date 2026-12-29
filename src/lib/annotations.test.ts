import { describe, expect, it } from "vitest";

import {
  annotationBounds,
  annotationHitTest,
  annotationLayer,
  annotationLayerForBase,
  annotationsInPaintOrder,
  annotationsInVisualHitOrder,
  arrowBendHandle,
  arrowControlPoint,
  arrowOutlinePoints,
  colorWithAlpha,
  cropAnnotations,
  cutoutAnnotations,
  cutSeamPoints,
  deserializeAnnotationLayer,
  deserializeAnnotations,
  distanceToSegment,
  nextAnnotationIdFor,
  normalizeHexColor,
  pointInPolygon,
  pointsBounds,
  quadraticPoint,
  readDocumentLayer,
  rectsIntersect,
  rgbToHex,
  serializeAnnotations,
  shapeHitTest,
  shapeOutlinePoints,
  snapToAngleStep,
  squareFromPoints,
  translateAnnotation,
  type Annotation,
  type ArrowAnnotation,
  type CutSeamAnnotation,
  type ShapeAnnotation,
  type ShapeKind,
  type TextAnnotation,
} from "./annotations";

function cutSeam(patch: Partial<CutSeamAnnotation> = {}): CutSeamAnnotation {
  return {
    kind: "cut",
    id: 100,
    orientation: "horizontal",
    position: 40,
    start: 0,
    span: 80,
    color: "#ffffff",
    width: 2,
    amplitude: 6,
    period: 20,
    ...patch,
  };
}

describe("colorWithAlpha", () => {
  it("parses 6-digit hex", () => {
    expect(colorWithAlpha("#aabbcc", 0.5)).toBe("rgba(170, 187, 204, 0.5)");
  });

  it("expands 3-digit hex", () => {
    expect(colorWithAlpha("#abc", 0.5)).toBe("rgba(170, 187, 204, 0.5)");
  });

  it("rejects invalid hex", () => {
    expect(colorWithAlpha("zzz", 1)).toBeNull();
    expect(colorWithAlpha("#12", 1)).toBeNull();
  });

  it("clamps alpha to [0, 1]", () => {
    expect(colorWithAlpha("#000000", 5)).toBe("rgba(0, 0, 0, 1)");
    expect(colorWithAlpha("#000000", -2)).toBe("rgba(0, 0, 0, 0)");
  });
});

describe("rgbToHex", () => {
  it("formats and pads channels", () => {
    expect(rgbToHex(0, 0, 0)).toBe("#000000");
    expect(rgbToHex(255, 16, 1)).toBe("#ff1001");
  });

  it("clamps out-of-range channels", () => {
    expect(rgbToHex(-5, 300, 128)).toBe("#00ff80");
  });
});

describe("distanceToSegment", () => {
  it("returns point distance for a zero-length segment", () => {
    expect(distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(5);
  });

  it("projects onto the segment interior", () => {
    expect(distanceToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(3);
  });

  it("clamps the projection to the endpoints", () => {
    expect(distanceToSegment({ x: -4, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(4);
  });
});

describe("pointsBounds", () => {
  it("returns a zero rect for no points", () => {
    expect(pointsBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it("applies padding and enforces a minimum size", () => {
    const bounds = pointsBounds([{ x: 5, y: 5 }], 3);
    expect(bounds.x).toBe(2);
    expect(bounds.y).toBe(2);
    expect(bounds.width).toBeGreaterThanOrEqual(1);
    expect(bounds.height).toBeGreaterThanOrEqual(1);
  });
});

const ellipse = (fill: boolean): ShapeAnnotation => ({
  kind: "shape",
  id: 1,
  shape: "ellipse",
  rect: { x: 0, y: 0, width: 100, height: 100 },
  color: "#000000",
  width: 2,
  fill,
  fillOpacity: 0.2,
});

describe("shapeHitTest (ellipse)", () => {
  it("uses distance to the painted outline even on flat or thick ellipses", () => {
    const flat = { ...ellipse(false), width: 20, rect: { x: 0, y: 0, width: 200, height: 20 } };
    expect(annotationHitTest(flat, { x: 180, y: 24 }, 7)).toBe(true);
    expect(annotationHitTest(flat, { x: 180, y: 28 }, 7)).toBe(false);
    expect(annotationHitTest(flat, { x: 100, y: 10 }, 7)).toBe(true);
  });

  it("hits a point on the unfilled stroke ring", () => {
    expect(shapeHitTest(ellipse(false), { x: 0, y: 50 }, 4)).toBe(true);
  });

  it("misses the hollow interior when unfilled", () => {
    expect(shapeHitTest(ellipse(false), { x: 50, y: 50 }, 4)).toBe(false);
  });

  it("hits the interior when filled", () => {
    expect(shapeHitTest(ellipse(true), { x: 50, y: 50 }, 4)).toBe(true);
  });
});

const polyShape = (shape: ShapeKind, fill: boolean): ShapeAnnotation => ({
  kind: "shape",
  id: 1,
  shape,
  rect: { x: 0, y: 0, width: 100, height: 100 },
  color: "#000000",
  width: 2,
  fill,
  fillOpacity: 0.2,
});

describe("shapeOutlinePoints", () => {
  it("returns null for rectangle and ellipse (they have dedicated geometry)", () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    expect(shapeOutlinePoints("rectangle", rect)).toBeNull();
    expect(shapeOutlinePoints("ellipse", rect)).toBeNull();
  });

  it("inscribes a triangle in the bounding rect (apex top-center)", () => {
    expect(shapeOutlinePoints("triangle", { x: 0, y: 0, width: 100, height: 80 })).toEqual([
      { x: 50, y: 0 },
      { x: 100, y: 80 },
      { x: 0, y: 80 },
    ]);
  });

  it("inscribes a diamond touching all four edge midpoints", () => {
    expect(shapeOutlinePoints("diamond", { x: 0, y: 0, width: 100, height: 80 })).toEqual([
      { x: 50, y: 0 },
      { x: 100, y: 40 },
      { x: 50, y: 80 },
      { x: 0, y: 40 },
    ]);
  });
});

describe("pointInPolygon", () => {
  const triangle = shapeOutlinePoints("triangle", { x: 0, y: 0, width: 100, height: 100 })!;

  it("includes an interior point", () => {
    expect(pointInPolygon({ x: 50, y: 60 }, triangle)).toBe(true);
  });

  it("excludes a point outside the slanted edge", () => {
    // Near the top corner, well outside the narrow apex of the triangle.
    expect(pointInPolygon({ x: 5, y: 5 }, triangle)).toBe(false);
  });
});

describe("shapeHitTest (polygon shapes)", () => {
  it("hits a triangle's stroke edge when unfilled", () => {
    // Midpoint of the bottom edge.
    expect(shapeHitTest(polyShape("triangle", false), { x: 50, y: 100 }, 4)).toBe(true);
  });

  it("misses a triangle's hollow interior when unfilled", () => {
    expect(shapeHitTest(polyShape("triangle", false), { x: 50, y: 60 }, 4)).toBe(false);
  });

  it("hits a triangle's interior when filled", () => {
    expect(shapeHitTest(polyShape("triangle", true), { x: 50, y: 60 }, 4)).toBe(true);
  });

  it("misses the empty corner above a triangle's slanted edge even when filled", () => {
    expect(shapeHitTest(polyShape("triangle", true), { x: 5, y: 5 }, 4)).toBe(false);
  });

  it("hits a diamond's interior when filled", () => {
    expect(shapeHitTest(polyShape("diamond", true), { x: 50, y: 50 }, 4)).toBe(true);
  });

  it("misses a diamond's clipped corner when filled", () => {
    expect(shapeHitTest(polyShape("diamond", true), { x: 5, y: 5 }, 4)).toBe(false);
  });
});

describe("normalizeHexColor", () => {
  it("canonicalizes 6-digit hex to lowercase with a leading hash", () => {
    expect(normalizeHexColor("#AABBCC")).toBe("#aabbcc");
    expect(normalizeHexColor("aabbcc")).toBe("#aabbcc");
  });

  it("expands 3-digit shorthand", () => {
    expect(normalizeHexColor("#abc")).toBe("#aabbcc");
    expect(normalizeHexColor("ABC")).toBe("#aabbcc");
  });

  it("trims surrounding whitespace", () => {
    expect(normalizeHexColor("  #1c7c6d  ")).toBe("#1c7c6d");
  });

  it("rejects invalid input", () => {
    expect(normalizeHexColor("")).toBeNull();
    expect(normalizeHexColor("#12")).toBeNull();
    expect(normalizeHexColor("#12345")).toBeNull();
    expect(normalizeHexColor("zzzzzz")).toBeNull();
    expect(normalizeHexColor("rgb(1,2,3)")).toBeNull();
  });
});

describe("annotationBounds", () => {
  it("passes a shape rect through unchanged", () => {
    expect(annotationBounds(ellipse(false))).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it("estimates a text box including background padding", () => {
    const text: TextAnnotation = {
      kind: "text",
      id: 2,
      position: { x: 10, y: 20 },
      text: "ab",
      color: "#000000",
      fontSize: 24,
      background: true,
      backgroundOpacity: 0.72,
    };
    const bounds = annotationBounds(text);
    expect(bounds.x).toBe(10);
    expect(bounds.y).toBe(20);
    expect(bounds.height).toBeCloseTo(24 * 1.2 + 2 * 2);
    expect(bounds.width).toBeGreaterThan(24);
  });

  it("prefers a stamped measuredWidth over the per-char estimate", () => {
    const base: TextAnnotation = {
      kind: "text",
      id: 2,
      position: { x: 0, y: 0 },
      text: "WWWW",
      color: "#000000",
      fontSize: 24,
      background: true,
      backgroundOpacity: 1,
    };
    // measuredWidth is the real glyph width; bounds = measuredWidth + padding.
    const measured = annotationBounds({ ...base, measuredWidth: 200 });
    expect(measured.width).toBeCloseTo(200 + 6 * 2);
    // Without it, bounds fall back to the rough length*fontSize*0.58 estimate,
    // which differs from the measured value.
    const estimated = annotationBounds(base);
    expect(estimated.width).not.toBeCloseTo(measured.width);
  });

  it("bounds a cut seam around its sawtooth amplitude", () => {
    expect(annotationBounds(cutSeam())).toEqual({ x: 0, y: 34, width: 80, height: 12 });
    expect(annotationBounds(cutSeam({ orientation: "vertical" }))).toEqual({
      x: 34,
      y: 0,
      width: 12,
      height: 80,
    });
  });
});

describe("annotationHitTest", () => {
  it("can select the visible part of an arrowhead after its shaft has been cropped away", () => {
    const arrow: ArrowAnnotation = {
      kind: "arrow",
      id: 1,
      start: { x: 10, y: 50 },
      end: { x: 150, y: 50 },
      color: "#000",
      width: 20,
    };
    const [cropped] = cropAnnotations([arrow], 71, 66, 4, 3);
    expect(annotationHitTest(cropped, { x: 1, y: 1 }, 7)).toBe(true);
    // Inside the head's bounding box but well outside its triangular paint.
    expect(annotationHitTest(arrow, { x: 145, y: 72 }, 7)).toBe(false);
  });

  it("selects the rendered curve of a sparse pen stroke and misses its unpainted corner", () => {
    const pen: Annotation = {
      kind: "pen",
      id: 1,
      color: "#000",
      width: 2,
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
    };
    expect(annotationHitTest(pen, { x: 75, y: 12.5 }, 7)).toBe(true);
    expect(annotationHitTest(pen, { x: 100, y: 0 }, 7)).toBe(false);
  });

  it("hits within a highlight rect expanded by tolerance", () => {
    const highlight: Annotation = {
      kind: "highlight",
      id: 3,
      rect: { x: 0, y: 0, width: 20, height: 20 },
      color: "#ffff00",
      opacity: 0.35,
    };
    expect(annotationHitTest(highlight, { x: -2, y: 10 }, 4)).toBe(true);
    expect(annotationHitTest(highlight, { x: -10, y: 10 }, 4)).toBe(false);
  });

  it("hits cut seams by their bounds", () => {
    expect(annotationHitTest(cutSeam(), { x: 20, y: 40 }, 1)).toBe(true);
    expect(annotationHitTest(cutSeam(), { x: 20, y: 20 }, 1)).toBe(false);
  });
});

describe("translateAnnotation", () => {
  it("moves a pen stroke's points", () => {
    const pen: Annotation = {
      kind: "pen",
      id: 4,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
      color: "#000000",
      width: 4,
    };
    const moved = translateAnnotation(pen, 5, -3);
    expect(moved).toMatchObject({
      points: [
        { x: 5, y: -3 },
        { x: 15, y: 7 },
      ],
    });
  });

  it("does not mutate the original annotation", () => {
    const shape = ellipse(false);
    const moved = translateAnnotation(shape, 10, 10) as ShapeAnnotation;
    expect(shape.rect.x).toBe(0);
    expect(moved.rect.x).toBe(10);
  });

  it("moves cut seam position and start on the relevant axes", () => {
    expect(translateAnnotation(cutSeam(), 5, -3)).toMatchObject({
      position: 37,
      start: 5,
    });
    expect(translateAnnotation(cutSeam({ orientation: "vertical" }), 5, -3)).toMatchObject({
      position: 45,
      start: -3,
    });
  });
});

describe("cutSeamPoints", () => {
  it("builds alternating horizontal sawtooth points", () => {
    expect(cutSeamPoints(cutSeam({ span: 40, period: 20, position: 30, amplitude: 5 }))).toEqual([
      { x: 0, y: 25 },
      { x: 20, y: 35 },
      { x: 40, y: 25 },
    ]);
  });

  it("builds vertical sawtooth points", () => {
    expect(
      cutSeamPoints(
        cutSeam({ orientation: "vertical", span: 40, period: 20, position: 30, amplitude: 5 }),
      ),
    ).toEqual([
      { x: 25, y: 0 },
      { x: 35, y: 20 },
      { x: 25, y: 40 },
    ]);
  });
});

describe("rectsIntersect", () => {
  it("returns true for overlapping and contained rects", () => {
    expect(
      rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }),
    ).toBe(true);
    expect(
      rectsIntersect({ x: 0, y: 0, width: 20, height: 20 }, { x: 5, y: 5, width: 5, height: 5 }),
    ).toBe(true);
  });

  it("returns false for disjoint rects and touching edges", () => {
    expect(
      rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 11, y: 0, width: 10, height: 10 }),
    ).toBe(false);
    expect(
      rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }),
    ).toBe(false);
  });
});

describe("cropAnnotations", () => {
  it("retains an outline, arrowhead or seam casing when only its paint overlaps the crop", () => {
    const shape: Annotation = {
      ...polyShape("rectangle", false),
      rect: { x: 10, y: 10, width: 30, height: 30 },
      width: 20,
    };
    const arrow: Annotation = {
      kind: "arrow",
      id: 2,
      start: { x: 10, y: 50 },
      end: { x: 150, y: 50 },
      width: 20,
      color: "#000",
    };
    const seam = cutSeam({ id: 3, start: 10, span: 40, period: 20, position: 50, amplitude: 6 });
    expect(cropAnnotations([shape], 42, 15, 7, 20)).toHaveLength(1);
    expect(cropAnnotations([arrow], 71, 66, 4, 3)).toHaveLength(1);
    expect(cropAnnotations([seam], 29, 56, 2, 1)).toHaveLength(1);
    expect(cropAnnotations([shape, arrow, seam], 55, 80, 5, 5)).toEqual([]);
  });

  it("keeps every annotation kind inside the crop and translates coordinates", () => {
    const annotations: Annotation[] = [
      {
        kind: "pen",
        id: 1,
        points: [
          { x: 20, y: 30 },
          { x: 25, y: 35 },
        ],
        color: "#000",
        width: 2,
      },
      {
        kind: "arrow",
        id: 2,
        start: { x: 30, y: 40 },
        end: { x: 45, y: 55 },
        color: "#000",
        width: 3,
      },
      {
        kind: "shape",
        id: 3,
        shape: "rectangle",
        rect: { x: 50, y: 60, width: 20, height: 10 },
        color: "#000",
        width: 2,
        fill: false,
        fillOpacity: 0.2,
      },
      {
        kind: "highlight",
        id: 4,
        rect: { x: 65, y: 70, width: 10, height: 10 },
        color: "#ff0",
        opacity: 0.3,
      },
      { kind: "blur", id: 5, rect: { x: 75, y: 80, width: 10, height: 10 }, radius: 8 },
      {
        kind: "text",
        id: 6,
        position: { x: 85, y: 90 },
        text: "label",
        color: "#000",
        fontSize: 16,
        background: false,
        backgroundOpacity: 1,
      },
    ];

    expect(cropAnnotations(annotations, 10, 20, 100, 100)).toEqual([
      {
        ...annotations[0],
        points: [
          { x: 10, y: 10 },
          { x: 15, y: 15 },
        ],
      },
      { ...annotations[1], start: { x: 20, y: 20 }, end: { x: 35, y: 35 } },
      { ...annotations[2], rect: { x: 40, y: 40, width: 20, height: 10 } },
      { ...annotations[3], rect: { x: 55, y: 50, width: 10, height: 10 } },
      { ...annotations[4], rect: { x: 65, y: 60, width: 10, height: 10 } },
      { ...annotations[5], position: { x: 75, y: 70 } },
    ]);
  });

  it("drops annotations entirely outside, keeps edge straddlers, and preserves order and ids", () => {
    const outside: Annotation = {
      kind: "shape",
      id: 10,
      shape: "rectangle",
      rect: { x: 200, y: 200, width: 10, height: 10 },
      color: "#000",
      width: 2,
      fill: false,
      fillOpacity: 0.2,
    };
    const straddling: Annotation = {
      kind: "highlight",
      id: 11,
      rect: { x: 5, y: 12, width: 10, height: 10 },
      color: "#ff0",
      opacity: 0.3,
    };
    const inside: Annotation = {
      kind: "text",
      id: 12,
      position: { x: 25, y: 30 },
      text: "kept",
      color: "#000",
      fontSize: 12,
      background: false,
      backgroundOpacity: 1,
    };

    const cropped = cropAnnotations([outside, straddling, inside], 10, 10, 30, 30);

    expect(cropped.map((annotation) => annotation.id)).toEqual([11, 12]);
    expect(cropped[0]).toMatchObject({ rect: { x: -5, y: 2, width: 10, height: 10 } });
    expect(cropped[1]).toMatchObject({ position: { x: 15, y: 20 } });
  });
});

describe("cutoutAnnotations", () => {
  it("preserves an arrow whose shaft is fully inside the cut band but whose head crosses it", () => {
    const arrow: ArrowAnnotation = {
      kind: "arrow",
      id: 1,
      start: { x: 10, y: 50 },
      end: { x: 150, y: 50 },
      color: "#000",
      width: 20,
    };
    expect(cutoutAnnotations([arrow], "horizontal", 40, 20, 200, 80)).toEqual([arrow]);
    expect(cutoutAnnotations([arrow], "horizontal", 20, 60, 200, 40)).toEqual([]);
  });

  it("keeps above annotations, shifts below annotations, and drops fully removed annotations", () => {
    const above: Annotation = {
      ...ellipse(false),
      id: 1,
      rect: { x: 10, y: 10, width: 20, height: 10 },
    };
    const removed: Annotation = {
      ...ellipse(false),
      id: 2,
      rect: { x: 10, y: 45, width: 20, height: 10 },
    };
    const below: Annotation = {
      ...ellipse(false),
      id: 3,
      rect: { x: 10, y: 80, width: 20, height: 10 },
    };
    const straddlingTop: Annotation = {
      ...ellipse(false),
      id: 4,
      rect: { x: 10, y: 35, width: 20, height: 20 },
    };

    const result = cutoutAnnotations(
      [above, removed, below, straddlingTop],
      "horizontal",
      40,
      20,
      100,
      80,
    );

    expect(result).toEqual([
      above,
      { ...below, rect: { x: 10, y: 60, width: 20, height: 10 } },
      straddlingTop,
    ]);
  });

  it("handles vertical cuts symmetrically and filters survivors outside the new bounds", () => {
    const left: Annotation = {
      ...ellipse(false),
      id: 1,
      rect: { x: 10, y: 10, width: 10, height: 10 },
    };
    const removed: Annotation = {
      ...ellipse(false),
      id: 2,
      rect: { x: 45, y: 10, width: 10, height: 10 },
    };
    const right: Annotation = {
      ...ellipse(false),
      id: 3,
      rect: { x: 80, y: 10, width: 10, height: 10 },
    };
    const outsideAfterShift: Annotation = {
      ...ellipse(false),
      id: 4,
      rect: { x: 120, y: 10, width: 10, height: 10 },
    };

    const result = cutoutAnnotations(
      [left, removed, right, outsideAfterShift],
      "vertical",
      40,
      20,
      80,
      100,
    );

    expect(result).toEqual([left, { ...right, rect: { x: 60, y: 10, width: 10, height: 10 } }]);
  });
});

describe("annotationsInVisualHitOrder", () => {
  it("orders text, middle, highlight, blur, then cut (newest-first within a layer)", () => {
    const blur: Annotation = {
      kind: "blur",
      id: 1,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      radius: 10,
    };
    const highlight: Annotation = {
      kind: "highlight",
      id: 2,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      color: "#ff0",
      opacity: 0.3,
    };
    const pen1: Annotation = {
      kind: "pen",
      id: 3,
      points: [{ x: 0, y: 0 }],
      color: "#000",
      width: 2,
    };
    const text: Annotation = {
      kind: "text",
      id: 4,
      position: { x: 0, y: 0 },
      text: "x",
      color: "#000",
      fontSize: 12,
      background: false,
      backgroundOpacity: 1,
    };
    const pen2: Annotation = {
      kind: "pen",
      id: 5,
      points: [{ x: 0, y: 0 }],
      color: "#000",
      width: 2,
    };
    const cut: Annotation = cutSeam({ id: 6 });

    const order = annotationsInVisualHitOrder([blur, highlight, pen1, text, cut, pen2]).map(
      (a) => a.id,
    );
    expect(order).toEqual([4, 5, 3, 2, 1, 6]);
  });
});

describe("annotationLayer", () => {
  it("returns the fixed stacking layer for each annotation kind", () => {
    expect(
      annotationLayer({
        kind: "blur",
        id: 1,
        rect: { x: 0, y: 0, width: 1, height: 1 },
        radius: 10,
      }),
    ).toBe("blur");
    expect(
      annotationLayer({
        kind: "highlight",
        id: 2,
        rect: { x: 0, y: 0, width: 1, height: 1 },
        color: "#ff0",
        opacity: 0.3,
      }),
    ).toBe("highlight");
    expect(
      annotationLayer({ kind: "pen", id: 3, points: [{ x: 0, y: 0 }], color: "#000", width: 2 }),
    ).toBe("middle");
    expect(
      annotationLayer({
        kind: "arrow",
        id: 4,
        start: { x: 0, y: 0 },
        end: { x: 1, y: 1 },
        color: "#000",
        width: 2,
      }),
    ).toBe("middle");
    expect(
      annotationLayer({
        kind: "shape",
        id: 5,
        shape: "rectangle",
        rect: { x: 0, y: 0, width: 1, height: 1 },
        color: "#000",
        width: 2,
        fill: false,
        fillOpacity: 0.2,
      }),
    ).toBe("middle");
    expect(
      annotationLayer({
        kind: "text",
        id: 6,
        position: { x: 0, y: 0 },
        text: "x",
        color: "#000",
        fontSize: 12,
        background: false,
        backgroundOpacity: 1,
      }),
    ).toBe("text");
    expect(annotationLayer(cutSeam({ id: 7 }))).toBe("cut");
    expect(
      annotationLayer({ kind: "erase", id: 8, points: [{ x: 0, y: 0 }], width: 10, color: null }),
    ).toBe("erase");
  });
});

describe("erase strokes", () => {
  const erase: Annotation = {
    kind: "erase",
    id: 9,
    points: [
      { x: 10, y: 10 },
      { x: 30, y: 10 },
    ],
    width: 8,
    color: null,
  };

  it("paints first (bottom of the stack) and hit-tests last (top-to-bottom)", () => {
    const blur: Annotation = {
      kind: "blur",
      id: 1,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      radius: 10,
    };
    const cut: Annotation = cutSeam({ id: 2 });

    expect(annotationsInPaintOrder([blur, cut, erase]).map((a) => a.id)).toEqual([9, 2, 1]);
    expect(annotationsInVisualHitOrder([blur, cut, erase]).map((a) => a.id)).toEqual([1, 2, 9]);
  });

  it("bounds expand by half the brush width", () => {
    expect(annotationBounds(erase)).toEqual({ x: 6, y: 6, width: 28, height: 8 });
  });

  it("hit-tests along the brush path", () => {
    expect(annotationHitTest(erase, { x: 20, y: 11 }, 1)).toBe(true);
    expect(annotationHitTest(erase, { x: 20, y: 40 }, 1)).toBe(false);
  });

  it("translates every point", () => {
    const moved = translateAnnotation(erase, 5, -3);
    expect(moved).toMatchObject({
      kind: "erase",
      points: [
        { x: 15, y: 7 },
        { x: 35, y: 7 },
      ],
    });
  });
});

describe("annotationsInPaintOrder", () => {
  it("orders cut, blur, highlight, middle, then text while preserving array order within layers", () => {
    const blur: Annotation = {
      kind: "blur",
      id: 1,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      radius: 10,
    };
    const highlight: Annotation = {
      kind: "highlight",
      id: 2,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      color: "#ff0",
      opacity: 0.3,
    };
    const pen1: Annotation = {
      kind: "pen",
      id: 3,
      points: [{ x: 0, y: 0 }],
      color: "#000",
      width: 2,
    };
    const text: Annotation = {
      kind: "text",
      id: 4,
      position: { x: 0, y: 0 },
      text: "x",
      color: "#000",
      fontSize: 12,
      background: false,
      backgroundOpacity: 1,
    };
    const pen2: Annotation = {
      kind: "pen",
      id: 5,
      points: [{ x: 0, y: 0 }],
      color: "#000",
      width: 2,
    };
    const cut: Annotation = cutSeam({ id: 6 });

    const order = annotationsInPaintOrder([pen1, text, blur, cut, pen2, highlight]).map(
      (a) => a.id,
    );
    expect(order).toEqual([6, 1, 2, 3, 5, 4]);
  });
});

// One structurally complete annotation of every kind, i.e. exactly what
// serializeAnnotations writes. Named per kind so a dropped entry names itself
// in the failure output.
const VALID_ANNOTATIONS: Record<Annotation["kind"], Annotation> = {
  image: {
    kind: "image",
    id: 90,
    rect: { x: 10, y: 20, width: 30, height: 40 },
    dataUrl: "data:image/png;base64,AAAA",
  },
  pen: {
    kind: "pen",
    id: 1,
    points: [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ],
    color: "#ff0000",
    width: 3,
  },
  erase: {
    kind: "erase",
    id: 2,
    points: [
      { x: 5, y: 6 },
      { x: 7, y: 8 },
    ],
    width: 24,
    color: null,
  },
  arrow: {
    kind: "arrow",
    id: 3,
    start: { x: 0, y: 0 },
    end: { x: 10, y: 10 },
    color: "#00ff00",
    width: 2,
  },
  shape: {
    kind: "shape",
    id: 4,
    shape: "ellipse",
    rect: { x: 1, y: 2, width: 30, height: 40 },
    color: "#0000ff",
    width: 2,
    fill: true,
    fillOpacity: 0.2,
  },
  text: {
    kind: "text",
    id: 5,
    position: { x: 12, y: 14 },
    text: "label",
    color: "#111111",
    fontSize: 20,
    background: true,
    backgroundOpacity: 0.72,
    measuredWidth: 48,
  },
  highlight: {
    kind: "highlight",
    id: 6,
    rect: { x: 2, y: 3, width: 20, height: 10 },
    color: "#f0b429",
    opacity: 0.35,
  },
  blur: {
    kind: "blur",
    id: 7,
    rect: { x: 4, y: 5, width: 12, height: 12 },
    radius: 6,
  },
  pixelate: {
    kind: "pixelate",
    id: 9,
    rect: { x: 4, y: 5, width: 12, height: 12 },
    blockSize: 24,
  },
  step: {
    kind: "step",
    id: 10,
    position: { x: 40, y: 50 },
    number: 3,
    radius: 20,
    color: "#d73535",
  },
  cut: cutSeam({ id: 8 }),
};

it.each(["crop", "cut"])("preserves paint order after a %s removes only the paste", (action) => {
  const { text, shape } = VALID_ANNOTATIONS;
  const image: Annotation = {
    kind: "image",
    id: 90,
    rect: { x: 160, y: 0, width: 10, height: 10 },
    dataUrl: "data:image/png;base64,AAAA",
  };
  const layer = [text, image, shape];
  const result =
    action === "crop"
      ? cropAnnotations(layer, 0, 0, 150, 100)
      : cutoutAnnotations(layer, "vertical", 150, 30, 170, 100);
  const stored = serializeAnnotations(result, "base.png");
  expect(stored).not.toContain("data:image");
  const restored = deserializeAnnotations(stored);
  expect(annotationsInPaintOrder(restored).map((a) => a.id)).toEqual([text.id, shape.id]);
  expect(annotationsInVisualHitOrder(restored)[0].id).toBe(shape.id);
});

function deserializeOne(entry: unknown): Annotation[] {
  return deserializeAnnotations(JSON.stringify([entry]));
}

describe("deserializeAnnotations", () => {
  it.each([false, true])(
    "restores independently editable marks after ID damage (stamped=%s)",
    (stamped) => {
      const entries = [
        { ...VALID_ANNOTATIONS.pen, id: 4 },
        { ...VALID_ANNOTATIONS.text, id: 4 },
        { ...VALID_ANNOTATIONS.arrow, id: 7 },
      ];
      const restored = deserializeAnnotations(
        serializeAnnotations(entries, stamped ? "base.png" : null),
      );
      expect(restored.map((a) => a.kind)).toEqual(["pen", "text", "arrow"]);
      expect(restored.filter((a) => a.id !== restored[0].id).map((a) => a.kind)).toEqual([
        "text",
        "arrow",
      ]);
      const next = nextAnnotationIdFor(restored);
      expect(new Set([...restored.map((a) => a.id), next, next + 1]).size).toBe(5);
      expect(Number.isSafeInteger(next + 1)).toBe(true);
      const unsafe = deserializeOne({ ...VALID_ANNOTATIONS.arrow, id: 1e30 });
      expect(unsafe).toHaveLength(1);
      expect(Number.isSafeInteger(nextAnnotationIdFor(unsafe) + 1)).toBe(true);
    },
  );

  it("drops a seam that exceeds the vertex budget and still restores its neighbours", () => {
    const bad = cutSeam({ span: 65_537, period: 1 });
    const good = cutSeam({ id: 8, span: 5000, period: 16 });
    const layer = deserializeAnnotations(JSON.stringify([bad, good, VALID_ANNOTATIONS.text]));
    expect(layer).toEqual([good, VALID_ANNOTATIONS.text]);
    // Guard the drawing entry point independently of the persistence validator.
    expect(cutSeamPoints(bad)).toEqual([]);
    expect(deserializeOne(cutSeam({ span: 100, period: Number.MIN_VALUE }))).toEqual([]);
  });

  it("keeps a complete annotation of every kind through a serialize round trip", () => {
    const layer = Object.values(VALID_ANNOTATIONS);

    expect(deserializeAnnotations(serializeAnnotations(layer))).toEqual(layer);
  });

  it("keeps a text annotation that was never measured", () => {
    const { measuredWidth: _measuredWidth, ...unmeasured } =
      VALID_ANNOTATIONS.text as TextAnnotation;

    expect(deserializeOne(unmeasured)).toEqual([unmeasured]);
  });

  it("drops entries that are not annotation objects at all", () => {
    expect(deserializeAnnotations("not json")).toEqual([]);
    expect(deserializeAnnotations('{"kind":"pen"}')).toEqual([]);
    expect(deserializeOne(null)).toEqual([]);
    expect(deserializeOne("pen")).toEqual([]);
    expect(deserializeOne({ ...VALID_ANNOTATIONS.pen, kind: "sparkle" })).toEqual([]);
    expect(deserializeOne({ ...VALID_ANNOTATIONS.pen, id: "1" })).toEqual([]);
  });

  it("restores neighboring annotations when an unknown kind names an Object property", () => {
    const layer = [
      VALID_ANNOTATIONS.pen,
      { id: 20, kind: "constructor" },
      { id: 21, kind: "__proto__" },
      VALID_ANNOTATIONS.text,
    ];
    expect(deserializeAnnotations(JSON.stringify(layer))).toEqual([
      VALID_ANNOTATIONS.pen,
      VALID_ANNOTATIONS.text,
    ]);
  });

  // The reported case: a known kind and a numeric id were the whole check, so
  // an entry carrying nothing else survived and threw in bounds computation
  // (and again on every reopen, since it is on disk).
  it("drops a known-kind entry that carries none of its own fields", () => {
    for (const kind of Object.keys(VALID_ANNOTATIONS) as Annotation["kind"][]) {
      expect(deserializeOne({ kind, id: 1 })).toEqual([]);
    }
  });

  it.each([
    ["pen without points", { ...VALID_ANNOTATIONS.pen, points: undefined }],
    ["pen with an empty stroke", { ...VALID_ANNOTATIONS.pen, points: [] }],
    // The pen tool discards a stroke that never moved, so one point cannot
    // come from the editor.
    ["pen with a single point", { ...VALID_ANNOTATIONS.pen, points: [{ x: 1, y: 2 }] }],
    // `ctx.ellipse` throws on a negative radius, failing every export.
    [
      "shape with a negative width",
      { ...VALID_ANNOTATIONS.shape, rect: { x: 0, y: 0, width: -10, height: 10 } },
    ],
    [
      "shape with a negative height",
      { ...VALID_ANNOTATIONS.shape, rect: { x: 0, y: 0, width: 10, height: -10 } },
    ],
    ["pen with a half point", { ...VALID_ANNOTATIONS.pen, points: [{ x: 1 }] }],
    ["pen with a null coordinate", { ...VALID_ANNOTATIONS.pen, points: [{ x: 1, y: null }] }],
    ["pen with a string width", { ...VALID_ANNOTATIONS.pen, width: "3" }],
    ["erase with points as an object", { ...VALID_ANNOTATIONS.erase, points: { x: 1, y: 2 } }],
    ["erase with a numeric color", { ...VALID_ANNOTATIONS.erase, color: 255 }],
    ["arrow without an end", { ...VALID_ANNOTATIONS.arrow, end: undefined }],
    ["arrow with a null color", { ...VALID_ANNOTATIONS.arrow, color: null }],
    ["arrow with a half bend point", { ...VALID_ANNOTATIONS.arrow, bend: { x: 5 } }],
    ["shape with an unknown shape", { ...VALID_ANNOTATIONS.shape, shape: "hexagon" }],
    [
      "shape with a rect missing height",
      { ...VALID_ANNOTATIONS.shape, rect: { x: 0, y: 0, width: 10 } },
    ],
    ["shape with a string fill flag", { ...VALID_ANNOTATIONS.shape, fill: "true" }],
    ["text with a numeric body", { ...VALID_ANNOTATIONS.text, text: 42 }],
    ["text without a position", { ...VALID_ANNOTATIONS.text, position: undefined }],
    ["text with a null measured width", { ...VALID_ANNOTATIONS.text, measuredWidth: null }],
    ["highlight with a string opacity", { ...VALID_ANNOTATIONS.highlight, opacity: "0.5" }],
    ["blur with zero radius", { ...VALID_ANNOTATIONS.blur, radius: 0 }],
    [
      "blur with negative width",
      { ...VALID_ANNOTATIONS.blur, rect: { x: 1, y: 1, width: -1, height: 2 } },
    ],
    [
      "blur with zero height",
      { ...VALID_ANNOTATIONS.blur, rect: { x: 1, y: 1, width: 2, height: 0 } },
    ],
    ["pixelate with a zero block", { ...VALID_ANNOTATIONS.pixelate, blockSize: 0 }],
    ["pixelate without a block", { ...VALID_ANNOTATIONS.pixelate, blockSize: undefined }],
    [
      "pixelate with zero width",
      { ...VALID_ANNOTATIONS.pixelate, rect: { x: 1, y: 1, width: 0, height: 2 } },
    ],
    ["step without a position", { ...VALID_ANNOTATIONS.step, position: undefined }],
    ["step zero", { ...VALID_ANNOTATIONS.step, number: 0 }],
    ["step above the maximum", { ...VALID_ANNOTATIONS.step, number: 1000 }],
    ["step with a fraction", { ...VALID_ANNOTATIONS.step, number: 1.5 }],
    ["step with zero radius", { ...VALID_ANNOTATIONS.step, radius: 0 }],
    ["step without a hex color", { ...VALID_ANNOTATIONS.step, color: "red" }],
    ["blur without a radius", { ...VALID_ANNOTATIONS.blur, radius: undefined }],
    ["blur with a rect instead of a number", { ...VALID_ANNOTATIONS.blur, rect: 4 }],
    ["cut with an unknown orientation", { ...cutSeam({ id: 8 }), orientation: "diagonal" }],
    // A zero period would make cutSeamPoints derive an infinite tooth count and
    // hang the render rather than merely draw the seam wrong.
    ["cut with a zero period", { ...cutSeam({ id: 8 }), period: 0 }],
    ["cut with a null span", { ...cutSeam({ id: 8 }), span: null }],
  ])("drops %s", (_label, entry) => {
    expect(deserializeOne(entry)).toEqual([]);
  });

  // JSON has no literal for these, but a hand-edited file reaches them anyway:
  // 1e999 parses to Infinity, which then poisons every bound derived from it.
  it("drops entries whose numbers overflow to infinity", () => {
    expect(
      deserializeAnnotations(
        '[{"kind":"blur","id":1,"rect":{"x":0,"y":0,"width":1e999,"height":10},"radius":4}]',
      ),
    ).toEqual([]);
    // Two points, so the stroke is valid in everything but its id and the id
    // check is what drops it. The same stroke with a finite id is the control.
    const pen = (id: string) =>
      `[{"kind":"pen","id":${id},"points":[{"x":1,"y":2},{"x":3,"y":4}],"color":"#fff","width":2}]`;
    expect(deserializeAnnotations(pen("7"))).toHaveLength(1);
    expect(deserializeAnnotations(pen("1e999"))).toEqual([]);
  });

  it("keeps the valid entries of a mixed layer", () => {
    const valid = [VALID_ANNOTATIONS.pen, VALID_ANNOTATIONS.highlight, VALID_ANNOTATIONS.cut];
    const mixed = [
      { kind: "pen", id: 90 },
      valid[0],
      { kind: "shape", id: 91, shape: "rectangle", rect: { x: 0, y: 0, width: 5 } },
      valid[1],
      null,
      valid[2],
    ];

    expect(deserializeAnnotations(JSON.stringify(mixed))).toEqual(valid);
  });
});

// Crop/cut re-base (replace_document_base) and
// the annotation save (save_document) are two IPC calls, and the first commits
// the new base to the manifest. A failure between them persists the cropped
// image beside the pre-crop layer; restoring that pair silently offsets every
// annotation by the crop origin, permanently. The layer carries the base raster
// it was rendered against so the restore path can refuse the mismatched pair.
describe("annotation layer base stamp", () => {
  const layer = [VALID_ANNOTATIONS.pen, VALID_ANNOTATIONS.text];

  it("round-trips the stamp with the layer", () => {
    const json = serializeAnnotations(layer, "base-1700000000000-4.png");

    expect(deserializeAnnotationLayer(json)).toEqual({
      annotations: layer,
      baseFile: "base-1700000000000-4.png",
    });
  });

  it("writes the bare array a caller with no base identity always wrote", () => {
    const json = serializeAnnotations(layer);

    expect(JSON.parse(json)).toEqual(layer);
    expect(deserializeAnnotationLayer(json)).toEqual({ annotations: layer, baseFile: null });
  });

  // Every document already on disk holds the bare array. Reading a missing
  // stamp as a mismatch would drop the user's work on the upgrade that
  // introduced the stamp, which is the opposite of what it exists for.
  it("reads a legacy un-stamped layer as unknown, not as a mismatch", () => {
    const stored = deserializeAnnotationLayer(JSON.stringify(layer));

    expect(stored.baseFile).toBeNull();
    expect(annotationLayerForBase(stored, "base-99-1.png")).toEqual({
      annotations: layer,
      droppedFrom: null,
    });
  });

  it("applies a layer stamped with the base the document still holds", () => {
    const stored = deserializeAnnotationLayer(serializeAnnotations(layer, "base-99-1.png"));

    expect(annotationLayerForBase(stored, "base-99-1.png")).toEqual({
      annotations: layer,
      droppedFrom: null,
    });
  });

  it("drops a layer stamped with a base the document no longer holds", () => {
    const stored = deserializeAnnotationLayer(serializeAnnotations(layer, "base.png"));

    expect(annotationLayerForBase(stored, "base-99-1.png")).toEqual({
      annotations: [],
      droppedFrom: "base.png",
    });
  });

  // The envelope's entries go through the same per-kind validation as a bare
  // array: a stamp must not become a way to smuggle a malformed annotation past
  // the checks that keep a document openable.
  it("validates the entries inside a stamped envelope", () => {
    const json = JSON.stringify({
      baseFile: "base.png",
      annotations: [VALID_ANNOTATIONS.pen, { kind: "pen", id: 90 }, null],
    });

    expect(deserializeAnnotationLayer(json)).toEqual({
      annotations: [VALID_ANNOTATIONS.pen],
      baseFile: "base.png",
    });
  });

  it("reads a damaged stamp as unknown rather than dropping the layer", () => {
    const json = JSON.stringify({ baseFile: 7, annotations: layer });

    expect(deserializeAnnotationLayer(json)).toEqual({ annotations: layer, baseFile: null });
  });

  it("yields an empty layer for an object that is not an envelope at all", () => {
    expect(deserializeAnnotationLayer('{"baseFile":"base.png"}')).toEqual({
      annotations: [],
      baseFile: null,
    });
    expect(deserializeAnnotationLayer("not json")).toEqual({ annotations: [], baseFile: null });
  });
});

describe("bent arrow", () => {
  const straight: ArrowAnnotation = {
    kind: "arrow",
    id: 1,
    start: { x: 0, y: 0 },
    end: { x: 100, y: 0 },
    color: "#000000",
    width: 4,
  };
  const bent: ArrowAnnotation = { ...straight, id: 2, bend: { x: 50, y: 30 } };

  it("passes through the bend point at its middle", () => {
    const control = arrowControlPoint(bent);
    expect(control).toEqual({ x: 50, y: 60 });
    expect(quadraticPoint(bent.start, control!, bent.end, 0.5)).toEqual({ x: 50, y: 30 });
    expect(arrowControlPoint(straight)).toBeNull();
  });

  it("has its handle on the bend, and on the middle while straight", () => {
    expect(arrowBendHandle(bent)).toEqual({ x: 50, y: 30 });
    expect(arrowBendHandle(straight)).toEqual({ x: 50, y: 0 });
  });

  it("bounds the curve, not the control point", () => {
    expect(arrowOutlinePoints(straight)).toEqual([straight.start, straight.end]);
    // Half the stroke width (2) around a curve 30 deep; the control point is at
    // y = 60.
    expect(annotationBounds(bent)).toEqual({ x: -2, y: -2, width: 104, height: 34 });
  });

  it("is hit on the curve and missed on the straight line it left", () => {
    expect(annotationHitTest(bent, { x: 50, y: 30 }, 4)).toBe(true);
    expect(annotationHitTest(bent, { x: 50, y: 0 }, 4)).toBe(false);
    expect(annotationHitTest(straight, { x: 50, y: 0 }, 4)).toBe(true);
  });

  it("moves the bend with the arrow", () => {
    expect(translateAnnotation(bent, 5, -5)).toMatchObject({
      start: { x: 5, y: -5 },
      end: { x: 105, y: -5 },
      bend: { x: 55, y: 25 },
    });
    expect(translateAnnotation(straight, 5, -5)).not.toHaveProperty("bend");
  });

  it("is read back from a saved layer", () => {
    expect(deserializeAnnotations(serializeAnnotations([bent, straight]))).toEqual([
      bent,
      straight,
    ]);
  });
});

describe("snapToAngleStep", () => {
  const size = { width: 200, height: 200 };
  const start = { x: 100, y: 100 };

  it.each([
    [
      { x: 160, y: 108 },
      { x: 160, y: 100 },
    ],
    [
      { x: 93, y: 40 },
      { x: 100, y: 40 },
    ],
    [
      { x: 40, y: 104 },
      { x: 40, y: 100 },
    ],
    [
      { x: 150, y: 140 },
      { x: 145, y: 145 },
    ],
    [
      { x: 60, y: 135 },
      { x: 62, y: 138 },
    ],
    [
      { x: 52, y: 60 },
      { x: 56, y: 56 },
    ],
  ])("locks %o to the nearest 45-degree step", (end, expected) => {
    expect(snapToAngleStep(start, end, size)).toEqual(expected);
  });

  it("keeps a diagonal exactly at 45 degrees", () => {
    const snapped = snapToAngleStep(start, { x: 171, y: 158 }, size);
    expect(Math.abs(snapped.x - start.x)).toBe(Math.abs(snapped.y - start.y));
  });

  it("shortens along the locked direction instead of leaving the image", () => {
    expect(snapToAngleStep({ x: 180, y: 20 }, { x: 200, y: 0 }, size)).toEqual({ x: 200, y: 0 });
    expect(snapToAngleStep({ x: 190, y: 100 }, { x: 200, y: 115 }, size)).toEqual({
      x: 200,
      y: 110,
    });
  });

  it("returns the start for a zero-length drag", () => {
    expect(snapToAngleStep(start, start, size)).toEqual(start);
  });
});

describe("squareFromPoints", () => {
  const size = { width: 200, height: 200 };

  it("uses the longer drag distance for both sides, in every direction", () => {
    expect(squareFromPoints({ x: 50, y: 50 }, { x: 90, y: 60 }, size)).toEqual({
      x: 50,
      y: 50,
      width: 40,
      height: 40,
    });
    expect(squareFromPoints({ x: 50, y: 50 }, { x: 40, y: 20 }, size)).toEqual({
      x: 20,
      y: 20,
      width: 30,
      height: 30,
    });
    expect(squareFromPoints({ x: 50, y: 50 }, { x: 30, y: 60 }, size)).toEqual({
      x: 30,
      y: 50,
      width: 20,
      height: 20,
    });
  });

  it("shrinks the square to fit the image", () => {
    expect(squareFromPoints({ x: 180, y: 50 }, { x: 200, y: 150 }, size)).toEqual({
      x: 180,
      y: 50,
      width: 20,
      height: 20,
    });
  });
});

describe("readDocumentLayer", () => {
  const blur = { kind: "blur", id: 1, rect: { x: 1, y: 1, width: 9, height: 9 }, radius: 8 };
  const mark = { kind: "highlight", id: 2, rect: blur.rect, color: "#ffee00", opacity: 0.5 };
  const read = (layer: unknown) => readDocumentLayer(JSON.stringify(layer));

  it("takes a whole layer", () => {
    expect(read([blur, mark])).toEqual([blur, mark]);
    expect(read([])).toEqual([]);
    expect(read([{ ...mark, color: "#FE0" }])).toHaveLength(1);
  });

  it.each([
    ["an unknown kind", [blur, { kind: "mask", id: 3 }]],
    ["a blur without effect", [{ ...blur, radius: 0 }, mark]],
    ["a color that is more than a color", [{ ...mark, color: "red;background:url(//x)" }]],
    ["an entry that is no object", [blur, null]],
    ["something that is no layer", { annotations: [blur] }],
    ["more marks than can be handled", Array.from({ length: 10_001 }, () => blur)],
    [
      "seams that are fine alone and too many together",
      [cutSeam({ span: 50_000, period: 1 }), cutSeam({ id: 101, span: 50_000, period: 1 })],
    ],
  ])("refuses the whole file for %s", (_reason, layer) => {
    expect(read(layer)).toBeNull();
  });

  it("refuses what is not JSON, and takes one such seam", () => {
    expect(readDocumentLayer("[")).toBeNull();
    expect(read([cutSeam({ span: 50_000, period: 1 })])).toHaveLength(1);
  });
});
