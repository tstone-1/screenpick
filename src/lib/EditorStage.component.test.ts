// @vitest-environment jsdom
//
// The codebase had zero Svelte component
// tests (vitest.config.ts was node-env only), so pointer/event wiring on the
// biggest interactive component had no test harness at all. This is the
// first component test — see vitest.config.ts for how the jsdom environment
// is scoped to just `*.component.test.ts` files via the `@vitest-environment`
// docblock above (Vitest 4 removed `environmentMatchGlobs`, the glob-based
// mechanism referenced in the review; Vitest 5 keeps the docblock).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";

import EditorStage from "./EditorStage.svelte";
import { editor, type RecentCapture } from "./editor.svelte";

// jsdom's pointer capture knows one mouse and throws NotFoundError for every
// other pointer id (since 31.3; before that it had none), so a gesture the test
// dispatches would stop before the tool logic runs. Always replace it: stubs
// installed only when the method is missing stopped applying with 31.3.
beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});

afterEach(() => {
  cleanup();
});

// A MouseEvent carries every field EditorStage's handlers actually read
// (button/clientX/clientY); `pointerId` is stapled on top since the handlers
// pass it straight through to the polyfilled set/releasePointerCapture calls
// above, which ignore it. Avoids depending on jsdom's absent PointerEvent
// constructor.
function pointerEvent(
  type: "pointerdown" | "pointermove" | "pointerup",
  init: { clientX: number; clientY: number; button?: number; pointerId?: number },
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

function testCapture(): RecentCapture {
  return {
    mode: "region",
    title: "Component Test Capture",
    path: "/component-test.png",
    width: 200,
    height: 150,
    assetUrl: "asset://component-test.png",
  };
}

describe("EditorStage", () => {
  beforeEach(() => {
    // `editor` is the real module singleton (EditorStage imports it directly,
    // not via props), so each test opens a fresh in-memory capture rather
    // than relying on cross-test isolation of shared state.
    editor.openCapture(testCapture());
    editor.activeTool = "select";
    editor.annotations = [];
  });

  it("mounts and renders the capture frame", () => {
    const { container } = render(EditorStage);

    const frame = container.querySelector(".image-frame");
    expect(frame).not.toBeNull();

    const img = container.querySelector("img.capture-preview");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("asset://component-test.png");
  });

  it("selects a rectangle in either direction and moves a pasted section", () => {
    editor.activeTool = "region";
    const { container } = render(EditorStage);
    const frame = container.querySelector(".image-frame")!;
    frame.dispatchEvent(pointerEvent("pointerdown", { clientX: 80, clientY: 70 }));
    frame.dispatchEvent(pointerEvent("pointermove", { clientX: 20, clientY: 30 }));
    frame.dispatchEvent(pointerEvent("pointerup", { clientX: 20, clientY: 30 }));
    expect(editor.regionRect).toEqual({ x: 20, y: 30, width: 60, height: 40 });
    editor.regionClipboard = { rect: editor.regionRect!, dataUrl: "data:image/png;base64,AQID" };
    editor.pasteRegion();
    frame.dispatchEvent(pointerEvent("pointerdown", { clientX: 40, clientY: 50 }));
    frame.dispatchEvent(pointerEvent("pointermove", { clientX: 90, clientY: 80 }));
    frame.dispatchEvent(pointerEvent("pointerup", { clientX: 90, clientY: 80 }));
    expect(editor.selectedAnnotationBounds).toEqual({ x: 86, y: 76, width: 60, height: 40 });
    editor.undo();
    expect(editor.annotations[0]).toMatchObject({ rect: { x: 36, y: 46 } });
  });

  it("pen tool pointerdown/move/up produces exactly one committed stroke and stays on the pen tool", () => {
    editor.activeTool = "pen";

    const { container } = render(EditorStage);
    const frame = container.querySelector(".image-frame");
    expect(frame).not.toBeNull();

    frame!.dispatchEvent(pointerEvent("pointerdown", { clientX: 10, clientY: 10, pointerId: 1 }));
    frame!.dispatchEvent(pointerEvent("pointermove", { clientX: 40, clientY: 40, pointerId: 1 }));
    frame!.dispatchEvent(pointerEvent("pointerup", { clientX: 40, clientY: 40, pointerId: 1 }));

    expect(editor.annotations).toHaveLength(1);
    expect(editor.annotations[0]?.kind).toBe("pen");
    expect(editor.activeTool).toBe("pen");
  });

  // Only a left press places a new draft, so only a left press may swallow the
  // blur of the old one. A right press leaves the draft where it is, and its
  // blur has to commit it.
  it("commits an open text draft when a right press on the canvas blurs it", async () => {
    editor.activeTool = "text";
    const { container } = render(EditorStage);
    const frame = container.querySelector(".image-frame")!;

    frame.dispatchEvent(pointerEvent("pointerdown", { clientX: 20, clientY: 20 }));
    expect(editor.textDraft).not.toBeNull();
    editor.textDraft!.text = "Hello";
    await tick();
    const input = container.querySelector<HTMLInputElement>(".text-draft-input");
    expect(input).not.toBeNull();

    frame.dispatchEvent(pointerEvent("pointerdown", { clientX: 60, clientY: 60, button: 2 }));
    input!.dispatchEvent(new FocusEvent("blur"));

    expect(editor.textDraft).toBeNull();
    expect(editor.annotations).toHaveLength(1);
    expect(editor.annotations[0]).toMatchObject({ kind: "text", text: "Hello" });
  });

  describe("trackpad and wheel", () => {
    // jsdom has no layout: an 800x600 stage at 100,50, so its center is 500,350.
    // The 200x150 capture is 800x600 at zoom 4 and fits exactly there.
    function mountStage(width = 800, height = 600): HTMLElement {
      const { container } = render(EditorStage);
      const stage = container.querySelector<HTMLElement>(".canvas-stage")!;
      Object.defineProperty(stage, "clientWidth", { value: width });
      Object.defineProperty(stage, "clientHeight", { value: height });
      stage.getBoundingClientRect = () => new DOMRect(100, 50, width, height);
      // The editor is shared, so the previous test's pan would still be set.
      editor.setFitZoom();
      return stage;
    }

    function wheel(stage: HTMLElement, init: WheelEventInit): WheelEvent {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
      stage.dispatchEvent(event);
      return event;
    }

    function pinch(stage: HTMLElement, type: string, scale: number, x = 500, y = 350): Event {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX: x, clientY: y });
      stage.dispatchEvent(event);
      return event;
    }

    function hold(type: "pointerdown" | "pointerup", buttons: number) {
      window.dispatchEvent(new MouseEvent(type, { buttons }));
    }

    const view = () => {
      const { zoom, panX, panY } = editor.document!;
      return { zoom, panX, panY };
    };

    it("pans an overflowing image against the scroll delta", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(4);
      expect(wheel(stage, { deltaX: 30, deltaY: 20 }).defaultPrevented).toBe(true);
      expect(view()).toEqual({ zoom: 4, panX: -30, panY: -20 });
    });

    it("pans sideways on Shift+wheel", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(4);
      wheel(stage, { deltaY: 20, shiftKey: true });
      expect(view()).toMatchObject({ panX: -20, panY: 0 });
    });

    it("scrolls only along the axis that overflows", () => {
      const stage = mountStage(800, 100);
      editor.setEditorZoom(1);
      wheel(stage, { deltaX: 30, deltaY: 20 });
      expect(view()).toMatchObject({ panX: 0, panY: -20 });
    });

    it("gives a mouse wheel notch 10% and a pinch delta its own size", () => {
      const stage = mountStage();
      editor.setEditorZoom(1);
      wheel(stage, { deltaY: -100, ctrlKey: true, clientX: 500, clientY: 350 });
      expect(view().zoom).toBeCloseTo(1.1, 10);
      wheel(stage, { deltaY: 100, ctrlKey: true, clientX: 500, clientY: 350 });
      expect(view().zoom).toBeCloseTo(1, 10);
      // Below half a percent, which rounding to whole percents would drop.
      wheel(stage, { deltaY: -0.4, ctrlKey: true, clientX: 500, clientY: 350 });
      expect(view().zoom).toBeCloseTo(Math.exp(0.004), 10);
    });

    it("keeps the image point under the pointer while pinching", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(2);
      // Stage center is 250,150; the pointer is 60 right of it and 40 above.
      const imagePoint = () => {
        const { zoom, panX, panY } = view();
        return { x: (60 - panX) / zoom, y: (-40 - panY) / zoom };
      };
      const before = imagePoint();
      expect(pinch(stage, "gesturestart", 1, 310, 110).defaultPrevented).toBe(true);
      pinch(stage, "gesturechange", 1.2, 310, 110);
      pinch(stage, "gesturechange", 1.5, 310, 110);
      // Scale counts from the start of the pinch: 2 * 1.5, not 2 * 1.2 * 1.5.
      expect(view().zoom).toBe(3);
      expect(view().panX).not.toBe(0);
      expect(imagePoint().x).toBeCloseTo(before.x, 10);
      expect(imagePoint().y).toBeCloseTo(before.y, 10);
      pinch(stage, "gestureend", 1.5);
      pinch(stage, "gesturechange", 1);
      expect(view().zoom).toBe(3);
    });

    // WebView2 reports a pinch as many small Ctrl+wheel deltas, see EditorStage.
    it("follows a long Ctrl+wheel pinch around the pointer, and back again", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(2);
      // Stage center is 250,150; the pointer is 60 right of it and 40 above.
      const pinchBy = (deltaY: number) => {
        for (let i = 0; i < 100; i++) {
          const init = { deltaY, ctrlKey: true, clientX: 310, clientY: 110 };
          expect(wheel(stage, init).defaultPrevented).toBe(true);
        }
      };
      pinchBy(-0.4);
      const ratio = Math.exp(0.4);
      expect(view().zoom).toBeCloseTo(2 * ratio, 10);
      expect(view().panX).toBeCloseTo(60 * (1 - ratio), 10);
      expect(view().panY).toBeCloseTo(-40 * (1 - ratio), 10);
      pinchBy(0.4);
      expect(view().zoom).toBeCloseTo(2, 10);
      expect(view().panX).toBeCloseTo(0, 10);
      expect(view().panY).toBeCloseTo(0, 10);
    });

    it("recenters and stops at the zoom limits on Ctrl+wheel too", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(4);
      editor.panBy(-200, -150);
      expect(view().panX).not.toBe(0);
      const notches = (count: number, deltaY: number) => {
        for (let i = 0; i < count; i++) {
          wheel(stage, { deltaY, ctrlKey: true, clientX: 380, clientY: 230 });
        }
      };
      notches(15, 100);
      expect(view().zoom).toBeCloseTo(4 / 1.1 ** 15, 10);
      expect(view()).toMatchObject({ panX: 0, panY: 0 });
      notches(60, 100);
      expect(view().zoom).toBe(0.05);
      notches(60, -100);
      expect(view().zoom).toBe(4);
    });

    it("does not swap the axes when Shift+wheel already scrolls sideways", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(4);
      wheel(stage, { deltaX: 20, deltaY: 5, shiftKey: true });
      expect(view()).toMatchObject({ panX: -20, panY: -5 });
    });

    it("recenters the image when a pinch makes it fit, and stops at the zoom limits", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(4);
      editor.panBy(-200, -150);
      pinch(stage, "gesturestart", 1, 380, 230);
      pinch(stage, "gesturechange", 0.25, 380, 230);
      expect(view()).toEqual({ zoom: 1, panX: 0, panY: 0 });
      pinch(stage, "gesturechange", 0.0001);
      expect(view().zoom).toBe(0.05);
      pinch(stage, "gesturechange", 100);
      expect(view().zoom).toBe(4);
    });

    it("ignores a pinch that began with the button held, and a press during a pinch", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(2);
      hold("pointerdown", 1);
      pinch(stage, "gesturestart", 1);
      hold("pointerup", 0);
      pinch(stage, "gesturechange", 1.5);
      expect(view().zoom).toBe(2);
      pinch(stage, "gestureend", 1.5);

      pinch(stage, "gesturestart", 1);
      hold("pointerdown", 1);
      pinch(stage, "gesturechange", 1.5);
      expect(view().zoom).toBe(2);
      hold("pointerup", 0);
      pinch(stage, "gestureend", 1.5);
    });

    it("leaves the view alone while a pointer button is held", () => {
      const stage = mountStage(300, 200);
      editor.setEditorZoom(3);
      const before = view();
      hold("pointerdown", 1);
      wheel(stage, { deltaY: 20 });
      wheel(stage, { deltaY: -20, ctrlKey: true });
      pinch(stage, "gesturestart", 1);
      pinch(stage, "gesturechange", 1.2);
      pinch(stage, "gestureend", 1.2);
      expect(view()).toEqual(before);
      hold("pointerup", 0);
      wheel(stage, { deltaY: 20 });
      expect(view().panY).toBe(-20);
    });
  });
});
