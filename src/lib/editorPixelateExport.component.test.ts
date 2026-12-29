// @vitest-environment jsdom
//
// Pixelate is used to redact. These tests run every way an image leaves the
// editor through the real renderer and look at the pixels it hands over. jsdom
// has no canvas, so a small one that keeps RGBA bytes stands in for it, and its
// "PNG" is those bytes.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";

import type { Annotation, PixelateAnnotation } from "./annotations";
import type { RecentCapture } from "./editor.svelte";

const commandsMock = vi.hoisted(() => ({
  createDocument: vi.fn(),
  replaceDocumentBase: vi.fn(),
  deleteDocument: vi.fn(),
  listDocuments: vi.fn(),
  revealInDir: vi.fn(),
}));
vi.mock("./bindings", () => ({ commands: commandsMock }));
vi.mock("./diagnosticsLog", () => ({ logWarn: vi.fn(), logError: vi.fn() }));
vi.mock("./editorCommands", () => ({
  copyPngBytesToClipboard: vi.fn(),
  loadImage: vi.fn(),
  pickDirectory: vi.fn(),
  pickPngSavePath: vi.fn(),
  saveDocument: vi.fn(),
  savePngBytes: vi.fn(),
  savePngBytesNew: vi.fn(),
  startFileDrag: vi.fn(),
  toAssetUrl: (path: string) => path,
}));

const io = vi.mocked(await import("./editorCommands"));
const { editor, EditorState } = await import("./editor.svelte");
const { default: EditorStage } = await import("./EditorStage.svelte");

const WIDTH = 120;
const HEIGHT = 90;
type Pixels = { width: number; height: number; data: Uint8ClampedArray };

// Black and white noise: a block's average is neither.
function noise(width: number, height: number, seed = 1): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 48271) % 2147483647;
    data.fill(seed % 2 ? 255 : 0, i, i + 3);
    data[i + 3] = 255;
  }
  return { width, height, data };
}

const stores = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
function store(canvas: HTMLCanvasElement): Pixels {
  const { width, height } = canvas;
  let data = stores.get(canvas);
  if (data?.length !== width * height * 4) {
    data = new Uint8ClampedArray(width * height * 4);
    stores.set(canvas, data);
  }
  return { width, height, data };
}

function context(canvas: HTMLCanvasElement) {
  const put = (
    from: Pixels,
    sx: number,
    sy: number,
    x: number,
    y: number,
    w: number,
    h: number,
  ) => {
    const to = store(canvas);
    for (let row = 0; row < h; row++)
      for (let column = 0; column < w; column++) {
        const a = ((sy + row) * from.width + sx + column) * 4;
        to.data.set(from.data.subarray(a, a + 4), ((y + row) * to.width + x + column) * 4);
      }
  };
  return {
    canvas,
    fillStyle: "",
    save: () => {},
    restore: () => {},
    drawImage(source: Pixels | HTMLCanvasElement, ...n: number[]) {
      const from = source instanceof HTMLCanvasElement ? store(source) : source;
      if (n.length === 8) put(from, n[0], n[1], n[4], n[5], n[6], n[7]);
      else put(from, 0, 0, n[0], n[1], from.width, from.height);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const [r, g, b] = (this.fillStyle.match(/\d+/g) ?? []).map(Number);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
      put({ width: w, height: h, data }, 0, 0, x, y, w, h);
    },
    getImageData(x: number, y: number, width: number, height: number) {
      const from = store(canvas);
      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row++) {
        const a = ((y + row) * from.width + x) * 4;
        data.set(from.data.subarray(a, a + width * 4), row * width * 4);
      }
      return { width, height, data };
    },
    putImageData(p: Pixels, x: number, y: number, dx: number, dy: number, w: number, h: number) {
      put(p, dx, dy, x + dx, y + dy, w, h);
    },
  };
}

beforeAll(() => {
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement) {
      return context(this);
    },
    toBlob(this: HTMLCanvasElement, done: (blob: unknown) => void) {
      const bytes = store(this).data.slice();
      done({ arrayBuffer: () => Promise.resolve(bytes.buffer) });
    },
    toDataURL(this: HTMLCanvasElement) {
      return `data:image/png;base64,${btoa(String.fromCharCode(...store(this).data))}`;
    },
  });
});

const base = noise(WIDTH, HEIGHT);
const pasted = noise(40, 40, 99);
const pixelate: PixelateAnnotation = {
  kind: "pixelate",
  id: 1,
  rect: { x: 10, y: 10, width: 70, height: 50 },
  blockSize: 16,
};

function capture(id: string): RecentCapture {
  return {
    mode: "region",
    title: id,
    path: `/${id}.png`,
    currentPath: `/${id}/current.png`,
    documentId: id,
    width: WIDTH,
    height: HEIGHT,
    assetUrl: `asset://${id}`,
  };
}

function open(annotations: Annotation[] = [pixelate], id = "shot") {
  const state = new EditorState();
  state.openCapture(capture(id));
  state.annotations = annotations;
  return state;
}

type Rect = { x: number; y: number; width: number; height: number };

// Counts the pixels of `rect` that are still black or white, and the changed
// pixels outside it. `origin` is where the picture was cut from the capture.
function survey(
  bytes: Uint8Array,
  size = { x: 0, y: 0, width: WIDTH, height: HEIGHT },
  rect: Rect = pixelate.rect,
) {
  expect(bytes.length).toBe(size.width * size.height * 4);
  let inside = 0;
  let original = 0;
  let changedOutside = 0;
  for (let y = 0; y < size.height; y++)
    for (let x = 0; x < size.width; x++) {
      const at = (y * size.width + x) * 4;
      const [ix, iy] = [x + size.x, y + size.y];
      if (ix >= rect.x && ix < rect.x + rect.width && iy >= rect.y && iy < rect.y + rect.height) {
        inside++;
        if ([0, 1, 2].some((c) => bytes[at + c] === 0 || bytes[at + c] === 255)) original++;
      } else if (bytes[at] !== base.data[(iy * WIDTH + ix) * 4]) changedOutside++;
    }
  return { inside, original, changedOutside };
}

const REDACTED = { inside: 70 * 50, original: 0, changedOutside: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  io.loadImage.mockImplementation((src) =>
    Promise.resolve((src.startsWith("data:") ? pasted : base) as unknown as HTMLImageElement),
  );
  io.copyPngBytesToClipboard.mockResolvedValue({ status: "ok", data: null });
  io.savePngBytes.mockResolvedValue({ status: "ok", data: null });
  io.savePngBytesNew.mockResolvedValue({ status: "ok", data: true });
  io.pickPngSavePath.mockResolvedValue("/out/shot.png");
  io.pickDirectory.mockResolvedValue("/out");
  io.startFileDrag.mockResolvedValue(undefined);
  commandsMock.revealInDir.mockResolvedValue({ status: "ok", data: null });
  commandsMock.replaceDocumentBase.mockImplementation((id: string) =>
    Promise.resolve({ status: "ok", data: { id, basePath: `/${id}/base.png` } }),
  );
  io.saveDocument.mockImplementation((id) =>
    Promise.resolve({
      status: "ok",
      data: { id, currentPath: `/${id}/current.png`, basePath: `/${id}/base.png`, dirty: true },
    } as Awaited<ReturnType<typeof io.saveDocument>>),
  );
});

describe("no exported image contains a pixel from under a pixelate", () => {
  it("control: without the annotation every pixel is original", async () => {
    await open([]).exportCapture();
    expect(survey(io.savePngBytes.mock.calls[0][1])).toEqual({
      inside: 3500,
      original: 3500,
      changedOutside: 0,
    });
  });

  it("export to a file", async () => {
    expect(await open().exportCapture()).toBeNull();
    expect(survey(io.savePngBytes.mock.calls[0][1])).toEqual(REDACTED);
  });

  it("batch export, for the open and a switched-away document", async () => {
    const state = open([pixelate], "first");
    state.openCapture(capture("second"));
    state.annotations = [pixelate];
    await state.exportRecentCaptures([capture("first"), capture("second")]);
    expect(io.savePngBytesNew).toHaveBeenCalledTimes(2);
    for (const [, bytes] of io.savePngBytesNew.mock.calls) expect(survey(bytes)).toEqual(REDACTED);
  });

  it("clipboard", async () => {
    expect(await open().copyToClipboard()).toBeNull();
    expect(survey(io.copyPngBytesToClipboard.mock.calls[0][0])).toEqual(REDACTED);
  });

  it("copy and cut of a region, and the section pasted back", async () => {
    const region = { x: 5, y: 30, width: 60, height: 45 };
    const state = open();
    state.activeTool = "region";
    state.regionRect = region;
    expect(await state.copyRegion(true)).toBeNull();
    const redacted = { inside: 55 * 30, original: 0, changedOutside: 0 };
    expect(survey(io.copyPngBytesToClipboard.mock.calls[0][0], region)).toEqual(redacted);
    state.pasteRegion();
    const section = state.annotations.at(-1);
    if (section?.kind !== "image" || section.dataUrl === null) throw new Error("not pasted");
    const bytes = Uint8Array.from(atob(section.dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
    expect(survey(bytes, region)).toEqual(redacted);
  });

  // These three hand over a path. The file behind it is what the save wrote.
  it.each([
    [
      "drag-out",
      (s: InstanceType<typeof EditorState>, c: RecentCapture) =>
        s.dragCaptures([c], "data:image/png;base64,AAAA", new AbortController().signal),
    ],
    ["reveal", (s: InstanceType<typeof EditorState>, c: RecentCapture) => s.revealCapture(c)],
    ["copy path", (s: InstanceType<typeof EditorState>, c: RecentCapture) => s.copyCapturePath(c)],
  ])("%s", async (_name, action) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      expect(await action(open(), capture("shot"))).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    const handed = [
      io.startFileDrag.mock.calls[0]?.[0][0],
      commandsMock.revealInDir.mock.calls[0]?.[0],
      writeText.mock.calls[0]?.[0],
    ].filter(Boolean);
    expect(handed).toEqual(["/shot/current.png"]);
    const bytes = io.saveDocument.mock.lastCall!.find((arg) => arg instanceof Uint8Array);
    expect(survey(bytes as unknown as Uint8Array)).toEqual(REDACTED);
  });
});

describe("pixelate among other annotations, as exported", () => {
  const exported = async (annotations: Annotation[]) => {
    await open(annotations).exportCapture();
    return io.savePngBytes.mock.calls[0][1];
  };
  const colorAt = (bytes: Uint8Array, x: number, y: number) => [
    ...bytes.subarray((y * WIDTH + x) * 4).subarray(0, 3),
  ];
  const solid: Annotation = {
    kind: "highlight",
    id: 2,
    rect: { x: 20, y: 20, width: 30, height: 20 },
    color: "#0a64c8",
    opacity: 1,
  };
  const paste: Annotation = {
    kind: "image",
    id: 3,
    rect: { x: 20, y: 20, width: 40, height: 40 },
    dataUrl: "data:image/png;base64,AAAA",
  };

  // As with blur: marks lie above it in both orders.
  it.each([[[pixelate, solid]], [[solid, pixelate]]])("keeps marks above it", async (layer) => {
    const bytes = await exported(layer);
    expect(colorAt(bytes, 30, 30)).toEqual([10, 100, 200]);
  });

  it("covers a section pasted before it", async () => {
    expect(survey(await exported([paste, pixelate]))).toEqual(REDACTED);
  });

  it("does not reach a section pasted after it", async () => {
    const bytes = await exported([pixelate, paste]);
    expect(survey(bytes, undefined, paste.rect)).toMatchObject({ inside: 1600, original: 1600 });
  });

  // The later one reads the result of the earlier one.
  it("a blur added later smooths the blocks, one added earlier does not", async () => {
    const blur: Annotation = { kind: "blur", id: 4, radius: 8, rect: pixelate.rect };
    const distinct = (bytes: Uint8Array) => {
      const colors = new Set<string>();
      for (let x = 10; x < 80; x++) colors.add(colorAt(bytes, x, 30).join());
      return colors.size;
    };
    expect(distinct(await exported([blur, pixelate]))).toBeLessThanOrEqual(4);
    io.savePngBytes.mockClear();
    const smoothed = await exported([pixelate, blur]);
    expect(distinct(smoothed)).toBeGreaterThan(4);
    expect(survey(smoothed)).toEqual(REDACTED);
  });
});

describe("the stage shows the exported blocks", () => {
  const tile = () => document.querySelector<HTMLCanvasElement>(".pixelate-tile canvas");
  const pen = (id: number): Annotation => ({
    kind: "pen",
    id,
    points: [
      { x: 1, y: 1 },
      { x: 90, y: 80 },
    ],
    color: "#000000",
    width: 4,
  });

  it("tile equals export, blur until it is ready, no redraw for marks above it", async () => {
    try {
      editor.openCapture(capture("stage"));
      editor.annotations = [pixelate];
      const { container } = render(EditorStage);
      const area = container.querySelector<HTMLElement>(".pixelate-rect")!;
      expect(tile()).toBeNull();
      expect(area.getAttribute("style")).toContain("backdrop-filter: blur(16px)");
      await vi.waitFor(() => expect(tile()).not.toBeNull());

      await editor.exportCapture();
      const bytes = io.savePngBytes.mock.calls[0][1];
      const { data } = store(tile()!);
      expect(data.length).toBe(70 * 50 * 4);
      let different = 0;
      for (let y = 0; y < 50; y++)
        for (let x = 0; x < 70 * 4; x++)
          if (data[y * 280 + x] !== bytes[((y + 10) * WIDTH + 10) * 4 + x]) different++;
      expect(different).toBe(0);

      const shown = tile();
      editor.annotations = [...editor.annotations, pen(2)];
      await new Promise((done) => setTimeout(done, 20));
      expect(tile()).toBe(shown);
      // A larger block is another picture.
      editor.annotations = editor.annotations.map((a) =>
        a.kind === "pixelate" ? { ...a, blockSize: 40 } : a,
      );
      await vi.waitFor(() => expect(tile()).not.toBe(shown));
      const { data: larger } = store(tile()!);
      expect(new Set(Array.from({ length: 70 }, (_, x) => larger[x * 4])).size).toBe(1);

      // Another document must not show this one's blocks, not even while its
      // own image is still loading.
      io.loadImage.mockReturnValue(new Promise(() => {}));
      editor.openCapture(capture("other"));
      editor.annotations = [pixelate];
      await tick();
      expect(container.querySelector(".pixelate-rect")).not.toBeNull();
      expect(tile()).toBeNull();
    } finally {
      cleanup();
    }
  });
});
