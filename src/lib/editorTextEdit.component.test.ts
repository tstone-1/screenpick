// @vitest-environment jsdom
//
// Changing the content of a placed text, on the real main page: how the field
// opens and closes, what is left in the layer and in the history, and what an
// export, a save or another document gets while it is open. Where the field lies
// on the screen needs a layout, which jsdom does not have.
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  render: vi.fn(),
  save: vi.fn(),
  copy: vi.fn(),
}));
vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));
// The document store takes its commands when it is loaded, so a spy is too late.
vi.mock("./bindings", async (original) => {
  const real = await original<typeof import("./bindings")>();
  const replaceDocumentBase = () =>
    Promise.resolve({ status: "ok", data: { basePath: "/doc-1/base.png" } });
  return { ...real, commands: { ...real.commands, replaceDocumentBase } };
});
vi.mock("./annotationRendering", async (original) => ({
  ...(await original<typeof import("./annotationRendering")>()),
  renderFlattenedPng: io.render,
}));
vi.mock("./editorCommands", async (original) => ({
  ...(await original<typeof import("./editorCommands")>()),
  toAssetUrl: (path: string) => path,
  pickPngSavePath: () => Promise.resolve("/out.png"),
  savePngBytes: () => Promise.resolve({ status: "ok", data: null }),
  copyPngBytesToClipboard: io.copy,
  saveDocument: io.save,
}));

import Page from "../routes/+page.svelte";
import { transformAnnotations, transformedSize, type ImageTransform } from "./imageTransform";
import { deserializeAnnotations, type Annotation, type TextAnnotation } from "./annotations";
import { capture as orchestration } from "./captureOrchestration.svelte";
import { commands } from "./bindings";
import { editor, type RecentCapture } from "./editor.svelte";
import { installTestCanvas } from "./testCanvas";
import { update } from "./updateState.svelte";

// Every character of a text is six pixels wide there.
installTestCanvas();

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});

const text = (id: number, patch: Partial<TextAnnotation> = {}): TextAnnotation => ({
  kind: "text",
  id,
  position: { x: 20, y: 30 },
  text: "Before",
  color: "#1c7c6d",
  fontSize: 20,
  background: true,
  backgroundOpacity: 0.5,
  measuredWidth: 36,
  ...patch,
});
const shape = (id: number, x = 100): Annotation => ({
  kind: "shape",
  id,
  shape: "rectangle",
  rect: { x, y: 80, width: 40, height: 30 },
  color: "#d73535",
  width: 2,
  fill: true,
  fillOpacity: 1,
});

let count = 0;
const capture = (patch: Partial<RecentCapture> = {}): RecentCapture => {
  const path = `/text-edit-${++count}.png`;
  return {
    mode: "region",
    title: path,
    path,
    width: 200,
    height: 150,
    assetUrl: path,
    ...patch,
  };
};

const field = () => document.querySelector<HTMLInputElement>(".text-draft-input");
const placed = () =>
  [...document.querySelectorAll(".text-annotation")].map((entry) => entry.textContent.trim());
const layer = () => editor.annotations.map((entry) => [entry.id, (entry as TextAnnotation).text]);

async function open(annotations: Annotation[] = [text(5)], id = 5, patch = {}) {
  editor.openCapture(capture(patch));
  editor.annotations = annotations;
  editor.activeTool = "select";
  editor.selectedAnnotationId = id;
  editor.setEditorZoom(1);
  await fireEvent.keyDown(document.body, { key: "Enter" });
}
const type = (value: string) => fireEvent.input(field()!, { target: { value } });
const press = (key: string) => fireEvent.keyDown(field()!, { key });

async function pointer(type: string, x: number, y: number, target = ".image-frame") {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  document.querySelector(target)!.dispatchEvent(event);
  await tick();
}
async function doubleClick(x: number, y: number, target?: string) {
  for (const type of ["pointerdown", "pointerup", "pointerdown", "pointerup", "dblclick"])
    await pointer(type, x, y, target);
}

beforeEach(async () => {
  vi.spyOn(orchestration, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  vi.spyOn(commands, "setTrayRecents").mockResolvedValue({ status: "ok", data: null });
  io.render.mockReset().mockResolvedValue(new Uint8Array());
  io.copy.mockReset().mockResolvedValue({ status: "ok", data: null });
  io.save.mockReset().mockResolvedValue({ status: "error", error: "no disk" });
  render(Page);
  await tick();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("opening the field", () => {
  it("happens on Enter, with the text in it and the focus on it", async () => {
    await open();
    expect(field()?.value).toBe("Before");
    expect(document.activeElement).toBe(field());
    expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, 6]);
  });

  it("happens on a double-click on the text", async () => {
    await open([text(5), shape(6)], 6);
    expect(field()).toBeNull();
    await doubleClick(30, 40);
    expect(field()?.value).toBe("Before");
    expect(editor.selectedAnnotationId).toBe(5);
  });

  it("does not happen on a double-click on another mark, on nothing, or beside the image", async () => {
    await open([text(5), shape(6)]);
    await press("Escape");
    await doubleClick(120, 100);
    expect(field()).toBeNull();
    await doubleClick(180, 10);
    expect(field()).toBeNull();
    editor.selectedAnnotationId = 5;
    await doubleClick(30, 40, ".canvas-stage");
    expect(field()).toBeNull();
  });

  it("leaves Enter to a focused button, and to a key that is held", async () => {
    await open();
    await press("Escape");
    await fireEvent.keyDown(document.querySelector(".tool-rail button")!, { key: "Enter" });
    expect(field()).toBeNull();
    await fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
    expect(field()).toBeNull();
    await fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    expect(field()).toBeNull();
  });

  // The frame prevents the default of a press, so the browser leaves the focus
  // on the button of the tool that was chosen before.
  it("is reached by Enter after a tool button and a press on the stage", async () => {
    await open();
    await press("Escape");
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Select"]')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    await pointer("pointerdown", 30, 40);
    await pointer("pointerup", 30, 40);
    expect(document.activeElement).toBe(document.body);
  });

  it("waits for a crop, cut or transform that is under way", async () => {
    await open();
    await press("Escape");
    editor.cropPending = true;
    expect(editor.editSelectedText()).toBe(false);
    editor.cropPending = false;
    expect(editor.editSelectedText()).toBe(true);
  });
});

describe("while the field is open", () => {
  it("shows the text once, without the selection frame, and leaves the layer alone", async () => {
    await open([text(4, { text: "Other", position: { x: 20, y: 90 } }), text(5)]);
    await type("Being typed");
    expect(placed()).toEqual(["Other"]);
    expect(document.querySelectorAll(".text-draft-input")).toHaveLength(1);
    expect(document.querySelector(".selection-outline")).toBeNull();
    expect(layer()).toEqual([
      [4, "Other"],
      [5, "Before"],
    ]);
    expect(editor.canUndo).toBe(false);
  });

  it.each([0.5, 1, 2])("puts it in the box of the placed text at zoom %d", async (zoom) => {
    await open();
    await press("Escape");
    editor.setEditorZoom(zoom);
    await tick();
    const before = document.querySelector<HTMLElement>(".text-annotation")!.style.cssText;
    expect(before).toContain(`left: ${20 * zoom}px`);
    await fireEvent.keyDown(document.body, { key: "Enter" });
    expect(document.querySelector<HTMLElement>(".text-draft")!.style.cssText).toBe(before);
    // Wide enough for the text, or the field would scroll it.
    await type("a much longer text than before");
    expect(parseFloat(field()!.style.minWidth)).toBeGreaterThan(30 * 6 * zoom);
  });

  it("turns the scrolling that shows the caret into a pan", async () => {
    await open();
    const canvas = document.querySelector<HTMLElement>(".canvas")!;
    canvas.scrollTo = vi.fn((left?: number | ScrollToOptions, top?: number) => {
      canvas.scrollLeft = Number(left);
      canvas.scrollTop = Number(top);
    });
    const pan = editor.document!.panX;
    canvas.scrollLeft = 30;
    canvas.dispatchEvent(new Event("scroll"));
    expect(canvas.scrollLeft).toBe(0);
    expect(editor.document!.panX).toBe(pan - 30);
  });
});

describe("ending the edit", () => {
  it("keeps id, order, place and style, and measures the new text", async () => {
    const texts = [text(4, { text: "Below" }), text(5), text(6, { text: "Above" })];
    await open(texts);
    await type("  After it ");
    await press("Enter");
    expect(field()).toBeNull();
    expect(editor.annotations).toEqual([
      texts[0],
      { ...texts[1], text: "After it", measuredWidth: 8 * 6 },
      texts[2],
    ]);
    expect(editor.selectedAnnotationId).toBe(5);
    expect(placed()).toEqual(["Below", "After it", "Above"]);
  });

  it("is one undo step, whatever was typed on the way", async () => {
    await open();
    for (const value of ["A", "Af", "After"]) await type(value);
    await press("Enter");
    expect(editor.historyPast).toHaveLength(1);
    editor.undo();
    expect(layer()).toEqual([[5, "Before"]]);
    editor.redo();
    expect(layer()).toEqual([[5, "After"]]);
  });

  it.each(["Before", "  Before ", "typed and taken back"])(
    "is no undo step without a change: %s",
    async (value) => {
      await open();
      await type(value);
      if (value.startsWith("typed")) await type("Before");
      await press("Enter");
      expect(editor.canUndo).toBe(false);
      expect(editor.annotations).toEqual([text(5)]);
    },
  );

  it("restores the text on Escape and keeps it selected", async () => {
    await open();
    await type("Something else");
    await press("Escape");
    expect(field()).toBeNull();
    expect(placed()).toEqual(["Before"]);
    expect(editor.canUndo).toBe(false);
    expect(editor.selectedAnnotationId).toBe(5);
  });

  it("deletes the text when it was emptied, and undo brings it back", async () => {
    await open([text(5), shape(6)]);
    await type("   ");
    await press("Enter");
    expect(layer()).toEqual([[6, undefined]]);
    expect(editor.selectedAnnotationId).toBeNull();
    expect(editor.historyPast).toHaveLength(1);
    editor.undo();
    expect(layer()[0]).toEqual([5, "Before"]);
  });

  // The shape covers the lower text. In one group it would be painted below it.
  it("keeps the next mark above the lower text when the text between is deleted", async () => {
    await open([text(4), { ...text(5), startsGroup: true }, shape(6)]);
    await type("");
    await press("Enter");
    expect(editor.annotations.map((entry) => [entry.id, entry.startsGroup])).toEqual([
      [4, undefined],
      [6, true],
    ]);
  });

  it("keeps the group a text starts", async () => {
    await open([shape(4), { ...text(5), startsGroup: true }]);
    await type("After");
    await press("Enter");
    expect(editor.annotations[1]).toMatchObject({ text: "After", startsGroup: true });
  });

  it("commits when the field loses the focus or the stage is pressed", async () => {
    await open();
    await type("By blur");
    await fireEvent.blur(field()!);
    expect(layer()).toEqual([[5, "By blur"]]);

    await open([text(5), shape(6)]);
    await type("By press");
    // Without a blur: the prevented default can leave the focus in the field.
    await pointer("pointerdown", 120, 100);
    expect(layer()[0]).toEqual([5, "By press"]);
    expect(editor.selectedAnnotationId).toBe(6);
  });

  it("works on a text that was moved by a turn, a flip and a resize", async () => {
    let size = { width: 200, height: 150 };
    let layerNow: Annotation[] = [text(5)];
    const steps: ImageTransform[] = [
      { kind: "rotate-right" },
      { kind: "flip-horizontal" },
      { kind: "resize", width: 95, height: 127 },
    ];
    for (const step of steps) {
      layerNow = transformAnnotations(layerNow, size, step);
      size = transformedSize(size, step);
    }
    const moved = layerNow[0] as TextAnnotation;
    expect(moved.position).not.toEqual(text(5).position);
    expect(moved.fontSize).not.toBe(20);
    await open(layerNow, 5, size);
    await type("Next");
    await press("Enter");
    expect(editor.annotations).toEqual([{ ...moved, text: "Next", measuredWidth: 4 * 6 }]);
  });
});

describe("handing the image out while the field is open", () => {
  const rendered = () =>
    (io.render.mock.lastCall![1] as Annotation[]).map((entry) => (entry as TextAnnotation).text);

  it.each([
    ["Export", () => editor.exportCapture()],
    ["Copy", () => editor.copyToClipboard()],
    ["the Recent menu", () => editor.copyCaptureImage(editor.document!.capture)],
    ["a batch", () => editor.exportRecentCaptures([editor.document!.capture])],
  ])("gives %s the new text, once", async (name, action) => {
    if (name === "a batch")
      vi.spyOn(await import("./editorCommands"), "pickDirectory").mockResolvedValue("/out");
    await open();
    await type("After");
    await action();
    expect(rendered()).toEqual(["After"]);
    expect(layer()).toEqual([[5, "After"]]);
    expect(editor.historyPast).toHaveLength(1);
  });

  it("saves the old text when a save falls into the edit, and the new one before a quit", async () => {
    vi.useFakeTimers();
    try {
      await open([text(5), shape(6)], 6, { documentId: "doc-1", currentPath: "/current.png" });
      const saved = () =>
        deserializeAnnotations(io.save.mock.lastCall![1] as string).map(
          (entry) => (entry as TextAnnotation).text,
        );
      // A change of the shape has started the timer; the text is opened before
      // it runs out.
      editor.updateSelectedAnnotation({ width: 5 });
      editor.selectedAnnotationId = 5;
      editor.editSelectedText();
      editor.updateTextDraft("Half ty");
      await vi.advanceTimersByTimeAsync(600);
      expect(rendered()).toEqual(["Before", undefined]);
      expect(saved()).toEqual(["Before", undefined]);
      expect(editor.textDraft?.text).toBe("Half ty");

      editor.updateTextDraft("Half typed");
      await editor.flushPendingSave();
      expect(saved()).toEqual(["Half typed", undefined]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("commits into its own document when another one is opened", async () => {
    await open();
    const first = editor.document!.capture;
    await type("After");
    editor.openCapture(capture());
    expect(editor.annotations).toEqual([]);
    expect(editor.textDraft).toBeNull();
    editor.openCapture(first);
    expect(layer()).toEqual([[5, "After"]]);
    expect(editor.historyPast).toHaveLength(1);
  });
});

describe("a new text", () => {
  beforeEach(async () => {
    editor.openCapture(capture());
    editor.setEditorZoom(1);
    editor.activeTool = "text";
    await tick();
  });
  const texts = () => layer().map(([, value]) => value);

  it("is not lost when a second one was placed before it", async () => {
    await pointer("pointerdown", 20, 20);
    await pointer("pointerup", 20, 20);
    await type("One");
    await pointer("pointerdown", 80, 80);
    await pointer("pointerup", 80, 80);
    await type("Two");
    // What a click on Undo or Export does first.
    await fireEvent.blur(field()!);
    expect(texts()).toEqual(["One", "Two"]);
  });

  it("survives a blur that the placing press itself causes", async () => {
    await pointer("pointerdown", 20, 20);
    await pointer("pointerup", 20, 20);
    await type("One");
    await pointer("pointerdown", 80, 80);
    await fireEvent.blur(field()!);
    expect(editor.textDraft).toMatchObject({ text: "", position: { x: 80, y: 80 } });
  });

  it("is kept when a capture opens while it is being typed", async () => {
    const first = editor.document!.capture;
    await pointer("pointerdown", 20, 20);
    await type("One");
    editor.openCapture(capture());
    editor.openCapture(first);
    expect(texts()).toEqual(["One"]);
  });
});
