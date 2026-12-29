// @vitest-environment jsdom
//
// The rectangle tools share one drag. Each case runs for all of them through the
// stage, so that a tool missing from the registry or from Escape shows up too.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";

import EditorStage from "./EditorStage.svelte";
import { editor, type RecentCapture } from "./editor.svelte";

const TOOLS = ["shape", "highlight", "blur", "pixelate"] as const;

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});

afterEach(() => {
  cleanup();
});

const capture: RecentCapture = {
  mode: "region",
  title: "Drag",
  path: "/drag.png",
  width: 200,
  height: 150,
  assetUrl: "asset://drag.png",
};

function send(type: string, x: number, y: number, extra: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    ...extra,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  document.querySelector(".image-frame")!.dispatchEvent(event);
}

function drag(from: [number, number], to: [number, number]) {
  send("pointerdown", ...from);
  send("pointermove", ...to);
  send("pointerup", ...to);
}

const drafts = () => [
  editor.shapeDraft,
  editor.highlightDraft,
  editor.blurDraft,
  editor.pixelateDraft,
  editor.shapeDragStart,
  editor.highlightDragStart,
  editor.blurDragStart,
  editor.pixelateDragStart,
];
const NONE = Array(8).fill(null);

describe.each(TOOLS)("rectangle drag with %s", (tool) => {
  beforeEach(() => {
    editor.openCapture(capture);
    editor.annotations = [];
    editor.historyPast = [];
    editor.activeTool = tool;
    render(EditorStage);
  });

  it.each([
    ["down right", [20, 30], [80, 70]],
    ["up left", [80, 70], [20, 30]],
    ["up right", [20, 70], [80, 30]],
    ["down left", [80, 30], [20, 70]],
  ] as const)("commits the same rectangle dragged %s", (_name, from, to) => {
    drag([...from], [...to]);
    expect(editor.annotations).toHaveLength(1);
    expect(editor.annotations[0]).toMatchObject({
      kind: tool,
      rect: { x: 20, y: 30, width: 60, height: 40 },
    });
    expect(editor.historyPast).toHaveLength(1);
    expect(drafts()).toEqual(NONE);
    // Only a placed shape is selected; the others stay ready for the next one.
    expect(editor.activeTool).toBe(tool === "shape" ? "select" : tool);
  });

  it("stops at the image edges when dragged out of it", () => {
    drag([150, 100], [900, 900]);
    expect(editor.annotations[0]).toMatchObject({
      rect: { x: 150, y: 100, width: 50, height: 50 },
    });
    editor.annotations = [];
    editor.activeTool = tool;
    drag([50, 40], [-300, -300]);
    expect(editor.annotations[0]).toMatchObject({ rect: { x: 0, y: 0, width: 50, height: 40 } });
  });

  it.each([
    [3, 60, 0],
    [60, 3, 0],
    [4, 4, 1],
  ])("a drag of %i x %i commits %i", (width, height, count) => {
    drag([20, 20], [20 + width, 20 + height]);
    expect(editor.annotations).toHaveLength(count);
    expect(editor.historyPast).toHaveLength(count);
    expect(drafts()).toEqual(NONE);
  });

  it.each(["pointercancel", "Escape"])("%s drops the drag, and the release after it", (how) => {
    send("pointerdown", 20, 20);
    send("pointermove", 80, 80);
    expect(drafts()).not.toEqual(NONE);
    if (how === "Escape") expect(editor.cancelActiveGesture()).toBe(true);
    else send("pointercancel", 80, 80);
    expect(drafts()).toEqual(NONE);
    send("pointermove", 90, 90);
    send("pointerup", 90, 90);
    expect(editor.annotations).toEqual([]);
    expect(editor.historyPast).toEqual([]);
  });

  it("ignores the right button", () => {
    send("pointerdown", 20, 20, { button: 2 });
    expect(drafts()).toEqual(NONE);
  });

  it("Shift draws a square with the shape tool only", () => {
    send("pointerdown", 20, 20);
    send("pointermove", 80, 50, { shiftKey: true });
    send("pointerup", 80, 50);
    expect(editor.annotations[0]).toMatchObject({
      rect: { width: 60, height: tool === "shape" ? 60 : 30 },
    });
  });
});
