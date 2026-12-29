// The smallest radius, in image pixels. Resizing an image does not go below it.
export const BLUR_RADIUS_MIN = 4;

// Three separable box passes approximate a Gaussian of this radius. The sliding
// sum makes each pass linear in the pixel count at every radius.
//
// At an edge the window is moved back inside, not cut off: every result is the
// average of a whole window. A shorter one, or one filled up with the edge pixel,
// gives the outermost pixels most of the weight and leaves them recognisable.
function blurLines(
  source: Uint8ClampedArray,
  dest: Uint8ClampedArray,
  lines: number,
  length: number,
  lineStride: number,
  step: number,
  radius: number,
) {
  const size = Math.min(2 * radius + 1, length);
  for (let line = 0; line < lines; line++) {
    for (let channel = 0; channel < 4; channel++) {
      const first = line * lineStride + channel;
      let sum = 0;
      for (let x = 0; x < size; x++) sum += source[first + x * step];
      let start = 0;
      for (let x = 0; x < length; x++) {
        if (x > radius && start + size < length) {
          sum += source[first + (start + size) * step] - source[first + start * step];
          start++;
        }
        dest[first + x * step] = sum / size;
      }
    }
  }
}

export function blurPixels(image: ImageData, radius: number) {
  const { data, width, height } = image;
  // Up, so that a resized radius does not blur less than it says.
  const r = Math.max(1, Math.ceil(radius - 1e-6));
  fillTransparent(data);
  const scratch = new Uint8ClampedArray(data.length);
  for (let pass = 0; pass < 3; pass++) {
    blurLines(data, scratch, height, width, width * 4, 4, r);
    blurLines(scratch, data, width, height, 4, width * 4, r);
  }
}

// Gives erased pixels the average color of the others, as far as they are
// transparent. Leaving them out of the average instead would make the color next
// to an erased area that of the few pixels left there.
function fillTransparent(data: Uint8ClampedArray) {
  const mean = [0, 0, 0];
  let weight = 0;
  let holes = false;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    holes ||= alpha < 255;
    weight += alpha;
    for (let c = 0; c < 3; c++) mean[c] += data[i + c] * alpha;
  }
  if (!holes || weight === 0) return;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] / 255;
    if (alpha === 1) continue;
    for (let c = 0; c < 3; c++)
      data[i + c] = data[i + c] * alpha + (mean[c] / weight) * (1 - alpha);
  }
}
