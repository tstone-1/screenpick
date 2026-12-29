// @vitest-environment jsdom
//
// A document saved as a `.screenpick` file and opened again, through the real
// editor and page. Rust's part, the file itself, is tested in document_format.rs;
// here it is a map from the saved bytes to what was in them.
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import Page from "../routes/+page.svelte";
import type { Annotation } from "./annotations";
import { commands, type CaptureResult } from "./bindings";
import { capture as orchestration } from "./captureOrchestration.svelte";
import { editor, EditorState, type RecentCapture } from "./editor.svelte";
import * as io from "./editorCommands";
import { imageImport } from "./imageImport.svelte";
import { statusLine } from "./statusLine.svelte";
import { asImage, decoded, installTestCanvas, noise, type Pixels } from "./testCanvas";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));
vi.mock("./editorCommands", async (original) => ({
  ...(await original<typeof import("./editorCommands")>()),
  importImage: vi.fn(),
  loadImage: vi.fn(),
  openDocumentFile: vi.fn(),
  pickDirectory: vi.fn(),
  pickDocumentSavePath: vi.fn(),
  pickPngSavePath: vi.fn(),
  saveDocument: vi.fn(),
  savePngBytes: vi.fn(),
  savePngBytesNew: vi.fn(),
  toAssetUrl: (path: string) => path,
}));
// The editor takes its commands out of the object when it loads, so a spy set
// later is not called.
vi.mock("./bindings", async (original) => {
  const real = await original<typeof import("./bindings")>();
  return {
    ...real,
    commands: { ...real.commands, createDocument: vi.fn(), saveDocumentFile: vi.fn() },
  };
});
const ipc = vi.mocked(io);
const create = vi.mocked(commands.createDocument);
const save = vi.mocked(commands.saveDocumentFile);

const rect = { x: 10, y: 10, width: 40, height: 30 };
const pixelate: Annotation = { kind: "pixelate", id: 1, rect, blockSize: 16 };
const SECTION = "data:image/png;base64,AAAA";
const everyKind: Annotation[] = [
  { kind: "erase", id: 1, points: [{ x: 1.25, y: 2 }], width: 9, color: null },
  { kind: "erase", id: 2, points: [{ x: 3, y: 4 }], width: 9, color: "#ffffff" },
  { kind: "image", id: 3, rect, dataUrl: null },
  { kind: "image", id: 4, rect, dataUrl: SECTION },
  {
    kind: "pen",
    id: 5,
    points: [
      { x: 0.1, y: 0.2 },
      { x: 8, y: 9 },
    ],
    color: "#ff0000",
    width: 3,
  },
  {
    kind: "arrow",
    id: 6,
    start: { x: 1, y: 1 },
    end: { x: 40, y: 30 },
    bend: { x: 9, y: 22 },
    color: "#00ff00",
    width: 4,
  },
  {
    kind: "shape",
    id: 7,
    shape: "triangle",
    rect,
    apex: "left",
    color: "#0000ff",
    width: 2,
    fill: true,
    fillOpacity: 0.2,
  },
  {
    kind: "text",
    id: 8,
    position: { x: 5, y: 6 },
    text: "Größe\n<b>",
    color: "#123456",
    fontSize: 20,
    background: true,
    backgroundOpacity: 0.7,
    measuredWidth: 51.3,
  },
  { kind: "highlight", id: 9, rect, color: "#ffff00", opacity: 0.35 },
  { kind: "blur", id: 10, rect, radius: 8.5 },
  { ...pixelate, id: 11 },
  { kind: "step", id: 12, position: { x: 30, y: 30 }, number: 3, radius: 12, color: "#cc0000" },
  {
    kind: "cut",
    id: 13,
    orientation: "vertical",
    position: 60,
    start: 0,
    span: 90,
    color: "#ffffff",
    width: 2,
    amplitude: 6,
    period: 16,
    startsGroup: true,
  },
];

const base = noise(120, 90);
const pasted = noise(40, 30, 99);
let files: Map<string, Pixels>;
let saved: { source: string; title: string; annotations: string }[];
let count = 0;

function newCapture(pixels: Pixels, title: string): CaptureResult {
  const path = `/cache/import-${++count}.png`;
  files.set(path, pixels);
  return { mode: "import", title, path, width: pixels.width, height: pixels.height };
}

function capture(title = "Shot"): RecentCapture {
  const { path, ...rest } = newCapture(base, title);
  return { ...rest, mode: "region", path, assetUrl: path };
}

function file(name: string, content = "0"): File {
  const result = new File([content], name);
  result.arrayBuffer = () => Promise.resolve(new TextEncoder().encode(content).buffer);
  return result;
}

async function exported(state: InstanceType<typeof EditorState>) {
  ipc.savePngBytes.mockClear();
  expect(await state.exportCapture()).toBeNull();
  return decoded(ipc.savePngBytes.mock.calls[0][1]);
}

beforeAll(installTestCanvas);
beforeEach(() => {
  files = new Map();
  saved = [];
  vi.spyOn(orchestration, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  vi.spyOn(commands, "canReadText").mockResolvedValue(false);
  vi.spyOn(commands, "setTrayRecents").mockResolvedValue({ status: "ok", data: null });
  create.mockResolvedValue({ status: "error", error: "no disk" });
  save.mockImplementation(async (_dest, source, title, annotations) => {
    saved.push({ source, title, annotations });
    return { status: "ok", data: null };
  });
  ipc.pickDocumentSavePath.mockResolvedValue("/out/shot.screenpick");
  ipc.pickPngSavePath.mockResolvedValue("/out/shot.png");
  ipc.pickDirectory.mockResolvedValue("/out");
  ipc.savePngBytes.mockResolvedValue({ status: "ok", data: null });
  ipc.savePngBytesNew.mockResolvedValue({ status: "ok", data: true });
  ipc.saveDocument.mockResolvedValue({ status: "error", error: "no disk" });
  ipc.loadImage.mockImplementation(async (src) =>
    asImage(src.startsWith("data:") ? pasted : files.get(src)!),
  );
  ipc.importImage.mockImplementation(async (bytes) => ({
    status: "ok",
    data: newCapture(decoded(bytes), "Imported image"),
  }));
  // The content of a file is the number of the save it came from.
  ipc.openDocumentFile.mockImplementation(async (bytes) => {
    const { source, title, annotations } = saved[Number(new TextDecoder().decode(bytes))];
    return {
      status: "ok",
      data: { capture: newCapture(files.get(source)!, title), annotations },
    };
  });
});

afterEach(() => {
  cleanup();
  for (const recent of [...editor.recentCaptures]) editor.closeDocument(recent);
  editor.document = null;
  editor.annotations = [];
  statusLine.set("");
  vi.clearAllMocks();
});

describe("save and open again", () => {
  it("gives every kind of annotation back as it was, in a document of its own", async () => {
    const first = editor.ingestDocument(newCapture(base, "Shot 1 × 2"), [], true);
    editor.annotations = everyKind;
    expect(await editor.saveEditableCopy()).toContain("holds the original image");
    expect(ipc.pickDocumentSavePath).toHaveBeenCalledWith("shot-1-x-2.screenpick");
    expect(saved[0]).toMatchObject({ source: first.path, title: "Shot 1 × 2" });

    await imageImport.openFiles([file("Renamed.ScreenPick")]);
    expect(editor.annotations).toEqual(everyKind);
    expect(editor.document!.capture.title).toBe("Shot 1 × 2");
    expect(editor.document!.capture.path).not.toBe(first.path);
    expect(editor.canUndo).toBe(false);
    expect(statusLine.message).toBe("Shot 1 × 2 opened at 120 × 90.");

    // The first document does not change with it.
    editor.annotations = [];
    editor.openCapture(first);
    expect(editor.annotations).toEqual(everyKind);
  });

  it("exports the same pixels, also after a turn, a new size and a paste", async () => {
    const state = new EditorState();
    state.openCapture(capture());
    state.annotations = [
      pixelate,
      { kind: "blur", id: 2, rect: { x: 60, y: 20, width: 50, height: 40 }, radius: 4 },
      { kind: "image", id: 3, rect: { x: 70, y: 50, width: 40, height: 30 }, dataUrl: SECTION },
    ];
    await state.transformImage({ kind: "rotate-right" });
    await state.transformImage({ kind: "resize", width: 60, height: 80 });
    const before = await exported(state);
    await state.saveEditableCopy();
    // The turned and resized image, not the first one.
    expect(files.get(saved[0].source)).toMatchObject({ width: 60, height: 80 });

    await imageImport.openFiles([file("a.screenpick")]);
    const after = await exported(editor);
    expect([after.width, after.height]).toEqual([60, 80]);
    expect(after.data).toEqual(before.data);
    // Control: the marks change the picture.
    editor.annotations = [];
    expect((await exported(editor)).data).not.toEqual(before.data);
  });

  it("covers what is redacted from the first moment on, also when it stays closed", async () => {
    saved = ["One", "Two"].map((title) => ({
      source: newCapture(base, title).path,
      title,
      annotations: JSON.stringify([pixelate]),
    }));
    let answer = (_: { status: "error"; error: string }) => {};
    create.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await imageImport.openFiles([file("1.screenpick", "0"), file("2.screenpick", "1")]);
    expect(statusLine.message).toBe("2 files opened.");
    expect(editor.document!.capture.title).toBe("One");
    const closed = editor.recentCaptures.find((entry) => entry.title === "Two")!;
    expect(editor.isDocumentDirty(closed)).toBe(true);

    expect(await editor.exportRecentCapture(closed)).toBeNull();
    const bytes = decoded(ipc.savePngBytes.mock.calls[0][1]).data;
    for (let y = rect.y; y < rect.y + rect.height; y++)
      for (let x = rect.x; x < rect.x + rect.width; x++)
        expect([0, 255]).not.toContain(bytes[(y * 120 + x) * 4]);
    answer({ status: "error", error: "no disk" });
    editor.openCapture(closed);
    expect(editor.annotations).toEqual([pixelate]);
  });

  it("writes the annotations of a document that stays closed to the store", async () => {
    saved = ["One", "Two"].map((title) => ({
      source: newCapture(base, title).path,
      title,
      annotations: JSON.stringify([pixelate]),
    }));
    create.mockImplementation(async (path, mode, title, width, height) => ({
      status: "ok",
      data: {
        id: title,
        mode,
        title,
        width,
        height,
        basePath: path,
        currentPath: path,
        sourceName: null,
        annotations: "[]",
        dirty: false,
        createdAt: 1,
        updatedAt: 1,
      },
    }));
    await imageImport.openFiles([file("1.screenpick", "0"), file("2.screenpick", "1")]);
    await editor.flushPendingSave();
    const call = ipc.saveDocument.mock.calls.find(([id]) => id === "Two")!;
    expect(call[1]).toContain('"pixelate"');
    expect(call[3]).toBe(true);
  });
});

describe("what is refused", () => {
  it("does not open a document with one bad annotation, and names the reason", async () => {
    const source = newCapture(base, "x").path;
    saved = [JSON.stringify([pixelate, { ...pixelate, id: 2, blockSize: 0 }]), "{}"].map(
      (annotations) => ({ source, title: "x", annotations }),
    );
    for (const content of ["0", "1"]) {
      await imageImport.openFiles([file("bad.screenpick", content)]);
      expect(statusLine.message).toBe(
        "bad.screenpick was not opened: its annotations are damaged.",
      );
    }
    ipc.openDocumentFile.mockResolvedValue({ status: "error", error: "it is newer" });
    await imageImport.openFiles([file("new.screenpick")]);
    expect(statusLine.message).toBe("new.screenpick was not opened: it is newer.");
    expect(editor.document).toBeNull();
    expect(editor.recentCaptures).toEqual([]);
    expect(ipc.importImage).not.toHaveBeenCalled();
  });

  it("saves nothing after a cancel, without a document or with a layer nobody could open", async () => {
    expect(await editor.saveEditableCopy()).toBe("No screenshot to save.");
    editor.openCapture(capture());
    editor.annotations = [{ ...everyKind[8], color: "red; background: url(x)" } as Annotation];
    expect(await editor.saveEditableCopy()).toContain("cannot be saved");
    editor.annotations = [];
    ipc.pickDocumentSavePath.mockResolvedValue(null);
    expect(await editor.saveEditableCopy()).toBeNull();
    expect(save).not.toHaveBeenCalled();

    ipc.pickDocumentSavePath.mockResolvedValue("/out/a.screenpick");
    save.mockResolvedValueOnce({ status: "error", error: "full" });
    expect(await editor.saveEditableCopy()).toBe("full");
  });
});

describe("the page", () => {
  it("says what the file holds next to the button that saves it", async () => {
    render(Page);
    const button = () => document.querySelector<HTMLButtonElement>(".editable-copy button");
    expect(button()).toBeNull();
    editor.openCapture(capture());
    await vi.waitFor(() => expect(button()).not.toBeNull());
    expect(document.querySelector(".editable-copy")!.textContent).toMatch(
      /Holds the original image.*blurred, pixelated or erased.*use\s+Export/s,
    );
    await fireEvent.click(button()!);
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    await vi.waitFor(() =>
      expect(statusLine.message).toBe("Editable copy saved. It holds the original image."),
    );
  });

  it("opens what the Open button was given, and the same file again", async () => {
    render(Page);
    saved = [{ source: newCapture(base, "x").path, title: "From a file", annotations: "[]" }];
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    expect(input.accept.split(",")).toContain(".screenpick");
    const click = vi.spyOn(input, "click").mockImplementation(() => {});
    await fireEvent.click(document.querySelector(".open-files")!);
    expect(click).toHaveBeenCalledOnce();

    const chosen = [file("a.screenpick")];
    let value = "a.screenpick";
    Object.defineProperty(input, "files", { get: () => (value ? chosen : []) });
    Object.defineProperty(input, "value", {
      get: () => value,
      set: (next: string) => (value = next),
    });
    await fireEvent.change(input);
    await vi.waitFor(() => expect(editor.document?.capture.title).toBe("From a file"));
    expect(value).toBe("");
  });
});
