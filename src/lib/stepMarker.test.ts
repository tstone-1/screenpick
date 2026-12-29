import { describe, expect, it } from "vitest";

import { drawAnnotation, stepLabel } from "./annotationRendering";
import type { StepAnnotation } from "./annotations";
import { placeStepLabel, stepTextColor, type LabelInk } from "./stepMarker";

const step: StepAnnotation = {
  kind: "step",
  id: 1,
  position: { x: 100, y: 60 },
  number: 1,
  radius: 20,
  color: "#d73535",
};

// Bold digits of a common UI font at size 1. A "1" has its ink left of the
// middle of its advance width, which centering by advance would not correct.
const INKS: Record<string, LabelInk> = {
  "1": { left: -0.08, right: 0.38, ascent: 0.71, descent: 0 },
  "9": { left: -0.04, right: 0.54, ascent: 0.72, descent: 0.01 },
  "10": { left: -0.08, right: 1.12, ascent: 0.72, descent: 0.01 },
  "99": { left: -0.04, right: 1.12, ascent: 0.72, descent: 0.01 },
  "999": { left: -0.04, right: 1.7, ascent: 0.72, descent: 0.01 },
};

function box(marker: StepAnnotation, ink: LabelInk) {
  const { fontSize, x, y } = placeStepLabel(marker, ink);
  return {
    left: x - fontSize * ink.left,
    right: x + fontSize * ink.right,
    top: y - fontSize * ink.ascent,
    bottom: y + fontSize * ink.descent,
  };
}

describe("placeStepLabel", () => {
  it.each(Object.keys(INKS))("centers the ink of %s and keeps it inside the circle", (text) => {
    for (const radius of [10, 20, 64]) {
      const { left, right, top, bottom } = box({ ...step, number: +text, radius }, INKS[text]);
      expect((left + right) / 2).toBeCloseTo(100, 6);
      expect((top + bottom) / 2).toBeCloseTo(60, 6);
      const corner = Math.hypot(right - left, bottom - top) / 2;
      expect(corner).toBeLessThanOrEqual(radius * 0.82 + 1e-9);
      // Not lost in the circle either.
      expect(corner).toBeGreaterThan(radius * 0.4);
    }
  });
});

describe("stepTextColor", () => {
  it.each([
    ["#d73535", "#ffffff"],
    ["#1c7c6d", "#ffffff"],
    ["#2f6fed", "#ffffff"],
    ["#222831", "#ffffff"],
    ["#000000", "#ffffff"],
    ["#f0b429", "#20242a"],
    ["#ffff00", "#20242a"],
    ["#ffffff", "#20242a"],
  ])("on %s the digit is %s", (fill, digit) => {
    expect(stepTextColor(fill)).toBe(digit);
  });
});

describe("the exported marker", () => {
  it("is a filled circle with the placed number on it", () => {
    const calls: unknown[][] = [];
    const ctx = {
      fillStyle: "",
      font: "",
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      arc: (...args: number[]) => calls.push(["arc", ...args.slice(0, 3)]),
      fill: () => calls.push(["fill", ctx.fillStyle]),
      fillText: (...args: unknown[]) => calls.push([...args, ctx.fillStyle, ctx.font]),
    };
    const marker = { ...step, number: 42 };
    drawAnnotation(ctx as unknown as CanvasRenderingContext2D, marker);
    const { x, y, fontSize } = stepLabel(marker);
    expect(calls.slice(0, 2)).toEqual([
      ["arc", 100, 60, 20],
      ["fill", "#d73535"],
    ]);
    expect(calls[2].slice(0, 4)).toEqual(["42", x, y, "#ffffff"]);
    expect(calls[2][4]).toContain(`700 ${fontSize}px `);
  });
});
