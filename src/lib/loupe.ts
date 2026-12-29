// Sizes and position of the loupe in the region overlay. All results are CSS
// pixels that fall on whole pixels of the screen, so that the enlarged pixels come
// out sharp and equally large at every display scaling.

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

// Screen pixels for each pixel of the picture.
const LOUPE_ZOOM = 8;
// From the pointer to the loupe: clear of the crosshair, whose arms are shorter.
const POINTER_GAP = 24;
// Room for the line around the loupe at the edge of the display.
const EDGE = 4;

// The number of pixels to each side of the middle one. It grows with the scaling,
// so that the loupe looks the same size (about 136) on every display.
export function loupeRadius(scale: number): number {
  return Math.min(32, Math.max(8, Math.round(LOUPE_ZOOM * scale)));
}

// The side of one enlarged pixel.
export function loupeCell(scale: number): number {
  return LOUPE_ZOOM / scale;
}

// Where the box goes: below and to the right of the pointer, on the other side
// where there is no room. The point being selected is never under it, unless the
// overlay is smaller than two boxes.
export function loupePosition(pointer: Point, box: Size, viewport: Size, scale: number): Point {
  const place = (at: number, length: number, room: number) => {
    const after = at + POINTER_GAP;
    const before = at - POINTER_GAP - length;
    const last = room - EDGE - length;
    const start = after <= last ? after : before;
    const inside = Math.max(EDGE, Math.min(start, last));
    return Math.floor(inside * scale) / scale;
  };
  return {
    x: place(pointer.x, box.width, viewport.width),
    y: place(pointer.y, box.height, viewport.height),
  };
}
