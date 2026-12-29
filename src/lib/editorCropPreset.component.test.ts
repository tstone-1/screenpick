// @vitest-environment jsdom
//
// The presets of the crop tool, through the stage and the properties panel.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";

const cropCapture = vi.hoisted(() => vi.fn());
vi.mock("./bindings", () => ({ commands: { cropCapture } }));
vi.mock("./editorCommands", async (original) => ({
  ...(await original<typeof import("./editorCommands")>()),
  toAssetUrl: (path: string) => path,
}));
vi.mock("./diagnosticsLog", () => ({ logWarn: vi.fn(), logError: vi.fn() }));
vi.mock("./imageTransformRendering", () => ({
  transformedImage: () =>
    Promise.resolve({
      mode: "import",
      title: "Rotated",
      path: "/turned.png",
      width: 150,
      height: 200,
    }),
  orientPastedSections: (annotations: unknown) => Promise.resolve(annotations),
}));

import EditorStage from "./EditorStage.svelte";
import ToolProperties from "./ToolProperties.svelte";
import { editor } from "./editor.svelte";

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});

let test = 0;
beforeEach(() => {
  const path = `/preset-${++test}.png`;
  editor.openCapture({
    mode: "region",
    title: "Preset",
    path,
    width: 200,
    height: 150,
    assetUrl: path,
  });
  editor.activeTool = "crop";
  editor.cropPreset = "free";
  render(EditorStage);
  render(ToolProperties);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function send(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  document.querySelector(".image-frame")!.dispatchEvent(event);
}
function drag(from: [number, number], to: [number, number]) {
  send("pointerdown", ...from);
  send("pointermove", ...to);
  const draft = { ...editor.cropDraft };
  send("pointerup", ...to);
  return draft;
}
const presets = () => [
  ...document.querySelectorAll<HTMLButtonElement>('[aria-label="Aspect ratio"] button'),
];
async function choose(name: string) {
  presets()
    .find((button) => button.textContent.trim() === name)!
    .click();
  await tick();
}

describe("crop presets", () => {
  it("shows the five of them, one pressed", async () => {
    expect(presets().map((button) => button.textContent.trim())).toEqual([
      "Free",
      "1:1",
      "4:3",
      "16:9",
      "Screen",
    ]);
    await choose("4:3");
    const pressed = presets().filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed.map((button) => button.textContent.trim())).toEqual(["4:3"]);
    expect(presets().every((button) => button.title)).toBe(true);
  });

  it("free takes the frame as drawn", () => {
    const rect = { x: 20, y: 30, width: 60, height: 41 };
    expect(drag([80, 71], [20, 30])).toEqual(rect);
    expect(editor.cropRect).toEqual(rect);
  });

  it("holds the ratio while drawing and after it, at the edge too", async () => {
    await choose("1:1");
    const rect = { x: 150, y: 100, width: 50, height: 50 };
    expect(drag([150, 100], [900, 900])).toEqual(rect);
    expect(editor.cropRect).toEqual(rect);
    drag([50, 40], [-300, -300]);
    expect(editor.cropRect).toEqual({ x: 10, y: 0, width: 40, height: 40 });
  });

  it("takes the ratio of the screen", async () => {
    vi.stubGlobal("screen", { width: 1000, height: 2000 });
    await choose("Screen");
    drag([10, 10], [50, 12]);
    expect(editor.cropRect).toEqual({ x: 10, y: 10, width: 40, height: 80 });
  });

  it("fits a frame that is there, and free leaves it", async () => {
    drag([20, 20], [120, 70]);
    await choose("1:1");
    expect(editor.cropRect).toEqual({ x: 45, y: 20, width: 50, height: 50 });
    await choose("Free");
    expect(editor.cropRect).toEqual({ x: 45, y: 20, width: 50, height: 50 });
  });

  it("crops exactly the frame shown", async () => {
    cropCapture.mockResolvedValue({ status: "error", error: "stop" });
    await choose("16:9");
    drag([199, 149], [3, 90]);
    const { x, y, width, height } = editor.cropRect!;
    await editor.applyCrop();
    expect(cropCapture.mock.calls[0].slice(1)).toEqual([x, y, width, height]);
  });

  it("after a rotate the frame is gone and the preset stays", async () => {
    await choose("4:3");
    drag([20, 20], [100, 100]);
    expect(await editor.transformImage({ kind: "rotate-right" })).toContain("150 × 200");
    expect(editor.cropRect).toBeNull();
    expect(editor.cropDraft).toBeNull();
    expect(editor.cropPreset).toBe("4:3");
    // The next frame knows the new size of the image.
    // The new image may have been fitted to the window by now, or not yet.
    editor.document!.zoom = 1;
    drag([10, 10], [500, 500]);
    expect(editor.cropRect).toEqual({ x: 10, y: 10, width: 140, height: 105 });
  });
});
