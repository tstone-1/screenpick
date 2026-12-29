// The fixed proportions of a crop. Points and frames come from the pointer in
// whole pixels. The frames from here have whole pixels too and lie inside the
// image, because the crop rounds position and size on their own.
import type { CropRect, Point } from "./annotations";

export const CROP_PRESETS = ["free", "1:1", "4:3", "16:9", "screen"] as const;
export type CropPreset = (typeof CROP_PRESETS)[number];

const FIXED = { "1:1": 1, "4:3": 4 / 3, "16:9": 16 / 9 };

type Size = { width: number; height: number };

// Width through height, or null for a free crop. The screen is the display the
// window is on, read when it is needed: the window can move to another one.
// Without a usable size it counts as 16:9.
export function cropRatio(
  preset: CropPreset,
  screen: Partial<Size> | undefined = globalThis.screen,
): number | null {
  if (preset === "free") return null;
  if (preset !== "screen") return FIXED[preset];
  const ratio = (screen?.width ?? 0) / (screen?.height ?? 0);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : FIXED["16:9"];
}

// Rounding down with room for 99.99999999999999.
const whole = (value: number) => Math.floor(value + 1e-6);

// The largest size of this ratio inside `limit`.
function sizeInside(limit: Size, ratio: number): Size {
  const width = whole(Math.min(limit.width, limit.height * ratio));
  return { width, height: Math.min(Math.round(width / ratio), limit.height) };
}

// The frame of a drag. It grows from `start` towards the pointer, follows the
// side the pointer is further along, and stops where one of its sides reaches
// the edge of the image.
export function ratioRect(start: Point, end: Point, image: Size, ratio: number): CropRect {
  const [dx, dy] = [end.x - start.x, end.y - start.y];
  // A drag straight along one side has no direction on the other one; then the
  // frame goes right and down, unless it starts at that edge.
  const left = dx < 0 || (dx === 0 && start.x >= image.width);
  const up = dy < 0 || (dy === 0 && start.y >= image.height);
  const wanted = Math.max(Math.abs(dx), Math.abs(dy) * ratio);
  const { width, height } = sizeInside(
    {
      width: Math.min(wanted, left ? start.x : image.width - start.x),
      height: up ? start.y : image.height - start.y,
    },
    ratio,
  );
  return { x: left ? start.x - width : start.x, y: up ? start.y - height : start.y, width, height };
}

// The largest frame of this ratio inside `rect`, in its middle. A frame that has
// the ratio already, as far as whole pixels allow, stays as it is.
export function fitRatio(rect: CropRect, ratio: number): CropRect {
  if (Math.abs(rect.height - rect.width / ratio) <= 0.5) return rect;
  const { width, height } = sizeInside(rect, ratio);
  return {
    x: rect.x + Math.floor((rect.width - width) / 2),
    y: rect.y + Math.floor((rect.height - height) / 2),
    width,
    height,
  };
}
