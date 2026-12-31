// @vitest-environment jsdom
//
// Pixelate, and often blur, is used to redact. These tests run every way an image leaves the
// editor through the real renderer and look at the pixels it hands over
// (testCanvas.ts stands in for the canvas).
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";

import type { Annotation, BlurAnnotation, PixelateAnnotation } from "./annotations";
import type { RecentCapture } from "./editor.svelte";
import type { ImageTransform } from "./imageTransform";
import { asImage, canvasPixels, decoded, installTestCanvas, noise } from "./testCanvas";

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
  importImage: vi.fn(),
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
beforeAll(installTestCanvas);

const base = noise(WIDTH, HEIGHT);
const pasted = noise(40, 40, 99);
const imported = new Map<string, typeof base>();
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
  picture = base,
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
      } else if (bytes[at] !== picture.data[(iy * picture.width + ix) * 4]) changedOutside++;
    }
  return { inside, original, changedOutside };
}

const REDACTED = { inside: 70 * 50, original: 0, changedOutside: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  io.loadImage.mockImplementation((src) =>
    Promise.resolve(asImage(src.startsWith("data:") ? pasted : (imported.get(src) ?? base))),
  );
  imported.clear();
  io.importImage.mockImplementation((bytes) => {
    const path = `/cache/${imported.size}.png`;
    const picture = decoded(bytes);
    imported.set(path, picture);
    const { width, height } = picture;
    return Promise.resolve({
      status: "ok",
      data: { mode: "import", title: "Imported image", path, width, height },
    });
  });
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

  it("sends the same redacted pixels to the external editor", async () => {
    expect(await open().exportCapture(true)).toBeNull();
    expect(io.savePngBytes).toHaveBeenCalledWith("/out/shot.png", expect.any(Uint8Array), true);
    expect(survey(io.savePngBytes.mock.calls[0][1])).toEqual(REDACTED);
  });

  it("does not launch the editor when the save dialog is cancelled", async () => {
    io.pickPngSavePath.mockResolvedValueOnce(null);
    expect(await open().exportCapture(true)).toBeNull();
    expect(io.savePngBytes).not.toHaveBeenCalled();
  });

  it("export to a file", async () => {
    expect(await open().exportCapture()).toBeNull();
    expect(io.savePngBytes).toHaveBeenCalledWith("/out/shot.png", expect.any(Uint8Array), false);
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

  it("the picture the text is read from, all of it and a selection", async () => {
    const picture = async (state: InstanceType<typeof EditorState>) => {
      const answer = await state.exportedPicture();
      if (typeof answer === "string") throw new Error(answer);
      return answer.bytes;
    };
    const state = open();
    expect(survey(await picture(state))).toEqual(REDACTED);
    const region = { x: 5, y: 30, width: 60, height: 45 };
    state.regionRect = region;
    // Left over from the region tool, which is not in use.
    expect(survey(await picture(state))).toEqual(REDACTED);
    state.activeTool = "region";
    expect(survey(await picture(state), region)).toEqual({
      inside: 55 * 30,
      original: 0,
      changedOutside: 0,
    });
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

// The covered area written out by hand, not taken from the code under test.
const turned: [string, ImageTransform[], Rect][] = [
  ["rotate right", [{ kind: "rotate-right" }], { x: 30, y: 10, width: 50, height: 70 }],
  ["rotate left", [{ kind: "rotate-left" }], { x: 10, y: 40, width: 50, height: 70 }],
  ["flip horizontally", [{ kind: "flip-horizontal" }], { x: 40, y: 10, width: 70, height: 50 }],
  ["flip vertically", [{ kind: "flip-vertical" }], { x: 10, y: 30, width: 70, height: 50 }],
];
const resized: typeof turned = [
  // 4.17 to 33.33 by 4.44 to 26.67, every touched pixel included.
  [
    "a smaller size",
    [{ kind: "resize", width: 50, height: 40 }],
    { x: 4, y: 4, width: 30, height: 23 },
  ],
  [
    "a larger size",
    [{ kind: "resize", width: 300, height: 225 }],
    { x: 25, y: 25, width: 175, height: 125 },
  ],
  [
    "one side stretched",
    [{ kind: "resize", width: 240, height: 90 }],
    { x: 20, y: 10, width: 140, height: 50 },
  ],
  [
    "smaller, then back",
    [
      { kind: "resize", width: 50, height: 40 },
      { kind: "resize", width: WIDTH, height: HEIGHT },
    ],
    pixelate.rect,
  ],
  [
    "a turn, then a smaller size",
    [{ kind: "rotate-right" }, { kind: "resize", width: 45, height: 60 }],
    { x: 15, y: 5, width: 25, height: 35 },
  ],
];

// Stripes four pixels wide, the width of a letter's stem. At radius 4 the middle
// of a blur is gray, and so its border has to be.
describe("a blur that touches the border of the image or an erased area", () => {
  const stripes = noise(WIDTH, HEIGHT);
  const erased = { x: 50, y: 20, width: 24, height: 40 };
  for (let i = 0; i < stripes.data.length; i += 4) {
    const [x, y] = [(i / 4) % WIDTH, Math.floor(i / 4 / WIDTH)];
    const hole =
      x >= erased.x && x < erased.x + erased.width && y >= erased.y && y < erased.y + erased.height;
    stripes.data.fill(!hole && Math.floor((x + y) / 4) % 2 ? 255 : 0, i, i + 3);
    stripes.data[i + 3] = hole ? 0 : 255;
  }

  it.each<[string, Rect]>([
    ["the whole image", { x: 0, y: 0, width: WIDTH, height: HEIGHT }],
    ["beyond the image", { x: -20, y: -20, width: 70, height: 60 }],
    ["the bottom right corner", { x: 80, y: 60, width: 40, height: 30 }],
    ["one edge", { x: 0, y: 30, width: 30, height: 20 }],
    ["the erased area", { x: 44, y: 14, width: 36, height: 52 }],
    ["part of the erased area", { x: 40, y: 30, width: 20, height: 20 }],
  ])("exports nothing of the original: %s", async (_name, rect) => {
    io.loadImage.mockResolvedValue(asImage(stripes));
    const state = open([{ kind: "blur", id: 1, radius: 4, rect }]);
    await state.exportCapture();
    const bytes = io.savePngBytes.mock.calls[0][1];
    let checked = 0;
    for (let y = 0; y < HEIGHT; y++)
      for (let x = 0; x < WIDTH; x++) {
        const at = (y * WIDTH + x) * 4;
        const inside =
          x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
        if (!inside) {
          expect(bytes[at]).toBe(stripes.data[at]);
          continue;
        }
        checked++;
        // Visible or not: a program can read the color of a transparent pixel.
        if (bytes[at] < 90 || bytes[at] > 165)
          throw new Error(`Gray ${bytes[at]} at ${x}, ${y} is close to the original`);
      }
    expect(checked).toBeGreaterThan(300);
  });
});

describe("after a rotate, flip or resize", () => {
  const blur: BlurAnnotation = { kind: "blur", id: 1, rect: pixelate.rect, radius: 4 };

  let shots = 0;
  async function changed(annotation: Annotation, steps: ImageTransform[]) {
    const id = `shot-${++shots}`;
    const state = open([annotation], id);
    for (const step of steps) await state.transformImage(step);
    const { width, height, path } = state.document!.capture;
    return { state, id, size: { x: 0, y: 0, width, height }, picture: imported.get(path) ?? base };
  }

  for (const [name, steps, rect] of [...turned, ...resized]) {
    const covered = { inside: rect.width * rect.height, original: 0, changedOutside: 0 };

    it.each([pixelate, blur])(
      `${name}: $kind still covers it, whatever the way out`,
      async (mark) => {
        const { state, id, size, picture } = await changed(mark, steps);
        const check = (bytes: Uint8Array) =>
          expect(survey(bytes, size, rect, picture)).toEqual(covered);

        const saves = () => io.saveDocument.mock.calls.filter(([saved]) => saved === id);
        await vi.waitFor(() => expect(saves()).toHaveLength(steps.length));
        const saved = saves()
          .at(-1)!
          .find((arg) => arg instanceof Uint8Array);
        check(saved as unknown as Uint8Array);
        await state.exportCapture();
        check(io.savePngBytes.mock.calls[0][1]);
        await state.copyToClipboard();
        check(io.copyPngBytesToClipboard.mock.calls[0][0]);
        // The entry as a menu opened before the change holds it.
        await state.exportRecentCaptures([capture(id), capture("other")]);
        check(io.savePngBytesNew.mock.calls[0][1]);
        state.activeTool = "region";
        state.regionRect = { ...size };
        await state.copyRegion(false);
        check(io.copyPngBytesToClipboard.mock.calls[1][0]);
        const handed = await state.exportedPicture();
        if (typeof handed === "string") throw new Error(handed);
        check(handed.bytes);

        // Control: without the mark all of it is original.
        state.annotations = [];
        await state.exportCapture();
        expect(survey(io.savePngBytes.mock.calls[1][1], size, rect, picture).original).toBe(
          covered.inside,
        );
      },
    );

    it(`${name}: no block is smaller than before or than 16 pixels`, async () => {
      const { state, size } = await changed({ ...pixelate, blockSize: 20 }, steps);
      await state.exportCapture();
      const bytes = io.savePngBytes.mock.calls[0][1];
      const [mark] = state.annotations as PixelateAnnotation[];
      // By hand: 20 pixels times the larger of the two factors, at least 16.
      const least = { "a larger size": 50, "one side stretched": 40 }[name] ?? 16;
      expect(mark.blockSize).toBeGreaterThanOrEqual(least);
      const row = Array.from(
        { length: rect.width },
        (_, i) => bytes[((rect.y + 1) * size.width + rect.x + i) * 4],
      );
      const edges = row.flatMap((value, i) => (i && value !== row[i - 1] ? [i] : []));
      const inner = edges.slice(1).map((edge, i) => edge - edges[i]);
      expect(Math.min(...inner, Infinity)).toBeGreaterThanOrEqual(least);
    });
  }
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
      const { data } = canvasPixels(tile()!);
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
      const { data: larger } = canvasPixels(tile()!);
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
