import { describe, expect, it } from "vitest";

import type { CropRect } from "./annotations";
import { cropRatio, fitRatio, ratioRect } from "./cropPresets";

const IMAGE = { width: 401, height: 307 };
const RATIOS = [1, 4 / 3, 16 / 9, 9 / 16, 21 / 9];

function expectFrame(rect: CropRect, ratio: number, limit = { x: 0, y: 0, ...IMAGE }) {
  for (const side of [rect.x, rect.y, rect.width, rect.height])
    if (!Number.isInteger(side)) throw new Error(`fraction in ${JSON.stringify(rect)}`);
  const inside =
    rect.x >= limit.x &&
    rect.y >= limit.y &&
    rect.x + rect.width <= limit.x + limit.width &&
    rect.y + rect.height <= limit.y + limit.height;
  // One pixel of rounding, on whichever side is the longer one.
  const off = Math.abs(rect.height - rect.width / ratio) / Math.max(1, 1 / ratio);
  if (!inside || off > 1)
    throw new Error(`${JSON.stringify(rect)} for ${ratio}: inside ${inside}, off by ${off}`);
}

describe("the ratio of a preset", () => {
  it("is none for a free crop", () => expect(cropRatio("free")).toBeNull());
  it.each([
    ["1:1", 1],
    ["4:3", 4 / 3],
    ["16:9", 16 / 9],
  ] as const)("%s", (preset, ratio) => expect(cropRatio(preset)).toBe(ratio));

  it("of the screen comes from the display, 16:9 without one", () => {
    expect(cropRatio("screen", { width: 3440, height: 1440 })).toBe(3440 / 1440);
    expect(cropRatio("screen", { width: 1080, height: 1920 })).toBe(1080 / 1920);
    for (const screen of [undefined, {}, { width: 0, height: 0 }, { width: 100, height: 0 }])
      expect(cropRatio("screen", screen)).toBe(16 / 9);
  });
});

describe("the frame of a drag", () => {
  const drag = (from: number[], to: number[], ratio: number) =>
    ratioRect({ x: from[0], y: from[1] }, { x: to[0], y: to[1] }, IMAGE, ratio);

  it.each([
    ["down right", [260, 160], { x: 200, y: 150, width: 60, height: 45 }],
    ["down left", [140, 160], { x: 140, y: 150, width: 60, height: 45 }],
    ["up right", [260, 140], { x: 200, y: 105, width: 60, height: 45 }],
    ["up left", [140, 140], { x: 140, y: 105, width: 60, height: 45 }],
    ["mostly down", [210, 195], { x: 200, y: 150, width: 60, height: 45 }],
    ["straight right", [260, 150], { x: 200, y: 150, width: 60, height: 45 }],
    ["straight up", [200, 105], { x: 200, y: 105, width: 60, height: 45 }],
  ])("%s", (_name, to, rect) => {
    expect(drag([200, 150], to, 4 / 3)).toEqual(rect);
  });

  it.each([
    ["the right edge", [381, 100], [401, 300], { x: 381, y: 100, width: 20, height: 20 }],
    ["the bottom edge", [100, 297], [400, 307], { x: 100, y: 297, width: 10, height: 10 }],
    ["the left edge", [15, 200], [0, 0], { x: 0, y: 185, width: 15, height: 15 }],
    ["the top edge", [300, 12], [0, 0], { x: 288, y: 0, width: 12, height: 12 }],
  ])("stops at %s", (_name, from, to, rect) => {
    expect(drag(from, to, 1)).toEqual(rect);
  });

  it("along an edge goes to the side with room", () => {
    expect(drag([100, 307], [140, 307], 1)).toEqual({ x: 100, y: 267, width: 40, height: 40 });
    expect(drag([401, 100], [401, 140], 1)).toEqual({ x: 361, y: 100, width: 40, height: 40 });
  });

  it("has the ratio, whole pixels and stays inside, from and to everywhere", () => {
    const at = (limit: number) => [
      0,
      1,
      2,
      Math.round(limit / 3),
      Math.round(limit / 2),
      limit - 1,
      limit,
    ];
    let frames = 0;
    for (const ratio of RATIOS)
      for (const x of at(IMAGE.width))
        for (const y of at(IMAGE.height))
          for (const toX of at(IMAGE.width))
            for (const toY of at(IMAGE.height)) {
              expectFrame(drag([x, y], [toX, toY], ratio), ratio);
              frames++;
            }
    expect(frames).toBe(5 * 7 ** 4);
  });
});

describe("fitting a frame", () => {
  it("keeps the middle and never grows", () => {
    expect(fitRatio({ x: 10, y: 20, width: 200, height: 100 }, 1)).toEqual({
      x: 60,
      y: 20,
      width: 100,
      height: 100,
    });
    for (const ratio of RATIOS)
      for (let i = 0; i < 400; i++) {
        const rect = { x: i, y: 2 * i, width: 2 + i, height: 2 + ((i * 37) % 149) };
        expectFrame(fitRatio(rect, ratio), ratio, rect);
      }
  });

  it("does not shrink a frame that fits already", () => {
    for (const ratio of RATIOS)
      for (let width = 20; width < 300; width++) {
        const rect = { x: 3, y: 4, width, height: Math.round(width / ratio) };
        expect(fitRatio(rect, ratio)).toEqual(rect);
      }
  });
});
