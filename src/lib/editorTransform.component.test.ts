// @vitest-environment jsdom
//
// Rotate, flip and resize in the editor: the pixels of the new base image,
// undo, what is saved, and results that come too late.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Annotation } from "./annotations";
import type { RecentCapture } from "./editor.svelte";
import type { ImageTransform } from "./imageTransform";
import {
  GLYPH,
  GLYPH_COLOR,
  asImage,
  decoded,
  installTestCanvas,
  noise,
  type Pixels,
} from "./testCanvas";

const commandsMock = vi.hoisted(() => ({
  createDocument: vi.fn(),
  cropCapture: vi.fn(),
  replaceDocumentBase: vi.fn(),
}));
vi.mock("./bindings", () => ({ commands: commandsMock }));
const log = vi.hoisted(() => ({ logWarn: vi.fn(), logError: vi.fn() }));
vi.mock("./diagnosticsLog", () => log);
vi.mock("./editorCommands", () => ({
  importImage: vi.fn(),
  loadImage: vi.fn(),
  pickPngSavePath: vi.fn(),
  saveDocument: vi.fn(),
  savePngBytes: vi.fn(),
  toAssetUrl: (path: string) => path,
}));

const io = vi.mocked(await import("./editorCommands"));
const { EditorState } = await import("./editor.svelte");
const { workspaceKeyFor } = await import("./documentStore.svelte");

const base = noise(24, 16);
const files = new Map<string, Pixels>();
let shots = 0;

function open(annotations: Annotation[] = [], documentId: string | undefined = `doc-${++shots}`) {
  const path = `/shot-${++shots}.png`;
  files.set(path, base);
  const capture: RecentCapture = {
    mode: "region",
    title: "Shot",
    path,
    width: base.width,
    height: base.height,
    assetUrl: path,
    documentId,
  };
  const state = new EditorState();
  state.openCapture(capture);
  state.annotations = annotations;
  return state;
}

const copyOf = (layer: Annotation[]) => JSON.parse(JSON.stringify(layer)) as Annotation[];
type State = ReturnType<typeof open>;
const picture = (state: State) => files.get(state.document!.capture.path)!;
const pixel = ({ width, data }: Pixels, x: number, y: number) => data[(y * width + x) * 4];
async function exported(state: State) {
  io.savePngBytes.mockClear();
  await state.exportCapture();
  return decoded(io.savePngBytes.mock.calls[0][1]);
}
async function run(state: State, ...steps: ImageTransform[]) {
  for (const step of steps) await state.transformImage(step);
}

beforeAll(installTestCanvas);
beforeEach(() => {
  vi.clearAllMocks();
  io.loadImage.mockImplementation((src) => {
    const pixels = files.get(src);
    return pixels ? Promise.resolve(asImage(pixels)) : Promise.reject(new Error(`no ${src}`));
  });
  io.importImage.mockImplementation((bytes) => {
    const path = `/cache/${files.size}.png`;
    const pixels = decoded(bytes);
    files.set(path, pixels);
    const { width, height } = pixels;
    return Promise.resolve({
      status: "ok",
      data: { mode: "import", title: "Imported image", path, width, height },
    });
  });
  io.pickPngSavePath.mockResolvedValue("/out.png");
  io.savePngBytes.mockResolvedValue({ status: "ok", data: null });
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

const RIGHT: ImageTransform = { kind: "rotate-right" };
const LEFT: ImageTransform = { kind: "rotate-left" };
const FLIP_H: ImageTransform = { kind: "flip-horizontal" };
const FLIP_V: ImageTransform = { kind: "flip-vertical" };
const resize = (width: number, height: number): ImageTransform => ({
  kind: "resize",
  width,
  height,
});
const mark: Annotation = {
  kind: "pixelate",
  id: 1,
  rect: { x: 2, y: 2, width: 9, height: 7 },
  blockSize: 16,
};

describe("the pixels", () => {
  it.each([
    [RIGHT, (x: number, y: number) => [15 - y, x]],
    [LEFT, (x: number, y: number) => [y, 23 - x]],
    [FLIP_H, (x: number, y: number) => [23 - x, y]],
    [FLIP_V, (x: number, y: number) => [x, 15 - y]],
  ] as const)("%j moves each one where it belongs", async (step, to) => {
    const state = open();
    await run(state, step);
    const result = picture(state);
    let wrong = 0;
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 24; x++) {
        const [tx, ty] = to(x, y);
        if (pixel(result, tx, ty) !== pixel(base, x, y)) wrong++;
      }
    expect(wrong).toBe(0);
    expect(state.document!.capture).toMatchObject({ width: result.width, height: result.height });
    expect(io.importImage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["four turns", [RIGHT, RIGHT, RIGHT, RIGHT]],
    ["two flips", [FLIP_H, FLIP_H]],
    ["a turn and its flips", [FLIP_H, RIGHT, FLIP_H, RIGHT]],
    ["another size and back", [resize(5, 3), resize(24, 16)]],
    ["all of them", [RIGHT, resize(7, 9), FLIP_V, LEFT, FLIP_H, resize(24, 16)]],
  ])("%s end with the original file and its annotations", async (_name, steps) => {
    const state = open([mark]);
    const { path } = state.document!.capture;
    await run(state, ...steps.slice(0, -1));
    expect(state.document!.capture.path).not.toBe(path);
    await run(state, steps.at(-1)!);
    expect(state.document!.capture).toMatchObject({ path, title: "Shot", width: 24, height: 16 });
    state.annotations = [];
    expect(await exported(state)).toEqual(base);
  });

  it("a second size is taken from the original, not from the first size", async () => {
    const [twice, once] = [open(), open()];
    await run(twice, resize(3, 2), RIGHT, resize(20, 30));
    await run(once, RIGHT, resize(20, 30));
    expect(picture(twice)).toEqual(picture(once));
  });

  it("a crop makes the cropped image the original", async () => {
    const state = open();
    await run(state, RIGHT);
    files.set("/crop.png", noise(8, 6, 5));
    commandsMock.cropCapture.mockResolvedValue({
      status: "ok",
      data: { mode: "crop", title: "Crop", path: "/crop.png", width: 8, height: 6 },
    });
    state.cropRect = { x: 0, y: 0, width: 8, height: 6 };
    await state.applyCrop();
    await run(state, LEFT);
    expect(state.document!.capture).toMatchObject({ width: 6, height: 8 });
    await run(state, RIGHT);
    expect(state.document!.capture.path).toBe("/crop.png");
  });

  it("a pasted section turns with the image", async () => {
    const section = noise(4, 3, 9);
    files.set("data:section", section);
    const state = open([
      {
        kind: "image",
        id: 1,
        rect: { x: 5, y: 6, width: 4, height: 3 },
        dataUrl: "data:section",
      },
    ]);
    await run(state, RIGHT);
    const [turned] = state.annotations;
    if (turned.kind !== "image" || turned.dataUrl === null) throw new Error("no section");
    const bytes = Uint8Array.from(atob(turned.dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
    expect(turned.rect).toEqual({ x: 7, y: 5, width: 3, height: 4 });
    for (let y = 0; y < 3; y++)
      for (let x = 0; x < 4; x++) expect(bytes[(x * 3 + (2 - y)) * 4]).toBe(pixel(section, x, y));
  });
});

describe("text and step numbers", () => {
  const text: Annotation = {
    kind: "text",
    id: 1,
    position: { x: 10, y: 8 },
    text: "Six",
    color: "#ff0000",
    fontSize: 8,
    background: false,
    backgroundOpacity: 1,
  };
  const number: Annotation = {
    kind: "step",
    id: 2,
    position: { x: 20, y: 16 },
    number: 6,
    color: "#ff0000",
    radius: 8,
  };

  for (const steps of [[RIGHT], [LEFT], [FLIP_H], [FLIP_V], [RIGHT, FLIP_H], [resize(60, 40)]]) {
    it.each([text, number])(`$kind reads upright after ${JSON.stringify(steps)}`, async (mark) => {
      const state = open([mark]);
      const { path } = state.document!.capture;
      const wide = noise(48, 36, 3);
      files.set(path, wide);
      state.document!.capture = { ...state.document!.capture, width: 48, height: 36 };
      await run(state, ...steps);
      const { width, data } = await exported(state);
      const dots: number[][] = [];
      for (let at = 0; at < data.length; at += 4)
        if (data[at] === GLYPH_COLOR) dots.push([(at / 4) % width, Math.floor(at / 4 / width)]);
      const left = Math.min(...dots.map(([x]) => x));
      const top = Math.min(...dots.map(([, y]) => y));
      const seen = GLYPH.map((line, row) =>
        [...line]
          .map((_, column) =>
            dots.some(([x, y]) => x === left + column && y === top + row) ? "#" : ".",
          )
          .join(""),
      );
      expect(seen).toEqual(GLYPH);
      expect(dots).toHaveLength(8);
    });
  }
});

describe("undo and saving", () => {
  it.each([RIGHT, LEFT, FLIP_H, FLIP_V, resize(10, 7), resize(60, 16)])(
    "%j is one step back and one forward",
    async (step) => {
      const state = open([mark]);
      const [earlier, layer] = [state.document!.capture, copyOf(state.annotations)];
      const shown = await exported(state);
      await run(state, step);
      expect(state.historyPast).toHaveLength(1);
      const [later, changed] = [state.document!.capture, copyOf(state.annotations)];
      expect(changed).not.toEqual(layer);

      state.undo();
      expect(state.document!.capture).toMatchObject({
        path: earlier.path,
        width: earlier.width,
        height: earlier.height,
        title: earlier.title,
      });
      expect(state.document!.capture.source).toBeUndefined();
      expect(state.annotations).toEqual(layer);
      expect(await exported(state)).toEqual(shown);

      state.redo();
      expect(state.document!.capture.path).toBe(later.path);
      expect(state.annotations).toEqual(changed);
      // The step after a redo still starts from the original.
      expect(state.document!.capture.source?.capture.path).toBe(earlier.path);
    },
  );

  it("saves the new image before its annotations, and the earlier one after an undo", async () => {
    const state = open([mark]);
    const { path, documentId } = state.document!.capture;
    await run(state, RIGHT);
    const turned = state.document!.capture.path;
    await vi.waitFor(() => expect(io.saveDocument).toHaveBeenCalledTimes(1));
    expect(commandsMock.replaceDocumentBase.mock.calls[0].slice(0, 2)).toEqual([
      documentId,
      turned,
    ]);
    state.undo();
    await vi.waitFor(() => expect(commandsMock.replaceDocumentBase).toHaveBeenCalledTimes(2));
    expect(commandsMock.replaceDocumentBase.mock.calls[1].slice(0, 2)).toEqual([documentId, path]);
  });

  it("does not list the capture twice when it returns to its first file", async () => {
    const state = open();
    state.document!.capture = { ...state.document!.capture, documentId: undefined };
    await run(state, RIGHT, LEFT, FLIP_H, FLIP_H);
    const keys = state.recentCaptures.map(workspaceKeyFor);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("the editor around it", () => {
  it("drops a crop frame and keeps the tool", async () => {
    const state = open();
    state.activeTool = "crop";
    state.cropRect = { x: 1, y: 1, width: 20, height: 14 };
    await run(state, RIGHT);
    expect(state.cropRect).toBeNull();
    expect(state.activeTool).toBe("crop");
  });

  it("does nothing to another document opened meanwhile", async () => {
    const state = open([mark]);
    const store = io.importImage.getMockImplementation()!;
    let finish = () => {};
    io.importImage.mockImplementation(async (bytes) => {
      await new Promise<void>((done) => (finish = done));
      return store(bytes);
    });
    const running = state.transformImage(RIGHT);
    await vi.waitFor(() => expect(io.importImage).toHaveBeenCalled());
    // One at a time.
    expect(state.rebasePending).toBe(true);
    expect(await state.transformImage(FLIP_H)).toBeNull();
    const other = { ...state.document!.capture, documentId: "other", path: "/other.png" };
    state.openCapture(other);
    finish();
    expect(await running).toContain("not changed");
    expect(state.document!.capture.path).toBe("/other.png");
    expect(state.annotations).toEqual([]);
    expect(state.rebasePending).toBe(false);
    expect(log.logWarn).toHaveBeenCalledWith(expect.stringContaining("transform result discarded"));
  });

  it("leaves everything alone when storing fails", async () => {
    const state = open([mark]);
    const { path } = state.document!.capture;
    io.importImage.mockResolvedValue({ status: "error", error: "disk full" });
    expect(await state.transformImage(RIGHT)).toContain("disk full");
    expect(state.document!.capture.path).toBe(path);
    expect(state.historyPast).toHaveLength(0);
    expect(state.annotations).toEqual([mark]);
  });

  it("refuses an impossible size and the size it has", async () => {
    const state = open();
    expect(await state.transformImage(resize(0, 5))).toContain("whole numbers");
    expect(await state.transformImage(resize(16384, 16384))).toContain("too large");
    expect(await state.transformImage(resize(24, 16))).toContain("already has this size");
    expect(io.importImage).not.toHaveBeenCalled();
    expect(state.historyPast).toHaveLength(0);
  });
});
