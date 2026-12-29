// @vitest-environment jsdom
//
// The color picker reads a canvas that needs the decoded capture, so a sample
// can arrive after the pointer has moved on, left the image, or the document
// has changed. jsdom, because `$state` is only real in the client runtime.
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadImage = vi.hoisted(() => vi.fn());
vi.mock("./bindings", () => ({ commands: {} }));
vi.mock("./editorCommands", async (original) => ({
  ...(await original<typeof import("./editorCommands")>()),
  loadImage,
}));

import { EditorState, type RecentCapture } from "./editor.svelte";
import { asImage, installTestCanvas, type Pixels } from "./testCanvas";

installTestCanvas();

// Every pixel has a color of its own: red counts the columns, green the rows.
const WIDTH = 40;
const HEIGHT = 30;
function gradient(blue: number): Pixels {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < WIDTH * HEIGHT; i++)
    data.set([i % WIDTH, Math.floor(i / WIDTH), blue, 255], i * 4);
  return { width: WIDTH, height: HEIGHT, data };
}
const hex = (...channels: number[]) =>
  `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

const capture = (path: string): RecentCapture => ({
  mode: "region",
  title: path,
  path,
  width: WIDTH,
  height: HEIGHT,
  assetUrl: path,
});

const at = (x: number, y: number) =>
  ({ clientX: x, clientY: y, button: 0, preventDefault: () => {} }) as PointerEvent;

// The loads that are under way, in the order they were started.
let loads: { url: string; finish: () => void; fail: () => void }[];
let editor: EditorState;

async function settled() {
  await new Promise((resolve) => setTimeout(resolve));
}

beforeEach(() => {
  loads = [];
  loadImage.mockReset().mockImplementation(
    (url: string) =>
      new Promise((resolve, reject) => {
        loads.push({
          url,
          finish: () => resolve(asImage(gradient(url === "/two.png" ? 200 : 100))),
          fail: () => reject(new Error("no image")),
        });
      }),
  );
  editor = new EditorState();
  editor.openCapture(capture("/one.png"));
  editor.activeTool = "color";
  editor.imageFrame = {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  } as unknown as HTMLDivElement;
});

describe("the preview", () => {
  it("shows the color below the pointer", async () => {
    editor.previewColorSample(at(7, 9));
    loads[0].finish();
    await settled();
    expect(editor.colorSample).toEqual({ point: { x: 7, y: 9 }, color: hex(7, 9, 100) });
  });

  it("ignores a sample that arrives after a newer one", async () => {
    editor.previewColorSample(at(1, 2));
    editor.previewColorSample(at(30, 20));
    expect(loads).toHaveLength(2);
    loads[1].finish();
    await settled();
    loads[0].finish();
    await settled();
    expect(editor.colorSample).toEqual({ point: { x: 30, y: 20 }, color: hex(30, 20, 100) });
  });

  it("stays away when the pointer has left the image", async () => {
    editor.previewColorSample(at(1, 2));
    editor.clearColorSample();
    loads[0].finish();
    await settled();
    expect(editor.colorSample).toBeNull();
  });

  it("stays away when another tool was chosen", async () => {
    editor.previewColorSample(at(1, 2));
    editor.activeTool = "select";
    loads[0].finish();
    await settled();
    expect(editor.colorSample).toBeNull();
  });

  it("does not show a color of the document that was open before", async () => {
    editor.previewColorSample(at(1, 2));
    editor.openCapture(capture("/two.png"));
    editor.previewColorSample(at(3, 4));
    loads[1].finish();
    await settled();
    loads[0].finish();
    await settled();
    expect(editor.colorSample?.color).toBe(hex(3, 4, 200));
    // The late canvas belongs to the closed document: the next sample must not
    // be read from it.
    editor.previewColorSample(at(5, 6));
    for (const load of loads.slice(2)) load.finish();
    await settled();
    expect(editor.colorSample?.color).toBe(hex(5, 6, 200));
  });

  it("keeps the newer sample when an older one fails", async () => {
    editor.previewColorSample(at(1, 2));
    editor.previewColorSample(at(3, 4));
    loads[1].finish();
    await settled();
    loads[0].fail();
    await settled();
    expect(editor.colorSample?.color).toBe(hex(3, 4, 100));
  });
});

describe("the picked color", () => {
  it("is used and remembered", async () => {
    const done = editor.commitColorSample(at(7, 9));
    loads[0].finish();
    expect(await done).toBeNull();
    expect(editor.penColor).toBe(hex(7, 9, 100));
    expect(editor.recentColors).toEqual([hex(7, 9, 100)]);
    expect(editor.colorSample?.color).toBe(hex(7, 9, 100));
  });

  it("is not replaced by a preview that was requested before the click", async () => {
    editor.previewColorSample(at(1, 2));
    const done = editor.commitColorSample(at(7, 9));
    loads[1].finish();
    await done;
    loads[0].finish();
    await settled();
    expect(editor.colorSample?.color).toBe(hex(7, 9, 100));
  });

  it("does not take the preview back from a pointer that has moved on", async () => {
    const done = editor.commitColorSample(at(7, 9));
    editor.previewColorSample(at(30, 20));
    loads[1].finish();
    await settled();
    loads[0].finish();
    await done;
    expect(editor.penColor).toBe(hex(7, 9, 100));
    expect(editor.colorSample?.color).toBe(hex(30, 20, 100));
  });

  it("leaves no preview behind when the pointer has left the image", async () => {
    const done = editor.commitColorSample(at(7, 9));
    editor.clearColorSample();
    loads[0].finish();
    await done;
    expect(editor.penColor).toBe(hex(7, 9, 100));
    expect(editor.colorSample).toBeNull();
  });

  it("is dropped when another document was opened meanwhile", async () => {
    const before = editor.penColor;
    const done = editor.commitColorSample(at(7, 9));
    editor.openCapture(capture("/two.png"));
    loads[0].finish();
    expect(await done).toBeNull();
    expect(editor.penColor).toBe(before);
    expect(editor.colorSample).toBeNull();
  });

  it("reports an image that cannot be read", async () => {
    const before = editor.penColor;
    const done = editor.commitColorSample(at(7, 9));
    loads[0].fail();
    expect(await done).toBe("no image");
    expect(editor.penColor).toBe(before);
  });
});
