// The smallest radius, in image pixels. Resizing an image does not go below it.
export const BLUR_RADIUS_MIN = 4;

// Three separable box passes approximate the Gaussian used by CSS blur().
// The sliding sum makes each pass linear in the pixel count at every radius.
function blurLines(
  source: Uint8ClampedArray,
  dest: Uint8ClampedArray,
  lines: number,
  length: number,
  lineStride: number,
  step: number,
  radius: number,
) {
  const diameter = 2 * radius + 1;
  for (let line = 0; line < lines; line++) {
    for (let channel = 0; channel < 4; channel++) {
      const first = line * lineStride + channel;
      const last = first + (length - 1) * step;
      let sum = source[first] * (radius + 1) + source[last] * Math.max(0, radius - length + 1);
      for (let x = 1; x <= Math.min(radius, length - 1); x++) sum += source[first + x * step];
      for (let x = 0; x < length; x++) {
        dest[first + x * step] = sum / diameter;
        sum +=
          source[Math.min(last, first + (x + radius + 1) * step)] -
          source[Math.max(first, first + (x - radius) * step)];
      }
    }
  }
}

export function blurPixels(image: ImageData, radius: number) {
  const { data, width, height } = image;
  // Up, so that a resized radius does not blur less than it says.
  const r = Math.min(Math.max(1, Math.ceil(radius - 1e-6)), Math.max(width, height));
  const scratch = new Uint8ClampedArray(data.length);
  // Weight partially transparent samples by their opacity during averaging.
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 255) continue;
    const alpha = data[i + 3] / 255;
    for (let c = 0; c < 3; c++) data[i + c] *= alpha;
  }
  for (let pass = 0; pass < 3; pass++) {
    blurLines(data, scratch, height, width, width * 4, 4, r);
    blurLines(scratch, data, width, height, 4, width * 4, r);
  }
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3] || data[i + 3] === 255) continue;
    const scale = 255 / data[i + 3];
    for (let c = 0; c < 3; c++) data[i + c] *= scale;
  }
}
