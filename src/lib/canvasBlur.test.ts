import { describe, expect, it } from "vitest";

import { blurPixels } from "./canvasBlur";

type Gray = (x: number, y: number) => number;

function image(width: number, height: number, gray: Gray, alpha: Gray = () => 255): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      data[at + 3] = alpha(x, y);
      // A canvas keeps no color for an erased pixel.
      if (data[at + 3]) data.fill(gray(x, y), at, at + 3);
    }
  return { data, width, height } as ImageData;
}

const at = (picture: ImageData, x: number, y: number) => picture.data[(y * picture.width + x) * 4];

// The lowest and the highest gray in a picture.
function span(picture: ImageData): [number, number] {
  const grays = picture.data.filter((_, i) => i % 4 === 0);
  return [Math.min(...grays), Math.max(...grays)];
}

describe("blurPixels", () => {
  // Weight of one pixel in the result for another: a single white pixel on
  // black, read back. A strong weight is what makes an original recognisable.
  const strongest = (x: number, y: number, size = 40, radius = 4) => {
    const picture = image(size, size, (px, py) => (px === x && py === y ? 255 : 0));
    blurPixels(picture, radius);
    return span(picture)[1];
  };

  it("gives no pixel at a border or in a corner more weight than three full windows allow", () => {
    // 255 / 9 per axis is one full window; without them a corner pixel had 25.
    const middle = strongest(20, 20);
    expect(middle).toBeGreaterThan(0);
    for (const [x, y] of [
      [0, 20],
      [39, 20],
      [20, 0],
      [20, 39],
      [0, 0],
      [39, 0],
      [0, 39],
      [39, 39],
    ])
      expect(strongest(x, y)).toBeLessThanOrEqual(5);
  });

  it("hides stripes at the border as well as in the middle", () => {
    for (const gray of [
      (x: number) => (x % 8 < 4 ? 0 : 255),
      (_: number, y: number) => (y % 8 < 4 ? 0 : 255),
    ]) {
      const picture = image(80, 80, gray);
      blurPixels(picture, 4);
      const [low, high] = span(picture);
      expect(low).toBeGreaterThan(110);
      expect(high).toBeLessThan(145);
    }
  });

  it("averages all of an image that is smaller than the window", () => {
    const picture = image(5, 3, (x) => (x === 0 ? 255 : 0));
    blurPixels(picture, 32);
    expect(span(picture)).toEqual([51, 51]);
  });

  it("keeps an opaque picture opaque and a uniform one uniform", () => {
    const picture = image(30, 20, () => 90);
    blurPixels(picture, 6);
    expect(span(picture)).toEqual([90, 90]);
    expect(picture.data.filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
  });

  it("keeps an edge in the middle a smooth ramp around its place", () => {
    const picture = image(80, 40, (x) => (x < 40 ? 0 : 255));
    blurPixels(picture, 4);
    expect(at(picture, 20, 20)).toBe(0);
    expect(at(picture, 60, 20)).toBe(255);
    for (let x = 30; x < 49; x++)
      expect(at(picture, x + 1, 20)).toBeGreaterThanOrEqual(at(picture, x, 20));
    expect(at(picture, 39, 20) + at(picture, 40, 20)).toBeGreaterThan(250);
    expect(at(picture, 39, 20) + at(picture, 40, 20)).toBeLessThan(260);
  });

  describe("around erased pixels", () => {
    const hole: Gray = (x) => (x >= 30 && x < 50 ? 0 : 255);

    it("shows no color of its own beside or inside them", () => {
      const picture = image(80, 80, (x) => (x % 8 < 4 ? 0 : 255), hole);
      blurPixels(picture, 4);
      const [low, high] = span(picture);
      expect(low).toBeGreaterThan(90);
      expect(high).toBeLessThan(165);
    });

    // The color of a lone pixel would otherwise be the only one to average.
    it("does not repeat the color of a single pixel left among them", () => {
      const lone: Gray = (x, y) => (x === 40 && y === 40 ? 255 : 0);
      const picture = image(
        80,
        80,
        (x, y) => (lone(x, y) ? 0 : 200),
        (x, y) => Math.max(hole(x, y), lone(x, y)),
      );
      blurPixels(picture, 4);
      expect(at(picture, 40, 40)).toBeGreaterThan(190);
      expect(picture.data[(40 * 80 + 40) * 4 + 3]).toBeLessThan(20);
    });

    it("blurs the transparency and leaves a fully erased picture alone", () => {
      const picture = image(80, 10, () => 10, hole);
      blurPixels(picture, 3);
      const alpha = (x: number) => picture.data[(5 * 80 + x) * 4 + 3];
      expect([alpha(10), alpha(40), alpha(70)]).toEqual([255, 0, 255]);
      expect(alpha(30)).toBeGreaterThan(90);
      expect(alpha(30)).toBeLessThan(165);
      const empty = image(
        4,
        4,
        () => 77,
        () => 0,
      );
      blurPixels(empty, 4);
      expect(empty.data.filter((_, i) => i % 4 === 3).every((a) => a === 0)).toBe(true);
    });
  });
});
