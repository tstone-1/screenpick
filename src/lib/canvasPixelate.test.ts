import { describe, expect, it } from "vitest";

import { PIXELATE_BLOCK_MIN, pixelatePixels, pixelatePlan } from "./canvasPixelate";
import type { CropRect } from "./annotations";

// Black and white noise: an average over a block is neither, so an original
// pixel that survives is recognisable by its value alone.
function noise(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 1;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 48271) % 2147483647;
    data.fill(seed % 2 ? 255 : 0, i, i + 3);
    data[i + 3] = 255;
  }
  return { data, width, height } as ImageData;
}

// Every block has another average, so that neighbours can be told apart.
function gradient(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const x = (i / 4) % width;
    data.set([x, Math.floor(i / 4 / width), 0, 255], i);
  }
  return { data, width, height } as ImageData;
}

// Runs the plan the way the renderer does and returns the replaced area.
function pixelated(image: ImageData, rect: CropRect, blockSize: number) {
  const plan = pixelatePlan(rect, blockSize, image);
  if (!plan) throw new Error("no plan");
  const { area, source } = plan;
  const width = source.right - source.left;
  const height = source.bottom - source.top;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((source.top + y) * image.width + source.left) * 4;
    data.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }
  const region = { data, width, height } as ImageData;
  pixelatePixels(region, plan);
  const at = (x: number, y: number) => [
    ...data.subarray(((y - source.top) * width + x - source.left) * 4).subarray(0, 4),
  ];
  return { plan, area, at };
}

// Lengths of the runs of equal color along one axis.
function runs(values: string[]): number[] {
  const lengths: number[] = [];
  values.forEach((value, i) => {
    if (i > 0 && value === values[i - 1]) lengths[lengths.length - 1]++;
    else lengths.push(1);
  });
  return lengths;
}

describe("pixelate", () => {
  it.each([
    ["a multiple of the block", { x: 20, y: 30, width: 96, height: 48 }],
    ["one pixel more than a multiple", { x: 20, y: 30, width: 97, height: 49 }],
    ["one pixel less than a multiple", { x: 20, y: 30, width: 95, height: 47 }],
    ["the smallest drag", { x: 20, y: 30, width: 4, height: 4 }],
    ["a thin strip", { x: 20, y: 30, width: 90, height: 4 }],
    ["the image corner", { x: 197, y: 147, width: 3, height: 3 }],
    ["past the image", { x: -40, y: -40, width: 41, height: 41 }],
    ["fractional edges", { x: 20.4, y: 30.6, width: 40.3, height: 20.2 }],
  ])("leaves no original pixel: %s", (_name, rect) => {
    const { area, at } = pixelated(noise(200, 150), rect, 24);
    for (let y = area.top; y < area.bottom; y++) {
      for (let x = area.left; x < area.right; x++) {
        const [red, green, blue, alpha] = at(x, y);
        expect([red > 0 && red < 255, green === red, blue === red, alpha]).toEqual([
          true,
          true,
          true,
          255,
        ]);
      }
    }
  });

  it("replaces every pixel that is partly inside the rectangle", () => {
    const { area } = pixelated(noise(200, 150), { x: 20.4, y: 30.6, width: 40.3, height: 20 }, 24);
    expect(area).toEqual({ left: 20, top: 30, right: 61, bottom: 51 });
  });

  // A leftover column of one pixel would be averaged over one block height only.
  it("spreads the remainder instead of adding a narrower block", () => {
    const { at } = pixelated(gradient(200, 150), { x: 0, y: 0, width: 121, height: 73 }, 24);
    const columns = runs(Array.from({ length: 121 }, (_, x) => at(x, 0).join()));
    const rows = runs(Array.from({ length: 73 }, (_, y) => at(0, y).join()));
    expect(columns).toHaveLength(5);
    expect(rows).toHaveLength(3);
    expect(Math.min(...columns, ...rows)).toBeGreaterThanOrEqual(24);
  });

  it("does not go below the minimum block, whatever is stored", () => {
    for (const stored of [0.001, 1, 5, PIXELATE_BLOCK_MIN - 1]) {
      const { at } = pixelated(gradient(200, 150), { x: 0, y: 0, width: 160, height: 32 }, stored);
      const columns = runs(Array.from({ length: 160 }, (_, x) => at(x, 0).join()));
      expect(Math.min(...columns)).toBe(PIXELATE_BLOCK_MIN);
    }
    expect(PIXELATE_BLOCK_MIN).toBe(16);
  });

  it("averages over a whole block where the rectangle is smaller than one", () => {
    const image = noise(200, 150);
    const { plan, at } = pixelated(image, { x: 50, y: 60, width: 4, height: 6 }, 24);
    expect(plan.source).toEqual({ left: 40, top: 51, right: 64, bottom: 75 });
    let sum = 0;
    for (let y = 51; y < 75; y++)
      for (let x = 40; x < 64; x++) sum += image.data[(y * 200 + x) * 4];
    expect(Math.abs(at(50, 60)[0] - sum / 576)).toBeLessThanOrEqual(0.5);
    // At an edge the sampled block moves inward and does not get smaller.
    expect(pixelatePlan({ x: 198, y: 0, width: 2, height: 2 }, 24, image)?.source).toEqual({
      left: 176,
      top: 0,
      right: 200,
      bottom: 24,
    });
  });

  // Fully erased pixels hold black; counted as color they would tint the block.
  it("averages color by opacity and keeps the mean opacity", () => {
    const image = noise(32, 32);
    for (let i = 0; i < image.data.length; i += 4) {
      image.data.set(i % 8 ? [0, 0, 0, 0] : [200, 100, 50, 255], i);
    }
    const { at } = pixelated(image, { x: 0, y: 0, width: 32, height: 32 }, 32);
    expect(at(5, 5)).toEqual([200, 100, 50, 128]);
  });

  it("does nothing for a rectangle outside the image", () => {
    const image = { width: 200, height: 150 };
    expect(pixelatePlan({ x: 200, y: 10, width: 20, height: 20 }, 24, image)).toBeNull();
    expect(pixelatePlan({ x: -30, y: 10, width: 20, height: 20 }, 24, image)).toBeNull();
  });
});
