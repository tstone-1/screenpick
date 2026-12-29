// @vitest-environment jsdom
//
// The number a new step gets, after everything that can change the page, and
// the marker's gesture, stage drawing and properties.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";

const cropCapture = vi.hoisted(() => vi.fn());
vi.mock("./bindings", () => ({ commands: { cropCapture } }));
vi.mock("./editorCommands", async (original) => ({
  ...(await original<typeof import("./editorCommands")>()),
  toAssetUrl: (path: string) => path,
}));

import {
  STEP_NUMBER_MAX,
  annotationHitTest,
  cropAnnotations,
  deserializeAnnotations,
  nextStepNumber,
  serializeAnnotations,
  type StepAnnotation,
} from "./annotations";
import EditorStage from "./EditorStage.svelte";
import ToolProperties from "./ToolProperties.svelte";
import { editor, type RecentCapture } from "./editor.svelte";

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});

const capture = (path: string, width = 200, height = 150): RecentCapture => ({
  mode: "region",
  title: path,
  path,
  width,
  height,
  assetUrl: `asset://${path}`,
});

let test = 0;
beforeEach(() => {
  // A path of its own: a document opened before comes back with its annotations.
  editor.openCapture(capture(`/step-${++test}.png`));
  editor.activeTool = "step";
  render(EditorStage);
});
afterEach(() => {
  cleanup();
});

function send(type: string, x: number, y: number, button = 0) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button });
  Object.defineProperty(event, "pointerId", { value: 1 });
  document.querySelector(".image-frame")!.dispatchEvent(event);
}
function place(x = 50, y = 50) {
  editor.activeTool = "step";
  send("pointerdown", x, y);
  send("pointerup", x, y);
}
const steps = () => editor.annotations.filter((a): a is StepAnnotation => a.kind === "step");
const numbers = () => steps().map((step) => step.number);
function select(number: number) {
  editor.activeTool = "select";
  editor.selectedAnnotationId = steps().find((step) => step.number === number)!.id;
}

describe("the next step number", () => {
  beforeEach(() => {
    place(40);
    place(90);
    place(140);
  });

  it("goes up with each placement and the tool stays active", () => {
    expect(numbers()).toEqual([1, 2, 3]);
    expect(editor.activeTool).toBe("step");
    expect(editor.nextStep).toBe(4);
  });

  it("goes back with undo and forward with redo", () => {
    editor.undo();
    editor.undo();
    expect(editor.nextStep).toBe(2);
    editor.redo();
    expect(editor.nextStep).toBe(3);
    place();
    expect(numbers()).toEqual([1, 2, 3]);
  });

  it("is given out again after the last marker is deleted", () => {
    select(3);
    editor.deleteSelectedAnnotation();
    place();
    expect(numbers()).toEqual([1, 2, 3]);
  });

  it("does not fill the gap of a deleted marker in the middle", () => {
    select(2);
    editor.deleteSelectedAnnotation();
    place();
    expect(numbers()).toEqual([1, 3, 4]);
    editor.undo();
    editor.undo();
    expect(numbers()).toEqual([1, 2, 3]);
    expect(editor.nextStep).toBe(4);
  });

  it("starts at 1 again when all are gone", () => {
    for (const number of numbers()) {
      select(number);
      editor.deleteSelectedAnnotation();
    }
    expect(editor.nextStep).toBe(1);
  });

  it("follows an edited number", () => {
    select(1);
    editor.updateSelectedAnnotation({ number: 10 });
    place();
    expect(numbers()).toEqual([10, 2, 3, 11]);
    editor.undo();
    editor.undo();
    expect(editor.nextStep).toBe(4);
  });

  it("belongs to the document", () => {
    const path = editor.document!.capture.path;
    editor.openCapture(capture(`${path}-other.png`));
    expect(editor.nextStep).toBe(1);
    place();
    expect(numbers()).toEqual([1]);
    editor.openCapture(capture(path));
    expect(editor.nextStep).toBe(4);
  });

  it("ignores a step a crop removed, and counts it again after undo", async () => {
    cropCapture.mockResolvedValue({ status: "ok", data: capture("/cropped.png", 115, 150) });
    editor.activeTool = "crop";
    editor.cropRect = { x: 0, y: 0, width: 115, height: 150 };
    expect(await editor.applyCrop()).toContain("created.");
    expect(numbers()).toEqual([1, 2]);
    expect(editor.nextStep).toBe(3);
    editor.undo();
    expect(editor.nextStep).toBe(4);
  });

  it("continues in a restored layer and ends at the maximum", () => {
    const restored = deserializeAnnotations(serializeAnnotations(editor.annotations));
    expect(restored).toEqual(editor.annotations);
    expect(nextStepNumber(restored)).toBe(4);
    editor.annotations = [{ ...steps()[0], number: STEP_NUMBER_MAX }];
    place();
    expect(numbers()).toEqual([STEP_NUMBER_MAX, STEP_NUMBER_MAX]);
  });
});

describe("placing a step", () => {
  it("follows the pointer until the release, with one undo step", () => {
    const before = editor.historyPast.length;
    send("pointerdown", 30, 30);
    send("pointermove", 60, 70);
    expect(editor.annotations).toEqual([]);
    send("pointerup", 60, 70);
    expect(steps()[0]).toMatchObject({
      position: { x: 60, y: 70 },
      number: 1,
      radius: editor.stepRadius,
      color: editor.penColor,
    });
    expect(editor.historyPast).toHaveLength(before + 1);
  });

  it.each(["Escape", "pointercancel"])("%s drops it and uses up no number", (how) => {
    send("pointerdown", 30, 30);
    if (how === "Escape") expect(editor.cancelActiveGesture()).toBe(true);
    else send("pointercancel", 30, 30);
    send("pointerup", 30, 30);
    expect(editor.annotations).toEqual([]);
    expect(editor.nextStep).toBe(1);
  });

  it("ignores the right button", () => {
    send("pointerdown", 30, 30, 2);
    expect(editor.stepDraft).toBeNull();
  });

  it("is drawn on the stage, moved with Select and hit in the circle only", async () => {
    place(60, 60);
    await tick();
    expect(document.querySelector(".annotation-layer circle")).not.toBeNull();
    expect(document.querySelector(".step-number")?.textContent).toBe("1");
    editor.activeTool = "select";
    send("pointerdown", 60, 60);
    send("pointermove", 80, 65);
    send("pointerup", 80, 65);
    const [step] = steps();
    expect(step.position).toEqual({ x: 80, y: 65 });
    expect(editor.selectedAnnotationBounds).toEqual({ x: 60, y: 45, width: 40, height: 40 });
    expect(annotationHitTest(step, { x: 99, y: 65 }, 0)).toBe(true);
    // The corner of the bounding square.
    expect(annotationHitTest(step, { x: 98, y: 83 }, 0)).toBe(false);
    expect(cropAnnotations([step], 30, 20, 100, 100)[0]).toMatchObject({
      position: { x: 50, y: 45 },
    });
  });
});

describe("step properties", () => {
  const field = () => document.querySelector<HTMLInputElement>('input[type="number"]')!;
  const type = (value: string) => {
    field().value = value;
    field().dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("shows the next number while the tool is active", async () => {
    render(ToolProperties);
    const shown = () => document.querySelector(".next-step strong")?.textContent;
    expect(shown()).toBe("1");
    place();
    await tick();
    expect(shown()).toBe("2");
  });

  it("applies a typed number as one undo step and refuses others", async () => {
    place(40);
    select(1);
    render(ToolProperties);
    expect(field().labels?.[0].textContent).toContain("Number");
    const before = editor.historyPast.length;
    type("1");
    type("12");
    expect(numbers()).toEqual([12]);
    for (const refused of ["", "0", "-3", "1.5", "1000"]) type(refused);
    expect(numbers()).toEqual([12]);
    field().dispatchEvent(new Event("blur"));
    await tick();
    expect(field().value).toBe("12");
    expect(editor.historyPast).toHaveLength(before + 1);
    editor.undo();
    expect(numbers()).toEqual([1]);
  });

  // The press selects the other marker before the field loses the focus.
  it("does not renumber the marker that is clicked while the field is open", async () => {
    place(40);
    place(140);
    select(1);
    render(ToolProperties);
    type("7");
    send("pointerdown", 140, 50);
    await tick();
    field().dispatchEvent(new Event("change", { bubbles: true }));
    field().dispatchEvent(new Event("blur"));
    expect(numbers()).toEqual([7, 2]);
    expect(field().value).toBe("2");
  });

  it("changes radius and color of the selected marker only", () => {
    place(40);
    place(140);
    select(2);
    editor.updateSelectedAnnotation({ radius: 33 });
    editor.updateSelectedAnnotation({ color: "#f0b429" });
    expect(steps().map(({ radius, color }) => [radius, color])).toEqual([
      [20, "#d73535"],
      [33, "#f0b429"],
    ]);
  });
});
