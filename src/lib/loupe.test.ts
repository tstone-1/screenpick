import { describe, expect, it } from "vitest";

import { loupeCell, loupePosition, loupeRadius } from "./loupe";

const box = { width: 136, height: 160 };
const screen = { width: 1920, height: 1080 };

describe("loupe size", () => {
  it("shows eight screen pixels for each pixel and stays about the same size", () => {
    for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      expect(loupeCell(scale) * scale).toBe(8);
      const side = (2 * loupeRadius(scale) + 1) * loupeCell(scale);
      expect(side).toBeGreaterThanOrEqual(128);
      expect(side).toBeLessThanOrEqual(140);
    }
  });

  it("asks for no more than Rust gives", () => {
    expect(loupeRadius(8)).toBe(32);
    expect(loupeRadius(0.5)).toBe(8);
  });
});

describe("loupe position", () => {
  it("is below and to the right of the pointer where there is room", () => {
    expect(loupePosition({ x: 500, y: 400 }, box, screen, 1)).toEqual({ x: 524, y: 424 });
  });

  it("changes the side at the right and the bottom edge", () => {
    expect(loupePosition({ x: 1919, y: 400 }, box, screen, 1)).toEqual({ x: 1759, y: 424 });
    expect(loupePosition({ x: 500, y: 1079 }, box, screen, 1)).toEqual({ x: 524, y: 895 });
  });

  it("never covers the pointer and never leaves the screen", () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
      for (let x = 0; x <= screen.width; x += 7) {
        for (let y = 0; y <= screen.height; y += 9) {
          const at = loupePosition({ x, y }, box, screen, scale);
          const clear =
            at.x > x + 4 || at.x + box.width < x - 4 || at.y > y + 4 || at.y + box.height < y - 4;
          const inside =
            at.x >= 3 &&
            at.y >= 3 &&
            at.x + box.width <= screen.width - 3 &&
            at.y + box.height <= screen.height - 3;
          if (!clear || !inside) expect({ x, y, scale, at }).toBeNull();
        }
      }
    }
  });

  it("starts on a whole pixel of the screen", () => {
    for (const scale of [1.25, 1.5, 1.75]) {
      const at = loupePosition({ x: 333.3, y: 111.1 }, box, screen, scale);
      expect(at.x * scale).toBeCloseTo(Math.round(at.x * scale), 6);
      expect(at.y * scale).toBeCloseTo(Math.round(at.y * scale), 6);
    }
  });

  it("stays on a screen that is too small for it", () => {
    const at = loupePosition({ x: 80, y: 80 }, box, { width: 170, height: 190 }, 1);
    expect(at).toEqual({ x: 4, y: 4 });
  });
});
