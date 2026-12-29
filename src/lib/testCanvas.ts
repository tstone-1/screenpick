// jsdom has no canvas. This small one keeps RGBA bytes, and its "PNG" is those
// bytes, so a test can look at the pixels of an export. It never smooths, so a
// pixel of the original stays recognisable after any step.
export type Pixels = { width: number; height: number; data: Uint8ClampedArray };

// Black and white noise: an average over a few pixels is neither.
export function noise(width: number, height: number, seed = 1): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 48271) % 2147483647;
    data.fill(seed % 2 ? 255 : 0, i, i + 3);
    data[i + 3] = 255;
  }
  return { width, height, data };
}

// What loadImage gives for these pixels.
export const asImage = (pixels: Pixels) =>
  ({
    ...pixels,
    naturalWidth: pixels.width,
    naturalHeight: pixels.height,
  }) as unknown as HTMLImageElement;

// Every text is this "F" in gray, which looks different when it is mirrored or
// turned.
export const GLYPH = ["###", "#..", "##.", "#..", "#.."];
export const GLYPH_COLOR = 128;

const stores = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
export function canvasPixels(canvas: HTMLCanvasElement): Pixels {
  const { width, height } = canvas;
  let data = stores.get(canvas);
  if (data?.length !== width * height * 4) {
    data = new Uint8ClampedArray(width * height * 4);
    stores.set(canvas, data);
  }
  return { width, height, data };
}

const pngs = new WeakMap<ArrayBufferLike, Pixels>();
// The picture in bytes that came out of toBlob.
export function decoded(bytes: Uint8Array): Pixels {
  const pixels = pngs.get(bytes.buffer);
  if (!pixels) throw new Error("These bytes did not come from the test canvas.");
  return pixels;
}

function context(canvas: HTMLCanvasElement) {
  let [a, b, c, d, e, f] = [1, 0, 0, 1, 0, 0];
  const put = (from: Pixels, source: number[], target: number[]) => {
    const to = canvasPixels(canvas);
    const [sx, sy, sw, sh] = source;
    const [x, y, w, h] = target;
    for (let row = 0; row < h; row++)
      for (let column = 0; column < w; column++) {
        // Middles of pixels, as a real canvas does it.
        const [px, py] = [x + column + 0.5, y + row + 0.5];
        const at = Math.floor(b * px + d * py + f) * to.width + Math.floor(a * px + c * py + e);
        const fromX = sx + Math.floor(((column + 0.5) * sw) / w);
        const fromY = sy + Math.floor(((row + 0.5) * sh) / h);
        const start = (fromY * from.width + fromX) * 4;
        to.data.set(from.data.subarray(start, start + 4), at * 4);
      }
  };
  return {
    canvas,
    fillStyle: "",
    save: () => {},
    restore: () => {},
    setTransform(...matrix: number[]) {
      [a, b, c, d, e, f] = matrix;
    },
    drawImage(source: Pixels | HTMLCanvasElement, ...n: number[]) {
      const from = source instanceof HTMLCanvasElement ? canvasPixels(source) : source;
      const all = [0, 0, from.width, from.height];
      if (n.length === 8) put(from, n.slice(0, 4), n.slice(4));
      else if (n.length === 4) put(from, all, n);
      else put(from, all, [...n, from.width, from.height]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const [red, green, blue] = (this.fillStyle.match(/\d+/g) ?? []).map(Number);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) data.set([red, green, blue, 255], i);
      put({ width: w, height: h, data }, [0, 0, w, h], [x, y, w, h]);
    },
    font: "",
    beginPath: () => {},
    arc: () => {},
    fill: () => {},
    measureText: (text: string) => ({
      width: text.length * 6,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: text.length * 6,
      actualBoundingBoxAscent: 7,
      actualBoundingBoxDescent: 0,
      fontBoundingBoxAscent: 7,
      fontBoundingBoxDescent: 0,
    }),
    fillText(_text: string, x: number, y: number) {
      const data = new Uint8ClampedArray(4).fill(GLYPH_COLOR);
      GLYPH.forEach((line, row) =>
        [...line].forEach((dot, column) => {
          if (dot !== "#") return;
          const at = [Math.floor(x) + column, Math.floor(y) + row, 1, 1];
          put({ width: 1, height: 1, data }, [0, 0, 1, 1], at);
        }),
      );
    },
    getImageData(x: number, y: number, width: number, height: number) {
      const from = canvasPixels(canvas);
      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row++) {
        const start = ((y + row) * from.width + x) * 4;
        data.set(from.data.subarray(start, start + width * 4), row * width * 4);
      }
      return { width, height, data };
    },
    putImageData(p: Pixels, x: number, y: number, dx: number, dy: number, w: number, h: number) {
      put(p, [dx, dy, w, h], [x + dx, y + dy, w, h]);
    },
  };
}

export function installTestCanvas() {
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement) {
      return context(this);
    },
    toBlob(this: HTMLCanvasElement, done: (blob: unknown) => void) {
      const { width, height, data } = canvasPixels(this);
      const copy = data.slice();
      pngs.set(copy.buffer, { width, height, data: copy });
      done({ arrayBuffer: () => Promise.resolve(copy.buffer) });
    },
    toDataURL(this: HTMLCanvasElement) {
      return `data:image/png;base64,${btoa(Array.from(canvasPixels(this).data, (byte) => String.fromCharCode(byte)).join(""))}`;
    },
  });
}
