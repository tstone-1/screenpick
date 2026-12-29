import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Annotation, RecentCapture } from "./editor.svelte";

// What undo and redo leave behind outside the annotation layer: the Recent
// strip entry of the open document, and the view (zoom and pan).
//
// Every match in here is by documentId or path, never by object identity, so
// the default node environment is enough (see AGENTS.md on `$state` proxies).

const commandsMock = vi.hoisted(() => ({
  cropCapture: vi.fn(),
  cutoutCapture: vi.fn(),
  createDocument: vi.fn(),
  replaceDocumentBase: vi.fn(),
  deleteDocument: vi.fn(),
  listDocuments: vi.fn(),
  copyImageToClipboard: vi.fn(),
  revealInDir: vi.fn(),
}));

vi.mock("./bindings", () => ({ commands: commandsMock }));

vi.mock("./editorCommands", () => ({
  copyPngBytesToClipboard: vi.fn(),
  loadImage: vi.fn(),
  pickDirectory: vi.fn(),
  pickPngSavePath: vi.fn(),
  saveDocument: vi.fn(),
  savePngBytes: vi.fn(),
  savePngBytesNew: vi.fn(),
  startFileDrag: vi.fn(),
  toAssetUrl: (path: string) => `asset://${path}`,
}));

vi.mock("./annotationRendering", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./annotationRendering")>();
  return { ...actual, renderFlattenedPng: vi.fn() };
});

const { EditorState } = await import("./editor.svelte");
const {
  copyPngBytesToClipboard,
  pickDirectory,
  pickPngSavePath,
  saveDocument,
  savePngBytes,
  savePngBytesNew,
  startFileDrag,
} = await import("./editorCommands");
const { renderFlattenedPng } = await import("./annotationRendering");
const renderMock = vi.mocked(renderFlattenedPng);
const saveDocumentMock = vi.mocked(saveDocument);

const BASE = "/doc/base.png";
const CROPPED = "/doc/cropped.png";
const CUT = "/doc/cut.png";

function persisted(): RecentCapture {
  return {
    mode: "region",
    title: "Original",
    path: BASE,
    width: 100,
    height: 100,
    assetUrl: `asset://${BASE}`,
    documentId: "doc-1",
    currentPath: "/doc/current.png",
    dirty: false,
  };
}

const highlight: Annotation = {
  kind: "highlight",
  id: 1,
  rect: { x: 60, y: 60, width: 10, height: 10 },
  color: "#ffff00",
  opacity: 0.35,
};

function record(id: string, annotations: string, dirty: boolean, updatedAt: number) {
  return {
    id,
    mode: "region",
    title: "Region",
    width: 0,
    height: 0,
    createdAt: 0,
    updatedAt,
    dirty,
    basePath: BASE,
    currentPath: "/doc/current.png",
    annotations,
  };
}

async function settle(state: InstanceType<typeof EditorState>) {
  await state.flushPendingSave();
}

beforeEach(() => {
  vi.clearAllMocks();
  let updatedAt = 1;
  commandsMock.replaceDocumentBase.mockImplementation(async (id: string) => ({
    status: "ok",
    data: record(id, "[]", false, updatedAt++),
  }));
  saveDocumentMock.mockImplementation(
    async (id: string, annotations: string, _bytes: unknown, dirty: boolean) =>
      ({ status: "ok", data: record(id, annotations, dirty, updatedAt++) }) as never,
  );
  renderMock.mockResolvedValue(new Uint8Array());
  commandsMock.cropCapture.mockResolvedValue({
    status: "ok",
    data: { mode: "region", title: "Cropped", path: CROPPED, width: 50, height: 40 },
  });
  commandsMock.cutoutCapture.mockResolvedValue({
    status: "ok",
    data: { mode: "region", title: "Cut", path: CUT, width: 100, height: 80 },
  });
  vi.mocked(pickPngSavePath).mockResolvedValue("/out.png");
  vi.mocked(savePngBytes).mockResolvedValue({ status: "ok", data: null } as never);
  vi.mocked(pickDirectory).mockResolvedValue("/out");
  vi.mocked(savePngBytesNew).mockResolvedValue({ status: "ok", data: true } as never);
});

async function croppedState() {
  const state = new EditorState();
  await seedStrip(state);
  state.annotations = [highlight];
  state.cropRect = { x: 50, y: 50, width: 50, height: 40 };
  await state.applyCrop();
  await settle(state);
  return state;
}

// Strip order after seeding: [Original, Other]. Both are persisted documents,
// loaded the way startup loads them.
async function seedStrip(state: InstanceType<typeof EditorState>) {
  commandsMock.listDocuments.mockResolvedValue({
    status: "ok",
    data: [
      { ...record("doc-1", "[]", false, 2), title: "Original", width: 100, height: 100 },
      {
        ...record("doc-2", "[]", false, 1),
        title: "Other",
        width: 30,
        height: 30,
        basePath: "/other/base.png",
        currentPath: "/other/current.png",
      },
    ],
  });
  await state.loadPersistedDocuments();
  const original = state.recentCaptures.find((entry) => entry.documentId === "doc-1");
  if (!original) throw new Error("seeding did not produce doc-1");
  state.openCapture(original);
}

function stripEntry(state: InstanceType<typeof EditorState>, documentId = "doc-1"): RecentCapture {
  const entry = state.recentCaptures.find((candidate) => candidate.documentId === documentId);
  if (!entry) throw new Error(`no strip entry for ${documentId}`);
  return entry;
}

describe("Recent file handoff", () => {
  it("does not confirm a second full copy before a failed render", async () => {
    const state = new EditorState();
    await seedStrip(state);
    state.annotations = [highlight];
    const gate = Promise.withResolvers<Uint8Array>();
    renderMock.mockReturnValueOnce(gate.promise);
    const first = state.copyToClipboard();
    await vi.waitFor(() => expect(renderMock).toHaveBeenCalledOnce());
    expect(await state.copyToClipboard()).toMatch(/in progress/);
    gate.reject(new Error("render failed"));
    expect(await first).toContain("render failed");
    expect(state.clipboardBusy).toBe(false);
  });

  it.each([false, true])(
    "waits for the edited PNG and respects a release during save (%s)",
    async (release) => {
      const state = new EditorState();
      await seedStrip(state);
      state.annotations = [highlight];
      const gate = Promise.withResolvers<Uint8Array>();
      renderMock.mockReturnValueOnce(gate.promise);
      const press = new AbortController();
      const drag = () => state.dragCaptures([stripEntry(state)], "preview", press.signal);
      const pending = drag();
      await vi.waitFor(() => expect(renderMock).toHaveBeenCalledOnce());
      expect(startFileDrag).not.toHaveBeenCalled();
      if (release) press.abort();
      gate.resolve(new Uint8Array([42]));
      await pending;
      if (release) {
        expect(startFileDrag).not.toHaveBeenCalled();
        await state.dragCaptures([stripEntry(state)], "preview", new AbortController().signal);
      }
      expect(startFileDrag).toHaveBeenCalledExactlyOnceWith(["/doc/current.png"], "preview");
      expect(renderMock).toHaveBeenCalledOnce();
      expect(saveDocumentMock.mock.calls[0]?.[1]).toContain('"kind":"highlight"');
    },
  );

  it.each(["release", "edit", "both"])(
    "stops a pending group drag before writing the next document after %s",
    async (action) => {
      const state = new EditorState();
      await seedStrip(state);
      state.annotations = [highlight];
      state.selectedAnnotationId = highlight.id;
      const gate = Promise.withResolvers<Uint8Array>();
      renderMock.mockReturnValueOnce(gate.promise);
      const press = new AbortController();
      const pending = state.dragCaptures(
        [stripEntry(state, "doc-2"), stripEntry(state)],
        "preview",
        press.signal,
      );
      await vi.waitFor(() => expect(renderMock).toHaveBeenCalledOnce());
      if (action !== "edit") press.abort();
      if (action !== "release") {
        state.deleteSelectedAnnotation();
        // Let the newer edit reach disk before the first drag render completes.
        await vi.waitFor(() => expect(saveDocumentMock).toHaveBeenCalledOnce(), { timeout: 2000 });
        expect(saveDocumentMock.mock.calls[0]?.[0]).toBe("doc-1");
        expect(saveDocumentMock.mock.calls[0]?.[3]).toBe(false);
      }
      gate.resolve(new Uint8Array([42]));
      await pending;
      await settle(state);
      const writes = saveDocumentMock.mock.calls.filter(([id]) => id === "doc-1");
      expect(writes).toHaveLength(action === "release" ? 0 : 1);
      expect(startFileDrag).not.toHaveBeenCalled();
    },
  );

  it("renders a second edit even when the previous drag already prepared the file", async () => {
    const state = new EditorState();
    await seedStrip(state);
    const selected = stripEntry(state);
    const signal = new AbortController().signal;
    state.annotations = [highlight];
    await state.dragCaptures([selected], "preview", signal);
    const second = { ...highlight, id: 2 };
    state.annotations = [highlight, second];
    await state.dragCaptures([selected], "preview", signal);
    expect(renderMock).toHaveBeenCalledTimes(2);
    expect(renderMock.mock.lastCall?.[1]).toEqual([highlight, second]);
    expect(startFileDrag).toHaveBeenCalledTimes(2);
  });

  it("retains another document's save error until that document recovers", async () => {
    const state = new EditorState();
    await seedStrip(state);
    saveDocumentMock.mockResolvedValueOnce({ status: "error", error: "disk full" });
    const drag = (id: string) =>
      state.dragCaptures([stripEntry(state, id)], "preview", new AbortController().signal);
    expect(await drag("doc-1")).toBe("disk full");
    state.openCapture(stripEntry(state, "doc-2"));
    expect(await drag("doc-2")).toBeNull();
    expect(state.persistError).toBe("disk full");
    expect(await drag("doc-1")).toBeNull();
    expect(state.persistError).toBeNull();
  });

  it("withholds the whole drag when one member fails to save", async () => {
    const state = new EditorState();
    await seedStrip(state);
    saveDocumentMock.mockResolvedValueOnce({ status: "error", error: "disk full" });
    expect(
      await state.dragCaptures([...state.recentCaptures], "preview", new AbortController().signal),
    ).toContain("disk full");
    expect(startFileDrag).not.toHaveBeenCalled();
  });

  it.each([
    [
      "ineffective blur",
      JSON.stringify([highlight, { kind: "blur", id: 2, radius: 0, rect: highlight.rect }]),
      true,
    ],
    ["unreadable layer", "{broken", false],
    ["partly understood layer", JSON.stringify([highlight, { id: 2, kind: "unknown" }]), false],
    ["mismatched base", JSON.stringify({ baseFile: "old.png", annotations: [highlight] }), false],
    ["missing layer of an edited capture", "[]", true],
  ] as const)(
    "preserves an untouched %s through viewing and sharing",
    async (_reason, raw, dirty) => {
      const state = new EditorState();
      commandsMock.listDocuments.mockResolvedValue({
        status: "ok",
        data: [record("doc-1", raw, dirty, 1)],
      });
      await state.loadPersistedDocuments();
      const selected = stripEntry(state);
      const writeText = vi.fn();
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      try {
        expect(state.isDocumentDirty(selected)).toBe(true);
        expect(await state.copyCapturePath(selected)).toContain("could not be fully restored");
        expect(await state.revealCapture(selected)).toContain("could not be fully restored");
        expect(await state.copyCaptureImage(selected)).toContain("could not be fully restored");
        expect(await state.exportRecentCapture(selected)).toContain("could not be fully restored");
        const other = { ...persisted(), documentId: "other", path: "/other.png" };
        expect(await state.exportRecentCaptures([other, selected])).toContain(
          "could not be fully restored",
        );
        expect(await state.dragCaptures([selected], "", new AbortController().signal)).toContain(
          "could not be fully restored",
        );

        state.openCapture(selected);
        expect(await state.copyCapturePath(selected)).toContain("could not be fully restored");
        expect(await state.exportCapture()).toContain("could not be fully restored");
        expect(await state.copyToClipboard()).toContain("could not be fully restored");
        state.regionRect = { x: 0, y: 0, width: 10, height: 10 };
        expect(await state.copyRegion()).toContain("could not be fully restored");
        expect(await state.exportedPicture()).toContain("could not be fully restored");
        expect(await state.saveEditableCopy()).toContain("could not be fully restored");
        state.openCapture(other);
        expect(await state.revealCapture(selected)).toContain("could not be fully restored");
        await state.flushPendingSave();

        expect(saveDocumentMock).not.toHaveBeenCalled();
        expect(renderMock).not.toHaveBeenCalled();
        expect(copyPngBytesToClipboard).not.toHaveBeenCalled();
        expect(writeText).not.toHaveBeenCalled();
        expect(commandsMock.revealInDir).not.toHaveBeenCalled();
        expect(startFileDrag).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("renders a legacy blur from its layer before exposing a file path", async () => {
    const state = new EditorState();
    const blur: Annotation = { kind: "blur", id: 1, radius: 8, rect: highlight.rect };
    commandsMock.listDocuments.mockResolvedValue({
      status: "ok",
      data: [record("doc-1", JSON.stringify([blur]), true, 1)],
    });
    await state.loadPersistedDocuments();
    commandsMock.revealInDir.mockResolvedValue({ status: "ok", data: null });
    expect(await state.revealCapture(stripEntry(state))).toBeNull();
    expect(renderMock).toHaveBeenCalledWith(expect.objectContaining({ path: BASE }), [blur]);
    expect(saveDocumentMock).toHaveBeenCalledOnce();
    expect(commandsMock.revealInDir).toHaveBeenCalledWith("/doc/current.png");
  });

  it("does not copy a stale path or reveal the previous render when a save fails", async () => {
    const state = new EditorState();
    await seedStrip(state);
    const selected = stripEntry(state);
    state.annotations = [highlight];
    saveDocumentMock.mockRejectedValue(new Error("disk full"));
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      expect(await state.copyCapturePath(selected)).toBe("disk full");
      expect(await state.revealCapture(selected)).toBe("disk full");
      expect(writeText).not.toHaveBeenCalled();
      expect(commandsMock.revealInDir).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders the selected workspace for Copy image after switching documents", async () => {
    const state = new EditorState();
    await seedStrip(state);
    const selected = stripEntry(state);
    state.annotations = [highlight];
    state.openCapture(stripEntry(state, "doc-2"));
    const rendered = new Uint8Array([9, 2]);
    renderMock.mockResolvedValue(rendered);
    vi.mocked(copyPngBytesToClipboard).mockResolvedValue({ status: "ok", data: null });
    expect(await state.copyCaptureImage(selected)).toBeNull();
    expect(renderMock).toHaveBeenCalledWith(expect.objectContaining({ path: BASE }), [highlight]);
    expect(copyPngBytesToClipboard).toHaveBeenCalledWith(rendered);
  });

  it("waits for the selected workspace to finish saving before revealing it", async () => {
    const state = new EditorState();
    await seedStrip(state);
    const selected = stripEntry(state);
    state.annotations = [highlight, { ...highlight, id: 2 }];
    state.selectedAnnotationId = 2;
    state.deleteSelectedAnnotation(); // Arms the debounce that switching flushes.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    saveDocumentMock.mockImplementationOnce(async (id, annotations, _bytes, dirty) => {
      await gate;
      return { status: "ok", data: record(id, annotations, dirty, 3) };
    });
    commandsMock.revealInDir.mockResolvedValue({ status: "ok", data: null });
    state.openCapture(stripEntry(state, "doc-2"));
    const revealing = state.revealCapture(selected);
    await vi.waitFor(() => expect(saveDocumentMock).toHaveBeenCalled());
    expect(commandsMock.revealInDir).not.toHaveBeenCalled();
    expect(saveDocumentMock.mock.lastCall?.[0]).toBe("doc-1");
    expect(saveDocumentMock.mock.lastCall?.[1]).toContain("highlight");
    release();
    expect(await revealing).toBeNull();
    expect(commandsMock.revealInDir).toHaveBeenCalledWith("/doc/current.png");
  });

  it("holds an edited capture's path while its creation is pending and refuses a failed create", async () => {
    const state = new EditorState();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    commandsMock.createDocument.mockImplementationOnce(async () => {
      await gate;
      return { status: "error", error: "create failed" };
    });
    const selected = state.ingestCompleted({
      mode: "region",
      title: "New",
      path: BASE,
      width: 100,
      height: 100,
    });
    state.annotations = [highlight];
    const revealing = state.revealCapture(selected);
    await Promise.resolve();
    expect(commandsMock.revealInDir).not.toHaveBeenCalled();
    release();
    expect(await revealing).toBe("create failed");
    expect(commandsMock.revealInDir).not.toHaveBeenCalled();
  });
});

describe("Recent strip entry across undo and redo", () => {
  it("control: a crop puts the cropped image into the strip entry", async () => {
    const state = await croppedState();

    expect(stripEntry(state).path).toBe(CROPPED);
    expect(state.recentCaptures.filter((entry) => entry.documentId === "doc-1")).toHaveLength(1);
  });

  it("undo across a crop puts the pre-crop image back into the strip entry", async () => {
    const state = await croppedState();
    const orderBefore = state.recentCaptures.map((entry) => entry.documentId);

    state.undo();

    const entry = stripEntry(state);
    expect(entry.path).toBe(state.currentCapture?.path);
    expect([entry.width, entry.height, entry.title]).toEqual([
      state.currentCapture?.width,
      state.currentCapture?.height,
      state.currentCapture?.title,
    ]);
    expect(entry.width).toBe(100);
    // In place: an undo is not a new capture and must not move the entry.
    expect(state.recentCaptures.map((candidate) => candidate.documentId)).toEqual(orderBefore);
  });

  it("redo puts the cropped image back", async () => {
    const state = await croppedState();
    state.undo();

    state.redo();

    const entry = stripEntry(state);
    expect([entry.path, entry.width, entry.height]).toEqual([CROPPED, 50, 40]);
  });

  it("undo across a cut puts the pre-cut image back into the strip entry", async () => {
    const state = new EditorState();
    await seedStrip(state);
    state.annotations = [highlight];
    state.cutBand = { x: 0, y: 40, width: 100, height: 20 };
    await state.applyCut();
    await settle(state);
    expect(stripEntry(state).path).toBe(CUT);

    state.undo();

    const entry = stripEntry(state);
    expect([entry.path, entry.width, entry.height]).toEqual([BASE, 100, 100]);
  });

  it("keeps the entry's saved-state fields when the image is put back", async () => {
    const state = await croppedState();
    const afterCrop = stripEntry(state);

    state.undo();

    // The snapshot predates the crop's save; its copy of these is older.
    const entry = stripEntry(state);
    expect(entry.currentPath).toBe(afterCrop.currentPath);
    expect(entry.thumbnailRevision).toBe(afterCrop.thumbnailRevision);
  });

  it("does not touch another document's entry", async () => {
    const state = await croppedState();
    const before = { ...stripEntry(state, "doc-2") };

    state.undo();

    expect(stripEntry(state, "doc-2")).toEqual(before);
  });
});

describe("export from the strip after undo across a crop", () => {
  it("renders the image the editor shows, with its annotations", async () => {
    const state = await croppedState();
    state.undo();
    await settle(state);
    renderMock.mockClear();

    await state.exportRecentCapture(stripEntry(state));

    const [capture, annotations] = renderMock.mock.calls[0];
    expect([capture.path, capture.width, capture.height]).toEqual([BASE, 100, 100]);
    expect(annotations).toEqual([highlight]);
  });

  // The second line of defence: an entry object the caller still holds from
  // before the undo (a context menu opened earlier) names the open document,
  // so it is exported as the open document.
  it("exports the open document for a stale entry of it", async () => {
    const state = await croppedState();
    const stale = { ...stripEntry(state) };
    state.undo();
    await settle(state);
    renderMock.mockClear();

    await state.exportRecentCapture(stale);

    expect(renderMock.mock.calls[0][0].path).toBe(BASE);
  });

  it("keeps the second raster and its layer together when undo runs during a batch", async () => {
    const state = await croppedState();
    const cropped = stripEntry(state);
    const croppedLayer = state.annotations;
    expect(croppedLayer[0]).toMatchObject({ rect: { x: 10, y: 10 } });

    let release!: () => void;
    const writing = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(savePngBytesNew).mockImplementationOnce(async () => {
      await writing;
      return { status: "ok", data: true };
    });
    renderMock.mockClear();
    const exporting = state.exportRecentCaptures([stripEntry(state, "doc-2"), cropped]);
    await vi.waitFor(() => expect(savePngBytesNew).toHaveBeenCalledOnce());
    state.undo();
    expect(state.annotations[0]).toMatchObject({ rect: { x: 60, y: 60 } });

    release();
    expect(await exporting).toBe("Saved 2 images to /out.");
    expect(renderMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: CROPPED }),
      croppedLayer,
    );
    await settle(state);
  });

  it("batch export does the same, and leaves the other capture alone", async () => {
    const state = await croppedState();
    const stale = { ...stripEntry(state) };
    state.undo();
    await settle(state);
    renderMock.mockClear();

    await state.exportRecentCaptures([stale, stripEntry(state, "doc-2")]);

    expect(renderMock.mock.calls.map(([capture]) => capture.path)).toEqual([
      BASE,
      "/other/base.png",
    ]);
  });
});

describe("view across undo and redo", () => {
  function annotatedTwice() {
    const state = new EditorState();
    state.openCapture(persisted());
    state.annotations = [highlight, { ...highlight, id: 2 }];
    // First history step at the fit view.
    state.selectedAnnotationId = 2;
    state.deleteSelectedAnnotation();
    return state;
  }

  it("undo of an annotation keeps the zoom and pan the user has now", () => {
    const state = annotatedTwice();
    state.setEditorZoom(2);
    state.panBy(15, -7);
    // Second history step at the zoomed view.
    state.selectedAnnotationId = 1;
    state.deleteSelectedAnnotation();

    state.undo();
    state.undo();

    expect(state.annotations).toHaveLength(2);
    expect(state.document).toMatchObject({ zoom: 2, mode: "custom", panX: 15, panY: -7 });
  });

  it("redo keeps them too", () => {
    const state = annotatedTwice();
    state.undo();
    state.setEditorZoom(2);
    state.panBy(15, -7);

    state.redo();

    expect(state.annotations).toHaveLength(1);
    expect(state.document).toMatchObject({ zoom: 2, mode: "custom", panX: 15, panY: -7 });
  });

  // A crop changes the image size, so the zoom that suited the cropped image
  // does not suit the original: there the snapshot's view is the right one.
  it("undo across a crop restores the view the pre-crop image had", async () => {
    const state = new EditorState();
    state.openCapture(persisted());
    state.setEditorZoom(0.5);
    state.panBy(3, 4);
    state.cropRect = { x: 50, y: 50, width: 50, height: 40 };
    await state.applyCrop();
    await settle(state);
    state.setEditorZoom(3);

    state.undo();

    expect(state.document).toMatchObject({ zoom: 0.5, mode: "custom", panX: 3, panY: 4 });
  });
});
