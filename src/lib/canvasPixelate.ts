import type { CropRect } from "./annotations";

// The smallest block, in image pixels. It is a floor for the drawing and not
// only for the slider: a stored value below it, a rectangle smaller than one
// block and the display scale do not lower it. 16 px covers the height of a
// lowercase letter of body text on a capture taken at 200%.
export const PIXELATE_BLOCK_MIN = 16;

type Area = { left: number; top: number; right: number; bottom: number };

export type PixelatePlan = {
  // The whole pixels that are replaced, clipped to the image.
  area: Area;
  // What the averages are taken from: `area`, widened to one block on an axis
  // where the area is smaller than that.
  source: Area;
  block: number;
};

function widened(from: number, to: number, block: number, limit: number): [number, number] {
  const size = Math.max(to - from, Math.min(block, limit));
  const start = Math.min(limit - size, Math.max(0, Math.round((from + to - size) / 2)));
  return [start, start + size];
}

export function pixelatePlan(
  rect: CropRect,
  blockSize: number,
  image: { width: number; height: number },
): PixelatePlan | null {
  // Outward: a pixel that is only partly inside the rectangle is replaced too.
  const area = {
    left: Math.max(0, Math.floor(rect.x)),
    top: Math.max(0, Math.floor(rect.y)),
    right: Math.min(image.width, Math.ceil(rect.x + rect.width)),
    bottom: Math.min(image.height, Math.ceil(rect.y + rect.height)),
  };
  if (area.right <= area.left || area.bottom <= area.top) return null;
  const block = Math.max(PIXELATE_BLOCK_MIN, Math.round(blockSize));
  const [left, right] = widened(area.left, area.right, block, image.width);
  const [top, bottom] = widened(area.top, area.bottom, block, image.height);
  return { area, source: { left, top, right, bottom }, block };
}

// Cell edges with no cell narrower than the block. The remainder is spread over
// the cells: a leftover strip of one or two pixels would be averaged over so few
// pixels that it shows them.
function cellEdges(from: number, to: number, block: number): number[] {
  const count = Math.max(1, Math.floor((to - from) / block));
  return Array.from({ length: count + 1 }, (_, i) => Math.round(from + (i * (to - from)) / count));
}

// Replaces the plan's area by the average color of each block. `image` holds the
// pixels of `plan.source`. Changing it in place is safe: a cell averages pixels
// outside its own area only on an axis that has a single cell.
export function pixelatePixels(image: ImageData, plan: PixelatePlan) {
  const { data, width } = image;
  const { area, source, block } = plan;
  const xs = cellEdges(area.left - source.left, area.right - source.left, block);
  const ys = cellEdges(area.top - source.top, area.bottom - source.top, block);
  const single = { x: xs.length === 2, y: ys.length === 2 };
  for (let row = 1; row < ys.length; row++) {
    for (let column = 1; column < xs.length; column++) {
      const fromX = single.x ? 0 : xs[column - 1];
      const toX = single.x ? width : xs[column];
      const fromY = single.y ? 0 : ys[row - 1];
      const toY = single.y ? image.height : ys[row];
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let y = fromY; y < toY; y++) {
        for (let i = (y * width + fromX) * 4, end = (y * width + toX) * 4; i < end; i += 4) {
          // Weighted by opacity, so erased pixels do not darken the block.
          const a = data[i + 3];
          red += data[i] * a;
          green += data[i + 1] * a;
          blue += data[i + 2] * a;
          alpha += a;
        }
      }
      const color = alpha === 0 ? [0, 0, 0] : [red / alpha, green / alpha, blue / alpha];
      const opacity = alpha / ((toX - fromX) * (toY - fromY));
      const first = (ys[row - 1] * width + xs[column - 1]) * 4;
      const rowEnd = first + (xs[column] - xs[column - 1]) * 4;
      for (let i = first; i < rowEnd; i += 4) {
        data[i] = color[0];
        data[i + 1] = color[1];
        data[i + 2] = color[2];
        data[i + 3] = opacity;
      }
      for (let y = 1; y < ys[row] - ys[row - 1]; y++) {
        data.copyWithin(first + y * width * 4, first, rowEnd);
      }
    }
  }
}
